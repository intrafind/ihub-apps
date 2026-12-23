// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** The first words of the instructions of a document translation (`services/translation/protocol.js`). */
const TRANSLATION_LINE = 'You translate the texts of a ';

/** German for the sample deck and the sample report of the suites. Any other text comes back with `[de] ` in front. */
export const GERMAN = Object.freeze({
  'City Library 2027': 'Stadtbibliothek 2027',
  'More space for reading, learning and meeting':
    'Mehr Platz zum Lesen, Lernen und Begegnen für alle Menschen in der Stadt',
  'What visitors asked for': 'Was sich die Besucher gewünscht haben',
  'Longer opening hours': 'Längere Öffnungszeiten',
  'Quiet rooms for groups': 'Ruhige Räume für Gruppen',
  // A wrong number, for the checks to find.
  'Loans grew by 12 % in one year': 'Die Ausleihen sind in einem Jahr um 13 % gestiegen',
  'Next steps': 'Nächste Schritte',
  'The council decides in March': 'Der Stadtrat entscheidet im März',
  'Thank you': 'Vielen Dank',
  'Report on the first year in the new building': 'Bericht über das erste Jahr im neuen Gebäude',
  Visitors: 'Besucher',
  Loans: 'Ausleihen',
  Costs: 'Kosten',
  'The library had <g1>48,000 visitors</g1> in its first year. Most of them came on Saturdays.':
    'In ihrem ersten Jahr hatte die Bibliothek <g1>48.000 Besucher</g1>. Die meisten kamen samstags.',
  'The reading room is open until 10 p.m. Students use it most in the weeks before their exams.':
    'Der Lesesaal ist bis 22 Uhr geöffnet. Studierende nutzen ihn vor allem in den Wochen vor ihren Prüfungen.',
  Area: 'Bereich',
  Seats: 'Plätze',
  Used: 'Genutzt',
  'Reading room': 'Lesesaal',
  "Children's library": 'Kinderbibliothek',
  'Learning lab': 'Lernwerkstatt',
  'Loans grew by 12 % in one year. More than half of them are digital.':
    'Die Ausleihen sind in einem Jahr um 13 % gestiegen. Mehr als die Hälfte davon ist digital.',
  'Books: 61,000 loans': 'Bücher: 61.000 Ausleihen',
  'E-books and audio books: 74,000 loans': 'E-Books und Hörbücher: 74.000 Ausleihen',
  'Things such as tools and games: 5,000 loans': 'Dinge wie Werkzeuge und Spiele: 5.000 Ausleihen',
  'Energy costs were lower than planned, because the roof has solar panels. The budget for books stayed the same.':
    'Die Energiekosten waren niedriger als geplant, weil das Dach Solarzellen hat. Das Budget für Bücher blieb gleich.',
  'Cleaning cost more than planned, because the building is open on Sundays too.':
    'Die Reinigung kostete mehr als geplant, weil das Gebäude auch sonntags geöffnet ist.',
  'Open the café in the garden in May': 'Das Café im Garten im Mai öffnen',
  'Add 20 seats to the learning lab': 'Die Lernwerkstatt um 20 Plätze erweitern',
  'Ask visitors what they miss': 'Die Besucher fragen, was ihnen fehlt',
  'City Library, annual report · Page': 'Stadtbibliothek, Jahresbericht · Seite'
});

/**
 * The answer of a request of the document translation, or `null` for any other
 * request.
 *
 * @param {string} system - Text of the system message
 * @param {string} user - Text of the last user message
 * @returns {string|null}
 */
export function translationsFor(system, user) {
  if (!system.startsWith(TRANSLATION_LINE)) return null;
  return [...user.matchAll(/<s(\d+)>([\s\S]*?)<\/s\1>/g)]
    .map(([, id, text]) => {
      const translated = GERMAN[text] ?? `[de] ${text}`;
      return `<s${id}>${translated}</s${id}>`;
    })
    .join('\n');
}
