// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How the cells of a workbook look: numbers as the person sees them, and
 * whether a text fits its column.
 *
 * @module services/translation/engine/excelLayout
 */
import { SSF } from 'xlsx';
import { childElements, descendants, firstChild } from '../../documents/ooxml/opcPackage.js';
import { rangeOf } from './excelFormula.js';
import { measureParagraphs } from './textMeasure.js';

/** Of a new workbook, in characters. */
const DEFAULT_WIDTH = 8.43;
const DEFAULT_FONT = { size: 11, family: 'Calibri', bold: false };

const numberOf = (element, name, otherwise) => {
  const value = Number.parseFloat(element?.getAttribute(name) ?? '');
  return Number.isFinite(value) ? value : otherwise;
};

/** A width in characters of the normal font as points. */
const pointsOf = characters => (characters * 7 + 5) * 0.75;

/** @param {Document|null} doc - The styles of the workbook. */
export function readStyles(doc, { isDate1904 = false } = {}) {
  const root = doc?.documentElement;
  const listOf = name => childElements(firstChild(root, name));
  const formats = new Map(
    listOf('numFmts').map(format => [
      Number(format.getAttribute('numFmtId')),
      format.getAttribute('formatCode')
    ])
  );
  const fonts = listOf('fonts').map(font => {
    const bold = firstChild(font, 'b');
    return {
      size: numberOf(firstChild(font, 'sz'), 'val', DEFAULT_FONT.size),
      family: firstChild(font, 'name')?.getAttribute('val') || DEFAULT_FONT.family,
      bold: Boolean(bold) && !['0', 'false'].includes(bold.getAttribute('val'))
    };
  });
  const styles = listOf('cellXfs').map(style => {
    const alignment = firstChild(style, 'alignment');
    const isOn = name => ['1', 'true'].includes(alignment?.getAttribute(name));
    return {
      format: Number(style.getAttribute('numFmtId') || 0),
      font: fonts[Number(style.getAttribute('fontId') || 0)] || DEFAULT_FONT,
      wraps: isOn('wrapText'),
      // Turned text and text that shrinks need no wider column.
      isFlexible: isOn('shrinkToFit') || numberOf(alignment, 'textRotation', 0) !== 0
    };
  });
  const styleOf = cell =>
    styles[Number(cell.element.getAttribute('s') || 0)] || {
      format: 0,
      font: DEFAULT_FONT,
      wraps: false,
      isFlexible: false
    };
  return {
    styleOf,
    /** `46023` as `1/1/26`, `0.5` as `50%`. */
    shown(cell, value) {
      const { format } = styleOf(cell);
      try {
        return SSF.format(formats.get(format) ?? format, Number(value), {
          date1904: isDate1904
        }).trim();
      } catch {
        return value;
      }
    }
  };
}

/** The widths of the columns of a sheet and its merged cells. */
export function readColumns(doc) {
  const root = doc.documentElement;
  const format = firstChild(root, 'sheetFormatPr');
  const standard = numberOf(
    format,
    'defaultColWidth',
    numberOf(format, 'baseColWidth', DEFAULT_WIDTH)
  );
  const columns = childElements(firstChild(root, 'cols'), 'col').map(column => ({
    from: numberOf(column, 'min', 1),
    to: numberOf(column, 'max', 1),
    width: numberOf(column, 'width', standard),
    isHidden: ['1', 'true'].includes(column.getAttribute('hidden'))
  }));
  const columnAt = number => columns.find(({ from, to }) => number >= from && number <= to);
  const merged = new Map(
    childElements(firstChild(root, 'mergeCells'), 'mergeCell').map(merge => {
      const area = rangeOf(merge.getAttribute('ref'));
      return [`${area.top}:${area.left}`, area];
    })
  );
  return {
    /** In characters. */
    widthOf: number => columnAt(number)?.width ?? standard,
    isHidden: number => columnAt(number)?.isHidden || false,
    mergeAt: cell => merged.get(`${cell.row}:${cell.column}`)
  };
}

/**
 * Whether a text is cut off in its cell: a text on one line when the next cell
 * is used, a text on several lines when one word is wider than the column.
 */
function isCutOff(text, { width, wraps, font }) {
  const paragraphs = text
    .split('\n')
    .map(line => ({ runs: [{ text: line, ...font }], size: font.size, family: font.family }));
  if (wraps) return measureParagraphs(paragraphs, width).brokenWords > 0;
  return measureParagraphs(paragraphs, Number.POSITIVE_INFINITY).width > width * 1.02;
}

/**
 * @param {Object} cell
 * @param {string} before - Its text in the original.
 * @param {string} after - Its translation.
 * @param {{ columns: Object, style: Object, isNextUsed: boolean }} where
 * @returns {boolean} Whether the translation is cut off and the original was not.
 */
export function needsWiderColumn(cell, before, after, { columns, style, isNextUsed }) {
  if (style.isFlexible || (!style.wraps && !isNextUsed)) return false;
  const merge = columns.mergeAt(cell);
  let width = 0;
  for (let column = cell.column; column <= (merge?.right ?? cell.column); column += 1) {
    if (!columns.isHidden(column)) width += pointsOf(columns.widthOf(column));
  }
  if (!width) return false;
  const room = { width, wraps: style.wraps, font: style.font };
  return isCutOff(after, room) && !isCutOff(before, room);
}

/** `<calcPr>` stands before these in a workbook. */
const AFTER_CALCULATION = new Set([
  'oleSize',
  'customWorkbookViews',
  'pivotCaches',
  'smartTagPr',
  'smartTagTypes',
  'webPublishing',
  'fileRecoveryPr',
  'webPublishObjects',
  'extLst'
]);

/** Excel calculates everything again when it opens the file. */
export function calculateOnOpen(workbook) {
  const root = workbook.documentElement;
  let settings = descendants(root, 'calcPr')[0];
  if (!settings) {
    const prefix = root.prefix ? `${root.prefix}:` : '';
    settings = workbook.createElementNS(root.namespaceURI, `${prefix}calcPr`);
    const next = childElements(root).find(({ localName }) => AFTER_CALCULATION.has(localName));
    root.insertBefore(settings, next || null);
  }
  settings.setAttribute('fullCalcOnLoad', '1');
}
