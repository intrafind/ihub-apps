// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { formatDate, reviewProgress, sectionLines, sentenceState, withDefaults } from './logic';

const escape = value =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const lines = text => escape(text).replace(/\n/g, '<br>');

/**
 * The reviewed report as one HTML document that Word opens. Removed sentences are left out, sentences
 * nobody has checked and sentences a person wrote are marked as such.
 *
 * @param {object} args
 * @param {(key: string, values?: object) => string} args.t - texts in the language of the case
 */
export function reportHtml({ caseInfo = {}, documents = [], result, review, t, language }) {
  const r = withDefaults(review);
  const { done, total } = reviewProgress(result, r);
  const title = id => documents.find(d => d.id === id)?.title || id;
  const sourceText = s => `${title(s.docId)}, ${t('investigation.pageShort', { page: s.page })}`;
  const cite = sources => {
    const list = [...new Set((sources || []).map(sourceText))];
    return list.length ? ` <span class="source">[${escape(list.join('; '))}]</span>` : '';
  };
  const sentence = line => {
    if (line.human)
      return `<p>${lines(line.text)} <span class="note">(${escape(t('investigation.report.byPerson'))})</span></p>`;
    const state = sentenceState(line, r);
    if (state === 'removed') return '';
    const marks = [
      !state && t('investigation.report.unchecked'),
      state === 'edited' && t('investigation.report.editedByPerson')
    ].filter(Boolean);
    const conflict = line.conflict && r.conflicts[line.conflict];
    const note = conflict?.state === 'explained' && conflict.note;
    return (
      `<p>${lines(state === 'edited' ? r.sentences[line.id].text : line.text)}${cite(line.sources)}` +
      (marks.length ? ` <span class="note">(${escape(marks.join(', '))})</span>` : '') +
      '</p>' +
      (note
        ? `<p class="remark">${escape(t('investigation.conflicts.noteInReport'))}: ${lines(note)}</p>`
        : '')
    );
  };
  const conclusion = () => {
    const { text, decision } = r.conclusion;
    return (
      (text?.trim()
        ? `<p>${lines(text)}</p>`
        : `<p class="note">${escape(t('investigation.report.conclusionMissing'))}</p>`) +
      (decision
        ? `<p>${escape(t('investigation.report.decision'))}: ${escape(t(`investigation.report.decision_${decision}`))}</p>`
        : '')
    );
  };
  const sections = (result?.report?.sections || []).map(section => {
    const body = section.human ? conclusion() : '';
    const own = sectionLines(section, r).map(sentence).join('\n');
    const hidden =
      section.id === 'documents'
        ? (result.protectedPassages || [])
            .map(
              p =>
                `<p>${escape(t('investigation.classifiedLine'))} <span class="source">[${escape(sourceText(p))}]</span></p>`
            )
            .join('\n')
        : '';
    return `<h2>${escape(section.title)}</h2>\n${body}${own}${hidden}`;
  });
  const today = formatDate(new Date().toISOString().slice(0, 10), language);
  return `<!DOCTYPE html>
<html lang="${escape(language)}"><head><meta charset="utf-8"><title>${escape(caseInfo.title)}</title>
<style>
body{font-family:Calibri,Arial,sans-serif;font-size:11pt;line-height:1.4;max-width:17cm;margin:auto}
h1{font-size:17pt;margin:0 0 4pt}h2{font-size:13pt;margin:16pt 0 6pt}p{margin:0 0 6pt}
.source{color:#4b5563;font-size:9pt}.note{color:#4b5563;font-size:9pt;font-style:italic}.remark{margin-left:1cm}
</style></head><body>
<h1>${escape(caseInfo.title)}</h1>
<p>${escape([caseInfo.reference, today].filter(Boolean).join(' · '))}</p>
<p class="note">${escape(t('investigation.report.exportState', { done, total }))}</p>
${sections.join('\n')}
</body></html>`;
}
