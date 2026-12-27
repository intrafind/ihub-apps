// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the formulas of a workbook do with texts.
 *
 * `=SUMIF(A:A,"North",B:B)` goes on working when "North" gets the same
 * translation in the cells and in the formula. `=LEFT(A2,2)="No"` does not:
 * nobody can know what a part of a translated text is. So texts that are only
 * shown or compared as a whole are translated with one dictionary, and texts
 * that a formula takes apart, sorts or puts together to compare them stay as
 * they are, with everything they come from. When in doubt they stay: a text
 * in the wrong language is seen, a wrong number is not.
 *
 * @module services/translation/engine/excelFormulaTexts
 */
import { MAX_COLUMN, MAX_ROW } from './excelFormula.js';

const LETTERS = /\p{L}/u;

/** Functions that count, calculate or ask what a cell is: the words in it do not matter. */
const WITHOUT_TEXTS = new Set(
  `ABS ACOS ACOSH AGGREGATE AND ASIN ASINH ATAN ATAN2 ATANH AVEDEV AVERAGE AVERAGEA BITAND BITOR CEILING
  CEILING.MATH COLUMN COLUMNS COMBIN CORREL COS COSH COUNT COUNTA COUNTBLANK DATE DAY DAYS DAYS360
  EDATE EOMONTH EVEN EXP FACT FALSE FLOOR FLOOR.MATH FORECAST FORECAST.LINEAR FREQUENCY FV GCD GEOMEAN
  GROWTH HARMEAN HOUR INT INTERCEPT IPMT IRR ISBLANK ISERR ISERROR ISEVEN ISFORMULA ISLOGICAL ISNA
  ISNONTEXT ISNUMBER ISODD ISOWEEKNUM ISREF ISTEXT LARGE LCM LINEST LN LOG LOG10 MAX MAXA MDETERM
  MEDIAN MIN MINA MINUTE MINVERSE MMULT MOD MODE MODE.SNGL MONTH MROUND N NA NETWORKDAYS
  NETWORKDAYS.INTL NOT NOW NPER NPV ODD OR PERCENTILE PERCENTILE.EXC PERCENTILE.INC PERCENTRANK
  PERCENTRANK.INC PI PMT POWER PPMT PRODUCT PV QUARTILE QUARTILE.INC QUOTIENT RADIANS RAND RANDARRAY
  RANDBETWEEN RANK RANK.AVG RANK.EQ RATE ROUND ROUNDDOWN ROUNDUP ROW ROWS RSQ SECOND SEQUENCE SHEET
  SHEETS SIGN SIN SINH SKEW SLN SLOPE SMALL SQRT STDEV STDEV.P STDEV.S STDEVP SUBTOTAL SUM SUMPRODUCT
  SUMSQ SUMX2MY2 SUMX2PY2 SUMXMY2 TAN TANH TIME TODAY TREND TRUE TRUNC VAR VAR.P VAR.S VARP WEEKDAY
  WEEKNUM WORKDAY WORKDAY.INTL XIRR XNPV XOR YEAR YEARFRAC`.split(/\s+/)
);

/** Functions whose result is one of these arguments, as it is or in other letters. */
const PASSES_ON = {
  CHOOSECOLS: [0],
  CHOOSEROWS: [0],
  CLEAN: [0],
  DROP: [0],
  EXPAND: [0, 3],
  FILTER: [0, 2],
  IF: [1, 2],
  IFERROR: [0, 1],
  IFNA: [0, 1],
  INDEX: [0],
  LOWER: [0],
  PROPER: [0],
  T: [0],
  TAKE: [0],
  TOCOL: [0],
  TOROW: [0],
  TRANSPOSE: [0],
  TRIM: [0],
  UNIQUE: [0],
  UPPER: [0]
};

/** Functions that put texts together: fine to show, not to compare. */
const JOINS = new Set(['CONCAT', 'CONCATENATE', 'REPT', 'TEXTJOIN']);
const ALL_PASS = new Set(['HSTACK', 'VSTACK']);
/** Functions that leave out what is there twice. */
const WITHOUT_REPEATS = new Set(['UNIQUE']);

/** Which arguments are a range and the condition for it. */
const CONDITIONS = {
  AVERAGEIF: { first: 0, only: true },
  AVERAGEIFS: { first: 1 },
  COUNTIF: { first: 0, only: true },
  COUNTIFS: { first: 0 },
  MAXIFS: { first: 1 },
  MINIFS: { first: 1 },
  SUMIF: { first: 0, only: true },
  SUMIFS: { first: 1 }
};

const isNumber = (node, ...values) =>
  node?.type === 'number' && (!values.length || values.includes(node.value.toUpperCase()));
const isEmptyText = node => node?.type === 'text' && node.value === '';
const range = (from, to) => Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);

/**
 * What a function does with its arguments.
 *
 * @returns {{ pass?: number[], compared?: Object[][], apart?: Object[], joins?: boolean }}
 *   `pass`: can be the result. `compared`: groups that are compared as a whole. `apart`: looked at
 *   in part, sorted, or unknown. `joins`: the result is a new text.
 */
function useOf({ name, args }) {
  if (WITHOUT_TEXTS.has(name)) return {};
  if (PASSES_ON[name]) return { pass: PASSES_ON[name] };
  if (ALL_PASS.has(name)) return { pass: args.map((_, index) => index) };
  if (JOINS.has(name)) return { pass: args.map((_, index) => index), joins: true };
  if (CONDITIONS[name]) return conditionsOf(CONDITIONS[name], args);
  switch (name) {
    case 'CHOOSE':
      return { pass: range(1, args.length) };
    case 'IFS':
      return { pass: range(0, args.length).filter(index => index % 2 === 1) };
    case 'HYPERLINK':
      return { pass: args.length > 1 ? [1] : [], apart: args.slice(0, 1) };
    case 'TEXT':
      return { pass: [0], joins: true };
    case 'LEN':
      return { apart: args, isLength: true };
    case 'SWITCH': {
      // expression, value, result, value, result, …, else
      const results = range(1, args.length).filter(
        index => index % 2 === 0 || (index === args.length - 1 && index % 2 === 1)
      );
      return { pass: results, compared: [args.filter((_, index) => !results.includes(index))] };
    }
    case 'VLOOKUP':
    case 'HLOOKUP': {
      const pair = [args[0], { type: 'first', args: [args[1]], isRow: name === 'HLOOKUP' }];
      const isExact = args[3]?.type === 'empty' || isNumber(args[3], '0', 'FALSE');
      return { pass: [1], ...(isExact ? { compared: [pair] } : { apart: pair }) };
    }
    case 'MATCH':
      return args[2]?.type === 'empty' || isNumber(args[2], '0')
        ? { compared: [args.slice(0, 2)] }
        : { apart: args.slice(0, 2) };
    case 'XMATCH':
    case 'XLOOKUP': {
      const isLookup = name === 'XLOOKUP';
      const [mode, search] = isLookup ? [args[4], args[5]] : [args[2], args[3]];
      const isExact =
        (!mode || mode.type === 'empty' || isNumber(mode, '0')) &&
        (!search || search.type === 'empty' || isNumber(search, '1'));
      const pair = args.slice(0, 2);
      return {
        pass: isLookup ? [2, 3] : [],
        ...(isExact ? { compared: [pair] } : { apart: pair })
      };
    }
    case 'LOOKUP':
      return { pass: [args.length > 2 ? 2 : 1], apart: args.slice(0, 2) };
    default:
      return { apart: args, joins: true };
  }
}

function conditionsOf({ first, only }, args) {
  const compared = [];
  const apart = [];
  const last = only ? first + 1 : args.length;
  for (let index = first; index + 1 < last + (only ? 1 : 0); index += 2) {
    const condition = conditionOf(args[index + 1]);
    if (condition === 'apart') apart.push(args[index], args[index + 1]);
    else if (condition) compared.push([args[index], condition]);
  }
  return { compared, apart };
}

/**
 * What a condition such as `"<>Open"` compares a cell with: a node, null for a
 * number, or `apart` for a part of a text (`"No*"`) or an order (`">M"`).
 */
function conditionOf(node) {
  if (node?.type === 'text') {
    const [, sign, text] = /^(<>|<=|>=|=|<|>)?([\s\S]*)$/.exec(node.value);
    if (!LETTERS.test(text)) return null;
    if (/[*?~]/.test(text) || /^[<>]=?$/.test(sign || '')) return 'apart';
    return Object.assign(node, { prefix: sign || '' });
  }
  if (node?.type !== 'operation' || node.sign !== '&') return node;
  // `"<>"&B2`, `">="&B2`: a sign and a cell.
  const [left, right] = node.args;
  if (left.type !== 'text' || !/^(<>|<=|>=|=|<|>)$/.test(left.value)) return 'apart';
  return /^(<>|=)$/.test(left.value) ? right : null;
}

const useOfNode = node => {
  if (node.type === 'call') return useOf(node);
  if (node.type !== 'operation') return { pass: node.args?.map((_, index) => index) };
  const { sign, args } = node;
  if (sign === '&') return { pass: args.map((_, index) => index), joins: true };
  if (sign === '=' || sign === '<>') return { compared: [args] };
  if (sign === '<' || sign === '>' || sign === '<=' || sign === '>=') {
    return args.some(arg => isNumber(arg) || isEmptyText(arg)) ? {} : { apart: args };
  }
  return {};
};

/** `LEN(A2)=0`: only asks whether the cell is empty. */
const asksIfEmpty = args =>
  args.some(arg => isNumber(arg, '0')) &&
  args.some(arg => arg.type === 'call' && arg.name === 'LEN');

/** A chain of cells longer than this counts as unknown. */
const MAX_CHAIN = 300;

/**
 * @typedef {Object} Formula
 * @property {Object} tree - See `parseFormula`.
 * @property {Object} sheet - Where it stands.
 * @property {number} [down] - Rows its references move, for a formula that is shared by cells.
 * @property {number} [across]
 * @property {{ rows: number, columns: number }} [extent] - More cells it is for.
 *
 * @typedef {Object} Workbook
 * @property {Object[]} sheets - From `readCells`.
 * @property {Map<string, Object>} tables - By name in small letters.
 * @property {Map<string, Formula>} names - By name in small letters.
 */

/**
 * @param {Workbook} workbook
 * @param {Object} on
 * @param {(node: Object, formula: Formula) => void} on.text - A text in a formula that can be
 *   translated together with the same text in the cells.
 * @param {(text: string) => void} on.keep - A text that has to stay, wherever it is.
 * @returns {{ read: (formula: Formula) => void, finish: () => { comparesTexts: boolean },
 *   isJoined: (cell: Object) => boolean }}
 */
export function createFormulaReader({ sheets, tables, names }, on) {
  const byName = new Map(sheets.map(sheet => [sheet.name.toLowerCase(), sheet]));
  const queue = [];
  let comparesTexts = false;
  let chain = 0;

  function sheetsOfRange(node, formula) {
    if (!node.sheets.length) return [formula.sheet];
    const [from, to = from] = node.sheets.map(name => byName.get(name.toLowerCase()));
    return from && to ? sheets.slice(from.index, to.index + 1) : [];
  }

  function rangesOf(node, formula) {
    if (node.type === 'name') {
      const named = nameOf(node);
      return named ? rangesOf(named.tree, named) : [];
    }
    if (node.type === 'first') {
      return rangesOf(node.args[0], formula).map(area =>
        node.isRow ? { ...area, bottom: area.top } : { ...area, right: area.left }
      );
    }
    if (node.type === 'range') {
      const { down = 0, across = 0, extent = { rows: 1, columns: 1 } } = formula;
      const { fixed } = node;
      const area = {
        left: node.left + (fixed.left ? 0 : across),
        right: node.right + (fixed.right ? 0 : across + extent.columns - 1),
        top: node.top + (fixed.top ? 0 : down),
        bottom: node.bottom + (fixed.bottom ? 0 : down + extent.rows - 1)
      };
      area.right = Math.min(area.right, MAX_COLUMN);
      area.bottom = Math.min(area.bottom, MAX_ROW);
      return sheetsOfRange(node, formula).map(sheet => ({ ...area, sheet }));
    }
    if (node.type === 'table') {
      const table = tables.get(node.name.toLowerCase());
      if (!table) return [];
      const at = node.columns.map(({ name }) => table.columnAt(name)).filter(index => index >= 0);
      const isWhole = !at.length;
      return [
        {
          sheet: table.sheet,
          left: isWhole ? table.left : table.left + Math.min(...at),
          right: isWhole ? table.right : table.left + Math.max(...at),
          top: table.top,
          bottom: table.bottom
        }
      ];
    }
    return [];
  }

  const nameOf = node => names.get(node.name.toLowerCase());

  function isJoinedRange(area) {
    return area.sheet.formulas.some(area, 'joined', ({ formula }) => {
      if (isJoined(formula)) return true;
      // A formula that is just being looked at can lead back to itself: not known yet.
      return formula.isOpen ? undefined : false;
    });
  }

  /** Whether the result of a node is a text that stands nowhere as it is. */
  function isJoinedNode(node, formula) {
    switch (node.type) {
      case 'external':
        return true;
      case 'first':
        if (node.args[0]?.args) return true;
        return rangesOf(node, formula).some(isJoinedRange);
      case 'range':
      case 'table':
        return rangesOf(node, formula).some(isJoinedRange);
      case 'name': {
        const named = nameOf(node);
        return named ? isJoined(named) : true;
      }
      default: {
        const { pass = [], joins } = useOfNode(node);
        return (
          Boolean(joins) || pass.some(at => node.args[at] && isJoinedNode(node.args[at], formula))
        );
      }
    }
  }

  function isJoined(formula) {
    if (formula.joined === undefined) {
      if (chain > MAX_CHAIN) return true;
      formula.joined = false;
      formula.isOpen = true;
      chain += 1;
      formula.joined = isJoinedNode(formula.tree, formula);
      chain -= 1;
      formula.isOpen = false;
    }
    return formula.joined;
  }

  const holdsText = (node, formula) =>
    node.type === 'text'
      ? LETTERS.test(node.value)
      : rangesOf(node, formula).some(({ sheet, ...area }) => sheet.hasTextIn(area));

  /** Whether texts can come out of a node, also through the functions that pass them on. */
  function passesText(node, formula) {
    const { pass } = node.args ? useOfNode(node) : {};
    if (pass) return pass.some(at => node.args[at] && passesText(node.args[at], formula));
    return (
      holdsText(node, formula) ||
      rangesOf(node, formula).some(({ sheet, ...area }) => sheet.hasFormulaIn(area))
    );
  }

  function compare(args, formula) {
    const all = args.filter(Boolean);
    // `SWITCH(A2,"","-","Open",1)` asks for an empty cell and compares.
    const filled = all.filter(node => !isEmptyText(node));
    const nodes = filled.length > 1 ? filled : all;
    if (nodes.some(isEmptyText) || asksIfEmpty(nodes) || nodes.every(node => isNumber(node))) {
      nodes.forEach(node => visit(node, formula, 'emptiness'));
      return;
    }
    if (nodes.some(node => holdsText(node, formula))) comparesTexts = true;
    const role = nodes.some(node => isJoinedNode(node, formula)) ? 'apart' : 'compared';
    nodes.forEach(node => visit(node, formula, role));
  }

  /** The cells a formula takes apart stay, and so does everything that makes their texts. */
  function keepRange({ sheet, ...area }) {
    sheet.texts.some(area, 'kept', ({ raw }) => {
      comparesTexts = true;
      on.keep(raw);
      return false;
    });
    sheet.formulas.some(area, 'kept', ({ formula }) => {
      keepFormula(formula);
      return false;
    });
  }

  function keepFormula(formula) {
    if (formula.isKept) return;
    formula.isKept = true;
    queue.push(formula);
  }

  /**
   * @param {Object} node
   * @param {Formula} formula
   * @param {'shown'|'compared'|'apart'|'source'|'emptiness'|'ignored'} role - What
   *   happens with the result. `source`: it is the text of a cell that is taken apart somewhere
   *   else. `emptiness`: somebody only asks whether there is one.
   */
  function visit(node, formula, role) {
    const isTakenApart = role === 'apart' || role === 'source';
    switch (node.type) {
      case 'text':
        if (role === 'source') on.keep(node.value);
        else if ((role === 'shown' || role === 'compared') && LETTERS.test(node.value)) {
          on.text(node, formula);
        }
        return;
      case 'range':
      case 'table':
      case 'first':
        if (isTakenApart) rangesOf(node, formula).forEach(keepRange);
        return;
      case 'name':
        if (nameOf(node)) {
          // What it compares counts, whatever happens with its result.
          read(nameOf(node));
          if (isTakenApart) keepFormula(nameOf(node));
        }
        return;
      case 'number':
      case 'error':
      case 'empty':
      case 'external':
        return;
      default:
    }
    const { pass = [], compared = [], apart = [], isLength } = useOfNode(node);
    const rest = asksIfEmpty(node.args) ? 'emptiness' : 'ignored';
    node.args.forEach((arg, index) => {
      if (pass.includes(index)) visit(arg, formula, role);
      else if (!compared.flat().includes(arg) && !apart.includes(arg)) visit(arg, formula, rest);
    });
    // The parts of a comparison are looked at once, whatever happens with its result.
    if (role === 'source') return;
    compared.forEach(args => compare(args, formula));
    if (WITHOUT_REPEATS.has(node.name) && node.args[0] && passesText(node.args[0], formula)) {
      comparesTexts = true;
    }
    apart.forEach(arg => visit(arg, formula, isLength && role === 'emptiness' ? role : 'apart'));
  }

  function read(formula) {
    if (formula.isRead) return;
    formula.isRead = true;
    visit(formula.tree, formula, 'shown');
  }

  return {
    read,
    isJoined,
    keepRange,
    finish() {
      while (queue.length) {
        const formula = queue.pop();
        visit(formula.tree, formula, 'source');
      }
      return { comparesTexts };
    }
  };
}
