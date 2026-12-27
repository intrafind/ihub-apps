// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An Excel formula as a tree. Every text and every column name keeps its
 * place in the formula, so it can be replaced without touching the rest.
 *
 * Formulas are stored in English, with commas, in every language of Excel.
 *
 * @module services/translation/engine/excelFormula
 */

export const MAX_ROW = 1_048_576;
export const MAX_COLUMN = 16_384;

export const columnNumber = letters =>
  [...letters].reduce((sum, letter) => sum * 26 + letter.codePointAt(0) - 64, 0);

export function columnName(number) {
  let name = '';
  for (let rest = number; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    name = String.fromCodePoint(65 + ((rest - 1) % 26)) + name;
  }
  return name;
}

const CORNER = /^(\$?)([A-Z]{1,3})?(\$?)(\d{1,7})?$/;

/** One corner of a range: `$B$2`, `$B` of a whole column, `$2` of a whole row. */
function cornerOf(text) {
  const [, first, letters, second, digits] = CORNER.exec(text);
  return {
    column: letters ? columnNumber(letters) : null,
    row: digits ? Number(digits) : null,
    fixedColumn: Boolean(letters && first),
    fixedRow: Boolean(letters ? second : first)
  };
}

/** Read `B2`, `$B$2:$D$9`, `B:D` or `2:9`. */
export function rangeOf(text) {
  const [from, to = from] = text.toUpperCase().split(':').map(cornerOf);
  return {
    left: Math.min(from.column ?? 1, to.column ?? MAX_COLUMN),
    right: Math.max(from.column ?? 1, to.column ?? MAX_COLUMN),
    top: Math.min(from.row ?? 1, to.row ?? MAX_ROW),
    bottom: Math.max(from.row ?? 1, to.row ?? MAX_ROW),
    fixed: {
      left: from.fixedColumn || from.column === null,
      right: to.fixedColumn || to.column === null,
      top: from.fixedRow || from.row === null,
      bottom: to.fixedRow || to.row === null
    }
  };
}

const NAME = String.raw`[\p{L}_\\][\p{L}\p{N}_.\\?]*`;
const CELL = String.raw`\$?[A-Za-z]{1,3}\$?\d{1,7}`;
const NOT_A_NAME = String.raw`(?![\p{L}\p{N}_.(![])`;

/** The first one that matches wins. */
const TOKENS = [
  ['space', /[ \t\r\n]+/uy],
  ['text', /"(?:[^"]|"")*"/uy],
  ['error', /#(?:REF!|N\/A|NAME\?|DIV\/0!|VALUE!|NUM!|NULL!|SPILL!|CALC!|GETTING_DATA)/uy],
  ['sheet', /(?:'(?:[^']|'')+'|(?:\[\d+\])?[\p{L}\p{N}_.\\]+(?::[\p{L}\p{N}_.\\]+)?|\[\d+\])!/uy],
  [
    'range',
    new RegExp(
      `(?:${CELL}(?::${CELL})?|\\$?[A-Za-z]{1,3}:\\$?[A-Za-z]{1,3}|\\$?\\d{1,7}:\\$?\\d{1,7})${NOT_A_NAME}`,
      'uy'
    )
  ],
  ['number', /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/uy],
  ['call', new RegExp(String.raw`${NAME}\(`, 'uy')],
  ['table', new RegExp(String.raw`${NAME}(?=\[)`, 'uy')],
  ['name', new RegExp(NAME, 'uy')],
  ['sign', /<=|>=|<>|[-=<>+*/^&%,;(){}@#:]/uy]
];

class FormulaError extends Error {}

function tokensOf(formula) {
  const tokens = [];
  let at = 0;
  while (at < formula.length) {
    let found = null;
    for (const [type, pattern] of TOKENS) {
      pattern.lastIndex = at;
      const match = pattern.exec(formula);
      if (match) {
        found = { type, text: match[0], from: at, to: at + match[0].length };
        break;
      }
    }
    if (!found) throw new FormulaError(`Unknown sign at ${at}`);
    if (found.type === 'table') Object.assign(found, columnsAt(formula, found.to));
    tokens.push(found);
    at = found.to;
  }
  return tokens;
}

/** The square brackets after the name of a table: `[Amount]`, `[[#Headers],[Amount]:[Tax]]`. */
function columnsAt(formula, start) {
  const items = [];
  let depth = 0;
  let from = start + 1;
  let at = start;
  const end = () => {
    if (at > from) items.push({ from, to: at });
  };
  for (; at < formula.length; at += 1) {
    const char = formula[at];
    if (char === "'") at += 1;
    else if (char === '[') {
      depth += 1;
      from = at + 1;
    } else if (char === ']') {
      // What stands between the inner brackets is `,` or `:`.
      if (depth === 2 || !items.length) end();
      depth -= 1;
      if (depth === 0) break;
      from = at + 1;
    }
  }
  if (depth !== 0) throw new FormulaError('A bracket is not closed');
  const texts = items.map(item => ({ ...item, text: formula.slice(item.from, item.to) }));
  return {
    to: at + 1,
    sections: texts.filter(({ text }) => text.startsWith('#')).map(({ text }) => text),
    columns: texts
      .filter(({ text }) => !text.startsWith('#'))
      .map(({ from: start_, to, text }) => ({
        from: text.startsWith('@') ? start_ + 1 : start_,
        to,
        name: text.replace(/^@/, '').replace(/'(.)/gs, '$1')
      }))
  };
}

/** How a column name is written inside the brackets. */
export const escapedColumn = name => name.replace(/['[\]#@]/g, "'$&");

/** The sheets a prefix names; null when it is another file. */
function sheetsOf(prefix) {
  const text = prefix.slice(0, -1);
  const name = text.startsWith("'") ? text.slice(1, -1).replaceAll("''", "'") : text;
  return name.includes('[') ? null : name.split(':');
}

const BINARY = [
  new Set(['=', '<>', '<', '>', '<=', '>=']),
  new Set(['&']),
  new Set(['+', '-']),
  new Set(['*', '/']),
  new Set(['^'])
];
const STARTS_REFERENCE = new Set(['range', 'sheet', 'name', 'table', 'call']);
/** Deeper formulas than Excel allows. */
const MAX_DEPTH = 200;

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.at = 0;
    this.depth = 0;
  }

  /** The next token that is not a space. */
  peek() {
    let at = this.at;
    while (this.tokens[at]?.type === 'space') at += 1;
    return this.tokens[at];
  }

  next() {
    const token = this.peek();
    if (!token) throw new FormulaError('The formula ends too early');
    this.at = this.tokens.indexOf(token, this.at) + 1;
    return token;
  }

  isSign(...signs) {
    const token = this.peek();
    return token?.type === 'sign' && signs.includes(token.text);
  }

  expect(sign) {
    if (!this.isSign(sign)) throw new FormulaError(`Expected ${sign}`);
    return this.next();
  }

  expression(level = 0) {
    if (level === BINARY.length) return this.unary();
    if (level === 0 && (this.depth += 1) > MAX_DEPTH) throw new FormulaError('Too deep');
    let left = this.expression(level + 1);
    while (this.peek()?.type === 'sign' && BINARY[level].has(this.peek().text)) {
      const { text } = this.next();
      left = { type: 'operation', sign: text, args: [left, this.expression(level + 1)] };
    }
    if (level === 0) this.depth -= 1;
    return left;
  }

  unary() {
    if (this.isSign('+', '-')) {
      return { type: 'operation', sign: this.next().text, args: [this.unary()] };
    }
    if (this.isSign('@')) {
      this.next();
      return this.unary();
    }
    let node = this.reference();
    while (this.isSign('%')) node = { type: 'operation', sign: this.next().text, args: [node] };
    return node;
  }

  /** `A1:INDEX(…)`, and two ranges with a space between them: their overlap. */
  reference() {
    let node = this.spilled();
    for (;;) {
      const hasSpace = this.tokens[this.at]?.type === 'space';
      if (this.isSign(':')) this.next();
      else if (!hasSpace || !STARTS_REFERENCE.has(this.peek()?.type)) return node;
      node = { type: 'overlap', args: [node, this.spilled()] };
    }
  }

  spilled() {
    const node = this.primary();
    if (this.isSign('#')) this.next();
    return node;
  }

  list(end) {
    const items = [];
    while (!this.isSign(end)) {
      if (this.isSign(',', ';')) items.push({ type: 'empty' });
      else items.push(this.expression());
      if (this.isSign(',', ';')) {
        this.next();
        if (this.isSign(end)) items.push({ type: 'empty' });
      }
    }
    this.next();
    return items;
  }

  primary() {
    const token = this.next();
    const { type, text, from, to } = token;
    switch (type) {
      case 'text':
        return { type, value: text.slice(1, -1).replaceAll('""', '"'), from, to };
      case 'number':
      case 'error':
        return { type, value: text };
      case 'range':
        return { type, sheets: [], ...rangeOf(text) };
      case 'sheet':
        return this.onSheet(sheetsOf(text));
      case 'call':
        return {
          type,
          name: text
            .slice(0, -1)
            .replace(/^(?:_xl\w+\.)+/, '')
            .toUpperCase(),
          args: this.list(')')
        };
      case 'table':
        return { type, name: text, columns: token.columns, sections: token.sections };
      case 'name':
        return /^(TRUE|FALSE)$/i.test(text)
          ? { type: 'number', value: text }
          : { type, sheets: [], name: text };
      default:
        if (text === '(') {
          const items = this.list(')');
          return items.length === 1 ? items[0] : { type: 'array', args: items };
        }
        if (text === '{') return { type: 'array', args: this.list('}') };
        throw new FormulaError(`Unexpected ${text}`);
    }
  }

  onSheet(sheets) {
    const node = this.primary();
    if (!['range', 'name', 'error'].includes(node.type))
      throw new FormulaError('Unknown reference');
    if (node.type === 'error') return node;
    return sheets ? { ...node, sheets } : { type: 'external' };
  }
}

/**
 * @param {string} formula - Without the `=` in front.
 * @returns {Object|null} The tree, or null for a formula that cannot be read.
 */
export function parseFormula(formula) {
  try {
    const parser = new Parser(tokensOf(formula));
    const tree = parser.expression();
    return parser.peek() ? null : tree;
  } catch (error) {
    if (error instanceof FormulaError) return null;
    throw error;
  }
}

const LOOSE_REFERENCE = new RegExp(
  String.raw`('(?:[^']|'')+'!|[\p{L}\p{N}_.]+!)?(${CELL}(?::${CELL})?|\$?[A-Z]{1,3}:\$?[A-Z]{1,3})${NOT_A_NAME}`,
  'gu'
);

/**
 * What a formula that cannot be read may refer to: a function nobody knows,
 * with every range in it.
 */
export function parseLoosely(formula) {
  const withoutTexts = formula.replace(/"(?:[^"]|"")*"/g, '""');
  const args = [...withoutTexts.matchAll(LOOSE_REFERENCE)].map(([, prefix, text]) => ({
    type: 'range',
    sheets: (prefix && sheetsOf(prefix)) || [],
    ...rangeOf(text)
  }));
  return { type: 'call', name: '?', args, isUnread: true };
}
