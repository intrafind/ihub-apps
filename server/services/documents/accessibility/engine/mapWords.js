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
    const { legend = [], scale, labels = [] } = facts.get(map.id) || {};
    const named = legend.filter(entry => WORD.test(entry));
    if (named.length < Math.max(FEWEST_ENTRIES, MOST_WITH_WORDS * legend.length)) continue;
    const numbers = labels
      .filter(({ text }) => map.isPlan && PRINTED.test(text.trim()))
      .map(({ text }) => Number(text));
    map.alt = [
      words.legend(legend.join('; ')),
      scale ? words.scale(scale) : '',
      numbers.length >= FEWEST_NUMBERS
        ? words.numbers(numbers.length, Math.min(...numbers), Math.max(...numbers))
        : ''
    ]
      .filter(Boolean)
      .join(' ');
  }
}
