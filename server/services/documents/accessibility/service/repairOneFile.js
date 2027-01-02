// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One file from its original to what is stored of it: used by the job, and
 * again when a person changed a word for a picture, the title, the language or how
 * a page is read.
 *
 * @module services/documents/accessibility/service/repairOneFile
 */
import { repairInWorker } from './repairInWorker.js';
import { checkWithVeraPdf } from './veraPdfCheck.js';

/** What to look at, page by page, without the pages somebody has looked at. */
export function openPagesOf({ report, checkedPages = [] }) {
  const checked = new Set(checkedPages);
  return report.needsPerson.filter(({ page }) => !checked.has(page));
}

/** `needsPerson` also when the automatic check found something a person has to know about. */
export function statusFieldsOf(content, check) {
  const pagesToCheck = openPagesOf(content).length;
  return {
    pagesToCheck,
    status: pagesToCheck || check.state === 'failed' ? 'needsPerson' : 'done'
  };
}

function withDifferentPages(needsPerson, different) {
  const byPage = new Map(needsPerson.map(({ page, reasons }) => [page, [...reasons]]));
  for (const page of different) {
    byPage.set(page, [...new Set([...(byPage.get(page) || []), 'looks-different'])]);
  }
  return [...byPage]
    .sort(([one], [other]) => one - other)
    .map(([page, reasons]) => ({ page, reasons }));
}

/**
 * @param {() => Promise<Buffer>} original - Reads it, when it is the turn of the file.
 * @param {Object} options
 * @param {string} options.fileName
 * @param {string} [options.language]
 * @param {Object} [options.content] - What was stored before: its plan is written again.
 * @param {Object} options.settings - `repairSettings()`
 * @param {Function} [options.describe]
 * @param {Function} [options.review]
 * @param {{ of: string, most: number }} [options.share] - See `repairInWorker`.
 * @param {boolean} [options.isAlone]
 * @param {AbortSignal} [options.signal]
 * @param {Function} [options.onProgress]
 * @param {{ repair?: Function, check?: Function }} [deps] - For tests.
 * @returns {Promise<{ fields: Object, result?: Buffer, content?: Object,
 *   reading?: Object[], blocks?: Object[], scans?: Object, review?: Object, computingMs: number }>} `fields` of the
 *   document of the file; `blocks`: see `pageBlocks.js`; `scans`: what became of its scanned pages, as `scanReader.js` counts them;
 *   `review`: what a model said about its pages, as `engine/reviewPlan.js` counts them.
 * @throws {import('./repairInWorker.js').FileFailure}
 */
export async function repairOneFile(
  original,
  {
    fileName,
    language,
    content = null,
    settings,
    describe,
    review,
    signal,
    onProgress,
    share,
    isAlone
  },
  { repair = repairInWorker, check = checkWithVeraPdf } = {}
) {
  const started = Date.now();
  const plan = content && {
    ...content.plan,
    ...(content.title ? { title: content.title } : {}),
    ...(content.language ? { language: content.language } : {})
  };
  const made = await repair(
    original,
    {
      fileName,
      ...(language ? { language } : {}),
      ...(plan ? { plan, descriptions: content.descriptions } : {})
    },
    { settings, signal, onProgress, describe, review, share, isAlone }
  );
  const { computingMs = 0 } = made;
  if (!made.bytes) {
    return {
      computingMs,
      fields: {
        status: 'refused',
        reason: made.report.refused || 'damaged',
        pages: made.report.pages || 0,
        pagesToCheck: 0
      }
    };
  }
  const result = Buffer.from(made.bytes.buffer, made.bytes.byteOffset, made.bytes.byteLength);
  const { different = [], needsPerson, ...report } = made.report;
  onProgress?.({ step: 'check' });
  const checked = await check(result, { url: settings.veraPdfUrl, signal });
  const next = {
    plan: made.plan,
    title: made.title,
    language: made.language,
    descriptions: made.descriptions,
    checkedPages: content?.checkedPages || [],
    // Counts the changes of its structure: `blocks` belong to one of them.
    structureVersion: content?.structureVersion || 0,
    report: { ...report, needsPerson: withDifferentPages(needsPerson, different), check: checked }
  };
  return {
    fields: {
      ...statusFieldsOf(next, checked),
      reason: null,
      pages: report.pages,
      check: checked.state,
      isProtectionLost: report.wasProtected === true,
      resultBytes: result.length,
      milliseconds: Date.now() - started
    },
    result,
    scans: report.scans,
    review: report.review,
    computingMs,
    content: next,
    reading: made.reading || [],
    blocks: { version: next.structureVersion, pages: made.blocks || [] }
  };
}
