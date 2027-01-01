// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { cleanLink, formLinks, plainName, sameNames } from './links.js';
import { marginLines, plainLine, repeatedLines, splitUnits, squash } from './units.js';
import {
  dateIsIn,
  findDates,
  hasDate,
  isRealDate,
  namesDay,
  weekdayOf,
  weekdaysIn
} from './dates.js';
import { checkSentence, isDenial, protectedInPages } from './checks.js';
import * as P from './prompts.js';
import { buildReport, texts } from './report.js';

/**
 * Builds a case workspace from the pages of a file: timeline, conflicting statements, links and a
 * draft report. Every sentence points at lines of a page; one that its lines do not carry is written
 * again or replaced by the quote.
 *
 * @param {object} args
 * @param {{ caseId: string, title: string, reference?: string, language?: string }} args.caseInfo
 * @param {Array<{ id: string, title: string, pages: Array<{ page: number, text: string }> }>} args.documents
 * @param {(request: { messages: object[], schema: object, maxTokens: number, step: string }) => Promise<object>} args.complete
 * @param {(texts: string[]) => Promise<number[][]>} [args.embed]
 * @param {(request: object) => Promise<object>} [args.recheck] - A larger model that has the last word on what counts as a conflict
 * @param {number} [args.concurrency]
 * @param {(progress: { step: string, done: number, total: number }) => void} [args.onProgress]
 */
export async function buildWorkspace({
  caseInfo,
  documents,
  complete,
  recheck,
  embed,
  concurrency = 1,
  onProgress = () => {}
}) {
  const language = caseInfo.language || 'de';
  const system = P.SYSTEM(language);
  const dropped = [];
  const ask = (step, content, { task, schema }, maxTokens = 2500, call = complete) =>
    call({
      step,
      schema,
      maxTokens,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: content ? content + '\n\n---\n' + task : task }
      ]
    });

  const say = texts(language);
  const docs = documents.map(d => prepareDocument(d));
  const pageTotal = docs.reduce((n, d) => n + d.pages.length, 0);

  // 1. What kind of document is it
  await pool(docs, concurrency, async (doc, i) => {
    const first = doc.pages[0];
    const header = await ask(
      'header',
      P.pageBlock({ doc, page: first.page, units: first.open }),
      P.HEADER,
      300
    );
    Object.assign(doc, groundedHeader(header, doc));
    if (doc.person?.includes(','))
      doc.person = doc.person
        .split(',')
        .reverse()
        .map(x => x.trim())
        .join(' ');
    onProgress({ step: 'documents', done: i + 1, total: docs.length });
  });

  // 2. Read every page
  const pages = docs.flatMap(doc =>
    doc.pages.map((page, i) => ({ doc, page, previous: doc.pages[i - 1] }))
  );
  let read = 0;
  const statements = [];
  const links = [];
  await pool(pages, concurrency, async ({ doc, page, previous }) => {
    const block = P.pageBlock({
      doc,
      page: page.page,
      units: page.open,
      previous: previous?.open.slice(-4)
    });
    const byNumber = new Map(page.open.map(u => [u.n, u]));
    const take = raw => normaliseStatement(raw, { doc, page, byNumber });

    const first = await ask('statements', block, P.STATEMENTS, 4000);
    let own = (first.statements || []).map(take).filter(Boolean);

    // What the first reading left out: lines with a date that has no entry, and lines without any.
    const covered = new Set(own.filter(s => s.date).flatMap(s => s.units));
    const noted = new Set(own.flatMap(s => s.units));
    let missing = page.open.filter(
      u =>
        (!covered.has(u.n) && hasDate(u.text) && !onlyBirthDate(u.text)) ||
        (!noted.has(u.n) && saysSomething(u.text))
    );
    // A small model ends a long list early: a few lines at a time, and once more what got no answer.
    const calendar = missing.length ? calendarOf(doc, page, language) : [];
    for (let round = 0; round < 2 && missing.length; round++) {
      const answered = new Set();
      for (let i = 0; i < missing.length; i += LINES_AT_ONCE) {
        const part = missing.slice(i, i + LINES_AT_ONCE);
        const more = await ask('dates', block, P.missingLines(part, calendar), 1500);
        for (const line of more.lines || []) {
          if (!part.some(u => u.n === line.n)) continue;
          answered.add(line.n);
          const s = take({ ...line, u: [...(line.u || []), line.n] });
          const known = o => o.date === s.date && o.text === s.text;
          if (s && (s.date || !noted.has(line.n)) && !own.some(known)) own.push(s);
        }
      }
      missing = missing.filter(u => !answered.has(u.n));
    }
    own = own.map(s => ({
      ...s,
      date: s.date || saidDate(s, doc, page),
      text: attributed(s, doc, say)
    }));
    // A sentence that fails the check is corrected and checked once more; then only the quote remains.
    let unchecked = own;
    for (let round = 0; round < 2 && unchecked.length; round++) {
      const batches = [];
      for (let i = 0; i < unchecked.length; i += 15) batches.push(unchecked.slice(i, i + 15));
      const failed = [];
      for (const batch of batches) {
        const { checks = [] } = await ask(
          'support',
          block,
          P.support(batch.map(s => ({ s: s.text, u: s.units, d: s.date }))),
          2000
        );
        batch.forEach((s, i) => {
          const c = checks.find(({ n }) => n === i + 1);
          if (c?.ok) return;
          const corrected = c?.c?.trim();
          // A sentence without an answer counts as not checked.
          if (round === 1 || (c && (!corrected || corrected === s.text))) {
            s.unsupported = true;
          } else {
            if (corrected) s.text = attributed({ ...s, text: corrected }, doc, say);
            failed.push(s);
          }
        });
      }
      unchecked = failed;
    }
    own.push(...datedLines(own, doc, page));
    const found = await ask('links', block, P.LINKS, 1500);
    for (const l of found.links || []) {
      const units = [...new Set(l.u)].filter(n => byNumber.has(n));
      const quote = units.map(n => byNumber.get(n).text).join(' ');
      const inText = v => carries(quote + '\n' + docContext(doc), v);
      if (!units.length || !inText(l.a) || !inText(l.b) || squash(l.a) === squash(l.b)) continue;
      const link = cleanLink(
        {
          a: { type: l.at, value: l.a },
          b: { type: l.bt, value: l.b },
          relation: l.r.trim(),
          sources: [sourceOf(doc, page, units)]
        },
        page.open.map(u => u.text).join('\n')
      );
      if (link) links.push(link);
    }
    for (const { units, ...link } of formLinks(page.open, doc.person))
      links.push({ ...link, sources: [sourceOf(doc, page, units)] });
    statements.push(...own);
    onProgress({ step: 'pages', done: ++read, total: pageTotal });
  });

  // 3. Checks without a model, with the names of the whole case
  const names = [
    ...new Set([
      ...links
        .flatMap(l => [l.a, l.b])
        .filter(x => x.type === 'person')
        .map(x => x.value),
      ...docs.map(d => d.person).filter(Boolean)
    ])
  ];
  const order = new Map(docs.map((d, i) => [d.id, i]));
  statements.sort(
    (a, b) => order.get(a.docId) - order.get(b.docId) || a.page - b.page || a.units[0] - b.units[0]
  );
  statements.forEach((s, i) => {
    s.id = 'S' + String(i + 1).padStart(4, '0');
    const doc = docs[order.get(s.docId)];
    const problems = checkSentence({
      sentence: s.text,
      sourceText: s.source.quote,
      contextText: docContext(doc),
      date: s.date,
      names
    });
    if (s.asIs) problems.push('no sentence written');
    delete s.asIs;
    if (s.unsupported) problems.push('not supported');
    delete s.unsupported;
    if (s.date && !dateFits(s, doc)) {
      dropped.push({ text: s.date + ': ' + s.text, reason: 'date not found in the source' });
      s.date = null;
    }
    if (problems.length) {
      dropped.push({ text: s.text, reason: problems.join(', '), source: s.source });
      s.text = say.quoted(doc, s.page, s.source.quote);
      s.verbatim = true;
      // Nobody checked how a quoted line goes with its date, so the line must name the day itself.
      if (s.date && !namesDay(s.date, s.source.quote)) s.date = null;
    }
  });

  // 4. Timeline
  const events = await buildEvents(statements, { ask, docs, order, concurrency, say });
  onProgress({ step: 'timeline', done: 1, total: 1 });

  // 5. Conflicting statements
  const contradictions = await findConflicts({
    statements,
    names,
    docs,
    order,
    ask,
    recheck,
    embed,
    concurrency,
    onProgress,
    language
  });

  // 6. Draft report: a choice among checked sentences, no new text
  const chosen = new Map();
  await pool(docs, concurrency, async doc => {
    const own = statements.filter(s => s.docId === doc.id && !s.verbatim);
    const max = Math.max(4, Math.min(14, doc.pages.length * 5));
    if (own.length <= max) return void chosen.set(doc.id, own);
    // A long document in rounds: a choice in each part, then among what was chosen.
    let left = own;
    while (left.length > max) {
      const parts = [];
      for (let i = 0; i < left.length; i += NOTES_AT_ONCE)
        parts.push(left.slice(i, i + NOTES_AT_ONCE));
      const picked = [];
      for (const part of parts) {
        const notes = part.map(s => s.text);
        const { numbers = [] } = await ask('report', '', P.coreFacts(doc, notes, max), 200);
        const lines = [...new Set(numbers)].map(n => part[n - 1]).filter(Boolean);
        picked.push(...lines.slice(0, max));
      }
      left = picked;
      if (parts.length === 1) break;
    }
    chosen.set(doc.id, left);
  });
  const namedLinks = sameNames(links, docs);
  const entities = buildEntities(namedLinks, docs);
  const mergedLinks = mergeLinks(namedLinks);
  const report = buildReport({
    caseInfo,
    docs,
    statements,
    chosen,
    events,
    contradictions,
    entities,
    language
  });
  onProgress({ step: 'report', done: 1, total: 1 });

  return {
    caseId: caseInfo.caseId,
    documents: docs.map(d => ({
      id: d.id,
      title: d.title,
      type: d.type,
      date: d.date,
      author: d.author,
      person: d.person,
      role: d.role,
      status: d.status,
      pages: d.pages.length
    })),
    statements: statements.map(({ units, ...s }) => ({ ...s, units })),
    events,
    contradictions,
    entities,
    links: mergedLinks,
    report,
    dropped,
    protectedPassages: docs.flatMap(d =>
      d.pages.flatMap(p =>
        p.hidden.map(u => ({ docId: d.id, page: p.page, spans: [[u.start, u.end]] }))
      )
    )
  };
}

async function pool(items, size, work) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        await work(items[i], i);
      }
    })
  );
}

function prepareDocument(d) {
  const repeated = repeatedLines(d.pages);
  const isMargin = marginLines(d.pages);
  const unitsOf = d.pages.map(p => splitUnits(p.text));
  const lineOf = (u, page) => d.pages[page].text.slice(u.start, u.end);
  // Parts of a long page bring the marked passages of the whole document with them.
  const secret = d.pages.some(p => p.protected)
    ? new Set()
    : protectedInPages(unitsOf, (u, page) => isMargin(lineOf(u, page)));
  return {
    id: d.id,
    title: d.title,
    pages: d.pages.map((p, index) => {
      const units = unitsOf[index];
      const hidden = [];
      const open = [];
      for (const [start, end] of p.protected || [])
        for (const u of units) if (u.start < end && u.end > start) secret.add(u);
      for (const u of units) {
        if (secret.has(u)) hidden.push(u);
        else if (d.pages.length < 3 || !repeated.has(plainLine(lineOf(u, index)))) open.push(u);
      }
      return { page: p.page, units, open, hidden };
    })
  };
}

/** Among how many sentences of a document one question chooses. At least twice what it may choose. */
const NOTES_AT_ONCE = 100;

/** How many left out lines are asked for in one question. */
const LINES_AT_ONCE = 8;

const isQuestion = text => /^(?:F|Frage|Q)\s*:/i.test(text) || /\?["“»]?$/.test(text);

/** Not a question, a label or a rest of a line. */
const saysSomething = text => !isQuestion(text) && text.length >= 12 && /\p{L}{3}/u.test(text);

/** What the header says about a document is only used if the document says it. */
function groundedHeader(header, doc) {
  const text = doc.pages.flatMap(p => p.open.map(u => u.text)).join('\n');
  const said = value => (value && carries(text, value) ? value : null);
  const { type, date, author, person, role, status } = header;
  const heard = said(person);
  const roleAt = heard && role ? placeOfRole(doc, heard, role) : null;
  return {
    type,
    status,
    author: said(author),
    person: heard,
    role: roleAt && role,
    roleAt,
    date: date && isRealDate(date) && dateIsIn(date, text) ? date : null
  };
}

/** How many units may lie between a name and the role: the lines of a form. */
const ROLE_REACH = 3;

/**
 * Where a document gives the person the role: the closest units that name the two. A role that stands
 * somewhere else in the document may be that of another person.
 */
export function placeOfRole(doc, person, role) {
  const surname = person.includes(',') ? person.split(',')[0] : person.trim().split(/\s+/).pop();
  let best = null;
  for (const { page, open } of doc.pages) {
    const named = open.filter(u => carries(u.text, surname));
    const given = open.filter(u => carries(u.text, role));
    for (const a of named)
      for (const b of given) {
        const distance = Math.abs(a.n - b.n);
        if (distance <= ROLE_REACH && distance < (best?.distance ?? Infinity))
          best = { distance, page, units: a === b ? [a] : [a, b].sort((x, y) => x.n - y.n) };
      }
  }
  return best;
}

/** Whether the text holds the value: whole, or all its longer words. */
function carries(text, value) {
  const t = squash(text);
  if (squash(value) && t.includes(squash(value))) return true;
  const parts = String(value).match(/[\p{L}\p{N}]{3,}/gu) || [];
  return parts.length > 0 && parts.every(p => t.includes(squash(p)));
}

const docContext = doc =>
  [
    doc.title,
    doc.type,
    doc.author,
    doc.person,
    doc.role,
    doc.date,
    doc.pages[0].open
      .slice(0, 14)
      .map(u => u.text)
      .join('\n')
  ]
    .filter(Boolean)
    .join('\n');

const onlyBirthDate = text =>
  /\b(geb\.|geboren|born|Geburtsdatum)/i.test(text) && findDates(text).length === 1;

function sourceOf(doc, page, numbers) {
  const units = numbers
    .map(n => page.open.find(u => u.n === n))
    .filter(Boolean)
    .sort((a, b) => a.n - b.n);
  return {
    docId: doc.id,
    page: page.page,
    quote: units
      .map((u, i) => (i && units[i - 1].n + 1 !== u.n ? '[...] ' : '') + u.text)
      .join(' '),
    spans: units.map(u => [u.start, u.end])
  };
}

function normaliseStatement(raw, { doc, page, byNumber }) {
  const units = [...new Set(raw.u)]
    .filter(n => byNumber.has(n))
    .sort((a, b) => a - b)
    .slice(0, 6);
  // A question alone says nothing; a short answer says nothing without its question.
  if (units.length && units.every(n => isQuestion(byNumber.get(n).text))) return null;
  const before = byNumber.get(units[0] - 1);
  if (
    before &&
    isQuestion(before.text) &&
    units.map(n => byNumber.get(n).text).join(' ').length < 40
  )
    units.unshift(before.n);
  const text = String(raw.s || '').trim();
  if (!units.length || text.length < 8) return null;
  const none = v =>
    v && !/^(null|none|unbekannt|unknown|-)$/i.test(v.trim()) ? v.trim() : undefined;
  const source = sourceOf(doc, page, units);
  const date = none(raw.d);
  const time = none(raw.t);
  const place = none(raw.p);
  return {
    docId: doc.id,
    docTitle: doc.title,
    page: page.page,
    units,
    text,
    date: date && isRealDate(date) ? date : null,
    ...(time &&
      source.quote.includes(time.replace(/\s*(Uhr|gegen|um|ca\.?)\s*/gi, '')) && { time }),
    ...(place && carries(source.quote, place) && { place }),
    kind: P.KINDS.includes(raw.k) ? raw.k : 'statement',
    source
  };
}

const REPORTED =
  /(?<!\p{L})(laut|gibt\p{L}* .*an(?!\p{L})|gab .*an(?!\p{L})|sagt\p{L}*|erklärt\p{L}*|behauptet\p{L}*|schildert\p{L}*|zufolge|nach (?:den )?angaben|berichtet\p{L}*|bestreitet|verneint|räumt|erinnert|will|according|sa(?:ys|id)|state[sd]|claim(?:s|ed)|den(?:ies|ied)|report(?:s|ed))(?!\p{L})/iu;

/** What one person told the office is always shown as this person's account. */
function attributed(s, doc, say) {
  if (!doc.person || !['event', 'statement'].includes(s.kind) || REPORTED.test(s.text))
    return s.text;
  return say.accountOf(doc.person, s.text);
}

/** A date is kept if the lines say it, or if they hold a short or relative date or a weekday it can come from. */
function dateFits(s, doc) {
  const quote = s.source.quote;
  if (dateIsIn(s.date, quote)) return true;
  const [, month, day] = s.date.split('-').map(Number);
  const said = findDates(quote);
  if (
    said.some(f => !f.relative && !f.year && f.month === month && (!day || !f.day || f.day === day))
  )
    return true;
  const weekdays = weekdaysIn(quote);
  if (weekdays.length) return weekdays.includes(weekdayOf(s.date));
  if (said.some(f => f.relative)) return true;
  if (/\b(?:am|vom) \d{1,2}\.(?!\d)/iu.test(quote)) return true;
  // A step the document itself records happened on the day of the document.
  return Boolean(doc.date) && s.date === doc.date && s.kind === 'measure';
}

const DAY_NAMES = {
  de: ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
};
const fullDate = (f, doc) => {
  if (!f.day || !f.month) return null;
  const on = year =>
    [year, String(f.month).padStart(2, '0'), String(f.day).padStart(2, '0')].join('-');
  if (f.year) return on(f.year);
  if (!doc.date) return null;
  // A day without a year lies before the document, which may be of January.
  const year = Number(doc.date.slice(0, 4));
  return doc.date.length === 10 && on(year) > doc.date ? on(year - 1) : on(year);
};

const DAYS_LATER = [
  [
    /\b(?:am folgetag|am (?:nächsten|darauffolgenden|folgenden) tag|tags darauf|einen tag später|the (?:next|following) day)\b/i,
    1
  ],
  [/\b(?:zwei|2|two) (?:tage|days) (?:später|danach|later)\b/i, 2],
  [/\b(?:drei|3|three) (?:tage|days) (?:später|danach|later)\b/i, 3],
  [/\b(?:vier|4|four) (?:tage|days) (?:später|danach|later)\b/i, 4],
  [/\b(?:fünf|5|five) (?:tage|days) (?:später|danach|later)\b/i, 5],
  [/\b(?:eine woche (?:später|danach)|a week later|one week later)\b/i, 7]
];

/**
 * The day of a sentence that was written down without one, where its lines leave no choice: "am 21.03."
 * or, right after a line with one date, "zwei Tage später".
 */
export function saidDate(s, doc, page) {
  if (['task', 'person'].includes(s.kind)) return null;
  const quote = s.source.quote;
  const dates = findDates(quote).filter(f => !f.relative);
  if (dates.length === 1) {
    const before = quote.slice(0, dates[0].index);
    const isDayOfEvent = /\b(?:am|on)\s+(?:\p{L}+,?\s+(?:dem|den|the)\s+)?$/iu.test(before);
    return isDayOfEvent ? fullDate(dates[0], doc) : null;
  }
  const later = DAYS_LATER.find(([pattern]) => pattern.test(quote))?.[1];
  if (dates.length || !later) return null;
  const at = page.open.findIndex(u => u.n === s.units[0]);
  for (const unit of page.open.slice(Math.max(0, at - 2), Math.max(0, at)).reverse()) {
    const named = findDates(unit.text).filter(f => !f.relative);
    if (!named.length) continue;
    const day = named.length === 1 && fullDate(named[0], doc);
    return day ? new Date(Date.parse(day) + later * 86_400_000).toISOString().slice(0, 10) : null;
  }
  return null;
}

/** Dates a document names up to a page, with their weekday, to work out "on Saturday morning". */
function calendarOf(doc, page, language) {
  const dates = doc.pages
    .slice(0, doc.pages.indexOf(page) + 1)
    .flatMap(p =>
      p.open
        .filter(u => !onlyBirthDate(u.text))
        .flatMap(u => findDates(u.text).map(f => fullDate(f, doc)))
    );
  if (doc.date?.length === 10) dates.push(doc.date);
  const names = DAY_NAMES[language] || DAY_NAMES.de;
  return [...new Set(dates.filter(Boolean))].slice(-12).map(d => `${names[weekdayOf(d)]} ${d}`);
}

const NOT_AN_EVENT =
  /\b(geb\.|geboren|geburtsdatum|born|stand|fassung|gültig|druck\w*|vordruck|formular|version|gesetz\w*|bgbl|seite \d+ von)\b/i;

/** Lines with a full date that no sentence covers go into the timeline as they stand. */
function datedLines(own, doc, page) {
  const rows = [];
  for (const u of page.open) {
    if (NOT_AN_EVENT.test(u.text) || isQuestion(u.text) || u.text.length < 20) continue;
    const covered = own.filter(s => s.units.includes(u.n));
    for (const date of new Set(
      findDates(u.text)
        .filter(f => f.year)
        .map(f => fullDate(f, doc))
    )) {
      if (!date || date === doc.date || covered.some(s => s.date === date)) continue;
      rows.push({
        docId: doc.id,
        docTitle: doc.title,
        page: page.page,
        units: [u.n],
        text: '',
        date,
        kind: 'statement',
        asIs: true,
        source: sourceOf(doc, page, [u.n])
      });
    }
  }
  return rows;
}

/** The day a document was written is an event of the file: an interview, a report, an order. */
function documentEvent(doc, say) {
  if (doc.date?.length !== 10) return null;
  for (const page of doc.pages) {
    const unit = page.open.find(u => dateIsIn(doc.date, u.text));
    if (unit)
      return {
        date: doc.date,
        text: say.documentOf(doc),
        kind: 'document',
        statement: null,
        sources: [sourceOf(doc, page, [unit.n])],
        accounts: []
      };
  }
  return null;
}

async function buildEvents(statements, { ask, docs, order, concurrency, say }) {
  const dated = statements.filter(
    s => s.date && (s.kind !== 'person' || (s.date.length === 10 && !onlyBirthDate(s.source.quote)))
  );
  const byDate = Map.groupBy(dated, s => s.date);
  const events = docs.map(d => documentEvent(d, say)).filter(Boolean);
  await pool([...byDate], concurrency, async ([date, items]) => {
    let groups = items.map((_, i) => [i + 1]);
    if (items.length > 1) {
      groups = [];
      for (let from = 0; from < items.length; from += 25) {
        const part = items.slice(from, from + 25);
        const seen = new Set();
        const answer =
          part.length > 1
            ? await ask('merge', '', P.sameEvent(date, part), 400)
            : { groups: [[1]] };
        for (const g of answer.groups || []) {
          const own = [...new Set(g)].filter(n => n >= 1 && n <= part.length && !seen.has(n));
          own.forEach(n => seen.add(n));
          if (own.length) groups.push(own.map(n => n + from));
        }
        part.forEach((_, i) => seen.has(i + 1) || groups.push([i + 1 + from]));
      }
    }
    for (const g of groups) {
      const own = g.map(n => items[n - 1]);
      const lead = [...own].sort(
        (a, b) =>
          Boolean(a.verbatim) - Boolean(b.verbatim) ||
          Boolean(b.time) - Boolean(a.time) ||
          Boolean(b.place) - Boolean(a.place) ||
          order.get(a.docId) - order.get(b.docId)
      )[0];
      events.push({
        date,
        ...(lead.time && { time: lead.time }),
        ...(lead.place && { place: lead.place }),
        text: lead.text,
        kind: lead.kind,
        statement: lead.id,
        sources: [lead, ...own.filter(s => s !== lead)].map(s => s.source),
        accounts: own.filter(s => s !== lead).map(s => ({ text: s.text, source: s.source }))
      });
    }
  });
  const clock = e =>
    (e.time?.match(/(\d{1,2})[:.](\d{2})/) || e.time?.match(/(\d{1,2})()/) || [])
      .slice(1, 3)
      .map(x => x.padStart(2, '0'))
      .join(':') || '99';
  events.sort((a, b) => a.date.localeCompare(b.date) || clock(a).localeCompare(clock(b)));
  events.forEach((e, i) => (e.id = 'E' + String(i + 1).padStart(3, '0')));
  return events;
}

/** How many statements are shown at once for a denial, and how many such lists it is held against. */
const LIST_LENGTH = 50;
const LISTS_PER_DENIAL = 10;

async function findConflicts({
  statements,
  names,
  docs,
  order,
  ask,
  recheck,
  embed,
  concurrency,
  onProgress,
  language
}) {
  const items = statements.filter(s => s.kind !== 'task' && !(s.verbatim && s.kind === 'person'));
  const docOf = s => docs[order.get(s.docId)];
  const label = s => `${s.text} [${docOf(s).title}, p. ${s.page}${s.date ? ', ' + s.date : ''}]`;

  // The questions of fact each statement answers: two accounts of one thing share the question, not the words.
  const byPage = [...Map.groupBy(items, s => s.docId + ':' + s.page).values()].flatMap(own => {
    const parts = [];
    for (let i = 0; i < own.length; i += 20) parts.push(own.slice(i, i + 20));
    return parts;
  });
  const claims = [];
  let asked = 0;
  await pool(byPage, concurrency, async own => {
    const { questions = [] } = await ask('questions', '', P.questions(own.map(s => s.text)), 1500);
    const usable = questions.filter(({ n, q }) => own[n - 1] && q?.trim());
    for (const { n, q } of usable) claims.push({ s: own[n - 1], q: q.trim() });
    // An unusable answer must not leave a page out of the comparison.
    if (!usable.length) claims.push(...own.map(s => ({ s, q: s.text })));
    onProgress({ step: 'questions', done: ++asked, total: byPage.length });
  });
  const place = new Map(items.map((s, i) => [s, i]));
  claims.sort((a, b) => place.get(a.s) - place.get(b.s) || a.q.localeCompare(b.q));

  const overlap = (a, b) =>
    b === a || (b.docId === a.docId && b.page === a.page && b.units.some(u => a.units.includes(u)));
  const askVectors = embed && claims.length ? await embed(claims.map(c => c.q)) : null;
  const textVectors = embed && items.length ? await embed(items.map(s => s.text)) : null;
  const byQuestion = askVectors
    ? (i, j) => dot(askVectors[i], askVectors[j])
    : lexicalScore(claims.map(c => ({ text: c.q })));
  const byText = textVectors ? (i, j) => dot(textVectors[i], textVectors[j]) : lexicalScore(items);

  const pairs = new Map();
  let done = 0;
  await pool(claims, concurrency, async (claim, i) => {
    const a = claim.s;
    const near = [];
    const addNearest = (list, limit) => {
      let added = 0;
      for (const { s } of list.sort((x, y) => y.w - x.w)) {
        if (added === limit) break;
        if (overlap(a, s) || near.includes(s)) continue;
        near.push(s);
        added++;
      }
    };
    addNearest(
      claims.map((c, j) => ({ s: c.s, w: byQuestion(i, j) })),
      12
    );
    const own = place.get(a);
    addNearest(
      items.map((s, j) => ({ s, w: byText(own, j) })),
      4
    );
    if (near.length) {
      const { numbers = [] } = await ask(
        'candidates',
        '',
        P.conflictCandidates(label(a), claim.q, near.map(label)),
        80
      );
      for (const n of new Set(numbers)) {
        const b = near[n - 1];
        if (!b) continue;
        const pair = place.get(a) < place.get(b) ? [a, b] : [b, a];
        pairs.set(pair[0].id + '|' + pair[1].id, pair);
      }
    }
    onProgress({ step: 'compare', done: ++done, total: claims.length });
  });

  // What contradicts a denial shares neither its words nor its question, so nearness does not find it:
  // each denial is held against the whole file, or in a large file against the closest lists.
  const lists = [];
  for (let i = 0; i < items.length; i += LIST_LENGTH) lists.push(items.slice(i, i + LIST_LENGTH));
  const denials = items.filter(s => isDenial(s.source.quote));
  const listsOf = new Map(
    denials.map(s => {
      const own = place.get(s);
      const closeness = list =>
        Math.max(...list.map(t => (t === s ? -1 : byText(own, place.get(t)))));
      const chosen =
        lists.length > LISTS_PER_DENIAL
          ? lists
              .map(list => ({ list, w: closeness(list) }))
              .sort((x, y) => y.w - x.w)
              .slice(0, LISTS_PER_DENIAL)
              .map(({ list }) => list)
          : lists;
      return [s, new Set(chosen)];
    })
  );
  const held = lists.flatMap(list =>
    denials.filter(s => listsOf.get(s).has(list)).map(s => ({ list, s }))
  );
  let compared = 0;
  await pool(held, concurrency, async ({ list, s }) => {
    const { numbers = [] } = await ask(
      'denials',
      P.statementList(list.map(label)),
      P.againstDenial(label(s)),
      80
    );
    for (const n of new Set(numbers)) {
      const other = list[n - 1];
      if (!other || overlap(s, other)) continue;
      const pair = place.get(s) < place.get(other) ? [s, other] : [other, s];
      pairs.set(pair[0].id + '|' + pair[1].id, pair);
    }
    onProgress({ step: 'denials', done: ++compared, total: held.length });
  });

  const passage = s => {
    const d = docOf(s);
    const units = d.pages.find(p => p.page === s.page).open;
    const at = units.findIndex(u => u.n === s.units[0]);
    const last = units.findIndex(u => u.n === s.units[s.units.length - 1]);
    const around = units
      .slice(Math.max(0, at - 3), last + 3)
      .map(u => u.text)
      .join('\n');
    return `${s.text}\nExact words: "${s.source.quote}"\nLines around them, for understanding only:\n${around}\n(${d.type || ''} "${d.title}"${d.person ? ', person heard: ' + d.person : ''}${d.date ? ', ' + d.date : ''}, p. ${s.page})`;
  };
  // Signs and decimal commas stay: "1,5 kg" is not "15 kg".
  const answer = text => String(text).toLowerCase().replace(/\s+/g, ' ').trim().replace(/\.$/, '');
  const conflict = r =>
    r.both === false &&
    r.question &&
    !/^none\b/i.test(r.question.trim()) &&
    answer(r.a) !== answer(r.b);
  const found = [];
  await pool([...pairs.values()], concurrency, async ([a, b]) => {
    const r = await ask('conflict', '', P.conflictCheck(passage(a), passage(b)), 300);
    if (!conflict(r)) return;
    // The other way round as well: a real conflict does not depend on the order.
    if (!conflict(await ask('conflict', '', P.conflictCheck(passage(b), passage(a)), 300))) return;
    if (recheck) {
      const claim = P.conflictVerdict(r.question, passage(a), passage(b));
      const { verdict } = await ask('verdict', '', claim, 300, recheck);
      if (verdict !== 'contradiction') return;
    }
    const side = s => ({ text: s.text, statement: s.id, source: s.source });
    found.push({
      topic: r.topic,
      kind: r.kind,
      question: r.question,
      ...(r.corrected && { corrected: true }),
      sides: [side(a), side(b)]
    });
  });
  found.sort(
    (x, y) =>
      x.sides[0].statement.localeCompare(y.sides[0].statement) ||
      x.sides[1].statement.localeCompare(y.sides[1].statement)
  );

  // The same conflict found through several statements is shown once, with all its passages.
  const topics = embed && found.length ? await embed(found.map(c => c.question)) : null;
  const alike = topics
    ? (i, j) => dot(topics[i], topics[j]) > 0.75
    : (i, j) => found[i].topic?.toLowerCase() === found[j].topic?.toLowerCase();
  const merged = [];
  const where = side =>
    side.source.docId + ':' + side.source.page + ':' + side.source.spans[0]?.[0];
  found.forEach((c, i) => {
    const keys = c.sides.map(where);
    const twin = merged.find(
      m =>
        m.members.some(j => alike(i, j)) &&
        m.sides.some(s => keys.includes(where(s))) &&
        m.sides.length < 6
    );
    if (!twin) return void merged.push({ ...c, members: [i] });
    twin.members.push(i);
    for (const s of c.sides) if (!twin.sides.some(t => where(t) === where(s))) twin.sides.push(s);
  });
  const say = texts(language);
  // The topic is written by the model: its passages must carry it like any other sentence.
  const topicOf = c => {
    const sourceText = c.sides.map(s => s.source.quote).join('\n');
    const isCarried =
      c.topic?.trim() && !checkSentence({ sentence: c.topic, sourceText, names }).length;
    return isCarried ? c.topic : say.topics[c.kind] || say.topics.other;
  };
  return merged.map(({ members: _members, ...found }, i) => {
    const c = { ...found, topic: topicOf(found) };
    return { id: 'W' + String(i + 1).padStart(2, '0'), ...c, text: say.conflict(c) };
  });
}

const dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);

/** Used when no embedding model is set: shared rare words. */
function lexicalScore(items) {
  const bags = items.map(
    s => new Set((s.text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []).map(w => w.slice(0, 7)))
  );
  const df = new Map();
  for (const bag of bags) for (const w of bag) df.set(w, (df.get(w) || 0) + 1);
  const idf = w => Math.log(1 + items.length / df.get(w));
  return (i, j) => {
    let sum = 0;
    for (const w of bags[i]) if (bags[j].has(w)) sum += idf(w);
    return sum / Math.sqrt(bags[i].size * bags[j].size || 1);
  };
}

function buildEntities(links, docs) {
  const map = new Map();
  const add = (type, value, source) => {
    const key = type + ':' + entityKey(type, value);
    if (!map.has(key)) map.set(key, { type, value, sources: [] });
    const e = map.get(key);
    if (type === 'person' && value.split(/\s+/).length > e.value.split(/\s+/).length)
      e.value = value;
    if (source && !e.sources.some(s => s.docId === source.docId && s.page === source.page))
      e.sources.push(source);
    return e;
  };
  for (const l of links) {
    add(l.a.type, l.a.value, l.sources[0]);
    add(l.b.type, l.b.value, l.sources[0]);
  }
  for (const d of docs)
    if (d.person) {
      const named = d.pages
        .flatMap(p => p.open.map(unit => ({ page: p.page, unit })))
        .find(({ unit }) => carries(unit.text, d.person));
      const e = add('person', plainName(d.person), {
        docId: d.id,
        page: named?.page ?? d.pages[0].page,
        quote: named?.unit.text || d.title,
        spans: named ? [[named.unit.start, named.unit.end]] : []
      });
      // Roles change in the course of a file: keep each with its document.
      if (d.role) (e.roles ||= []).push({ role: d.role, docId: d.id, date: d.date });
    }
  return [...map.values()].map((e, i) => ({ id: 'P' + String(i + 1).padStart(3, '0'), ...e }));
}

const entityKey = (type, value) => {
  if (type !== 'person') return squash(value);
  return squash(
    plainName(value).replace(/\b(Herrn?|Frau|Dr\.?|Prof\.?|Mr\.?|Mrs\.?|Ms\.?)\s+/gi, '')
  );
};

function mergeLinks(links) {
  const map = new Map();
  for (const l of links) {
    const ends = [l.a, l.b].map(x => x.type + ':' + entityKey(x.type, x.value)).sort();
    const key = ends.join('|');
    if (!map.has(key)) map.set(key, { ...l, sources: [...l.sources] });
    else {
      const m = map.get(key);
      const s = l.sources[0];
      if (!m.relation.toLowerCase().includes(l.relation.toLowerCase()) && m.relation.length < 80)
        m.relation += '; ' + l.relation;
      if (!m.sources.some(x => x.docId === s.docId && x.page === s.page)) m.sources.push(s);
    }
  }
  return [...map.values()].map((l, i) => ({ id: 'L' + String(i + 1).padStart(3, '0'), ...l }));
}
