// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The words of a sub-agent's report in the languages of the chat (#4661): its
 * title, the label of its task and the headings of its four sections. A
 * report is written in the language of the chat it belongs to; it is read
 * back in any of them, so a model that answers with the English headings in
 * a German chat is still understood.
 *
 * The sections are named by their English heading everywhere in the code.
 *
 * @module services/delegation/reportHeadings
 */

/** The sections of a report, in order, by their name in the code. */
export const REPORT_SECTIONS = Object.freeze([
  'Findings',
  'Evidence',
  'Open questions',
  'Not done'
]);

/** The words of a report, by language. `en` is the fallback. */
export const REPORT_WORDS = Object.freeze({
  en: Object.freeze({
    title: 'Sub-agent report',
    task: 'Task',
    sections: Object.freeze({
      Findings: 'Findings',
      Evidence: 'Evidence',
      'Open questions': 'Open questions',
      'Not done': 'Not done'
    }),
    noAnswer: 'The sub-agent gave no answer.',
    called: 'Called',
    noTool: 'No tool was called.',
    noneStated: 'None stated.',
    nothing: 'Nothing.',
    notDone: Object.freeze({
      rounds: 'The sub-agent used all the tool rounds it may take and stopped before it finished.',
      tokens: 'The sub-agent used all the tokens it may use and stopped before it finished.',
      time: 'The sub-agent ran out of time and stopped before it finished.',
      stopped: 'The sub-agent was stopped before it finished.',
      failed: 'The sub-agent failed before it finished.'
    }),
    restart:
      'The server was restarted before the sub-agent finished. What it had not reported by then is lost. Start it again if it is still needed.'
  }),
  de: Object.freeze({
    title: 'Bericht des Sub-Agenten',
    task: 'Aufgabe',
    sections: Object.freeze({
      Findings: 'Ergebnisse',
      Evidence: 'Belege',
      'Open questions': 'Offene Fragen',
      'Not done': 'Nicht erledigt'
    }),
    noAnswer: 'Der Sub-Agent hat keine Antwort gegeben.',
    called: 'Aufgerufen:',
    noTool: 'Es wurde kein Tool aufgerufen.',
    noneStated: 'Keine genannt.',
    nothing: 'Nichts.',
    notDone: Object.freeze({
      rounds:
        'Der Sub-Agent hat alle Tool-Runden verbraucht, die er nutzen darf, und wurde beendet, bevor er fertig war.',
      tokens:
        'Der Sub-Agent hat alle Tokens verbraucht, die er nutzen darf, und wurde beendet, bevor er fertig war.',
      time: 'Die Zeit des Sub-Agenten ist abgelaufen, bevor er fertig war.',
      stopped: 'Der Sub-Agent wurde gestoppt, bevor er fertig war.',
      failed: 'Der Sub-Agent ist fehlgeschlagen, bevor er fertig war.'
    }),
    restart:
      'Der Server wurde neu gestartet, bevor der Sub-Agent fertig war. Was er bis dahin nicht berichtet hat, ist verloren. Starten Sie ihn erneut, wenn Sie ihn noch brauchen.'
  })
});

/**
 * The words of a report in a language (`de`, `de-DE`, …), English when the
 * language has none.
 *
 * @param {string} [language]
 * @returns {Object} an entry of {@link REPORT_WORDS}
 */
export function reportWordsOf(language) {
  const code = String(language || '')
    .toLowerCase()
    .split(/[-_]/)[0];
  return Object.hasOwn(REPORT_WORDS, code) ? REPORT_WORDS[code] : REPORT_WORDS.en;
}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A pattern source that matches a section's heading text in any language.
 *
 * @param {string} section - one of {@link REPORT_SECTIONS}
 * @returns {string}
 */
export function headingPatternOf(section) {
  const names = new Set(Object.values(REPORT_WORDS).map(words => words.sections[section]));
  return `(?:${[...names].map(escapeRegExp).join('|')})`;
}

/** A pattern source that matches the label of the task in any language. */
export const TASK_LABEL_PATTERN = `(?:${[
  ...new Set(Object.values(REPORT_WORDS).map(words => words.task))
]
  .map(escapeRegExp)
  .join('|')})`;

/**
 * What the sub-agent of a chat in another language than English is told about
 * its report, after its fixed instructions; empty for English.
 *
 * @param {string} [language]
 * @returns {string}
 */
export function reportLanguageNote(language) {
  const words = reportWordsOf(language);
  if (words === REPORT_WORDS.en) return '';
  const headings = REPORT_SECTIONS.map(section => `"## ${words.sections[section]}"`).join(', ');
  return `Write the report in the language of the task. In place of the four headings above, use these, in the same order: ${headings}.`;
}
