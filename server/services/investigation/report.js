// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Puts checked sentences in the order of a final report. Nothing here writes about the matter in its
 * own words, except for fixed phrases around quotes. The conclusion stays empty: a person writes it.
 */

const DE = {
  sections: {
    overview: 'Übersicht',
    people: 'Beteiligte',
    start: 'Ausgangssachverhalt',
    course: 'Ermittlungen und Ergebnisse',
    evidence: 'Beweismittel und Auswertungen',
    conflicts: 'Widersprüchliche Angaben',
    open: 'Offene Punkte',
    conclusion: 'Schlussfolgerung (von der Sachbearbeitung zu schreiben)',
    documents: 'Einbezogene Dokumente'
  },
  accountOf: (person, text) => `Laut ${person}: ${text}`,
  documentOf: doc => `Datum des Dokuments „${doc.title}“.`,
  quoted: (doc, page, quote) => `In „${doc.title}“, S. ${page}, heißt es: „${quote}“`,
  conflict: c =>
    `Zu „${c.topic}“ enthält die Akte unterschiedliche Angaben: ${c.sides.map(s => s.text.replace(/[.\s]+$/, '')).join(' – dagegen: ')}.`,
  topics: {
    time: 'Zeitpunkt',
    place: 'Ort',
    amount: 'Menge oder Betrag',
    person: 'Person',
    object: 'Gegenstand',
    sequence: 'Ablauf',
    'yes-no': 'Ob es so war',
    other: 'Sachverhalt'
  },
  role: (name, roles) => `${name} wird in der Akte geführt als: ${roles.join('; ')}.`,
  roleAt: (role, title) => `${role} („${title}“)`,
  period: (from, to) =>
    `Die in der Akte datierten Ereignisse liegen zwischen dem ${from} und dem ${to}.`,
  reference: ref => `Aktenzeichen: ${ref}.`
};
const EN = {
  sections: {
    overview: 'Overview',
    people: 'People involved',
    start: 'How the matter became known',
    course: 'Investigation and results',
    evidence: 'Evidence and analyses',
    conflicts: 'Conflicting statements',
    open: 'Open points',
    conclusion: 'Conclusion (to be written by the officer in charge)',
    documents: 'Documents used'
  },
  accountOf: (person, text) => `According to ${person}: ${text}`,
  documentOf: doc => `Date of the document "${doc.title}".`,
  quoted: (doc, page, quote) => `"${doc.title}", p. ${page}, says: "${quote}"`,
  conflict: c =>
    `On "${c.topic}" the file holds different statements: ${c.sides.map(s => s.text.replace(/[.\s]+$/, '')).join(' – against: ')}.`,
  topics: {
    time: 'Time',
    place: 'Place',
    amount: 'Quantity or amount',
    person: 'Person',
    object: 'Object',
    sequence: 'Sequence of events',
    'yes-no': 'Whether it was so',
    other: 'Facts'
  },
  role: (name, roles) => `${name} is named in the file as: ${roles.join('; ')}.`,
  roleAt: (role, title) => `${role} ("${title}")`,
  period: (from, to) => `The dated events in the file lie between ${from} and ${to}.`,
  reference: ref => `Reference: ${ref}.`
};
export const texts = language => (language === 'en' ? EN : DE);

const START = /anzeige|erstmeldung|einleitung|eingang|meldung|complaint|initial/i;

export function buildReport({
  caseInfo,
  docs,
  statements,
  chosen,
  events,
  contradictions,
  entities,
  language
}) {
  const t = texts(language);
  const byDate = [...docs].sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));
  const start = byDate.find(d => START.test((d.type || '') + ' ' + d.title)) || byDate[0];
  const used = new Set();
  const line = s => {
    used.add(s.id);
    return { text: s.text, sources: [s.source], statement: s.id };
  };
  const pick = filter =>
    byDate
      .flatMap(d => (chosen.get(d.id) || []).filter(s => !used.has(s.id) && filter(s, d)))
      .map(line);
  const show = iso => (language === 'en' ? iso : iso.split('-').reverse().join('.'));

  const overview = [];
  const first = docs[0]?.pages[0];
  if (caseInfo.reference) {
    const home = docs
      .flatMap(d =>
        d.pages.map(p => ({ d, p, u: p.open.find(u => u.text.includes(caseInfo.reference)) }))
      )
      .find(x => x.u);
    if (home)
      overview.push({
        text: t.reference(caseInfo.reference),
        sources: [
          {
            docId: home.d.id,
            page: home.p.page,
            quote: home.u.text,
            spans: [[home.u.start, home.u.end]]
          }
        ]
      });
  }
  const matter = events.filter(e => e.date.length === 10);
  if (first && matter.length > 1) {
    const a = matter[0];
    const b = matter[matter.length - 1];
    overview.push({
      text: t.period(show(a.date), show(b.date)),
      sources: [a.sources[0], b.sources[0]]
    });
  }

  const people = entities
    .filter(e => e.roles)
    .map(e => ({
      text: t.role(e.value, [
        ...new Set(e.roles.map(r => t.roleAt(r.role, docs.find(d => d.id === r.docId).title)))
      ]),
      sources: e.roles.map(r => {
        const d = docs.find(x => x.id === r.docId);
        const { page, units: u } = d.roleAt;
        return {
          docId: d.id,
          page,
          quote: u.map(x => x.text).join(' '),
          spans: u.map(x => [x.start, x.end])
        };
      })
    }));
  people.push(...pick(s => s.kind === 'person'));

  const open = statements.filter(s => s.kind === 'task').map(line);
  const startLines = pick((s, d) => d === start);
  const evidence = pick(s => s.kind === 'finding');
  const course = pick(() => true);

  const sections = [
    ['overview', overview],
    ['people', people],
    ['start', startLines],
    ['course', course],
    ['evidence', evidence],
    [
      'conflicts',
      contradictions.map(c => ({
        text: c.text,
        sources: c.sides.map(s => s.source),
        conflict: c.id
      }))
    ],
    ['open', open],
    ['conclusion', []],
    [
      'documents',
      docs.map(d => ({
        text: [d.title, d.type, d.date && show(d.date)].filter(Boolean).join(', '),
        sources: [
          {
            docId: d.id,
            page: d.pages[0].page,
            quote: d.pages[0].open[0]?.text || d.title,
            spans: []
          }
        ],
        list: true
      }))
    ]
  ];
  let n = 0;
  return {
    draft: true,
    sections: sections.map(([id, sentences]) => ({
      id,
      title: t.sections[id],
      ...(id === 'conclusion' && { human: true }),
      sentences: sentences.map(s => ({ id: 'R' + String(++n).padStart(3, '0'), ...s }))
    }))
  };
}
