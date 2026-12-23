// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Excel file inside a chart. PowerPoint draws a chart from texts saved in
 * the chart itself, but shows this file for *Edit data* and then takes the
 * texts from it. So a chart text is changed in both places or in none.
 *
 * @module services/translation/engine/chartWorkbook
 */
import {
  REL_TYPES,
  childElements,
  descendants,
  firstChild,
  openPackage,
  readRels,
  readXmlPart,
  resolveTarget,
  writePackage,
  writeXmlPart
} from '../../documents/ooxml/opcPackage.js';

const relTypeEndsWith = end => rel => !rel.external && rel.type.endsWith(end);

/** `Sheet1!$B$1` or `'My sheet'!$A$2:$A$5`. */
const RANGE =
  /^(?:'((?:[^']|'')+)'|([^'!(),[\]]+))!\$?([A-Z]{1,3})\$?(\d{1,7})(?::\$?([A-Z]{1,3})\$?(\d{1,7}))?$/;
const CELL = /^([A-Z]{1,3})(\d{1,7})$/;

const columnNumber = letters =>
  [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0);

/** @returns {{ sheet: string, left: number, top: number, right: number, bottom: number } | null} */
function parseRange(formula) {
  const match = RANGE.exec(formula.trim());
  if (!match) return null;
  const [, quoted, plain, left, top, right = left, bottom = top] = match;
  return {
    sheet: quoted ? quoted.replaceAll("''", "'") : plain,
    left: columnNumber(left),
    top: Number(top),
    right: columnNumber(right),
    bottom: Number(bottom)
  };
}

/** The text of a shared or inline string, without the reading aid of Japanese texts. */
const richText = element =>
  descendants(element, 't')
    .filter(node => node.parentNode.localName !== 'rPh')
    .map(node => node.textContent)
    .join('');

/** The cells of a sheet that hold a text. */
function textCellsOf(doc, shared) {
  return descendants(doc, 'c').flatMap(element => {
    const type = element.getAttribute('t');
    const place = CELL.exec(element.getAttribute('r') || '');
    if (!place || (type !== 's' && type !== 'inlineStr')) return [];
    const text =
      type === 's'
        ? shared[Number(firstChild(element, 'v')?.textContent)]
        : richText(firstChild(element, 'is'));
    return [{ element, text, column: columnNumber(place[1]), row: Number(place[2]) }];
  });
}

/** Connect the header cells of a table with its column names: Excel repairs a file where they differ. */
function addTable(cells, doc) {
  const table = doc.documentElement;
  if (table.getAttribute('headerRowCount') === '0') return;
  const first = CELL.exec((table.getAttribute('ref') || '').split(':')[0]);
  if (!first) return;
  const names = childElements(firstChild(table, 'tableColumns'), 'tableColumn');
  names.forEach((name, index) => {
    const cell = cells.find(
      ({ column, row }) => row === Number(first[2]) && column === columnNumber(first[1]) + index
    );
    if (cell) Object.assign(cell, { name, names });
  });
}

function setText({ element }, text) {
  const doc = element.ownerDocument;
  const create = name => doc.createElementNS(element.namespaceURI, name);
  while (element.firstChild) element.removeChild(element.firstChild);
  const value = create('t');
  value.setAttribute('xml:space', 'preserve');
  value.textContent = text;
  const inline = create('is');
  inline.appendChild(value);
  element.appendChild(inline);
  element.setAttribute('t', 'inlineStr');
}

/** Whether the header cell can get this name: the names in a table are unique. */
const isFree = ({ name, names }, text) =>
  !name ||
  names.every(
    other =>
      other === name || other.getAttribute('name').toLowerCase() !== text.trim().toLowerCase()
  );

/**
 * @param {Buffer} bytes
 * @returns {Promise<{ find: Function, replace: Function, save: Function } | null>}
 *   Null when its texts cannot be changed safely: with formulas, a changed
 *   text could change a number (`SUMIF(…,"North",…)`).
 */
async function readWorkbook(bytes) {
  const zip = await openPackage(bytes);
  const main = (await readRels(zip, '')).find(rel => rel.type === REL_TYPES.officeDocument);
  if (!main) return null;
  const mainPart = resolveTarget('', main.target);
  const workbook = await readXmlPart(zip, mainPart);
  const rels = await readRels(zip, mainPart);
  const sharedRel = rels.find(relTypeEndsWith('/sharedStrings'));
  const sharedDoc =
    sharedRel && (await readXmlPart(zip, resolveTarget(mainPart, sharedRel.target)));
  const shared = sharedDoc ? childElements(sharedDoc.documentElement, 'si').map(richText) : [];

  const sheets = new Map();
  const parts = [];
  for (const sheet of descendants(workbook, 'sheet')) {
    const rel = rels.find(({ id }) => id === sheet.getAttribute('r:id'));
    if (!relTypeEndsWith('/worksheet')(rel || { type: '' })) continue;
    const part = resolveTarget(mainPart, rel.target);
    const doc = await readXmlPart(zip, part);
    if (!doc || descendants(doc, 'f').length) return null;
    const cells = textCellsOf(doc, shared);
    parts.push({ part, doc });
    for (const table of (await readRels(zip, part)).filter(relTypeEndsWith('/table'))) {
      const tablePart = resolveTarget(part, table.target);
      const tableDoc = await readXmlPart(zip, tablePart);
      if (!tableDoc) return null;
      if (descendants(tableDoc, 'calculatedColumnFormula').length) return null;
      addTable(cells, tableDoc);
      parts.push({ part: tablePart, doc: tableDoc });
    }
    sheets.set(sheet.getAttribute('name'), cells);
  }

  /** The cells of a range that hold this text; empty when it is not there or cannot be changed. */
  function find(text, formula) {
    const range = parseRange(formula);
    const found = ((range && sheets.get(range.sheet)) || []).filter(
      cell =>
        cell.text === text &&
        cell.column >= range.left &&
        cell.column <= range.right &&
        cell.row >= range.top &&
        cell.row <= range.bottom
    );
    return found.some(({ name }) => name && name.getAttribute('name') !== text) ? [] : found;
  }

  /** @returns {boolean} False, and nothing is changed, when a table would get two columns with one name. */
  function replace(cells, text) {
    if (!cells.every(cell => isFree(cell, text))) return false;
    for (const cell of cells) {
      setText(cell, text);
      cell.name?.setAttribute('name', text);
    }
    return true;
  }

  async function save() {
    for (const { part, doc } of parts) writeXmlPart(zip, part, doc);
    return writePackage(zip);
  }

  return { find, replace, save };
}

/** Like {@link readWorkbook}; a file that cannot be read cannot be changed either. */
export async function openChartWorkbook(bytes) {
  try {
    return await readWorkbook(bytes);
  } catch {
    return null;
  }
}
