// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Words whose letters stand far apart, without a space in the file: `D a t u m   0 1 . J a n u a r`.
 * The eye sees the words by the wider gaps between them. Each program that reads the file guesses by
 * itself, and some say letter after letter, so the tags give the words.
 *
 * @module services/documents/accessibility/engine/spacedLetters
 */
import { spell } from './readingView.js';
import { sayLetters } from './saidLetters.js';
import { spacedRuns } from './letterGaps.js';

/**
 * @param {Object} plan - Is changed.
 * @param {Object[]} pages - From `readDocument`.
 * @returns {number} How many lines got their words.
 */
export function saySpacedLetters(plan, pages) {
  return sayLetters(plan, pages, {
    runsIn: letters => {
      const runs = spacedRuns(letters);
      // The gap to the line above would be lost between two runs.
      return runs.length ? [{ from: runs[0].from, to: runs.at(-1).to }] : [];
    },
    wordsOf: letters => spell(letters).replace(/\s+/g, ' ').trim()
  });
}

/**
 * The plan may have said a word of a line with its letters apart, `aufgehoben m i t`, when the words
 * of the line stand so far from each other that a short one was seen alone.
 *
 * @param {Object} plan - Is changed.
 * @param {Object[]} pages - From `readDocument`.
 */
export function joinSaidLetters(plan, pages) {
  const index = new Map();
  const lettersOn = page => {
    if (!index.has(page)) {
      const own = new Map();
      for (const letter of pages[page]?.characters || []) {
        const { key } = letter.text;
        if (!own.has(key)) own.set(key, []);
        own.get(key).push(letter);
      }
      index.set(page, own);
    }
    return index.get(page);
  };
  const visit = node => {
    node.children?.forEach(visit);
    if (!node.actualText || node.isSign || !node.content?.length || node.children?.length) return;
    const letters = node.content.flatMap(({ page, keys = [], from = 0, to = Infinity }) =>
      keys.flatMap(key => (lettersOn(page).get(key) || []).slice(from, to))
    );
    const signs = letters.filter(({ code }) => code > 32).length;
    const spaced = spacedRuns(letters).reduce((sum, { from, to }) => sum + to - from, 0);
    if (!signs || spaced < signs) return;
    const words = spell(letters).replace(/\s+/g, ' ').trim();
    // Only the spaces may differ.
    if (words.replace(/\s/g, '') !== node.actualText.replace(/\s/g, '')) return;
    node.actualText = words;
    node.text = words;
  };
  plan.children.forEach(visit);
}
