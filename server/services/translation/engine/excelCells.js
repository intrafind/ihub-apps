// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The cells of an Excel sheet, and the texts in them.
 *
 * @module services/translation/engine/excelCells
 */
import { childElements, firstChild } from '../../documents/ooxml/opcPackage.js';
import { columnNumber, parseFormula, parseLoosely, rangeOf } from './excelFormula.js';
import { markText, piecesFor, splitAtReserved } from './markedText.js';

const LETTERS = /\p{L}/u;
/** Excel writes some characters as their number: `_x000D_`. */
const ENCODED = /_x([0-9A-Fa-f]{4})_/g;
/** What ends a line in a cell. */
const LINE_END = /((?:_x000[Dd]_|\r){0,2}(?:\n|_x000[Aa]_))/;

/** A text as the person sees it in the cell. */
export const decoded = text =>
  text
    .replace(ENCODED, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/\r\n?/g, '\n');

/** The parts of a text: words, and the ends of its lines, which stay where they are. */
function piecesOf(runs) {
  return runs.flatMap(({ text, ...rest }) =>
    text
      .split(LINE_END)
      .filter(Boolean)
      .map(part => (LINE_END.test(part) ? { ...rest, literal: part } : { ...rest, text: part }))
  );
}

function lookOf(run) {
  const props = firstChild(run, 'rPr');
  return props
    ? childElements(props)
        .map(child => child.toString().replace(/ xmlns(:\w+)?="[^"]*"/g, ''))
        .sort((a, b) => a.localeCompare(b))
        .join('')
    : '';
}

/** Read a list of runs; a marker that stands in the text itself stays as it is. */
function readRuns(runs) {
  const pieces = [];
  let texts = [];
  const endTexts = () => {
    pieces.push(...splitAtReserved(texts));
    texts = [];
  };
  for (const piece of piecesOf(runs)) {
    if (piece.text) {
      texts.push(piece);
      continue;
    }
    endTexts();
    pieces.push(piece);
  }
  endTexts();
  return markText(pieces, { isLink: () => false });
}

/** A text without formatting, as `markText` gives it; null without letters. */
export const readPlain = raw =>
  LETTERS.test(decoded(raw)) ? readRuns([{ text: raw, look: '' }]) : null;

/** The translated words, with the ends of lines and without formatting. */
export const wordsFor = (read, translation) =>
  piecesFor({ ...read, lead: '', tail: '' }, translation)
    .map(({ text }) => text ?? '')
    .join('');

/** The text of a shared or inline string, without the reading aid of Japanese texts. */
function stringOf(element) {
  const runs = childElements(element, 'r');
  return runs.length
    ? runs.map(run => ({
        run,
        look: lookOf(run),
        text: firstChild(run, 't')?.textContent || ''
      }))
    : [{ look: '', text: firstChild(element, 't')?.textContent || '' }];
}

/**
 * A shared string (`si`) or the string in a cell (`is`).
 *
 * @param {Element} element
 * @returns {{ raw: string, read: Object|null, write: (words: string, marked?: string) => void }}
 *   `marked`: the translation with the markers of this text, for its formatting.
 */
export function readString(element) {
  const runs = stringOf(element);
  const raw = runs.map(({ text }) => text).join('');
  const read = LETTERS.test(decoded(raw)) ? readRuns(runs) : null;
  return {
    raw,
    read,
    write(words, marked) {
      const doc = element.ownerDocument;
      const prefix = element.prefix ? `${element.prefix}:` : '';
      const textNode = text => {
        const node = doc.createElementNS(element.namespaceURI, `${prefix}t`);
        node.setAttribute('xml:space', 'preserve');
        node.textContent = text;
        return node;
      };
      const pieces =
        marked === undefined
          ? [{ piece: read.main, text: words }]
          : piecesFor(read, marked).map(({ piece, text }) => ({ piece, text }));
      while (element.firstChild) element.removeChild(element.firstChild);
      if (!pieces.some(({ piece }) => piece.run)) {
        element.appendChild(textNode(pieces.map(({ text }) => text).join('')));
        return;
      }
      for (const { piece, text } of pieces) {
        const run = doc.createElementNS(element.namespaceURI, `${prefix}r`);
        const props = firstChild(piece.run, 'rPr');
        if (props) run.appendChild(props.cloneNode(true));
        run.appendChild(textNode(text));
        element.appendChild(run);
      }
    }
  };
}

/** A text that stands in the cell itself, as programs other than Excel write it. */
function readValue(element) {
  const raw = element?.textContent;
  if (!raw) return null;
  return {
    raw,
    read: readPlain(raw),
    write: words => {
      element.textContent = words;
    }
  };
}

/** The first index whose value is not smaller; the list is sorted. */
function firstFrom(list, value) {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (list[middle] < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The next place in a list from here on that has not been closed. */
function openFrom(nextOf, at) {
  let end = at;
  while (nextOf.has(end)) end = nextOf.get(end);
  // The way there is shorter the next time.
  for (let step = at; step !== end;) {
    const next = nextOf.get(step);
    nextOf.set(step, end);
    step = next;
  }
  return end;
}

/** Cells by column, to go through a range of them without looking at the whole sheet. */
class Columns {
  constructor() {
    this.byColumn = new Map();
    this.closed = new Map();
  }

  add(cell) {
    if (!this.byColumn.has(cell.column)) this.byColumn.set(cell.column, []);
    this.byColumn.get(cell.column).push(cell);
  }

  /** Once every cell is there; Excel writes rows in order, other programs may not. */
  sort() {
    this.numbers = [...this.byColumn.keys()].sort((a, b) => a - b);
    this.rows = new Map();
    for (const [number, cells] of this.byColumn) {
      cells.sort((a, b) => a.row - b.row);
      this.rows.set(
        number,
        cells.map(({ row }) => row)
      );
    }
  }

  /** The columns of an area, each with its first and last place there. */
  *stretches({ left, right, top, bottom }) {
    for (let at = firstFrom(this.numbers, left); this.numbers[at] <= right; at += 1) {
      const number = this.numbers[at];
      const rows = this.rows.get(number);
      const from = firstFrom(rows, top);
      const to = firstFrom(rows, bottom + 1);
      if (from < to) yield { number, cells: this.byColumn.get(number), from, to };
    }
  }

  /** By column, then by row. */
  in(area) {
    return [...this.stretches(area)].flatMap(({ cells, from, to }) => cells.slice(from, to));
  }

  hasIn(area) {
    return !this.stretches(area).next().done;
  }

  /**
   * Whether one of the cells passes. A cell that does not is never asked again
   * for the same `question`: `COUNTIF(A$2:A2,A2)` filled down asks for the same
   * cells in every row.
   *
   * @param {Object} area
   * @param {string} question
   * @param {(cell: Object) => boolean|undefined} passes - undefined: not known yet.
   */
  some(area, question, passes) {
    for (const { number, cells, from, to } of this.stretches(area)) {
      const key = `${question}:${number}`;
      if (!this.closed.has(key)) this.closed.set(key, new Map());
      const nextOf = this.closed.get(key);
      for (let at = openFrom(nextOf, from); at < to; at = openFrom(nextOf, at + 1)) {
        const answer = passes(cells[at]);
        if (answer) return true;
        if (answer === false) nextOf.set(at, at + 1);
      }
    }
    return false;
  }
}

const CELL = /^([A-Z]{1,3})(\d{1,7})$/;

/** Every formula in a sheet as a tree; cells that share one share the tree. */
function formulaReader(sheet) {
  const shared = new Map();
  const treeOf = text => parseFormula(text) || parseLoosely(text);
  return (element, { row, column }) => {
    const text = element.textContent;
    const index = element.getAttribute('t') === 'shared' ? element.getAttribute('si') : null;
    const base = { sheet, element, text };
    if (index === null) return text ? { ...base, tree: treeOf(text) } : null;
    if (text) {
      const formula = { ...base, tree: treeOf(text) };
      shared.set(index, { formula, row, column });
      return formula;
    }
    const first = shared.get(index);
    if (!first) return null;
    return {
      sheet,
      tree: first.formula.tree,
      // The text stands only in the first of the cells.
      owner: first.formula,
      down: row - first.row,
      across: column - first.column
    };
  };
}

/**
 * Read a sheet.
 *
 * @param {Document} doc
 * @param {Object[]} strings - The shared strings, from {@link readString}.
 * @param {{ index: number, name: string }} about
 */
export function readCells(doc, strings, about) {
  const sheet = { ...about, doc, cells: [] };
  const texts = new Columns();
  const formulas = new Columns();
  const formulaOf = formulaReader(sheet);
  let row = 0;
  for (const rowElement of childElements(firstChild(doc.documentElement, 'sheetData'), 'row')) {
    row = Number(rowElement.getAttribute('r')) || row + 1;
    let column = 0;
    for (const element of childElements(rowElement, 'c')) {
      const place = CELL.exec(element.getAttribute('r') || '');
      column = place ? columnNumber(place[1]) : column + 1;
      const cell = { element, row, column, type: element.getAttribute('t') || 'n' };
      const formula = firstChild(element, 'f');
      if (formula) {
        cell.formula = formulaOf(formula, cell);
        if (cell.formula) formulas.add({ row, column, formula: cell.formula });
      } else if (cell.type === 's') {
        cell.string = strings[Number(firstChild(element, 'v')?.textContent)];
      } else if (cell.type === 'inlineStr') {
        const inline = firstChild(element, 'is');
        cell.string = inline && readString(inline);
      } else if (cell.type === 'str') {
        cell.string = readValue(firstChild(element, 'v'));
      }
      if (cell.string?.read) texts.add({ row, column, raw: cell.string.raw });
      sheet.cells.push(cell);
    }
  }
  texts.sort();
  formulas.sort();
  return Object.assign(sheet, {
    texts,
    formulas,
    textsIn: area => texts.in(area),
    hasTextIn: area => texts.hasIn(area),
    hasFormulaIn: area => formulas.hasIn(area)
  });
}

/**
 * A table, for formulas such as `=SUM(Sales[Amount])`.
 *
 * @param {Document} doc
 * @param {Object} sheet
 */
export function readTable(doc, sheet) {
  const table = doc.documentElement;
  const area = rangeOf(table.getAttribute('ref'));
  const columns = childElements(firstChild(table, 'tableColumns'), 'tableColumn');
  const names = columns.map(column => decoded(column.getAttribute('name') || '').toLowerCase());
  const hasHeader = table.getAttribute('headerRowCount') !== '0';
  return {
    name: table.getAttribute('displayName') || table.getAttribute('name') || '',
    doc,
    sheet,
    columns,
    hasHeader,
    ...area,
    columnAt: name => names.indexOf(decoded(name).toLowerCase()),
    isLinked:
      Boolean(table.getAttribute('tableType')) ||
      columns.some(column => column.getAttribute('queryTableFieldId'))
  };
}

/** The ranges of an `sqref`: `A1:B5 D2`. */
export const rangesOfRef = text => text.trim().split(/\s+/).filter(Boolean).map(rangeOf);
