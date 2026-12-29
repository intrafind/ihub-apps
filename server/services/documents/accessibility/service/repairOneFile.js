// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One file from its original to what is stored of it: used by the job, and
 * again when a person changed a word for a picture, the title or the language.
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
 * @param {Buffer} original
 * @param {Object} options
 * @param {string} options.fileName
 * @param {string} [options.language]
 * @param {Object} [options.content] - What was stored before: its plan is written again.
 * @param {Object} options.settings - `repairSettings()`
 * @param {Function} [options.describe]
 * @param {AbortSignal} [options.signal]
 * @param {Function} [options.onProgress]
 * @param {{ repair?: Function, check?: Function }} [deps] - For tests.
 * @returns {Promise<{ fields: Object, result?: Buffer, content?: Object,
 *   reading?: Object[], scans?: Object }>} `fields` of the
 *   document of the file; `scans`: what became of its scanned pages, as `scanReader.js` counts them.
 * @throws {import('./repairInWorker.js').FileFailure}
 */
export async function repairOneFile(
  original,
  { fileName, language, content = null, settings, describe, signal, onProgress },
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
    { settings, signal, onProgress, describe }
  );
  if (!made.bytes) {
    return {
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
    report: { ...report, needsPerson: withDifferentPages(needsPerson, different), check: checked }
  };
  return {
    fields: {
      ...statusFieldsOf(next, checked),
      reason: null,
      pages: report.pages,
      check: checked.state,
      resultBytes: result.length,
      milliseconds: Date.now() - started
    },
    result,
    scans: report.scans,
    content: next,
    reading: made.reading || []
  };
}
