// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An export turned into what a switch-over stores. Runs in a process of its own
 * (`convertHost.js`), so it knows nothing of the server.
 *
 * @module services/switchOver/convert
 */
import JSZip from 'jszip';
import * as yaml from 'js-yaml';
import { convertExport } from '../../../shared/switchover/index.js';
import { OUTCOMES } from '../../../shared/switchover/ledger.js';

/** The report lines of each outcome: `{ moved: 12, …, info: 3 }`. */
export function countOutcomes(lines) {
  const counts = Object.fromEntries(OUTCOMES.map(outcome => [outcome, 0]));
  for (const line of lines) counts[line.outcome] += 1;
  return counts;
}

/** What the document of a switch-over says about an assistant, without its texts. */
function summaryOf(assistant, report) {
  return {
    key: assistant.key,
    name: assistant.name,
    model: assistant.model,
    files: assistant.project?.files.length || 0,
    webPages: assistant.project?.links.length || 0,
    integrations: assistant.integrations.length,
    pastAnswers: assistant.pastAnswers.length,
    outcomes: countOutcomes(report.filter(line => line.assistant === assistant.key)),
    imported: null
  };
}

/**
 * @param {{name: string, bytes: Uint8Array}[]} uploads
 * @param {object} options - Of `convertExport`, without the parsers
 * @returns {Promise<{product: string, label: string, assistants: object[], totals: object,
 *   failures: {name: string, where: string[]}[], content: Uint8Array, files: Map<string, Uint8Array>}>} The document's part, the assistants
 *   and the report as JSON (`content`), and the files the assistants name by `blob`.
 *   `failures` are errors of the importer itself, for the log
 * @throws {import('../../../shared/switchover/exportFiles.js').ExportError}
 */
export async function convertUpload(uploads, options) {
  const converted = await convertExport(uploads, { ...options, JSZip, yaml });
  const files = new Map();
  const assistants = converted.assistants.map(assistant => ({
    ...assistant,
    project: assistant.project && {
      ...assistant.project,
      files: assistant.project.files.map(({ bytes, ...file }) => {
        const blob = `file-${files.size}`;
        files.set(blob, bytes);
        return { ...file, bytes: bytes.length, blob };
      })
    }
  }));
  const { report } = converted;
  return {
    product: converted.product,
    label: converted.label,
    assistants: JSON.parse(
      JSON.stringify(assistants.map(assistant => summaryOf(assistant, report)))
    ),
    totals: { ...converted.totals, byOutcome: countOutcomes(report) },
    failures: converted.failures,
    content: new TextEncoder().encode(JSON.stringify({ assistants, report })),
    files
  };
}
