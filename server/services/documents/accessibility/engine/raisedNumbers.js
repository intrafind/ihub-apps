// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Raised numbers whose sense is lost when they are read as plain ones: `m²`
 * becomes "m2", and the year 2024 with the footnote 39 becomes "202439". The
 * drawing stays; the tags give the words `²` and `³⁹` for it.
 *
 * @module services/documents/accessibility/engine/raisedNumbers
 */

const RAISED = '⁰¹²³⁴⁵⁶⁷⁸⁹';
/** A raised sign is smaller than the one before it, and starts this far above its line, in its size. */
const MOST_SIZE = 0.85;
const LEAST_RISE = 0.15;
const MOST_RISE = 0.8;
const MOST_GAP = 0.4;
/** Behind these a raised 2 or 3 makes an area or a volume. */
const LENGTHS = new Set(['m', 'km', 'dm', 'cm', 'mm', 'µm', 'μm']);
const LONGEST_UNIT = 2;
/** What the words may be given for. Signs of notes and links have words of their own. */
const LEFT_ALONE = new Set(['Lbl', 'Figure', 'Formula', 'Form', 'Link', 'Note', 'Artifact']);

const isDigit = ({ code }) => code >= 48 && code <= 57;
const isLetter = ({ code }) => /\p{L}/u.test(String.fromCodePoint(code || 32));
const sizeOf = ({ text }) => text.fontSize * Math.hypot(text.matrix[2], text.matrix[3]);

/** How far a letter stands from another, along its text and up from it, and whether both run alike. */
function placeOf(letter, before) {
  const [a, b] = before.text.matrix;
  const length = Math.hypot(a, b) || 1;
  const [x, y] = [letter.x - before.x, letter.y - before.y];
  const [c, d] = letter.text.matrix;
  return {
    along: (x * a + y * b) / length,
    rise: (y * a - x * b) / length,
    isAlike: a * c + b * d > 0.99 * length * Math.hypot(c, d)
  };
}

/** Whether a letter follows another at once. The widest letter is about as wide as it is high. */
function isNext(letter, before, size) {
  const { along, isAlike } = placeOf(letter, before);
  const isLevel = Math.abs(before.text.matrix[1]) < 0.01 * Math.abs(before.text.matrix[0]);
  const width = isLevel ? before.box[2] - before.box[0] : 0.6 * size;
  return isAlike && along > 0 && along < width + MOST_GAP * size;
}

function isRaisedBehind(letter, before) {
  const size = sizeOf(before);
  const { rise } = placeOf(letter, before);
  return (
    sizeOf(letter) < MOST_SIZE * size &&
    rise > LEAST_RISE * size &&
    rise < MOST_RISE * size &&
    isNext(letter, before, size)
  );
}

/** The unit that ends with this letter, or null when it is the end of a word. */
function unitAt(letters, end) {
  let from = end;
  while (from > 0) {
    const before = letters[from - 1];
    const { rise } = placeOf(letters[from], before);
    if (!isLetter(before) || letters[from].isAfterGap || Math.abs(rise) > 0.1) break;
    from -= 1;
    if (end - from >= LONGEST_UNIT) return null;
  }
  return letters
    .slice(from, end + 1)
    .map(({ code }) => String.fromCodePoint(code))
    .join('');
}

/** @returns {Array<{ from: number, to: number }>} Runs of letters that are such numbers. */
function runsIn(letters) {
  const runs = [];
  for (let at = 1; at < letters.length; at += 1) {
    const before = letters[at - 1];
    if (!isDigit(letters[at]) || !isRaisedBehind(letters[at], before)) continue;
    let to = at + 1;
    while (
      to < letters.length &&
      isDigit(letters[to]) &&
      Math.abs(placeOf(letters[to], letters[at]).rise) < 0.1 * sizeOf(before) &&
      Math.abs(sizeOf(letters[to]) - sizeOf(letters[at])) < 0.1 * sizeOf(before) &&
      isNext(letters[to], letters[to - 1], sizeOf(letters[at]))
    )
      to += 1;
    const isPower =
      to === at + 1 && [50, 51].includes(letters[at].code) && LENGTHS.has(unitAt(letters, at - 1));
    if (isDigit(before) || isPower) runs.push({ from: at, to });
    at = to - 1;
  }
  return runs;
}

/**
 * @param {Object} plan - Is changed.
 * @param {Object[]} pages - From `readDocument`.
 * @returns {number} How many numbers got their words.
 */
export function sayRaisedNumbers(plan, pages) {
  const index = pages.map(({ characters }) => {
    const byKey = new Map();
    for (const character of characters) {
      const { key } = character.text;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(character);
    }
    return byKey;
  });
  let [count, lastId] = [0, 0];
  const visit = (node, change) => {
    change(node);
    node.children?.forEach(child => visit(child, change));
  };
  plan.children.forEach(node =>
    visit(node, ({ id }) => {
      if (Number.isFinite(id)) lastId = Math.max(lastId, id);
    })
  );

  /** The letters of a node with their place in its texts. */
  const lettersOf = ({ content }) =>
    content.flatMap(({ page, keys = [], from = 0, to = Infinity }) =>
      keys.flatMap(key =>
        (index[page]?.get(key) || [])
          .map((letter, at) => ({ ...letter, page, key, at }))
          .slice(from, to)
      )
    );
  const contentOf = letters => {
    const content = [];
    for (const { page, key, at } of letters) {
      const last = content[content.length - 1];
      if (last?.page === page && last.keys[0] === key && last.to === at) last.to += 1;
      else content.push({ page, keys: [key], from: at, to: at + 1 });
    }
    return content;
  };
  const textOf = letters => letters.map(({ code }) => String.fromCodePoint(code || 32)).join('');

  /**
   * A text that cannot be divided goes to its first part as a whole. That must not be the number, or
   * its words would stand for the rest as well.
   */
  const isDivisible = ({ from, to }, letters) => {
    if (letters[from - 1].key === letters[from].key) return true;
    const { page, key } = letters[from];
    const all = index[page].get(key);
    return (
      letters[from].at === 0 &&
      letters[to - 1].key === key &&
      all.slice(letters[to - 1].at + 1).every(({ code }) => code <= 32)
    );
  };

  const divide = node => {
    const { role, content, children, alt, actualText } = node;
    if (!content?.length || children?.length || alt || actualText || LEFT_ALONE.has(role)) return;
    if (content.some(({ annotation }) => annotation !== undefined)) return;
    const letters = lettersOf(node);
    const runs = runsIn(letters).filter(run => isDivisible(run, letters));
    if (!runs.length) return;
    const parts = [];
    const add = (own, more) => {
      lastId += 1;
      if (own.length) parts.push({ id: lastId, role: 'Span', content: contentOf(own), ...more });
    };
    let done = 0;
    for (const { from, to: end } of runs) {
      let to = end;
      // A space behind it in the same text is no reason to cut it.
      while (letters[to]?.code <= 32 && letters[to].key === letters[from].key) to += 1;
      const own = letters.slice(from, to);
      const words = own.map(({ code }) => RAISED[code - 48] ?? ' ').join('');
      add(letters.slice(done, from));
      add(own, { actualText: words });
      done = to;
      count += 1;
    }
    add(letters.slice(done));
    delete node.content;
    node.children = parts;
    // A part without a role stands for its words only. With parts of its own it needs one.
    node.role ||= 'Span';
    if (node.text) node.text = withRaised(node.text, letters, runs, textOf);
  };
  plan.children.forEach(node => visit(node, divide));
  return count;
}

/** The words of the node, as far as each number is found again behind what stands before it. */
function withRaised(text, letters, runs, textOf) {
  let from = 0;
  let out = text;
  for (const run of runs) {
    const before = textOf(letters.slice(Math.max(0, run.from - 3), run.from)).trimStart();
    const own = textOf(letters.slice(run.from, run.to));
    const at = out.indexOf(before + own, from);
    if (at < 0) continue;
    const start = at + before.length;
    const words = [...own].map(digit => RAISED[digit.charCodeAt(0) - 48]).join('');
    out = out.slice(0, start) + words + out.slice(start + own.length);
    from = start + words.length;
  }
  return out;
}
