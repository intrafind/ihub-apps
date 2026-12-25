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

const CELL = /^([A-Z]{1,3})(\d{1,7})$/;

const columnNumber = letters =>
  [...letters].reduce((sum, letter) => sum * 26 + letter.codePointAt(0) - 64, 0);

/** The name of a sheet in a formula: `Sheet1` or `'My sheet'`; null for another file, `[1]Sheet1`. */
function sheetName(text) {
  const quoted = /^'(.+)'$/.exec(text);
  const name = quoted ? quoted[1].replaceAll("''", "'") : text;
  return /[[\]]/.test(name) || (!quoted && /[(),']/.test(name)) ? null : name;
}

/**
 * Read `Sheet1!$B$1` or `'My sheet'!$A$2:$A$5`.
 *
 * @returns {{ sheet: string, left: number, top: number, right: number, bottom: number } | null}
 */
function parseRange(formula) {
  const text = formula.trim();
  const split = text.lastIndexOf('!');
  const sheet = sheetName(text.slice(0, Math.max(0, split)));
  const corners = text
    .slice(split + 1)
    .split(':')
    .map(corner => CELL.exec(corner.replaceAll('$', '')));
  if (!sheet || corners.length > 2 || corners.includes(null)) return null;
  const [from, to = from] = corners;
  return {
    sheet,
    left: columnNumber(from[1]),
    top: Number(from[2]),
    right: columnNumber(to[1]),
    bottom: Number(to[2])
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
    // As it was in the original: another chart can have changed the column since.
    if (cell) Object.assign(cell, { name, names, nameText: name.getAttribute('name') });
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

/** @returns {boolean} False, and nothing is changed, when a table would get two columns with one name. */
function replace(cells, text) {
  if (!cells.every(cell => isFree(cell, text))) return false;
  for (const cell of cells) {
    setText(cell, text);
    cell.name?.setAttribute('name', text);
  }
  return true;
}

/** The texts of the shared strings, in their order. */
async function sharedTexts(zip, mainPart, rels) {
  const rel = rels.find(relTypeEndsWith('/sharedStrings'));
  const doc = rel && (await readXmlPart(zip, resolveTarget(mainPart, rel.target)));
  return doc ? childElements(doc.documentElement, 'si').map(richText) : [];
}

/**
 * Read a sheet and its tables.
 *
 * @returns {Promise<{ cells: Object[], parts: Array<{ part: string, doc: Document }> } | null>}
 *   Null when it has formulas or cannot be read.
 */
async function readSheet(zip, part, shared) {
  const doc = await readXmlPart(zip, part);
  if (!doc || descendants(doc, 'f').length) return null;
  const cells = textCellsOf(doc, shared);
  const parts = [{ part, doc }];
  for (const rel of (await readRels(zip, part)).filter(relTypeEndsWith('/table'))) {
    const tablePart = resolveTarget(part, rel.target);
    const table = await readXmlPart(zip, tablePart);
    if (!table || descendants(table, 'calculatedColumnFormula').length) return null;
    addTable(cells, table);
    parts.push({ part: tablePart, doc: table });
  }
  return { cells, parts };
}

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
  const shared = await sharedTexts(zip, mainPart, rels);

  const sheets = new Map();
  const parts = [];
  for (const sheet of descendants(workbook, 'sheet')) {
    const rel = rels.find(({ id }) => id === sheet.getAttribute('r:id'));
    if (!relTypeEndsWith('/worksheet')(rel || { type: '' })) continue;
    const read = await readSheet(zip, resolveTarget(mainPart, rel.target), shared);
    if (!read) return null;
    parts.push(...read.parts);
    sheets.set(sheet.getAttribute('name'), read.cells);
  }

  /** The cells of a range that hold this text in the original; empty when it is not there or cannot be changed. */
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
    return found.some(({ name, nameText }) => name && nameText !== text) ? [] : found;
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
