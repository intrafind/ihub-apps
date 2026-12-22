// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Corrections to what an entity model found, for German (#4434 slice 5).
 *
 * Many German surnames are also ordinary words: "Herr Koch" is a person,
 * "das Rezept vom Koch" is not. A model that reads capital letters as names
 * marks both. A name that is one word from the list below is kept only when
 * a title stands before it ("Herr", "Frau", "Dr."); a name of two or more
 * words ("Thomas Koch") is always kept. Pure, shared with the browser model
 * (#4437).
 *
 * @module shared/guardrails/entities/postprocess
 */

/**
 * German words that are also common surnames: professions, animals,
 * adjectives and seasons. Compared as written, so "koch" in lower case is not
 * looked up (a model rarely marks it).
 */
export const GERMAN_NOUN_SURNAMES = Object.freeze(
  new Set([
    'Adler',
    'Alt',
    'Bach',
    'Bauer',
    'Becker',
    'Berg',
    'Braun',
    'Busch',
    'Engel',
    'Ernst',
    'Fink',
    'Fischer',
    'Förster',
    'Freund',
    'Fröhlich',
    'Fuchs',
    'Gärtner',
    'Graf',
    'Groß',
    'Hahn',
    'Hase',
    'Herzog',
    'Jäger',
    'Jung',
    'Kaiser',
    'Kern',
    'Klein',
    'Koch',
    'König',
    'Kraft',
    'Krause',
    'Kühn',
    'Kurz',
    'Lang',
    'Lange',
    'Maurer',
    'Meister',
    'Müller',
    'Pfeiffer',
    'Richter',
    'Roth',
    'Schäfer',
    'Schmied',
    'Schneider',
    'Schuster',
    'Schwarz',
    'Sommer',
    'Stein',
    'Strauß',
    'Vogel',
    'Wagner',
    'Weber',
    'Weiß',
    'Weiss',
    'Winter',
    'Wolf',
    'Zimmermann'
  ])
);

/** A title before a name: German and English, with or without a dot. */
const TITLE_BEFORE =
  /(?:^|[\s(„"'])(?:Herrn?|Frau|Fr\.|Hr\.|Dr\.|Prof\.|Mr\.?|Mrs\.?|Ms\.?|Miss)\s+$/u;

/** One word: letters, perhaps joined by a hyphen or an apostrophe. */
const ONE_WORD = /^[\p{L}][\p{L}'’-]*$/u;

/**
 * Drop the names that are only a common German word, unless a title stands
 * before them.
 *
 * @param {string} text - The text the spans are offsets into
 * @param {Array<{start: number, end: number, kind: string}>} spans
 * @returns {Array<{start: number, end: number, kind: string}>} The spans kept, in their order
 */
export function dropCommonNouns(text, spans) {
  if (typeof text !== 'string' || !Array.isArray(spans)) return spans;
  return spans.filter(span => {
    if (span.kind !== 'name') return true;
    const value = text.slice(span.start, span.end).trim();
    if (!ONE_WORD.test(value) || !GERMAN_NOUN_SURNAMES.has(value)) return true;
    // Thirty characters before are enough for "Prof. Dr. " and the space.
    return TITLE_BEFORE.test(text.slice(Math.max(0, span.start - 30), span.start));
  });
}
