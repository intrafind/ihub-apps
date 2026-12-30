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

/** A person has a name: capital letters at the start and no numbers. */
const isName = value =>
  /^(?:(?:Herrn?|Frau|Dr\.|Prof\.|Mr\.?|Mrs\.?|Ms\.?|\p{Lu}[\p{L}'’.-]*|von|van|de|der|zu)\s*)+$/u.test(
    value
  );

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

const TITLES = /^(?:(?:Herrn?|Frau|Dr\.|Prof\.|Mr\.?|Mrs\.?|Ms\.?)\s+)+/u;

/**
 * The same person under one name. "Herr Ost" is "Jan Ost" when the same document gives that full
 * name and no other Ost. A single word that belongs to no full name ("Chef", "Fahrer") is nobody.
 *
 * @param {object[]} links
 * @param {Array<{ id: string, person?: string }>} docs
 */
export function sameNames(links, docs) {
  const words = value => value.replace(TITLES, '').split(/\s+/);
  const full = new Map();
  const note = (docId, value) => {
    if (words(value).length < 2) return;
    if (!full.has(docId)) full.set(docId, new Set());
    full.get(docId).add(value.replace(TITLES, ''));
  };
  for (const d of docs) if (d.person) note(d.id, plainName(d.person));
  for (const { a, b, sources } of links)
    for (const end of [a, b]) if (end.type === 'person') note(sources[0].docId, end.value);
  const everyName = new Set([...full.values()].flatMap(names => [...names].map(squash)));

  const resolve = (end, docId) => {
    if (end.type !== 'person') {
      const name = plainName(end.value);
      return everyName.has(squash(name)) ? { type: 'person', value: name } : end;
    }
    const own = words(end.value);
    if (own.length > 1) return end;
    const [first, ...others] = [...(full.get(docId) || [])].filter(
      name => squash(name.split(/\s+/).pop()) === squash(own[0])
    );
    if (first && !others.length) return { type: 'person', value: first };
    return TITLES.test(end.value) ? end : null;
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
const MAIL_NAME =
  /(\p{Lu}[\p{L}'’.-]+(?:\s\p{Lu}[\p{L}'’.-]+){1,3})\s*<([^\s<>@]+@[^\s<>@]+\.[a-z]{2,})>/gu;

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
  const at = open.findIndex(u => words.every(w => squash(u.text).includes(squash(w))));
  if (at < 0) return links;
  for (const unit of open.slice(at + 1, at + 1 + FIELD_REACH))
    for (const [type, pattern] of FIELDS) {
      const found = unit.text.trim().match(pattern)?.[1]?.trim();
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
  return links;
}
