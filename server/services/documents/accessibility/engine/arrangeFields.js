// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Forms: every field is read right after its own name, a box to tick right
 * before its words, a grid of names and fields is no table, and the titles of
 * the sections are headings.
 *
 * Works on the plan and only moves what is there: no letter and no field gets
 * lost, and none is added.
 *
 * @module services/documents/accessibility/engine/arrangeFields
 */

import { findColumns, isInside, linesOf } from './formLayout.js';

const BLOCKS = new Set(
  'P H1 H2 H3 H4 H5 H6 L LI Table TOC TOCI Sect Note BlockQuote Figure Form Caption'.split(' ')
);
const HEADING = /^H[1-6]$/;
/** What only says how words are arranged; a link or a note stays in one piece. */
const ARRANGED = new Set([...BLOCKS, 'THead', 'TBody', 'TR', 'TD', 'TH', 'LBody', 'Lbl', 'Span']);
['Figure', 'Form', 'Note', 'TOC', 'TOCI'].forEach(role => ARRANGED.delete(role));
/** Lines of dots and dashes to write on, and what is written differently in a name. */
const FILLING = /[\s_\p{Pd}\u00AD\p{Cc}.…:\uFFFC]/gu;
const LONGEST_TITLE = 100;
/** A numbered question can be longer. */
const LONGEST_QUESTION = 250;
/** `3. Costs`, `3.1 Room` */
const NUMBERED = /^\d{1,2}(?:[.)]|\.\d{1,2})+\s?\p{Lu}/u;
/** Letters of the few words beside a box. */
const SHORT = 40;
/** Printed boxes to tick. */
const BOX = /\s*[\u2610\u25A1\u25A2\uF06F\uF071\uF0A8]/;
/** So many letters between a name and its field are something else. */
const FAR = 80;

const plainOf = text => String(text || '').replace(FILLING, '');
const middleOf = (low, high) => (low + high) / 2;
const sizeOf = ({ text: { fontSize, matrix } }) => fontSize * Math.hypot(matrix[2], matrix[3]) || 1;
/** Not a text at the margin that runs up the page. */
const isUpright = ({ letter: { text } }) => Math.abs(text.matrix[1]) <= Math.abs(text.matrix[0]);
const isBold = ({ text }) =>
  Boolean(text.isBold) || /bold|heavy|black/i.test(text.font?.name || '');
const charOf = ({ code }) => String.fromCodePoint(code || 0xfffd);
const around = boxes => [
  Math.min(...boxes.map(([left]) => left)),
  Math.min(...boxes.map(([, bottom]) => bottom)),
  Math.max(...boxes.map(([, , right]) => right)),
  Math.max(...boxes.map(([, , , top]) => top))
];
/** How far apart two boxes are, across and up. */
const between = (a, b) => [
  Math.max(0, a[0] - b[2], b[0] - a[2]),
  Math.max(0, a[1] - b[3], b[1] - a[3])
];
const isLevel = (a, b) => {
  const shared = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return shared > 0.4 * Math.min(a[3] - a[1], b[3] - b[1]);
};

/** `5` is 1, `5.6` is 2. */
const depthOf = ({ text }) => text.match(/^[\d.]+/)[0].match(/\d+/g).length;
const isPartOf = ({ letter }, { letters }) => letters.some(other => other.letter === letter);

const partOf = ({ node }) => Number(node.label?.match(/ \((\d+)\/\d+\)$/)?.[1]) || 0;
const nameOfParts = ({ node }) => node.label?.replace(/ \(\d+\/(\d+)\)$/, ' $1');

/** The outermost node a letter is in. */
const blockOf = ({ node, path }) => path[0] || node;

const isOnPage = (node, index) =>
  Boolean(
    node.content?.some(({ page }) => page === index) ||
    node.children?.some(child => isOnPage(child, index))
  );

/** One page of the plan: what is read on it, in this order. */
class FormPage {
  constructor(page, plan, nextId, others) {
    this.index = page.index;
    /** Outermost nodes that have nothing on this page. */
    this.others = others;
    this.plan = plan;
    this.nextId = nextId;
    this.fields = new Map(
      page.annotations
        .filter(({ subtype, isHidden }) => subtype === 'Widget' && !isHidden)
        .map(field => [field.index, field])
    );
    /** What became of the grids. */
    this.opened = [];
    /** Fields and headings of the columns of persons. */
    this.persons = new Map();
    this.heads = new Set();
    this.byKey = new Map();
    for (const letter of page.characters) {
      const { key } = letter.text;
      if (!this.byKey.has(key)) this.byKey.set(key, []);
      this.byKey.get(key).push(letter);
    }
    const sizes = page.characters.map(sizeOf).sort((a, b) => a - b);
    this.size = sizes[sizes.length >> 1] || 10;
  }

  make(role, rest) {
    return { id: this.nextId(), role, ...rest };
  }

  isButton(field) {
    return field.fieldType === 'Btn' && field.box[2] - field.box[0] < 30;
  }

  /** The field of a node, when it stands for one of this page. */
  fieldOf({ role, content }) {
    const [item] = content || [];
    if (role !== 'Form' || item?.page !== this.index || item.annotation === undefined) return null;
    return this.fields.get(item.annotation) || null;
  }

  isHere(node) {
    return !this.others.has(node) && isOnPage(node, this.index);
  }

  isElsewhere(node) {
    return Boolean(
      node.content?.some(({ page }) => page !== this.index) ||
      node.children?.some(child => this.isElsewhere(child))
    );
  }

  /**
   * Letters and fields as they are read.
   * @returns {{ letters: Object[], forms: Object[] }} A letter knows its `node`, the `item` of its
   *   content and its place `at` in it; a field how many letters are read `before` it.
   */
  read(nodes = this.plan.children) {
    const letters = [];
    const forms = [];
    let signs = '';
    let isSpaced = false;
    const visit = (node, path) => {
      const field = this.fieldOf(node);
      if (field) forms.push({ node, path, field, before: letters.length });
      for (const [itemAt, item] of (node.content || []).entries()) {
        if (item.page !== this.index || item.annotation !== undefined) continue;
        for (const [keyAt, key] of (item.keys || []).entries()) {
          const own = this.byKey.get(key) || [];
          for (let at = item.from || 0; at < Math.min(item.to ?? Infinity, own.length); at += 1) {
            const char = charOf(own[at]);
            if (letters.length && /[.,;]/.test(char)) letters.at(-1).tail = char;
            const parts = char.normalize('NFKC').replace(FILLING, '');
            if (!parts && !/[\s_\p{Cc}]/u.test(char)) signs = (signs + char).slice(-3);
            isSpaced ||= /\s/.test(char);
            for (const part of parts) {
              letters.push({
                char: part,
                signs,
                isSpaced,
                letter: own[at],
                node,
                path,
                itemAt,
                keyAt,
                at
              });
              signs = '';
              isSpaced = false;
            }
          }
        }
      }
      node.children?.forEach(child => visit(child, [...path, node]));
    };
    for (const node of nodes) if (!this.others.has(node)) visit(node, []);
    return { letters, forms };
  }

  textOf(node) {
    return this.read([node])
      .letters.map(({ char }) => char)
      .join('');
  }

  boxOf(node) {
    const { letters, forms } = this.read([node]);
    const boxes = [
      ...letters.map(({ letter }) => letter.box),
      ...forms.map(({ field }) => field.box)
    ];
    return boxes.length ? around(boxes) : null;
  }

  /** The children a node stands among. */
  siblingsOf(path) {
    return path.length ? path.at(-1).children : this.plan.children;
  }

  /**
   * Where the name of a field is read: the nearest place with the words of its
   * label, or the words right above or below it.
   *
   * @returns {{ from: number, to: number, box: number[] }|null} Places in `letters`.
   */
  nameOf({ node, path, field }, state) {
    state.names ??= new Map();
    if (!state.names.has(node)) {
      // In a table the heads name a field, not what stands above or below the table.
      const isWritten = !this.isButton(field) && !path.some(({ role }) => role === 'Table');
      const isOpened = this.opened.some(({ fields }) => fields.has(field));
      const above = isWritten && isOpened && this.beside(field, state, 1, 2.5);
      let own = this.labelIn(node, field, state);
      if (above && !(own?.from <= above.from && own.to >= above.to))
        own = { ...above, isWhole: true };
      const name =
        (own?.isWhole && own) ||
        (isWritten && this.beside(field, state, 1)) ||
        own ||
        (isWritten && !node.label && this.beside(field, state, -1)) ||
        (isWritten && !node.label && this.farAbove(field, state));
      state.names.set(node, name || null);
    }
    return state.names.get(node);
  }

  labelIn({ label = '' }, field, { letters }) {
    const { box } = field;
    const isButton = this.isButton(field);
    // The parts of an account number: `IBAN (2/6)`.
    const wanted = plainOf(label.replace(/ \(\d+\/\d+\)$/, '').normalize('NFKC'));
    if (!wanted) return null;
    const text = letters.map(({ char }) => char).join('');
    let best = null;
    for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
      const to = at + wanted.length;
      const own = around(letters.slice(at, to).map(({ letter }) => letter.box));
      const [across, up] = between(own, box);
      if (across > 9 * this.size || up > 2.5 * this.size) continue;
      const isWhole = blockOf(letters[at]) === blockOf(letters[to - 1]);
      // Above a field a name starts where the field does.
      const isOnLine = isLevel(own, box);
      // What stands behind a field to write in belongs to the next one.
      const isBehind = isOnLine && !isButton && own[0] > box[2] - 1;
      const extra = (isWhole ? 0 : 3) + (isBehind ? 6 : 0);
      const away = (isOnLine ? 1 : 4) * across + 2 * up + extra * this.size;
      if (!best || away < best.away)
        best = { from: at, to, away, box: own, isWhole, isLabel: true };
    }
    return best;
  }

  /** The words right above (`1`) or below (`-1`) a field, when nothing on its own line names it. */
  beside({ box }, { letters, forms = [] }, side, reach = 1) {
    const [left, bottom, right, top] = box;
    const { size } = this;
    const isNamed = letters.some(
      ({ letter: { box: own } }) =>
        isLevel(own, box) && own[2] <= left + 1 && own[2] > left - 8 * size
    );
    if (isNamed) return null;
    const near = letters.flatMap((entry, at) => {
      const own = entry.letter.box;
      const away = side > 0 ? own[1] - top : bottom - own[3];
      const isNear = away < reach * size && away > -0.5 * size;
      return isNear && own[0] < right && own[2] > left - 0.6 * size ? [at] : [];
    });
    if (!near.length) return null;
    const ys = near.map(at => letters[at].letter.y);
    const y = side > 0 ? Math.min(...ys) : Math.max(...ys);
    const line = near.filter(at => Math.abs(letters[at].letter.y - y) < 0.4 * size);
    const [from, to] = [line[0], line.at(-1) + 1];
    const words = line.map(at => letters[at]);
    if (to - from !== line.length || !/\p{L}{2}/u.test(words.map(({ char }) => char).join(''))) {
      return null;
    }
    // The title of what follows stands below a field, too.
    if (side < 0 && HEADING.test(blockOf(words[0]).role)) return null;
    const said = words.map(({ char }) => char).join('');
    if (side < 0 && forms.some(({ node }) => plainOf(node.label) === said)) return null;
    return { from, to, y, box: around(words.map(({ letter }) => letter.box)) };
  }

  /** The words at the top of a high cell, with no other field between them and this one. */
  farAbove(field, state) {
    const name = this.beside(field, state, 1, 4);
    if (!name || Math.abs(name.box[0] - field.box[0]) > this.size) return null;
    const isBetween = [...this.fields.values()].some(
      ({ box }) =>
        box !== field.box &&
        box[0] < name.box[2] &&
        box[2] > name.box[0] &&
        box[1] >= field.box[1] &&
        box[1] < name.box[3]
    );
    if (isBetween) return null;
    // All lines of a question
    const { letters } = state;
    const block = blockOf(letters[name.from]);
    let { from } = name;
    while (from > 0 && blockOf(letters[from - 1]) === block) from -= 1;
    const isQuestion =
      name.to - from <= LONGEST_QUESTION &&
      !state.forms.some(({ before }) => before > from && before < name.to);
    const box = around(letters.slice(from, name.to).map(({ letter }) => letter.box));
    return isQuestion ? { ...name, from, box } : name;
  }

  /** Put a field before or after a letter; a text around it is cut in two. */
  insert(form, letters, at, isAfter) {
    const { node, path, itemAt, keyAt, at: letterAt } = letters[at];
    const chain = [...path, node];
    const heading = chain.findIndex(({ role }) => HEADING.test(role) || role === 'Caption');
    if (heading >= 0) {
      // A heading holds no fields.
      const siblings = heading ? chain[heading - 1].children : this.plan.children;
      siblings.splice(siblings.indexOf(chain[heading]) + (isAfter ? 1 : 0), 0, form);
      return;
    }
    const item = node.content[itemAt];
    let cut = letterAt + (isAfter ? 1 : 0);
    const drawn = this.byKey.get(item.keys[keyAt]);
    // `Name:`, `Street _____`
    const isRest = letter => letter && charOf(letter).replace(FILLING, '') === '';
    while (isAfter && cut < (item.to ?? Infinity) && isRest(drawn[cut])) cut += 1;
    const whole = keys => (keys.length ? [{ ...item, keys }] : []);
    const part = (from, to) => {
      const isAll = !from && to >= drawn.length;
      const range = isAll ? { from: undefined, to: undefined } : { from, to };
      return from < to ? [{ ...item, keys: [item.keys[keyAt]], ...range }] : [];
    };
    const parts = [
      [
        ...node.content.slice(0, itemAt),
        ...whole(item.keys.slice(0, keyAt)),
        ...part(item.from ?? 0, cut)
      ],
      [
        ...part(cut, Math.min(item.to ?? Infinity, drawn.length)),
        ...whole(item.keys.slice(keyAt + 1)),
        ...node.content.slice(itemAt + 1)
      ]
    ].map(content => (content.length ? [this.make('Span', { content })] : []));
    const pieces = [...parts[0], form, ...parts[1]];
    if (BLOCKS.has(node.role) || !path.length || ['LBody', 'TD', 'TH'].includes(node.role)) {
      node.children = pieces;
      delete node.content;
      return;
    }
    // Words with a role of their own, such as a link or the number of an entry, stay in one piece.
    const siblings = this.siblingsOf(path);
    const place = siblings.indexOf(node);
    if (node.role === 'Span' && !node.children?.length) siblings.splice(place, 1, ...pieces);
    else siblings.splice(place + (isAfter ? 1 : 0), 0, form);
  }

  /** Move each field to its name, when something else is read between the two. */
  attach() {
    // From the end, so that fields with the same name stay in their order.
    for (const form of this.read()
      .forms.map(({ node }) => node)
      .reverse()) {
      const state = this.read();
      const own = state.forms.find(({ node }) => node === form);
      const place = this.placeFor(own, state);
      if (!place) continue;
      const siblings = this.siblingsOf(own.path);
      siblings.splice(siblings.indexOf(form), 1);
      this.insert(form, state.letters, place.at, place.isAfter);
    }
  }

  /** The parts of one number stay together: `IBAN (1/6)` to `IBAN (6/6)`. */
  gatherParts() {
    const { forms } = this.read();
    for (const form of [...forms].sort((a, b) => partOf(a) - partOf(b))) {
      const part = partOf(form);
      if (part < 2) continue;
      const name = nameOfParts(form);
      const before = this.read().forms.find(
        other => nameOfParts(other) === name && partOf(other) === part - 1
      );
      if (!before) continue;
      const own = this.read().forms.find(({ node }) => node === form.node);
      const siblings = this.siblingsOf(own.path);
      siblings.splice(siblings.indexOf(own.node), 1);
      const goal = this.siblingsOf(before.path);
      goal.splice(goal.indexOf(before.node) + 1, 0, own.node);
    }
  }

  /** Beside which letter a field has to be read; null where it stands well. */
  placeFor({ node, path, field, before }, state) {
    const { letters, forms } = state;
    const name = this.nameOf({ node, path, field }, state);
    if (!name) return null;
    const { path: way, node: words } = letters[name.from];
    const cell = path.find(({ role }) => role === 'TD' || role === 'TH');
    if (cell && ![...way, words].includes(cell)) return null;
    if (this.isButton(field) && field.box[0] < name.box[0]) {
      const place = { at: name.from, isAfter: false };
      if (before !== name.from) return place;
      const isAlone = this.siblingsOf(path).every(other => this.fieldOf(other));
      return isAlone && way[0] !== path[0] ? place : null;
    }
    const isBetween = forms.some(other => {
      if (other.node === node) return false;
      if (other.before > name.to && other.before < before) return true;
      const near = this.nameOf(other, state);
      return Boolean(near) && near.from >= name.to && near.to <= before;
    });
    const isFar = before < name.to || before - name.to > FAR || isBetween;
    return isFar ? { at: name.to - 1, isAfter: true } : null;
  }

  /**
   * Whether a table is a grid of names and fields: names stand above their
   * fields again and again, or each column has its own names and fields.
   */
  gridOf(table) {
    const state = this.read([table]);
    if (state.letters.length < 2 || this.isElsewhere(table)) return null;
    const box = this.boxOf(table);
    const fields = [...this.fields.values()].filter(
      ({ box: [l, b, r, t] }) =>
        middleOf(l, r) > box[0] &&
        middleOf(l, r) < box[2] &&
        middleOf(b, t) > box[1] - 2.5 * this.size &&
        middleOf(b, t) < box[3]
    );
    const written = fields.filter(field => !this.isButton(field));
    const names = new Map();
    for (const field of written) {
      const name = this.beside(field, state, 1, 1.5);
      if (name) names.set(field, name);
    }
    const levels = [];
    for (const { y } of names.values()) {
      if (!levels.some(level => Math.abs(level - y) < 0.5 * this.size)) levels.push(y);
    }
    if (
      levels.length &&
      levels.length + this.countLines(table) > 1 &&
      names.size > 0.6 * written.length
    )
      return { fields: new Set(fields) };
    const isByColumn = this.isByColumn(table, fields);
    const isGrid = isByColumn || this.isOfBoxes(table) || this.cutsWords(table);
    return isGrid && fields.length ? { fields: new Set(fields), isByColumn } : null;
  }

  rowsIn(table) {
    const rows = [];
    const visit = node => {
      if (node.role === 'TR') rows.push(node.children || []);
      else node.children?.forEach(visit);
    };
    visit(table);
    return rows;
  }

  /** The rows below fields with one text over boxes to tick: `Which of these?`. */
  countLines(table) {
    const rows = this.rowsIn(table).map(cells => ({
      isOne: cells.length === 1,
      hasText: cells.some(cell => this.textOf(cell)),
      fields: this.read(cells).forms.length
    }));
    return rows.filter(
      ({ isOne, hasText, fields }, at) =>
        isOne &&
        hasText &&
        !fields &&
        rows[at - 1]?.fields &&
        rows[at + 1]?.isOne &&
        rows[at + 1].fields
    ).length;
  }

  /** Whether columns run through words again and again: lines around fields, not of a table. */
  cutsWords(table) {
    const cuts = this.rowsIn(table).flatMap(cells => {
      const read = cells.map(cell => this.read([cell]).letters);
      return read.slice(1).filter(([start], at) => {
        const end = read[at].at(-1)?.letter;
        return (
          end &&
          start &&
          /\p{L}/u.test(charOf(end)) &&
          /\p{Ll}/u.test(start.char) &&
          Math.abs(start.letter.y - end.y) < 0.1 * this.size &&
          Math.abs(start.letter.box[0] - end.box[2]) < 0.15 * this.size
        );
      });
    });
    return cuts.length > 1;
  }

  /**
   * Whether there are only boxes to tick, each with its words in the same cell
   * or in the next one: columns to save room.
   */
  isOfBoxes(table) {
    const hasBox = cell => this.read([cell]).forms.some(({ field }) => this.isButton(field));
    const cells = this.rowsIn(table).flatMap(row =>
      row.map((cell, at) => ({
        hasText: Boolean(this.textOf(cell)),
        isTicked: hasBox(cell) || (at > 0 && !this.textOf(row[at - 1]) && hasBox(row[at - 1]))
      }))
    );
    const written = cells.filter(({ hasText }) => hasText);
    return written.length > 2 && written.filter(own => own.isTicked).length > 0.8 * written.length;
  }

  /** Whether every column says the same, with fields of its own: one for each person. */
  isByColumn(table, fields) {
    const rows = this.rowsIn(table).filter(cells => cells.some(cell => this.textOf(cell)));
    const [{ length } = []] = rows;
    if (!(length > 1) || rows.length < 2 || rows.some(cells => cells.length !== length))
      return false;
    const isSame = rows.filter(cells => {
      const [first, ...others] = cells.map(cell => this.textOf(cell));
      return first && others.every(text => text === first);
    });
    if (isSame.length < 0.6 * rows.length) return false;
    const boxes = isSame[0].map(cell => this.boxOf(cell));
    return boxes.every((box, at) => {
      const end = boxes[at + 1]?.[0] ?? Infinity;
      return fields.some(({ box: own }) => own[2] > box[0] - 3 * this.size && own[0] < end - 1);
    });
  }

  /**
   * Take letters and fields out of the plan.
   *
   * @param {(place: { box: number[] }) => *} keyOf - Where a letter or a field goes to; undefined
   *   leaves it where it is.
   * @returns {Map<*, Object[]>} Texts, one for each paragraph or cell they come from, by key.
   */
  take(keyOf) {
    const taken = new Map();
    const cuts = new Set();
    let last = null;
    let lastIn = null;
    const give = (key, piece, source) => {
      if (!taken.has(key)) taken.set(key, []);
      const blocks = taken.get(key);
      if (blocks.at(-1)?.source !== source) blocks.push({ source, pieces: [] });
      const { pieces } = blocks.at(-1);
      const text = pieces.at(-1);
      if (piece.role) pieces.push(piece);
      else if (cuts.has(text)) text.content.push(piece);
      else {
        pieces.push(this.make('Span', { content: [piece] }));
        cuts.add(pieces.at(-1));
      }
    };
    const cut = (item, source) => {
      if (item.page !== this.index || item.annotation !== undefined) return [item];
      const rest = [];
      for (const key of item.keys || []) {
        const drawn = this.byKey.get(key) || [];
        const [from, to] = [item.from ?? 0, Math.min(item.to ?? Infinity, drawn.length)];
        const own = drawn.slice(from, to);
        const isBlank = letter => !charOf(letter).normalize('NFKC').replace(FILLING, '');
        if (lastIn !== source) last = null;
        lastIn = source;
        last ??= own.find(letter => !isBlank(letter)) || null;
        // A space or a dot goes with the letter before it.
        const goals = own.map(letter => keyOf(isBlank(letter) ? last || letter : (last = letter)));
        for (let start = 0; start < Math.max(1, goals.length);) {
          let end = start + 1;
          while (end < goals.length && goals[end] === goals[start]) end += 1;
          const isAll = !own.length || (!from && end - start === drawn.length);
          const range = isAll
            ? { from: undefined, to: undefined }
            : { from: from + start, to: from + end };
          const part = { ...item, keys: [key], ...range };
          if (goals[start] === undefined) rest.push(part);
          else give(goals[start], part, source);
          start = end;
        }
      }
      return rest;
    };
    const visit = (node, source) => {
      const field = this.fieldOf(node);
      if (field || !ARRANGED.has(node.role)) {
        const box = field?.box || this.boxOf(node);
        const key = box && !this.isElsewhere(node) ? keyOf(field || { box }) : undefined;
        if (key === undefined) return true;
        give(key, node, source);
        return false;
      }
      const isOwn = BLOCKS.has(node.role) || node.role === 'TD' || node.role === 'TH';
      const own = isOwn ? node : source;
      const isEmpty = () => !node.content?.length && !node.children?.length;
      if (isEmpty()) return true;
      if (node.content) node.content = node.content.flatMap(item => cut(item, own));
      if (node.children) node.children = node.children.filter(child => visit(child, own));
      return !isEmpty();
    };
    const { children } = this.plan;
    for (const node of [...children]) {
      if (this.isHere(node) && !visit(node, node)) children.splice(children.indexOf(node), 1);
    }
    return taken;
  }

  /** Columns that ask the same of several persons are read one after the other. */
  readColumns() {
    const fields = [...this.fields.values()];
    const lines = linesOf(this.read().letters.filter(isUpright), this.size);
    const areas = findColumns(lines, fields, this.size);
    for (const area of areas) {
      const { children } = this.plan;
      const isIn = ({ box }) => isInside(box, area);
      const touched = children.filter(node => {
        if (!this.isHere(node)) return false;
        const { letters, forms } = this.read([node]);
        return letters.some(({ letter }) => isIn(letter)) || forms.some(({ field }) => isIn(field));
      });
      if (!touched.length || touched.some(node => this.isElsewhere(node))) continue;
      const above = touched.findLast(node => {
        const { letters } = this.read([node]);
        return letters.length && !isIn(letters[0].letter) && letters[0].letter.box[1] > area.bottom;
      });
      const mark = this.make('P', { children: [] });
      children.splice(children.indexOf(above || touched[0]) + (above ? 1 : 0), 0, mark);
      const columnOf = ({ box }) => {
        const x = box[2] - box[0] > this.size ? middleOf(box[0], box[2]) : box[0];
        return area.ends.findIndex(end => x < end);
      };
      const taken = this.take(place => (isIn(place) ? columnOf(place) : undefined));
      const blocks = area.ends.flatMap((_, column) =>
        this.arrangeColumn(taken.get(column) || [], area.heads?.[column])
      );
      children.splice(children.indexOf(mark), 1, ...blocks);
      const known = area.heads
        ? area
        : areas.find(
            ({ heads, ends }) =>
              heads &&
              ends.length === area.ends.length &&
              ends.every((end, at) => end === area.ends[at])
          );
      for (const [column, head] of (known?.heads || []).entries()) {
        const words = this.spell(head.letters);
        for (const { node } of this.read(taken.get(column)?.flatMap(({ pieces }) => pieces) || [])
          .forms) {
          if (node.label?.startsWith(words)) node.label = node.label.slice(words.length).trim();
          // `Mother, 4` counts the fields and names none.
          if (!/\p{L}/u.test(node.label || '')) delete node.label;
          this.persons.set(node, words);
        }
      }
    }
  }

  /** The paragraphs of one column from top to bottom. */
  arrangeColumn(texts, head) {
    const blocks = texts
      .map(({ pieces }) => {
        const node = this.make('P', { children: pieces });
        const { letters, forms } = this.read([node]);
        const top = letters.length
          ? letters[0].letter.box[3]
          : (forms[0]?.field.box[3] ?? Infinity);
        return { node, top, letters, forms };
      })
      .sort((a, b) => b.top - a.top);
    const isHead = ({ letters, forms }) =>
      head && !forms.length && letters.length && letters.every(entry => isPartOf(entry, head));
    const isNumber = ({ letters, forms }) =>
      letters.length && !forms.length && !/\p{L}/u.test(this.spell(letters));
    const names = blocks.filter(block => block.letters.length && !isNumber(block));
    const read = new Set(blocks);
    for (const block of blocks) {
      if (isHead(block)) this.heads.add(block.node);
      if (!isNumber(block)) continue;
      // `1.` left of a name, or of the field below that name
      const end = block.letters.at(-1).letter.box[2];
      const name = names.findLast(({ letters, top }) => {
        const up = top - block.top;
        return end < letters[0].letter.box[0] + 1 && up > -0.6 * this.size && up < 2.5 * this.size;
      });
      if (!name) continue;
      name.node.children.unshift(...block.node.children);
      read.delete(block);
    }
    return [...read].map(({ node }) => node);
  }

  /**
   * What stands on one line around fields, from left to right: texts, fields
   * to write in, and boxes with their words, also on two lines.
   *
   * @returns {Object[][]} From top to bottom.
   */
  rowsOfFields(state) {
    const { size } = this;
    const isFree = path => !path.some(({ role }) => role === 'Table' || HEADING.test(role));
    const letters = state.letters.filter(entry => {
      const way = [...entry.path, entry.node];
      return isUpright(entry) && isFree(way) && way.every(({ role }) => ARRANGED.has(role));
    });
    const texts = linesOf(letters, size).flatMap(line => line.texts);
    const forms = state.forms.filter(({ path }) => isFree(path));
    const buttons = forms.filter(({ field }) => this.isButton(field));
    /** The line right above (`1`) or below (`-1`) that starts at the same place. */
    const next = ({ box: [left, bottom] }, side) =>
      texts.find(({ box: other }) => {
        const step = side * (other[1] - bottom);
        return Math.abs(other[0] - left) < 0.3 * size && step > 0.8 * size && step < 1.45 * size;
      });
    const hasButton = ({ box }, own) =>
      buttons.some(({ field }) => {
        const gap = box[0] - field.box[2];
        return field !== own && isLevel(field.box, box) && gap > -2 && gap < 2 * size;
      });
    /** The text read before (`-1`) or after a text in the same paragraph, on the line beside it. */
    const readBeside = ({ letters: own, box }, side) => {
      const at = state.letters.indexOf(own.at(side < 0 ? 0 : -1));
      const other = state.letters[at + side];
      if (!other || blockOf(other) !== blockOf(state.letters[at])) return null;
      const text = texts.find(({ letters: all }) => all.includes(other));
      const step = text ? side * (box[1] - text.box[1]) : 0;
      return step > 0.8 * size && step < 1.8 * size ? text : null;
    };
    const members = [];
    const used = new Set();
    for (const { node, field } of buttons) {
      const { box } = field;
      const own = texts
        .filter(text => isLevel(text.box, box) && text.box[0] > box[2] - 2)
        .sort((a, b) => a.box[0] - b.box[0])[0];
      const isNext =
        own &&
        own.box[0] - box[2] < 2 * size &&
        !buttons.some(({ field: other }) => {
          const [left] = other.box;
          return isLevel(other.box, box) && left > box[0] && left < own.box[0];
        });
      if (!isNext) {
        // A box with a field to write in instead of words
        const line = forms.filter(({ field: other }) => isLevel(other.box, box));
        const [after] = line
          .filter(({ field: other }) => other.box[0] > box[2] - 2)
          .sort((a, b) => a.field.box[0] - b.field.box[0]);
        const isOther = Boolean(after) && !this.isButton(after.field);
        if (isOther && line.some(other => other.node !== node && other.node.label === node.label)) {
          delete node.label;
        }
        members.push({ box, forms: [node], letters: [], isOfText: !isOther });
        continue;
      }
      const words = [own];
      // `electric` above `drive`, both right of the box
      const above = next(own, 1);
      const before = above && readBeside(above, -1);
      let isOfOther =
        above && (/[?:]$/.test(this.endOf(above)) || (before && hasButton(before, field)));
      for (let text = above; text && !isOfOther; text = next(text, 1)) {
        isOfOther = used.has(text) || hasButton(text, field);
      }
      if (above && !isOfOther) words.unshift(above);
      const below = next(own, -1) || readBeside(own, 1);
      words.forEach(text => used.add(text));
      members.push({
        box,
        forms: [node],
        letters: words.flatMap(text => text.letters),
        words,
        isOfText: Boolean(below) && !hasButton(below, field)
      });
    }
    const isOfText = ({ box }) =>
      texts.some(({ box: other }) => {
        const step = Math.abs(box[1] - other[1]);
        return Math.abs(box[0] - other[0]) < size && step > 0.7 * size && step < 1.4 * size;
      });
    /** The first line of a numbered question whose next line starts below its first word. */
    const isOfQuestion = text => {
      if (!NUMBERED.test(this.spell(text.letters))) return false;
      const below = readBeside(text, 1);
      const indent = below ? below.box[0] - text.box[0] : 0;
      return indent > 0 && indent < 3 * size && !hasButton(below);
    };
    for (const text of texts) {
      if (used.has(text)) continue;
      const isPart = isOfText(text) || isOfQuestion(text);
      members.push({ box: text.box, forms: [], letters: text.letters, isOfText: isPart });
    }
    for (const form of forms) {
      const { box } = form.field;
      const name = !this.isButton(form.field) && this.nameOf(form, state);
      const isHigh = box[3] - box[1] > 2.4 * size;
      if (this.isButton(form.field) || (isHigh && name)) continue;
      const isNamedApart = Boolean(name) && !isLevel(name.box, box);
      const line = [box[0], box[1], box[2], Math.min(box[3], box[1] + 1.2 * size)];
      members.push({ box: line, forms: [form.node], letters: [], isWritten: true, isNamedApart });
    }
    const heightOf = ({ box }) => middleOf(box[1], box[3]);
    const rows = [];
    for (const member of members.sort((a, b) => heightOf(b) - heightOf(a))) {
      const row = rows.at(-1);
      if (row && heightOf(row.at(-1)) - heightOf(member) < 0.55 * size) row.push(member);
      else rows.push([member]);
    }
    return rows
      .filter(row => heightOf(row[0]) - heightOf(row.at(-1)) < 1.2 * size)
      .map(row => {
        // `Amount` can stand above the field of a line: `from [ ] to [ ] [ ] euros`.
        const isSentence =
          row.some(({ isWritten, isNamedApart }) => isWritten && !isNamedApart) &&
          row.filter(({ letters: own }) => own.length).length > 1;
        return row
          .filter(({ isNamedApart }) => isSentence || !isNamedApart)
          .sort((a, b) => a.box[0] - b.box[0]);
      })
      .filter(row => row.length);
  }

  /** A line with fields that is not read from left to right is put together again. */
  straighten() {
    const state = this.read();
    const order = new Map();
    let at = 0;
    for (const { node } of state.forms) {
      const { before } = state.forms.find(form => form.node === node);
      while (at < before) order.set(state.letters[at++].letter, order.size);
      order.set(node, order.size);
    }
    while (at < state.letters.length) order.set(state.letters[at++].letter, order.size);
    const tokens = [...order.keys()];
    const forms = new Set(state.forms.map(({ node }) => node));
    const placesOf = ({ forms: own, letters }) =>
      [...own, ...letters.map(({ letter }) => letter)].map(token => order.get(token));
    const rows = this.rowsOfFields(state);
    const hasFields = row => row.some(member => member.forms.length);
    const isTorn = row => {
      if (row.some(({ isOfText, box }, index) => isOfText || row[index + 1]?.box[0] < box[2] - 2)) {
        return false;
      }
      const places = row.flatMap(placesOf);
      const own = new Set(places);
      const isSorted = places.every((place, index) => !index || place > places[index - 1]);
      if (!isSorted) return true;
      const last = Math.max(...places);
      let others = 0;
      let hasFieldBetween = false;
      let isOnlyText = true;
      let hasTextAlone = false;
      for (let place = Math.min(...places); place <= last; place += 1) {
        const isField = forms.has(tokens[place]);
        if (own.has(place)) {
          isOnlyText = (isOnlyText || !own.has(place - 1)) && !isField;
          if (isOnlyText && (place === last || !own.has(place + 1))) hasTextAlone = true;
        } else {
          others += 1;
          hasFieldBetween ||= isField;
        }
      }
      if (!others) return false;
      // A column of fields is read to its end before the next one begins; `EUR` alone is no column.
      const isTornApart = hasTextAlone && row.filter(({ isWritten }) => isWritten).length > 1;
      return !hasFieldBetween || isTornApart || !hasFields(row);
    };
    // Each name is read with what stands right below it, in its own box: that is no torn line.
    const boxOf = token => (forms.has(token) ? this.fieldOf(token) : token).box;
    const isStacked = row => {
      if (!(row?.length > 1) || hasFields(row)) return false;
      const spans = row.map(member => {
        const places = placesOf(member);
        return { box: member.box, from: Math.min(...places), to: Math.max(...places) };
      });
      return spans.slice(1).every(({ box, from }, index) => {
        const { box: name, to } = spans[index];
        const between = tokens.slice(to + 1, from).map(boxOf);
        return (
          between.length > 0 &&
          between.every(
            own =>
              middleOf(own[1], own[3]) < name[1] &&
              own[1] > name[1] - 4 * this.size &&
              own[0] > name[0] - this.size &&
              own[2] < box[0] + 1
          )
        );
      });
    };
    const torn = rows.map(
      (row, index) =>
        row.length > 1 && !isStacked(row) && !isStacked(rows[index - 1]) && isTorn(row)
    );
    const chosen = rows.filter(
      (row, index) =>
        torn[index] && (hasFields(row) || (torn[index + 1] && hasFields(rows[index + 1])))
    );
    for (const row of chosen) this.putInLine(row);
    const isApart = ({ words, forms: own, letters }) =>
      words?.length > 1 &&
      placesOf({ forms: own, letters }).some((place, i, all) => i && place !== all[i - 1] + 1);
    for (const row of rows.filter(own => !chosen.includes(own))) {
      for (const member of row.filter(isApart)) this.putInLine([member]);
    }
  }

  /** Two paragraphs with a cut through their words are one: `heat p` and `ump` on each line. */
  healCuts() {
    const { letters: all } = this.read();
    const texts = linesOf(all, this.size).flatMap(line => line.texts);
    let blockIn = null;
    const mapBlocks = () => {
      blockIn = new Map(this.read().letters.map(entry => [entry.letter, blockOf(entry)]));
    };
    mapBlocks();
    for (const { letters: own } of texts) {
      const at = own.findIndex(({ char, letter }, index) => {
        const last = own[index - 1];
        return (
          last &&
          /\p{L}/u.test(last.char) &&
          /\p{Ll}/u.test(char) &&
          letter.box[0] - last.letter.box[2] < 0.1 * this.size &&
          blockIn.get(letter) !== blockIn.get(last.letter)
        );
      });
      if (at < 1) continue;
      const blocks = [own[at - 1], own[at]].map(({ letter }) => blockIn.get(letter));
      const { letters, forms } = this.read(blocks);
      const isText = blocks.every(node => node.role === 'P' && !this.isElsewhere(node));
      if (!isText || forms.length || letters.length > LONGEST_QUESTION) continue;
      const lines = linesOf(letters, this.size);
      const [first] = blocks;
      const { children } = this.plan;
      const mark = this.make('P', { children: [] });
      const start = Math.min(...blocks.map(node => children.indexOf(node)));
      if (start < 0 || lines.some(line => line.texts.length > 1)) continue;
      children.splice(start, 0, mark);
      const parts = new Map();
      const isFirst = new Set(this.read([first]).letters.map(({ letter }) => letter));
      lines.forEach(({ texts: [text] }, index) =>
        text.letters.forEach(({ letter }) =>
          parts.set(letter, 2 * index + (isFirst.has(letter) ? 0 : 1))
        )
      );
      const taken = this.take(place => parts.get(place));
      const pieces = [...taken.keys()]
        .sort((a, b) => a - b)
        .flatMap(key => taken.get(key).flatMap(text => text.pieces));
      // In one piece, so that no space gets into the word.
      mark.children = pieces.reduce((joined, piece) => {
        const text = joined.at(-1);
        if (text?.role === 'Span' && piece.role === 'Span' && text.content && piece.content) {
          text.content.push(...piece.content);
        } else joined.push(piece);
        return joined;
      }, []);
      mapBlocks();
    }
  }

  /** One paragraph from the texts and fields of a line. */
  putInLine(row) {
    const { children } = this.plan;
    const keys = new Map();
    row.forEach(({ letters, forms }, index) => {
      letters.forEach(({ letter }) => keys.set(letter, index));
      forms.forEach(node => keys.set(this.fieldOf(node), index));
    });
    const state = this.read();
    const first = state.letters.find(({ letter }) => keys.has(letter));
    if (!first) return;
    const lead = row.find(({ letters }) => letters.length).letters[0].letter;
    const block = blockOf(state.letters.find(({ letter }) => letter === lead));
    const rest = this.read([block]).letters.find(({ letter }) => !keys.has(letter));
    const mark = this.make('P', { children: [] });
    const isBelow = rest && rest.letter.y > lead.y + 0.6 * this.size;
    children.splice(children.indexOf(block) + (isBelow ? 1 : 0), 0, mark);
    const taken = this.take(place => keys.get(place));
    mark.children = row.flatMap(({ forms }, index) => {
      const pieces = (taken.get(index) || []).flatMap(text => text.pieces);
      const isForm = node => forms.includes(node);
      return [...pieces.filter(isForm), ...pieces.filter(node => !isForm(node))];
    });
    for (const { forms, words } of row) {
      if (words?.length > 1) forms[0].label = words.map(text => this.spell(text.letters)).join(' ');
    }
  }

  /** The person above a column is the title of what is asked there, and part of each name. */
  namePersons() {
    let level = 1;
    for (const node of this.plan.children) {
      if (this.heads.has(node)) node.role = `H${Math.min(6, level + 1)}`;
      else if (HEADING.test(node.role)) level = Number(node.role[1]);
    }
    for (const [node, words] of this.persons) {
      node.person = words;
      if (node.label) node.label = `${words}: ${node.label}`;
    }
  }

  /** The cells of a grid as paragraphs, each with its fields. */
  dissolve(table, { isByColumn }) {
    const rows = this.rowsIn(table);
    const cells = isByColumn
      ? rows[0].flatMap((_, column) => rows.map(row => [row[column]]))
      : rows.map(row => row);
    const caption = (table.children || []).filter(({ role }) => role === 'Caption');
    return [
      ...caption.map(node => ({ ...node, role: 'P' })),
      ...cells.reduce((blocks, own) => this.join(blocks, own), [])
    ];
  }

  /** The cells of one row; a word that a column has cut is put together again. */
  join(blocks, cells) {
    const parts = [];
    let end = null;
    for (const cell of cells) {
      const inside = cell?.children || [];
      const own = inside.some(({ role }) => BLOCKS.has(role) && role !== 'Form')
        ? inside
        : [this.make('P', cell?.content ? { content: cell.content } : { children: inside })];
      for (const part of own) {
        const { letters } = this.read([part]);
        const start = letters[0]?.letter;
        const at = parts.findLastIndex(({ role }) => role !== 'Form');
        const isCut =
          end &&
          start &&
          part.role === 'P' &&
          parts[at]?.role === 'P' &&
          Math.abs(start.y - end.y) < 0.2 * this.size &&
          Math.abs(start.box[0] - end.box[2]) < 0.35 * this.size;
        if (isCut) parts[at] = this.mergeTexts([parts[at], part]);
        else parts.push(part);
        if (part.role !== 'Form') end = letters.at(-1)?.letter || null;
      }
    }
    for (const part of parts) {
      const { letters, forms } = this.read([part]);
      // A field or a box at the start begins something new.
      const isText = part.role === 'P' && !forms.some(({ before }) => !before);
      const at = isText ? blocks.findIndex(block => this.goesOn(block, letters)) : -1;
      if (at >= 0) blocks.splice(at, 1, this.mergeTexts([blocks[at], part]));
      else blocks.push(part);
    }
    return blocks;
  }

  mergeTexts(nodes) {
    return this.make('P', { children: nodes.flatMap(node => this.piecesOf(node)) });
  }

  /** Whether a cell goes on with the text right above it: rows can be the lines of a text. */
  goesOn(block, letters) {
    if (block.role !== 'P' || !letters.length) return false;
    const above = this.read([block]);
    const { letter: first } = letters[0];
    const last = above.letters.at(-1)?.letter;
    const isClosed = above.forms.some(
      ({ before, field }) => before === above.letters.length && !this.isButton(field)
    );
    if (!last || isClosed) return false;
    const { letter: start } = above.letters.find(
      ({ letter }) => Math.abs(letter.y - last.y) < 0.3 * this.size
    );
    const size = sizeOf(first);
    const step = last.y - first.y;
    return (
      Math.abs(start.box[0] - first.box[0]) < 0.4 * size &&
      step > 0.8 * size &&
      step < 1.4 * size &&
      Math.abs(sizeOf(last) - size) < 0.1 * size &&
      isBold(last) === isBold(first)
    );
  }

  /** Grids of names and fields become texts and fields. */
  openGrids() {
    const visit = siblings => {
      for (const node of [...siblings]) {
        if (node.role !== 'Table') {
          if (node.children && this.isHere(node)) visit(node.children);
          continue;
        }
        const grid = this.isHere(node) && this.gridOf(node);
        if (!grid) continue;
        const dissolved = this.dissolve(node, grid);
        const above = siblings[siblings.indexOf(node) - 1];
        if (above?.role === 'Caption') above.role = 'P';
        siblings.splice(siblings.indexOf(node), 1, ...dissolved);
        this.opened.push(grid);
      }
    };
    visit(this.plan.children);
  }

  /** What is written right at a field names it, not the head of a column that is no table. */
  rename() {
    const state = this.read();
    for (const form of state.forms) {
      const { node, field } = form;
      const isOpened = this.opened.some(({ fields }) => fields.has(field));
      if (this.isButton(field)) {
        // The words after a box end at the next box.
        if (node.label) node.label = node.label.split(BOX)[0].trim() || node.label;
        else this.nameButton(form);
        continue;
      }
      if (node.label && !isOpened) continue;
      if (!node.label && this.nameInRow(form)) continue;
      const name = this.nameOf(form, state);
      if (name?.isLabel) continue;
      const isTaken = state.forms.some(other => {
        if (other === form || !(this.isButton(other.field) || (!isOpened && other.node.label))) {
          return false;
        }
        const near = this.nameOf(other, state);
        return near && name && near.from < name.to && near.to > name.from;
      });
      if (name && !isTaken) node.label = this.spell(state.letters.slice(name.from, name.to));
      else if (isOpened) delete node.label;
    }
  }

  /** The first cell of a row names the one field in it. */
  nameInRow({ node, path }) {
    const row = path.find(({ role }) => role === 'TR');
    if (!row || this.read([row]).forms.length > 1) return false;
    const [first, ...others] = row.children;
    const { letters } = this.read([first]);
    const isName = letters.length && letters.length < LONGEST_TITLE && !path.includes(first);
    if (!isName || others.some(cell => this.textOf(cell))) return false;
    node.label = this.spell(letters);
    return true;
  }

  /** The words of one name that stand in several paragraphs become one. */
  mergeNames() {
    for (const { node } of this.read().forms) {
      const state = this.read();
      const name = this.nameOf(
        state.forms.find(form => form.node === node),
        state
      );
      if (!name) continue;
      const words = state.letters.slice(name.from, name.to);
      const blocks = [...new Set(words.map(blockOf))];
      const { children } = this.plan;
      const at = children.indexOf(blocks[0]);
      const isRow = blocks.every(
        (block, index) => block.role === 'P' && children[at + index] === block
      );
      const hasOthers = () => this.read(blocks).forms.some(({ node: other }) => other !== node);
      if (blocks.length < 2 || at < 0 || !isRow || hasOthers()) continue;
      children.splice(at, blocks.length, this.mergeTexts(blocks));
    }
  }

  /** `B`, `BE`, `A1`: the only words beside a box, wherever they stand. */
  nameButton({ node, path }) {
    const block = path[0];
    if (block?.role !== 'P') return;
    const { letters, forms } = this.read([block]);
    if (forms.length > 1 || !letters.length || letters.length > SHORT) return;
    node.label = this.spell(letters);
  }

  /** The words below the line of a field name it: they are no title of what follows. */
  dropFalseTitles() {
    const state = this.read();
    for (const form of state.forms) {
      const name = !this.isButton(form.field) && this.nameOf(form, state);
      if (!name || name.box[3] > middleOf(form.field.box[1], form.field.box[3])) continue;
      const block = blockOf(state.letters[name.from]);
      if (HEADING.test(block.role)) block.role = 'P';
    }
  }

  spell(letters) {
    let text = '';
    let before = null;
    for (const { letter, signs, isSpaced } of letters) {
      if (letter === before) continue;
      const isNewLine = before && Math.abs(letter.y - before.y) > 0.4 * this.size;
      const gap = before ? letter.box[0] - before.box[2] : 0;
      // A hyphen or a dot has taken its place there.
      const room = (signs ? 0.6 : 0.17) * this.size;
      if (text) text += signs;
      if (isNewLine || gap > room || (signs && isSpaced)) text += ' ';
      text += charOf(letter);
      before = letter;
    }
    return text.trim();
  }

  /** A short text that could be a title; null for everything else. */
  lineOf(node) {
    const isHeading = HEADING.test(node.role);
    if (node.role !== 'P' && !isHeading && !(node.role === 'L' && node.children?.length === 1)) {
      return null;
    }
    const { letters, forms } = this.read([node]);
    if (!letters.length || forms.length || letters.length > LONGEST_QUESTION) return null;
    const { y } = letters[0].letter;
    const text = this.spell(letters);
    return {
      node,
      isHeading,
      letters,
      text,
      isNumbered: NUMBERED.test(text),
      box: around(letters.map(({ letter }) => letter.box)),
      isLine: letters.every(({ letter }) => Math.abs(letter.y - y) < 0.4 * this.size),
      size: Math.round(Math.min(...letters.map(({ letter }) => sizeOf(letter)))),
      isBold: letters.every(({ letter }) => isBold(letter))
    };
  }

  /** The titles of the sections: bold lines that name no field, and `1.` beside a line. */
  findTitles() {
    const tops = this.plan.children.filter(node => this.isHere(node) && !this.isElsewhere(node));
    const all = tops.map(node => this.lineOf(node)).filter(Boolean);
    const lines = all.filter(({ node, isHeading }) => !isHeading && !this.heads.has(node));
    const state = this.read();
    const named = new Set();
    for (const form of state.forms) {
      const name = this.nameOf(form, state);
      if (name) named.add(blockOf(state.letters[name.from]));
    }
    const level = this.levelOfTitles();
    const biggest = Math.max(0, ...lines.map(({ size }) => size));
    let hasTitle = level > 1;
    const make = (line, nodes) => {
      const isFirst = !hasTitle && line.size === biggest;
      hasTitle ||= isFirst;
      const children = nodes.flatMap(node => this.piecesOf(node));
      const role = `H${isFirst ? 1 : Math.max(2, level)}`;
      const siblings = this.plan.children;
      const title = this.make(role, { children, box: line.box });
      siblings.splice(siblings.indexOf(line.node), 1, title);
    };
    const used = new Set();
    for (const line of lines) {
      const title = /^(?:\d{1,2}|[IVX]{1,4})$/.test(line.text) && this.besideNumber(line, lines);
      if (!title || named.has(title.node)) continue;
      make(title, [line.node, title.node]);
      this.plan.children.splice(this.plan.children.indexOf(line.node), 1);
      used.add(line).add(title);
    }
    // `5.6 Heat pumps` that looks like the heading `5.5 Boilers`
    const looksLike = ({ letters: [first], size }) => `${first.letter.text.font?.name} ${size}`;
    const known = new Map(
      all
        .filter(({ isHeading, isNumbered }) => isHeading && isNumbered)
        .map(line => [`${looksLike(line)} ${depthOf(line)}`, line.node.role])
    );
    for (const line of lines) {
      const role =
        line.isNumbered && line.isLine && known.get(`${looksLike(line)} ${depthOf(line)}`);
      if (!role || used.has(line) || line.letters.at(-1).tail) continue;
      line.node.role = role;
      used.add(line);
    }
    // What nothing follows is no title: `Signature` at the end.
    for (const line of lines.filter(({ node }) => node !== tops.at(-1))) {
      if (used.has(line) || !this.isTitle(line, state)) continue;
      const before = this.lineOf(tops[tops.indexOf(line.node) - 1] || {});
      const isAnswer = before && /:$/.test(this.endOf(before));
      if (line.isNumbered || !(named.has(line.node) || isAnswer || this.isStacked(line, all))) {
        make(line, [line.node]);
      }
    }
  }

  /** The line right of a number that stands alone. */
  besideNumber({ box, letters }, lines) {
    const { y } = letters[0].letter;
    return lines
      .filter(
        other =>
          other.isLine &&
          other.letters.length > 3 &&
          other.box[0] > box[2] &&
          other.box[0] - box[2] < 6 * this.size &&
          Math.abs(other.letters[0].letter.y - y) < 0.5 * this.size
      )
      .sort((a, b) => a.box[0] - b.box[0])[0];
  }

  isTitle(line, { letters: all }) {
    const { box, letters, text, isNumbered } = line;
    const isBig = line.size > 1.25 * this.size;
    const isAlone = !all.some(
      ({ letter: { box: own } }) =>
        isLevel(own, box) && (own[0] > box[2] + 1 || own[2] < box[0] - 1)
    );
    const isSentence = Boolean(letters.at(-1).tail) && !(isNumbered && line.isBold);
    if (isSentence || !(isAlone || isBig)) return false;
    if (isNumbered) return isBig || isBold(letters[0].letter);
    const isShort = line.isLine && letters.length <= LONGEST_TITLE;
    return (
      isShort && (line.isBold || isBig) && /^\p{Lu}\p{L}{3}/u.test(text) && !/:\s*\S/.test(text)
    );
  }

  /** The last sign of a text, also when it is none of its letters. */
  endOf({ letters }) {
    const { letter, node, itemAt, keyAt } = letters.at(-1);
    const drawn = this.byKey.get(node.content[itemAt].keys[keyAt]);
    const rest = drawn.slice(drawn.indexOf(letter)).map(charOf).join('');
    return rest.trim();
  }

  /** Whether a bold or big line is one of three or more in a row: an address, no title. */
  isStacked(line, lines) {
    const isNext = (a, b) =>
      ((a.isBold && b.isBold) || (a.size === b.size && a.size > 1.25 * this.size)) &&
      Math.abs(a.box[0] - b.box[0]) < this.size &&
      Math.abs(a.box[1] - b.box[1]) < 1.8 * Math.max(this.size, a.size);
    const at = lines.indexOf(line);
    let [from, to] = [at, at];
    while (from > 0 && isNext(lines[from - 1], lines[from])) from -= 1;
    while (to < lines.length - 1 && isNext(lines[to], lines[to + 1])) to += 1;
    return to - from > 1;
  }

  /** The words of a text or of an entry, to stand in a heading. */
  piecesOf({ content, children = [] }) {
    return [
      ...(content?.length ? [this.make('Span', { content })] : []),
      ...children.flatMap(child =>
        ['L', 'LI', 'LBody', 'Lbl', 'P'].includes(child.role) ? this.piecesOf(child) : [child]
      )
    ];
  }

  /** Below the title of the form. */
  levelOfTitles() {
    let title = 0;
    for (const node of this.plan.children) {
      if (HEADING.test(node.role)) title ||= Number(node.role[1]);
    }
    return Math.min(6, title + 1);
  }
}

/**
 * @param {Object} plan - From `planStructure`; it is changed.
 * @param {Object[]} pages - From `readDocument`.
 */
export function arrangeFields(plan, pages) {
  let id = 0;
  const visit = node => {
    id = Math.max(id, node.id || 0);
    node.children?.forEach(visit);
  };
  plan.children.forEach(visit);
  const isForm = ({ annotations }) => annotations.some(({ subtype }) => subtype === 'Widget');
  const letters = pages.filter(isForm).flatMap(({ characters }) => characters);
  // Where most is bold, that says nothing.
  const hasTitles = letters.filter(isBold).length < 0.65 * letters.length;
  for (const page of pages.filter(isForm)) {
    const others = new Set(plan.children.filter(node => !isOnPage(node, page.index)));
    const form = new FormPage(page, plan, () => (id += 1), others);
    if (!form.fields.size) continue;
    form.readColumns();
    form.openGrids();
    form.healCuts();
    form.rename();
    form.mergeNames();
    form.dropFalseTitles();
    form.attach();
    form.gatherParts();
    form.straighten();
    if (hasTitles) form.findTitles();
    form.namePersons();
  }
}
