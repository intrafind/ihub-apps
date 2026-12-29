// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { ExportError, openExport } from './exportFiles.js';
import { Ledger } from './ledger.js';
import { copilotStudio } from './readers/copilotStudio.js';
import { customGpt } from './readers/customGpt.js';
import { langdock } from './readers/langdock.js';
import { libreChat } from './readers/libreChat.js';
import { openWebUi } from './readers/openWebUi.js';
import { toIhub } from './toIhub.js';

/**
 * Assistants of other AI products, turned into iHub apps with an account of
 * everything the export held. See `docs/switch-over.md`.
 *
 * @module shared/switchover
 */

/** In the order they are asked; the first that knows the files reads them. */
export const READERS = [copilotStudio, openWebUi, libreChat, langdock, customGpt];

/**
 * @param {{name: string, bytes: Uint8Array}[]} uploads
 * @param {object} options
 * @param {object} options.JSZip
 * @param {object} options.yaml - `js-yaml`.
 * @param {string} [options.language='en'] - The language the texts are stored under.
 * @param {Iterable<string>} [options.appIds] - App IDs in use.
 * @param {Iterable<string>} [options.integrationIds] - Integration IDs in use.
 * @param {Record<string, string>} [options.models] - Old model name → iHub model ID.
 * @returns {Promise<{product: string, label: string, assistants: object[], report: object[], totals: object}>}
 */
export async function convertExport(uploads, options) {
  const files = await openExport(uploads, options);
  const reader = READERS.find(candidate => candidate.detect(files));
  if (!reader) {
    throw new ExportError(
      'unknownFormat',
      `This is not an export this importer knows. It reads: ${READERS.map(r => r.label).join(', ')}.`
    );
  }
  const ledger = new Ledger();
  const read = reader.read(files, ledger);
  const shared = {
    language: options.language || 'en',
    parse: text => files.parseYaml(text),
    appIds: new Set(options.appIds || []),
    integrationIds: new Set(options.integrationIds || []),
    models: options.models || {}
  };
  const assistants = read.map(assistant => toIhub(assistant, ledger, shared));
  const names = new Map(read.map(assistant => [assistant.key, assistant.name]));
  return {
    product: reader.id,
    label: reader.label,
    assistants,
    report: ledger.lines().map(row => ({ ...row, assistantName: names.get(row.assistant) || '' })),
    totals: ledger.totals()
  };
}
