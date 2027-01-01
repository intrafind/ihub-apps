// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Boxes to tick that are drawn with a letter of a picture font, below the field of the form. The field
 * says what it is, and the letter behind the drawing would be heard as well: `V einem Gebäude`.
 *
 * @module services/documents/accessibility/engine/boxLetters
 */

/** Points a letter may stand out of its field. */
const ROOM = 1.5;

const isIn = ([left, bottom, right, top], box) => {
  const [x, y] = [(left + right) / 2, (bottom + top) / 2];
  return x > box[0] - ROOM && x < box[2] + ROOM && y > box[1] - ROOM && y < box[3] + ROOM;
};

/** The letters of a page that stand alone in a box to tick: key → their places in the text. */
export function lettersInBoxes({ characters = [], annotations = [] }) {
  const boxes = annotations.filter(
    ({ subtype, fieldType, isHidden }) => subtype === 'Widget' && fieldType === 'Btn' && !isHidden
  );
  const found = new Map();
  if (!boxes.length) return found;
  const counts = new Map();
  const letters = characters.map(letter => {
    const at = counts.get(letter.text.key) || 0;
    counts.set(letter.text.key, at + 1);
    return { letter, at };
  });
  const seen = letters.filter(({ letter }) => letter.code > 32 && letter.box);
  /** Fonts that write words on this page. */
  const fonts = new Map();
  for (const { letter } of seen) {
    const { name } = letter.text.font;
    if (!fonts.has(name)) fonts.set(name, new Set());
    fonts.get(name).add(letter.code);
  }
  for (const { box } of boxes) {
    const own = seen.filter(({ letter }) => isIn(letter.box, box));
    if (own.length !== 1) continue;
    const [{ letter, at }] = own;
    // A cross or an answer in the font of the text is a word. One or two signs make no font of words.
    if (fonts.get(letter.text.font.name).size > 2) continue;
    // An `x` can be the answer.
    if (!/[^\P{L}xX]/u.test(String.fromCodePoint(letter.code))) continue;
    const { key } = letter.text;
    found.set(key, [...(found.get(key) || []), at]);
  }
  return found;
}

/**
 * Takes such letters out of a plan, in place.
 *
 * @param {Object} plan
 * @param {Object[]} pages - From `readDocument`.
 */
export function dropBoxLetters(plan, pages) {
  const found = new Map(pages.map(page => [page.index, lettersInBoxes(page)]));
  if (![...found.values()].some(({ size }) => size)) return;
  const without = item => {
    const own = found.get(item.page);
    if (!item.keys?.some(key => own?.has(key))) return [item];
    return item.keys.flatMap(key => {
      const parts = [];
      let from = item.from ?? 0;
      for (const at of own.get(key) || []) {
        if (at < from || at >= (item.to ?? Infinity)) continue;
        if (at > from) parts.push({ ...item, keys: [key], from, to: at });
        from = at + 1;
      }
      const count = pages[item.page].characters.filter(({ text }) => text.key === key).length;
      const to = Math.min(item.to ?? Infinity, count);
      if (from < to) parts.push({ ...item, keys: [key], from, to });
      return parts;
    });
  };
  /** Whether something was taken out, so the words that were known no longer hold. */
  const visit = node => {
    let isChanged = false;
    if (node.content) {
      const content = node.content.flatMap(without);
      isChanged =
        content.length !== node.content.length || content.some((c, at) => c !== node.content[at]);
      node.content = content;
    }
    for (const child of node.children || []) if (visit(child)) isChanged = true;
    if (!isChanged) return false;
    delete node.text;
    node.children = node.children?.filter(
      child => child.content?.length || child.children?.length || child.actualText
    );
    if (!node.children?.length) delete node.children;
    return true;
  };
  plan.children.forEach(visit);
}
