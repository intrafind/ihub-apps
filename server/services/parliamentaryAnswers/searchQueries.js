// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder queries for one question. A question holds characters the query
 * syntax gives a meaning (`:`, `(`, `"`, `-`), so only its words are used.
 *
 * @module services/parliamentaryAnswers/searchQueries
 */
const MAX_WORDS = 14;

/** Nouns every inquiry uses, and the capitalised words that start a question. */
const COMMON = new Set(
  `Bundesregierung Bundestag Bundestagsdrucksache Drucksache Antwort Frage Fragen Kenntnis Kenntnisse Erkenntnisse
  Anfrage Kleine Große Deutschland Jahr Jahre Jahren Jahres Zahl Anzahl Höhe Angaben Ansicht Auffassung Bitte
  Welche Welcher Welches Welchen Welchem Wieviele Wann Warum Weshalb Wieso Inwieweit Inwiefern Haben Hatte Hatten
  Sind Waren Wurde Wurden Wird Werden Kann Können Gibt Plant Sieht Teilt Hält Nach Über Unter Seit Durch Fraktion
  Januar Februar März April Juni Juli August September Oktober November Dezember Stand Vergleich Rahmen Hinblick`.split(
    /\s+/
  )
);

const wordsOf = text =>
  String(text ?? '')
    .replace(/https?:\/\/\S+/g, ' ')
    .match(/\p{L}[\p{L}\d]*(?:-\p{L}[\p{L}\d]*)*/gu) ?? [];

/** The nouns and names of a text: capitalised, not common to every inquiry, each once. */
export function keywordsOf(text, limit = MAX_WORDS) {
  const found = new Map();
  for (const word of wordsOf(text)) {
    if (word.length < 3 || !/^\p{Lu}/u.test(word) || COMMON.has(word)) continue;
    // Upper-case operators of the query syntax are not words.
    if (/^(?:AND|OR|NOT|NEAR|MODE|ENTITY)$/.test(word)) continue;
    if (!found.has(word.toLowerCase())) found.set(word.toLowerCase(), word);
  }
  return [...found.values()].slice(0, limit);
}

/**
 * @param {string} question
 * @param {string} [title] - The title of the inquiry.
 * @returns {string[]} At least one query, unless the question has no word.
 */
export function queriesOf(question, title = '') {
  const own = keywordsOf(question);
  const topic = keywordsOf(title, 6);
  const either = [...new Set([...topic, ...own])].slice(0, MAX_WORDS);
  // The whole question first, for profiles that search by meaning.
  const sentence = wordsOf(question).slice(0, 60).join(' ');
  return [...new Set([own.join(' OR '), either.join(' OR '), sentence])].filter(Boolean);
}
