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

const BLOCKS = new Set(
  'P H1 H2 H3 H4 H5 H6 L LI Table TOC TOCI Sect Note BlockQuote Figure Form Caption'.split(' ')
);
const HEADING = /^H[1-6]$/;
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
            for (const part of parts) {
              letters.push({ char: part, signs, letter: own[at], node, path, itemAt, keyAt, at });
              signs = '';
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
        (isWritten && !node.label && this.beside(field, state, -1));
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
  beside({ box }, { letters }, side, reach = 1) {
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
    return { from, to, y, box: around(words.map(({ letter }) => letter.box)) };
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

  /** Whether there are only boxes to tick, each with its words: columns to save room. */
  isOfBoxes(table) {
    const cells = this.rowsIn(table)
      .flat()
      .filter(cell => this.textOf(cell));
    const ticked = cells.filter(cell =>
      this.read([cell]).forms.some(({ field }) => this.isButton(field))
    );
    return cells.length > 2 && ticked.length > 0.8 * cells.length;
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
    for (const { letter, signs } of letters) {
      if (letter === before) continue;
      const isNewLine = before && Math.abs(letter.y - before.y) > 0.4 * this.size;
      const gap = before ? letter.box[0] - before.box[2] : 0;
      // A hyphen or a dot has taken its place there.
      const room = (signs ? 0.6 : 0.17) * this.size;
      if (text) text += signs;
      if (isNewLine || gap > room) text += ' ';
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
    const lines = all.filter(({ isHeading }) => !isHeading);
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

  /** Whether a bold line is one of three or more in a row: an address, no title. */
  isStacked(line, lines) {
    const isNext = (a, b) =>
      a.isBold &&
      b.isBold &&
      Math.abs(a.box[0] - b.box[0]) < this.size &&
      Math.abs(a.box[1] - b.box[1]) < 1.8 * this.size;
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
    form.openGrids();
    form.rename();
    form.mergeNames();
    form.dropFalseTitles();
    form.attach();
    if (hasTitles) form.findTitles();
  }
}
