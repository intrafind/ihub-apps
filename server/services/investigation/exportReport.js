// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The reviewed report as a Word file. Each sentence of the system has its sources behind it, and a
 * table at the end holds their quotes. Removed sentences are left out; what a person wrote is
 * marked as theirs. The conclusion holds only what a person typed.
 *
 * @module services/investigation/exportReport
 */
import { INVALID_XML_CHARS } from '../documents/ooxml/opcPackage.js';
import { reviewProgress, sectionLines, sentenceState } from './review.js';

/** Rows of one table; a longer one goes on in the next. */
const TABLE_ROWS = 1000;

const DE = {
  draft: 'Entwurf',
  page: number => `S. ${number}`,
  noPage: 'ohne Seitenangabe',
  made: 'Ein KI-System hat diesen Entwurf aus den genannten Dokumenten erstellt. Er bewertet weder Personen noch Aussagen.',
  unchecked: (open, total) => `${open} von ${total} Sätzen sind noch nicht geprüft.`,
  checked: total => `Alle ${total} Sätze sind geprüft.`,
  outdated: 'Die Dokumente des Falls haben sich seit der Auswertung geändert.',
  unusable: n =>
    `${n} Antworten des Modells waren nicht auswertbar. An diesen Stellen kann etwas fehlen.`,
  incomplete: ids => `Diese Dokumente konnten nicht vollständig gelesen werden: ${ids}.`,
  hidden: 'eingestufte Passage, nicht wiedergegeben',
  note: 'Erklärung der Sachbearbeitung',
  toWrite: 'Die Schlussfolgerung ist noch zu schreiben.',
  decision: 'Feststellung der Sachbearbeitung',
  decisions: { yes: 'Ja', no: 'Nein' },
  sources: 'Quellen',
  columns: ['Quelle', 'Dokument', 'Seite', 'Zitat', 'Vermerk'],
  states: {
    open: 'nicht geprüft',
    kept: 'geprüft',
    edited: 'Satz von einer Person geändert',
    added: 'von einer Person geschrieben'
  },
  by: ({ name }, at) => `${name}, ${at.slice(0, 10).split('-').reverse().join('.')}`
};
const EN = {
  draft: 'Draft',
  page: number => `p. ${number}`,
  noPage: 'page not known',
  made: 'An AI system made this draft from the documents named in it. It rates neither people nor statements.',
  unchecked: (open, total) => `${open} of ${total} sentences are not checked yet.`,
  checked: total => `All ${total} sentences are checked.`,
  outdated: 'The documents of the case have changed since they were read.',
  unusable: n => `${n} answers of the model could not be used. Something may be missing there.`,
  incomplete: ids => `These documents could not be read completely: ${ids}.`,
  hidden: 'classified passage, not reproduced',
  note: 'Explanation by the officer in charge',
  toWrite: 'The conclusion is still to be written.',
  decision: 'Finding of the officer in charge',
  decisions: { yes: 'Yes', no: 'No' },
  sources: 'Sources',
  columns: ['Source', 'Document', 'Page', 'Quote', 'Remark'],
  states: {
    open: 'not checked',
    kept: 'checked',
    edited: 'sentence changed by a person',
    added: 'written by a person'
  },
  by: ({ name }, at) => `${name}, ${at.slice(0, 10)}`
};

/** One line of text without the characters a Word file cannot hold. */
const oneLine = text =>
  String(text ?? '')
    .replace(/\s+/g, ' ')
    .replace(INVALID_XML_CHARS, '')
    .trim();

/** One line of text that Markdown shows as it is: no emphasis, link, list, table or HTML. */
export function plain(text) {
  return oneLine(text)
    .replace(/[\\`*_[\]<>&|~#@]/g, '\\$&')
    .replace(/:(?=\/\/)/g, '\\:')
    .replace(/\bwww\./gi, match => `${match.slice(0, -1)}\\.`)
    .replace(/^[-+=]/, '\\$&')
    .replace(/^(\d+)([.)])/, '$1\\$2');
}

const paragraphs = text => String(text).split(/\n+/).map(plain).filter(Boolean).join('\n\n');

/**
 * @param {Object} args
 * @param {{ title: string, reference?: string, language: string }} args.caseInfo
 * @param {Object[]} args.documents - The list of the case.
 * @param {Object} args.result
 * @param {{ review: Object, decisions: Object }} args.stored
 * @param {boolean} [args.isOutdated]
 * @param {string} [args.today]
 * @returns {Object} The spec for `renderInWorker('docx', { spec })`.
 */
export function reportSpec({
  caseInfo,
  documents,
  result,
  stored,
  isOutdated = false,
  today = new Date().toISOString().slice(0, 10)
}) {
  const say = caseInfo.language === 'en' ? EN : DE;
  const { review, decisions } = stored;
  const facts = new Map([...result.documents, ...documents].map(entry => [entry.id, entry]));
  const pageOf = ({ docId, page }) =>
    facts.get(docId)?.pagesKnown === false ? say.noPage : say.page(page);
  const citeOf = source => `${source.docId}, ${pageOf(source)}`;
  const cite = sources =>
    sources?.length ? ` \\[${plain([...new Set(sources.map(citeOf))].join('; '))}\\]` : '';
  const rows = [];
  const remark = (key, state) => {
    const decision = decisions[key];
    return [say.states[state], decision && say.by(decision.by, decision.at)]
      .filter(Boolean)
      .join('; ');
  };
  const own = (key, text, state = 'added') => {
    rows.push(['–', '–', '–', text, remark(key, state)]);
  };

  const line = (sentence, listed) => {
    const lead = listed ? '- ' : '';
    if (sentence.human) {
      own(`added:${sentence.id}`, sentence.text);
      return lead + (listed ? plain(sentence.text) : paragraphs(sentence.text));
    }
    const state = sentenceState(sentence, review);
    if (state === 'removed') return '';
    const decided = review.sentences[sentence.id];
    const text = state === 'edited' ? decided.text : sentence.text;
    for (const source of sentence.sources || []) {
      rows.push([
        citeOf(source),
        facts.get(source.docId)?.title || source.docId,
        pageOf(source),
        source.quote,
        remark(`sentence:${sentence.id}`, state || 'open')
      ]);
    }
    const conflict = sentence.conflict && review.conflicts[sentence.conflict];
    // An explanation stays in the review when the conflict is no longer marked as explained.
    const note = conflict?.state === 'explained' && conflict.note?.trim();
    if (note) own(`conflict:${sentence.conflict}`, note);
    return (
      lead +
      plain(text) +
      cite(sentence.sources) +
      (note ? `\n\n${say.note}: ${paragraphs(note)}` : '')
    );
  };

  const conclusion = () => {
    const { text, decision } = review.conclusion;
    if (text.trim()) own('conclusion:conclusion', text);
    return [
      text.trim() ? paragraphs(text) : `*${say.toWrite}*`,
      decision && `${say.decision}: ${say.decisions[decision]}`
    ]
      .filter(Boolean)
      .join('\n\n');
  };

  const sections = result.report.sections.map(section => {
    const isList = section.id === 'documents';
    const lines = [
      section.human ? conclusion() : '',
      ...sectionLines(section, review).map(sentence => line(sentence, isList)),
      ...(isList ? result.protectedPassages || [] : []).map(
        passage => `- ${say.hidden}${cite([passage])}`
      )
    ].filter(Boolean);
    return [`## ${plain(section.title)}`, lines.join(isList ? '\n' : '\n\n')].join('\n\n');
  });

  const { done, total } = reviewProgress(result, review);
  const unusable = Object.values(result.unusableAnswers || {}).reduce((sum, n) => sum + n, 0);
  const partly = result.documents
    .filter(({ truncated, emptyPages }) => truncated || emptyPages)
    .map(({ id }) => id);
  const state = [
    done === total ? say.checked(total) : `**${say.unchecked(total - done, total)}**`,
    say.made,
    isOutdated && say.outdated,
    unusable > 0 && say.unusable(unusable),
    partly.length > 0 && say.incomplete(partly.join(', '))
  ].filter(Boolean);

  const tables = [];
  for (let from = 0; from < rows.length; from += TABLE_ROWS) {
    tables.push(
      [say.columns, say.columns.map(() => '---'), ...rows.slice(from, from + TABLE_ROWS)]
        .map((cells, index) => `| ${cells.map(index === 1 ? String : plain).join(' | ')} |`)
        .join('\n')
    );
  }
  const title = oneLine(caseInfo.title);
  const reference = oneLine(caseInfo.reference);
  const name = [reference, title].filter(Boolean).join(' · ');
  return {
    title: `${say.draft}: ${title}`,
    subtitle: [reference, today].filter(Boolean).join(' · '),
    header: `${say.draft.toUpperCase()} – ${name}`,
    pageNumbers: true,
    language: caseInfo.language,
    date: today,
    page: { size: 'A4' },
    markdown: [...state, ...sections, `## ${say.sources}`, ...tables].join('\n\n')
  };
}

/** A file name of the title: letters, digits, spaces and a few signs. */
export function reportFileName({ title, reference, language }) {
  const say = language === 'en' ? EN : DE;
  const base = [say.draft, reference, title]
    .filter(Boolean)
    .join(' ')
    .replace(/[^\p{L}\p{N} ._-]+/gu, '-')
    .slice(0, 120)
    .trim();
  return `${base}.docx`;
}
