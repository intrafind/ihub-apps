// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The legend of a map and the class of its places, from the answer of a model. Names are compared
 * with the words of the page: what does not stand there is left out. So is a place whose class the
 * model is not sure of, or whose class is no entry of the legend. The text says that it is left out.
 *
 * @module services/documents/accessibility/service/mapAnswer
 */

/** With fewer letters of its own in the file a map is a picture, and nothing can be compared. */
const FEWEST_LETTERS = 60;
const MOST_ENTRIES = 80;
const MOST_PLACES = 120;
/** Open places that are named. */
const MOST_NAMED = 12;
/** Letters of an entry of a legend or of a name. */
const LONGEST = 200;
/** Letters of a word that says something. */
const MEANT = /\p{L}{3,}|\d[\d.,]*/gu;

const tidy = text =>
  typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim() : '';
const lettersOf = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const isSame = (one, other) => lettersOf(one) === lettersOf(other);
const listOf = value => (Array.isArray(value) ? value : []);

/**
 * Whether the page has a text: in one piece, or each of its words, as the lines of an entry can lie
 * apart in the file.
 */
function finderIn({ labels = [], legend = [], boxes = [], title = '', inside = '' }, near) {
  const own = lettersOf(labels.map(({ text }) => text).join(' '));
  if (own.length < FEWEST_LETTERS) return null;
  const all = own + lettersOf([...legend, ...boxes, title, inside, near].join(' '));
  return text => {
    if (all.includes(lettersOf(text))) return true;
    const words = text.match(MEANT) || [];
    return words.length > 1 && words.every(word => all.includes(lettersOf(word)));
  };
}

/** The entries of the legend, each once under its heading, in the order of the model. */
function entriesOf(answer, facts, isOnPage) {
  const entries = [];
  let isWhole = true;
  for (const given of listOf(answer.legend).slice(0, MOST_ENTRIES)) {
    const [group, text, sign] = ['group', 'text', 'sign'].map(key => tidy(given?.[key]));
    if (!lettersOf(text) || text.length > LONGEST) continue;
    if (isOnPage && !isOnPage(text)) {
      isWhole = false;
      continue;
    }
    const heading = group && (!isOnPage || isOnPage(group)) ? group : '';
    const isTwice = entries.some(other => isSame(other.text, text) && isSame(other.group, heading));
    if (!isTwice) entries.push({ group: heading, text, sign: sign.slice(0, LONGEST) });
  }
  return { entries, isWhole };
}

/** The places with their class, and the names of those whose class nobody can tell for sure. */
function placesOf(answer, classes, isOnPage) {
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
    const found = given?.sure === true && own.length === 1 ? own[0] : null;
    const place = byName.get(key) || { name, classes: new Set(), isSure: true };
    if (found) place.classes.add(found);
    else place.isSure = false;
    byName.set(key, place);
  }
  const places = [...byName.values()];
  const isKnown = ({ isSure, classes: own }) => isSure && own.size > 0;
  return {
    known: places.filter(isKnown),
    open: places.filter(place => !isKnown(place)).map(({ name }) => name),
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

function spokenPlaces({ known, open }, classes, words) {
  const byClass = new Map();
  for (const { name, classes } of known) {
    for (const own of classes) byClass.set(own, [...(byClass.get(own) || []), name]);
  }
  const twice = text => classes.filter(own => isSame(own.text, text)).length > 1;
  const parts = [...byClass].map(([{ group, text }, names]) => {
    const name = group && twice(text) ? `${group}, ${text}` : text;
    return `${name}: ${names.join(', ')}`;
  });
  return [
    parts.length ? `${words.places}: ${parts.join('. ')}.` : '',
    open.length ? words.openPlaces(open.slice(0, MOST_NAMED), open.length) : ''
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
  const { entries, isWhole } = entriesOf(answer, facts, isOnPage);
  // What the file knows of its legend counts too, also when the model left it out.
  const isSaid = text =>
    entries.some(entry => isSame(entry.text, text) || isSame(`${entry.group} ${entry.text}`, text));
  const classes = [
    ...entries,
    ...(facts.legend || []).filter(text => !isSaid(text)).map(text => ({ group: '', text }))
  ];
  const places = placesOf(answer, classes, isOnPage);
  if (!entries.length && !places.known.length && !places.open.length) return null;
  return {
    text: [spokenLegend(entries, words), spokenPlaces(places, classes, words)]
      .filter(Boolean)
      .join(' '),
    isSure: isWhole && !places.open.length && !places.unknown
  };
}
