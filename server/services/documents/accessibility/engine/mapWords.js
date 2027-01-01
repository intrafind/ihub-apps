// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a map says by itself: the entries of its legend, its scale and the numbers printed on it. A map
 * is one figure, and without a description nobody hears a word of it, though the words stand in the
 * file. They are no description: somebody still has to look at the page.
 *
 * @module services/documents/accessibility/engine/mapWords
 */
import { factsOf } from './chartFacts.js';

const FEWEST_ENTRIES = 3;
/** Of the entries. Signs and heights beside lines look like a legend too. */
const MOST_WITH_WORDS = 0.7;
const WORD = /\p{L}{4}/u;
const PRINTED = /^\d{1,4}$/;
const FEWEST_NUMBERS = 20;
const FEWEST_HEADS = 2;
const HEADING = /^H\d?$/;
/** Points between the left edge of a heading and the signs of its entries. */
const BESIDE = 6;
/** Heights of a heading between it and its first sign. */
const BELOW = 2;

const WORDS = {
  de: {
    legend: entries => `Legende im Bild: ${entries}.`,
    scale: scale => `Maßstab: ${scale}.`,
    numbers: (count, low, high) =>
      `Auf den Flächen stehen ${count} Nummern zwischen ${low} und ${high}.`
  },
  en: {
    legend: entries => `Legend in the picture: ${entries}.`,
    scale: scale => `Scale: ${scale}.`,
    numbers: (count, low, high) => `${count} numbers between ${low} and ${high} stand on the areas.`
  }
};

/**
 * The headings that stand over the signs of a legend, such as `Schutzgebiete`, each with its entries.
 * Alone they would be headings with nothing below them.
 *
 * @returns {{ rest: string[], groups: Array<{ node: Object, entries: string[] }> }} `rest`: entries
 *   under no heading. Both in the order of the legend.
 */
function headedEntries(map, legend, signs, plan) {
  const place = map.content?.[0]?.page;
  const heads = plan.children.filter(
    ({ role, box, text, content }) =>
      HEADING.test(role) && box && text && content?.every(({ page }) => page === place)
  );
  const headOf = ({ box: [left, , , top] }) =>
    heads
      .filter(({ box }) => Math.abs(box[0] - left) < BESIDE && box[1] > top - 2)
      .sort((a, b) => a.box[1] - b.box[1])[0];
  const headed = new Map();
  const first = new Map();
  for (const sign of signs) {
    const head = headOf(sign);
    if (!head) continue;
    // Two headings can have an entry of the same name.
    headed.set(sign.entry, [...(headed.get(sign.entry) || []), head]);
    first.set(head, Math.max(first.get(head) ?? -Infinity, sign.box[3]));
  }
  // A heading further up is one of the page.
  const isClose = head => head.box[1] - first.get(head) < BELOW * (head.box[3] - head.box[1]);
  const over = [...first.keys()].filter(isClose);
  // A single one is the title of the whole map.
  if (over.length < FEWEST_HEADS) return { rest: legend, groups: [] };
  const groups = new Map();
  const rest = [];
  for (const entry of legend) {
    const head = headed.get(entry)?.shift();
    if (!over.includes(head)) rest.push(entry);
    else if (groups.has(head)) groups.get(head).push(entry);
    else groups.set(head, [entry]);
  }
  return { rest, groups: [...groups].map(([node, entries]) => ({ node, entries })) };
}

/**
 * Gives maps without a description the words of their legend.
 *
 * @param {Object[]} figures - Without a description. Those that are maps get an `alt`.
 * @param {Object} plan
 * @param {Object[]} pages - From `readDocument`.
 */
export function sayMaps(figures, plan, pages) {
  const maps = figures.filter(({ isMap, alt }) => isMap && !alt?.trim());
  if (!maps.length) return;
  const facts = factsOf(maps, plan, pages);
  const words = WORDS[plan.language?.slice(0, 2)] || WORDS.en;
  for (const map of maps) {
    const { legend = [], scale, labels = [], spots } = facts.get(map.id) || {};
    const named = legend.filter(entry => WORD.test(entry));
    if (named.length < Math.max(FEWEST_ENTRIES, MOST_WITH_WORDS * legend.length)) continue;
    const numbers = labels
      .filter(({ text }) => map.isPlan && PRINTED.test(text.trim()))
      .map(({ text }) => Number(text));
    const { rest, groups } = headedEntries(map, legend, spots?.signs || [], plan);
    for (const { node } of groups) {
      map.content.push(...node.content);
      map.text = [map.text, node.text].filter(Boolean).join(' ');
      plan.children.splice(plan.children.indexOf(node), 1);
    }
    const parts = [
      rest.join('; '),
      ...groups.map(own => `${own.node.text.trim()}: ${own.entries.join('; ')}`)
    ];
    map.alt = [
      words.legend(parts.filter(Boolean).join('. ')),
      scale ? words.scale(scale) : '',
      numbers.length >= FEWEST_NUMBERS
        ? words.numbers(numbers.length, Math.min(...numbers), Math.max(...numbers))
        : ''
    ]
      .filter(Boolean)
      .join(' ');
  }
}
