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
/** Names of the map without a class that are said, when they are not many more than those with one. */
const MOST_LEFT = 30;
const MANY_MORE = 3;
/** So many classed places say that the names of this size have a class. */
const FEWEST_CLASSED = 5;
const SAME_SIZE = 0.06;
/** From here on a person looks: names without a class, and their share of all. */
const FEW_LEFT = 3;
const SHARE_LEFT = 0.1;
/** Places whose color was measured and is the one of the answer, of those that have both. */
const MOSTLY_RIGHT = 0.8;
/** Places with two numbers, one in brackets, from which on this is said only once. */
const FEWEST_PAIRS = 4;
/** Letters of the numbers at the places with the class of each. */
const LONG_VALUES = 1500;
/** Letters of a name, and of an entry of a legend with its remarks. */
const LONGEST = 200;
const LONGEST_ENTRY = 400;
/** Letters of a text that can prove a shift, the last one that is moved, and the first real sign. */
const FEWEST_SHIFTED = 6;
const LAST_PLAIN = 126;
const FIRST_SIGN = 32;
/** Spaces, and what such a font has in place of a letter without a sign. */
const NO_LETTER = /[\s\u0000-\u001f\u007f-\u009f]/g;
/** A name of a class that is said again and again: its remarks are said once, in the legend. */
const SHORT_CLASS = 60;
const REMARKS = /\s[–→]\s|[.;]\s/u;
/** The look of a sign that is an area: the areas of a map have one class each. */
const AREA = /fläche|schraff|\barea|hatch/iu;
/** `1.000`, `500 km`: what a sign of the legend measures. */
const SIZE = /^\d[\d.,\s]*(?:%|\p{L}{1,3}[²³]?)?$/u;
/** `(1.164,7)` of `2,2 (1.164,7)`. */
const PRINTED = /\(?[-−–+±]?\d[\d.,]*\s?[%‰€]?\)?/gu;
/** Letters of a word that says something. */
const MEANT = /\p{L}{3,}|\d[\d.,]*/gu;

const tidy = text =>
  typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim() : '';
const lettersOf = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const wordsOnly = text =>
  tidy(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}-]+/gu, ' ')
    .trim();
const isSame = (one, other) => lettersOf(one) === lettersOf(other);
/** `2 bis unter 4 (28)`: how many areas have this class. */
const withoutCount = text => text.replace(/\(\s?\d[\d.\s]*\)/g, '');
const listOf = value => (Array.isArray(value) ? value : []);

/** The letters of a word as such a font has them. It can have any sign, or none, for `ä` and `ß`. */
function shiftedWord(word, step) {
  const signs = [...word].map(letter => {
    const code = letter.codePointAt(0);
    if (code > LAST_PLAIN) return '.?';
    // What falls among the signs that are none was left out.
    return code - step > FIRST_SIGN
      ? String.fromCodePoint(code - step).replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
      : '';
  });
  return new RegExp(signs.join(''), 'u');
}

/**
 * Whether the labels have this text in a font whose letters all stand the same step beside the
 * right ones: `6FKLHVSRUW` for `Schießsport`. The lines of the text can be labels of their own.
 */
function isShifted(labels, text) {
  const words = text.match(/\p{L}{3,}/gu) || [];
  const plain = [...words.join('')].filter(letter => letter.codePointAt(0) <= LAST_PLAIN);
  if (plain.length < FEWEST_SHIFTED) return false;
  const own = labels.map(label => label.text.replace(NO_LETTER, '')).filter(Boolean);
  const steps = new Set(own.map(label => words[0].codePointAt(0) - label.codePointAt(0)));
  return [...steps].some(
    step => step > 0 && words.every(word => own.some(label => shiftedWord(word, step).test(label)))
  );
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
    return isShifted(labels, text);
  };
}

/** The entries of the legend, each once under its heading, in the order of the model. */
function entriesOf(answer, facts, isOnPage) {
  const entries = [];
  let gone = 0;
  let unproven = 0;
  for (const given of listOf(answer.legend).slice(0, MOST_ENTRIES)) {
    const [group, text, sign] = ['group', 'text', 'sign'].map(key => tidy(given?.[key]));
    if (!lettersOf(text)) continue;
    // `500` beside a circle can be drawn, not written: it is said, and a person looks at it.
    const isSize = Boolean(sign) && SIZE.test(text);
    if (isSize && isOnPage && !isOnPage(text)) unproven += 1;
    else if (text.length > LONGEST_ENTRY || (isOnPage && !isOnPage(text))) {
      gone += 1;
      continue;
    }
    // `Legende: Legende: …`
    const isNamed = group && !isLegendHeading(group);
    const heading = isNamed && (!isOnPage || isOnPage(group)) ? group : '';
    const isTwice = entries.some(other => isSame(other.text, text) && isSame(other.group, heading));
    if (!isTwice) entries.push({ group: heading, text, sign: sign.slice(0, LONGEST) });
  }
  return { entries, gone, unproven };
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
  const onPins = new Set((facts.pins || []).flatMap(({ numbers }) => numbers));
  const measured = measuredIn(facts, classes);
  const byName = new Map();
  let unknown = 0;
  for (const given of listOf(answer.places).slice(0, MOST_PLACES)) {
    const [name, said] = ['name', 'class'].map(key => tidy(given?.[key]));
    if (!lettersOf(name) || name.length > LONGEST || onPins.has(name)) continue;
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
    // Of a part of an area, the color at the name can be that of another part.
    if (given?.part === true) place.isPart = true;
    const color = measured.at(name);
    // A sign on an area, such as the point of a town, has a color of its own.
    const isOfColor = own.length === 1 && (place.isPart || measured.family.has(own[0]));
    if (color && isOfColor) place.isArea = true;
    const isOther = place.isArea && !place.isPart && !color.entry && !color.seen.includes(own[0]);
    const found = given?.sure === true && own.length === 1 && !isOther ? own[0] : null;
    if (found) place.classes.add(found);
    // A place that has only a number, and no sign of the legend.
    else if (said || !tidy(given?.value)) place.isSure = false;
    byName.set(key, place);
  }
  const places = [...byName.values()];
  // An area has one class. Of several small signs at one name, some can be clear and others not.
  const isPartly = ({ isSure, isArea, classes: own }) =>
    !isSure && !isArea && own.size > 0 && ![...own].some(({ sign }) => AREA.test(sign));
  const isKnown = place => (place.isSure || isPartly(place)) && place.classes.size > 0;
  for (const place of places) {
    const entry = place.isArea && measured.at(place.name).entry;
    // The color that was measured is one of those of its parts, or the answer is wrong.
    if (entry && place.isPart && isKnown(place) && place.classes.has(entry)) continue;
    if (!entry || (isKnown(place) && place.classes.size === 1 && place.classes.has(entry)))
      continue;
    place.classes = new Set([entry]);
    place.isPart = false;
    place.isSure = true;
    place.isMeasured = true;
  }
  return {
    known: places.filter(place => isKnown(place) && !place.isMeasured),
    measured: places.filter(({ isMeasured }) => isMeasured),
    open: places
      .filter(place => !isKnown(place) && !(place.isSure && !place.classes.size))
      .map(({ name }) => name),
    partly: places.filter(isPartly).map(({ name }) => name),
    unknown
  };
}

/** `Zahlen auf den Zeichen: in Umsetzung: 84, 85. Umgesetzt: 65, 800`: read from the file. */
const spokenPins = ({ pins = [] }, words) =>
  pins.length
    ? `${words.pins}: ${pins.map(({ entry, numbers }) => `${entry}: ${numbers.join(', ')}`).join('. ')}.`
    : '';

/** `Bevölkerung: unter 2 % (hellblaue Fläche); über 2 % (dunkelblaue Fläche)` */
function spokenLegend(entries, words) {
  const groups = Map.groupBy(entries, ({ group }) => group);
  const parts = [...groups].map(([group, own]) => {
    const said = own.map(({ text, sign }) => (sign ? `${text} (${sign})` : text)).join('; ');
    return group ? `${group}: ${said}` : said;
  });
  return parts.length ? `${words.legend}: ${parts.join('. ')}.` : '';
}

/** The same for a map without letters in the file: only the model saw its numbers. */
function seenValuesOf(answer) {
  const byName = new Map();
  const open = [];
  for (const given of listOf(answer.places).slice(0, MOST_PLACES)) {
    const [name, value] = ['name', 'value'].map(key => tidy(given?.[key]).slice(0, LONGEST));
    if (!lettersOf(name) || !/\d/.test(value)) continue;
    if (given.sure !== true) {
      open.push(value);
      continue;
    }
    const key = lettersOf(name);
    const own = byName.get(key) || { name, lines: [name], numbers: [] };
    if (!own.numbers.includes(value)) own.numbers.push(value);
    byName.set(key, own);
  }
  return { values: [...byName.values()], open };
}

/**
 * The numbers printed at the places: those the file proves, and of the others those the model ties to
 * a name that is close enough. The rest is open.
 *
 * @returns {{ values: Array<{ name: string, lines: string[], numbers: string[] }>, open: string[] }}
 */
function valuesOf(answer, { values = [], openValues = [], labels = [] }) {
  const isInFile = values.length || openValues.length || labels.some(({ isNumber }) => isNumber);
  if (!isInFile) return seenValuesOf(answer);
  const all = values.map(value => ({ ...value, numbers: [...value.numbers] }));
  const given = listOf(answer.places)
    .filter(place => place?.sure === true)
    .map(({ name, value }) => ({ name: tidy(name), value: tidy(value) }))
    .filter(({ name, value }) => lettersOf(name) && lettersOf(value));
  const isOf = (text, { value }) =>
    (value.match(PRINTED) || []).some(own => lettersOf(own) === lettersOf(text));
  const open = [];
  for (const { text, near } of openValues) {
    const names = near.filter(name =>
      given.some(place => isSame(place.name, name) && isOf(text, place))
    );
    if (names.length !== 1) {
      open.push(text);
      continue;
    }
    const [name] = names;
    const own = all.find(other => isSame(other.name, name));
    if (own) own.numbers.push(text);
    else all.push({ name, lines: [name], numbers: [text] });
  }
  return { values: all, open };
}

const isBracketed = text => /^\(/.test(text);
const isPair = ({ numbers }) =>
  numbers.length === 2 && !isBracketed(numbers[0]) && isBracketed(numbers[1]);

/** `2,2, in Klammern 70,7`, or `2,2 und 70,7` where it is said once for all that the second one is. */
const spokenNumbers = (numbers, words, isShort) => {
  const plain = numbers.map(text => text.replace(/^\(\s*|\s*\)$/g, ''));
  return isShort && isPair({ numbers })
    ? plain.join(words.and)
    : numbers
        .map((text, at) => (isBracketed(text) ? words.inBrackets(plain[at]) : text))
        .join(', ');
};

/** `Zahlen an den Orten: Goch: 12,3 (unter 20 %); …` with the class of each place that has a known one. */
function spokenValuesAt({ values, open }, places, classes, words) {
  const classed = [...places.known, ...places.measured];
  const classOf = ({ name, lines }) => {
    const own = classed.find(
      place => isSame(place.name, name) || lines.some(line => isSame(line, place.name))
    );
    if (own) own.isSaid = true;
    return own
      ? [...own.classes]
          .map(entry => `${calledIn(classes, entry)}${own.isPart ? ` ${words.partOf}` : ''}`)
          .join(', ')
      : '';
  };
  const classesOf = values.map(classOf);
  const spoken = isShort =>
    values.map((value, at) => ({
      text: `${value.name}: ${spokenNumbers(value.numbers, words, isShort)}`,
      own: classesOf[at]
    }));
  const inOne = list => list.map(({ text, own }) => (own ? `${text} (${own})` : text)).join('; ');
  const isShort =
    values.filter(isPair).length >= FEWEST_PAIRS && inOne(spoken()).length >= LONG_VALUES;
  const all = spoken(isShort);
  const one = inOne(all);
  // Of many places each class is said once.
  const groups = Map.groupBy(all, ({ own }) => own);
  const said =
    one.length < LONG_VALUES || groups.size >= all.length
      ? one
      : [...groups]
          .sort(([a], [b]) => Boolean(a) - Boolean(b))
          .map(([own, of]) => `${own ? `${own}: ` : ''}${of.map(({ text }) => text).join('; ')}`)
          .join('. ');
  return [
    said ? `${isShort ? words.pairsAt : words.valuesAt}: ${said}.` : '',
    open.length ? words.openValues(open.slice(0, MOST_NAMED), open.length) : ''
  ]
    .filter(Boolean)
    .join(' ');
}

/** `Bestand (Kfz/Tag)` for an entry that goes on with its remarks, when no other one begins so. */
function shortOf(text, classes) {
  if (text.length <= SHORT_CLASS) return text;
  const [short] = text.split(REMARKS);
  return classes.filter(own => own.text.startsWith(short)).length === 1 ? short : text;
}

/** The name of a class, with its heading when two headings have the same one. */
function calledIn(classes, { group, text }) {
  const isTwice = classes.filter(own => isSame(own.text, text)).length > 1;
  return group && isTwice ? `${group}, ${text}` : shortOf(text, classes);
}

/** `Kläranlage: Goch, Weeze (teils). Abnahme: Kevelaer` */
function byClass(places, classes, words) {
  const names = new Map();
  for (const { name, classes: own, isPart } of places) {
    const said = isPart ? `${name} ${words.partOf}` : name;
    for (const entry of own) names.set(entry, [...(names.get(entry) || []), said]);
  }
  return [...names]
    .map(([entry, own]) => `${calledIn(classes, entry)}: ${own.join(', ')}`)
    .join('. ');
}

function spokenPlaces({ known, measured, open, partly }, classes, words) {
  return [
    known.length ? `${words.places}: ${byClass(known, classes, words)}.` : '',
    measured.length ? `${words.measuredPlaces}: ${byClass(measured, classes, words)}.` : '',
    open.length ? words.openPlaces(open.slice(0, MOST_NAMED), open.length) : '',
    partly.length ? words.openSigns(partly.slice(0, MOST_NAMED)) : ''
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * The names of the map that the answer does not say a word about, though others of their size have a
 * class. Where the colors that were measured are those of the answer, such a name gets its color.
 *
 * @returns {{ measured: Object[], left: string[], isMany: boolean }}
 */
function unsaidOf(answer, facts, { classes, places, isOnPage, said }) {
  const classed = [...places.known, ...places.measured];
  const own = new Set(said.map(lettersOf));
  const description = ` ${wordsOnly(answer.description)} `;
  // `Amberg` is not said where only `Amberg-Sulzbach` is.
  const isSaid = name => own.has(lettersOf(name)) || description.includes(` ${wordsOnly(name)} `);
  const isNew = (name, at, all) =>
    lettersOf(name).length > 1 &&
    name.length <= LONGEST &&
    !isSaid(name) &&
    !places.open.some(other => isSame(other, name)) &&
    !classes.some(({ text }) => isSame(text, name)) &&
    all.findIndex(other => isSame(other, name)) === at;
  const names = listOf(answer.others)
    .map(tidy)
    .filter(name => !isOnPage || isOnPage(name));
  const onMap = facts.places || [];
  const isOf = ({ text, lines }, { name }) => [text, ...lines].some(line => isSame(line, name));
  const sizes = onMap
    .filter(place => classed.some(other => isOf(place, other)))
    .map(({ size }) => size);
  const likeOthers = onMap.filter(
    ({ size }) =>
      sizes.filter(other => Math.abs(other - size) <= SAME_SIZE * size).length >= FEWEST_CLASSED
  );
  const colors = measuredIn(facts, classes);
  const both = places.known.filter(({ name }) => colors.at(name)?.entry);
  const right = both.filter(({ name, classes: of }) => of.has(colors.at(name).entry)).length;
  const isMeasured = both.length >= FEWEST_CLASSED && right >= MOSTLY_RIGHT * both.length;
  const measured = [];
  for (const { text, lines } of likeOthers) {
    if (!isMeasured || ![text].every(isNew) || lines.some(isSaid)) continue;
    const entries = new Set(lines.map(line => colors.at(line)?.entry).filter(Boolean));
    const isTwice = measured.some(({ name }) => isSame(name, text));
    if (entries.size === 1 && !isTwice)
      measured.push({ name: text, classes: entries, isArea: true });
  }
  const left = [...names, ...likeOthers.map(({ text }) => text)]
    .filter(isNew)
    .filter(name => !measured.some(other => isSame(other.name, name)));
  const all = classed.length + measured.length;
  const isMore = left.length > MANY_MORE * all;
  return {
    measured,
    left,
    isMore,
    isMany: !isMore && left.length > Math.max(FEW_LEFT, SHARE_LEFT * (all + left.length))
  };
}

/**
 * Whether only the model saw the places: most of their names are no text of this map in the file, so
 * that no color was measured at them either. Shades next to each other are easily mistaken, also in
 * an answer that sounds sure.
 */
function isByEye(names, { labels = [], places = [] }) {
  const own = [...labels, ...places].map(({ text }) => lettersOf(text)).join('');
  const found = names.filter(name => lettersOf(name) && own.includes(lettersOf(name)));
  // With a legend alone, no letter in the file can prove it.
  return names.length ? found.length < names.length / 2 : !own;
}

/**
 * @param {Object} answer - Of the model: `legend` as `{ group, text, sign }`, `places` as
 *   `{ name, class, value, part, sure }`, `others` as names.
 * @param {{ facts?: Object, near?: string }} picture
 * @param {Object} words - In the language of the document.
 * @returns {{ text: string, isSure: boolean }|null} Null when the answer has neither.
 */
export function mapWords(answer, { facts = {}, near = '' }, words) {
  const isOnPage = finderIn(facts, near);
  const { entries, gone, unproven } = entriesOf(answer, facts, isOnPage);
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
  const numbers = valuesOf(answer, facts);
  const said = [
    ...numbers.values.flatMap(({ name, lines }) => [name, ...lines]),
    ...[...places.known, ...places.measured].map(({ name }) => name)
  ];
  const unsaid = unsaidOf(answer, facts, { classes, places, isOnPage, said });
  places.measured.push(...unsaid.measured);
  // The color under a name is that of one of the areas it stands for.
  const isOnlyAtName =
    facts.isDivided &&
    [...places.known, ...places.measured].some(({ isArea, isPart }) => isArea && !isPart);
  // The names on a map that is only a picture, and that has no classes.
  const seenNames = isOnPage || classes.length ? [] : unsaid.left;
  const spokenNumbersAt = spokenValuesAt(numbers, places, classes, words);
  for (const kind of ['known', 'measured'])
    places[kind] = places[kind].filter(({ isSaid: isDone }) => !isDone);
  if (
    !facts.pins?.length &&
    !seenNames.length &&
    !spokenNumbersAt &&
    !entries.length &&
    !places.known.length &&
    !places.measured.length &&
    !places.open.length
  )
    return null;
  return {
    text: [
      spokenLegend(entries, words),
      gone ? words.entriesGone(gone) : '',
      spokenNumbersAt,
      spokenPins(facts, words),
      spokenPlaces(places, classes, words),
      isOnlyAtName ? words.onlyAtName : '',
      seenNames.length ? words.moreNames(seenNames.slice(0, MOST_LEFT), seenNames.length) : '',
      unsaid.left.length && !seenNames.length
        ? words.withoutClass(
            unsaid.isMore ? [] : unsaid.left.slice(0, MOST_LEFT),
            unsaid.left.length
          )
        : ''
    ]
      .filter(Boolean)
      .join(' '),
    isSure:
      !isByEye(said, facts) &&
      !gone &&
      !unproven &&
      !numbers.open.length &&
      !places.open.length &&
      !places.partly.length &&
      !places.unknown &&
      !unsaid.isMany
  };
}
