// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Letters of a page that are said in other words than they are drawn. The
 * drawing stays; the tags give the words for it.
 *
 * @module services/documents/accessibility/engine/saidLetters
 */

/** What the words may be given for. Signs of notes and links have words of their own. */
const LEFT_ALONE = new Set(['Lbl', 'Figure', 'Formula', 'Form', 'Link', 'Note', 'Artifact']);

/**
 * @param {Object} plan - Is changed.
 * @param {Object[]} pages - From `readDocument`.
 * @param {Object} way
 * @param {(letters: Object[]) => { from: number, to: number }[]} way.runsIn - The runs among the
 *   letters of a text.
 * @param {(letters: Object[]) => string} way.wordsOf - What is said for such a run.
 * @returns {number} How many runs got their words.
 */
export function sayLetters(plan, pages, { runsIn, wordsOf }) {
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
   * A text that cannot be divided goes to its first part as a whole. That must not be the run, or
   * its words would stand for the rest as well.
   */
  const isDivisible = ({ from, to }, letters) => {
    const [first, last] = [letters[from], letters[to - 1]];
    const isInside = letters[from - 1]?.key === first.key;
    if (isInside && last.key === first.key) return true;
    const rest = index[last.page].get(last.key).slice(last.at + 1);
    return (isInside || first.at === 0) && rest.every(({ code }) => code <= 32);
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
      const words = wordsOf(own);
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
    if (node.text) node.text = withWords(node.text, letters, runs, { textOf, wordsOf });
  };
  plan.children.forEach(node => visit(node, divide));
  return count;
}

/** The words of the node, as far as each run is found again behind what stands before it. */
function withWords(text, letters, runs, { textOf, wordsOf }) {
  let from = 0;
  let out = text;
  const patternOf = own =>
    [...textOf(own).replace(/\s+/g, '')]
      .map(sign => sign.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'))
      .join('\\s*');
  for (const run of runs) {
    const before = patternOf(letters.slice(Math.max(0, run.from - 3), run.from));
    const own = patternOf(letters.slice(run.from, run.to));
    const found = new RegExp(`(${before}\\s*)${own}`, 'u').exec(out.slice(from));
    if (!found) continue;
    const start = from + found.index + found[1].length;
    const words = wordsOf(letters.slice(run.from, run.to));
    out = out.slice(0, start) + words + out.slice(from + found.index + found[0].length);
    from = start + words.length;
  }
  return out;
}
