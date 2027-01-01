// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reads one document the search found as an earlier answer. The index holds
 * one document per answered question, whose text starts with a few labelled
 * lines (`docs/parliamentary-answers.md`):
 *
 *     Drucksache: 20/1234
 *     Frage: 5
 *     Datum: 2023-05-04
 *     Titel: …
 *     Ressort: …
 *     FRAGE:
 *     …
 *     ANTWORT:
 *     …
 *
 * Any other document is read as a whole (`whole`): its printed paper number
 * and date are taken from its text, and it has no question of its own.
 *
 * @module services/parliamentaryAnswers/answerDocument
 */
import { MON, deDate, pad } from './figures.js';

/** The most characters of one earlier answer that are read and kept with the run. */
export const MAX_ANSWER_CHARS = 20_000;

const LABEL = /^(Drucksache|Frage|Datum|Titel|Ressort):[ \t]*(.*)$/;
const DAY = new RegExp(
  `\\b(\\d{1,2})\\.\\s?(?:(\\d{1,2})\\.|(${MON.join('|')}))\\s?((?:19|20)\\d\\d)\\b`
);

/** A date as `YYYY-MM-DD`, from ISO or German writing; empty when there is none. */
export function isoDateIn(text) {
  const iso = /\b(?:19|20)\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/.exec(text);
  if (iso) return iso[0];
  const day = DAY.exec(text);
  if (!day) return '';
  const month = day[2] ? Number(day[2]) : MON.indexOf(day[3]) + 1;
  if (month < 1 || month > 12 || Number(day[1]) > 31) return '';
  return `${day[4]}-${pad(month)}-${pad(day[1])}`;
}

/**
 * @param {{title?: string, url?: string, lastModified?: string, text: string}} document
 * @returns {Object|null} The source as `checkDraft` reads it, or null without a text or a date.
 */
export function answerOfDocument(document) {
  const text = String(document.text ?? '')
    .replace(/\r\n?/g, '\n')
    .trim();
  if (!text) return null;
  const at = /^ANTWORT:[ \t]*$/m.exec(text);
  const asked = /^FRAGE:[ \t]*$/m.exec(text);
  const labelled = at && asked && asked.index < at.index;
  const fields = {};
  if (labelled) {
    for (const line of text.slice(0, asked.index).split('\n')) {
      const field = LABEL.exec(line.trim());
      if (field) fields[field[1]] = field[2].trim();
    }
  }
  const head = labelled ? '' : text.slice(0, 3000);
  const date = isoDateIn(fields.Datum || head) || isoDateIn(String(document.lastModified ?? ''));
  const answer = labelled ? text.slice(at.index + at[0].length).trim() : text;
  if (!date || !answer) return null;
  return {
    drs: fields.Drucksache || /Drucksache\s+(\d{1,2}\/\d{1,5})/.exec(head)?.[1] || '',
    n: fields.Frage || '',
    date,
    title: fields.Titel || document.title || '',
    ressort: fields.Ressort || '',
    q: labelled
      ? text
          .slice(asked.index + asked[0].length, at.index)
          .trim()
          .slice(0, 6000)
      : '',
    araw: answer.slice(0, MAX_ANSWER_CHARS),
    url: document.url || '',
    ...(labelled ? {} : { whole: true }),
    ...(answer.length > MAX_ANSWER_CHARS ? { cut: true } : {})
  };
}

/** How a source is named to a person. */
export function sourceName(source) {
  const paper = source.drs ? `Drucksache ${source.drs}` : source.title || 'Dokument';
  return `${paper}${source.n ? `, Frage ${source.n}` : ''} (${deDate(source.date)})`;
}
