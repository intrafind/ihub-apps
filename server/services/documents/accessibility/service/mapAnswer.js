// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The legend of a map and the class of its places, from the answer of a model. Names are compared
 * with the words of the page: what does not stand there is left out. So is a place whose class the
 * model is not sure of, or whose class is no entry of the legend. The text says that it is left out.
 *
 * @module services/documents/accessibility/service/mapAnswer
 */

import { isLegendHeading } from '../engine/legends.js';

/** With fewer letters of its own in the file a map is a picture, and nothing can be compared. */
const FEWEST_LETTERS = 60;
const MOST_ENTRIES = 80;
const MOST_PLACES = 120;
/** Open places that are named. */
const MOST_NAMED = 12;
/** Letters of a name, and of an entry of a legend with its remarks. */
const LONGEST = 200;
const LONGEST_ENTRY = 400;
/** Letters of a label that can prove a shift, and its share of the letters it stands for. */
const FEWEST_SHIFTED = 6;
const MOST_SHIFTED = 0.85;
/** Spaces, and what such a font has in place of a letter without a sign. */
const NO_LETTER = /[\s\u0000-\u001f\u007f-\u009f]/g;
/** A name of a class that is said again and again: its remarks are said once, in the legend. */
const SHORT_CLASS = 60;
const REMARKS = /\s[–→]\s|[.;]\s/u;
/** The look of a sign that is an area: the areas of a map have one class each. */
const AREA = /fläche|schraff|\barea|hatch/iu;
/** Letters of a word that says something. */
const MEANT = /\p{L}{3,}|\d[\d.,]*/gu;

const tidy = text =>
  typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim() : '';
const lettersOf = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const isSame = (one, other) => lettersOf(one) === lettersOf(other);
/** `2 bis unter 4 (28)`: how many areas have this class. */
const withoutCount = text => text.replace(/\(\s?\d[\d.\s]*\)/g, '');
const listOf = value => (Array.isArray(value) ? value : []);

/**
 * Whether a label is this text in a font whose letters all stand the same step beside the right
 * ones: `6FKLHVSRUW` for `Schießsport`. Letters it has no sign for, such as `ß`, are left out.
 */
function isShifted(label, text) {
  const [own, meant] = [label, text].map(part => part.replace(NO_LETTER, ''));
  if (own.length < FEWEST_SHIFTED || own.length > meant.length) return false;
  const step = meant.codePointAt(0) - own.codePointAt(0);
  if (!step || own.length < MOST_SHIFTED * meant.length) return false;
  let at = 0;
  for (const letter of own) {
    at = meant.indexOf(String.fromCodePoint(Math.max(0, letter.codePointAt(0) + step)), at) + 1;
    if (!at) return false;
  }
  return true;
}

/**
 * Whether the page has a text: in one piece, or each of its words, as the lines of an entry can lie
 * apart in the file.
 */
function finderIn(facts, near) {
  const { labels = [], legend = [], boxes = [], title = '', inside = '', onPage = '' } = facts;
  const own = lettersOf(labels.map(({ text }) => text).join(' '));
  if (own.length < FEWEST_LETTERS) return null;
  const all = own + lettersOf([...legend, ...boxes, title, inside, near, onPage].join(' '));
  return text => {
    if (all.includes(lettersOf(text))) return true;
    const words = text.match(MEANT) || [];
    if (words.length > 1 && words.every(word => all.includes(lettersOf(word)))) return true;
    return labels.some(label => isShifted(label.text, text));
  };
}

/** The entries of the legend, each once under its heading, in the order of the model. */
function entriesOf(answer, facts, isOnPage) {
  const entries = [];
  let gone = 0;
  for (const given of listOf(answer.legend).slice(0, MOST_ENTRIES)) {
    const [group, text, sign] = ['group', 'text', 'sign'].map(key => tidy(given?.[key]));
    if (!lettersOf(text)) continue;
    if (text.length > LONGEST_ENTRY || (isOnPage && !isOnPage(text))) {
      gone += 1;
      continue;
    }
    // `Legende: Legende: …`
    const isNamed = group && !isLegendHeading(group);
    const heading = isNamed && (!isOnPage || isOnPage(group)) ? group : '';
    const isTwice = entries.some(other => isSame(other.text, text) && isSame(other.group, heading));
    if (!isTwice) entries.push({ group: heading, text, sign: sign.slice(0, LONGEST) });
  }
  return { entries, gone };
}

/** The entry of the answer for one of the file, which knows no heading or no count behind it. */
function entryLike(classes, name) {
  const letters = lettersOf(withoutCount(name));
  const nameOf = ({ group, text }) => lettersOf(withoutCount(`${group} ${text}`));
  const same = classes.filter(({ text }) => lettersOf(withoutCount(text)) === letters);
  const own = same.length ? same : classes.filter(entry => nameOf(entry).endsWith(letters));
  return own.length === 1 ? own[0] : null;
}

/** What `classesAt` measured at the names of the map, with the entries of the answer. */
function measuredIn({ classes: measured = new Map() }, classes) {
  const found = new Map();
  for (const [name, { entry, seen }] of measured) {
    found.set(lettersOf(name), {
      entry: entry && entryLike(classes, entry),
      seen: seen.map(own => entryLike(classes, own))
    });
  }
  const family = new Set([...found.values()].flatMap(({ entry, seen }) => [entry, ...seen]));
  return { at: name => found.get(lettersOf(name)), family };
}

/**
 * The places with their class, and the names of those whose class nobody can tell for sure. A color
 * that was measured at a name wins over an answer that is not sure or says another one.
 */
function placesOf(answer, classes, facts, isOnPage) {
  const measured = measuredIn(facts, classes);
  const byName = new Map();
  let unknown = 0;
  for (const given of listOf(answer.places).slice(0, MOST_PLACES)) {
    const [name, said] = ['name', 'class'].map(key => tidy(given?.[key]));
    if (!lettersOf(name) || name.length > LONGEST) continue;
    if (isOnPage && !isOnPage(name)) {
      unknown += 1;
      continue;
    }
    // `Abnahme: unter 2 %` for the entry `unter 2 %` under `Abnahme`.
    const own = classes.filter(
      ({ group, text }) => isSame(text, said) || (group && isSame(`${group} ${text}`, said))
    );
    const key = lettersOf(name);
    const place = byName.get(key) || { name, classes: new Set(), isSure: true, isArea: false };
    const color = measured.at(name);
    // A sign on an area, such as the point of a town, has a color of its own.
    if (color && own.length === 1 && measured.family.has(own[0])) place.isArea = true;
    const isOther = place.isArea && !color.entry && !color.seen.includes(own[0]);
    const found = given?.sure === true && own.length === 1 && !isOther ? own[0] : null;
    if (found) place.classes.add(found);
    else place.isSure = false;
    byName.set(key, place);
  }
  const places = [...byName.values()];
  // An area has one class. Of several small signs at one name, some can be clear and others not.
  const isPartly = ({ isSure, isArea, classes: own }) =>
    !isSure && !isArea && own.size > 0 && ![...own].some(({ sign }) => AREA.test(sign));
  const isKnown = place => (place.isSure || isPartly(place)) && place.classes.size > 0;
  for (const place of places) {
    const entry = place.isArea && measured.at(place.name).entry;
    if (!entry || (isKnown(place) && place.classes.size === 1 && place.classes.has(entry)))
      continue;
    place.classes = new Set([entry]);
    place.isSure = true;
    place.isMeasured = true;
  }
  return {
    known: places.filter(place => isKnown(place) && !place.isMeasured),
    measured: places.filter(({ isMeasured }) => isMeasured),
    open: places.filter(place => !isKnown(place)).map(({ name }) => name),
    partly: places.filter(isPartly).map(({ name }) => name),
    unknown
  };
}

/** `Bevölkerung: unter 2 % (hellblaue Fläche); über 2 % (dunkelblaue Fläche)` */
function spokenLegend(entries, words) {
  const groups = Map.groupBy(entries, ({ group }) => group);
  const parts = [...groups].map(([group, own]) => {
    const said = own.map(({ text, sign }) => (sign ? `${text} (${sign})` : text)).join('; ');
    return group ? `${group}: ${said}` : said;
  });
  return parts.length ? `${words.legend}: ${parts.join('. ')}.` : '';
}

/** `Bestand (Kfz/Tag)` for an entry that goes on with its remarks, when no other one begins so. */
function shortOf(text, classes) {
  if (text.length <= SHORT_CLASS) return text;
  const [short] = text.split(REMARKS);
  return classes.filter(own => own.text.startsWith(short)).length === 1 ? short : text;
}

/** `Kläranlage: Goch, Weeze. Abnahme: Kevelaer` */
function byClass(places, classes) {
  const names = new Map();
  for (const { name, classes: own } of places) {
    for (const entry of own) names.set(entry, [...(names.get(entry) || []), name]);
  }
  const isTwice = text => classes.filter(own => isSame(own.text, text)).length > 1;
  return [...names]
    .map(([{ group, text }, own]) => {
      const name = group && isTwice(text) ? `${group}, ${text}` : shortOf(text, classes);
      return `${name}: ${own.join(', ')}`;
    })
    .join('. ');
}

function spokenPlaces({ known, measured, open, partly }, classes, words) {
  return [
    known.length ? `${words.places}: ${byClass(known, classes)}.` : '',
    measured.length ? `${words.measuredPlaces}: ${byClass(measured, classes)}.` : '',
    open.length ? words.openPlaces(open.slice(0, MOST_NAMED), open.length) : '',
    partly.length ? words.openSigns(partly.slice(0, MOST_NAMED)) : ''
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * @param {Object} answer - Of the model: `legend` as `{ group, text, sign }`, `places` as
 *   `{ name, class, sure }`.
 * @param {{ facts?: Object, near?: string }} picture
 * @param {Object} words - In the language of the document.
 * @returns {{ text: string, isSure: boolean }|null} Null when the answer has neither.
 */
export function mapWords(answer, { facts = {}, near = '' }, words) {
  const isOnPage = finderIn(facts, near);
  const { entries, gone } = entriesOf(answer, facts, isOnPage);
  // What the file knows of its legend counts too, also when the model left it out.
  const isSaid = text =>
    entries.some(entry =>
      [entry.text, `${entry.group} ${entry.text}`].some(own =>
        isSame(withoutCount(own), withoutCount(text))
      )
    );
  const classes = [
    ...entries,
    ...(facts.legend || []).filter(text => !isSaid(text)).map(text => ({ group: '', text }))
  ];
  const places = placesOf(answer, classes, facts, isOnPage);
  if (!entries.length && !places.known.length && !places.measured.length && !places.open.length)
    return null;
  return {
    text: [
      spokenLegend(entries, words),
      gone ? words.entriesGone(gone) : '',
      spokenPlaces(places, classes, words)
    ]
      .filter(Boolean)
      .join(' '),
    isSure: !gone && !places.open.length && !places.partly.length && !places.unknown
  };
}
