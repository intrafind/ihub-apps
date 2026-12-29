// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The report of a repair: which files are repaired, which pages somebody has
 * to look at and why. As JSON with codes, or as CSV in words.
 *
 * @module services/documents/accessibility/service/repairReport
 */
import de from '../../../../../shared/i18n/de.json' with { type: 'json' };
import en from '../../../../../shared/i18n/en.json' with { type: 'json' };
import { isRepaired } from '../../../../../shared/pdfAccessibility/repair.js';
import { buildCsv } from '../../../../utils/csv.js';
import { openPagesOf } from './repairOneFile.js';

/** Excel reads a CSV file as UTF-8 only when it starts with this. */
const BYTE_ORDER_MARK = '\uFEFF';

/** Where the report lies in the archive that is handed back. No file of a person gets these names. */
export const REPORT_FOLDER = 'accessibility-report';
export const REPORT_FILES = Object.freeze({
  csv: `${REPORT_FOLDER}/report.csv`,
  json: `${REPORT_FOLDER}/report.json`
});

/** What somebody has to know about the copy that is handed out. */
const NOTES = Object.freeze({
  protectionLost: 'protection-lost',
  changesMissing: 'changes-missing',
  original: 'original-instead'
});

const wordsFor = language =>
  (language?.toLowerCase().startsWith('de') ? de : en).accessibilityRepair;

/**
 * @param {Object} record
 * @param {Object[]} files - Documents of the files.
 * @param {(fileId: string) => Promise<Object|null>} contentOf - What is stored of a repaired file.
 * @param {Set<string>} [originals] - Ids of repaired files that are handed out as they came,
 *   because there is no copy.
 * @returns {Promise<Object>}
 */
export async function reportOf(record, files, contentOf, originals = new Set()) {
  const rows = [];
  for (const file of files) {
    const content = isRepaired(file.status) ? await contentOf(file.id) : null;
    const isOriginal = originals.has(file.id);
    const notes = [
      isOriginal && NOTES.original,
      content && !isOriginal && file.isProtectionLost && NOTES.protectionLost,
      content && !isOriginal && file.builtRevision !== file.revision && NOTES.changesMissing
    ].filter(Boolean);
    rows.push({
      path: file.path,
      status: file.status,
      ...(file.reason ? { reason: file.reason } : {}),
      pages: file.pages,
      pagesToCheck: content ? openPagesOf(content) : [],
      check: file.check || 'notChecked',
      ...(content?.report.check.rules?.length ? { checkRules: content.report.check.rules } : {}),
      ...(notes.length ? { notes } : {}),
      isInArchive: !file.isMissing
    });
  }
  return {
    id: record.id,
    createdAt: record.createdAt,
    finishedAt: record.finishedAt,
    counts: record.counts,
    files: rows
  };
}

/** @param {Object} report - Of `reportOf`. */
export function reportCsv(report, language) {
  const text = wordsFor(language);
  const reason = code => text.reasons[code] || text.reasons.other;
  return (
    BYTE_ORDER_MARK +
    buildCsv(
      ['file', 'status', 'reason', 'pages', 'pagesToCheck', 'details', 'check', 'notes'].map(
        key => text.report[key]
      ),
      report.files.map(file => [
        file.path,
        text.fileStatus[file.status],
        file.reason ? text.fileReasons[file.reason] || text.fileReasons.other : '',
        file.pages || '',
        file.pagesToCheck.length,
        file.pagesToCheck
          .map(
            ({ page, reasons }) => `${text.report.page} ${page}: ${reasons.map(reason).join(', ')}`
          )
          .join('; '),
        isRepaired(file.status) ? text.check[file.check] : '',
        (file.notes || []).map(note => text.notes[note]).join(' ')
      ])
    )
  );
}
