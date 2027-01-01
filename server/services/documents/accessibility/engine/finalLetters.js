// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the letters of a file say after the repair of its fonts. The pages were
 * read before it; a person who checks the result must see what is in the new
 * file.
 *
 * @module services/documents/accessibility/engine/finalLetters
 */
import { readPages } from '../../../translation/engine/pdfPages.js';

const placeOf = ({ x, y }) => `${x.toFixed(1)} ${y.toFixed(1)}`;
const charOf = ({ code }) => String.fromCodePoint(code || 0xfffd);

function byPlace(letters) {
  const places = new Map();
  for (const letter of letters) {
    const place = placeOf(letter);
    if (places.has(place)) places.get(place).push(letter);
    else places.set(place, [letter]);
  }
  return places;
}

/** The letters of each text at one place: a shadow is a second text on the first one. */
function byText(letters) {
  const texts = new Map();
  for (const letter of letters) {
    if (texts.has(letter.text)) texts.get(letter.text).push(letter);
    else texts.set(letter.text, [letter]);
  }
  return [...texts.values()];
}

/** Every letter of a page that says something else now gets `says`. */
export function compareLetters(before, after) {
  const then = byPlace(before);
  const now = byPlace(after);
  // Letters that a replacement text had put on one place stand on their own places now.
  const isNew = letter => letter && !then.has(placeOf(letter));
  const following = new Map(after.map((letter, at) => [letter, after[at + 1]]));
  const withNew = letters => {
    const all = [...letters];
    for (let next = following.get(all.at(-1)); isNew(next); next = following.get(next)) {
      all.push(next);
    }
    return all;
  };
  for (const [place, letters] of then) {
    const found = now.get(place);
    if (!found) continue;
    const [old, own] = [byText(letters), byText(found)];
    if (old.length !== own.length) continue;
    old.forEach((group, at) => {
      const text = (group.length > own[at].length ? withNew(own[at]) : own[at])
        .map(charOf)
        .join('');
      if (text === group.map(charOf).join('')) return;
      // One sign can stand for several letters: the first says them all.
      group.forEach((letter, index) => {
        letter.says = index ? '' : text;
      });
    });
  }
}

/**
 * @param {Object[]} pages - From `readDocument` before the repair. Their letters are changed.
 * @param {Uint8Array} repaired - The new file.
 */
export async function takeFinalLetters(pages, repaired) {
  const onPage = ({ characters }, index) => {
    if (pages[index]) compareLetters(pages[index].characters, characters);
  };
  await readPages(repaired, onPage, { onlyLetters: true });
}
