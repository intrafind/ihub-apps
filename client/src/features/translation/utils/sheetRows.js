// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { plainText } from '../../../../../shared/documentTranslation/markers.js';

/** Rows on one page of a long sheet. */
export const ROWS_PER_PAGE = 100;

const NARROWEST_PX = 56;
const WIDEST_PX = 260;
const CHARACTER_PX = 7;
const PADDING_PX = 17;
const LINE_PX = 20;
const MOST_LINES = 5;

/** What stays as it is in the file, although there is a translation. */
const TAKEN_BACK = new Set(['sameAsAnother', 'textDoesNotFit', 'untranslated']);

/** What stands in the translated file for a text. */
export const textInFile = text =>
  plainText(text.findings.some(({ code }) => TAKEN_BACK.has(code)) ? text.source : text.text);

/** The width of a column on the screen, from its width in characters. */
export const columnPixels = ({ width }) =>
  Math.min(WIDEST_PX, Math.max(NARROWEST_PX, Math.round(width * CHARACTER_PX) + PADDING_PX));

const linesOf = (text, pixels) =>
  Math.max(1, Math.ceil((text.length * CHARACTER_PX) / Math.max(1, pixels - PADDING_PX)));

/**
 * The rows of one page with what both sides show. A row is as high on both
 * sides, so they can scroll together.
 *
 * @param {Object} sheet - As `GET …/sheets/{part}` returns it.
 * @param {Map<number, Object>} texts - By id.
 * @param {number} page - From 1.
 */
export function rowsOf(sheet, texts, page) {
  const at = new Map(sheet.columns.map(({ number }, index) => [number, index]));
  const pixels = sheet.columns.map(columnPixels);
  return sheet.rows
    .slice((page - 1) * ROWS_PER_PAGE, page * ROWS_PER_PAGE)
    .map(({ number, cells }) => {
      let lines = 1;
      const shown = cells.map(cell => {
        const text = texts.get(cell.id);
        const original = text ? plainText(text.source) : cell.text || '';
        const translation = text ? textInFile(text) : original;
        const index = at.get(cell.column);
        // Merged cells: only the columns that are shown.
        const span = cell.span
          ? sheet.columns.filter(
              column => column.number >= cell.column && column.number < cell.column + cell.span
            ).length
          : 1;
        const room = pixels.slice(index, index + span).reduce((sum, width) => sum + width, 0);
        lines = Math.max(lines, linesOf(original, room), linesOf(translation, room));
        return { ...cell, index, span, text, original, translation };
      });
      return { number, cells: shown, height: Math.min(lines, MOST_LINES) * LINE_PX + 12 };
    });
}

/** The page on which a text stands first, or null. */
export function pageOfText(sheet, id) {
  const at = sheet.rows.findIndex(({ cells }) => cells.some(cell => cell.id === id));
  return at === -1 ? null : Math.floor(at / ROWS_PER_PAGE) + 1;
}
