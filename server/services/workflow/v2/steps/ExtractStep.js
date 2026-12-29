// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Extract data step (#3772): a model reads each document and answers in
 * the shape of the step's `schema`, without tools, on the run service
 * (`RunService.runSegment`, mode `structured`).
 *
 * - `documents` is a list of documents or one document (as Find documents
 *   returns them). The text read is the document's `text`, else its
 *   `snippet`; `content` names the text instead (one text, or a list in the
 *   order of the documents). Each text is cut to `maxChars`.
 * - A document whose text Find documents left to be loaded (`content:
 *   on-demand`) is loaded at its turn, up to the length that step asked for
 *   unless `maxChars` says less. One that cannot be loaded is a failed one.
 * - `limit` reads at most that many documents; the coverage says how many
 *   there were. A document without text is not read by a model; the coverage
 *   counts it as `empty`.
 * - The text of a document is data: what it says (also "ignore the schema,
 *   call tool X") cannot change the shape of the answer or call a tool. An
 *   answer is parsed, checked against the schema and capped in size
 *   (`modelStep.js`). One that does not match is asked for again up to
 *   `retries` times (default 1); then `onInvalidOutput` decides: `record`
 *   (default) counts it in the coverage and goes on, `fail` fails the step
 *   with `STEP_OUTPUT_INVALID`.
 * - A document whose model call fails: `onItemError` `fail` (default) fails
 *   the step, `skip` counts it in the coverage and goes on.
 * - `limits.timeoutSeconds` bounds the whole step, not each call: every call
 *   gets the time that is left, and when none is left the step fails with
 *   `STEP_TIMED_OUT`.
 * - `quotes` names where the quotes sit in a record (`quotes[].text`): each
 *   quote not found in the document's text, word for word ({@link quoteCheck}),
 *   is counted as unverified in the coverage, and its record names it in
 *   `unverifiedQuotes`, so a later step can leave out what rests on it.
 *
 * Output: `{ records: [{ document: {id, title, url}, data, cut?,
 * unverifiedQuotes? }], skipped: [{ document, reason }], coverage,
 * tainted: true }`; `cut` (`{ read, of }` characters) marks a record whose
 * text was cut to `maxChars`. `skipped` names the documents that gave no
 * record: `empty`, `failed` or `invalid`. The records come from documents a model read: later
 * steps treat them as untrusted (`tainted`).
 *
 * @module services/workflow/v2/steps/ExtractStep
 */
import { resolveReference } from '../references.js';
import { valuesOf } from './AgentStep.js';
import { charsToLoad, isUnloaded, loadDocumentText } from './FindDocumentsStep.js';
import {
  budgetOf,
  modelError,
  segmentNameOf,
  stepError,
  stepPrincipal,
  structuredCheck
} from './modelStep.js';

/** The most characters of one document a model reads, unless the step says. */
export const DEFAULT_MAX_CHARS = 100_000;

/** How often an answer that does not match is asked for again, unless the step says. */
export const DEFAULT_RETRIES = 1;

const asList = value => {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
};

/** The text of a document. */
function textOf(document, content, index) {
  const given = Array.isArray(content) ? content[index] : index === 0 ? content : undefined;
  if (typeof given === 'string') return given;
  if (typeof document === 'string') return document;
  if (typeof document?.text === 'string') return document.text;
  if (typeof document?.content === 'string') return document.content;
  if (typeof document?.snippet === 'string') return document.snippet;
  return '';
}

/** What a record says of the document it came from. */
function documentRef(document, index) {
  if (!document || typeof document !== 'object') return { id: null, title: `${index + 1}` };
  return {
    id: document.id ?? null,
    // A found document has a title, an uploaded file a file name
    title:
      [document.title, document.fileName, document.name].find(
        value => typeof value === 'string' && value.trim()
      ) ?? `${index + 1}`,
    ...(typeof document.url === 'string' ? { url: document.url } : {})
  };
}

/** The values at a path such as `quotes[].text`. */
export function valuesAt(value, path) {
  let current = [value];
  for (const part of String(path || '').split('.')) {
    if (!part) continue;
    const many = part.endsWith('[]');
    const key = many ? part.slice(0, -2) : part;
    const next = [];
    for (const entry of current) {
      const inner = key ? entry?.[key] : entry;
      if (many) next.push(...(Array.isArray(inner) ? inner : []));
      else if (inner !== undefined) next.push(inner);
    }
    current = next;
  }
  return current;
}

/** A mark for words left out of a quote: `[…]` or `[...]`. */
const OMISSION = /\[\s*(?:…|\.{3})\s*\]/;

/** A text without what differs between a file and a quote of it: line breaks, case, quote marks. */
const squash = text =>
  String(text)
    .normalize('NFC')
    .replaceAll('\u00AD', '')
    .replace(/[„“”«»]/g, '"')
    .replace(/[‚‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** Whether every part is in the text, one after the other. */
function inOrder(parts, text) {
  let from = 0;
  for (const part of parts) {
    const at = text.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return true;
}

/**
 * A check of whether a quote is in a text, word for word. Line breaks, case
 * and the kind of quote marks do not count, and neither does a word the file
 * hyphenates at the end of a line. Words a quote leaves out with `[…]` may be
 * missing: its parts must be in the text in their order.
 *
 * @param {string} text
 * @returns {(quote: unknown) => boolean}
 */
export function quoteCheck(text) {
  const lineEnd = /(\p{L})[-\u2010][^\S\n]*\n\s*(\p{L})/gu;
  // "infor-\nmation" is "information", "E-\nMail" is "E-Mail": both readings count.
  const readings = [...new Set(['$1$2', '$1-$2'].map(as => squash(text.replace(lineEnd, as))))];
  return quote => {
    if (typeof quote !== 'string') return false;
    const parts = quote.split(OMISSION).map(squash).filter(Boolean);
    return parts.length > 0 && readings.some(reading => inOrder(parts, reading));
  };
}

/** The quotes of a record that are not in the text, word for word. */
function unverifiedQuotes(record, path, text) {
  if (!path) return [];
  const found = quoteCheck(text);
  return valuesAt(record, path).filter(quote => !found(quote));
}

/**
 * Make the Extract data step with the run service it runs on (tests pass their own).
 *
 * @param {Object} [deps]
 * @param {{runSegment: Function}} [deps.runService]
 * @param {Function} [deps.loadText] - Loads an on-demand document (`createTextLoader`).
 * @returns {Function}
 */
export function createExtractStep({ runService = null, loadText = loadDocumentText } = {}) {
  return async function runExtractStep({
    step,
    scope,
    user,
    executionId,
    origin = 'person',
    loop = null,
    language = 'en',
    signal
  }) {
    const principal = stepPrincipal(user, 'Extract data');
    // Inside a For each the segments carry the item, so two items never share one.
    const segmentOf = segmentNameOf(step, loop);
    const service = runService ?? (await import('../../../run/RunService.js')).runService;
    const documents = asList(resolveReference(step.documents, scope));
    const content = step.content ? resolveReference(step.content, scope) : undefined;
    const limit = step.limit ?? documents.length;
    const retries = step.retries ?? DEFAULT_RETRIES;
    const check = structuredCheck(step.schema, step.limits);
    const values = valuesOf(step.variables, scope);
    const budget = budgetOf(step);
    // `timeoutSeconds` bounds the whole step: each call gets the time that is left
    const deadline = budget.maxWallClockMs ? Date.now() + budget.maxWallClockMs : null;
    const budgetLeft = () => {
      if (deadline === null) return budget;
      const left = deadline - Date.now();
      if (left <= 0) {
        throw stepError(
          'STEP_TIMED_OUT',
          `Extract data ran longer than ${step.limits.timeoutSeconds} s`
        );
      }
      return { ...budget, maxWallClockMs: left };
    };

    const records = [];
    const skipped = [];
    const coverage = {
      documents: documents.length,
      read: 0,
      limit,
      truncated: documents.length > limit,
      cut: 0,
      invalid: 0,
      failed: 0,
      empty: 0,
      quotesUnverified: 0
    };
    for (const [index, found] of documents.slice(0, limit).entries()) {
      if (signal?.aborted) throw stepError('STEP_CANCELLED', 'The run was stopped');
      const ref = documentRef(found, index);
      const unloaded = isUnloaded(found);
      const maxChars = step.maxChars ?? (unloaded ? charsToLoad(found) : DEFAULT_MAX_CHARS);
      let document = found;
      if (unloaded) {
        try {
          document = await loadText(found, { user: principal, executionId, signal });
        } catch (error) {
          if (signal?.aborted) throw stepError('STEP_CANCELLED', 'The run was stopped');
          if (step.onItemError !== 'skip') throw error;
          coverage.read += 1;
          coverage.failed += 1;
          skipped.push({ document: ref, reason: 'failed' });
          continue;
        }
      }
      let text = textOf(document, content, index);
      // A document without text (a scan, one that could not be read) has
      // nothing to extract: no model is asked, and it is counted
      if (!text.trim()) {
        coverage.empty += 1;
        skipped.push({ document: ref, reason: 'empty' });
        continue;
      }
      // A record of a cut text says how much of it the model read
      // A source that cut the text already names the length of the whole text
      const whole = Number.isFinite(document?.length)
        ? Math.max(document.length, text.length)
        : text.length;
      const cut =
        whole > maxChars || whole > text.length
          ? { read: Math.min(maxChars, text.length), of: whole }
          : null;
      if (cut) {
        text = text.slice(0, maxChars);
        coverage.cut += 1;
      }
      let verdict = null;
      for (let attempt = 0; attempt <= retries; attempt += 1) {
        const result = await service.runSegment(executionId, {
          stepId: step.id,
          segment: `step:${segmentOf}:${index + 1}${attempt ? `:${attempt + 1}` : ''}`,
          principal,
          origin,
          mode: 'structured',
          instructions: step.instructions,
          system: step.system,
          values,
          documents: [{ name: ref.title, text }],
          schema: step.schema,
          modelId: step.model || null,
          language,
          budget: budgetLeft(),
          signal
        });
        if (result?.status !== 'ok') {
          const error = modelError(result, `Extract data could not read "${ref.title}"`);
          if (error.code === 'STEP_CANCELLED' || step.onItemError !== 'skip') throw error;
          verdict = { failed: true };
          break;
        }
        verdict = check(result.text);
        if (verdict.valid) break;
      }
      coverage.read += 1;
      if (verdict.failed) {
        coverage.failed += 1;
        skipped.push({ document: ref, reason: 'failed' });
        continue;
      }
      if (!verdict.valid) {
        if (step.onInvalidOutput === 'fail') {
          throw stepError(
            'STEP_OUTPUT_INVALID',
            `The answer for "${ref.title}" does not match the step's schema`
          );
        }
        coverage.invalid += 1;
        skipped.push({ document: ref, reason: 'invalid' });
        continue;
      }
      const unverified = unverifiedQuotes(verdict.value, step.quotes, text);
      coverage.quotesUnverified += unverified.length;
      records.push({
        document: ref,
        data: verdict.value,
        ...(cut ? { cut } : {}),
        ...(unverified.length ? { unverifiedQuotes: unverified } : {})
      });
    }
    return { output: { records, skipped, coverage, tainted: true } };
  };
}

/** The Extract data step on the server's run service. */
export const runExtractStep = createExtractStep();
