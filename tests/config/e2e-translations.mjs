// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** The first words of the instructions of a document translation (`services/translation/protocol.js`). */
const TRANSLATION_LINE = 'You translate the texts of a presentation';

/** German for the sample deck of the suites. Any other text comes back with `[de] ` in front. */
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
  'Thank you': 'Vielen Dank'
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
