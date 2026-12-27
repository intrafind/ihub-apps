// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Translating files, for everybody who can start one: the translation app and
 * its API, and the tool of the skill `translate-document` in chats, agents and
 * workflows. All of them make the same translation and run it as the same job.
 *
 * @module services/translation/TranslationService
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import configCache from '../../configCache.js';
import {
  DEFAULT_MAX_FILE_SIZE_MB,
  DEFAULT_MAX_WORDS,
  DEFAULT_TARGET_LANGUAGES,
  PDF_TRANSLATION_FEATURE,
  TRANSLATION_FORMATS,
  canWriteIn,
  formatsOf,
  isActiveTranslation,
  isInPart,
  isOpenFinding,
  isTableFormat
} from '../../../shared/documentTranslation/translation.js';
import { isFeatureEnabled } from '../../featureRegistry.js';
import { canUserAccessResource } from '../../utils/authorization.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { estimateTokens } from '../../../shared/tokenEstimator.js';
import { convertToPdf } from '../pdfConversion/pdfConversion.js';
import { personPrincipalRefOf } from '../run/jobs/JobStore.js';
import { TRANSLATION_SOURCE } from '../run/jobs/recipes.js';
import { rejectionOf, warningsOf } from './checks.js';
import { buildDocument, copyForPictures, readDocument } from './documentEngine.js';
import { TranslationError } from './errors.js';
import { STEP_APP_ID } from '../run/assemble/fromStep.js';
import { getTranslationRepository, TRANSLATION_FILES } from './TranslationRepository.js';
import { findingsBySegment, reviewCounts } from './translationReview.js';
import {
  MAX_TRANSLATIONS_PER_USER,
  TRANSLATION_JOB_KIND,
  TRANSLATION_POOL
} from './translationSettings.js';

/** `de`, `pt-BR`, `zh-Hant`: what the model and the file are told. */
const LANGUAGE_TAG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/;

const notFound = () => new ServiceError('TRANSLATION_NOT_FOUND', 'There is no such translation');

/** An engine's refusal as the answer of a request. */
function asServiceError(error) {
  return error instanceof TranslationError
    ? new ServiceError(error.code, error.message, { cause: error })
    : error;
}

/** What an app of the type `translation` allows; the defaults for every other app. */
export function translationConfigOf(app) {
  const config = app?.type === 'translation' ? app.translationConfig || {} : {};
  return {
    targetLanguages: config.targetLanguages || null,
    formats: formatsOf(
      config,
      isFeatureEnabled(PDF_TRANSLATION_FEATURE, configCache.getFeatures?.() || {})
    ),
    maxFileSizeMB: config.maxFileSizeMB || DEFAULT_MAX_FILE_SIZE_MB,
    maxWords: config.maxWords || DEFAULT_MAX_WORDS,
    styleNote: config.styleNote || ''
  };
}

/** The languages an app offers. */
export const targetLanguagesOf = app =>
  translationConfigOf(app).targetLanguages || [...DEFAULT_TARGET_LANGUAGES];

export class TranslationService {
  /** @param {Object} [deps] - For tests. */
  constructor({ repository, executor, llmClient, toPdf = convertToPdf } = {}) {
    this.deps = { repository, executor, llmClient, toPdf };
  }

  get repository() {
    return this.deps.repository || getTranslationRepository();
  }

  async _executor() {
    return this.deps.executor || (await import('../run/jobs/RunExecutor.js')).getRunExecutor();
  }

  async _llmClient() {
    return this.deps.llmClient || (await import('../loop/LLMClient.js')).default;
  }

  /** The translation, for its owner. Everybody else gets the same answer as for an unknown id. */
  async get(user, id) {
    const record = await this.repository.get(id);
    if (record?.ownerId !== String(user.id)) throw notFound();
    return record;
  }

  list(user) {
    return this.repository.list(String(user.id));
  }

  /**
   * Read an uploaded file and keep it, ready to be translated.
   *
   * @param {Object} user
   * @param {Object} params
   * @param {Object} params.app - The app it is started from: its limits and its style count.
   * @param {{ name: string, data: Buffer }} params.file
   * @param {{ chatId: string|null, digest: string }} [params.origin] - Of a file from a chat.
   * @returns {Promise<Object>} The translation, `ready`.
   */
  async create(user, { app, file, origin = null }) {
    const config = translationConfigOf(app);
    const format = path.extname(file.name).slice(1).toLowerCase();
    if (!config.formats.includes(format)) {
      throw new ServiceError(
        'TRANSLATION_FORMAT_UNSUPPORTED',
        `This file type cannot be translated. Possible: ${config.formats.join(', ')}.`,
        { details: { formats: config.formats.join(', ') } }
      );
    }
    if (file.data.length > config.maxFileSizeMB * 1024 * 1024) {
      throw new ServiceError(
        'TRANSLATION_FILE_TOO_LARGE',
        `The file is larger than ${config.maxFileSizeMB} MB`,
        { details: { maxMB: config.maxFileSizeMB } }
      );
    }
    // The person sees which model gets the text before anything is sent to it.
    const model = await this._modelFor(user, app.preferredModel);
    const { sheets, fonts, ...document } = await readDocument(format, file.data).catch(error => {
      throw asServiceError(error);
    });
    if (!document.segments.length) {
      throw new ServiceError(
        'TRANSLATION_NOTHING_TO_TRANSLATE',
        'The file holds no text that can be translated'
      );
    }
    if (document.words > config.maxWords) {
      throw new ServiceError(
        'TRANSLATION_TOO_MANY_WORDS',
        `The file has ${document.words} words; ${config.maxWords} are allowed`,
        { details: { words: document.words, maxWords: config.maxWords } }
      );
    }
    // Only now: a file that is refused must not cost the person an older translation.
    await this._makeRoom(user);
    const sources = new Set(document.segments.map(({ source }) => source));
    return this.repository.create(
      String(user.id),
      {
        appId: app.id,
        ...(origin ? { origin } : {}),
        name: file.name,
        bytes: file.data.length,
        format,
        styleNote: config.styleNote,
        modelId: model.id,
        status: 'ready',
        parts: document.parts,
        ...(sheets ? { partNames: sheets.map(({ name }) => name) } : {}),
        ...(fonts ? { fonts } : {}),
        words: document.words,
        segments: document.segments.length,
        leftOut: document.leftOut,
        // The text goes out once and comes back once.
        estimatedTokens: 2 * estimateTokens([...sources].join('\n'))
      },
      { original: file.data, segments: document, sheets }
    );
  }

  /** The same file as a new translation, for another language. The first one stays. */
  async duplicate(user, id, { app }) {
    const { name } = await this.get(user, id);
    const data = await this.repository.readFile(id, TRANSLATION_FILES.original);
    if (!data) throw notFound();
    return this.create(user, { app, file: { name, data } });
  }

  /** Remove the oldest finished translation when the person has too many. */
  async _makeRoom(user) {
    const records = await this.list(user);
    if (records.length < MAX_TRANSLATIONS_PER_USER) return;
    const oldest = records.findLast(({ status }) => !isActiveTranslation(status));
    if (!oldest) {
      throw new ServiceError('TRANSLATION_LIMIT_REACHED', 'Too many translations are waiting');
    }
    await this.repository.remove(oldest.id);
  }

  /** The model that translates: the wanted one, else the first one the person may use. */
  async _modelFor(user, wantedId) {
    const llmClient = await this._llmClient();
    const candidates = [
      llmClient.resolveModel({ modelId: wantedId, requireTextCapable: true }),
      ...llmClient.listModels()
    ];
    const model = candidates.find(
      candidate =>
        candidate &&
        llmClient.resolveModel({
          modelId: candidate.id,
          requireTextCapable: true,
          fallbackToDefault: false
        }) &&
        canUserAccessResource(user, 'models', candidate.id)
    );
    if (!model) {
      throw new ServiceError(
        'TRANSLATION_MODEL_UNAVAILABLE',
        'There is no model you may use for translating'
      );
    }
    return model;
  }

  /**
   * Translate a file that was read, or go on with one that stopped.
   *
   * @param {Object} user
   * @param {string} id
   * @param {Object} params
   * @param {Object} params.app - The app of the translation, as the person may use it now.
   * @param {string} params.targetLanguage
   * @param {string} [params.sourceLanguage]
   * @param {string} [params.modelId]
   * @returns {Promise<Object>} The translation, `queued`.
   */
  async start(user, id, { app, targetLanguage, sourceLanguage = null, modelId = null }) {
    const allowed = translationConfigOf(app).targetLanguages;
    const isAllowed = allowed
      ? allowed.includes(targetLanguage)
      : LANGUAGE_TAG.test(targetLanguage);
    if (!isAllowed || (sourceLanguage && !LANGUAGE_TAG.test(sourceLanguage))) {
      throw new ServiceError(
        'TRANSLATION_LANGUAGE_UNSUPPORTED',
        'This language is not offered. Use a language code such as "de" or "pt-BR".'
      );
    }
    const before = await this.get(user, id);
    if (!canWriteIn(before.format, targetLanguage)) {
      throw new ServiceError(
        'TRANSLATION_LANGUAGE_UNSUPPORTED',
        'A PDF can only be written in languages with Latin, Greek or Cyrillic letters.'
      );
    }
    const model = await this._modelFor(user, modelId || before.modelId || app.preferredModel);
    const jobRunId = `translation-${randomUUID()}`;
    const record = await this.repository.update(id, current =>
      isActiveTranslation(current.status) || current.status === 'done'
        ? null
        : {
            status: 'queued',
            step: null,
            error: null,
            jobRunId,
            modelId: model.id,
            targetLanguage,
            sourceLanguage
          }
    );
    if (!record) {
      throw new ServiceError(
        'TRANSLATION_ALREADY_STARTED',
        'This translation is running or finished already'
      );
    }
    try {
      const executor = await this._executor();
      await executor.submit({
        runId: jobRunId,
        kind: TRANSLATION_JOB_KIND,
        origin: 'person',
        recipe: {
          source: TRANSLATION_SOURCE,
          translationId: id,
          // A workflow step is no app somebody could lose: its run was allowed to start it.
          ...(record.appId === STEP_APP_ID ? {} : { appId: record.appId }),
          modelId: model.id
        },
        principalRef: personPrincipalRefOf(user),
        principal: user,
        pool: TRANSLATION_POOL,
        resumable: true
      });
    } catch (error) {
      const { status, error: previousError } = before;
      await this.repository.update(id, () => ({ status, error: previousError ?? null }));
      throw error;
    }
    return record;
  }

  /** Stop the job. What is translated is kept, and the person can go on later. */
  async cancel(user, id) {
    const record = await this.get(user, id);
    if (!isActiveTranslation(record.status)) return record;
    await (await this._executor()).cancel(record.jobRunId, { by: 'owner' });
    // A queued job ends without its host. For a running one the host writes the same.
    const cancelled = await this.repository.update(id, current =>
      current.jobRunId === record.jobRunId && isActiveTranslation(current.status)
        ? { status: 'cancelled', step: null, error: { code: 'CANCELLED' } }
        : null
    );
    return cancelled || this.get(user, id);
  }

  async remove(user, id) {
    await this.cancel(user, id);
    await this.repository.remove(id);
  }

  /** Remove what the file tool translated in a chat that is deleted. */
  async removeOfChat(ownerId, chatId) {
    if (!this.repository.isAvailable()) return;
    for (const { id, origin } of await this.repository.list(String(ownerId))) {
      if (origin?.chatId === chatId) await this.remove({ id: ownerId }, id);
    }
  }

  async _texts(user, id) {
    const record = await this.get(user, id);
    if (record.status !== 'done') {
      throw new ServiceError('TRANSLATION_NOT_READY', 'The translation is not finished yet');
    }
    return record;
  }

  /**
   * The texts beside their translations, in the order of the file.
   *
   * @param {Object} user
   * @param {string} id
   * @param {{ part?: number, open?: boolean }} [filter] - `open`: only what still needs a look.
   * @returns {Promise<Object[]>}
   */
  async segments(user, id, { part, open = false } = {}) {
    await this._texts(user, id);
    const [{ segments }, texts, fit] = await Promise.all(
      [TRANSLATION_FILES.segments, TRANSLATION_FILES.texts, TRANSLATION_FILES.fit].map(name =>
        this.repository.readJson(id, name)
      )
    );
    const findings = findingsBySegment(texts, fit);
    const edited = new Set(texts.edited);
    const checked = new Set(texts.checked);
    return segments
      .filter(segment => !part || isInPart(segment, part))
      .map(segment => ({
        id: segment.id,
        part: segment.part,
        kind: segment.kind ?? null,
        box: segment.box ?? null,
        ...(segment.cell ? { cell: segment.cell, cells: segment.cells ?? 1 } : {}),
        ...(segment.cell || segment.alsoIn ? { alsoIn: segment.alsoIn ?? [] } : {}),
        source: segment.source,
        text: texts.translations[segment.id] ?? segment.source,
        findings: findings.get(segment.id) || [],
        edited: edited.has(segment.id),
        checked: checked.has(segment.id)
      }))
      .filter(
        view => !open || (!view.checked && view.findings.some(({ code }) => isOpenFinding(code)))
      );
  }

  /**
   * A sheet of an Excel file as a table. Its cells name the texts of `segments` by id.
   *
   * @param {Object} user
   * @param {string} id
   * @param {number} part - The sheet, from 1.
   * @returns {Promise<{ name: string, isHidden?: boolean, isCut?: boolean, columns: Object[],
   *   rows: Object[] }>}
   */
  async sheet(user, id, part) {
    await this.get(user, id);
    const sheet = (await this.repository.readJson(id, TRANSLATION_FILES.sheets))?.[part - 1];
    if (!sheet) throw new ServiceError('NOT_FOUND', 'There is no such sheet');
    return sheet;
  }

  /**
   * Change a translated text, or mark it as checked. The file is written again
   * when it is needed ({@link ensureBuilt}).
   *
   * @param {Object} user
   * @param {string} id
   * @param {number} segmentId
   * @param {{ text?: string, checked?: boolean, applyToAll?: boolean }} change - `applyToAll`:
   *   everywhere the same source text stands.
   * @returns {Promise<Object>} The translation.
   */
  async edit(user, id, segmentId, { text, checked, applyToAll = false }) {
    await this._texts(user, id);
    const [{ segments }, fit] = await Promise.all([
      this.repository.readJson(id, TRANSLATION_FILES.segments),
      this.repository.readJson(id, TRANSLATION_FILES.fit)
    ]);
    const segment = segments.find(candidate => candidate.id === segmentId);
    if (!segment) throw new ServiceError('NOT_FOUND', 'There is no such text');
    if (text !== undefined && rejectionOf(segment.source, text) !== null) {
      throw new ServiceError(
        'TRANSLATION_TEXT_UNUSABLE',
        'The text is empty, much too long, or its formatting marks are not complete'
      );
    }
    const ids = applyToAll
      ? segments.filter(({ source }) => source === segment.source).map(same => same.id)
      : [segmentId];
    const updated = await this.repository.editJson(id, TRANSLATION_FILES.texts, (texts, record) => {
      const changed = new Set(ids);
      if (text !== undefined) {
        for (const changedId of ids) texts.translations[changedId] = text;
        const codes = warningsOf(segment.source, text);
        texts.findings = [
          ...texts.findings.filter(finding => !changed.has(finding.id)),
          ...segments
            .filter(candidate => changed.has(candidate.id))
            .flatMap(({ id: at, part }) => codes.map(code => ({ id: at, part, code })))
        ];
        texts.edited = [...new Set([...texts.edited, ...ids])];
      }
      if (checked !== undefined) {
        const others = texts.checked.filter(other => !changed.has(other));
        texts.checked = checked ? [...others, ...ids] : others;
      }
      return {
        counts: reviewCounts(texts, fit),
        ...(text !== undefined ? { revision: record.revision + 1 } : {})
      };
    });
    if (!updated) throw notFound();
    return updated;
  }

  /** Write the file again when a text changed since. */
  async ensureBuilt(user, id) {
    const before = await this._texts(user, id);
    if (before.builtRevision === before.revision) return before;
    return this.repository.withBuild(id, async () => {
      // Another request may have written it while this one waited.
      const record = await this._texts(user, id);
      if (record.builtRevision === record.revision) return record;
      const [original, texts] = await Promise.all([
        this.repository.readFile(id, TRANSLATION_FILES.original),
        this.repository.readJson(id, TRANSLATION_FILES.texts)
      ]);
      const translations = Object.entries(texts.translations).map(([key, value]) => [
        Number(key),
        value
      ]);
      const built = await buildDocument(
        record.format,
        original,
        translations,
        record.targetLanguage,
        record.fonts
      ).catch(error => {
        throw asServiceError(error);
      });
      const fit = { findings: built.findings };
      const updated = await this.repository.update(
        id,
        // Edited meanwhile: the counts are of the newer texts, the next build brings them together.
        current => ({
          builtRevision: record.revision,
          ...(current.revision === record.revision ? { counts: reviewCounts(texts, fit) } : {})
        }),
        { [TRANSLATION_FILES.fit]: fit, [TRANSLATION_FILES.result]: built.buffer }
      );
      if (!updated) throw notFound();
      return updated;
    });
  }

  /** @returns {Promise<{ name: string, data: Buffer }>} The translated file. */
  async result(user, id) {
    const record = await this.ensureBuilt(user, id);
    const data = await this.repository.readFile(id, TRANSLATION_FILES.result);
    if (!data) throw notFound();
    return { name: resultNameOf(record), data, format: record.format };
  }

  /**
   * The original or the translated file as PDF, one page per slide. It is
   * made when somebody first looks at it, and again after a text changed.
   *
   * @param {Object} user
   * @param {string} id
   * @param {'original'|'translation'} side
   * @returns {Promise<Buffer>}
   * @throws {ServiceError} `PDF_CONVERSION_UNAVAILABLE` without a service that converts, and what
   *   `convertToPdf` throws. The translation itself does not depend on any of it.
   */
  async pages(user, id, side) {
    const [source, target] =
      side === 'original'
        ? [TRANSLATION_FILES.original, TRANSLATION_FILES.originalPages]
        : [TRANSLATION_FILES.result, TRANSLATION_FILES.resultPages];
    const current = () => (side === 'original' ? this.get(user, id) : this.ensureBuilt(user, id));
    const { format } = await this.get(user, id);
    if (isTableFormat(format)) {
      throw new ServiceError('TRANSLATION_FORMAT_UNSUPPORTED', 'This file has tables, no pages');
    }
    if (format === 'pdf') {
      // It has its pages already; nothing has to be converted.
      await current();
      const file = await this.repository.readFile(id, source);
      if (!file) throw notFound();
      return file;
    }
    // The original never changes.
    const revisionOf = record => (side === 'original' ? 0 : record.builtRevision);
    const stored = async record =>
      record.pages?.[side] === revisionOf(record) ? this.repository.readFile(id, target) : null;

    const existing = await stored(await current());
    if (existing) return existing;
    return this.repository.withPages(id, side, async () => {
      const record = await current();
      const made = await stored(record);
      if (made) return made;
      const file = await this.repository.readFile(id, source);
      if (!file) throw notFound();
      const copy = await copyForPictures(record.format, file).catch(error => {
        throw asServiceError(error);
      });
      const mimeType = TRANSLATION_FORMATS[record.format];
      const pdf = await this.deps.toPdf(copy, { mimeType }, { user });
      await this.repository.update(
        id,
        // Written again meanwhile: these pages are answered once, and not kept.
        now =>
          revisionOf(now) === revisionOf(record)
            ? { pages: { ...now.pages, [side]: revisionOf(record) } }
            : null,
        { [target]: pdf }
      );
      return pdf;
    });
  }
}

/** `Sales.pptx` in German is `Sales.de.pptx`. */
export function resultNameOf({ name, targetLanguage }) {
  const { name: base, ext } = path.parse(name);
  return `${base}.${targetLanguage}${ext}`;
}

let service = null;

export function getTranslationService() {
  service ??= new TranslationService();
  return service;
}

/** Whether translations can be kept, so whether the feature works here. */
export const translationsAvailable = () =>
  Boolean(configCache.getPlatform()) && getTranslationRepository().isAvailable();
