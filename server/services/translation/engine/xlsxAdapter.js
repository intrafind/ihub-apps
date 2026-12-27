// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Excel: the texts of a workbook, and the workbook with other texts.
 *
 * A text to translate is an entry of the dictionary, not a cell: the same
 * words get one translation in the whole file, or formulas that compare them
 * would calculate something else.
 *
 * @module services/translation/engine/xlsxAdapter
 */
import {
  assertWellFormed,
  childElements,
  firstChild,
  writePackage
} from '../../documents/ooxml/opcPackage.js';
import { plainText } from '../../../../shared/documentTranslation/markers.js';
import { decoded } from './excelCells.js';
import { columnName } from './excelFormula.js';
import { calculateOnOpen, needsWiderColumn, readColumns, readStyles } from './excelLayout.js';
import { ExcelWorkbook } from './excelWorkbook.js';
import { onUploadedFile, openOfficeFile } from './openOfficeFile.js';

/** Shown in the check; what lies below is translated all the same. */
const MAX_ROWS_SHOWN = 1000;
const MAX_COLUMNS_SHOWN = 50;

/** What an entry is, the more special first. */
const KIND_ORDER = ['columnTitle', 'cell', 'list', 'formula'];

async function openTexts(bytes) {
  const { zip, mainPart } = await openOfficeFile(bytes, {
    program: 'Excel',
    extension: 'xlsx',
    mainPart: /(^|\/)workbook\d*\.xml$/i
  });
  const workbook = await new ExcelWorkbook(zip, mainPart).read();
  const texts = [
    ...workbook.dictionary.open().map(entry => ({
      entry,
      part: entry.part,
      kind: KIND_ORDER.find(kind => entry.kinds.has(kind)),
      source: entry.read.source
    })),
    ...workbook.ownTexts
  ].sort((a, b) => a.part - b.part);
  texts.forEach((text, index) => {
    text.id = index + 1;
    if (text.entry) text.entry.id = text.id;
  });
  return { zip, workbook, texts };
}

const nameOfCell = ({ row, column }) => `${columnName(column)}${row}`;
/** As a formula names it: `Costs!A2`, `'Costs 2026'!A2`. */
const nameWithSheet = (cell, { name }) =>
  `${/^[\p{L}_][\p{L}\p{N}_.]*$/u.test(name) ? name : `'${name.replaceAll("'", "''")}'`}!${nameOfCell(cell)}`;

/** Where the texts of a segment stand: its first cell, how many there are, and on which sheets. */
function placesOf({ entry, part }, partsOfTexts) {
  const others = [...(partsOfTexts.get(entry) || [])].filter(other => other !== part);
  const first = entry?.cells.find(cell => cell.part === part) || entry?.cells[0];
  if (!first) return others.length ? { alsoIn: others } : {};
  return {
    cell: nameOfCell(first),
    ...(entry.cells.length > 1 ? { cells: entry.cells.length } : {}),
    ...(others.length ? { alsoIn: others } : {})
  };
}

/**
 * A cell as the check shows it: `id` of a text that is translated, else `text`;
 * `isResult` of a formula, `isNumber` for the right side of the column.
 */
function shownCell(cell, { dictionary, reader, styles }) {
  const { element, string, formula, type } = cell;
  const isResult = Boolean(formula);
  if (string) {
    const id = dictionary.get(string.raw)?.id;
    return id && string.read ? { id } : { text: decoded(string.raw) };
  }
  const value = firstChild(element, 'v')?.textContent || '';
  if (!value) return null;
  if (type === 'str') {
    const id = formula && reader.isJoined(formula) ? undefined : dictionary.get(value)?.id;
    return { ...(id ? { id } : { text: decoded(value) }), isResult };
  }
  if (type === 'b') return { text: value === '1' ? 'TRUE' : 'FALSE', isResult };
  if (type === 'e') return { text: value, isResult };
  return { text: styles.shown(cell, value), isNumber: true, isResult };
}

/** A sheet as a table: only columns and rows with something in them. */
function tableOf(sheet, workbook, styles) {
  const about = { name: sheet.name, ...(sheet.isHidden ? { isHidden: true } : {}) };
  if (!sheet.hasCells) return { ...about, columns: [], rows: [] };
  const layout = readColumns(sheet.doc);
  const rows = new Map();
  const used = new Set();
  let isCut = false;
  for (const cell of sheet.cells) {
    const shown = shownCell(cell, { ...workbook, styles });
    if (!shown || (shown.text !== undefined && !shown.text.trim())) continue;
    if (cell.column > MAX_COLUMNS_SHOWN || (!rows.has(cell.row) && rows.size >= MAX_ROWS_SHOWN)) {
      isCut = true;
      continue;
    }
    used.add(cell.column);
    if (!rows.has(cell.row)) rows.set(cell.row, []);
    const merge = layout.mergeAt(cell);
    const span = merge ? merge.right - merge.left + 1 : 1;
    rows.get(cell.row).push({
      column: cell.column,
      ...(span > 1 ? { span } : {}),
      ...Object.fromEntries(Object.entries(shown).filter(([, value]) => value !== false))
    });
  }
  return {
    ...about,
    columns: [...used]
      .sort((a, b) => a - b)
      .map(number => ({ number, name: columnName(number), width: layout.widthOf(number) })),
    rows: [...rows]
      .sort(([a], [b]) => a - b)
      .map(([number, cells]) => ({ number, cells: cells.sort((a, b) => a.column - b.column) })),
    ...(isCut ? { isCut } : {})
  };
}

const stylesOf = workbook => {
  const settings = firstChild(workbook.workbook.documentElement, 'workbookPr');
  return readStyles(workbook.stylesDoc, {
    isDate1904: ['1', 'true'].includes(settings?.getAttribute('date1904'))
  });
};

/**
 * Read the texts of a workbook.
 *
 * @param {Buffer|Uint8Array} bytes
 * @returns {Promise<{ segments: Object[], parts: number, words: number,
 *   leftOut: Record<string, number>, sheets: Object[] }>} A part is a sheet. A segment stands for
 *   every place with its words. `sheets`: the tables for the check.
 * @throws {TranslationError} For a file that cannot be translated.
 */
export function readXlsx(bytes) {
  return onUploadedFile(async () => {
    const { workbook, texts } = await openTexts(bytes);
    const partsOfTexts = workbook.partsOfTexts();
    const segments = texts.map(text => {
      const { id, part, kind, source } = text;
      return { id, part, kind, source, ...placesOf(text, partsOfTexts) };
    });
    const words = segments.reduce(
      (sum, { source }) => sum + (plainText(source).match(/\S+/g)?.length || 0),
      0
    );
    const styles = stylesOf(workbook);
    return {
      segments,
      parts: workbook.sheets.length,
      words,
      leftOut: workbook.countLeftOut(),
      sheets: workbook.sheets.map(sheet => tableOf(sheet, workbook, styles))
    };
  });
}

/**
 * Columns in which a translation is cut off. One finding per column, at its
 * longest text: a wider column helps all of them at once.
 */
function narrowColumns(workbook, translations) {
  const { dictionary } = workbook;
  const styles = stylesOf(workbook);
  const found = new Map();
  for (const sheet of workbook.sheets.filter(({ hasCells }) => hasCells)) {
    const columns = readColumns(sheet.doc);
    sheet.cells.forEach((cell, index) => {
      const entry = cell.string?.read && dictionary.get(cell.string.raw);
      if (!entry || !translations.has(entry)) return;
      const next = sheet.cells[index + 1];
      const isNextUsed =
        next?.row === cell.row &&
        next.column === (columns.mergeAt(cell)?.right ?? cell.column) + 1 &&
        childElements(next.element).length > 0;
      const before = decoded(cell.string.raw);
      const after = decoded(dictionary.textFor(cell.string.raw, entry, translations.get(entry)));
      const style = styles.styleOf(cell);
      if (!needsWiderColumn(cell, before, after, { columns, style, isNextUsed })) return;
      const key = `${sheet.number}:${cell.column}`;
      const column = found.get(key);
      const count = (column?.count || 0) + 1;
      const isLonger = !column || after.length > column.length;
      found.set(
        key,
        isLonger ? { entry, cell, sheet, count, length: after.length } : { ...column, count }
      );
    });
  }
  return [...found.values()].map(({ entry, cell, sheet, count }) => ({
    code: 'columnTooNarrow',
    part: entry.part,
    id: entry.id,
    // The text can stand on another sheet first.
    cell: sheet.number === entry.part ? nameOfCell(cell) : nameWithSheet(cell, sheet),
    count
  }));
}

/**
 * Write a workbook with translated texts. A text without a translation stays,
 * and so does one whose translation would change what a formula finds.
 *
 * @param {Buffer|Uint8Array} bytes - The same file `readXlsx` read.
 * @param {Map<number, string>} translations - By segment id.
 * @returns {Promise<{ buffer: Buffer, findings: Array<{ code: string, part: number, id: number }> }>}
 */
export function buildXlsx(bytes, translations) {
  return onUploadedFile(async () => {
    const { zip, workbook, texts } = await openTexts(bytes);
    const findings = [];
    const byEntry = new Map();
    for (const { id, part, entry, write } of texts) {
      if (!translations.has(id)) continue;
      if (entry) byEntry.set(entry, translations.get(id));
      else if (!write(translations.get(id))) findings.push({ code: 'textDoesNotFit', part, id });
    }
    const takenBack = workbook.dictionary.takeBack(byEntry, workbook);
    for (const [{ id, part }, code] of takenBack) findings.push({ code, part, id });
    findings.push(...narrowColumns(workbook, byEntry));
    workbook.dictionary.write(byEntry);
    workbook.writeResults(byEntry);
    calculateOnOpen(workbook.workbook);
    await workbook.save();
    await assertWellFormed(zip);
    return { buffer: await writePackage(zip), findings: findings.sort((a, b) => a.id - b.id) };
  });
}
