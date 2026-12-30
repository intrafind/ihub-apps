// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Turns the answer of a model about a picture into the words of that picture.
 * What the answer says about a chart is compared with the labels of the chart
 * in the file: a number that does not stand there, or stands at another name,
 * is left out, and a person looks at the page.
 *
 * @module services/documents/accessibility/service/pictureAnswer
 */
import { MAX_ALT_LENGTH } from '../../../../../shared/pdfAccessibility/repair.js';
import { extractJson } from '../../../loop/extractJson.js';
import { valueOf } from '../engine/chartFacts.js';

/** `repairPdf` asks a person below 0.7. */
const SURE = 0.9;
const UNSURE = 0.4;
/** With fewer numbers of its own in the file, a chart is a picture nobody can compare with. */
const FEWEST_NUMBERS = 3;
/** Values one description can hold. */
const MOST_VALUES = 120;
/** Share of the words in a drawing that a description may leave out. */
const MOST_MISSING = 0.1;
/** Words in one line of a drawing that are a text and no name on a map. */
const SENTENCE_WORDS = 5;
const FEW_WORDS = 25;
/** Share of the names of a map that are longer. More is a page of information. */
const MOST_LONG = 0.1;
/** How far a value read from the axis may lie beyond its last number. */
const BEYOND_AXIS = 0.1;

/** A number with its sign; the ordinal of a quarter or a chapter is one too. */
const NUMBERS = /(?<![\p{L}\d.,])[-−–]?\d(?:[\d.,’']|\s(?=\d{3}(?!\d)))*\d|(?<![\d.,])[-−–]?\d/gu;
const ABOUT =
  /(?:etwa|ungefähr|rund|knapp|gut|circa|ca\.|geschätzt|about|around|roughly|approximately|estimated)\s*$/iu;
const YEAR = /^(?:19|20)\d\d$/;
const YEARS = /(?<!\d)(?:19|20)\d\d(?!\d)/g;
/** A number that is no year. */
const VALUE = /(?<![\d.,])(?!(?:19|20)\d\d(?![\d.,]*\d))\d/;

const WORDS = {
  de: {
    legend: 'Legende',
    more: 'Auch in der Legende',
    scale: 'Maßstab',
    title: 'Titel im Bild',
    values: 'Werte',
    about: 'etwa',
    unreadable: 'nicht lesbar',
    text: 'Text im Bild',
    oneMissing: 'Ein weiterer Wert fehlt hier.',
    missing: count => `${count} weitere Werte fehlen hier.`
  },
  en: {
    legend: 'Legend',
    more: 'Also in the legend',
    scale: 'Scale',
    title: 'Title in the picture',
    values: 'Values',
    about: 'about',
    unreadable: 'not readable',
    text: 'Text in the picture',
    oneMissing: 'One more value is missing here.',
    missing: count => `${count} more values are missing here.`
  }
};
const wordsIn = language => WORDS[String(language).slice(0, 2).toLowerCase()] || WORDS.en;

const tidy = text =>
  typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim() : '';
const lettersOf = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Only says what the words around it say already, or names no value. */
const saysNoValue = (alt, near) => !VALUE.test(alt) || lettersOf(near).includes(lettersOf(alt));

/** The size of a number, without its sign: `–5,2` is written in many ways. */
const sizeOf = text => Math.abs(valueOf(text));
/** The year of `22.03.1998` as well. */
const numbersOf = text =>
  [...(text.match(NUMBERS) || []).map(sizeOf), ...(text.match(YEARS) || []).map(Number)].filter(
    Number.isFinite
  );

/** Sentences; the point of `2. Quartal`, `Nr. 5` or `12.956` ends none. */
const sentencesOf = text =>
  text.split(/(?<=[^\d\s]{3}[.!?]|\d{3,}[.!?]|[%€)][.!?])\s+(?=[\p{Lu}„"“])/u);

/** Whether two names say the same: `Mieter` and `Mieterhaushalte (in %)` do not. */
const isSameName = (one, other) => lettersOf(one) === lettersOf(other);

/** A name in a label with its value: `Gymnasien; 33,5 %`, `Raps (22 %)`. */
const LEAST_NAME = 3;
const UNITS = /(?<!\p{L})(?:Tsd|Mio|Mill|Mrd|EUR|Euro)(?!\p{L})/gu;
const PER_LINE = /(?<![\p{L}\d.,])[-−–]?\d[\d.,]*(?:\s\d{3}(?!\d))*/gu;

/**
 * The numbers a chart shows as values, each with the label it stands in. Of a label with words the
 * words are kept, as its number only proves a value of that name.
 */
function shownNumbers(labels, legend) {
  const shown = [];
  const texts = new Set(legend);
  for (const label of labels) {
    if (label.isAxis) continue;
    const numbers = label.text.match(PER_LINE) || [];
    if (label.isNumber && numbers.length < 2) shown.push({ ...label, size: valueOf(label.text) });
    else if (label.isNumber || !lettersOf(label.text.replace(PER_LINE, '').replace(UNITS, ''))) {
      shown.push(...numbers.map(text => ({ text, size: valueOf(text) })));
    } else texts.add(label.text);
  }
  for (const text of texts) {
    const words = lettersOf(text.replace(NUMBERS, ''));
    if (words.length < LEAST_NAME) continue;
    for (const number of text.match(NUMBERS) || []) {
      shown.push({ text: number, size: valueOf(number), words });
    }
  }
  return shown;
}

/** Whether a label with words speaks of one of the names of a value. */
const speaksOf = (words, { series, category }) =>
  [series, category].some(name => {
    const letters = lettersOf((name || '').replace(NUMBERS, ''));
    return (
      letters.length >= LEAST_NAME &&
      (letters === words || letters.endsWith(words) || words.startsWith(letters))
    );
  });

/** Whether the numbers of a chart are letters in the file, and not only in its picture. */
function canBeCompared(values, labels, shown) {
  if (labels.filter(({ isNumber }) => isNumber).length >= FEWEST_NUMBERS) return true;
  if (shown.filter(({ words }) => words).length >= FEWEST_NUMBERS) {
    if (values.some(value => shown.some(({ words }) => words && speaksOf(words, value))))
      return true;
  }
  const own = new Set(labels.filter(({ isNumber }) => isNumber).map(({ text }) => valueOf(text)));
  const read = values.filter(({ from }) => from === 'label');
  return read.length > 0 && read.every(({ value }) => own.has(valueOf(value)));
}

/**
 * The values of the answer that the file does not speak against.
 *
 * @returns {{ values: Object[], isWhole: boolean, missing: number }} `isWhole`: each value is said,
 *   and the file can prove it. `missing`: values that were left out.
 */
function checkedValues(values, { labels = [], legend = [] }) {
  const numbers = labels.filter(({ isNumber }) => isNumber);
  const own = shownNumbers(labels, legend);
  const canCompare = canBeCompared(values, labels, own);
  // The years below a curve are no measure of its values.
  const axis = numbers.filter(({ isAxis }) => isAxis).map(({ text }) => text);
  const scale = axis.filter(text => !YEAR.test(text)).map(valueOf);
  const [low, high] = [Math.min(...scale), Math.max(...scale)];
  const room = BEYOND_AXIS * (high - low);
  const namesOf = key => new Set(own.map(label => label[key]).filter(Boolean));
  const known = {
    series: new Set([...legend, ...namesOf('series')]),
    category: namesOf('category')
  };
  // A name the file does not know is no contradiction: `Q2 2024` for two labels.
  // Which of its two names is the series is a matter of taste.
  const contradicts = (label, value) => {
    const said = [value.series, value.category].filter(Boolean);
    return ['series', 'category'].some(
      key =>
        label[key] &&
        !said.some(name => isSameName(label[key], name)) &&
        said.some(name => [...known[key]].some(other => isSameName(other, name)))
    );
  };
  const used = new Set();
  const provenBy = new Map();
  let kept = [];
  const dropped = values.slice(MOST_VALUES);
  let isWhole = true;
  for (const value of values.slice(0, MOST_VALUES)) {
    if (
      value.from === 'unreadable' ||
      !VALUE.test(`${value.value} `.replace(/^(?=\d{4}\s$)/, '0'))
    ) {
      if (value.from === 'unreadable') kept.push({ ...value, value: null });
      isWhole = false;
      continue;
    }
    if (value.from === 'estimate') {
      const size = valueOf(value.value);
      const isOnScale = scale.length < 2 || (size >= low - room && size <= high + room);
      if (isOnScale) kept.push(value);
      else dropped.push(value);
      continue;
    }
    if (!canCompare) {
      kept.push(value);
      isWhole = false;
      continue;
    }
    const size = valueOf(value.value);
    const fitting = own.filter(
      entry =>
        entry.size === size &&
        (entry.words ? speaksOf(entry.words, value) : !contradicts(entry, value))
    );
    // Where one curve ends and the next begins, one number belongs to both.
    const isShared = kept.some(
      other =>
        other.value === value.value &&
        other.category === value.category &&
        other.series !== value.series
    );
    const label =
      fitting.find(entry => !used.has(entry)) ||
      (isShared && fitting.find(({ series }) => !series));
    if (!label) {
      dropped.push(value);
      continue;
    }
    used.add(label);
    // The file knows the name, the model only a part of it.
    const named = {
      ...value,
      series: value.series || label.series || '',
      category: value.category || label.category || ''
    };
    provenBy.set(named, label);
    kept.push(named);
  }
  // Two numbers at one bar: the one that the file ties to the bar is right, the other one is not.
  const isTied = ({ series, category }, own) =>
    category && own?.category === category && (own.series || '') === series;
  const isTaken = value =>
    provenBy.has(value) &&
    !isTied(value, provenBy.get(value)) &&
    kept.some(
      other =>
        other !== value &&
        other.series === value.series &&
        other.category === value.category &&
        isTied(other, provenBy.get(other)) &&
        valueOf(other.value) !== valueOf(value.value)
    );
  const wrong = kept.filter(isTaken);
  if (wrong.length) isWhole = false;
  kept = kept.filter(value => !wrong.includes(value));
  // Where the file says itself which bar a number stands on, no value is lost.
  if (kept.length) {
    const isOnlyOne = ({ series, category }) =>
      own.filter(other => other.series === series && other.category === category).length === 1;
    for (const label of own) {
      if (used.has(label) || label.isSum || label.words || !label.category) continue;
      if ((legend.length && !label.series) || !isOnlyOne(label)) continue;
      const { text, series = '', category } = label;
      kept.push({ series, category, value: text, from: 'label' });
    }
  }
  // Said twice is not left out. A bar that got another number from the file is not missing, but the
  // picture was not read well.
  const sayingOf = value =>
    kept.filter(other => other.series === value.series && other.category === value.category);
  const missing = wrong.length + dropped.filter(value => !sayingOf(value).length).length;
  const isTwice = value =>
    sayingOf(value).some(other => sizeOf(`${other.value}`) === sizeOf(value.value));
  isWhole &&= dropped.every(isTwice);
  return { values: kept, isWhole, missing };
}

/** The sentences whose numbers stand in the file or in the values, or are said to be estimated. */
function checkedSentences(text, allowed) {
  const sentences = sentencesOf(text);
  const kept = sentences.filter(sentence =>
    [...sentence.matchAll(NUMBERS)].every(
      ({ 0: number, index }) => allowed.has(sizeOf(number)) || ABOUT.test(sentence.slice(0, index))
    )
  );
  return { text: kept.join(' '), isWhole: kept.length === sentences.length };
}

/** The years an axis goes through, also those between its numbers. */
function yearsOf(labels) {
  const years = labels
    .filter(({ text, isAxis }) => isAxis && YEAR.test(text))
    .map(({ text }) => Number(text));
  const first = Math.min(...years);
  return years.length < 2
    ? []
    : Array.from({ length: Math.max(...years) - first + 1 }, (_, at) => first + at);
}

/** `Werte in %: CDU: 2018 32,0, 2023 29,2; SPD: …`; `by`: which of the two names is said once. */
function spokenValues(values, unit, words, by = 'series') {
  const other = by === 'series' ? 'category' : 'series';
  const say = ({ value, from }) =>
    value === null ? words.unreadable : from === 'estimate' ? `${words.about} ${value}` : value;
  const rows = new Map();
  for (const value of values) {
    if (!rows.has(value[by])) rows.set(value[by], []);
    rows.get(value[by]).push([value[other], say(value)].filter(Boolean).join(' '));
  }
  const parts = [...rows].map(([name, entries]) =>
    [name, entries.join('; ')].filter(Boolean).join(': ')
  );
  return `${words.values}${unit ? ` (${unit})` : ''}: ${parts.join('. ')}.`;
}

const entryOf = value => ({
  series: tidy(value?.series),
  category: tidy(value?.category),
  value: tidy(typeof value?.value === 'number' ? String(value.value) : value?.value),
  from: ['label', 'estimate', 'unreadable'].includes(value?.from) ? value.from : 'label'
});

function chartWords(answer, { near = '', facts = {}, most = MAX_ALT_LENGTH }, words) {
  const given = (Array.isArray(answer.values) ? answer.values : []).map(entryOf);
  const { values, isWhole, missing } = checkedValues(given, facts);
  const labels = facts.labels || [];
  const canCompare = canBeCompared(given, labels, shownNumbers(labels, facts.legend || []));
  const allowed = new Set([
    // `four parties`: how many there are of something.
    ...[
      facts.legend || [],
      ...['series', 'category'].map(key => values.map(value => value[key]))
    ].map(list => new Set(list.filter(Boolean)).size),
    ...labels.flatMap(({ text }) => [sizeOf(text), ...numbersOf(text)]),
    ...numbersOf(`${facts.title || ''} ${near}`),
    ...yearsOf(labels),
    ...values.flatMap(({ value, category, series }) =>
      numbersOf(`${value ?? ''} | ${category} | ${series}`)
    )
  ]);
  const said = canCompare
    ? checkedSentences(tidy(answer.description), allowed)
    : { text: tidy(answer.description), isWhole: false };
  // Long names of many bars are said once each when that saves room.
  const lengthBy = by => spokenValues(values, tidy(answer.unit), words, by).length;
  const isLong = said.text.length + lengthBy('series') + 1 > most;
  const by = isLong && lengthBy('category') < lengthBy('series') ? 'category' : 'series';
  let list = values;
  let alt = '';
  // A list that is too long is cut between two values, never within one.
  for (;;) {
    const gone = missing + values.length - list.length;
    const note = gone === 1 ? words.oneMissing : gone ? words.missing(gone) : '';
    alt = [said.text, list.length ? spokenValues(list, tidy(answer.unit), words, by) : '', note]
      .filter(Boolean)
      .join(' ');
    if (alt.length <= most || !list.length) break;
    list = list.slice(0, -1);
  }
  const isComplete = isWhole && said.isWhole && list.length === values.length;
  return { alt, isSure: isComplete && !saysNoValue(alt, near) };
}

/** Letters of a word that says something. */
const MEANT = /\p{L}{4,}|\d[\d.,]*/gu;

/** Whether a description names an entry or a title, also in another order. */
function isNamed(text, said) {
  if (said.includes(lettersOf(text))) return true;
  const own = text.match(MEANT) || [];
  return own.length > 1 && own.every(word => said.includes(lettersOf(word)));
}

/**
 * The title and the scale in a drawing and each entry of its legend are said. What the model left
 * out is added from the file.
 */
function withLegend(alt, { legend = [], scale, inside, title }, words) {
  const said = lettersOf(alt);
  const missing = legend.filter(entry => lettersOf(entry) && !isNamed(entry, said));
  const isAll = missing.length > 0.5 * legend.length;
  const hasTitle = !inside || isNamed(inside, said) || lettersOf(title || '') === lettersOf(inside);
  const parts = [
    hasTitle ? '' : `${words.title}: ${inside}.`,
    alt,
    missing.length ? `${isAll ? words.legend : words.more}: ${missing.join('; ')}.` : '',
    scale && !said.includes(lettersOf(scale)) ? `${words.scale}: ${scale}.` : ''
  ];
  return parts.filter(Boolean).join(' ');
}

/** The text of a drawing that is more than names: a date, an address, paragraphs. */
function textIn({ labels: all = [], legend = [], inside = '', isMap }) {
  // A map has hundreds of names and few sentences: only those are quoted.
  const known = lettersOf([...legend, inside].join(' '));
  const others = isMap ? all.filter(({ text }) => !known.includes(lettersOf(text))) : all;
  const long = others.filter(({ text }) => text.split(/\s+/).length >= SENTENCE_WORDS);
  const labels = isMap && long.length <= MOST_LONG * others.length ? long : all;
  const words = labels.flatMap(({ text }) => text.split(/\s+/)).filter(word => lettersOf(word));
  const isText =
    words.length <= FEW_WORDS ||
    labels.some(({ text }) => text.split(/\s+/).length >= SENTENCE_WORDS);
  return isText ? { words, text: labels.map(({ text }) => text).join(' ') } : null;
}

function contentWords(answer, { facts = {} }, words) {
  const said = tidy(answer.description);
  const found = textIn(facts);
  if (!said || !found?.words.length) return { alt: said, isSure: true };
  const letters = lettersOf(said);
  const missing = found.words.filter(word => !letters.includes(lettersOf(word)));
  if (missing.length <= MOST_MISSING * found.words.length) return { alt: said, isSure: true };
  // The file knows its own letters better than anybody who looks at them.
  return { alt: `${said} ${words.text}: „${found.text}“`, isSure: true };
}

/**
 * The answer of the model as `repairPdf` takes it, or null when it is none.
 *
 * @param {string|Object} content
 * @param {Object|string} [picture] - `{ near, facts, language }`; `facts` as `engine/chartFacts.js`
 *   finds them. A string is `near`, the words around the picture.
 */
export function wordsOf(content, picture = {}) {
  const {
    near = '',
    facts = {},
    language = 'de'
  } = typeof picture === 'string' ? { near: picture } : picture;
  const answer = typeof content === 'string' ? extractJson(content) : content;
  if (!answer || typeof answer !== 'object') return null;
  // A picture nobody is told about must be a clear case.
  if (answer.kind === 'decoration' && answer.sure === true && !facts.labels?.length) {
    return { decorative: true, by: 'model' };
  }
  const say = answer.kind === 'chart' ? chartWords : contentWords;
  const spoken = more => {
    const { alt: said, isSure } = say(answer, { near, facts, ...more }, wordsIn(language));
    return { said, isSure, alt: said && withLegend(said, facts, wordsIn(language)) };
  };
  let { said, isSure, alt } = spoken();
  if (!said) return null;
  // The legend is not cut off for the last values.
  if (alt.length > MAX_ALT_LENGTH) {
    ({ alt, isSure } = spoken({ most: MAX_ALT_LENGTH - (alt.length - said.length) }));
  }
  const isWhole = alt.length <= MAX_ALT_LENGTH && answer.kind !== 'decoration';
  return {
    alt: alt.slice(0, MAX_ALT_LENGTH),
    confidence: answer.sure === true && isSure && isWhole ? SURE : UNSURE,
    by: 'model'
  };
}
