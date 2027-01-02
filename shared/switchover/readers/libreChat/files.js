// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { joined, say } from '../../messages.js';
import { isPictureOnlyPdf } from '../../toIhub.js';
import { claim, info, manual, settle } from './fates.js';
import { baseName, isObject, isText, listOf } from './values.js';

/**
 * Knowledge files of an agent, and the originals beside the export.
 *
 * @module shared/switchover/readers/libreChat/files
 */

export const RESOURCES = {
  file_search: {
    what: say`searched`,
    changed: ''
  },
  context: {
    what: say`read in full`,
    inPrompt: true,
    changed: '',
    mixed: say`LibreChat gave the model the whole text of this file with every question. iHub does that while the files of the app are small enough together, and searches them otherwise.`
  },
  execute_code: {
    what: say`for calculations`,
    changed: say`LibreChat calculated with this file in Python. iHub gives its text to the model, which can read it but not calculate with it.`
  },
  image_edit: {
    what: say`image to edit`,
    changed: say`LibreChat edited this image. In iHub it is knowledge only.`
  }
};
RESOURCES.ocr = RESOURCES.context;

/** iHub gives all files of an app in full or decides for all of them, never one by one. */
export function noteMixedFiles(assistant) {
  if (assistant.files.every(({ inPrompt }) => inPrompt)) return;
  for (const file of assistant.files) {
    if (file.inPrompt && file.bytes) {
      file.why = joined([file.why, RESOURCES.context.mixed]);
    }
  }
}

export function readResources(context, assistant, main) {
  const resources = main.value.tool_resources;
  if (!isObject(resources)) return;
  for (const [kind, resource] of Object.entries(resources)) {
    const use = RESOURCES[kind];
    if (!use || !isObject(resource)) continue;
    listOf(resource.file_ids).forEach((id, index) => {
      if (isText(id)) {
        takeFile(context, assistant, main, id, `/tool_resources/${kind}/file_ids/${index}`, use);
      }
    });
    settle(
      context,
      assistant,
      main,
      `/tool_resources/${kind}/vector_store_ids`,
      info(say`ID of the search index`, say`iHub builds its own from the files.`)
    );
  }
}

/** The content of a file: by ID in its name or folder, then by name and size. */
function findContent(context, id, record) {
  const { files, contents, takenContents } = context;
  const byId =
    contents.find(path => baseName(path).startsWith(id)) ||
    contents.find(path => path.split('/').includes(id));
  if (byId || !record) return byId;
  const sameName = contents.filter(path => baseName(path) === record.filename);
  return (
    sameName.find(path => files.bytes(path).length === record.bytes) ||
    sameName.find(path => !takenContents.has(path))
  );
}

export function takeFile(context, assistant, owner, id, at, use) {
  const { files, ledger, of } = context;
  assistant.fileIds ??= new Map();
  const known = assistant.fileIds.get(id);
  const index = known ?? assistant.files.length;
  const slot = `file:${index}`;
  if (known !== undefined) {
    claim(context, assistant, owner, at, slot, assistant.files[known].label, { reference: true });
    return;
  }
  assistant.fileIds.set(id, index);
  const records = of.file.filter(({ value }) => value.file_id === id);
  const record = records[0];
  const path = findContent(context, id, record?.value);
  const name =
    record?.value.filename || (path && baseName(path).slice(id.length).replace(/^_+/, '')) || id;
  const label = say`File ${name} (${use.what})`;
  const entry = { name, label, use, ...(use.inPrompt && { inPrompt: true }) };
  assistant.files.push(entry);
  claim(context, assistant, owner, at, slot, label, { reference: true });
  for (const entryRecord of records) {
    entryRecord.used = true;
    ledger.claim(entryRecord.path, `${entryRecord.at}/filename`, {
      assistant: assistant.key,
      slot,
      what: label,
      reference: true
    });
  }
  const withText = records.find(({ value }) => isText(value.text));
  const pictures = path && isPictureOnlyPdf(files.bytes(path));
  if (path && !(pictures && withText)) {
    context.takenContents.add(path);
    if (!ledger.has(path)) ledger.addFile(path, files.bytes(path));
    entry.bytes = files.bytes(path);
    ledger.claim(path, '', { assistant: assistant.key, slot, what: label });
    const size = record?.value.bytes;
    const differs = typeof size === 'number' && size !== entry.bytes.length;
    entry.why = joined([
      use.changed,
      differs &&
        say`The file has ${entry.bytes.length} bytes, but LibreChat recorded ${size}. Check that it is the right one.`
    ]);
    return;
  }
  if (withText) {
    if (path) {
      context.takenContents.add(path);
      if (!ledger.has(path)) ledger.addFile(path, files.bytes(path));
      ledger.claim(path, '', { assistant: assistant.key, slot, what: label, reference: true });
    }
    // The database keeps the text it read from a file, which is all the model ever saw of it.
    entry.bytes = new TextEncoder().encode(withText.value.text);
    const extension = withText.value.textFormat === 'html' ? '.html' : '.txt';
    if (!/\.(txt|md|csv|html?)$/i.test(name)) entry.name = name + extension;
    entry.why = joined([
      path
        ? say`The pages of the original are pictures without text.`
        : say`The original file is not in the export.`,
      say`The app got the text LibreChat had read from it, as ${entry.name}.`,
      use.changed
    ]);
    ledger.claim(withText.path, `${withText.at}/text`, {
      assistant: assistant.key,
      slot,
      what: label,
      reference: true
    });
    return;
  }
  entry.why = record
    ? say`The export names this file but does not contain it. Download it from LibreChat (or take it from the "uploads" folder) and import again, or add it to the project of the app by hand.`
    : say`The export holds only the ID of this file, not its name or content. Add the file list of the agent (/api/files/agent/{id}) and the files, and import again.`;
}

export const FILE_RULES = Object.fromEntries(
  [
    '_id',
    '__v',
    'file_id',
    'temp_file_id',
    'user',
    'tenantId',
    'object',
    'bytes',
    'type',
    'originalName',
    'importDigest',
    'importShared',
    'trashUploadExpiry',
    'purgeAfter',
    'purgeStartedAt',
    'purgeRetryable',
    'storageOperations',
    'deletionAttempts',
    'deletionRetryAt',
    'retentionHold',
    'filepath',
    'source',
    'storageKey',
    'storageRegion',
    'context',
    'usage',
    'model',
    'width',
    'height',
    'embedded',
    'embeddingOwnersComplete',
    'embeddingOwnersTrackedAt',
    'llmDeliveryPath',
    'textFormat',
    'status',
    'previewError',
    'previewRevision',
    'conversationId',
    'messageId',
    'createdAt',
    'updatedAt',
    'expiresAt',
    'expiredAt'
  ].map(key => [key, () => info(say`Bookkeeping of the file`)])
);
FILE_RULES.trashedAt = () =>
  manual(
    say`File from the trash of LibreChat`,
    say`Someone had deleted this file in LibreChat. Remove it from the project of the app if it is no longer wanted.`
  );
export const FILE_METADATA_RULES = Object.fromEntries(
  [
    'codeOutput',
    'mcpFileTransfer',
    'editedFrom',
    'runFile',
    'workspaceImports',
    'codeEnvRef',
    'codeEnvRefs',
    'codeEnvSource',
    'codeDestination',
    'searchDestination',
    'destinationChosen',
    'embeddedEntities',
    'routingMimeType',
    'sourceDispatchedAt'
  ].map(key => [key, () => info(say`Bookkeeping of the file`)])
);
