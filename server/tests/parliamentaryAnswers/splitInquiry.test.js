// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import test from 'node:test';
import assert from 'node:assert/strict';
import { splitInquiry as S } from '../../services/parliamentaryAnswers/splitInquiry.js';
const HEAD = `Deutscher Bundestag Drucksache 21/921
21. Wahlperiode 17.07.2025
Kleine Anfrage
der Abgeordneten Linda Heitmann, Dr. Armin Grau, Dr. Janosch Dahmen, 
Simone Fischer und der Fraktion 
BÜNDNIS 90/DIE GRÜNEN
Behandlungsterminvergabe für gesetzlich Versicherte gegen
Selbstzahlung
Medien berichten seit dem
1. Januar 2025 über Termine gegen Geld. Zu prüfen ist die Behand-
lung in Praxen.
Wir fragen die Bundesregierung:
`;
const TAIL = `Berlin, den 16. Juli 2025
Katharina Dröge, Britta Haßelmann und Fraktion
Gesamtherstellung: H. Heenemann GmbH & Co. KG, Buch- und Offsetdruckerei
ISSN 0722-8333`;
const nums = r => r.questions.map(q => q.n);

test('head, page header in the middle, hyphenation, leading blanks, signature', () => {
  const r = S(
    HEAD +
      ` 1. Wann hat die Bundesregierung erstmals Kenntnis
erhalten, und was hat sie unter-
Drucksache 21/921 – 2 – Deutscher Bundestag – 21. Wahlperiode
nommen?
 2. Wie viele Fälle gab es
a) im Jahr 2023,
b) im Jahr 2024?
Haltung der Bundesregierung
3. Bitte auflisten: alle Gespräche.
` +
      TAIL
  );
  assert.equal(r.qdrs, '21/921');
  assert.equal(r.date, '2025-07-17');
  assert.deepEqual(r.asker, ['Grüne']);
  assert.equal(r.title, 'Behandlungsterminvergabe für gesetzlich Versicherte gegen Selbstzahlung');
  assert.match(r.intro, /^Medien berichten seit dem 1\. Januar 2025.*Behandlung in Praxen\.$/);
  assert.deepEqual(nums(r), [1, 2, 3]);
  assert.match(r.questions[0].text, /was hat sie unternommen\?$/);
  assert.deepEqual(r.questions[1].subs, ['a) im Jahr 2023,', 'b) im Jahr 2024?']);
  assert.equal(r.questions[1].stem, 'Wie viele Fälle gab es');
  assert.ok(!/Dröge|Heenemann/.test(JSON.stringify(r.questions)));
});
test('skipped number is reported, order without question mark, section heading', () => {
  const r = S(
    HEAD +
      `1. Wie viele Fälle gab es?
Folgen für die Versorgung
2. Bitte auflisten, welche Praxen betroffen sind.
4. a) Teilt die Bundesregierung diese Auffassung?
b) Wenn nein, warum nicht?
` +
      TAIL
  );
  assert.deepEqual(nums(r), [1, 2, 4]);
  assert.equal(r.questions[0].text, 'Wie viele Fälle gab es?');
  assert.equal(r.questions[1].section, 'Folgen für die Versorgung');
  assert.equal(r.questions[2].subs.length, 2);
  assert.match(r.warnings[0], /Nach Frage 2 folgt Frage 4/);
});
test('dates and small lists inside a question are no questions', () => {
  const r = S(
    HEAD +
      `1. Wie viele Waffen gingen seit dem
1. Januar 2021 verloren?
2. Wie bewertet die Bundesregierung den Beschluss vom
3. März 2024?
3. Was folgt daraus?
` +
      TAIL
  );
  assert.deepEqual(nums(r), [1, 2, 3]);
  assert.match(r.questions[0].text, /1\. Januar 2021 verloren\?$/);
});
test('text without line breaks', () => {
  const r = S(
    (
      HEAD +
      '1. Wie viele Fälle gab es? 2. a) Welche Folgen hat das? b) Für wen? 3. Bitte die Kosten nennen.\n' +
      TAIL
    ).replace(/\n/g, ' ')
  );
  assert.deepEqual(nums(r), [1, 2, 3]);
  assert.equal(r.questions[1].subs.length, 2);
});
test('spaced heading and pdftotext page parts', () => {
  const r = S(
    `Deutscher Bundestag\n\nDrucksache 20/2320\n\n20. Wahlperiode\n\nKleine Anfrage\nder Fraktion der FDP\n\nLage in Algerien\n\nV o r b e m e r k u n g   d e r   F r a g e s t e l l e r\nViele Länder leiden.\n21.06.2022\n\nDrucksache 20/2320\n\n–2–\n\nDeutscher Bundestag – 20. Wahlperiode\n\nWir fragen die Bundesregierung:\n1.\nWie viele?\n2.\nWarum?\n`
  );
  assert.deepEqual(nums(r), [1, 2]);
  assert.equal(r.title, 'Lage in Algerien');
  assert.equal(r.intro, 'Viele Länder leiden.');
  assert.equal(r.date, '2022-06-21');
});
test('single question, with and without introduction; nothing at all', () => {
  assert.equal(
    S('Wie viele Stellen sind offen, und\nwarum?').questions[0].text,
    'Wie viele Stellen sind offen, und warum?'
  );
  const r = S('Nach Medienberichten fehlen Lehrkräfte. Wie viele Stellen sind offen?');
  assert.equal(r.intro, 'Nach Medienberichten fehlen Lehrkräfte.');
  assert.equal(r.questions.length, 1);
  assert.equal(S('Bitte alle Treffen auflisten.').questions.length, 1);
  const e = S('');
  assert.equal(e.questions.length, 0);
  assert.equal(e.warnings.length, 1);
});
