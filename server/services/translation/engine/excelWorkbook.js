// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Everything in a workbook that holds or uses a text, entered in one
 * dictionary: cells, column names of tables, drop-down lists, rules for
 * colours, filters, formulas and charts.
 *
 * @module services/translation/engine/excelWorkbook
 */
import {
  REL_TYPES,
  childElements,
  descendants,
  firstChild,
  readRels,
  readXmlPart,
  resolveTarget,
  writeXmlPart
} from '../../documents/ooxml/opcPackage.js';
import { decoded, readCells, readPlain, readString, readTable } from './excelCells.js';
import { ExcelDictionary } from './excelDictionary.js';
import { escapedColumn, parseFormula, parseLoosely, rangeOf } from './excelFormula.js';
import { createFormulaReader } from './excelFormulaTexts.js';
import { dataTextsOf } from './pptxCharts.js';
import { DIAGRAM_DATA, openDiagram } from './pptxDiagrams.js';
import { paragraphText, paragraphTextsOf } from './paragraphs.js';

/** What Excel allows, in characters. */
const LONGEST = { cell: 32_767, inFormula: 255, list: 255, title: 32, message: 255 };

const typeEndsWith = end => rel => !rel.external && rel.type.endsWith(end);

/** A formula or a text in an element, changed in several places at once. */
class TextEdits {
  constructor() {
    this.byElement = new Map();
  }

  replace(element, from, to, text) {
    if (!this.byElement.has(element)) this.byElement.set(element, []);
    this.byElement.get(element).push({ from, to, text });
  }

  write() {
    for (const [element, edits] of this.byElement) {
      let text = element.textContent;
      for (const edit of edits.sort((a, b) => b.from - a.from)) {
        text = text.slice(0, edit.from) + edit.text + text.slice(edit.to);
      }
      element.textContent = text;
    }
  }
}

const treeOf = text => parseFormula(text) || parseLoosely(text);

/** Every node of a formula, from the outside to the inside. */
function* nodesOf(node) {
  yield node;
  for (const arg of node.args || []) yield* nodesOf(arg);
}

/** The formulas of a rule; newer kinds of rules have them one element deeper. */
const formulasOfRule = (rule, name) =>
  childElements(rule)
    .filter(child => child.localName === name || (name === 'formula' && child.localName === 'f'))
    .map(child => firstChild(child, 'f') || child)
    .filter(element => element.textContent.trim());

const refOfRule = rule => {
  const parent = rule.localName === 'cfRule' ? rule.parentNode : rule;
  return parent.getAttribute('sqref') || firstChild(parent, 'sqref')?.textContent || '';
};

/** The smallest range around all ranges of a rule. */
function areaOfRule(rule) {
  const areas = refOfRule(rule).trim().split(/\s+/).filter(Boolean).map(rangeOf);
  if (!areas.length) return null;
  return {
    left: Math.min(...areas.map(({ left }) => left)),
    right: Math.max(...areas.map(({ right }) => right)),
    top: Math.min(...areas.map(({ top }) => top)),
    bottom: Math.max(...areas.map(({ bottom }) => bottom))
  };
}

export class ExcelWorkbook {
  constructor(zip, mainPart) {
    this.zip = zip;
    this.mainPart = mainPart;
    this.dictionary = new ExcelDictionary();
    this.edits = new TextEdits();
    this.docs = new Map();
    this.sheets = [];
    this.tables = new Map();
    this.names = new Map();
    /** Formulas in the file, each once, with the sheet they are for. */
    this.formulas = [];
    /** Texts that belong to nothing else: titles of charts, text boxes, hints. */
    this.ownTexts = [];
    /** Copies of texts that get the translation when there is one: filters, charts. */
    this.copies = [];
    this.results = [];
    this.saves = [];
    this.leftOut = {
      pictures: 0,
      embedded: 0,
      charts: 0,
      diagrams: 0,
      documentComments: 0,
      pivotTables: 0
    };
  }

  /** Read a part that is written back. */
  async open(part) {
    if (!this.docs.has(part)) this.docs.set(part, await readXmlPart(this.zip, part));
    return this.docs.get(part);
  }

  async read() {
    this.workbook = await this.open(this.mainPart);
    const rels = await readRels(this.zip, this.mainPart);
    const partOf = end => {
      const rel = rels.find(typeEndsWith(end));
      return rel ? resolveTarget(this.mainPart, rel.target) : null;
    };
    const stringsPart = partOf('/sharedStrings');
    const strings = stringsPart ? await this.open(stringsPart) : null;
    this.strings = childElements(strings?.documentElement, 'si').map(readString);
    const stylesPart = partOf('/styles');
    this.stylesDoc = stylesPart ? await readXmlPart(this.zip, stylesPart) : null;

    await this.readSheets(rels);
    this.readNames();
    this.reader = createFormulaReader(
      { sheets: this.sheets, tables: this.tables, names: this.names },
      {
        text: (node, formula) => this.addFormulaText(node, formula),
        keep: raw => this.dictionary.keep(raw)
      }
    );
    for (const sheet of this.sheets) this.addCells(sheet);
    for (const table of this.tables.values()) this.addTable(table);
    for (const sheet of this.sheets) this.readRules(sheet);
    this.readFormulas();
    await this.keepPivots(rels);
    for (const sheet of this.sheets) await this.readDrawings(sheet);
    const { comparesTexts } = this.reader.finish();
    this.comparesTexts = comparesTexts;
    this.addCopies();
    return this;
  }

  // --- Sheets, tables and names ---------------------------------------------

  async readSheets(rels) {
    const elements = childElements(firstChild(this.workbook.documentElement, 'sheets'), 'sheet');
    for (const [index, element] of elements.entries()) {
      const id = element.getAttribute('r:id');
      const rel = rels.find(candidate => candidate.id === id && !candidate.external);
      const part = rel ? resolveTarget(this.mainPart, rel.target) : null;
      const doc = part ? await this.open(part) : null;
      const about = {
        index,
        part,
        number: index + 1,
        name: element.getAttribute('name') || '',
        isHidden: !['', 'visible'].includes(element.getAttribute('state') || ''),
        // A sheet that is only a chart has no cells.
        hasCells: Boolean(doc) && rel.type.endsWith('/worksheet')
      };
      const cells = about.hasCells ? doc : this.workbook;
      const sheet = Object.assign(readCells(cells, this.strings, about), about);
      sheet.rels = part ? await readRels(this.zip, part) : [];
      this.sheets.push(sheet);
      for (const { formula } of sheet.cells) if (formula?.element) this.formulas.push(formula);
      for (const tableRel of sheet.rels.filter(typeEndsWith('/table'))) {
        const table = readTable(await this.open(resolveTarget(part, tableRel.target)), sheet);
        this.tables.set(table.name.toLowerCase(), table);
      }
    }
  }

  readNames() {
    const parent = firstChild(this.workbook.documentElement, 'definedNames');
    for (const element of childElements(parent, 'definedName')) {
      const name = element.getAttribute('name') || '';
      if (name.startsWith('_xlnm.')) continue;
      const own = element.getAttribute('localSheetId');
      const formula = {
        element,
        text: element.textContent,
        tree: treeOf(element.textContent),
        sheet: this.sheets[Number(own || 0)] || this.sheets[0]
      };
      this.formulas.push(formula);
      this.names.set(name.toLowerCase(), formula);
    }
  }

  addCells(sheet) {
    for (const cell of sheet.cells) {
      const { string, row, column } = cell;
      if (cell.type === 'str' && !string) {
        const value = firstChild(cell.element, 'v');
        if (value?.textContent) {
          this.results.push({
            raw: value.textContent,
            value,
            formula: cell.formula,
            part: sheet.number
          });
        }
      }
      if (!string?.read) continue;
      if (!string.isAdded) {
        string.isAdded = true;
        this.dictionary.add({
          ...string,
          part: sheet.number,
          fits: text => text.length <= LONGEST.cell
        });
      }
      this.dictionary.entryOf(string.raw).cells.push({ part: sheet.number, row, column });
    }
  }

  /** The names of columns stand in the header cells, in the table and in formulas. */
  addTable(table) {
    const { sheet, columns, doc } = table;
    const headers = new Map();
    if (table.hasHeader) {
      const row = { left: table.left, right: table.right, top: table.top, bottom: table.top };
      for (const cell of sheet.textsIn(row)) headers.set(cell.column - table.left, cell.raw);
    }
    const isFixed =
      table.isLinked ||
      Object.keys(this.zip.files).some(name => /(^|\/)slicerCaches\//.test(name)) ||
      this.formulas.some(({ tree, text }) => tree.isUnread && text.includes('['));
    const changeable = [];
    columns.forEach((column, index) => {
      const raw = headers.get(index);
      if (raw === undefined) return;
      if (isFixed || decoded(column.getAttribute('name') || '') !== decoded(raw)) {
        this.dictionary.keep(raw);
        return;
      }
      changeable.push(raw);
      this.dictionary.add({
        raw,
        read: readPlain(raw),
        part: sheet.number,
        kind: 'columnTitle',
        write: text => column.setAttribute('name', text.replaceAll('\n', '_x000a_'))
      });
    });
    const allNames = columns.map(column => decoded(column.getAttribute('name') || ''));
    this.dictionary.addUnion(changeable, texts => {
      const others = allNames.filter(name => !changeable.some(raw => decoded(raw) === name));
      const names = [...texts.map(decoded), ...others].map(name => name.toLowerCase());
      return new Set(names).size === names.length;
    });
    for (const column of columns) {
      const label = column.getAttribute('totalsRowLabel');
      if (label) {
        this.copies.push({
          raw: label,
          write: text => column.setAttribute('totalsRowLabel', text)
        });
      }
      for (const name of ['calculatedColumnFormula', 'totalsRowFormula']) {
        const element = firstChild(column, name);
        if (!element) continue;
        this.formulas.push({
          element,
          text: element.textContent,
          tree: treeOf(element.textContent),
          sheet
        });
      }
    }
    this.readFilters(doc);
  }

  // --- Formulas -------------------------------------------------------------

  readFormulas() {
    for (const sheet of this.sheets) {
      for (const { formula } of sheet.cells) if (formula) this.reader.read(formula);
    }
    // Names are read where they are used.
    for (const formula of this.formulas) {
      if (formula.element.localName !== 'definedName') this.reader.read(formula);
      this.addColumnNames(formula);
    }
  }

  /** `Sales[Amount]`: the name of a column in a formula. */
  addColumnNames({ tree, element }) {
    for (const node of nodesOf(tree)) {
      if (node.type !== 'table') continue;
      const table = this.tables.get(node.name.toLowerCase());
      for (const { name, from, to } of table ? node.columns : []) {
        const column = table.columns[table.columnAt(name)];
        const raw = column && decoded(column.getAttribute('name'));
        if (!raw) continue;
        this.copies.push({
          raw,
          write: text => this.edits.replace(element, from, to, escapedColumn(text))
        });
      }
    }
  }

  addFormulaText(node, formula) {
    if (node.isAdded) return;
    node.isAdded = true;
    const { element } = formula.owner || formula;
    const prefix = node.prefix || '';
    const raw = node.value.slice(prefix.length);
    const read = readPlain(raw);
    if (!read) return;
    this.dictionary.add({
      raw,
      read,
      part: formula.sheet.number,
      kind: 'formula',
      fits: text => prefix.length + text.length <= LONGEST.inFormula,
      write: text =>
        this.edits.replace(element, node.from, node.to, `"${prefix}${text.replaceAll('"', '""')}"`)
    });
  }

  // --- Lists, rules and filters ---------------------------------------------

  readRules(sheet) {
    if (!sheet.hasCells) return;
    for (const rule of descendants(sheet.doc, 'dataValidation')) this.readValidation(rule, sheet);
    for (const rule of descendants(sheet.doc, 'cfRule')) this.readColourRule(rule, sheet);
    this.readFilters(sheet.doc);
  }

  readRuleFormula(element, sheet, area) {
    const formula = {
      element,
      text: element.textContent,
      tree: treeOf(element.textContent),
      sheet,
      extent: { rows: area.bottom - area.top + 1, columns: area.right - area.left + 1 }
    };
    this.reader.read(formula);
  }

  readValidation(rule, sheet) {
    const area = areaOfRule(rule);
    if (!area) return;
    const [first] = formulasOfRule(rule, 'formula1');
    const isList = rule.getAttribute('type') === 'list';
    if (first && isList && first.textContent.startsWith('"')) this.addList(first, sheet);
    else if (first && (isList || rule.getAttribute('type') === 'custom')) {
      this.readRuleFormula(first, sheet, area);
    }
    for (const [name, longest] of [
      ['promptTitle', LONGEST.title],
      ['prompt', LONGEST.message],
      ['errorTitle', LONGEST.title],
      ['error', LONGEST.message]
    ]) {
      const raw = rule.getAttribute(name);
      const read = raw && readPlain(raw);
      if (!read) continue;
      const { dictionary } = this;
      this.ownTexts.push({
        part: sheet.number,
        kind: 'hint',
        source: read.source,
        write(translation) {
          const text = dictionary.textFor(raw, { read, places: [{ raw }] }, translation);
          if (text.length > longest) return false;
          rule.setAttribute(name, text);
          return true;
        }
      });
    }
  }

  /** `"Open,Done"`: the entries of a list that stands in the rule itself. */
  addList(element, sheet) {
    const [, start, inside] = /^(")([\s\S]*)"\s*$/.exec(element.textContent) || [];
    if (!inside) return;
    const items = [];
    let from = start.length;
    for (const part of inside.split(',')) {
      const raw = part.trim();
      const at = from + part.indexOf(raw);
      from += part.length + 1;
      items.push(raw);
      const read = readPlain(raw);
      if (!read) continue;
      if (raw.includes('"')) {
        this.dictionary.keep(raw);
        continue;
      }
      this.dictionary.add({
        raw,
        read,
        part: sheet.number,
        kind: 'list',
        fits: text => !/[,"\n]/.test(text),
        write: text => this.edits.replace(element, at, at + raw.length, text)
      });
    }
    // The spaces around the entries stay.
    const others = inside.length - items.join('').length;
    this.dictionary.addUnion(items, texts => others + texts.join('').length <= LONGEST.list);
  }

  readColourRule(rule, sheet) {
    const area = areaOfRule(rule);
    if (!area) return;
    const type = rule.getAttribute('type');
    const elements = formulasOfRule(rule, 'formula');
    if (['containsText', 'notContainsText', 'beginsWith', 'endsWith'].includes(type)) {
      this.readTextRule(rule, elements, sheet, area, /contains/i.test(type));
      return;
    }
    if (type !== 'cellIs' && type !== 'expression') return;
    for (const element of elements) {
      if (type === 'expression') {
        this.readRuleFormula(element, sheet, area);
        continue;
      }
      const operator = rule.getAttribute('operator') || 'equal';
      const fixed = { left: true, right: true, top: true, bottom: true };
      this.reader.read({
        element,
        sheet,
        tree: {
          type: 'operation',
          sign: { equal: '=', notEqual: '<>' }[operator] || '<',
          args: [{ type: 'range', sheets: [], ...area, fixed }, treeOf(element.textContent)]
        }
      });
    }
  }

  /**
   * "Contains Open": the words can change when they are all of every cell they
   * are found in. Otherwise these cells stay, or they would lose their colour.
   */
  readTextRule(rule, elements, sheet, area, isAnywhere) {
    const raw = rule.getAttribute('text') || '';
    const words = decoded(raw).trim().toLowerCase();
    const found = words
      ? sheet.textsIn(area).filter(cell => decoded(cell.raw).toLowerCase().includes(words))
      : [];
    if (!found.length) return;
    if (!isAnywhere || found.some(cell => decoded(cell.raw).trim().toLowerCase() !== words)) {
      for (const cell of found) this.dictionary.keep(cell.raw);
      return;
    }
    this.copies.push({ raw, write: text => rule.setAttribute('text', text) });
    for (const element of elements) {
      for (const node of nodesOf(treeOf(element.textContent))) {
        if (node.type !== 'text' || node.value !== raw) continue;
        this.copies.push({
          raw,
          write: text =>
            this.edits.replace(element, node.from, node.to, `"${text.replaceAll('"', '""')}"`)
        });
      }
    }
  }

  /** The texts a filter lets through. */
  readFilters(doc) {
    for (const element of descendants(doc).filter(({ localName }) =>
      ['filter', 'customFilter'].includes(localName)
    )) {
      const raw = element.getAttribute('val') || '';
      this.copies.push({ raw, write: text => element.setAttribute('val', text) });
    }
  }

  // --- Pivot tables, charts, text boxes -------------------------------------

  /** A pivot table has a copy of its source and finds it by these texts again. */
  async keepPivots(rels) {
    for (const rel of rels.filter(typeEndsWith('/pivotCacheDefinition'))) {
      const doc = await readXmlPart(this.zip, resolveTarget(this.mainPart, rel.target));
      const source = doc && descendants(doc, 'worksheetSource')[0];
      if (!source) continue;
      const name = source.getAttribute('name');
      const ref = source.getAttribute('ref');
      const sheet = this.sheets.find(item => item.name === source.getAttribute('sheet'));
      if (ref && sheet) this.reader.keepRange({ sheet, ...rangeOf(ref) });
      const table = name && this.tables.get(name.toLowerCase());
      if (table) this.reader.keepRange({ ...table });
      const named = name && !table && this.names.get(name.toLowerCase());
      for (const node of named ? nodesOf(named.tree) : []) {
        const from = this.sheets.find(item => item.name === node.sheets?.[0]) || named.sheet;
        if (node.type === 'range') this.reader.keepRange({ ...node, sheet: from });
      }
    }
    for (const sheet of this.sheets) {
      for (const rel of sheet.rels.filter(typeEndsWith('/pivotTable'))) {
        const doc = await readXmlPart(this.zip, resolveTarget(sheet.part, rel.target));
        const ref = firstChild(doc?.documentElement, 'location')?.getAttribute('ref');
        this.leftOut.pivotTables += 1;
        if (ref) for (const cell of sheet.textsIn(rangeOf(ref))) this.dictionary.keep(cell.raw);
      }
    }
  }

  async readDrawings(sheet) {
    this.leftOut.embedded += sheet.hasCells ? descendants(sheet.doc, 'oleObject').length : 0;
    for (const rel of sheet.rels) {
      const part = rel.external ? null : resolveTarget(sheet.part, rel.target);
      if (part && rel.type.endsWith('/comments')) {
        const comments = await readXmlPart(this.zip, part);
        this.leftOut.documentComments += descendants(comments, 'comment').length;
      }
      if (part && rel.type.endsWith('/drawing')) await this.readDrawing(part, sheet.number);
    }
  }

  async readDrawing(part, number) {
    const doc = await this.open(part);
    if (!doc) return;
    const add = (kind, texts) =>
      this.ownTexts.push(...texts.map(text => ({ ...text, kind, part: number })));
    this.leftOut.pictures += descendants(doc, 'pic').length;
    const shapes = descendants(doc, 'sp').filter(shape => !shape.getAttribute('textlink'));
    add(
      'shape',
      shapes.flatMap(shape => descendants(shape, 'p').map(paragraphText).filter(Boolean))
    );
    const rels = await readRels(this.zip, part);
    for (const rel of rels.filter(({ external }) => !external)) {
      if (rel.type === REL_TYPES.chart) {
        add('chart', await this.readChart(resolveTarget(part, rel.target)));
      } else if (rel.type.endsWith('/chartEx')) {
        this.leftOut.charts += 1;
      } else if (rel.type === DIAGRAM_DATA) {
        const diagram = await openDiagram(this.zip, part, rels, rel);
        if (diagram.leftOut) this.leftOut.diagrams += 1;
        add('diagram', diagram.texts);
        if (diagram.texts.length) this.saves.push(diagram.save);
      }
    }
  }

  /** A chart takes its texts from cells; what is typed into it is its own. */
  async readChart(part) {
    const doc = await this.open(part);
    if (!doc) return [];
    const texts = paragraphTextsOf(doc);
    for (const [raw, { nodes, formulas }] of dataTextsOf(doc)) {
      const write = text => {
        for (const node of nodes) node.textContent = text;
      };
      if (formulas.size) this.copies.push({ raw, write });
      else {
        const read = readPlain(raw);
        texts.push({
          source: read.source,
          write: translation => {
            write(this.dictionary.textFor(raw, { read, places: [{ raw }] }, translation));
            return true;
          }
        });
      }
    }
    return texts;
  }

  /** Copies get the translation of a text; without an entry they stay. */
  addCopies() {
    for (const { raw, write } of this.copies) {
      const entry = this.dictionary.get(raw);
      if (entry) entry.places.push({ raw, read: entry.read, part: 0, write });
    }
  }

  // --- Writing --------------------------------------------------------------

  /** On which sheets a translated text is only the result of a formula or also in a cell. */
  partsOfTexts() {
    const parts = new Map();
    const add = (entry, part) => {
      if (!parts.has(entry)) parts.set(entry, new Set());
      parts.get(entry).add(part);
    };
    for (const entry of this.dictionary.open()) {
      for (const { part } of entry.cells) add(entry, part);
    }
    for (const { raw, formula, part } of this.results) {
      const entry = this.dictionary.get(raw);
      if (entry && !(formula && this.reader.isJoined(formula))) add(entry, part);
    }
    return parts;
  }

  /**
   * The saved results of formulas: the translation where it is known, else
   * nothing, so that no program shows an old text.
   */
  writeResults(translations) {
    for (const { raw, value, formula } of this.results) {
      const entry = this.dictionary.get(raw);
      const isJoined = formula ? this.reader.isJoined(formula) : false;
      if (entry && translations.has(entry) && !isJoined) {
        value.textContent = this.dictionary.textFor(raw, entry, translations.get(entry));
      } else if (isJoined && /\p{L}/u.test(raw)) {
        value.parentNode.removeChild(value);
      }
    }
  }

  async save() {
    this.edits.write();
    for (const [part, doc] of this.docs) if (doc) writeXmlPart(this.zip, part, doc);
    for (const save of this.saves) await save();
  }

  /** Texts that stay, by reason. */
  countLeftOut() {
    return {
      ...this.leftOut,
      keptTexts: this.dictionary.countKept(),
      comparedTexts: this.comparesTexts ? 1 : 0
    };
  }
}
