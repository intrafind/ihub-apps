// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds titles among the lines of a page that nothing reads. The rules take a line for a running head
 * when it comes back on other pages, and the title of a section or of a table can do so as well.
 *
 * @module services/documents/accessibility/engine/unreadTitles
 */

/** Of the usual size of the letters of a page: from here on a line is a title. */
const LARGE = 1.2;
/** Of its own height: how far below it the text or table may begin that it names. */
const CLOSE = 2;
/** A line on a larger share of the pages is the head of the pages. */
const MOST_PAGES = 0.5;
const FEWEST_LETTERS = 4;
const AGAIN = /^noch\b/iu;

const TEXTS = /^(?:P|LI|L|TOCI|H[1-6]|Table)$/;

const lettersOf = ({ text }) => text.replace(/[^\p{L}]/gu, '').toLowerCase();
const sizeOf = ({ text: { fontSize, matrix } }) => fontSize * Math.hypot(matrix[2], matrix[3]) || 1;
const isBold = ({ text: own }) => Boolean(own.isBold && !own.isPlain) || Boolean(own.isStrong);

/** How a line looks beside the other letters of its page. */
function lookOf(entry, page) {
  const keys = new Set(entry.content.flatMap(item => item.keys));
  const own = [...keys].flatMap(key => page.letters.get(key) || []);
  if (!own.length) return { isLarge: false, isStrong: false };
  const isLarge = sizeOf(own[0]) >= LARGE * page.size;
  const isMostlyBold = own.filter(isBold).length > 0.5 * own.length;
  return { isLarge, isStrong: isLarge || (isMostlyBold && !page.isBold) };
}

function usualLook(characters) {
  const own = characters.filter(({ code }) => code > 32);
  const sizes = own.map(sizeOf).sort((a, b) => a - b);
  const letters = new Map();
  for (const letter of own) {
    const { key } = letter.text;
    if (letters.has(key)) letters.get(key).push(letter);
    else letters.set(key, [letter]);
  }
  return {
    letters,
    size: sizes[Math.floor(sizes.length / 2)] || 1,
    isBold: own.filter(isBold).length > 0.5 * own.length
  };
}

const isRightAbove = ({ box: [left, bottom, right, top] }, { box: other }) => {
  const gap = bottom - other[3];
  const height = top - bottom;
  return gap > -0.6 * height && gap < CLOSE * height && other[0] < right && other[2] > left;
};

/**
 * Marks lines that are not read: `isUnread` on the first page of a large one that comes back and is
 * read on no page, and `titleOf`, the number of the text or table right below it.
 *
 * @param {Object[]} views - From `blocksOf`; changed in place.
 * @param {Object[]} pages - From `readDocument`.
 */
export function markUnreadTitles(views, pages) {
  const isText = ({ role }) => role !== 'Figure';
  if (!views.some(({ hidden }) => hidden.some(isText))) return;
  // Its lines can be one block where it is read. Only a word in a sentence is no title.
  const read = views.flatMap(({ index, blocks }) =>
    blocks.map(block => ({ index, letters: lettersOf(block), isHead: /^H\d/.test(block.role) }))
  );
  const isRead = (letters, until = Infinity) =>
    read.some(
      own =>
        own.index <= until &&
        own.letters.includes(letters) &&
        (own.isHead || own.letters.length <= 3 * letters.length)
    );
  const pagesWith = new Map();
  for (const { index, blocks: own, hidden } of views) {
    for (const entry of [...own, ...hidden]) {
      const letters = lettersOf(entry);
      if (!pagesWith.has(letters)) pagesWith.set(letters, new Set());
      pagesWith.get(letters).add(index);
    }
  }
  const seen = new Set();
  for (const { index, pageBox, blocks: own, before, hidden } of views) {
    const texts = hidden.filter(
      entry => isText(entry) && lettersOf(entry).length >= FEWEST_LETTERS
    );
    if (!texts.length) continue;
    const usual = usualLook(pages[index].characters);
    const middle = (pageBox[1] + pageBox[3]) / 2;
    // A table that goes on had its title where it began.
    const named = own.filter(({ role }) => TEXTS.test(role));
    const ongoing = before.filter(({ role }) => role === 'Table');
    // From the bottom up: a title can have several lines.
    for (const entry of [...texts].sort((a, b) => a.box[1] - b.box[1])) {
      const letters = lettersOf(entry);
      const { isLarge, isStrong } = lookOf(entry, usual);
      const count = pagesWith.get(letters).size;
      if (entry.isRunning && entry.box[1] > middle && !seen.has(letters)) {
        seen.add(letters);
        entry.isUnread = isLarge && !isRead(letters);
      }
      // Whoever heard it on an earlier page misses nothing here: `noch: 3. Ergebnisse`.
      const isAgain = count > 1 || AGAIN.test(entry.text);
      const isKnown = isAgain && isRead(letters.replace(/^noch/, ''), index);
      const isPageHead = isKnown || (count > 1 && count > MOST_PAGES * views.length);
      if (!isStrong || isPageHead || ongoing.some(table => isRightAbove(entry, table))) continue;
      const below = named.find(block => isRightAbove(entry, block));
      const line = texts.find(other => other.titleOf && isRightAbove(entry, other));
      if (below || line) entry.titleOf = below?.number ?? line.titleOf;
    }
  }
}
