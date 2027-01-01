// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The parts of the investigation workspace that need no screen: human decisions, grouping, places on
 * a page. Nothing here weighs, ranks or rates what a file says.
 */

/** @returns {object} a review in which no person has decided anything yet */
export const emptyReview = () => ({
  sentences: {},
  added: [],
  conflicts: {},
  conclusion: { text: '' },
  checkedAt: null
});

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** A stored review may be older or incomplete: fills what is missing. */
export const withDefaults = review => ({
  ...emptyReview(),
  ...(isObject(review) ? review : {}),
  sentences: isObject(review?.sentences) ? review.sentences : {},
  added: Array.isArray(review?.added) ? review.added : [],
  conflicts: isObject(review?.conflicts) ? review.conflicts : {},
  conclusion: { text: '', ...(isObject(review?.conclusion) ? review.conclusion : {}) }
});

const without = (object, key) =>
  Object.fromEntries(Object.entries(object).filter(([k]) => k !== key));

/** Every sentence the system wrote. */
export const systemSentences = result =>
  (result?.report?.sections || []).filter(s => !s.human).flatMap(s => s.sentences || []);

/**
 * What a person decided about a sentence. A conflict that a person marked as none takes its sentence
 * out of the report, unless the sentence itself was decided on.
 *
 * @returns {'kept'|'edited'|'removed'|null}
 */
export function sentenceState(sentence, review) {
  const own = review.sentences[sentence.id]?.state;
  if (own) return own;
  return sentence.conflict && review.conflicts[sentence.conflict]?.state === 'notAConflict'
    ? 'removed'
    : null;
}

export function reviewProgress(result, review) {
  const all = systemSentences(result);
  return { done: all.filter(s => sentenceState(s, review)).length, total: all.length };
}

/**
 * @param {object} review
 * @param {{ type: 'sentence'|'add'|'editAdded'|'removeAdded'|'restoreAdded'|'conflict'|'conclusion' }} action
 * @param {object} result - the system's result, needed to know when everything is checked
 * @param {() => string} [now]
 * @returns {object} the next review
 */
export function reviewReducer(review, action, result, now = () => new Date().toISOString()) {
  const r = withDefaults(review);
  const next = change(r, action);
  if (next === r) return r;
  const { done, total } = reviewProgress(result, next);
  return { ...next, checkedAt: total > 0 && done === total ? r.checkedAt || now() : null };
}

function change(r, action) {
  switch (action.type) {
    case 'sentence': {
      if (!action.state) return { ...r, sentences: without(r.sentences, action.id) };
      const text = action.text?.trim();
      if (action.state === 'edited' && !text) return r;
      const entry = action.state === 'edited' ? { state: 'edited', text } : { state: action.state };
      return { ...r, sentences: { ...r.sentences, [action.id]: entry } };
    }
    case 'add': {
      const text = action.text?.trim();
      if (!text) return r;
      const { id, sectionId, afterId = null } = action;
      return { ...r, added: [...r.added, { id, sectionId, afterId, text, author: 'human' }] };
    }
    case 'editAdded': {
      const text = action.text?.trim();
      if (!text) return r;
      return { ...r, added: r.added.map(a => (a.id === action.id ? { ...a, text } : a)) };
    }
    case 'removeAdded': {
      const gone = r.added.find(a => a.id === action.id);
      if (!gone) return r;
      // A sentence that stood after the removed one moves up to the place the removed one had.
      return {
        ...r,
        added: r.added
          .filter(a => a.id !== action.id)
          .map(a => (a.afterId === action.id ? { ...a, afterId: gone.afterId } : a))
      };
    }
    case 'restoreAdded': {
      const { line, index, followers } = action.removed;
      if (r.added.some(a => a.id === line.id)) return r;
      const added = r.added.map(a =>
        followers.includes(a.id) && a.afterId === line.afterId ? { ...a, afterId: line.id } : a
      );
      return { ...r, added: added.toSpliced(index, 0, line) };
    }
    case 'conflict': {
      // What a person typed stays when they change or take back the decision; it is in the report
      // only while the conflict is explained.
      const note = action.note ?? r.conflicts[action.id]?.note;
      const { state = null } = action;
      if (!state && !note) return { ...r, conflicts: without(r.conflicts, action.id) };
      return {
        ...r,
        conflicts: { ...r.conflicts, [action.id]: { state, ...(note && { note }) } }
      };
    }
    case 'conclusion': {
      const conclusion = { ...r.conclusion, ...action.value };
      if (!conclusion.decision) delete conclusion.decision;
      return { ...r, conclusion };
    }
    default:
      return r;
  }
}

/** What `restoreAdded` needs to put a person's own sentence back where it stood. */
export const removedLine = ({ added }, id) => ({
  line: added.find(a => a.id === id),
  index: added.findIndex(a => a.id === id),
  followers: added.filter(a => a.afterId === id).map(a => a.id)
});

/** The sentences of a section in reading order, those of the system and those of people. */
export function sectionLines(section, review) {
  const own = review.added.filter(line => line.sectionId === section.id);
  const behind = new Map();
  for (const line of own) {
    const anchor = line.afterId ?? null;
    if (!behind.has(anchor)) behind.set(anchor, []);
    behind.get(anchor).push(line);
  }
  const placed = new Set();
  // Without recursion: a person may write thousands of sentences, each behind the last one.
  const after = anchor => {
    const found = [];
    const open = [...(behind.get(anchor) || [])].reverse();
    while (open.length) {
      const line = open.pop();
      if (placed.has(line.id)) continue;
      placed.add(line.id);
      found.push({ ...line, human: true });
      open.push(...[...(behind.get(line.id) || [])].reverse());
    }
    return found;
  };
  const lines = (section.sentences || []).flatMap(s => [s, ...after(s.id)]);
  const atEnd = after(null);
  // Written after a sentence that a newer result no longer has: never lose what a person wrote.
  return [
    ...lines,
    ...atEnd,
    ...own.filter(a => !placed.has(a.id)).map(a => ({ ...a, human: true }))
  ];
}

/** A document title cut at a word, short enough to stand behind a sentence. */
export function shortName(title = '', max = 30) {
  if (title.length <= max) return title;
  const cut = title.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return cut.slice(0, space > max / 2 ? space : max).replace(/[\s,;:–-]+$/, '') + '…';
}

/** Where the quote stands in the page text, if the result does not say it. */
export function findQuote(text, quote) {
  const parts = String(quote || '')
    .split('[...]')
    .map(part => part.trim())
    .filter(Boolean);
  const letters = word =>
    [...word].map(ch => ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(?:-\\s*\\n\\s*)?');
  return parts.flatMap(part => {
    const pattern = part.split(/\s+/).map(letters).join('\\s+');
    const found = new RegExp(pattern, 'u').exec(text);
    return found ? [[found.index, found.index + found[0].length]] : [];
  });
}

/**
 * Cuts a page into plain, cited and masked pieces. Masked pieces do not carry their text.
 *
 * @param {string} text
 * @param {Array<[number, number]>} cited
 * @param {Array<[number, number]>} [masked]
 * @returns {Array<{ kind: 'text'|'cited'|'masked', text: string }>}
 */
export function pageSegments(text, cited, masked = []) {
  const clean = ranges =>
    ranges.map(([a, b]) => [Math.max(0, a), Math.min(text.length, b)]).filter(([a, b]) => b > a);
  const marks = clean(cited);
  const hidden = clean(masked);
  const cuts = [...new Set([0, text.length, ...marks.flat(), ...hidden.flat()])].sort(
    (a, b) => a - b
  );
  const inside = (ranges, a) => ranges.some(([from, to]) => a >= from && a < to);
  const out = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const [a, b] = [cuts[i], cuts[i + 1]];
    const kind = inside(hidden, a) ? 'masked' : inside(marks, a) ? 'cited' : 'text';
    const piece = kind === 'masked' ? '' : text.slice(a, b);
    const last = out[out.length - 1];
    // Neighbouring lines of one citation read as one mark.
    if (last?.kind === kind) last.text += piece;
    else if (
      kind === 'cited' &&
      last?.kind === 'text' &&
      !last.text.trim() &&
      out.at(-2)?.kind === 'cited'
    ) {
      out.pop();
      out[out.length - 1].text += last.text + piece;
    } else out.push({ kind, text: piece });
  }
  return out;
}

/** The spans of a source, or the place of its quote on the page. */
export const citedSpans = (source, text) =>
  source?.spans?.length ? source.spans : findQuote(text, source?.quote);

const overlaps = (a, b) =>
  a.docId === b.docId &&
  a.page === b.page &&
  (a.spans?.length && b.spans?.length
    ? a.spans.some(([s, e]) => b.spans.some(([s2, e2]) => s < e2 && s2 < e))
    : a.quote === b.quote);

/** Which conflicts cite the same lines as an event. */
export const conflictsOfEvent = (event, contradictions = []) =>
  contradictions.filter(c =>
    c.sides.some(side => event.sources.some(source => overlaps(source, side.source)))
  );

const fold = value =>
  String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '');

const eventText = event =>
  [
    event.text,
    event.place,
    ...(event.accounts || []).map(a => a.text),
    ...event.sources.map(s => s.quote)
  ]
    .filter(Boolean)
    .join(' ');

/** Words, with a compound name such as Müller-Schmidt as one. */
const WORDS = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;

/** Whether a text has a name as a word of its own, also with an 's: "Reed" in "Reed's car". */
const hasName = (text, name) =>
  (text.match(WORDS) || []).some(word => word === name || word.replace(/['’]s$/, '') === name);

/** @param {{ kind?: string, person?: string, query?: string }} filter */
export function filterEvents(events, { kind, person, query }) {
  const surname = person ? fold(person).split(/\s+/).pop() : '';
  const wanted = fold(query).split(/\s+/).filter(Boolean);
  return events.filter(event => {
    if (kind && event.kind !== kind) return false;
    if (!surname && !wanted.length) return true;
    const text = fold(eventText(event));
    if (surname && !hasName(text, surname)) return false;
    return wanted.every(word => text.includes(word));
  });
}

/** Groups events by their date as given, in order of time. A month or a year is a group of its own. */
export function groupByDay(events, contradictions = []) {
  const days = new Map();
  for (const event of events) {
    const conflicts = conflictsOfEvent(event, contradictions);
    if (!days.has(event.date))
      days.set(event.date, { date: event.date, events: [], timeConflicts: [] });
    const day = days.get(event.date);
    day.events.push({ ...event, conflicts });
    for (const c of conflicts)
      if (c.kind === 'time' && !day.timeConflicts.includes(c)) day.timeConflicts.push(c);
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** "2025-03-14", "2025-03" or "2025" in the words of the reader's language. */
export function formatDate(iso, language, { weekday = false } = {}) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  if (!m) return String(y);
  const locale = language?.startsWith('de') ? 'de-DE' : 'en-GB';
  const options = d
    ? weekday
      ? { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }
      : { day: '2-digit', month: '2-digit', year: 'numeric' }
    : { month: 'long', year: 'numeric' };
  const date = new Date(Date.UTC(y, m - 1, d || 1));
  return Number.isNaN(date.getTime())
    ? iso
    : new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(date);
}
