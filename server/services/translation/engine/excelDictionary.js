// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One dictionary for a whole workbook: a text is translated the same way in
 * every cell, list, column name and formula, or nowhere. Excel does not look
 * at capital letters when it compares, so neither does the dictionary.
 *
 * @module services/translation/engine/excelDictionary
 */
import { decoded, wordsFor } from './excelCells.js';

const keyOf = raw => decoded(raw).trim().toLowerCase();

/** `OPEN` beside `Open`: the same entry, written in capitals again. */
const isInCapitals = text => text === text.toUpperCase() && text !== text.toLowerCase();
const inCapitals = text => {
  const capitals = text.toUpperCase();
  // `ß` becomes `SS`, which is another text for Excel.
  return capitals.toLowerCase() === text.toLowerCase() ? capitals : text;
};

/**
 * @typedef {Object} Place - Where a text stands.
 * @property {string} raw - The text there.
 * @property {Object} read - From `markText`.
 * @property {number} part - The sheet, from 1.
 * @property {string} [kind]
 * @property {(text: string, marked?: string) => void} write
 * @property {(text: string) => boolean} [fits] - Whether the place can hold the text.
 */

export class ExcelDictionary {
  constructor() {
    this.entries = new Map();
    this.kept = new Set();
    /** Several places that can only be changed together: `(texts: string[]) => boolean` each. */
    this.unions = [];
  }

  /** @param {Place} place */
  add(place) {
    const key = keyOf(place.raw);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { key, read: place.read, places: [], cells: [], part: place.part, kinds: new Set() };
      this.entries.set(key, entry);
    }
    // Bold words are worth a translation with markers, wherever they stand first.
    if (!entry.read.groups.length && place.read.groups.length) entry.read = place.read;
    entry.places.push(place);
    entry.kinds.add(place.kind || 'cell');
    return entry;
  }

  entryOf(raw) {
    return this.entries.get(keyOf(raw));
  }

  /** The entry of a text that is translated, or undefined. */
  get(raw) {
    const key = keyOf(raw);
    return this.kept.has(key) ? undefined : this.entries.get(key);
  }

  /** A text that has to stay as it is. */
  keep(raw) {
    this.kept.add(keyOf(raw));
  }

  /** Texts that change together or not at all. */
  addUnion(raws, fits) {
    this.unions.push({ raws, fits });
  }

  /** The entries to translate. */
  open() {
    return [...this.entries.values()].filter(({ key }) => !this.kept.has(key));
  }

  /** Texts in cells that have to stay. */
  countKept() {
    return [...this.entries.values()].filter(({ key }) => this.kept.has(key)).length;
  }

  /** How a text that stands here is written when its entry has this translation. */
  textFor(raw, entry, translation) {
    if (translation === undefined) return raw;
    const words = wordsFor(entry.read, translation);
    const start = raw.slice(0, raw.length - raw.trimStart().length);
    const end = raw.slice(raw.trimEnd().length);
    const isCapital = isInCapitals(raw) && !isInCapitals(entry.places[0].raw);
    return start + (isCapital ? inCapitals(words) : words) + end;
  }

  /**
   * Take back every translation that would change what the workbook
   * calculates or that a place cannot hold.
   *
   * @param {Map<Object, string>} translations - By entry; changed here.
   * @param {{ comparesTexts: boolean }} options
   * @returns {Map<Object, string>} Why, by entry.
   */
  takeBack(translations, { comparesTexts }) {
    const reasons = new Map();
    const drop = (entry, reason) => {
      translations.delete(entry);
      reasons.set(entry, reason);
    };
    const now = raw => {
      const entry = this.get(raw);
      return entry ? this.textFor(raw, entry, translations.get(entry)) : raw;
    };
    let before;
    do {
      before = translations.size;
      for (const [entry, translation] of [...translations]) {
        const fits = entry.places.every(
          place => !place.fits || place.fits(this.textFor(place.raw, entry, translation))
        );
        if (!fits) drop(entry, 'textDoesNotFit');
      }
      for (const { raws, fits } of this.unions) {
        if (fits(raws.map(now))) continue;
        for (const entry of raws.map(raw => this.get(raw))) {
          if (translations.has(entry)) drop(entry, 'textDoesNotFit');
        }
      }
      if (comparesTexts) this._takeBackSame(translations, drop);
    } while (translations.size < before);
    return reasons;
  }

  /** Two texts that become one: `COUNTIF(…,"Closed")` would count the other one as well. */
  _takeBackSame(translations, drop) {
    const taken = new Map();
    const entries = [...this.entries.values()];
    for (const entry of entries) if (!translations.has(entry)) taken.set(entry.key, entry);
    for (const entry of entries) {
      if (!translations.has(entry)) continue;
      const key = keyOf(wordsFor(entry.read, translations.get(entry)));
      const other = taken.get(key);
      if (other && other !== entry) drop(entry, 'sameAsAnother');
      else taken.set(key, entry);
    }
  }

  /** Write the translations to every place. */
  write(translations) {
    for (const [entry, translation] of translations) {
      for (const place of entry.places) {
        const text = this.textFor(place.raw, entry, translation);
        const hasSameLook = place.read === entry.read || place.read.source === entry.read.source;
        const isMarked = hasSameLook && entry.read.groups.length > 0;
        place.write(text, isMarked ? translation : undefined);
      }
    }
  }
}
