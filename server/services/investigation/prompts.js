// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Prompts and answer schemas. The page always comes first, so that a server can reuse its prefix. */

export const SYSTEM =
  language => `You read the file of an investigation or audit and write down what it says. Rules without exception:
- You only report what the text says. You never judge guilt, credibility, reliability or risk, never guess, never add.
- You say who said it: "Laut Zeugin A ...", "Der Beschuldigte B gibt an ...", "Laut Vermerk vom ...". A suspicion or an accusation stays one: report whose it is.
- People have only the role the procedure gives them. Never call anybody an offender.
- Names, numbers, times, places, plates and account numbers stay exactly as written.
- Write in ${language === 'en' ? 'English' : 'German'}. Answer only with the JSON asked for, on one line, without line breaks or spaces between its parts.`;

export function pageBlock({ doc, page, units, previous }) {
  const head = [
    `Document ${doc.id}: ${doc.title}`,
    doc.type && `Type: ${doc.type}`,
    doc.date && `Date of the document: ${doc.date}`,
    doc.author && `Written by: ${doc.author}`,
    doc.person && `Person heard: ${doc.person}${doc.role ? ' (' + doc.role + ')' : ''}`
  ].filter(Boolean);
  return [
    head.join('\n'),
    previous?.length
      ? `End of the page before (only for understanding):\n${previous.map(u => u.text).join('\n')}`
      : '',
    `Page ${page}, in numbered lines:\n${units.map(u => `[${u.n}] ${u.text}`).join('\n')}`
  ]
    .filter(Boolean)
    .join('\n\n');
}

const str = { type: 'string' };
const nstr = { type: ['string', 'null'] };
const ints = { type: 'array', items: { type: 'integer' } };
const obj = (properties, optional = []) => ({
  type: 'object',
  properties,
  required: Object.keys(properties).filter(key => !optional.includes(key)),
  additionalProperties: false
});
const list = items => ({ type: 'array', items });

export const KINDS = ['event', 'statement', 'finding', 'measure', 'task', 'person'];

export const HEADER = {
  task: `What kind of document is this? Give:
- type: the kind of document in its own words, such as Strafanzeige, Zeugenvernehmung, Beschuldigtenvernehmung, Vermerk, Durchsuchungsbericht, Gutachten, E-Mail, Rechnung, Kontoauswertung, Prüfungsmitteilung, Stellungnahme
- date: the day it was written, YYYY-MM-DD, or null
- author: who wrote it, or null
- person: if the document records what one person told the office (an interview, a complaint), the full name of this person, first name first, else null
- role: the role of this person in the procedure as written (Zeuge, Beschuldigter, Geschädigter, Anzeigende ...), else null
- status: "first report" for a first or unconfirmed report, "confirmed" for a checked finding, "court" for a formal expert opinion or official certificate, else "none"`,
  schema: obj({
    type: str,
    date: nstr,
    author: nstr,
    person: nstr,
    role: nstr,
    status: { type: 'string', enum: ['first report', 'confirmed', 'court', 'none'] }
  })
};

const STATEMENT = obj(
  { u: ints, d: nstr, t: nstr, p: nstr, k: { type: 'string', enum: KINDS }, s: str },
  ['t', 'p']
);

export const STATEMENTS = {
  task: `Write down every fact this page states about the matter or the investigation. One entry per fact:
- u: numbers of the lines that say it, as few as possible
- d: the day it happened, YYYY-MM-DD (YYYY-MM or YYYY if only that is known). Work out "am Folgetag" or a missing year from the lines before and the date of the document. For a night from one day to the next, the first day unless the text says otherwise. null if no date.
- t: time as written; leave out if none
- p: place as written; leave out if none
- k: event (it happened in the matter, also when somebody tells it), statement (somebody's account without its own date), finding (result of an analysis, search or opinion), measure (a step of the investigation: interview, search, seizure, request, order), task (still to be done), person (role, address, relation of a person)
- s: one short sentence that can be understood without the page: who, what, with name instead of "er" or "ich", and who says so if it is somebody's account. For a question and its answer, give the content of the answer; what the interviewer asks or holds against somebody is not a statement of the person heard. For a payment say who paid whom: in an account statement a minus is paid by the account holder to the named party, a plus is received from it.
Every line with a date of something that happened needs an entry with d, also each row of a table. Leave out letterheads, page numbers, legal instructions, birth dates and questions without an answer.`,
  schema: obj({ statements: list(STATEMENT) })
};

/** The second look at a page: `dated` lines have a date without an entry, `others` no entry at all. */
/** Lines the first reading left out. Each needs an answer, so that a short list is seen as such. */
export const missingLines = (units, calendar = []) => ({
  task: `${calendar.length ? `Dates named in this document so far: ${calendar.join(', ')}.\n` : ''}These lines of the page are not written down yet:
${units.map(u => `[${u.n}] ${u.text}`).join('\n')}
Give one answer for each of these ${units.length} lines, in this order, and none for other lines:
- n: the number of the line
- s: what the line says about the matter, also a short answer, a denial or a side remark: one sentence understandable without the page and with its speaker. null if it is only a letterhead, a form label, a page number, a legal instruction, a signature, a greeting or a question
- d: YYYY-MM-DD if the line says that something happened or was done on a date. Work out a weekday or "am Tag danach" from the dates named so far; if that is not certain, null. Also null for birth dates, dates of laws and forms, and dates that only name another document
- k: one of event, statement, finding, measure, task, person
- t: time, p: place, if given
- u: the numbers of all lines that are needed for the sentence`,
  schema: obj({
    lines: list(
      obj(
        {
          n: { type: 'integer' },
          s: nstr,
          d: nstr,
          k: { type: 'string', enum: KINDS },
          t: nstr,
          p: nstr,
          u: ints
        },
        ['t', 'p']
      )
    )
  })
});

export const support = items => ({
  task: `Somebody wrote these sentences from the page. Check each against its lines only:
${items.map((s, i) => `${i + 1}. ${s.d ? '(' + s.d + ') ' : ''}${s.s}  (lines ${s.u.join(', ')})`).join('\n')}
Give for every sentence:
- n: its number
- ok: false if it says anything the lines (with the head of the document) do not say; names the wrong speaker, or gives a question of the interviewer as something the person said; turns around who did, paid, called or told something to whom; leaves out that it is somebody's account, suspicion or impression; turns a denial or a "maybe" into a fact; or if the date in brackets is not the day on which this happened. Else true.
- c: only if ok is false, a corrected sentence that says only what the lines say, else null`,
  schema: obj({ checks: list(obj({ n: { type: 'integer' }, ok: { type: 'boolean' }, c: nstr })) })
});

export const LINK_TYPES = ['person', 'phone', 'account', 'vehicle', 'address', 'company', 'email'];
export const LINKS = {
  task: `Which links between people, phones, accounts, vehicles, addresses, companies and e-mail addresses does this page state? Examples: a person uses a phone number, owns an account, drives a vehicle, works for a company, is married to a person, called a person, paid an account. One entry per link:
- u: numbers of the lines that say it
- a, at: first name or number exactly as written, and its type
- b, bt: second one and its type
- r: the relation in a few words
Only what the page states. No guesses from standing in the same line.`,
  schema: obj({
    links: list(
      obj({
        u: ints,
        a: str,
        at: { type: 'string', enum: LINK_TYPES },
        b: str,
        bt: { type: 'string', enum: LINK_TYPES },
        r: str
      })
    )
  })
};

export const sameEvent = (date, items) => ({
  task: `These notes all carry the date ${date}:
${items.map((s, i) => `${i + 1}. ${s.time ? '(' + s.time + ') ' : ''}${s.text}  [${s.docTitle}]`).join('\n')}
Which notes tell the same event? Give groups of numbers. Every number stands in exactly one group; a note of its own is a group of one. Two different accounts of one event belong together. Different steps, payments or calls stay apart.`,
  schema: obj({ groups: list(ints) })
});

export const questions = items => ({
  task: `Notes from one document of a file:
${items.map((s, i) => `${i + 1}. ${s}`).join('\n')}

Other people and papers in the file may answer the same questions of fact differently. For each note that states a fact about the matter, give the question it answers:
- n: number of the note
- q: a short neutral question that fits every document and does not contain the answer, such as "Wie viele Geräte wurden geliefert?", "Wer hat den Vertrag unterschrieben?", "Wo war A am Abend des 3. Mai?", "Haben A und B miteinander telefoniert?", "Kannte A das Konto?"
Use names, not "er" or "sie". Two entries for a note that answers two questions. Leave out notes about the procedure, forms, addresses and phone numbers.`,
  schema: obj({ questions: list(obj({ n: { type: 'integer' }, q: str })) })
});

export const conflictCandidates = (anchor, question, items) => ({
  task: `Statement A from the file: ${anchor}
${question ? `It answers: ${question}\n` : ''}
Other statements from the same file:
${items.map((s, i) => `${i + 1}. ${s}`).join('\n')}

Which of them speak about the same thing as A but give a different time, place, amount, person, object or order, or deny what A says, or tell of something that cannot have happened if A is right? Give the numbers, or an empty list.`,
  schema: obj({ numbers: ints })
});

/** The statements of the file stand first and stay the same, so that a model server reads them once. */
export const statementList = items =>
  `Statements from one file:\n${items.map((s, i) => `${i + 1}. ${s}`).join('\n')}`;

export const againstDenial = denial => ({
  task: `Somebody in this file says that something did not happen, was not there, was not done or was not known:
${denial}

Which of the numbered statements tell or show that exactly this did happen, was there, was done or was known? This can be another person, the same person later, a paper, an entry in a list or a thing that was found. Leave out statements that say the same as the denial, that speak of something else, or that are only about the same subject. Give the numbers, or an empty list.`,
  schema: obj({ numbers: ints })
});

export const conflictCheck = (a, b) => ({
  task: `Two passages from one file.
A) ${a}

B) ${b}

Compare what they say about the world, not their wording.
- question: the one question of fact that both passages answer, or "none" if they speak about different events, things or persons
- a: what A answers, in one short clause
- b: what B answers, in one short clause
- both: can both answers be exactly true at once? true if the difference is only wording, rounding, "gegen" or "ca." around the other value, net and gross, a part and the whole, pieces and packages, a plan and what happened later, two different days, vehicles, calls, documents or events, or if one only adds detail or does not know. false if they give different values for the same thing, or if one denies what the other says or shows. It does not matter who may be right.
- topic: what it is about, in two to six words
- kind: time, place, amount, person, object, sequence, yes-no or other
- corrected: true if one passage says that it corrects the other`,
  schema: obj({
    question: str,
    a: str,
    b: str,
    both: { type: 'boolean' },
    topic: str,
    kind: {
      type: 'string',
      enum: ['time', 'place', 'amount', 'person', 'object', 'sequence', 'yes-no', 'other']
    },
    corrected: { type: 'boolean' }
  })
});

/** The last word on a conflict, for a model that is better than the one that found it. */
export const conflictVerdict = (question, a, b) => ({
  task: `Somebody claims that two passages of a file contradict each other on: ${question} Check the claim.

A) ${a}

B) ${b}

- aboutA: what exactly does A speak of: which thing, which event, which day, whose act, and what does it say of it? One clause.
- aboutB: the same for B.
- verdict:
  "contradiction": both speak of the same act, delivery, call, amount or state, and they cannot both be right. Usually two people, or a paper and a person, tell the same thing differently;
  "different things or events": an order and a delivery, a delivery and a later stock, two calls, two days, two vehicles;
  "part and whole": one is a part, a share, or the same amount in other units (12 pallets of 2 are 24 pieces);
  "same answer": both say the same;
  "later change": the thing itself changed between two times, such as a stock or an address. A person who tells the same act differently at a later interview contradicts the first account;
  "question or silence": one is only a question, a heading, or does not say it.
It does not matter who is right.`,
  schema: obj({
    aboutA: str,
    aboutB: str,
    verdict: {
      type: 'string',
      enum: [
        'contradiction',
        'different things or events',
        'part and whole',
        'same answer',
        'later change',
        'question or silence'
      ]
    }
  })
});

export const coreFacts = (doc, items, max) => ({
  task: `Notes from "${doc.title}":
${items.map((s, i) => `${i + 1}. ${s}`).join('\n')}

A draft final report has room for at most ${max} of them. Which are needed to understand what happened, what was done and what was found? Facts that speak for a person count as much as facts that speak against. Leave out side matters, repetitions, letterheads, form labels, file numbers, phone numbers and legal instructions. Give the numbers in a readable order.`,
  schema: obj({ numbers: ints })
});
