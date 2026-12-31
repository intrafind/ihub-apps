// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { squash } from './units.js';

/** What a value of a type looks like. The way it is written decides, not the model. */
const PATTERNS = [
  ['email', /^[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}$/i],
  ['account', /^[A-Z]{2}\d{2}(?:\s?[\dA-Z]{2,4}){3,8}$/],
  ['phone', /^\+?\(?\d[\d\s/()-]{5,}\d$/],
  ['vehicle', /^\p{Lu}{1,3}-\p{Lu}{1,2} ?\d{1,4}[EH]?$/u]
];
const COMPANY =
  /(?:^|\s)(?:GmbH|GMBH|mbH|mbB|AG|KG|OHG|GbR|UG|SE|e\. ?K\.|e\. ?V\.|Ltd\.?|LLC|Inc\.?|Corp\.?|S\.A\.)(?:$|[\s,)])/;
/** Types that are only believed when the value looks like it, or at least holds a number. */
const NEEDS_NUMBER = new Set(['phone', 'account', 'vehicle']);

const escaped = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** "Ost, Jan" and "Jan Ost" are one name. */
export const plainName = value => {
  const [, last, first] =
    String(value).match(
      /^(\p{Lu}[\p{L}'’ -]+),\s*(\p{Lu}[\p{L}'’.-]+(?:\s\p{Lu}[\p{L}'’.-]+)*)$/u
    ) || [];
  return last ? `${first} ${last}` : String(value);
};

const TITLE = /^(?:Herrn?|Frau|Dr\.|Prof\.|Mr\.?|Mrs\.?|Ms\.?)$/;

/** A person has a name: words with a capital letter and no numbers. */
const isName = value =>
  value.split(/\s+/).every(word => /^(?:\p{Lu}[\p{L}'’.-]*|von|van|de|der|zu)$/u.test(word));

/** Whether the lines use the value as the name of a field: "Fahrer:", "Unterschrift (Empfänger):". */
const isLabel = (value, text) =>
  new RegExp(`(?:^|\\n|\\s{2,})${escaped(value)}\\s*(?:\\([^)\\n]*\\))?\\s*:`, 'u').test(text);

function cleanEnd({ type, value }, text) {
  const v = value.trim().replace(/[;,.]$/, m => (/e\. ?[KV]\.$/.test(value.trim()) ? m : ''));
  const written = PATTERNS.find(([, pattern]) => pattern.test(v));
  if (written) return { type: written[0], value: v };
  if (isLabel(v, text)) return null;
  if (COMPANY.test(v)) return { type: 'company', value: v };
  if (type === 'email' || (NEEDS_NUMBER.has(type) && !/\d/.test(v))) {
    // A name with the type of its other end: keep it only when it is written like a full name.
    const name = plainName(v);
    return name !== v ? { type: 'person', value: name } : null;
  }
  if (type !== 'person') return { type, value: v };
  const name = plainName(v);
  return isName(name) ? { type, value: name } : null;
}

/** "Hat nicht gesprochen mit" is what somebody says, not a link. */
const DENIES = /(?<!\p{L})(?:kein\p{L}*|nicht|nie|no|not|never)(?!\p{L})/iu;

/** A link the model found, with ends that are what they are called, or null. */
export function cleanLink(link, text) {
  const a = cleanEnd(link.a, text);
  const b = cleanEnd(link.b, text);
  if (!a || !b || squash(a.value) === squash(b.value) || DENIES.test(link.relation)) return null;
  return a.type === 'address' && b.type === 'address' ? null : { ...link, a, b };
}

/** Words that stand before a surname without being a first name. */
const BEFORE_SURNAME =
  /^(?:Zeug(?:e|en|in)|Beschuldigte[nr]?|Firma|Eheleute|Laut|Dass|Von|Und|Mit|Für|Als|Der|Die|Witness|Suspect|The|That|And|With)$/;

/** Whether the text names somebody of that surname whose first name is not the one of the full name. */
function namesAnother(text, name) {
  const words = name.split(/\s+/);
  const surname = words.pop();
  const own = new Set(words.map(squash));
  const others = [
    ...text.matchAll(
      new RegExp(`(?<![\\p{L}.-])(\\p{Lu}[\\p{L}.-]*)\\s+${escaped(surname)}(?!\\p{L})`, 'gu')
    ),
    ...text.matchAll(new RegExp(`(?<!\\p{L})${escaped(surname)},\\s+(\\p{Lu}[\\p{L}.-]*)`, 'gu'))
  ];
  return others.some(
    ([, word]) =>
      !TITLE.test(word) &&
      !BEFORE_SURNAME.test(word) &&
      ![...own].some(
        first => first === squash(word) || (word.endsWith('.') && first[0] === squash(word))
      )
  );
}

/**
 * The same person under one name. "Herr Ost" is "Jan Ost" when the same document gives that full
 * name and no other Ost. A single word that belongs to no full name ("Chef", "Fahrer") is nobody.
 *
 * @param {object[]} links
 * @param {Array<{ id: string, person?: string, pages?: object[] }>} docs - With the open lines of each page
 */
export function sameNames(links, docs) {
  const words = value => value.split(/\s+/).filter(word => !TITLE.test(word));
  const full = new Map();
  const note = (docId, value) => {
    if (words(value).length < 2) return;
    if (!full.has(docId)) full.set(docId, new Set());
    full.get(docId).add(words(value).join(' '));
  };
  for (const d of docs) if (d.person) note(d.id, plainName(d.person));
  for (const { a, b, sources } of links)
    for (const end of [a, b]) if (end.type === 'person') note(sources[0].docId, end.value);
  const textOf = new Map(
    docs.map(d => [d.id, (d.pages || []).flatMap(p => p.open.map(u => u.text)).join('\n')])
  );
  const everyName = new Set([...full.values()].flatMap(names => [...names].map(squash)));

  const resolve = (end, docId) => {
    if (end.type !== 'person') {
      const name = plainName(end.value);
      return everyName.has(squash(name)) ? { type: 'person', value: name } : end;
    }
    const own = words(end.value);
    if (own.length > 1) return end;
    if (!own.length) return null;
    const [first, ...others] = [...(full.get(docId) || [])].filter(
      name => squash(name.split(/\s+/).pop()) === squash(own[0])
    );
    if (first && !others.length && !namesAnother(textOf.get(docId) || '', first))
      return { type: 'person', value: first };
    // "Herr Ost" is a person even when nobody knows which one.
    return own.length < end.value.split(/\s+/).length || first ? end : null;
  };
  return links.flatMap(link => {
    const { docId } = link.sources[0];
    const a = resolve(link.a, docId);
    const b = resolve(link.b, docId);
    return a && b && squash(a.value) !== squash(b.value) ? [{ ...link, a, b }] : [];
  });
}

/** Fields of a form that say something about the person the form is about. */
const FIELDS = [
  ['address', /^(?:Wohnhaft|Wohnanschrift|Anschrift|Address|Home address)\s*:\s*(.+)$/i],
  ['company', /^(?:Beschäftigt(?: bei)?|Arbeitgeber|Employer|Employed by)\s*:\s*(.+)$/i],
  [
    'phone',
    /^(?:Erreichbarkeit|Tel(?:efon)?\.?|Mobil(?:telefon)?|Handy|Phone|Mobile)\s*:?\s*(\+?\d[\d\s/()-]{5,}\d)/i
  ]
];
/** How many lines after the name of the person the fields may stand. */
const FIELD_REACH = 6;
/** Fields of the same person that give no link. Any other field ends what is said about them. */
const OTHER_FIELD =
  /^(?:geb|geschlecht|beruf|familienstand|staatsang|alter|ausweis|born|sex|gender|date of birth|occupation|nationality)/i;
/** A field that names somebody: "Name", "Vorname", "Name der Beschuldigten". Its value decides who. */
const NAME_FIELD = /^(?!geb)[^:]{0,40}name[^:]{0,40}:(.*)$/i;
const ANY_FIELD = /^\p{L}[\p{L} .\/-]*(?:\([^)]*\))?\s*:/u;
const MAIL_NAME =
  /(\p{Lu}[\p{L}'’.-]+(?:\s\p{Lu}[\p{L}'’.-]+){1,3})\s*<([^\s<>@]+@[^\s<>@]+\.[a-z]{2,})>/gu;

/** Whether a line of the form still speaks about the person with these words in the name. */
function staysWith(line, own) {
  const named = line.match(NAME_FIELD)?.[1];
  if (named !== undefined) {
    const words = (named.match(/\p{L}[\p{L}'’.-]*/gu) || []).filter(word => !TITLE.test(word));
    return words.length > 0 && words.every(word => own.has(squash(word)));
  }
  if (!ANY_FIELD.test(line) || OTHER_FIELD.test(line)) return true;
  return FIELDS.some(([, pattern]) => pattern.test(line));
}

/**
 * Links that a page states by its form: the fields under the person who was heard, and the names
 * before mail addresses.
 *
 * @returns {Array<{ a: object, b: object, relation: string, units: number[] }>}
 */
export function formLinks(open, person) {
  const links = [];
  for (const unit of open)
    for (const [, name, mail] of unit.text.matchAll(MAIL_NAME))
      links.push({
        a: { type: 'person', value: name },
        b: { type: 'email', value: mail },
        relation: 'E-Mail',
        units: [unit.n]
      });
  if (!person) return links;
  const name = plainName(person);
  const words = name.split(/\s+/).filter(w => w.length > 2);
  const own = new Set(name.split(/\s+/).map(squash));
  const at = open.findIndex(u => words.every(w => squash(u.text).includes(squash(w))));
  if (at < 0) return links;
  for (const unit of open.slice(at + 1, at + 1 + FIELD_REACH)) {
    const line = unit.text.trim();
    if (!staysWith(line, own)) break;
    for (const [type, pattern] of FIELDS) {
      const found = line.match(pattern)?.[1]?.trim();
      if (!found) continue;
      const value = type === 'company' ? found.split(/,\s/)[0] : found;
      links.push({
        a: { type: 'person', value: name },
        b: { type, value },
        relation: unit.text
          .trim()
          .match(/^[^\d:]+/)[0]
          .trim(),
        units: [open[at].n, unit.n]
      });
    }
  }
  return links;
}
