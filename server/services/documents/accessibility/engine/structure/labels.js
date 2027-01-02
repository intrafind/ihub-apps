// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a form field is called: the words beside, above or below it, or the
 * heads of its row and column in a table.
 *
 * @module services/documents/accessibility/engine/structure/labels
 */
import { shareInside } from '../boxes.js';
import { median, leastOf, mostOf } from './glyphs.js';
import { textOf } from './headings.js';
import { headOf } from './nodes.js';

const LONGEST = 200;
const isWord = text => /\p{L}|\p{N}/u.test(text);
/** A number or a single letter can be the name of a box to tick, not of a field to write in. */
const isName = text => /\p{L}{2}/u.test(text);
const spelled = text => text.toLowerCase().replace(/[^\p{L}]+/gu, '');
const tidy = text =>
  text
    .replace(/\uFFFC/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LONGEST);

/** The words of letters that are not yet put into lines. */
function wordsOf(letters) {
  const rows = [];
  for (const glyph of [...letters].sort((a, b) => b.base - a.base)) {
    const row = rows.at(-1);
    if (row && row[0].base - glyph.base < 0.5 * glyph.size) row.push(glyph);
    else rows.push([glyph]);
  }
  return rows
    .map(row =>
      row
        .sort((a, b) => a.u0 - b.u0)
        .map((glyph, index) => {
          const gap = index ? glyph.u0 - row[index - 1].u1 : 0;
          const isNext = gap > (glyph.isAfterGap ? 0.06 : 0.17) * glyph.size;
          return isNext ? ` ${glyph.char}` : glyph.char;
        })
        .join('')
    )
    .join(' ')
    .trim();
}

/** Letters next to a place, up to the first wide gap. */
function nearest(letters, from, size, direction) {
  const sorted = [...letters].sort((a, b) => direction * (a.u0 - b.u0));
  const own = [];
  let edge = from;
  for (const glyph of sorted) {
    const gap = direction > 0 ? glyph.u0 - edge : edge - glyph.u1;
    if (gap > (own.length ? 1.2 : 8) * size) break;
    own.push(glyph);
    edge = direction > 0 ? glyph.u1 : glyph.u0;
  }
  const text = wordsOf(own);
  return isWord(text) ? { text, edge, glyphs: own } : null;
}

/** The line that starts at the left edge of a field, right above (`1`) or below (`-1`) it. */
function captionOf([l, b, r, t], letters, size, side, reach = 1) {
  const away = ({ base, size: own }) => (side > 0 ? base - t : b - base - 0.7 * own);
  const near = letters.filter(glyph => away(glyph) > -0.35 * size && away(glyph) < reach * size);
  const under = near.filter(({ u0, u1 }) => u1 > l - 1 && u0 < Math.min(r, l + 2.5 * size));
  if (!under.length) return null;
  const [closest] = [...under].sort((a, b) => away(a) - away(b));
  const row = near.filter(({ base }) => Math.abs(base - closest.base) < 0.4 * size);
  const start = leastOf(under.filter(glyph => row.includes(glyph)).map(({ u0 }) => u0));
  // Words that begin further left belong to the field there.
  if (row.some(({ u0, u1 }) => u0 < start && u1 > start - 1.2 * size)) return null;
  const found = nearest(
    row.filter(({ u0 }) => u0 >= start),
    start,
    size,
    1
  );
  if (!found || !isName(found.text)) return null;
  return { ...found, away: Math.max(0, away(closest)) };
}

/** Letters and digits in one word, as in the number of an account. */
const VALUE = /^(?=(?:\P{N}*\p{N}){4})[\p{Lu}\p{N}./-]+$/u;
/** `... under section`, `... income,`: words with which no name ends. */
const GOES_ON = /(?:[-,/(&]|(?:^|\s)\p{Ll}{2,4})$/u;
const GOES_ON_WITH = /^[\p{Ll}(§]/u;
const MOST_LINES = 4;

/**
 * A name over several lines: the lines below (`-1`) or above (`1`) that begin where it begins and
 * belong to the same words.
 */
function wholeName(found, letters, fields, side) {
  const all = [found];
  while (all.length < MOST_LINES) {
    const own = side > 0 ? all[0] : all.at(-1);
    const { base, size } = own.glyphs[0];
    const start = leastOf(own.glyphs.map(({ u0 }) => u0));
    const near = letters.filter(
      glyph =>
        side * (glyph.base - base) > 0.7 * size &&
        side * (glyph.base - base) < 1.5 * size &&
        Math.abs(glyph.size / size - 1) < 0.08
    );
    const first = near.find(({ u0 }) => Math.abs(u0 - start) < 0.4 * size);
    if (!first) break;
    const row = near.filter(glyph => Math.abs(glyph.base - first.base) < 0.2 * size);
    const isIn = row.some(({ u0, u1 }) => u0 < first.u0 - 0.1 && u1 > first.u0 - 1.2 * size);
    const isOfField = fields.some(
      ({ box: [l, b, r, t] }) =>
        b < first.base + 0.5 * size &&
        t > first.base &&
        l < first.u0 + 20 * size &&
        r > start - 4 * size
    );
    const next =
      !isIn &&
      !isOfField &&
      nearest(
        row.filter(({ u0 }) => u0 >= first.u0 - 0.1),
        first.u0,
        size,
        1
      );
    if (!next || next.glyphs.some(({ isLabel }) => isLabel)) break;
    const [high, low] = side > 0 ? [next, own] : [own, next];
    if (!GOES_ON.test(high.text) && !GOES_ON_WITH.test(low.text)) break;
    if (side > 0) all.unshift(next);
    else all.push(next);
  }
  if (all.length === 1) return found;
  const text = all.reduce(
    (said, part) =>
      /\p{Ll}-$/u.test(said) && /^\p{Ll}/u.test(part.text)
        ? said.slice(0, -1) + part.text
        : `${said} ${part.text}`.trim(),
    ''
  );
  return { ...found, text, glyphs: all.flatMap(({ glyphs }) => glyphs) };
}

/** Rows of boxes to tick that stand behind their words: `yes [] no []`. */
function boxesBehind(buttons, letters, size) {
  const rows = [];
  for (const field of [...buttons].sort((a, b) => a.box[0] - b.box[0])) {
    const [, b, , t] = field.box;
    const row = rows.find(own => own[0].box[1] < (b + t) / 2 && own[0].box[3] > (b + t) / 2);
    if (row) row.push(field);
    else rows.push([field]);
  }
  const isBehind = ({ box: [l, b, r, t] }) => {
    const level = letters.filter(({ base }) => base > b - 0.4 * size && base < t);
    const before = l - mostOf(level.filter(({ u1 }) => u1 <= l + 1).map(({ u1 }) => u1));
    const after = leastOf(level.filter(({ u0 }) => u0 >= r - 1).map(({ u0 }) => u0)) - r;
    return before < 2 * size && Math.max(before, 0.2 * size) < 0.6 * after;
  };
  return new Set(rows.filter(row => row.length > 1 && row.every(isBehind)).flat());
}

/** Whether the line of a letter has begun left of a field: it is not about this field alone. */
function isCut({ base, size }, edge, letters) {
  const row = letters.filter(glyph => Math.abs(glyph.base - base) < 0.2 * size);
  const before = row.filter(({ u0 }) => u0 < edge - 1).map(({ u1 }) => u1);
  const after = row.filter(({ u0 }) => u0 >= edge - 1).map(({ u0 }) => u0);
  // In the middle of a word: a gap means that other words begin here.
  return before.length > 0 && leastOf(after) - mostOf(before) < 0.17 * size;
}

/** The text beside, above or below each form field of a page. */
export function labelFields(state) {
  const { glyphs } = state;
  const fields = [
    ...glyphs.filter(({ form }) => form).map(({ form, place }) => ({ form, box: place })),
    ...state.forms
  ];
  if (!fields.length) return;
  const letters = glyphs.filter(({ isSpace, form, turn }) => !isSpace && !form && turn === 0);
  const size = median(letters.map(glyph => glyph.size)) || 10;
  const isButton = ({ form, box }) => form.fieldType === 'Btn' && box[2] - box[0] < 30;
  const inks = Map.groupBy(letters, ({ text }) => text?.font?.name);
  for (const { box } of fields.filter(isButton)) {
    const inside = letters.filter(({ box: own }) => shareInside(own, box) > 0.5);
    const isSign = ({ char, text }) =>
      /[^\P{L}xX]/u.test(char) &&
      new Set(inks.get(text?.font?.name).map(other => other.char)).size < 3;
    // A font of signs draws the box: its letter, such as `V`, is no word.
    if (inside.length === 1 && isSign(inside[0])) inside[0].isExtra = inside[0].isUnseen = true;
  }
  // Some forms print the name of a field below its line, others above: what is closer tells.
  let below = 0;
  for (const field of fields) {
    if (isButton(field)) continue;
    field.upper = captionOf(field.box, letters, size, 1);
    field.lower = captionOf(field.box, letters, size, -1);
    const closer = (field.upper?.away ?? 2 * size) - (field.lower?.away ?? 2 * size);
    if (Math.abs(closer) > 0.3 * size) below += Math.sign(closer);
    // A field that somebody has named tells it for sure.
    const names = [field.form.tooltip, field.form.fieldName].map(name => spelled(name || ''));
    const isNamedBy = found =>
      Boolean(found) && names.some(name => name.length > 3 && spelled(found.text).includes(name));
    if (isNamedBy(field.upper) !== isNamedBy(field.lower)) {
      below += isNamedBy(field.lower) ? 3 : -3;
    }
  }
  const unnamed = [];
  const behind = boxesBehind(fields.filter(isButton), letters, size);
  for (const field of fields) {
    const { form, box, upper, lower } = field;
    const [l, b, r, t] = box;
    const row = letters.filter(({ base }) => base > b - 0.4 * size && base < t);
    const isFree = (from, to) =>
      !fields.some(
        ({ box: other }) =>
          other !== box && other[0] >= from && other[2] <= to && other[1] < t && other[3] > b
      );
    const left = nearest(
      row.filter(({ u1 }) => u1 <= l + 1),
      l,
      size,
      -1
    );
    let found;
    if (isButton(field)) {
      const right = nearest(
        row.filter(({ u0 }) => u0 >= r - 1),
        r,
        size,
        1
      );
      found =
        (behind.has(field) && left) || (right && wholeName(right, letters, fields, -1)) || left;
    } else {
      // Words can begin a little left of the field they name.
      const start = l - 0.6 * size;
      const above = letters.filter(
        glyph =>
          glyph.base >= t - 0.3 * size &&
          glyph.base < t + 1.8 * size &&
          glyph.u0 >= start - 1 &&
          glyph.u0 < r &&
          !isCut(glyph, start, letters)
      );
      // A word that goes on beyond a narrow field is read whole.
      const end = mostOf(above.map(({ u1 }) => u1));
      const isOpen = above.length > 0 && isCut(above[0], end, letters);
      const over = isOpen && upper ? upper : { text: wordsOf(above), glyphs: above };
      // `DE12ABC000` or `12345` beside a field is what another one holds, and no name.
      const isValue = left && isName(over.text) && VALUE.test(left.text);
      const isBeside = left && !isValue && isName(left.text) && isFree(left.edge, l);
      const beside = isBeside ? left : null;
      const isNamed = beside && /:$/.test(beside.text);
      if (below > 0 && lower && !isNamed) found = lower;
      else found = beside || (isName(over.text) ? over : left);
      if (found && found !== lower && GOES_ON_WITH.test(found.text)) {
        found = { ...wholeName(found, letters, fields, 1), isBeside: found === left };
      }
      if (found && !isName(found.text)) found = null;
      if (!found) unnamed.push(field);
    }
    if (!found) continue;
    for (const glyph of found.glyphs) glyph.isLabel = true;
    if (isButton(field) && found.glyphs[0].u0 >= r - 1) found.glyphs[0].tells = form;
    form.label = tidy(found.text);
    // The words for several fields begin at the first of them.
    field.isWide = found === lower && found.edge > r;
    field.isBeside = found === left || Boolean(found.isBeside);
  }
  // Words well below a line to write on name it when no other field has them.
  for (const { form, box } of unnamed) {
    const found = captionOf(box, letters, size, -1, 2.2);
    if (!found || found.glyphs.some(({ isLabel }) => isLabel)) continue;
    const { base, size: own } = found.glyphs[0];
    // `2. Assets` or large letters are the title of what follows.
    if (own > 1.15 * size || /^(?:\d+|[IVX]+)[.)]\s/.test(found.text)) continue;
    const isOfNext = fields.some(
      ({ box: [l, b, r, t] }) =>
        l < found.edge && r > found.glyphs[0].u0 && b < base && base - t < 2.2 * size
    );
    if (isOfNext) continue;
    for (const glyph of found.glyphs) glyph.isLabel = true;
    form.label = tidy(found.text);
  }
  labelCombs(fields, size);
  labelParts(fields, size);
  takeNames(fields);
}

/** A row of narrow fields of one width, one for each letter or digit: they share one name. */
function labelCombs(fields, size) {
  const isSame = (a, b) => Math.abs(a - b) < 1.5;
  const combs = [];
  for (const field of [...fields].sort((a, b) => a.box[0] - b.box[0])) {
    const [l, b, r, t] = field.box;
    if (field.form.fieldType !== 'Tx' || r - l > 3 * size) continue;
    const comb = combs.find(own => {
      const before = own.at(-1).box;
      const isLevel = isSame(before[1], b) && isSame(before[3], t);
      const isNext = l > before[2] - 1.5 && l - before[2] < r - l;
      return isLevel && isNext && Math.abs(before[2] - before[0] - r + l) < 0.25 * size;
    });
    if (comb) comb.push(field);
    else combs.push([field]);
  }
  for (const comb of combs) {
    const [first] = comb;
    const [l, b, , t] = first.box;
    // Rows that touch are a table, and there each column has a meaning of its own.
    const isRow = other =>
      other !== first &&
      isSame(other.box[0], l) &&
      (Math.abs(other.box[3] - b) < 0.6 * size || Math.abs(other.box[1] - t) < 0.6 * size);
    // The letters can go on where a wider field of the same name ends.
    const whole = fields.find(
      ({ box, isBeside }) =>
        !isBeside && isSame(box[1], b) && isSame(box[3], t) && box[2] < l && l - box[2] < 6 * size
    );
    const caption = first.isBeside ? null : (first.upper || first.lower)?.text;
    const label = caption ? tidy(caption) : first.form.label || whole?.form.label;
    // Each field can have got the part of the words that stands right above it.
    const named = comb.filter(({ form }) => form.label && !label?.includes(form.label)).length;
    if (comb.length < 6 || !label || first.isBeside || named > 2 || fields.some(isRow)) continue;
    comb.forEach(({ form }, at) => {
      form.label = `${label} (${at + 1}/${comb.length})`;
    });
  }
}

/** Fields side by side without a gap are the parts of one: the groups of an account number. */
function labelParts(fields, size) {
  const chains = [];
  for (const field of [...fields].sort((a, b) => a.box[0] - b.box[0])) {
    const { box, form } = field;
    if (form.fieldType !== 'Tx') continue;
    const chain = chains.find(own => {
      const before = own.at(-1).box;
      const isLevel = Math.abs(before[1] - box[1]) < 1 && Math.abs(before[3] - box[3]) < 1;
      return isLevel && Math.abs(box[0] - before[2]) < 0.6 * size;
    });
    if (chain && !form.label) chain.push(field);
    else chains.push([field]);
  }
  for (const chain of chains) {
    const { label } = chain[0].form;
    if (chain.length < 2 || !label || !chain[0].isWide) continue;
    chain.forEach(({ form }, at) => {
      form.label = `${label} (${at + 1}/${chain.length})`;
    });
  }
}

const NO_NAME = /feld|text|button|undefined|unbenannt|check|field|box/i;

/** Names somebody gave the fields, when others of them say what is printed beside their field. */
function takeNames(fields) {
  const isHonest = fields.some(({ form }) => {
    const name = spelled(form.fieldName || '');
    return name.length > 3 && spelled(form.tooltip || form.label || '') === name;
  });
  if (!isHonest) return;
  for (const { form } of fields) {
    const name = (form.fieldName || '').trim();
    const isPlain = /^\p{Lu}\p{Ll}{3,}(?: \p{L}{3,})*$/u.test(name) && !NO_NAME.test(name);
    if (!form.label && isPlain) form.label = name;
  }
}

/** The letters of blocks in the order they are read. */
const glyphsIn = blocks =>
  blocks.flatMap(({ lines, cells, form }) => {
    if (form) return [{ form }];
    if (lines) return lines.flatMap(({ drawn }) => drawn);
    const sorted = [...(cells || [])].sort((a, b) => a.row - b.row || a.column - b.column);
    return sorted.flatMap(cell => glyphsIn(cell.blocks || []));
  });

/** Whether boxes to tick are read far away from the words beside them: the order is wrong then. */
export function isTorn(blocks) {
  const glyphs = glyphsIn(blocks);
  const at = new Map(glyphs.flatMap(({ form }, index) => (form ? [[form, index]] : [])));
  const words = glyphs.flatMap(({ tells }, index) =>
    at.has(tells) ? [index - at.get(tells)] : []
  );
  const torn = words.filter(away => away < 0 || away > 4).length;
  return torn > 2 && torn > 0.2 * words.length;
}

/**
 * Fields in the cells of a table are named by the heads of their row and column.
 *
 * @param {Object} table - A block of the kind `table`.
 * @param {boolean} [isUnsure] - Whether fields to write in keep the name they have.
 */
export function labelCells(table, isUnsure = false) {
  const { cells } = table;
  const head = headOf(table);
  const linesOf = cell => cell.blocks.flatMap(({ lines = [] }) => lines);
  const textIn = cell => tidy(textOf(linesOf(cell)));
  const formsIn = cell => [
    ...linesOf(cell).flatMap(({ drawn }) => drawn.flatMap(({ form }) => (form ? [form] : []))),
    ...cell.blocks.flatMap(({ kind, form }) => (kind === 'form' ? [form] : []))
  ];
  // The first words of a head: a hint how to fill in the field can follow in small letters.
  const nameOf = cell => {
    const lines = linesOf(cell);
    const main = lines.filter(({ size }) => size > 0.9 * lines[0].size);
    return tidy(textOf(main));
  };
  const withoutColon = text => text.replace(/\s*:$/, '');
  const hasWords = cell => textIn(cell).length > 3;
  // Several boxes in one cell stand beside the lines of the cell before: `1.` and `2.` below a text.
  const nameByLines = cell => {
    const marks = linesOf(cell).flatMap(({ drawn }) => drawn.filter(({ form }) => form));
    const before = cells.find(
      ({ row, column, colSpan }) => row === cell.row && column + colSpan === cell.column
    );
    const lines = before ? linesOf(before) : [];
    const pairs = marks.map(({ form, place: [, low, , high] }) => {
      const level = lines.filter(({ base, size }) => base > low - 0.4 * size && base < high);
      return { form, line: level.length === 1 && level[0] };
    });
    if (new Set(pairs.map(({ line }) => line)).size < marks.length) return;
    for (const { form, line } of pairs) {
      if (!line || form.label || form.fieldType !== 'Btn') continue;
      const own = tidy(textOf([line]));
      const asked = isName(own) || line === lines[0] ? [] : [tidy(textOf([lines[0]]))];
      form.label = tidy([...asked, own].join(', '));
    }
  };
  const headsOf = cell =>
    cells
      .filter(
        other =>
          other.row < head.rows &&
          other.column <= cell.column &&
          other.column + other.colSpan > cell.column &&
          isWord(textIn(other))
      )
      .sort((a, b) => a.row - b.row);
  const hasColumnHead = cell => (headsOf(cell).at(-1)?.colSpan ?? 9) < 3;
  const lastBoxOf = at =>
    mostOf(
      cells
        .filter(
          other => other.row === at && formsIn(other).some(({ fieldType }) => fieldType === 'Btn')
        )
        .map(({ column }) => column)
    );
  for (const cell of cells) {
    const forms = formsIn(cell);
    if (forms.length > 1 && !isWord(textIn(cell))) nameByLines(cell);
    if (forms.length !== 1 || isWord(textIn(cell)) || cell.row < head.rows) continue;
    const [form] = forms;
    if (isUnsure && form.label && form.fieldType !== 'Btn') continue;
    const row = cells.filter(other => other.row === cell.row && isWord(textIn(other)));
    const isBox = form.fieldType === 'Btn';
    const next = row.find(({ column }) => column === cell.column + cell.colSpan);
    const last = row.find(({ column, colSpan }) => column + colSpan === cell.column);
    if (isBox && (next || last)) {
      // `yes [ ] no [ ]`: when nothing stands after the last box, each box follows its words.
      const isAfter = last && row.every(({ column }) => column < lastBoxOf(cell.row));
      const own = isAfter ? last : next;
      // `yes` alone does not say what is asked: the row begins with it.
      const asked = isAfter && row[0] !== own && row[0].column === 0 ? [textIn(row[0])] : [];
      if (own && (!isAfter || own.column > 0 || !hasColumnHead(cell))) {
        form.label = tidy([textIn(own), ...asked].join(', '));
        continue;
      }
    }
    const heads = headsOf(cell);
    // A head over many columns is the title of the table, not the name of this one.
    const reach = form.label ? 3 : table.columns;
    if (!heads.length || heads.at(-1).colSpan >= reach) continue;
    const before = row.filter(({ column }) => column < cell.column);
    const name = before.find(hasWords) || before[0];
    // Rows without a name are told apart by their number.
    const rowName = name ? textIn(name) : `${cell.row - head.rows + 1}`;
    form.label = tidy([...heads.map(nameOf), rowName].map(withoutColon).join(', '));
  }
}
