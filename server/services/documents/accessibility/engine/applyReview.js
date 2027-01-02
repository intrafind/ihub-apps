// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Corrects how a page is read, after what somebody said who looked at it.
 *
 * The corrections only move, name and group what the plan has. No word is
 * written or changed, and nothing that was read gets lost: every letter of the
 * page is counted before and after, and a correction that does not add up is
 * refused as a whole. A single step that is not possible is left out, and the
 * others are done: whoever looks again sees what became of the page.
 *
 * @module services/documents/accessibility/engine/applyReview
 */
import { gridOf, isGroupName, rowsOf, unitsOf, widthOf } from './reviewBlocks.js';
import { layTable } from './tableGrid.js';
import { partedAt, partedBelow } from './twoTables.js';

export const REVIEW_PROBLEMS = Object.freeze([
  'order',
  'headings',
  'lists',
  'tables',
  'paragraphs',
  'letters',
  'pictures'
]);
/** What a block may become. `Artifact` is not read any more. */
export const REVIEW_ROLES = Object.freeze([
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'P',
  'LI',
  'TOCI',
  'Caption',
  'Figure',
  'Artifact'
]);
const MOST_LEVELS = 6;
/** Letters of a text that can be labels of a chart. */
const LONGEST_LABELS = 90;
const TEXTS = new Set([
  'P',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'Caption',
  'Note',
  'TOCI',
  'LI',
  'Link'
]);
const INLINE = new Set(['Span', 'Link', 'Quote', 'Reference', 'Code', 'BibEntry', 'Annot', 'Lbl']);

/** Why a correction is not taken. */
class Refusal extends Error {
  constructor(code, detail) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}
const refuse = (code, detail) => {
  throw new Refusal(code, detail);
};
/** What whoever wanted a step has to do in another way. Words of the page only stand in a `detail`. */
const ADVICE = {
  'unknown-block': 'a number in it is no block of the list, or went into another block',
  'block-missing': 'leaves out blocks of the list',
  'block-twice': 'names a block twice',
  'changed-twice': 'a block or line in it is named twice, or also in another correction',
  'content-differs': 'text would be lost or doubled',
  'words-lost': 'text would be lost',
  'words-not-found': 'the words in "before" do not stand in this block like that',
  'words-twice': 'the words in "before" stand in this block more than once: copy more of them',
  'wrong-kind': 'the block in it is of another kind, such as a text and no table',
  'wrong-count': 'the table does not have so many rows or columns',
  'mixed-content': 'a block in it holds more than text, such as a picture or a list',
  'goes-on':
    'the table also stands on another page: only rows of this page can change, and only with as many columns as there',
  'no-place': 'a text with an orange frame got a role, but no place in "order"',
  'no-table-before': 'no table at the end of the page before is followed by a table here',
  'taken-back': 'the table is as it was before',
  'no-chart':
    'only short labels and numbers of a chart, a map or a diagram can go into its picture, no sentence, no heading and no text that stands in its middle',
  'would-be-silent':
    'only a page number, or a head or foot that is read on another page as well, may be silent'
};
const CHANGED_BEFORE = 'table 0 was corrected on the page before: look at its rows in this list';
const noteOf = (step, { code, detail }) => `${step}: ${detail || ADVICE[code] || 'not possible'}`;

/** An amount or another number that fills a cell. */
const A_NUMBER = /^[-–+±(]?\s?\d[\d.,\s]*\d\)?\s?[%€]?$/;

const listOf = value => (Array.isArray(value) ? value : []);
/** Letters to compare: without spaces and hyphens, `fi` as two. */
const lettersIn = text =>
  String(text || '')
    .normalize('NFKD')
    .replace(/[\s\p{Cc}\p{Pd}\u00AD]/gu, '');
const isCount = (value, most) => Number.isInteger(value) && value >= 0 && value <= most;

const cellsIn = rows => rows.map(({ children = [] }) => children);
const isFilled = ({ content, children }) => Boolean(content?.length || children?.length);
const isHeadRow = row =>
  Boolean(row.children?.length) &&
  row.children.every(({ role }) => role === 'TH') &&
  !isGroupName(row);
/** How many rows at the start name the columns. */
const headRowsOf = rows => {
  const at = rows.findIndex(row => !isHeadRow(row));
  return at < 0 ? rows.length : at;
};

const everyItem = (node, visit) => {
  node.content?.forEach(item => visit(item, node));
  node.children?.forEach(child => everyItem(child, visit));
};

/**
 * Whether the lowest row of heads is the first row of a section: another section further down has the
 * same values beside its own name. As heads they would be said for all sections.
 *
 * @param {Array<Array<{ column: number, pieces: Object[] }>>} rows - From `layTable`.
 */
function isSectionRow(rows, headRows) {
  if (headRows < 2) return false;
  const textsOf = row => {
    const texts = [];
    for (const { column, pieces } of row)
      texts[column] = lettersIn(pieces.map(({ text = '' }) => text).join(''));
    return texts;
  };
  const [, ...values] = textsOf(rows[headRows - 1]);
  if (values.filter(Boolean).length < 2) return false;
  // The name can stand over all rows of heads: then it is the one of the row above.
  const name = textsOf(rows[headRows - 1])[0] || textsOf(rows[headRows - 2])[0];
  return rows.slice(headRows).some(row => {
    const [other, ...own] = textsOf(row);
    return Boolean(other && name) && other !== name && values.every((text, at) => text === own[at]);
  });
}

/** Where a letter stands, and which one it is. Two at one place are one for the eye. */
const placeOf = ({ x, y, code }, dx = 0, dy = 0) =>
  `${Math.round(x) + dx}/${Math.round(y) + dy}/${code}`;
const around = letter => [0, -1, 1].flatMap(dx => [0, -1, 1].map(dy => placeOf(letter, dx, dy)));

/** How many letters each object of a page draws. */
function letterCounts(pages) {
  const counts = new Map();
  return (page, key) => {
    if (!counts.has(page)) {
      const own = new Map();
      for (const { text } of pages[page]?.characters || [])
        own.set(text.key, (own.get(text.key) || 0) + 1);
      counts.set(page, own);
    }
    return counts.get(page).get(key) || 0;
  };
}

/** Everything some nodes read, letter by letter, to compare before and after. */
function contentIn(nodes, countOf) {
  const all = [];
  for (const node of nodes) {
    everyItem(node, ({ page, keys = [], annotation, from = 0, to = Infinity }) => {
      if (annotation !== undefined) all.push(`${page}@${annotation}`);
      for (const key of keys) {
        const end = Math.min(to, countOf(page, key));
        if (!countOf(page, key)) all.push(`${page}:${key}`);
        for (let at = from; at < end; at += 1) all.push(`${page}:${key}:${at}`);
      }
    });
  }
  return all.sort();
}

/** Whether a block holds something, such as a table in an entry of a list, that no text can hold. */
export const isMixed = ({ children = [] }) =>
  children.some(child =>
    child.role === 'LBody' || child.role === 'P'
      ? isMixed(child)
      : child.role && child.role !== 'Form' && !INLINE.has(child.role)
  );

/** What is said instead of the letters of a node, or how: it holds for these letters only. */
const SAID = ['actualText', 'alt', 'lang'];
const saidOf = node => SAID.filter(key => node[key]);

/** A node without what is said for it, and that apart. */
function withoutSaid(node) {
  const rest = { ...node };
  const said = {};
  for (const key of saidOf(node)) {
    said[key] = node[key];
    delete rest[key];
  }
  return { rest, said };
}

/**
 * The letters that are heard from some nodes, sorted. Words that stand for others count instead of
 * them, so a word hidden behind them is missing here although its mark is still in the file.
 */
function heardIn(nodes, pages) {
  const heard = [];
  const visit = node => {
    const instead = node.actualText || (node.role !== 'Figure' && node.alt);
    if (instead) {
      heard.push(...lettersIn(instead));
      return;
    }
    for (const { page, keys = [], from = 0, to = Infinity } of node.content || []) {
      for (const key of keys) {
        const own = (pages[page]?.characters || []).filter(({ text }) => text.key === key);
        for (const { code } of own.slice(from, to))
          heard.push(...lettersIn(String.fromCodePoint(code)));
      }
    }
    node.children?.forEach(visit);
  };
  nodes.forEach(visit);
  return heard.sort();
}

/** Whether every letter of the first list is in the second as often. Both are sorted. */
function isWithin(some, all) {
  let at = 0;
  for (const letter of some) {
    while (at < all.length && all[at] < letter) at += 1;
    if (all[at] !== letter) return false;
    at += 1;
  }
  return true;
}

/** The parts of a block of text as they can stand in another one. A field may go with its words. */
function inlineParts(node, hasFields = false) {
  const { rest, said } = withoutSaid(node);
  // Said for this block alone, not for all that it is put together with.
  if (Object.keys(said).length)
    return [{ id: node.id, role: 'Span', ...said, children: inlineParts(rest, hasFields) }];
  if (!node.children?.length) return [{ role: null, content: node.content || [] }];
  const own = node.content?.length ? [{ role: null, content: node.content }] : [];
  return [
    ...own,
    ...node.children.flatMap(child => {
      if (child.role === 'Lbl') return [{ ...child, role: 'Span' }];
      if (!child.role || INLINE.has(child.role)) return [child];
      if (child.role === 'Form' && hasFields) return [child];
      if (child.role === 'LBody' || child.role === 'P') return inlineParts(child, hasFields);
      return refuse('mixed-content');
    })
  ];
}

class Correction {
  constructor(view, plan, pages, isPerson) {
    this.view = view;
    this.isPerson = isPerson;
    this.countOf = letterCounts(pages);
    this.pages = pages;
    this.id = 0;
    const visit = node => {
      this.id = Math.max(this.id, node.id || 0);
      node.children?.forEach(visit);
    };
    plan.children.forEach(visit);
    this.blocks = new Map(view.blocks.map(block => [block.number, block]));
    /** The table that goes on from the page before. It keeps its place. */
    this.ongoing = view.before?.find(({ number }) => number === 0);
    this.hidden = new Map(view.hidden.map(entry => [entry.number, entry]));
    /** Numbers whose blocks went into another block. */
    this.gone = new Set();
    this.shown = new Set(this.blocks.keys());
    this.silenced = [];
    /** Texts that a person made a picture of, and gives new words. */
    this.pictured = [];
    this.revealed = [];
    /** For blocks whose step was left out: the block they stay behind. */
    this.behind = new Map();
    this.changes = 0;
    /** Whether a table was laid. */
    this.hasLaid = false;
    this.refused = [];
    this.notes = [];
  }

  /** One step of the correction; each checks everything before it changes anything. */
  attempt(name, step, ids = []) {
    try {
      if (step() !== false) this.changes += 1;
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      this.refused.push(error.code);
      this.notes.push(noteOf(name, error));
      const [head, ...others] = ids.filter(id => this.shown.has(id));
      for (const id of others) if (!this.behind.has(id)) this.behind.set(id, head);
    }
  }

  node(role, rest) {
    this.id += 1;
    return { id: this.id, role, ...rest };
  }

  /** The units of the page by their number: `Map<number, unit[]>`. */
  take(units) {
    const byId = new Map(units.map(unit => [unit.node.id, unit]));
    this.units = new Map();
    for (const { number, id } of this.view.blocks) {
      if (!byId.has(id)) refuse('unknown-block');
      this.units.set(number, [byId.get(id)]);
    }
    const { id } = this.ongoing || {};
    if (byId.has(id)) this.units.set(0, [byId.get(id)]);
  }

  /** A block or a text that is not read yet, as the list of the page has it. */
  entry(number) {
    if (number === 0) return this.ongoing;
    return this.blocks.get(number) || this.hidden.get(number);
  }

  /** What a number stands for: more than one after a split. */
  pieces(number) {
    const own = this.units.get(number);
    if (!own?.length || this.gone.has(number)) refuse('unknown-block');
    return own;
  }

  /** The one unit of a number. */
  one(number) {
    const own = this.pieces(number);
    if (own.length !== 1) refuse('changed-twice');
    return own[0];
  }

  /** Texts that are not read yet and are named together with others are read from now on. */
  revealTexts(ids) {
    const hidden = ids.filter(id => this.hidden.has(id) && !this.shown.has(id));
    if (hidden.some(id => this.hidden.get(id).role === 'Figure')) refuse('wrong-kind');
    if (ids.some(id => !this.hidden.has(id) && !this.shown.has(id))) refuse('unknown-block');
    for (const id of ids) if (this.shown.has(id)) this.pieces(id);
    for (const id of hidden) this.reveal(id, this.hidden.get(id), 'P');
  }

  textNode(node, role) {
    if (role === 'LI') {
      return this.node('LI', {
        children: [this.node('LBody', { children: inlineParts(node, this.isPerson) })]
      });
    }
    const isPlain = !['LI', 'Note', 'Link'].includes(node.role);
    if (isPlain) return { ...node, role };
    const { box } = node;
    return this.node(role, {
      ...(box ? { box } : {}),
      children: inlineParts(node, this.isPerson)
    });
  }

  /** Letters that are a picture, such as those of a logo. Whoever calls it one says its words. */
  pictureOf(node, { box }) {
    const content = [];
    everyItem(node, item => {
      if (item.annotation !== undefined) refuse('mixed-content');
      content.push(item);
    });
    this.pictured.push(node);
    return { id: node.id, role: 'Figure', alt: '', box, content };
  }

  role({ id, role, level }) {
    if (!REVIEW_ROLES.includes(role)) refuse('unknown-role');
    const hidden = !this.shown.has(id) && this.hidden.get(id);
    if (hidden) return role === 'Artifact' ? false : this.reveal(id, hidden, role);
    const unit = this.one(id);
    const { node } = unit;
    if (role === 'Artifact') {
      const block = this.blocks.get(id);
      const isText = TEXTS.has(node.role);
      // A head that repeats must still be read somewhere, also after the looks at other pages.
      const isKept = block?.copies?.some(({ isSilenced }) => !isSilenced);
      const maySilence = block?.maySilence && (block.isPageNumber || isKept);
      if (!isText || (!maySilence && !this.isPerson)) {
        if (id > 1) this.behind.set(id, id - 1);
        refuse('would-be-silent');
      }
      if (block) block.isSilenced = true;
      this.silenced.push(node);
      this.units.set(id, []);
      this.gone.add(id);
      return true;
    }
    const depth = isCount(level, MOST_LEVELS) && level ? level : 1;
    if (node.role === role) {
      if (role !== 'LI' || !level || unit.depth === depth) return false;
      unit.depth = depth;
      return true;
    }
    if (!TEXTS.has(node.role)) refuse('wrong-kind');
    if (role === 'Figure') {
      if (!this.isPerson) refuse('wrong-kind');
      this.units.set(id, [{ node: this.pictureOf(node, this.blocks.get(id)) }]);
      return true;
    }
    this.units.set(id, [
      { node: this.textNode(node, role), ...(role === 'LI' ? { depth, isNew: true } : {}) }
    ]);
    return true;
  }

  /**
   * Labels that were read as loose words go into the picture of their chart, whose description says
   * them. It always needs one: until then a person is asked.
   */
  chart(ids) {
    if (!ids.length || new Set(ids).size !== ids.length) refuse('changed-twice');
    for (const id of ids) {
      const hidden = !this.shown.has(id) && this.hidden.get(id);
      if (hidden) this.reveal(id, hidden, hidden.role === 'Figure' ? 'Figure' : 'P');
    }
    const units = ids.map(id => this.one(id));
    const isLabel = ({ role, text }) =>
      role === 'Figure' ||
      role === 'Table' ||
      (TEXTS.has(role) &&
        !/^H\d/.test(role) &&
        text.length <= LONGEST_LABELS &&
        !/\p{L}{3}[^.!?]{20,}[.!?](?:\s|$)/u.test(text));
    const entries = ids.map(id => this.entry(id));
    if (units.every(({ node }) => node.role === 'Figure')) refuse('no-chart');
    units.forEach(({ node }, at) => {
      if (!isLabel({ role: node.role, text: entries[at].text || '' })) refuse('no-chart');
      // What an author or a person said of it would be lost.
      if (node.role === 'Figure' && node.alt) refuse('no-chart');
      if (!entries[at].rows) return;
      const cells = entries[at].rows.flat();
      if (cells.some(({ text }) => text.length > LONGEST_LABELS)) refuse('no-chart');
    });
    const box = entries
      .map(entry => entry.box)
      .reduce((sum, own) => [
        Math.min(sum[0], own[0]),
        Math.min(sum[1], own[1]),
        Math.max(sum[2], own[2]),
        Math.max(sum[3], own[3])
      ]);
    const isInside = ({ box: own, text = '', role }) => {
      const [x, y] = [(own[0] + own[2]) / 2, (own[1] + own[3]) / 2];
      const isIn = x > box[0] && x < box[2] && y > box[1] && y < box[3];
      return isIn && role !== 'Figure' && text.length > LONGEST_LABELS;
    };
    if (this.view.blocks.some(block => !ids.includes(block.number) && isInside(block)))
      refuse('no-chart');
    const nodes = units.map(({ node }) => node);
    const content = [];
    for (const node of nodes)
      everyItem(node, item => {
        if (item.annotation !== undefined) refuse('mixed-content');
        content.push(item);
      });
    this.pictured.push(...nodes);
    const { id } = nodes.find(({ role }) => role === 'Figure') || nodes[0];
    this.units.set(ids[0], [{ node: { id, role: 'Figure', alt: '', box, content } }]);
    for (const other of ids.slice(1)) this.gone.add(other);
  }

  /** Something that was not read gets a place. */
  reveal(number, { role: kind, content, box, text }, role) {
    if ((kind === 'Figure') !== (role === 'Figure')) refuse('wrong-kind');
    const isEntry = role === 'LI';
    const node =
      kind === 'Figure'
        ? this.node('Figure', { alt: '', box, isPicture: true, content })
        : this.node(isEntry ? 'P' : role, { text, box, content });
    this.revealed.push(node);
    this.shown.add(number);
    this.units.set(number, [
      isEntry ? { node: this.textNode(node, 'LI'), depth: 1, isNew: true } : { node }
    ]);
  }

  /** The places of everything in some nodes, as `contentIn` counts them. */
  placesOf(nodes) {
    return contentIn(nodes, this.countOf);
  }

  /** The letters of a node without spaces, and where each one stands. */
  lettersOf(node) {
    const letters = [];
    everyItem(node, ({ page, keys = [], from = 0, to = Infinity }) => {
      for (const key of keys) {
        const own = (this.pages[page]?.characters || []).filter(({ text }) => text.key === key);
        own.slice(from, to).forEach(({ code }, at) => {
          const char = lettersIn(String.fromCodePoint(code));
          if (char) letters.push({ char, at: `${page}:${key}:${from + at}` });
        });
      }
    });
    return letters;
  }

  /** The part of a node with some of its letters. */
  part(node, letters, isFirst) {
    let isBefore = isFirst;
    const visit = own => {
      if (own.role === 'Figure') {
        const [place] = this.placesOf([own]).filter(at => letters.all.has(at));
        if (place) isBefore = letters.own.has(place);
        return isBefore ? own : null;
      }
      // A link goes with its first letter; the rest of its words is plain text.
      const isLink = own.role === 'Link' && letters.own.has(this.lettersOf(own)[0]?.at);
      const content = (own.content || []).flatMap(item => {
        if (item.annotation !== undefined) {
          const place = `${item.page}@${item.annotation}`;
          if (letters.all.has(place)) return letters.own.has(place) ? [item] : [];
          return own.role === 'Link' ? (isLink ? [item] : []) : isBefore ? [item] : [];
        }
        return (item.keys || []).flatMap(key => {
          const count = this.countOf(item.page, key);
          if (!count) return isBefore ? [{ page: item.page, keys: [key] }] : [];
          const [from, to] = [item.from || 0, Math.min(item.to ?? Infinity, count)];
          const kept = [];
          for (let at = from; at < to; at += 1) {
            const place = `${item.page}:${key}:${at}`;
            // A space belongs to the letter before it.
            if (letters.all.has(place)) isBefore = letters.own.has(place);
            if (isBefore) kept.push(at);
          }
          if (!kept.length) return [];
          const isWhole = kept.length === count;
          return [
            {
              page: item.page,
              keys: [key],
              ...(isWhole ? {} : { from: kept[0], to: kept.at(-1) + 1 })
            }
          ];
        });
      });
      const children = (own.children || []).map(visit).filter(Boolean);
      const hasText = content.some(({ keys }) => keys) || children.length;
      if (!hasText && (own.role === 'Link' || !content.length)) return null;
      const { text: _, content: __, children: ___, ...rest } = own;
      for (const key of ['actualText', 'alt']) {
        if (rest[key]) rest[key] = this.partOfWords(own, rest[key], letters);
      }
      return {
        ...rest,
        ...(own.role === 'Link' && !isLink ? { role: 'Span' } : {}),
        id: isFirst ? own.id : (this.id += 1),
        ...(content.length ? { content } : {}),
        ...(children.length ? { children } : {})
      };
    };
    return visit(node);
  }

  /** The words said instead of a node, only those for some of its letters. */
  partOfWords(node, words, letters) {
    const own = this.lettersOf(node);
    if (own.every(({ at }) => letters.own.has(at))) return words;
    // Other words than those that are drawn cannot be divided.
    if (own.map(({ char }) => char).join('') !== lettersIn(words)) refuse('words-not-found');
    const places = own.flatMap(({ char, at }) => Array(char.length).fill(at));
    let next = 0;
    let kept = '';
    for (const char of words) {
      const { length } = lettersIn(char);
      if (!length ? next && letters.own.has(places[next - 1]) : letters.own.has(places[next]))
        kept += char;
      next += length;
    }
    return kept.trim();
  }

  /** Where words start in a text without spaces; words that stand there twice say nothing. */
  startOf(all, before, from) {
    const wanted = lettersIn(before);
    const at = wanted.length > 1 ? all.indexOf(wanted, from) : -1;
    if (at < 1) refuse('words-not-found');
    if (all.indexOf(wanted, at + 1) < 0) return at;
    // The end of a text is a place of its own: a word of the margin that got into it.
    if (!all.endsWith(wanted)) refuse('words-twice');
    return all.length - wanted.length;
  }

  split({ id, parts }) {
    const unit = this.one(id);
    const { node } = unit;
    if (!TEXTS.has(node.role)) refuse('wrong-kind');
    const letters = this.lettersOf(node);
    const all = letters.map(({ char }) => char).join('');
    const starts = [];
    for (const { before, role } of listOf(parts).filter(Boolean)) {
      if (!REVIEW_ROLES.includes(role) || role === 'Artifact' || role === 'Figure')
        refuse('unknown-role');
      starts.push({ at: this.startOf(all, before, (starts.at(-1)?.at || 0) + 1), role });
    }
    if (!starts.length) refuse('words-not-found');
    // `indexOf` counts in half characters; letters outside the usual ones take two.
    const places = letters.flatMap(({ char, at }) => Array(char.length).fill(at));
    const every = new Set(places);
    const pieces = [{ at: 0 }, ...starts].map(({ at, role }, piece) => {
      const own = new Set(places.slice(at, starts[piece]?.at));
      const made = this.part(node, { all: every, own }, piece === 0);
      if (!made) refuse('words-not-found');
      if (!piece) return { ...unit, node: made };
      return {
        node: this.textNode(made, role),
        ...(role === 'LI' ? { depth: unit.depth || 1, isNew: true } : {})
      };
    });
    this.units.set(id, pieces);
  }

  /** The number of a table. A page with a single one leaves no doubt which one is meant. */
  tableAt(id) {
    const tables = this.view.blocks.filter(({ rows }) => rows);
    const isTable = id === 0 || tables.some(({ number }) => number === id);
    return !isTable && !this.ongoing && tables.length === 1 && !this.isPerson
      ? tables[0].number
      : id;
  }

  /**
   * Tables beside each other that were read as one: `apart` has the first columns of the others. The
   * heads are wanted for each of them.
   */
  apart(id, { apart, below, headRows, headColumns }) {
    const [columns, rowsBelow] = [apart, below].map(listOf);
    const unit = this.one(id);
    if (unit.node.role !== 'Table') refuse('wrong-kind', `${id} is no table`);
    if (id === 0) refuse('goes-on');
    if (columns.length && rowsBelow.length)
      refuse('wrong-count', 'only one of "apart" and "below" can be done at once');
    if (![...columns, ...rowsBelow].every(at => Number.isInteger(at) && at > 1))
      refuse('wrong-count');
    const { rowsAt = [] } = this.entry(id) || {};
    if (rowsBelow.some(at => at > rowsAt.length)) refuse('wrong-count');
    const make = (role, rest) => this.node(role, rest);
    const nodes = columns.length
      ? partedAt(
          unit.node,
          columns.map(column => column - 1),
          make
        )
      : partedBelow(
          unit.node,
          rowsBelow.map(at => rowsAt[at - 1]),
          make
        );
    if (!nodes)
      refuse(
        'wrong-count',
        'a cell of the table lies across the place where it is parted, or it has no such column or row'
      );
    for (const node of nodes) {
      if (!headRows && !headColumns) break;
      const rows = rowsOf(node);
      if (!isCount(headRows, rows.length - 1) || !isCount(headColumns, 3)) refuse('wrong-count');
      this.nameHeads(rows, headRows, headColumns);
      const captions = node.children.filter(({ role }) => role === 'Caption');
      node.children = [...captions, ...this.groups(rows, headRows)];
    }
    this.units.set(
      id,
      nodes.map(node => ({ ...unit, node }))
    );
  }

  table(entry) {
    const { id: named, titleRows, headRows, headColumns, groupRows, asText } = entry;
    const id = this.tableAt(named);
    if (listOf(entry.apart).length || listOf(entry.below).length) {
      this.apart(id, entry);
      return;
    }
    const unit = this.one(id);
    const { node } = unit;
    if (node.role !== 'Table') refuse('wrong-kind', `${id} is no table`);
    const all = rowsOf(node);
    const captions = (node.children || []).filter(({ role }) => role === 'Caption');
    // The list of a page counts only the rows that stand on it.
    const { rowsAt = all.map((_, at) => at), rowCount = all.length } = this.entry(id) || {};
    const indexOf = count => (count ? (rowsAt[count - 1] ?? all.length) + 1 : 0);
    const groupsAt = listOf(groupRows).map(row => {
      if (!isCount(row, rowsAt.length) || !row) refuse('wrong-count');
      return all[rowsAt[row - 1]];
    });
    if (id === 0) {
      // A correction of the page before took rows out of it: the numbers of the list hold no more.
      if (rowCount !== all.length) refuse('goes-on', CHANGED_BEFORE);
      if (asText === 'rows' || asText === 'columns' || titleRows || headRows) refuse('goes-on');
      if (!isCount(headColumns, 3)) refuse('wrong-count');
      this.nameHeads(
        rowsAt.map(at => all[at]),
        0,
        headColumns,
        groupsAt
      );
      this.units.set(id, [
        {
          ...unit,
          node: { ...node, children: [...captions, ...this.groups(all, headRowsOf(all))] }
        }
      ]);
      return;
    }
    const before = captions.map(caption => ({ node: { ...caption, role: 'P' } }));
    if (asText === 'rows' || asText === 'columns') {
      this.units.set(id, [...before, ...this.asText(all, asText === 'columns')]);
      return;
    }
    if (
      !isCount(titleRows, rowsAt.length - 1) ||
      !isCount(headRows, rowsAt.length - titleRows) ||
      !isCount(headColumns, 3)
    ) {
      refuse('wrong-count');
    }
    // `normalizePlan` would make the first row heads again.
    if (this.isPerson && !headRows && !headColumns) refuse('no-heads');
    const from = indexOf(titleRows);
    const heads = headRows ? indexOf(titleRows + headRows) - from : 0;
    const title = this.asText(all.slice(0, from), false);
    const rest = all.slice(from);
    this.nameHeads(rest, heads, headColumns, groupsAt);
    this.units.set(id, [
      ...(titleRows ? before : []),
      ...title,
      {
        ...unit,
        node: {
          ...node,
          children: [...(titleRows ? [] : captions), ...this.groups(rest, heads)]
        }
      }
    ]);
  }

  groups(rows, headRows) {
    const body = rows.slice(headRows);
    return [
      ...(headRows ? [this.node('THead', { children: rows.slice(0, headRows) })] : []),
      ...(body.length ? [this.node('TBody', { children: body })] : [])
    ];
  }

  /** `groupRows`: rows that are one name for the rows below. Those that are one already stay so. */
  nameHeads(rows, headRows, headColumns, groupRows = []) {
    const grid = gridOf(cellsIn(rows));
    const width = Math.max(0, ...grid.map(({ length }) => length));
    rows.forEach((row, at) => {
      const isGroup = at >= headRows && (groupRows.includes(row) || isGroupName(row));
      if (isGroup) {
        const [name, ...others] = (row.children || []).filter(isFilled);
        if (!name || others.length || (name.rowSpan || 1) > 1) refuse('wrong-count');
        if (grid[at].some(({ isBelow }) => isBelow)) refuse('wrong-count');
        row.children = [Object.assign(name, { role: 'TH', scope: 'Row', colSpan: width })];
        return;
      }
      grid[at].forEach(({ cell, isFirst }, column) => {
        if (!isFirst) return;
        const isHead = at < headRows;
        const isRowHead = !isHead && column < headColumns && isFilled(cell);
        cell.role = isHead || isRowHead ? 'TH' : 'TD';
        if (isHead || isRowHead) cell.scope = isHead ? 'Column' : 'Row';
        else delete cell.scope;
      });
    });
  }

  /**
   * `Tyres`, `Fee` further down in a table with the heads `Doors`, `Fee`, or the heads of the page
   * before: heads again, for the rows below. As a value, `Fee` would be said twice.
   */
  headsAgain(rows, heads) {
    const wordsIn = own =>
      gridOf(cellsIn(own)).map(line =>
        Array.from(line, entry => (entry ? heardIn([entry.cell], this.pages).join('') : ''))
      );
    const known = wordsIn(heads);
    wordsIn(rows).forEach(([, ...words], at) => {
      const isAgain = known.some(([, ...own]) => words.every((word, place) => word === own[place]));
      if (!isAgain || !words.some(word => word.length > 2)) return;
      for (const cell of rows[at].children.filter(isFilled))
        Object.assign(cell, { role: 'TH', scope: 'Column' });
    });
  }

  /** The cells of rows as paragraphs. */
  asText(rows, isByColumn) {
    const cells = gridOf(cellsIn(rows)).flatMap((line, at) =>
      line.flatMap(({ cell, isFirst }, column) => (isFirst ? [{ cell, at, column }] : []))
    );
    if (isByColumn) cells.sort((a, b) => a.column - b.column || a.at - b.at);
    const isInline = child => !child.role || INLINE.has(child.role) || child.role === 'Form';
    return cells.flatMap(({ cell }) => {
      const { content, children = [], lang, actualText, alt } = cell;
      if (actualText || alt)
        return unitsOf([this.node('P', { children: inlineParts(cell, this.isPerson) })]);
      const texts = [];
      let line = content?.length ? this.node('P', { children: [{ role: null, content }] }) : null;
      if (line) texts.push(line);
      for (const child of children) {
        if (isInline(child) && child.role !== 'Form') {
          if (!line) texts.push((line = this.node('P', { children: [] })));
          line.children.push(child);
        } else {
          line = null;
          texts.push(child);
        }
      }
      if (lang) for (const text of texts) text.lang ??= lang;
      return unitsOf(texts);
    });
  }

  join(ids) {
    if (new Set(ids).size !== ids.length || ids.length < 2) refuse('changed-twice');
    this.revealTexts(ids);
    // Of a block that was split, its start is joined; the rest follows after all of it.
    const units = ids.map(id => this.pieces(id)[0]);
    const cutOff = ids.flatMap(id => this.pieces(id).slice(1));
    const [first, ...others] = units;
    if (first.node.role === 'Table') {
      if (others.some(({ node }) => node.role !== 'Table')) refuse('wrong-kind');
      const rows = units.map(({ node }) => rowsOf(node));
      if (new Set(rows.map(own => widthOf(cellsIn(own)))).size > 1) {
        refuse('wrong-count', 'the tables have not as many columns: use "layTables" for them');
      }
      if (others.some(({ node }) => node.children?.some(({ role }) => role === 'Caption')))
        refuse('mixed-content');
      const captions = (first.node.children || []).filter(({ role }) => role === 'Caption');
      for (const part of rows.slice(1)) withoutOwnHeads(rows[0], part, this.pages);
      first.node = {
        ...first.node,
        children: [...captions, ...this.groups(rows.flat(), headRowsOf(rows[0]))]
      };
    } else {
      if (units.some(({ node }) => !TEXTS.has(node.role))) refuse('wrong-kind');
      const found = units.flatMap(({ node }) => inlineParts(node, true));
      const isField = ({ role }) => role === 'Form';
      // A field that stands in the middle of a sentence is said after it.
      const start = found.findIndex(part => !isField(part));
      const parts = this.isPerson
        ? found
        : [
            ...found.slice(0, Math.max(start, 0)),
            ...found.slice(Math.max(start, 0)).filter(part => !isField(part)),
            ...found.slice(Math.max(start, 0)).filter(isField)
          ];
      const { node } = first;
      const { rest: frame } = withoutSaid(node);
      if (node.role === 'LI') {
        // Words that are said for the whole entry are said for its label, too.
        const label = !saidOf(node).length && node.children?.find(({ role }) => role === 'Lbl');
        const body = label ? parts.slice(1) : parts;
        first.node = {
          ...frame,
          children: [...(label ? [label] : []), this.node('LBody', { children: body })]
        };
      } else {
        const { text: _, content: __, ...rest } = frame;
        first.node = { ...rest, children: parts };
      }
    }
    this.units.set(ids[0], [first, ...cutOff]);
    for (const id of ids.slice(1)) this.gone.add(id);
  }

  grid({ rows, headRows, headColumns }) {
    const lines = listOf(rows).map(listOf);
    const width = Math.max(0, ...lines.map(cells => cells.length));
    if (lines.length < 2 || width < 2 || !isCount(headRows, lines.length - 1))
      refuse('wrong-count');
    if (!isCount(headColumns, width - 1) || headRows + headColumns < 1) refuse('wrong-count');
    const ids = lines.flatMap(cells => cells.flatMap(listOf));
    if (!ids.length || new Set(ids).size !== ids.length) refuse('changed-twice');
    this.revealTexts(ids);
    const nodeOf = id => {
      const { node } = this.one(id);
      if (!TEXTS.has(node.role) && node.role !== 'Figure') refuse('wrong-kind');
      return node.role === 'Figure' ? node : this.textNode(node, 'P');
    };
    const made = lines.map(cells =>
      this.node('TR', {
        children: Array.from({ length: width }, (_, column) =>
          this.node('TD', { children: listOf(cells[column]).map(nodeOf) })
        )
      })
    );
    this.nameHeads(made, headRows, headColumns);
    this.units.set(ids[0], [
      { node: this.node('Table', { children: this.groups(made, headRows) }) }
    ]);
    for (const id of ids.slice(1)) this.gone.add(id);
  }

  /** The parts of a node without the blocks around them, as they can stand in a cell. */
  looseParts(node) {
    const { rest, said } = withoutSaid(node);
    if (Object.keys(said).length) {
      return [this.node('Span', { ...said, children: this.looseParts(rest) })];
    }
    const own = node.content?.length ? [{ role: null, content: node.content }] : [];
    return [
      ...own,
      ...(node.children || []).flatMap(child => {
        if (child.role === 'Lbl') return [{ ...child, role: 'Span' }];
        const isWhole = ['Form', 'Figure', 'Formula', 'Table'].includes(child.role);
        return !child.role || INLINE.has(child.role) || isWhole ? [child] : this.looseParts(child);
      })
    ];
  }

  /** A text that is not read yet, without what only the list of the page needs: its lines. */
  unread(number) {
    const { role, text, box, content } = this.entry(number);
    return { node: { role, text, box, content } };
  }

  /**
   * What goes into a table that is laid again: the rows of the one table that also stands on other
   * pages, and the cells and texts of this page as `sources`.
   */
  sourcesOf(ids) {
    const { index } = this.view;
    const sources = [];
    const captions = [];
    let base = null;
    let kept = { earlier: [], later: [] };
    for (const id of ids) {
      const { node } = this.shown.has(id) || id === 0 ? this.one(id) : this.unread(id);
      if (node.role !== 'Table') {
        if (!TEXTS.has(node.role) && node.role !== 'Figure') refuse('wrong-kind');
        sources.push({ node, id });
        continue;
      }
      const rows = rowsOf(node).filter(row => (row.children || []).some(isFilled));
      const pagesOf = row => {
        const found = new Set();
        everyItem(row, ({ page }) => found.add(page));
        return found;
      };
      const isOwn = row => pagesOf(row).has(index);
      const [first, last] = [rows.findIndex(isOwn), rows.findLastIndex(isOwn)];
      const own = first < 0 ? [] : rows.slice(first, last + 1);
      if (!own.length || own.some(row => pagesOf(row).size > 1)) refuse('goes-on');
      const others = { earlier: rows.slice(0, first), later: rows.slice(last + 1) };
      const isLong = others.earlier.length + others.later.length > 0;
      if (isLong && (kept.earlier.length || kept.later.length)) refuse('goes-on');
      if (isLong) kept = others;
      if (!base || isLong) base = node;
      captions.push({ node, own: node.children.filter(({ role }) => role === 'Caption') });
      for (const row of own) {
        for (const cell of (row.children || []).filter(isFilled)) sources.push({ node: cell });
      }
    }
    for (const source of sources) source.places = new Set(this.placesOf([source.node]));
    return { sources, captions, base, ...kept };
  }

  /** The nodes for some pieces, each source once and in the order of its first piece. */
  nodesFor(pieces, sources) {
    const groups = new Map();
    for (const piece of pieces) {
      const { source } = piece;
      if (!groups.has(source)) groups.set(source, []);
      groups.get(source).push(piece);
    }
    return [...groups].map(([source, own]) => {
      const { node, lines } = source;
      sources.delete(source);
      if (own.length === lines.length) return { source, node, isWhole: true };
      const letters = {
        all: new Set(lines.flatMap(({ places }) => places)),
        own: new Set(own.flatMap(({ places }) => places))
      };
      const part = this.part(node, letters, own.includes(lines[0]));
      return { source, node: part || refuse('words-not-found') };
    });
  }

  /**
   * A table made again from the pieces of blocks and tables: which piece belongs to which cell
   * follows from its place on the page, see `tableGrid.js`.
   */
  layTable({ blocks, columns, rows, headRows, headColumns, groupRows, cells, out }) {
    const ids = listOf(blocks);
    if (!ids.length || new Set(ids).size !== ids.length) refuse('changed-twice');
    const unknown = ids.find(id => !this.entry(id) || this.gone.has(id));
    if (unknown !== undefined) {
      refuse('unknown-block', `${unknown} is no block of the list, or went into another one`);
    }
    const { sources, captions, base, earlier, later } = this.sourcesOf(ids);
    const pieces = ids.flatMap(id => {
      const { box, text, lines = [] } = this.entry(id);
      const own = lines.length ? lines : [{ box, kind: 'picture', content: [] }];
      return own.map(line => ({ text, ...line, id }));
    });
    for (const piece of pieces) {
      piece.places = this.placesOf([{ content: piece.content }]);
      piece.source = sources.find(({ id, places }) =>
        piece.places.length ? places.has(piece.places[0]) : id === piece.id
      );
      if (!piece.source) refuse('changed-twice');
      piece.isHeading = piece.source.id !== undefined && /^H\d$/.test(piece.source.node.role);
      for (const word of piece.words || []) {
        word.places = this.placesOf([{ content: word.content }]);
        word.source = piece.source;
      }
    }
    const originals = this.copiesIn(pieces);
    const single = pieces.filter(piece => !originals.has(piece));
    /** A number is a piece, or a block with all of its pieces. For a copy it is what it repeats. */
    const named = number => {
      const own = pieces.filter(piece => piece.number === number);
      const found = own.length ? own : pieces.filter(({ id }) => id === number);
      if (found.length) return [...new Set(found.map(piece => originals.get(piece) || piece))];
      return refuse('unknown-block', `${number} is no line or block of the ones in "blocks"`);
    };
    const highest = number => named(number)[0];
    const most = listOf(rows).length || pieces.length;
    if (!isCount(headRows, most) || !isCount(headColumns, 3)) refuse('wrong-count');
    if (earlier.length && headRows) {
      refuse('goes-on', 'table 0 has its heads on the page before: "headRows" must be 0');
    }
    const wanted = {
      columns: listOf(columns).map(highest),
      rows: listOf(rows).map(highest),
      headRows,
      headColumns,
      groupRows: listOf(groupRows),
      cells: listOf(cells)
        .filter(Boolean)
        .map(({ id, ...place }) => ({ ...place, pieces: named(id) })),
      out: new Set(listOf(out).flatMap(named))
    };
    let grid = layTable(single, wanted, refuse);
    ({ headRows, groupRows } = grid.wanted);
    if (isSectionRow(grid.rows, headRows)) {
      headRows -= 1;
      for (const piece of pieces) delete piece.dividedInto;
      grid = layTable(single, { ...grid.wanted, headRows }, refuse);
    }
    for (const piece of pieces) (piece.source.lines ||= []).push(...(piece.dividedInto || [piece]));
    const { above, below } = grid;
    const torn = [...above, ...below].find(
      ({ text, source }) => /^T[DH]$/.test(source.node.role) && A_NUMBER.test(text.trim())
    );
    if (torn) {
      // Behind a table nothing says what such a number belongs to.
      refuse(
        'numbers-outside',
        `${torn.number ?? torn.id} is a number of a table and would stand outside of it: a row of sums belongs to its table, also when it stands apart`
      );
    }
    if (earlier.length + later.length && grid.rows.length < 1) refuse('wrong-count');
    if (!earlier.length && !later.length && grid.rows.length < 2) refuse('wrong-count');
    if (headRows > grid.rows.length) refuse('wrong-count');
    if ((above.length && earlier.length) || (below.length && later.length)) refuse('goes-on');
    const wide = [earlier, later].filter(own => own.length).map(own => widthOf(cellsIn(own)));
    if (wide.some(columns => columns !== grid.width)) {
      refuse(
        'wrong-count',
        `the table has ${wide[0]} columns on the other page, so it needs ${wide[0]} here, not ${grid.width}`
      );
    }
    // All is well: only now something changes.
    this.revealTexts(ids.filter(id => id !== 0));
    const left = new Set(sources);
    const made = grid.rows.map(line =>
      this.node('TR', {
        children: line.map(({ colSpan, rowSpan, pieces: own }) => {
          const parts = this.nodesFor(own, left);
          const [only] = parts;
          const isAsBefore = parts.length === 1 && only.isWhole && only.node.role[0] === 'T';
          return this.node('TD', {
            ...(colSpan > 1 ? { colSpan } : {}),
            ...(rowSpan > 1 ? { rowSpan } : {}),
            children: isAsBefore
              ? this.wholeCell(only.node)
              : parts.flatMap(({ node }) =>
                  node.role === 'Figure' ? [node] : this.looseParts(node)
                )
          });
        })
      })
    );
    const outside = own =>
      this.nodesFor(own, left).map(({ source, node, isWhole }) => ({
        node:
          isWhole && source.id !== undefined
            ? this.textNode(node, /^H\d$/.test(node.role) ? node.role : 'P')
            : this.node('P', { children: this.looseParts(node) })
      }));
    const [before, after] = [outside(above), outside(below)];
    this.silenced.push(...this.nodesFor(originals.keys(), left).map(({ node }) => node));
    // What has no place on the page goes with the first cell.
    for (const { node } of left) made[0].children[0].children.push(...this.looseParts(node));
    const groupsAt = listOf(groupRows).map(row => made[row - 1]);
    this.nameHeads(made, headRows, headColumns, groupsAt);
    const heads = earlier.length ? earlier.slice(0, headRowsOf(earlier)) : made.slice(0, headRows);
    this.headsAgain(made.slice(headRows), heads);
    const all = [...earlier, ...made, ...later];
    const { text: _, box: __, content: ___, ...frame } = base || this.node('Table', {});
    const own = captions.find(({ node }) => node === base)?.own || [];
    const others = captions.flatMap(({ node, own: found }) => (node === base ? [] : found));
    const table = {
      ...frame,
      children: [...own, ...this.groups(all, earlier.length ? headRowsOf(all) : headRows)]
    };
    const target = ids.includes(0) ? 0 : (ids.find(id => !this.hidden.has(id)) ?? ids[0]);
    this.units.set(target, [
      ...before,
      ...others.map(caption => ({ node: { ...caption, role: 'P' } })),
      { node: table },
      ...after
    ]);
    for (const id of ids) if (id !== target) this.gone.add(id);
    this.dropCopies(ids);
    this.hasLaid = true;
  }

  /** The letters of some content on this page, without spaces. */
  drawnIn(content) {
    const { index } = this.view;
    const drawn = new Map();
    for (const { page, keys = [], from = 0, to } of content) {
      if (page !== index) continue;
      for (const key of keys) {
        const own = this.pages[page].characters.filter(({ text }) => text.key === key);
        own.slice(from, to).forEach((letter, at) => drawn.set(`${key}:${from + at}`, letter));
      }
    }
    return [...drawn.values()].filter(({ code }) => code > 32);
  }

  /**
   * Pieces that are drawn once more at the place of another one, as a shadow or a second layer: in
   * one cell they would be said twice. The longest is kept.
   *
   * @returns {Map<Object, Object>} Each copy with the piece that it repeats.
   */
  copiesIn(pieces) {
    const copies = new Map();
    const places = new Map();
    // A link or a field goes with its words.
    const isPlain = ({ node }) => !this.placesOf([node]).some(place => place.includes('@'));
    const drawn = pieces
      .filter(({ kind }) => !kind)
      .map(piece => ({ piece, letters: this.drawnIn(piece.content) }))
      .sort((a, b) => b.letters.length - a.letters.length);
    for (const { piece, letters } of drawn) {
      const found = letters.map(letter => around(letter).map(at => places.get(at)));
      const owners = found.map(own => own.find(Boolean));
      if (letters.length && owners.every(Boolean) && isPlain(piece.source))
        copies.set(piece, owners[0]);
      else for (const letter of letters) places.set(placeOf(letter), piece);
    }
    return copies;
  }

  /**
   * Texts that are drawn twice at one place: what stands in the table is not read once more beside it.
   */
  dropCopies(ids) {
    const lettersOf = number =>
      (this.entry(number)?.lines || []).flatMap(({ content }) => this.drawnIn(content));
    const places = new Set(ids.flatMap(lettersOf).map(letter => placeOf(letter)));
    const isCopy = letter => around(letter).some(at => places.has(at));
    for (const number of this.blocks.keys()) {
      if (ids.includes(number) || this.gone.has(number)) continue;
      const units = this.units.get(number);
      if (units.length !== 1 || !TEXTS.has(units[0].node.role) || isMixed(units[0].node)) continue;
      const letters = lettersOf(number);
      if (!letters.length || !letters.every(isCopy)) continue;
      this.silenced.push(units[0].node);
      this.units.set(number, []);
      this.gone.add(number);
    }
  }

  /** The content of a cell that only gets another place. */
  wholeCell(cell) {
    const isSaid = saidOf(cell).length > 0;
    if (isSaid) return this.looseParts(cell);
    return [
      ...(cell.content?.length ? [{ role: null, content: cell.content }] : []),
      ...(cell.children || [])
    ];
  }

  /** The units of the page in their new order; every number exactly once. */
  ordered(order) {
    const wanted = [...this.shown].filter(number => !this.gone.has(number));
    if (!order.length) {
      if (wanted.some(number => this.hidden.has(number))) refuse('no-place');
      return wanted.flatMap(number => this.units.get(number));
    }
    if (new Set(order).size !== order.length) refuse('block-twice');
    // What stays hidden may be named, and says nothing.
    if (order.some(number => !this.shown.has(number) && !this.hidden.has(number)))
      refuse('unknown-block');
    const own = order.filter(number => this.shown.has(number) && !this.gone.has(number));
    for (const number of wanted) {
      if (own.includes(number) || !this.behind.has(number)) continue;
      const at = own.indexOf(this.behind.get(number));
      if (at >= 0) own.splice(at + 1, 0, number);
    }
    if (own.length !== wanted.length) {
      const missing = wanted.filter(number => !own.includes(number));
      refuse('block-missing', `the blocks ${missing.join(', ')} are missing in it`);
    }
    return own.flatMap(number => this.units.get(number));
  }

  /** Units as nodes again: entries that follow each other are one list. */
  nodesOf(units) {
    const out = [];
    const usedLists = new Set();
    let open = [];
    let contents = null;
    const start = (list, role, more) => {
      const isFree = list && !usedLists.has(list.id);
      if (list) usedLists.add(list.id);
      const { content: _, children: __, ...rest } = list || this.node(role, more);
      return { ...rest, ...(isFree || !list ? {} : { id: (this.id += 1) }), children: [] };
    };
    for (const { node, list, depth = 1, isNew } of units) {
      if (node.role === 'TOCI') {
        open = [];
        if (!contents || (list && contents.source && contents.source !== list)) {
          contents = { source: list, node: start(list, 'TOC') };
          out.push(contents.node);
        }
        contents.node.children.push(node);
        continue;
      }
      contents = null;
      if (node.role !== 'LI') {
        open = [];
        out.push(node);
        continue;
      }
      // Only how deep entries stand to each other counts: the first one of a run is never below another.
      while (open.length > 1 && open.at(-2).depth >= depth) open.pop();
      const last = open.at(-1);
      const level = last && last.depth < depth ? open.length + 1 : Math.max(open.length, 1);
      if (last && last.depth > depth) last.depth = depth;
      const isOther = !isNew && list && last?.source && last.source !== list;
      if (isOther) open.length = Math.min(open.length, level - 1);
      if (open.length < level) {
        const made = start(list, 'L', { numbering: 'Disc' });
        if (level === 1) out.push(made);
        else {
          const entry = open[level - 2].node.children.at(-1);
          let body = entry.children?.find(({ role }) => role === 'LBody');
          if (!body) entry.children = [...(entry.children || []), (body = this.node('LBody', {}))];
          body.children = [
            ...(body.content?.length ? [{ role: null, content: body.content }] : []),
            ...(body.children || []),
            made
          ];
          delete body.content;
        }
        open.push({ source: list, node: made, depth });
      }
      const own = open[level - 1];
      own.source ||= list;
      own.node.children.push(node);
    }
    return out;
  }
}

/**
 * Entries of a list whose levels all change by the same: to each other they stand as before, and only
 * the list of the page before would be torn from them.
 */
function withoutShift({ blocks }, roles) {
  const left = new Set();
  const wanted = new Map(roles.filter(Boolean).map(entry => [entry.id, entry]));
  const check = run => {
    const shifts = run.map(({ number, depth = 1 }) => {
      const { role, level } = wanted.get(number) || {};
      return role === 'LI' && level > 0 ? level - depth : null;
    });
    if (shifts.every(shift => shift !== null && shift === shifts[0]))
      for (const { number } of run) left.add(number);
  };
  let run = [];
  for (const block of [...blocks, null]) {
    const role = wanted.get(block?.number)?.role;
    if (block?.role === 'LI' && (!role || role === 'LI')) run.push(block);
    else {
      if (run.length) check(run);
      run = [];
    }
  }
  return roles.filter(entry => !left.has(entry?.id));
}

/** Where the texts of a page go that has nothing to read so far: after the pages before it. */
function placeOnPage(plan, page) {
  const isBefore = node =>
    node.content?.some(item => item.page < page) || node.children?.some(isBefore);
  return plan.children.findLastIndex(isBefore) + 1;
}

/** Heads of a part that are not those of the first part again are rows: such a part has none. */
function withoutOwnHeads(first, part, pages) {
  const heads = first.slice(0, headRowsOf(first));
  const wordsOf = own => heardIn(own, pages).join('');
  const repeated = headRowsOf(part);
  if (!repeated || wordsOf(heads) === wordsOf(part.slice(0, repeated))) return;
  const count = Math.max(
    0,
    ...first
      .slice(heads.length)
      .filter(row => !isGroupName(row))
      .slice(0, 1)
      .map(({ children = [] }) => children.findIndex(({ role }) => role !== 'TH'))
  );
  for (const { children = [] } of part.slice(0, repeated)) {
    children.forEach((cell, at) => {
      const isName = at < count && isFilled(cell);
      cell.role = isName ? 'TH' : 'TD';
      if (isName) cell.scope = 'Row';
      else delete cell.scope;
    });
  }
}

/**
 * Applies the corrections of one page to a plan.
 *
 * @param {Object} plan - After `normalizePlan`; its children are replaced when all is well, and left
 *   alone otherwise. `normalizePlan` has to run again.
 * @param {Object[]} pages - From `readDocument`.
 * @param {Object} view - Of the page, from `blocksOf` for this very plan.
 * @param {Object} answer - `{ order, roles, join, split, tables, newTables, layTables, charts }`, see
 *   `service/reviewPages.js`. Everything in it is checked here.
 * @param {{ isPerson?: boolean }} [options] - A person may also silence a text and call it a picture:
 *   they see the page, and ask for just that. All other checks are the same.
 *   `isLaying`: false leaves out `layTables`, for a page whose laid table was not right.
 * @returns {{ isChanged: boolean, hasLaid?: boolean, refused: string[], notes?: string[] }} `hasLaid`: a
 *   table was laid again; `refused`: codes of what was not possible; `notes`: the same in words, for a model that is asked again.
 */
export function applyReview(plan, pages, view, answer, { isPerson = false, isLaying = true } = {}) {
  const [wishes, splits, tables, joins, grids, laid, charts, order] = [
    answer.roles,
    answer.split,
    answer.tables,
    answer.join,
    answer.newTables,
    answer.layTables,
    answer.charts,
    answer.order
  ].map(listOf);
  const roles = withoutShift(view, wishes);
  if (![roles, splits, tables, joins, grids, laid, charts, order].some(({ length }) => length)) {
    return { isChanged: false, refused: [] };
  }
  try {
    const correction = new Correction(view, plan, pages, isPerson);
    const ids = new Set(view.blocks.map(({ id }) => id));
    const isOwn = node => unitsOf([node]).some(unit => ids.has(unit.node.id));
    const ongoing = view.before?.find(({ number }) => number === 0);
    const isOngoing = [...tables, ...laid].some(
      entry => entry && (entry.id === 0 || listOf(entry.blocks).includes(0))
    );
    if (isOngoing && ongoing) ids.add(ongoing.id);
    let first = plan.children.findIndex(isOwn);
    let last = plan.children.findLastIndex(isOwn);
    if (isOngoing && ongoing) ids.delete(ongoing.id);
    if (first < 0) {
      if (!isPerson || ids.size) refuse('unknown-block');
      first = placeOnPage(plan, view.index);
      last = first - 1;
    }
    const slice = structuredClone(plan.children.slice(first, last + 1));
    const before = contentIn(slice, correction.countOf);
    const heardBefore = heardIn(slice, pages);
    const units = unitsOf(slice);
    correction.take(units);
    for (const entry of roles.filter(Boolean)) {
      correction.attempt('"roles"', () => correction.role(entry));
    }
    for (const entry of splits.filter(Boolean)) {
      correction.attempt('"split"', () => correction.split(entry));
    }
    for (const entry of tables.filter(Boolean)) {
      correction.attempt('"tables"', () => correction.table(entry));
    }
    for (const ids of joins.map(listOf)) {
      correction.attempt('"join"', () => correction.join(ids), ids);
    }
    for (const entry of grids.filter(Boolean)) {
      const ids = listOf(entry.rows).flatMap(cells => listOf(cells).flatMap(listOf));
      correction.attempt('"newTables"', () => correction.grid(entry), ids);
    }
    for (const entry of laid.filter(Boolean)) {
      const lay = () => (isLaying ? correction.layTable(entry) : refuse('taken-back'));
      correction.attempt('"layTables"', lay, listOf(entry.blocks));
    }
    for (const entry of charts.filter(Boolean)) {
      const ids = listOf(entry.blocks);
      correction.attempt('"charts"', () => correction.chart(ids), ids);
    }
    const { refused, notes } = correction;
    const made = correction.ordered(order);
    if (!correction.changes && !order.length) return { isChanged: false, refused, notes };
    // Blocks of other pages stay where they are between those of this one.
    const places = units.flatMap(({ node }, at) => (ids.has(node.id) ? [at] : []));
    const result = places.length ? [] : [...made];
    let next = 0;
    units.forEach((unit, at) => {
      if (isOngoing && unit.node.id === ongoing?.id) result.push(...correction.units.get(0));
      else if (!ids.has(unit.node.id)) result.push(unit);
      else if (at === places.at(-1)) result.push(...made.slice(next));
      else if (next < made.length) result.push(made[next++]);
    });
    const nodes = correction.nodesOf(result);
    const after = contentIn([...nodes, ...correction.silenced], correction.countOf);
    const expected = [...before, ...contentIn(correction.revealed, correction.countOf)].sort();
    if (after.length !== expected.length || after.some((place, at) => place !== expected[at])) {
      refuse('content-differs');
    }
    // The marks are all there; what counts is that their words are heard as well.
    const heard = heardIn([...nodes, ...correction.silenced, ...correction.pictured], pages);
    if (!isWithin(heardBefore, heard)) refuse('words-lost');
    plan.children.splice(first, last - first + 1, ...nodes);
    return { isChanged: true, hasLaid: correction.hasLaid, refused, notes };
  } catch (error) {
    if (error instanceof Refusal) {
      const step = ['block-missing', 'block-twice', 'unknown-block', 'no-place'].includes(
        error.code
      )
        ? 'Nothing was changed. "order"'
        : 'Nothing was changed';
      return { isChanged: false, refused: [error.code], notes: [noteOf(step, error)] };
    }
    throw error;
  }
}

/** The page every item of a node stands on, in its order. */
function pagesOf(node) {
  const pages = [];
  everyItem(node, ({ page }) => pages.push(page));
  return pages;
}

/** Two tables that follow each other from one page to the next, or why they are not one. */
function partsOf(plan, page) {
  const { children } = plan;
  const last = children.findIndex(node => node.role === 'Table' && pagesOf(node)[0] === page);
  const first = children.slice(0, Math.max(last, 0)).findLastIndex(({ role }) => role === 'Table');
  if (first < 0 || Math.max(...pagesOf(children[first])) !== page - 1) refuse('no-table-before');
  const between = children.slice(first + 1, last);
  if (between.some(({ role }) => /^H\d|^Figure$/.test(role))) refuse('no-table-before');
  const [upper, lower] = [children[first], children[last]];
  if (widthOf(cellsIn(rowsOf(upper))) !== widthOf(cellsIn(rowsOf(lower)))) refuse('wrong-count');
  return { first, last, between, upper, lower };
}

/** The refusal of `whyApart` in words. */
export const adviceOf = code =>
  noteOf('"isTableContinued"', {
    code,
    ...(code === 'wrong-count'
      ? { detail: 'the table has not as many columns as the one on the page before: lay it again' }
      : {})
  });

/** Why the first table of a page cannot go on from the page before, or null when it can. */
export function whyApart(plan, page) {
  try {
    partsOf(plan, page);
    return null;
  } catch (error) {
    if (error instanceof Refusal) return error.code;
    throw error;
  }
}

/**
 * Makes the first table of a page and the last one of the page before a single table, so its heads
 * are said here as well. What stands between them, such as a note, is read after it. Heads that are
 * repeated stay; other rows that were taken for heads of the columns are rows. Call it for the last
 * pages first, and only after `whyApart`; `normalizePlan` has to run again.
 *
 * @param {Object} plan - Changed in place.
 * @param {Object[]} pages - From `readDocument`.
 * @param {number} page - From 0.
 */
export function continueTable(plan, pages, page) {
  const { first, last, between, upper, lower } = partsOf(plan, page);
  const [above, rows] = [rowsOf(upper), rowsOf(lower)];
  const heads = above.slice(0, headRowsOf(above));
  withoutOwnHeads(above, rows, pages);
  const captions = (lower.children || []).filter(({ role }) => role === 'Caption');
  const kept = (upper.children || []).filter(({ role }) => role === 'Caption');
  const groupOf = (role, own) => (own.length ? [{ role, children: own }] : []);
  const { text: _, ...frame } = upper;
  const table = {
    ...frame,
    children: [
      ...kept,
      ...groupOf('THead', heads),
      ...groupOf('TBody', [...above.slice(heads.length), ...rows])
    ]
  };
  const notes = captions.map(caption => ({ ...caption, role: 'P' }));
  plan.children.splice(first, last - first + 1, table, ...notes, ...between);
}
