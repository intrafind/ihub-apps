// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `translate_document`: translate a file of a chat, an agent or a scheduled
 * task. It starts the same translation and the same job as the translation
 * app, waits for it, and hands the file over like any generated file.
 *
 * @module services/translation/translateDocumentTool
 */
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  isActiveTranslation,
  isOpenFinding,
  PART_NAMES,
  headingOf,
  TRANSLATION_FORMATS
} from '../../../shared/documentTranslation/translation.js';
import { plainText } from '../../../shared/documentTranslation/markers.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { toolFailure } from '../documents/documentToolHelpers.js';
import { chatFileToEdit } from '../documents/editableSource.js';
import { holdGeneratedFile } from '../documents/generatedFiles.js';
import { getChatFileRepository } from '../chatFiles/ChatFileRepository.js';
import { loadUploadedFileOriginal, uploadedFileScopes } from '../documents/templateFiles.js';
import { emitToolProgress } from '../loop/RunStream.js';
import { isAnonymousUser } from '../loop/runIdentity.js';
import { getTranslationService } from './TranslationService.js';

const POLL_MS = 1000;
/** Not a number of texts that stay, but something the user should know. */
const NOTES = new Set(['contents', 'comparedTexts']);
/** Open places told to the model; the rest is a number. */
const MAX_PLACES = 10;

const REASONS = {
  QUOTA_EXCEEDED:
    'The usage limit of the user is reached. What is translated is kept: the same call goes on when there is budget again.',
  CANCELLED: 'The translation was stopped. The same call goes on where it ended.',
  TRANSLATION_BLOCKED: 'A safety rule of this installation blocked a text of this file.',
  TRANSLATION_MODEL_FAILED:
    'The model did not return a usable translation. Another model may work.',
  TRANSLATION_TIMED_OUT: 'The translation took too long. The same call goes on where it ended.'
};

/** The id of a file the user uploaded under this name, the newest one. */
async function uploadIdByName({ filename, user, chatId }) {
  const repository = getChatFileRepository();
  if (!filename || !repository?.isAvailable?.()) return null;
  for (const scope of uploadedFileScopes({ user, chatId })) {
    const named = (await repository.list(scope)).find(({ name }) => name === filename);
    if (named) return named.id;
  }
  return null;
}

/** The file of the chat the model names: one the user uploaded, or one made in the chat. */
async function fileOfChat({ fileId, filename, user, chatId }) {
  const uploadId = fileId || (await uploadIdByName({ filename, user, chatId }));
  if (!uploadId) return chatFileToEdit({ filename, user, chatId });
  const { name, buffer } = await loadUploadedFileOriginal({
    fileId: uploadId,
    mimeTypes: Object.values(TRANSLATION_FORMATS),
    user,
    chatId,
    parameter: 'fileId'
  });
  return { name, data: buffer };
}

/** Wait for the job, wherever it runs, and tell the chat how far it is. */
async function waitForEnd(service, { user, chatId, id, signal, pollMs }) {
  let shown = '';
  for (;;) {
    const record = await service.get(user, id);
    if (!isActiveTranslation(record.status)) return record;
    const { done = 0, total = 0 } = record.progress || {};
    if (`${done}` !== shown) {
      shown = `${done}`;
      emitToolProgress(chatId, {
        phase: 'document_translation',
        toolId: 'translate_document',
        data: { done, total }
      });
    }
    try {
      await delay(pollMs, undefined, { signal });
    } catch (error) {
      await service.cancel(user, id);
      throw error;
    }
  }
}

/**
 * Where somebody should look, for the model to name it: `{ slide: 3, reasons }`,
 * `{ section: 'Costs', … }`, `{ sheet: 'Costs', cell: 'B3', … }`.
 */
async function placesToCheck(service, user, { id, format, partNames }) {
  const open = await service.segments(user, id, { open: true });
  // Nobody counts the sections of a text, so they go by their heading.
  const texts = format === 'docx' ? await service.segments(user, id) : [];
  const nameOf = part => {
    if (partNames) return partNames[part - 1];
    const heading = headingOf(texts, part);
    return heading ? plainText(heading.text) : part;
  };
  return open.slice(0, MAX_PLACES).map(({ part, cell: firstCell, findings }) => {
    const cell = findings.find(finding => finding.cell)?.cell || firstCell;
    return {
      // `Summary!B3` is on another sheet than the first cell with the text.
      ...(cell?.includes('!') ? {} : { [PART_NAMES[format]]: nameOf(part) }),
      ...(cell ? { cell } : {}),
      reasons: findings.map(({ code }) => code).filter(isOpenFinding)
    };
  });
}

/**
 * @param {Object} params - Tool arguments plus the trusted context (`user`, `chatId`, `appConfig`).
 * @param {Object} [options]
 * @param {AbortSignal} [options.signal]
 * @param {Object} [deps] - For tests.
 */
export async function runTranslateDocument(
  params,
  { signal } = {},
  { service = getTranslationService(), loadFile = fileOfChat, pollMs = POLL_MS } = {}
) {
  const { user, chatId, appConfig, sourceLanguage } = params;
  const targetLanguage = String(params.targetLanguage || '').trim();
  try {
    if (isAnonymousUser(user)) {
      throw new ServiceError('AUTH_REQUIRED', 'Translating a file needs a signed-in user.');
    }
    const file = await loadFile(params);
    // The same file and language in the same chat is the same translation: a call that is
    // repeated, after a stop or a restart, goes on with it and pays for nothing twice.
    const origin = {
      chatId: chatId || null,
      digest: createHash('sha256').update(file.data).digest('hex')
    };
    const earlier = (await service.list(user)).find(
      record =>
        record.origin?.chatId === origin.chatId &&
        record.origin.digest === origin.digest &&
        record.targetLanguage === targetLanguage
    );
    const translation = earlier || (await service.create(user, { app: appConfig, file, origin }));
    if (translation.status !== 'done' && !isActiveTranslation(translation.status)) {
      await service.start(user, translation.id, {
        app: appConfig,
        targetLanguage,
        ...(sourceLanguage ? { sourceLanguage: String(sourceLanguage).trim() } : {}),
        modelId: params.modelId || appConfig?.preferredModel || null
      });
    }
    const ended = await waitForEnd(service, { user, chatId, id: translation.id, signal, pollMs });
    if (ended.status !== 'done') {
      const code = ended.error?.code || 'TRANSLATION_MODEL_FAILED';
      return {
        success: false,
        code,
        error: REASONS[code] || 'The translation did not finish. The same call tries again.'
      };
    }
    const result = await service.result(user, translation.id);
    const held = holdGeneratedFile({
      user,
      chatId,
      data: result.data,
      mimeType: TRANSLATION_FORMATS[result.format],
      name: result.name
    });
    const { counts, parts, format, partNames } = await service.get(user, translation.id);
    return {
      success: true,
      file: held,
      files: [held],
      [`${PART_NAMES[format]}s`]: parts,
      textsToCheck: counts.open,
      ...(counts.open
        ? { places: await placesToCheck(service, user, { id: translation.id, format, partNames }) }
        : {}),
      notTranslated: Object.fromEntries(
        Object.entries(ended.leftOut).filter(([name, count]) => count > 0 && !NOTES.has(name))
      ),
      message: `Translated "${file.name}" and created "${held.name}". The user sees a download card for it in the chat; do not add a link. ${
        counts.open
          ? `Texts that need a look: ${counts.open}. Name the ${PART_NAMES[format]}s and why.`
          : 'Nothing was found that needs a look.'
      }${
        ended.leftOut.contents
          ? ' Tell the user: Word asks to update the fields when the file is opened; "Yes" brings the page numbers of the table of contents up to date.'
          : ''
      }${
        ended.leftOut.comparedTexts
          ? ' Tell the user: formulas in this file compare texts. The texts in them were translated together with the cells; compare the results of the formulas with the original before using them.'
          : ''
      }${
        format === 'pdf'
          ? ' Tell the user: a translated PDF looks similar, not the same; it is for reading. With the Word or PowerPoint file it was made from, the result is better.'
          : ''
      }`
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    return error instanceof ServiceError
      ? { success: false, code: error.code, error: error.message }
      : toolFailure(error, 'The file could not be translated.');
  }
}
