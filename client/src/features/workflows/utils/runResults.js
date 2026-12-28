// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { answerOf, executionOutputOf } from '../../../../../shared/workflowChatOutput.js';
import { isRunFile } from '../../../../../shared/workflowFiles.js';
import { runStateFromStatus } from '../../../shared/components/RunStateBadge';

/**
 * What a finished workflow run gives its person, in the order the run page
 * shows it: the results, never the inputs.
 *
 * A version 2 run names its results (`run.results`, from the workflow's own
 * `results`): a written file (`{ name, text, bytes, format? }`), an assistant's
 * text, one text or file per item of a For each, or found documents and
 * records. A run of the old engine has one answer, the output of the end step
 * it finished at.
 *
 * @module features/workflows/utils/runResults
 */

/**
 * @typedef {Object} RunResultEntry
 * @property {string} key - The result's name in the workflow (`report`, `notes`).
 * @property {'text'|'file'|'files'|'texts'|'downloads'|'data'} kind
 * @property {string} title - What the page calls it: a file's name, or the name made readable.
 * @property {string} [text] - kind `text` and `file`: the content.
 * @property {number} [bytes] - kind `file`: its size.
 * @property {Array<{name: string, text: string, bytes?: number}>} [files] - kind `files`.
 * @property {string[]} [texts] - kind `texts`.
 * @property {Array<{name: string, artifactId: string, bytes?: number}>} [downloads] - kind
 *   `downloads`: files the run keeps, such as a PowerPoint file, to download.
 * @property {*} [value] - kind `data`: the value as it is.
 */

/** Whether a value is a file a Write result step wrote. */
export function isResultFile(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof value.name === 'string' &&
    typeof value.text === 'string'
  );
}

/**
 * A result's name made readable: `report_2` → "Report 2", `teamBrief` →
 * "Team brief". The workflow author wrote the name; it is not translated.
 *
 * @param {string} key
 * @returns {string}
 */
export function readableResultName(key) {
  const words = String(key || '')
    .replaceAll(/([a-z\d])([A-Z])/g, '$1 $2')
    .replaceAll(/[_\-.]+/g, ' ')
    .trim()
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : '';
}

/**
 * One result as the page shows it, or null when it holds nothing.
 *
 * @param {string} key
 * @param {*} value
 * @returns {RunResultEntry|null}
 */
export function resultEntryOf(key, value) {
  if (value === null || value === undefined || value === '') return null;
  const title = readableResultName(key);
  if (typeof value === 'string') return { key, kind: 'text', title, text: value };
  if (isResultFile(value)) {
    return {
      key,
      kind: 'file',
      title: value.name,
      text: value.text,
      bytes: typeof value.bytes === 'number' ? value.bytes : value.text.length
    };
  }
  if (isRunFile(value)) return { key, kind: 'downloads', title, downloads: [value] };
  if (Array.isArray(value)) {
    const present = value.filter(item => item !== null && item !== undefined && item !== '');
    if (present.length === 0) return null;
    if (present.every(isRunFile)) return { key, kind: 'downloads', title, downloads: present };
    if (present.every(isResultFile)) return { key, kind: 'files', title, files: present };
    if (present.every(item => typeof item === 'string')) {
      return { key, kind: 'texts', title, texts: present };
    }
  }
  return { key, kind: 'data', title, value };
}

/**
 * The results of a run, in the order the workflow names them. Empty when the
 * run gave none (it is not finished, or the workflow names no result).
 *
 * @param {Object} state - The execution as `GET /api/workflows/executions/{id}` returns it.
 * @returns {RunResultEntry[]}
 */
export function runResultsOf(state) {
  if (!state) return [];
  if (state.engine === 'v2') {
    const results = state.results;
    if (!results || typeof results !== 'object') return [];
    return Object.entries(results)
      .map(([key, value]) => resultEntryOf(key, value))
      .filter(Boolean);
  }
  const answer = answerOf(executionOutputOf(state));
  const entry = resultEntryOf('result', answer);
  return entry ? [entry] : [];
}

/**
 * The result the page opens with: the first text or file. A run whose
 * results are all lists or data opens with none, and shows them as tiles.
 *
 * @param {RunResultEntry[]} entries
 * @returns {RunResultEntry|null}
 */
export function mainResultOf(entries) {
  return entries.find(entry => entry.kind === 'text' || entry.kind === 'file') || null;
}

/**
 * The text of a result to copy, download or hand to a chat: a text or file as
 * it is, a list of texts or files one after the other, data as JSON.
 *
 * @param {RunResultEntry} entry
 * @returns {string}
 */
export function resultText(entry) {
  if (!entry) return '';
  switch (entry.kind) {
    case 'text':
    case 'file':
      return entry.text;
    case 'files':
      return entry.files.map(file => `# ${file.name}\n\n${file.text}`).join('\n\n');
    case 'texts':
      return entry.texts.join('\n\n---\n\n');
    default:
      return JSON.stringify(entry.value, null, 2);
  }
}

/**
 * The badge state of a workflow execution (`RunStateBadge`): its status as the
 * shared table maps it, so a run that waits for a person's answer is
 * `waiting`, never "paused". A finished run whose result leaves out items is
 * `partial`: the server says so in `leftOut`. A run whose step may have taken effect before its
 * server stopped needs attention, whatever its status.
 *
 * @param {{status?: string, needsAttention?: boolean, leftOut?: Object|null}} state
 * @returns {string}
 */
export function workflowRunState(state) {
  if (state?.needsAttention) return 'needs_attention';
  const shown = runStateFromStatus('workflowRun', state?.status);
  return shown === 'done' && state?.leftOut ? 'partial' : shown;
}
