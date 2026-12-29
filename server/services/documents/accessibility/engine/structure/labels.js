// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a form field is called: the words beside, above or below it, or the
 * heads of its row and column in a table.
 *
 * @module services/documents/accessibility/engine/structure/labels
 */
import { median } from './glyphs.js';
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
function captionOf([l, b, r, t], letters, size, side) {
  const away = ({ base, size: own }) => (side > 0 ? base - t : b - base - 0.7 * own);
  const near = letters.filter(glyph => away(glyph) > -0.35 * size && away(glyph) < size);
  const under = near.filter(({ u0, u1 }) => u1 > l - 1 && u0 < Math.min(r, l + 2.5 * size));
  if (!under.length) return null;
  const [closest] = [...under].sort((a, b) => away(a) - away(b));
  const row = near.filter(({ base }) => Math.abs(base - closest.base) < 0.4 * size);
  const start = Math.min(...under.filter(glyph => row.includes(glyph)).map(({ u0 }) => u0));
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

/** Whether the line of a letter has begun left of a field: it is not about this field alone. */
function isCut({ base, size }, edge, letters) {
  const row = letters.filter(glyph => Math.abs(glyph.base - base) < 0.2 * size);
  const before = row.filter(({ u0 }) => u0 < edge - 1).map(({ u1 }) => u1);
  const after = row.filter(({ u0 }) => u0 >= edge - 1).map(({ u0 }) => u0);
  // In the middle of a word: a gap means that other words begin here.
  return before.length > 0 && Math.min(...after) - Math.max(...before) < 0.17 * size;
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
      found = right || left;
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
      const end = Math.max(...above.map(({ u1 }) => u1));
      const isOpen = above.length > 0 && isCut(above[0], end, letters);
      const over = isOpen && upper ? upper : { text: wordsOf(above), glyphs: above };
      const beside = left && isName(left.text) && isFree(left.edge, l) ? left : null;
      const isNamed = beside && /:$/.test(beside.text);
      if (below > 0 && lower && !isNamed) found = lower;
      else found = beside || (isName(over.text) ? over : left);
      if (found && !isName(found.text)) found = null;
    }
    if (!found) continue;
    for (const glyph of found.glyphs) glyph.isLabel = true;
    if (isButton(field) && found.glyphs[0].u0 >= r - 1) found.glyphs[0].tells = form;
    form.label = tidy(found.text);
    // The words for several fields begin at the first of them.
    field.isWide = found === lower && found.edge > r;
  }
  labelParts(fields, size);
  takeNames(fields);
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

/** Fields in the cells of a table are named by the heads of their row and column. */
export function labelCells(table) {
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
  const hasWords = cell => textIn(cell).length > 3;
  for (const cell of cells) {
    const forms = formsIn(cell);
    if (forms.length !== 1 || isWord(textIn(cell)) || cell.row < head.rows) continue;
    const [form] = forms;
    const row = cells.filter(other => other.row === cell.row && isWord(textIn(other)));
    if (form.fieldType === 'Btn') {
      const next = row.find(({ column }) => column === cell.column + cell.colSpan);
      if (next) form.label = textIn(next);
      continue;
    }
    const heads = cells
      .filter(
        other =>
          other.row < head.rows &&
          other.column <= cell.column &&
          other.column + other.colSpan > cell.column &&
          isWord(textIn(other))
      )
      .sort((a, b) => a.row - b.row);
    // A head over many columns is the title of the table, not the name of this one.
    if (!heads.length || heads.at(-1).colSpan > 2) continue;
    const before = row.filter(({ column }) => column < cell.column);
    const name = before.find(hasWords) || before[0];
    // Rows without a name are told apart by their number.
    const rowName = name ? textIn(name) : `${cell.row - head.rows + 1}`;
    form.label = tidy([...heads.map(nameOf), rowName].join(', '));
  }
}
