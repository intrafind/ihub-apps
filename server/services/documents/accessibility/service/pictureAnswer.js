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
import { SCALE_BAR } from '../engine/gatherMaps.js';
import { againstCurves } from './curveCheck.js';
import { measuredDiagram, seenDiagram } from './diagramAnswer.js';
import { mapWords } from './mapAnswer.js';

/** `repairPdf` asks a person below 0.7. */
const SURE = 0.9;
export const UNSURE = 0.4;
/** With fewer numbers of its own in the file, a chart is a picture nobody can compare with. */
const FEWEST_NUMBERS = 3;
/** Values one description can hold. */
const MOST_VALUES = 250;
/** Letters of a description. A chart whose values stand in the file gets all that can be kept. */
const USUAL_LENGTH = 2000;
/** Values that are said together for one name: `Rom 38 und 49`. */
const MOST_TOGETHER = 4;
/** Numbers at the marks of a map that are summed up, and how many of them the model has to name. */
const MANY_MARKS = 8;
const FEWEST_NAMED = 2;
const FEWEST_UNNAMED = 5;
/** Numbers and dates that are taken from a text box. */
const MOST_FROM_BOX = 12;
/** Share of the words in a drawing that a description may leave out. */
const MOST_MISSING = 0.1;
/** Words in one line of a drawing that are a text and no name on a map. */
const SENTENCE_WORDS = 5;
const FEW_WORDS = 25;
/** Numbers in a picture without a word. More are those of a grid. */
const MOST_NUMBERS = 8;
/** Letters of a logo. A shorter description counts as none. */
const FEW_LETTERS = 3;
/** Share of the names of a map that are longer. More is a page of information. */
const MOST_LONG = 0.1;
/** `258,8 Mio. t` is no name of a series. */
const AMOUNT =
  /^[-−–+]?\d[\d.,\s]*(?:(?:Tsd|Mio|Mill|Mrd)\.?\s?)?(?:€|EUR|Euro|%|t|kg|km|ha|m|mm|[kMGT]Wh)$/u;
/** `Unternehmen in %`: what an axis counts, and in which unit. */
const COUNTED = /^\p{Lu}[\p{L}\s/()-]{3,50}\s(?:in|je)\s\S.{0,15}$/u;
/** A series with values at so many names shows that another one with a single value has a gap. */
const FEWEST_IN_SERIES = 3;
/** How far a value read from the axis may lie beyond its last number. */
const BEYOND_AXIS = 0.1;

/** A number with its sign; the ordinal of a quarter or a chapter is one too. */
const NUMBERS = /(?<![\p{L}\d.,])[-−–]?\d(?:[\d.,’']|\s(?=\d{3}(?!\d)))*\d|(?<![\d.,])[-−–]?\d/gu;
const ABOUT =
  /(?:etwa|ungefähr|rund|knapp|gut|circa|ca\.|geschätzt|about|around|roughly|approximately|estimated)\s*$/iu;
/** `etwa 2,0 bis 2,2`: the second number is no exact one either. */
const TO = /\d[\d.,]*\s?%?\s*(?:bis|to|und|and|[-–])\s*$/iu;
const YEAR = /^(?:19|20)\d\d$/;
/** A date, or a number with the word it counts, in a text. */
const MONTH =
  '(?:Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember|January|February|March|May|June|July|October|December)';
const DATE_OR_AMOUNT = new RegExp(
  `(?<![\\p{L}\\d.,/§-])(?:\\d{1,2}\\.\\s?\\d{1,2}\\.\\s?(?:19|20)\\d\\d` +
    `|(?:(?:\\d{1,2}\\.?\\s)?${MONTH}\\s|(?:Ende|Anfang|Mitte|Stand|[Ee]nd of|[Ss]tart of)\\s)?(?:19|20)\\d\\d(?![\\d.,]*\\d)` +
    `|(?:(?:circa|ca\\.|rund|etwa|knapp|über|about|around|over)\\s)?[-+−–]?\\d+(?:[.,]\\d+)*(?:\\s\\d{3}(?!\\d))*\\s?(?:%|€|(?:(?:Mio|Mrd|Tsd)\\.?\\s?)?(?:€|(?!(?:und|oder|bis|rund|circa|etwa|in|im|am|der|die|das|and|or|to|of|the|about)(?!\\p{L}))\\p{L}[\\p{L}²³-]+)))`,
  'gu'
);
/** Before a number that names something and counts nothing. */
const NAMES_NUMBER = /(?:§§?|Nr\.|No\.|DIN|Abs\.|Art\.|Abb\.|Seite|page|Tel\.?:?)\s*$/iu;
/** A sentence that breaks off: after a comma, a hyphen or a word that needs another one. */
const BROKEN_OFF =
  /(?:[,;:(–-]|(?<!\p{L})(?:sodass|dass|weil|und|oder|sowie|der|die|das|den|dem|des|ein|eine|einer|mit|für|von|zur|zum|that|because|and|or|the|an|of|with|for|to))$/iu;
const YEARS = /(?<!\d)(?:19|20)\d\d(?!\d)/g;
/** A number that is no year. */
const VALUE = /(?<![\d.,])(?!(?:19|20)\d\d(?![\d.,]*\d))\d/;

/** Says of one that it is more or less than all others. */
const EXTREME =
  /(?<!\p{L})(?:(?:zweit|dritt)?(?:höchst|niedrigst|größt|kleinst|längst|kürzest|geringst|stärkst|schwächst|wenigst)\p{L}{0,3}|meisten|Höhepunkt|Tiefpunkt|Spitzenwert|Maximum|Minimum|highest|lowest|longest|shortest|largest|smallest|biggest|greatest|most|least|peaks?)(?!\p{L})/iu;

const WORDS = {
  de: {
    legend: 'Legende',
    more: 'Auch in der Legende',
    places: 'Zuordnung',
    measuredPlaces: 'Farbe der Fläche am Namen',
    openPlaces: (names, count) =>
      `Nicht sicher zuzuordnen: ${names.join(', ')}${count > names.length ? ` und ${count - names.length} weitere` : ''}.`,
    valuesAt: 'Zahlen an den Orten',
    pins: 'Zahlen auf den Zeichen der Karte',
    partOf: '(teils)',
    onlyAtName:
      'Die Karte hat mehr farbige Flächen als Namen: Genannt ist die Farbe der Fläche am Namen, andere Teile des Gebiets können eine andere haben.',
    pairsAt: 'Zahlen an den Orten, die zweite steht jeweils in Klammern',
    withoutClass: (names, count) =>
      names.length
        ? `Ohne Zuordnung: ${names.join(', ')}${count > names.length ? ` und ${count - names.length} weitere` : ''}.`
        : `Auf der Karte stehen ${count} weitere Namen.`,
    moreNames: (names, count) =>
      `Weitere Namen auf der Karte: ${names.join(', ')}${count > names.length ? ` und ${count - names.length} weitere` : ''}.`,
    moreNumbers: count =>
      count === 1
        ? 'Eine weitere Zahl der Karte ist hier nicht genannt.'
        : `Etwa ${count} weitere Zahlen der Karte sind hier nicht genannt.`,
    inBrackets: number => `in Klammern ${number}`,
    openValues: (numbers, count) =>
      `Zahlen, deren Ort nicht sicher ist: ${numbers.join('; ')}${count > numbers.length ? ` und ${count - numbers.length} weitere` : ''}.`,
    openSigns: names => `Weitere Zeichen nicht sicher bei: ${names.join(', ')}.`,
    scale: 'Maßstab',
    title: 'Titel im Bild',
    values: 'Werte',
    about: 'etwa',
    unreadable: 'nicht lesbar',
    unprinted: 'ohne lesbare Zahl im Bild',
    text: 'Text im Bild',
    lettering: said => `Schriftzug „${said}“`,
    box: 'Textfeld im Bild',
    besides: list => `Im Bild steht auch: ${list}.`,
    marks: (count, high, low) =>
      `Zahlen im Bild: ${count}, die höchste ist ${high}, die niedrigste ${low}.`,
    and: ' und ',
    quoted: name => `„${name}“`,
    bars: (isUpright, highest, lowest) => {
      const [most, least, same] = isUpright
        ? ['höchsten', 'niedrigsten', 'hohe']
        : ['längsten', 'kürzesten', 'lange'];
      if (highest && lowest)
        return `am ${most} ist der Balken bei ${highest}, am ${least} bei ${lowest}`;
      const [sure, open] = highest ? [most, least] : [least, most];
      return `am ${sure} ist der Balken bei ${highest || lowest}, am ${open} sind mehrere etwa gleich ${same} Balken`;
    },
    allUnreadable: count => `alle ${count} Werte nicht lesbar`,
    pyramid: title => `Alterspyramide${title ? ` „${title}“` : ''}.`,
    sides: (left, right) => `Links steht ${left}, rechts ${right}.`,
    ages: (age, years) => (years > 1 ? `${age} bis ${age + years - 1} Jahren` : `${age} Jahren`),
    peak: (age, value) => `der längste Balken liegt bei ${age} (etwa ${value})`,
    dips: dips => `deutlich kürzer als davor und danach sind die Balken bei ${dips}`,
    dip: ({ age, value }) => `${age} (etwa ${value})`,
    largest: (name, age) => `${name} ist am größten bei ${age}`,
    including: name => `mit ${name}`,
    point: ',',
    agesOpen: 'Die Werte der einzelnen Altersjahre lassen sich hier nicht sicher ablesen.',
    open: isUpright =>
      `Welcher Balken am ${isUpright ? 'höchsten und welcher am niedrigsten' : 'längsten und welcher am kürzesten'} ist, lässt sich hier nicht sicher sagen.`,
    estimated: 'alle geschätzt',
    cut: 'Weitere Angaben fehlen hier.',
    gap: names => `Zu ${names} fehlen hier Werte.`,
    openShares: names => `Nicht sicher ist, wozu diese Anteile gehören: ${names}.`,
    oneMissing: 'Ein weiterer Wert fehlt hier.',
    missing: count => `${count} weitere Werte fehlen hier.`,
    someMissing: 'Einige weitere Werte fehlen hier.',
    entriesGone: count =>
      count === 1
        ? 'Ein weiterer Eintrag der Legende fehlt hier.'
        : `${count} weitere Einträge der Legende fehlen hier.`,
    chart: title => `Diagramm „${title}“.`,
    ownTitle: title => `„${title}“.`,
    inFrame: (title, list) => `Im Feld „${title}“: ${list}.`,
    underLines: (name, list) => `Unter „${name}“, mit Linien verbunden: ${list}.`,
    inColumn: (name, list) => `Unter „${name}“, in einer Spalte: ${list}.`,
    rightBelow: (name, list) => `Direkt unter „${name}“: ${list}.`,
    joinedBoxes: names => `Mit einer Linie verbunden: ${names.join(', ')}.`,
    arrowsTo: (name, list, count) =>
      `Von „${name}“ ${count > 1 ? 'führen Pfeile' : 'führt ein Pfeil'} zu: ${list}.`,
    bothWays: names => `Mit einem Pfeil in beide Richtungen verbunden: ${names.join(', ')}.`,
    atLine: (said, label) => `${said} (am Pfeil steht „${label}“)`,
    joinedWith: (names, label) =>
      `Mit einer Linie verbunden, an der „${label}“ steht: ${names.join(', ')}.`,
    crossedLines: names =>
      `Linien kreuzen sich, nicht sicher ist, was sie verbinden: ${names.join(', ')}.`,
    maybeUnder: (name, list) => `Nicht sicher, aber wohl unter „${name}“: ${list}.`,
    openBoxes: list => `Felder, deren Verbindung nicht sicher ist: ${list}.`,
    otherTexts: list => `Weitere Texte im Bild: ${list}.`,
    notNamed: (count, name) => {
      const where = name ? ` unter „${name}“` : '';
      return count === 1
        ? `Ein weiteres Feld${where} ist hier nicht genannt.`
        : `${count} weitere Felder${where} sind hier nicht genannt.`;
    }
  },
  en: {
    legend: 'Legend',
    more: 'Also in the legend',
    places: 'Classes',
    measuredPlaces: 'Color of the area at the name',
    openPlaces: (names, count) =>
      `Class not certain: ${names.join(', ')}${count > names.length ? ` and ${count - names.length} more` : ''}.`,
    valuesAt: 'Numbers at the places',
    pins: 'Numbers on the signs of the map',
    partOf: '(partly)',
    onlyAtName:
      'The map has more colored areas than names: the color is that of the area at the name, and other parts of the region can have another one.',
    pairsAt: 'Numbers at the places, the second one stands in brackets',
    withoutClass: (names, count) =>
      names.length
        ? `Without a class: ${names.join(', ')}${count > names.length ? ` and ${count - names.length} more` : ''}.`
        : `The map has ${count} more names.`,
    moreNames: (names, count) =>
      `More names on the map: ${names.join(', ')}${count > names.length ? ` and ${count - names.length} more` : ''}.`,
    moreNumbers: count =>
      count === 1
        ? 'One more number of the map is not said here.'
        : `About ${count} more numbers of the map are not said here.`,
    inBrackets: number => `in brackets ${number}`,
    openValues: (numbers, count) =>
      `Numbers whose place is not certain: ${numbers.join('; ')}${count > numbers.length ? ` and ${count - numbers.length} more` : ''}.`,
    openSigns: names => `Other signs not certain at: ${names.join(', ')}.`,
    scale: 'Scale',
    title: 'Title in the picture',
    values: 'Values',
    about: 'about',
    unreadable: 'not readable',
    unprinted: 'without a readable number in the picture',
    text: 'Text in the picture',
    lettering: said => `Lettering “${said}”`,
    box: 'Text box in the picture',
    besides: list => `The picture also says: ${list}.`,
    marks: (count, high, low) =>
      `Numbers in the picture: ${count}, the highest is ${high}, the lowest ${low}.`,
    and: ' and ',
    quoted: name => `“${name}”`,
    bars: (isUpright, highest, lowest) => {
      const [most, least] = isUpright ? ['highest', 'lowest'] : ['longest', 'shortest'];
      if (highest && lowest) return `the bar is ${most} at ${highest} and ${least} at ${lowest}`;
      const [sure, open] = highest ? [most, least] : [least, most];
      return `the bar is ${sure} at ${highest || lowest}, and several bars of about the same size are the ${open}`;
    },
    allUnreadable: count => `none of the ${count} values is readable`,
    pyramid: title => `Age pyramid${title ? ` “${title}”` : ''}.`,
    sides: (left, right) => `On the left: ${left}, on the right: ${right}.`,
    ages: (age, years) => (years > 1 ? `ages ${age} to ${age + years - 1}` : `age ${age}`),
    peak: (age, value) => `the longest bar is at ${age} (about ${value})`,
    dips: dips => `clearly shorter than before and after are the bars at ${dips}`,
    dip: ({ age, value }) => `${age} (about ${value})`,
    largest: (name, age) => `${name} is largest at ${age}`,
    including: name => `with ${name}`,
    point: '.',
    agesOpen: 'The values of the single ages cannot be read for sure here.',
    open: isUpright =>
      `Which bar is the ${isUpright ? 'highest and which the lowest' : 'longest and which the shortest'} cannot be said for sure here.`,
    estimated: 'all estimated',
    cut: 'More details are missing here.',
    gap: names => `Values of ${names} are missing here.`,
    openShares: names => `It is not certain what these shares belong to: ${names}.`,
    oneMissing: 'One more value is missing here.',
    missing: count => `${count} more values are missing here.`,
    someMissing: 'Some more values are missing here.',
    entriesGone: count =>
      count === 1
        ? 'One more entry of the legend is missing here.'
        : `${count} more entries of the legend are missing here.`,
    chart: title => `Chart “${title}”.`,
    ownTitle: title => `“${title}”.`,
    inFrame: (title, list) => `In the field “${title}”: ${list}.`,
    underLines: (name, list) => `Below “${name}”, joined by lines: ${list}.`,
    inColumn: (name, list) => `Below “${name}”, in one column: ${list}.`,
    rightBelow: (name, list) => `Right below “${name}”: ${list}.`,
    joinedBoxes: names => `Joined by a line: ${names.join(', ')}.`,
    arrowsTo: (name, list, count) =>
      `${count > 1 ? 'Arrows lead' : 'An arrow leads'} from “${name}” to: ${list}.`,
    bothWays: names => `Joined by an arrow that points both ways: ${names.join(', ')}.`,
    atLine: (said, label) => `${said} (the arrow says “${label}”)`,
    joinedWith: (names, label) => `Joined by a line that says “${label}”: ${names.join(', ')}.`,
    crossedLines: names => `Lines cross, and what they join is not certain: ${names.join(', ')}.`,
    maybeUnder: (name, list) => `Not certain, but probably below “${name}”: ${list}.`,
    openBoxes: list => `Boxes whose connection is not certain: ${list}.`,
    otherTexts: list => `More text in the picture: ${list}.`,
    notNamed: (count, name) => {
      const where = name ? ` below “${name}”` : '';
      return count === 1
        ? `One more box${where} is not named here.`
        : `${count} more boxes${where} are not named here.`;
    }
  }
};
const wordsIn = language => WORDS[String(language).slice(0, 2).toLowerCase()] || WORDS.en;

/** An age pyramid, as a model or a title names it. */
const PYRAMID =
  /(?<!\p{L})(?:(?:Alters|Bevölkerungs)\p{L}*pyramiden?|(?:age|population) pyramids?)(?!\p{L})/iu;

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
  text.split(/(?<=[^\d\s]{3}[.!?]|\d{3,}[.!?]|[%€)“”"][.!?])\s+(?=[\p{Lu}„"“])/u);

/** Whether two names say the same: `Mieter` and `Mieterhaushalte (in %)` do not. */
const isSameName = (one, other) => lettersOf(one) === lettersOf(other);

/** A name in a label with its value: `Gymnasien; 33,5 %`, `Raps (22 %)`. */
const LEAST_NAME = 3;
const UNITS = /(?<!\p{L})(?:Tsd|Mio|Mill|Mrd|EUR|Euro)(?!\p{L})/gu;
const GLUED = /^(\d{1,3}[.,]\d)(\d{1,3}[.,]\d)$/;
const PER_LINE = /(?<![\p{L}\d.,])[-−–]?\d[\d.,]*(?:\s\d{3}(?!\d))*/gu;

/**
 * The numbers a chart shows as values, each with the label it stands in. Of a label with words the
 * words are kept, as its number only proves a value of that name.
 */
function shownNumbers(labels, legend) {
  const shown = [];
  const texts = new Set(legend);
  // `0,51,0`: two numbers that stand close, where all others have one digit behind the comma.
  const own = labels.filter(({ isNumber, isAxis }) => isNumber && !isAxis);
  const isPlain = own.filter(({ text }) => /\d[.,]\d$/.test(text) && !GLUED.test(text)).length;
  for (const label of labels) {
    if (label.isAxis) continue;
    const numbers = label.text.match(PER_LINE) || [];
    const glued = isPlain && label.text.match(GLUED);
    if (glued) shown.push(...glued.slice(1).map(text => ({ text, size: valueOf(text) })));
    else if (label.isNumber && numbers.length < 2)
      shown.push({ ...label, size: valueOf(label.text) });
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

/** `0,` at the name of a value of `0,2`: its last digit is drawn apart. */
const isCutOff = ({ text, category }, value) =>
  Boolean(category) &&
  /^[-−–]?\d+,$/.test(text) &&
  value.value.startsWith(text) &&
  isSameName(category, value.category);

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
 * @returns {{ values: Object[], isWhole: boolean, missing: number, nameless: number,
 *   open: Object[], isCounted: boolean, isUnprinted: boolean, renamed: Set<string> }}
 *   `isUnprinted`: the values nobody could read have no number in the file. `isWhole`: each value is said, and the file can prove it. `missing`: values
 *   that were left out. `nameless`: how many nobody could read, not even their names. `open`: the
 *   numbers of the file that no value has. `isCounted`: `missing` is all that is missing. Values that
 *   somebody read off the axis are only some of those of a curve. `renamed`: series of the answer that
 *   the file has under another name.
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
  const renamed = new Set();
  let kept = [];
  const dropped = values.slice(MOST_VALUES);
  let isWhole = true;
  let nameless = 0;
  for (const value of values.slice(0, MOST_VALUES)) {
    if (
      value.from === 'unreadable' ||
      !VALUE.test(`${value.value} `.replace(/^(?=\d{4}\s$)/, '0'))
    ) {
      if (value.from === 'unreadable' && (value.series || value.category)) {
        kept.push({ ...value, value: null });
      } else if (value.from === 'unreadable') nameless += 1;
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
        (entry.size === size || isCutOff(entry, value)) &&
        (entry.words ? speaksOf(entry.words, value) : !contradicts(entry, value))
    );
    // Of two equal numbers, the one that the file ties to this name.
    const isOwn = ({ series, category }) =>
      [series, category].some(
        name => name && [value.series, value.category].some(said => isSameName(said, name))
      );
    const rank = entry => (isOwn(entry) ? 0 : entry.series || entry.category ? 2 : 1);
    const isCut = entry => Number(entry.size !== size);
    fitting.sort((a, b) => rank(a) - rank(b) || isCut(a) - isCut(b));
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
    const nameOf = (key, other) =>
      value[key] || (isSameName(label[key] || '', value[other]) ? '' : label[key]) || '';
    const named = {
      ...value,
      // In a round table the file knows both names of each number.
      ...(label.isInField
        ? { series: label.series, category: label.category }
        : { series: nameOf('series', 'category'), category: nameOf('category', 'series') })
    };
    provenBy.set(named, label);
    kept.push(named);
    if (label.isInField) renamed.add(value.series);
  }
  // A number the file ties to another curve is said of that one, at the year the model read.
  for (const value of dropped.filter(({ from }) => from === 'label')) {
    const ties = own.filter(
      label => label.isAtCurve && !used.has(label) && label.size === valueOf(value.value)
    );
    const names = [value.series, value.category];
    const at = names.findIndex(name => [...known.series].some(other => isSameName(other, name)));
    if (ties.length !== 1 || at < 0) continue;
    const [label] = ties;
    const named = { ...value, series: label.series, category: names[1 - at] };
    const isSaid = kept.some(
      other => isSameName(other.series, named.series) && isSameName(other.category, named.category)
    );
    if (isSaid) continue;
    used.add(label);
    provenBy.set(named, label);
    kept.push(named);
    dropped.splice(dropped.indexOf(value), 1);
    isWhole = false;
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
  if (kept.length || own.some(({ isInField }) => isInField)) {
    const isOnlyOne = ({ series, category }) =>
      own.filter(other => other.series === series && other.category === category).length === 1;
    for (const label of own) {
      if (used.has(label) || label.isSum || label.words || !label.category) continue;
      if ((legend.length && !label.series) || !isOnlyOne(label)) continue;
      const { text, series = '', category } = label;
      kept.push({ series, category, value: text, from: 'label' });
    }
  }
  // A number the file ties to a name is readable, also when the model could not say whose it is.
  kept = kept.map(value => {
    const names = [value.series, value.category].filter(Boolean);
    if (value.value !== null || !names.length) return value;
    const isOf = ({ series }) => series && names.some(name => isSameName(series, name));
    const ties = own.filter(label => isOf(label) && (names.length === 1 || !used.has(label)));
    // Of two values nobody could read, no one knows which one the number is.
    const [tie] = ties;
    const isOnlyOne =
      names.length === 1 ||
      kept.filter(
        other =>
          other.value === null &&
          [other.series, other.category].some(name => tie && isSameName(name, tie.series))
      ).length === 1;
    if (ties.length !== 1 || !isOnlyOne || tie.category || used.has(tie)) return value;
    used.add(ties[0]);
    const isWithUnit = kept.some(other => /%/.test(other.value));
    const text = isWithUnit ? ties[0].text : ties[0].text.replace(/\s?%$/, '');
    return { ...value, value: text, from: 'label' };
  });
  // Said twice is not left out. A bar that got another number from the file is not missing, but the
  // picture was not read well.
  const sayingOf = value =>
    kept.filter(other => other.series === value.series && other.category === value.category);
  const missing = wrong.length + dropped.filter(value => !sayingOf(value).length).length;
  const isTwice = value =>
    sayingOf(value).some(other => sizeOf(`${other.value}`) === sizeOf(value.value));
  isWhole &&= dropped.every(isTwice);
  // Numbers without any name, that nobody could read. Those the file has are not lost.
  const open = canCompare
    ? own.filter(label => !label.words && !used.has(label) && !YEAR.test(label.text))
    : [];
  const isCounted = !dropped.some(({ from }) => from === 'estimate');
  // Where each number of the file is said, one that nobody could read is not there.
  const isUnprinted =
    kept.some(({ value }) => value === null) &&
    canCompare &&
    !open.length &&
    !nameless &&
    [...used].filter(label => !label.words).length >= FEWEST_NUMBERS;
  return {
    values: kept,
    isWhole,
    isUnprinted,
    missing,
    nameless,
    open,
    isCounted,
    renamed
  };
}

/** Two ways to write one name: `Abholen` and `Abholen durch andere Personen`. */
const isLikeName = (one, other) => {
  const [short, long] = [lettersOf(one), lettersOf(other)].sort((a, b) => a.length - b.length);
  return short.length >= LEAST_NAME && short !== long && long.includes(short);
};

/**
 * Whether the answer may hold a measured bar under another name: a name like the one of its series or
 * its place, or already as many values as its series has bars. Such a bar is not said again.
 */
function isSaidOtherwise(bar, values, measured) {
  const isOfSeries = ({ series, category }) =>
    !bar.series || isSameName(series, bar.series) || isSameName(category, bar.series);
  const own = values.filter(isOfSeries);
  const others = values.filter(value => !own.includes(value));
  return (
    others.some(({ series }) => bar.series && isLikeName(series, bar.series)) ||
    own.some(({ category }) => isLikeName(category, bar.category)) ||
    own.length >= measured.filter(({ series }) => series === bar.series).length
  );
}

/**
 * The values with those of bars that were measured in the drawing: they stand in place of what
 * somebody read off the axis, and where a bar was left out.
 */
function withMeasured(values, { measured = [] }, words) {
  const isOf = (value, bar) => {
    const said = [value.series, value.category].filter(Boolean);
    return [bar.series, bar.category]
      .filter(Boolean)
      .every(name => said.some(other => isSameName(other, name)));
  };
  const known = value => measured.find(bar => isOf(value, bar));
  // An answer that knows none of the bars speaks of something else.
  if (!values.some(known)) return values;
  const textOf = ({ value }) => String(value).replace('.', words.point);
  const said = values.map(value => {
    const bar = value.from === 'label' && value.value !== null ? null : known(value);
    return bar ? { ...value, value: textOf(bar), from: 'estimate' } : value;
  });
  const left = measured
    .filter(
      bar => !values.some(value => isOf(value, bar)) && !isSaidOtherwise(bar, values, measured)
    )
    .map(bar => ({
      series: bar.series,
      category: bar.category,
      value: textOf(bar),
      from: 'estimate'
    }));
  return [...said, ...left];
}

/**
 * The series that have only one value while another one has many, and those of the legend that have
 * none. Not where each number of the file is said: then the chart shows no more.
 */
function gapsIn(values, { legend = [] }, { open }) {
  const rows = Map.groupBy(
    values.filter(({ value }) => value !== null),
    ({ series }) => series
  );
  const most = Math.max(0, ...[...rows.values()].map(({ length }) => length));
  if (rows.has('') || most < FEWEST_IN_SERIES) return [];
  const isAllWritten = !open.length && values.every(({ from }) => from === 'label');
  const own = legend.filter(name => [...rows.keys()].some(series => isSameName(series, name)));
  // The entries of a legend can also be the names on the axis, and `Umsatz` is `Umsatz (Mio. €)`.
  const isKnown = name =>
    values.some(value =>
      [value.series, value.category].some(
        said => isSameName(said, name) || isSameName(said.replace(/\s\([^)]*\)$/, ''), name)
      )
    );
  const without = own.length
    ? legend.filter(name => lettersOf(name) && !AMOUNT.test(name) && !isKnown(name))
    : [];
  if (isAllWritten) return [];
  // A party that stood for the first time in the last year has one value, and no more.
  const lastYear = String(
    Math.max(
      ...values
        .map(({ category }) => category)
        .filter(name => YEAR.test(name))
        .map(Number)
    )
  );
  // An average stands at a name of its own, such as `1951–2023`, and has one value.
  const isOwnName = ({ series, category, from }) =>
    from === 'label' &&
    category &&
    !values.some(
      other =>
        other.series !== series &&
        rows.get(other.series)?.length > 1 &&
        isSameName(other.category, category)
    );
  const sparse = [...rows]
    .filter(([, own]) => own.length === 1 && own[0].category !== lastYear && !isOwnName(own[0]))
    .map(([series]) => series);
  return [...sparse, ...without];
}

/** The series of an answer of which no value is said. */
function silentIn(given, list) {
  const said = new Set(list.map(({ series }) => series));
  return [...new Set(given.map(({ series }) => series))].filter(
    series => series && !said.has(series)
  );
}

/** The sentences whose numbers stand in the file or in the values, or are said to be estimated. */
function checkedSentences(text, allowed) {
  const sentences = sentencesOf(text);
  const kept = sentences.filter(sentence =>
    [...sentence.matchAll(NUMBERS)].every(
      ({ 0: number, index }) =>
        allowed.has(sizeOf(number)) ||
        [sentence.slice(0, index), sentence.slice(0, index).replace(TO, '')].some(before =>
          ABOUT.test(before)
        )
    )
  );
  return { text: kept.join(' '), isWhole: kept.length === sentences.length };
}

/**
 * Without the sentences that name a highest or lowest bar nobody could measure. One with a number of
 * the file, other than a year, speaks of what is written.
 */
function withoutGuesses({ text, isWhole }, labels) {
  const own = new Set(
    labels
      .filter(({ text: label, isAxis }) => !isAxis && VALUE.test(label))
      .flatMap(({ text: label }) => numbersOf(label.replace(YEARS, '')))
  );
  const sentences = sentencesOf(text);
  const kept = sentences.filter(
    sentence =>
      !EXTREME.test(sentence) || numbersOf(sentence.replace(YEARS, '')).some(size => own.has(size))
  );
  return { text: kept.join(' '), isWhole: isWhole && kept.length === sentences.length };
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

const unreadable = (count, words) => (count ? words.allUnreadable(count) : words.unreadable);

/** `Strom: 205 Mio. t` as `Strom (205 Mio. t)`: the number of a name is not the value behind it. */
function apart(name) {
  const [, own, amount] = name.match(/^(.*\p{L}[^:]*):\s(\d.*)$/u) || [];
  return own && AMOUNT.test(amount) ? `${own} (${amount})` : name;
}

/** `Werte in %: CDU: 2018 32,0, 2023 29,2; SPD: …`; `by`: which of the two names is said once. */
function spokenValues(values, unit, words, by = 'series') {
  const other = by === 'series' ? 'category' : 'series';
  const say = ({ value, from, count }) =>
    value === null
      ? unreadable(count, words)
      : from === 'estimate'
        ? `${words.about} ${value}`
        : value;
  const rows = new Map();
  for (const value of values) {
    if (!rows.has(value[by])) rows.set(value[by], []);
    rows.get(value[by]).push([apart(value[other]), say(value)].filter(Boolean).join(' '));
  }
  const parts = [...rows].map(([name, entries]) =>
    [name, entries.join('; ')].filter(Boolean).join(': ')
  );
  return `${words.values}${unit ? ` (${unit})` : ''}: ${parts.join('. ')}.`;
}

/** `Skopje – material help` as its two names. */
const PARTS = /^(.+?)\s[–—-]\s(.+)$/u;

/**
 * The same names with the same few measures: `Rom` with `Vertrauen` and `Sicherheit`. Such values
 * are said name by name, and the measures only once.
 *
 * @returns {{ groups: Object[], rest: Object[] }|null} A group has a `name`, its `columns`, and its
 *   `rows` as pairs of a name and its values in the order of the columns.
 */
function togetherOf(values) {
  const ways = [
    ({ series, category }) => ({ group: '', row: category, column: series }),
    ({ series, category }) => {
      const [, row, column] = category.match(PARTS) || [];
      return { group: series, row, column };
    }
  ];
  let best = null;
  for (const way of ways) {
    const groups = new Map();
    const rest = [];
    for (const value of values) {
      const { group, row, column } = way(value);
      if (!row || !column) {
        rest.push(value);
        continue;
      }
      if (!groups.has(group))
        groups.set(group, { name: group, columns: new Set(), rows: new Map() });
      const { columns, rows } = groups.get(group);
      columns.add(column);
      if (!rows.has(row)) rows.set(row, new Map());
      if (rows.get(row).has(column)) rest.push(value);
      else rows.get(row).set(column, value);
    }
    const found = [];
    for (const { name, columns, rows } of groups.values()) {
      const isFew = columns.size > 1 && columns.size <= MOST_TOGETHER;
      const whole = [];
      for (const [row, cells] of rows) {
        if (isFew && cells.size === columns.size) {
          whole.push([row, [...columns].map(column => cells.get(column))]);
        } else rest.push(...cells.values());
      }
      if (whole.length) found.push({ name, columns: [...columns], rows: whole });
    }
    if (found.length && (!best || rest.length < best.rest.length)) best = { groups: found, rest };
  }
  return best && { ...best, rest: values.filter(value => best.rest.includes(value)) };
}

/** `one, two and three` */
const listOf = (texts, words) =>
  texts.length < 2 ? texts.join('') : `${texts.slice(0, -1).join(', ')}${words.and}${texts.at(-1)}`;

/** As `spokenValues`, name by name: `Capital cities, material help und trust: Rom 38 und 49; …`. */
function spokenTogether(values, unit, words) {
  const together = togetherOf(values);
  if (!together) return null;
  const { groups, rest } = together;
  const areEstimated = values.every(({ value, from }) => value !== null && from === 'estimate');
  const say = ({ value, from, count }) =>
    value === null
      ? unreadable(count, words)
      : from === 'estimate' && !areEstimated
        ? `${words.about} ${value}`
        : value;
  const parts = groups.map(({ name, columns, rows }) => {
    const entries = rows.map(([row, cells]) => `${row} ${listOf(cells.map(say), words)}`);
    return `${[name, listOf(columns, words)].filter(Boolean).join(', ')}: ${entries.join('; ')}`;
  });
  for (const [name, own] of Map.groupBy(rest, ({ series }) => series)) {
    const entries = own.map(value => [value.category, say(value)].filter(Boolean).join(' '));
    parts.push([name, entries.join('; ')].filter(Boolean).join(': '));
  }
  const head = [unit, areEstimated ? words.estimated : ''].filter(Boolean).join(', ');
  return `${words.values}${head ? ` (${head})` : ''}: ${parts.join('. ')}.`;
}

/**
 * The values in packs that are left out together, those that matter most first: the highest, the
 * lowest, the first and the last of each series.
 */
function byWeight(values) {
  const together = togetherOf(values);
  const columnOf = new Map();
  const packs = [];
  for (const { name, columns, rows } of together?.groups || []) {
    for (const [, cells] of rows) {
      packs.push(cells);
      cells.forEach((cell, at) => columnOf.set(cell, `${name}|${columns[at]}`));
    }
  }
  packs.push(...(together?.rest || values).map(value => [value]));
  const seriesOf = value => columnOf.get(value) ?? value.series;
  const weighty = new Set();
  for (const own of Map.groupBy(
    values.filter(({ value }) => value !== null),
    seriesOf
  ).values()) {
    const sorted = [...own].sort((a, b) => valueOf(a.value) - valueOf(b.value));
    for (const value of [sorted.at(-1), sorted[0], own[0], own.at(-1)]) weighty.add(value);
  }
  const isWeighty = pack => pack.some(value => weighty.has(value));
  const isRead = pack => pack.some(({ value }) => value !== null);
  const rank = pack => (isWeighty(pack) ? 0 : isRead(pack) ? 1 : 2);
  return packs.sort((a, b) => rank(a) - rank(b));
}

const entryOf = value => ({
  series: tidy(value?.series),
  category: tidy(value?.category),
  value: tidy(typeof value?.value === 'number' ? String(value.value) : value?.value),
  from: ['label', 'estimate', 'unreadable'].includes(value?.from) ? value.from : 'label'
});

/**
 * The values without those that are `not readable` although the text says them, and with one entry
 * for a series of which nothing is readable.
 */
function withoutContradiction(values, { open, nameless, missing }, text) {
  const said = new Set(numbersOf(text));
  const isAllSaid = open.length > 0 && open.every(({ size }) => said.has(Math.abs(size)));
  const sentences = sentencesOf(text);
  const isSaid = ({ series, category }) =>
    sentences.some(
      sentence =>
        [series, category].every(name => lettersOf(sentence).includes(lettersOf(name))) &&
        numbersOf(sentence).some(size => open.some(label => Math.abs(label.size) === size))
    );
  const kept = values.filter(value => value.value !== null || !isSaid(value));
  const rows = Map.groupBy(kept, ({ series }) => series);
  return {
    missing: missing + (isAllSaid ? 0 : nameless),
    values: [...rows].flatMap(([series, own]) =>
      series && own.length > 1 && own.every(({ value }) => value === null)
        ? [{ series, category: '', value: null, count: own.length }]
        : own
    )
  };
}

/** What is said of an age pyramid: never the value of an age that somebody read by eye. */
function pyramidWords(answer, { facts, near }, words) {
  const { pyramid, labels = [], title = facts.inside } = facts;
  const head = words.pyramid(title);
  if (!pyramid) {
    const allowed = new Set([
      ...labels.flatMap(({ text }) => numbersOf(text)),
      ...numbersOf(`${title || ''} ${near}`)
    ]);
    const said = checkedSentences(tidy(answer.description), allowed);
    const { text } = withoutGuesses(said, []);
    return {
      alt: [PYRAMID.test(text) ? '' : head, text, words.agesOpen].filter(Boolean).join(' '),
      isSure: false
    };
  }
  const { years, sides } = pyramid;
  const at = ({ age, value }) => ({
    age: words.ages(age, years),
    value: String(value).replace('.', words.point)
  });
  const parts = sides.map(({ name, peak, dips, more }) => {
    const { age, value } = at(peak);
    const said = [
      words.peak(age, value),
      dips.length ? words.dips(listOf(dips.map(at).map(words.dip), words)) : '',
      more ? words.largest(more.name, words.ages(more.age, years)) : ''
    ];
    const whole = more ? `${name} (${words.including(more.name)})` : name;
    return `${whole}: ${said.filter(Boolean).join('; ')}.`;
  });
  const [left, right] = sides.map(({ name }) => name);
  return {
    alt: [head, words.sides(left, right), ...parts].join(' '),
    isSure: true,
    isMeasured: true
  };
}

/** The percent in a label: `692; 77 %`. */
const shareOf = text => valueOf(text.match(/[\d.,]+(?=\s?%)/)?.[0] ?? text);

/** The unit of the values with what they count, when one label says it and the sentence does not. */
function countedIn(unit, { labels = [], legend = [], bars, title = '' }, said) {
  const own = [
    ...new Set(
      labels
        .filter(({ text, isNumber }) => !isNumber && COUNTED.test(text) && !legend.includes(text))
        .map(({ text }) => text)
    )
  ];
  const isKnown = lettersOf(`${said} ${title}`).includes(lettersOf((own[0] || '').split(/\s/)[0]));
  const isNameOfBar = (bars?.rows || []).some(({ highest, lowest }) =>
    [...highest, ...lowest].includes(own[0])
  );
  if (own.length !== 1 || isKnown || isNameOfBar || !own[0].endsWith(unit)) return unit;
  return own[0];
}

function chartWords(answer, { near = '', facts = {}, taken = 0 }, usual) {
  const names = [answer.description, facts.title, facts.inside].map(tidy);
  if (facts.pyramid || names.some(name => PYRAMID.test(name))) {
    return pyramidWords(answer, { facts, near }, usual);
  }
  const given = (Array.isArray(answer.values) ? answer.values : []).map(entryOf);
  const checked = checkedValues(given, facts);
  const words = checked.isUnprinted ? { ...usual, unreadable: usual.unprinted } : usual;
  const wrong = new Set(againstMeasured(checked.values, facts));
  const read = checked.values.filter(value => !wrong.has(value));
  const trusted = withMeasured(read, facts, words);
  const gaps = gapsIn(trusted, facts, checked);
  const isWhole = checked.isWhole && !wrong.size && !gaps.length;
  const labels = facts.labels || [];
  const canCompare = canBeCompared(given, labels, shownNumbers(labels, facts.legend || []));
  const room = canCompare ? MAX_ALT_LENGTH : USUAL_LENGTH;
  const most = room - taken;
  const allowed = new Set([
    // `four parties`: how many there are of something.
    ...[
      facts.legend || [],
      ...['series', 'category'].map(key => trusted.map(value => value[key]))
    ].map(list => new Set(list.filter(Boolean)).size),
    ...labels.flatMap(({ text }) => [sizeOf(text), ...numbersOf(text)]),
    ...numbersOf(`${facts.title || ''} ${near}`),
    // `Ost09/2023`: a line of a title can end without a space.
    ...(`${facts.title || ''} ${facts.inside || ''}`.match(/\d[\d.,]*/g) || []).map(valueOf),
    ...yearsOf(labels),
    ...trusted.flatMap(({ value, category, series }) =>
      numbersOf(`${value ?? ''} | ${category} | ${series}`)
    )
  ]);
  const compared = canCompare
    ? checkedSentences(tidy(answer.description), allowed)
    : { text: tidy(answer.description), isWhole: false };
  const sentences = facts.bars && !facts.bars.rows ? withoutGuesses(compared, labels) : compared;
  // Without a sentence nobody knows what the values count.
  const said =
    !sentences.text && facts.title && trusted.length
      ? { ...sentences, text: words.chart(facts.title) }
      : sentences;
  const { values, missing } = withoutContradiction(trusted, checked, said.text);
  // Long names of many bars are said once each when that saves room.
  const unit = countedIn(tidy(answer.unit), facts, said.text);
  const ways = [
    list => spokenValues(list, unit, words),
    list => spokenValues(list, unit, words, 'category'),
    list => spokenTogether(list, unit, words)
  ];
  const shortest = list =>
    ways
      .map(way => way(list))
      .filter(Boolean)
      .reduce((one, other) => (other.length < one.length ? other : one));
  const isLong = said.text.length + ways[0](values).length + taken + 1 > USUAL_LENGTH;
  let list = values;
  let alt = '';
  const openShares = (facts.openShares || []).filter(text =>
    values.some(({ value, from }) => from === 'label' && value && valueOf(value) === shareOf(text))
  );
  const unproven = openShares.length ? words.openShares(openShares.join(', ')) : '';
  // Estimated values say themselves that they are not exact.
  const open = facts.bars && !facts.bars.rows ? words.open(facts.bars.isUpright) : '';
  const packs = isLong ? byWeight(values) : [];
  // A list that is too long loses whole values, and the highest and the lowest last.
  for (;;) {
    const gone = missing + values.length - list.length;
    const isCounted =
      checked.isCounted && values.every(value => value.from === 'label' || list.includes(value));
    const note = !gone
      ? ''
      : !isCounted
        ? words.someMissing
        : gone === 1
          ? words.oneMissing
          : words.missing(gone);
    const silent = silentIn(given, list).filter(series => !checked.renamed.has(series));
    const without = [...new Set([...gaps, ...silent])];
    const gap = without.length ? words.gap(listOf(without.map(words.quoted), words)) : '';
    const spoken = list.length ? (isLong ? shortest : ways[0])(list) : '';
    alt = [said.text, spoken || open, unproven, gap, note].filter(Boolean).join(' ');
    if (alt.length <= most || !packs.length) break;
    const left = new Set(packs.pop());
    list = list.filter(value => !left.has(value));
  }
  const isAll = said.isWhole && !unproven && list.length === values.length;
  const atCurves = againstCurves(list, facts);
  // The axis only shows that such values can be right. The curves prove it.
  const isByEye =
    atCurves.wrong.length > 0 ||
    (!facts.bars &&
      !atCurves.isProven &&
      list.length > 0 &&
      list.every(({ from }) => from === 'estimate'));
  // What was measured says enough of bars nobody wrote a number at, and so does that it is open.
  return {
    alt,
    room,
    isSure: isWhole && isAll && !isByEye && (Boolean(facts.bars) || !saysNoValue(alt, near))
  };
}

/** `Maßstabsbalken 0 bis 50 km`: large print, and nothing that was measured. */
const SCALE = /(?:Maßstab\p{L}*|(?<!\p{L})scale(?!\p{L}))(?:(?![;„“”"]|[.,]\s).){0,40}/giu;
/** A number with a unit of length, area or volume. */
const MEASURED = /\d\s?(?:m²|m2|m³|m3|km|mm|cm|m|ha)(?![\p{L}\d])/u;
/** Letters of a word that says something. */
const MEANT = /\p{L}{4,}|\d[\d.,]*/gu;

/** Whether a description names an entry or a title, also in another order. */
function isNamed(text, said) {
  if (said.includes(lettersOf(text))) return true;
  const own = text.match(MEANT) || [];
  return own.length > 1 && own.every(word => said.includes(lettersOf(word)));
}

/**
 * The numbers and dates of the text boxes on a picture that a description leaves out, each with the
 * word it counts.
 */
function fromBoxes(alt, { boxes = [], labels = [], isMap }) {
  if (!isMap) return [];
  // A line that begins with a number is the name of a place with its value.
  const long = labels.filter(
    ({ text }) => text.split(/\s+/).length >= SENTENCE_WORDS && !/^[-+−–]?\d/.test(text)
  );
  const said = new Set(numbersOf(alt));
  const found = [];
  for (const text of [...boxes, ...long.map(label => label.text)]) {
    for (const { 0: part, index } of text.matchAll(DATE_OR_AMOUNT)) {
      const numbers = numbersOf(part);
      // A year alone says nothing.
      if (YEAR.test(part) || NAMES_NUMBER.test(text.slice(0, index))) continue;
      if (numbers.every(number => said.has(number))) continue;
      numbers.forEach(number => said.add(number));
      found.push(part);
    }
  }
  return found.slice(0, MOST_FROM_BOX);
}

/** Where the numbers come from, of when they are, and what a remark below says. */
const SOURCE =
  /^\W*(?:(?:Daten)?quellen?|Datenbasis|Daten|Stand|Grafik|Karte|Kartengrundlage|Kartographie|Bearbeitung|Entwurf|Herausgeber|Anmerkung(?:en)?|Hinweis|Basis|Sources?|Data|Notes?|As of)\s?:|^\s?(?:©|\(c\))|^\*+\)?\s?\p{L}|^\d\)\s\p{L}/iu;
/** `Abb. 12:` before the title of a picture. */
const NUMBER_OF_FIGURE =
  /^\W*(?:Abb(?:ildung)?|Bild|Fig(?:ure)?|Grafik|Graphik|Karte|Diagramm|Chart|Schaubild)\.?\s*\d[\d.\-–/]*\s*[:.–-]?\s*/iu;
const yearsIn = text => text.match(YEARS) || [];
/** What the numbers count: `Anteil in %`, `Umsatz (Mio. €)`, `Index 2008 = 100`. */
const MEASURE =
  /(?<!\p{L})(?:in|je|pro|per)\s(?:%|Prozent|percent|\d[\d.\s]*|T€|EUR|Euro|Tsd|Tausend|Mio|Mrd)|[([](?:in\s)?(?:%|€|EUR|Euro|Tsd|Mio|Mrd|Mill|T€)[^)\]]*[)\]]|(?<!\p{L})(?:Index|Basis)\b.*=\s?100/iu;
/** A title mostly names its year or its month. */
const DATED = new RegExp(`(?:${MONTH}\\s)?(?<!\\d)(?:19|20)\\d\\d(?!\\d)`, 'u');
/** `*HVFKW]WH`: letters of a font that says others than it shows. */
const GARBLED = /\p{L}[\][%#]\p{L}/u;
const FEWEST_LETTERS = 4;
const MOST_BESIDES = 8;
const LONGEST_BESIDES = 200;

/**
 * The lines of a drawing that say what all of it is about and that nobody would hear: its title, its
 * source and date, what its numbers count, its remarks.
 */
function besidesOf(alt, { labels = [], legend = [] }, near) {
  const heard = lettersOf(`${alt} ${near}`);
  const entries = lettersOf(legend.join(' '));
  // `Unternehmen in %` is heard where the sentence speaks of them and the values have their sign.
  const isMeasureSaid = text =>
    MEASURE.test(text) &&
    (!text.includes('%') || alt.includes('%')) &&
    (text.match(/\p{L}{4,}/gu) || []).every(word => heard.includes(lettersOf(word)));
  const years = new Set(labels.flatMap(({ text }) => yearsIn(text)));
  const isAbout = ({ text, isNumber, isAxis, series, category }) => {
    if (
      (isNumber && !YEAR.test(text)) ||
      isAxis ||
      series ||
      category ||
      text.length > LONGEST_BESIDES
    )
      return false;
    if (GARBLED.test(text)) return false;
    if (SOURCE.test(text) || MEASURE.test(text)) return true;
    // The year of all of it stands alone and is no name of a bar.
    if (YEAR.test(text)) return years.size === 1;
    const words = text.replace(YEARS, '').match(/\p{L}{3,}/gu) || [];
    return DATED.test(text) && words.join('').length >= FEWEST_LETTERS;
  };
  const found = labels
    .filter(isAbout)
    .map(({ text }) => tidy(text))
    .filter(
      text => !isNamed(text, heard) && !isMeasureSaid(text) && !entries.includes(lettersOf(text))
    );
  return [...new Set(found)].slice(0, MOST_BESIDES);
}

/** Of the words of a text: so many are heard when somebody says it in other words. */
const MOSTLY_HEARD = 0.6;

/** The texts that explain a part of a drawing and that nobody hears, each in full. */
function unheardNotes(alt, { notes = [] }) {
  const said = lettersOf(alt);
  const numbers = new Set(numbersOf(alt));
  return notes.filter(text => {
    const words = text.match(/\p{L}{4,}/gu) || [];
    const heard = words.filter(word => said.includes(lettersOf(word))).length;
    return heard < MOSTLY_HEARD * words.length || numbersOf(text).some(size => !numbers.has(size));
  });
}

/** Numbers with a unit, a sign or a decimal point count something; `12` on a map can be a house. */
const COUNTS = /[%‰€²³+−–]|^-|,\d|\p{L}{2}/u;
const MOST_LOOSE = 40;

/** The numbers on a map that count something and that nobody says, as their place is not known. */
function looseNumbers(
  alt,
  { labels = [], isMap, values = [], openValues = [], legend = [], scale }
) {
  if (!isMap || values.length || openValues.length) return [];
  const said = new Set([alt, ...legend, scale || ''].flatMap(numbersOf));
  const loose = labels.filter(
    ({ text, isNumber, isAxis }) =>
      isNumber && !isAxis && COUNTS.test(text) && !/^\(/.test(text) && !said.has(sizeOf(text))
  );
  const own = [...new Set(loose.map(({ text }) => tidy(text)))];
  return own.length >= MANY_MARKS / 2 ? own : [];
}

/** A word or a number of a label. */
const SAID = /\p{L}+|\d[\d.,]*\d|\d/gu;

/**
 * Whether each label and each number that stands in the picture as text is heard, but for the axis and
 * the scale. Without letters in the file nobody can tell.
 */
function isAllSaid(alt, { labels = [] }, near) {
  const own = labels.filter(
    ({ text, isAxis }) => !isAxis && lettersOf(text) && !SCALE_BAR.test(text)
  );
  if (!own.length) return false;
  const text = `${alt} ${near}`;
  const letters = lettersOf(text);
  const words = new Set((text.toLowerCase().match(SAID) || []).map(lettersOf));
  return own.every(({ text: label }) => {
    const parts = (label.toLowerCase().match(SAID) || []).map(lettersOf);
    // `Durchschnitts-` is a part of a word. `SP` must be heard as it is.
    const isPart = /\p{L}{4}/u.test(label) && letters.includes(lettersOf(label));
    return isPart || (parts.length > 0 && parts.every(part => words.has(part)));
  });
}

/** Numbers that count up from one are the keys of a legend. */
function areKeys(sizes) {
  const own = new Set(sizes);
  return [...own].every(Number.isInteger) && own.size >= 0.6 * Math.max(...own);
}

/**
 * How many numbers stand at the marks of a map, with the highest and the lowest one. Only where the
 * model names some of them for what they count: numbers of houses and plots have no highest one.
 */
function marksOf(alt, { labels = [], isMap, values = [] }, words) {
  // Said one by one.
  if (!isMap || values.length) return '';
  const unitOf = ({ text }) =>
    lettersOf(text.replace(NUMBERS, '')) + (/[%‰€°]/u.exec(text)?.[0] || '');
  const marks = labels.filter(
    ({ text, isNumber, isAxis, category }) => isNumber && !isAxis && !category && !YEAR.test(text)
  );
  const [own = []] = [...Map.groupBy(marks, unitOf).values()].sort((a, b) => b.length - a.length);
  const sizes = own.map(({ text }) => sizeOf(text));
  if (own.length < MANY_MARKS || areKeys(sizes)) return '';
  const said = new Set(numbersOf(alt));
  const all = [...new Set(sizes)];
  const named = all.filter(size => said.has(size)).length;
  if (named < FEWEST_NAMED || all.length - named < FEWEST_UNNAMED) return '';
  const sorted = [...own].sort((a, b) => valueOf(a.text) - valueOf(b.text));
  return words.marks(own.length, sorted.at(-1).text, sorted[0].text);
}

/** Which bars are the highest and the lowest, as it was measured in the drawing. */
function measured({ bars }, words) {
  const quoted = names => names.map(words.quoted).join(words.and);
  const parts = (bars?.rows || []).map(({ series, highest, lowest }) => {
    const said = words.bars(bars.isUpright, quoted(highest), quoted(lowest));
    return series ? `${series}: ${said}` : said[0].toUpperCase() + said.slice(1);
  });
  return parts.length ? `${parts.join('; ')}.` : '';
}

/** Values read by eye that say another bar is the highest or the lowest one. */
function againstMeasured(values, { bars }) {
  const isOf = (value, series, name) =>
    (!series || [value.series, value.category].some(own => isSameName(own, series))) &&
    [value.series, value.category].some(own => isSameName(own, name));
  return (bars?.rows || []).flatMap(({ series, highest, lowest }) => {
    const own = values.filter(
      ({ value, series: one, category }) =>
        value !== null && (!series || [one, category].some(name => isSameName(name, series)))
    );
    const sizes = own.map(({ value }) => valueOf(value));
    // Of bars to the left the longest one has the lowest number.
    const isTurned = !bars.isUpright && sizes.some(size => size < 0);
    const edges = [Math.max(...sizes), Math.min(...sizes)];
    if (isTurned) edges.reverse();
    const isWrong = [highest, lowest].some((names, at) => {
      const said = own.filter(value => names.some(name => isOf(value, series, name)));
      return said.length && said.every(({ value }) => valueOf(value) !== edges[at]);
    });
    return isWrong ? own : [];
  });
}

/**
 * The title and the scale in a drawing and each entry of its legend are said. What the model left
 * out is added from the file.
 */
function withLegend(alt, facts, words, near = '') {
  const { legend = [], scale, inside, title } = facts;
  // Of two charts with one sentence each, nobody hears which one is which year.
  const own = facts.isOneOfSeveral && title ? tidy(title).replace(NUMBER_OF_FIGURE, '') : '';
  const fromBox = fromBoxes(alt, facts);
  const said = lettersOf(alt);
  // `10`, `15`, `20` are the numbers of a scale.
  const isEntry = entry =>
    lettersOf(entry) &&
    (YEAR.test(entry) || !/^\d+$/.test(entry)) &&
    (facts.isMap || !AMOUNT.test(entry));
  const missing = legend.filter(entry => isEntry(entry) && !isNamed(entry, said));
  const isAll = missing.length > 0.5 * legend.length;
  const hasTitle = !inside || isNamed(inside, said) || lettersOf(title || '') === lettersOf(inside);
  const isHeard =
    !own ||
    own.length > LONGEST_BESIDES ||
    (isNamed(own, said) && yearsIn(own).every(year => alt.includes(year)));
  const isInside = inside && lettersOf(own).includes(lettersOf(inside));
  const parts = [
    isHeard ? '' : words.ownTitle(own.replace(/[.:\s]+$/, '')),
    hasTitle || (!isHeard && isInside) ? '' : `${words.title}: ${inside}.`,
    alt,
    measured(facts, words),
    marksOf(alt, facts, words),
    fromBox.length ? `${words.box}: ${fromBox.join('; ')}.` : '',
    missing.length ? `${isAll ? words.legend : words.more}: ${missing.join('; ')}.` : '',
    scale && !said.includes(lettersOf(scale)) ? `${words.scale}: ${scale}.` : ''
  ];
  const whole = parts.filter(Boolean).join(' ');
  const notes = unheardNotes(whole, facts);
  const lines = besidesOf(whole, facts, near).filter(
    line => !notes.some(note => lettersOf(note).includes(lettersOf(line)))
  );
  const besides = [...lines, ...notes].map(words.quoted);
  const loose = looseNumbers(whole, facts);
  const text = [
    whole,
    loose.length ? words.openValues(loose.slice(0, MOST_LOOSE), loose.length) : '',
    besides.length ? words.besides(besides.join('; ')) : ''
  ]
    .filter(Boolean)
    .join(' ')
    .replace(/(?<=\p{L}\.)\.(?=\s|$)/gu, '');
  return { text, isOpen: loose.length > 0 };
}

/** The text of a drawing that is more than names: a date, an address, paragraphs. */
function textIn({ labels: all = [], legend = [], inside = '', isMap }) {
  // A map has hundreds of names and few sentences: only those are quoted.
  const known = lettersOf([...legend, inside].join(' '));
  const others = isMap ? all.filter(({ text }) => !known.includes(lettersOf(text))) : all;
  const long = others.filter(({ text }) => text.split(/\s+/).length >= SENTENCE_WORDS);
  const labels = isMap && long.length <= MOST_LONG * others.length ? long : all;
  const words = labels.flatMap(({ text }) => text.split(/\s+/)).filter(word => lettersOf(word));
  // The numbers of a grid say nothing.
  const named = words.filter(word => /\p{L}{2}/u.test(word));
  if (words.length > MOST_NUMBERS && !named.length) return null;
  const isText =
    words.length <= FEW_WORDS ||
    labels.some(({ text }) => text.split(/\s+/).length >= SENTENCE_WORDS);
  return isText ? { words, text: words.join(' ') } : null;
}

/** The sentences on a map that neither the description nor its legend says, each on its own. */
function sentencesOn({ labels = [] }, said) {
  const isSentence = text =>
    text.split(/\s+/).filter(word => /\p{L}{2}/u.test(word)).length >= SENTENCE_WORDS;
  return labels
    .filter(({ text }) => isSentence(text) && !isNamed(text, said))
    .map(({ text }) => `„${text}“`);
}

/** Words before a colon that say what a picture is about. */
const FEWEST_BEFORE = 4;
/** `südlich`, `im Nordwesten`, `northern`, outside of what is quoted. Names have a capital: `Nord`. */
const COMPASS =
  /(?<!\p{L})(?:(?:nord|süd)(?:öst|west)?lich|(?:öst|west)lich|north|south|east|west|(?:Nord|Süd)(?:en|osten|westen)|Osten|Westen)/u;

/** `hängen an`, `mit Linien verbunden`, `führt die Linie zu`: who belongs to whom in a diagram. */
const LINK =
  /(?<!\p{L})(?:häng(?:t|en)|untersteh(?:t|en)|unterstellt|verbunden|verbinde[nt]|berichte[nt]|ohne (?:Verbindungs)?linien?|führ(?:t|en)(?=.*(?:Linie|Pfeil))|linked|connected|joined|reports? to|hangs? (?:on|from)|(?:lines?|arrows?) (?:leads?|runs?|goe?s?))(?!\p{L})/iu;
/** `Organigramm des Amtes` is enough to say what a diagram is. */
const FEWEST_IN_TITLE = 2;
/** Names on a map or a plan. */
const FEWEST_OWN = 3;
/** Of a description: what must be left of it without the sentences that were a guess. */
const MOST_OF_IT = 0.6;
/** Letters that the legend and the signs beside a text take. */
const ROOM_FOR_LEGEND = 100;
/** A model that counts more numbers than this does not count. */
const MOST_UNSAID = 999;

/**
 * The sentences that are no guess, and the start of one that becomes a guess behind a colon:
 * `Karte der Landkreise: Zunahmen vor allem im Süden` still says what it is about.
 */
function withoutSentences(text, isGuess, fewest = FEWEST_BEFORE) {
  const beforeGuess = sentence => {
    const parts = sentence.split(/(?<=[:;])\s+(?=[^„“"]*(?:„[^“]*“[^„“"]*)*$)/u);
    const at = parts.findIndex(isGuess);
    const start = parts.slice(0, at).join(' ').replace(/[:;]$/, '');
    return start.split(/\s+/).length >= fewest ? [`${start}.`] : [];
  };
  return sentencesOf(text)
    .flatMap(sentence => (isGuess(sentence) ? beforeGuess(sentence) : [sentence]))
    .join(' ');
}

/**
 * Without the sentences that say where north is, when no arrow points up. The words around the
 * picture can say it, and a sentence that stands alone is kept for a person to look at.
 */
function withoutCompass({ description, north }, { near, facts }) {
  const known = [near, facts.title, ...(facts.labels || []).map(({ text }) => text)].join(' ');
  const isGuess = sentence => {
    const [word] = sentence.replace(/„[^“]*“|"[^"]*"/gu, '').match(COMPASS) || [];
    return Boolean(word) && !known.toLowerCase().includes(word.toLowerCase());
  };
  const text = tidy(description);
  if (north === 'up' || !sentencesOf(text).some(isGuess)) return { description, isSure: true };
  const kept = north === undefined ? '' : withoutSentences(text, isGuess);
  // With most of its sentences gone, a picture is hardly described any more.
  const isCut = kept.length >= MOST_OF_IT * text.length;
  return { description: kept || description, isSure: false, isCut };
}

/**
 * The summary of a diagram without what it says about links: these are said from the lines in the
 * drawing, each with its proof.
 */
const withoutLinks = text =>
  withoutSentences(
    text,
    sentence => LINK.test(sentence.replace(/„[^“]*“|"[^"]*"/gu, '')),
    FEWEST_IN_TITLE
  );

/** Names beside the legend, the title and the scale. Without them only the model saw the places. */
function hasOwnNames({ labels = [], legend = [], inside = '', title = '' }) {
  const known = lettersOf([...legend, inside, title].join(' '));
  const names = labels.filter(
    ({ text, isNumber }) => !isNumber && lettersOf(text) && !known.includes(lettersOf(text))
  );
  return names.length >= FEWEST_OWN;
}

function contentWords(given, { near = '', facts = {}, taken = 0 }, words) {
  const compass = withoutCompass(given, { near, facts });
  const answer = { ...given, description: compass.description };
  const said = placedWords(answer, { near, facts, taken }, words);
  return {
    ...said,
    isSure: said.isSure && compass.isSure,
    // What was a guess is not said any more.
    isSureWhenAllSaid: said.isSure && Boolean(compass.isCut) && !said.isQuoted && hasOwnNames(facts)
  };
}

/** Numbers on a map that the model says it left out. Those in the file are counted there. */
export const unsaidNumbers = ({ unsaid }, { labels = [] } = {}) =>
  Number.isInteger(unsaid) && unsaid > 0 && !labels.some(({ isNumber }) => isNumber)
    ? Math.min(unsaid, MOST_UNSAID)
    : 0;

/** Whether each number that the model gave for a place is heard. */
function saysNumbersAt(alt, { places }) {
  const said = new Set(numbersOf(alt));
  return (Array.isArray(places) ? places : []).every(place =>
    numbersOf(tidy(place?.value)).every(number => said.has(number))
  );
}

/** Whether an answer says north or south where nobody knows which side that is. */
export const guessesCompass = (answer, { near = '', facts = {} }) =>
  answer.north !== undefined && !withoutCompass(answer, { near, facts }).isSure;

function placedWords(answer, { near, facts, taken = 0 }, words) {
  if (facts.diagram) {
    const summary = withoutLinks(tidy(answer.description));
    const left = MAX_ALT_LENGTH - summary.length - ROOM_FOR_LEGEND - taken;
    const { text, isSure } = measuredDiagram(answer, facts.diagram, words, left);
    return {
      alt: [summary, text].filter(Boolean).join(' '),
      // What is left of a summary that only said what hangs on what.
      isSure: isSure && Boolean(summary),
      room: MAX_ALT_LENGTH
    };
  }
  const map = mapWords(answer, { facts, near }, words);
  if (!map) {
    const seen = facts.isMap ? null : seenDiagram(answer, facts, words);
    if (!seen) return quotedWords(answer, facts, words);
    const description = [withoutLinks(tidy(answer.description)), seen.text]
      .filter(Boolean)
      .join(' ');
    return {
      ...quotedWords({ ...answer, description }, facts, words),
      isSure: false,
      room: MAX_ALT_LENGTH
    };
  }
  const description = tidy(answer.description);
  const unsaid = unsaidNumbers(answer, facts);
  const quoted = sentencesOn(facts, lettersOf(`${description} ${map.text}`));
  return {
    alt: [
      description,
      quoted.length ? `${words.text}: ${quoted.join(', ')}.` : '',
      map.text,
      unsaid ? words.moreNumbers(unsaid) : ''
    ]
      .filter(Boolean)
      .join(' '),
    isSure: map.isSure && !unsaid,
    room: MAX_ALT_LENGTH
  };
}

function quotedWords(answer, facts, words) {
  const said = tidy(answer.description);
  const found = textIn(facts);
  // Only the words of a picture are long.
  const room = /[„“”"].{20}/u.test(said) ? MAX_ALT_LENGTH : USUAL_LENGTH;
  // `rund 15 m2`: small print that is only in the picture is easily misread.
  if (said && !facts.labels?.length)
    return { alt: said, isSure: !MEASURED.test(said.replace(SCALE, '')), room };
  if (!said || !found?.words.length) return { alt: said, isSure: true, room };
  const letters = lettersOf(said);
  const missing = found.words.filter(word => !letters.includes(lettersOf(word)));
  if (missing.length <= MOST_MISSING * found.words.length) return { alt: said, isSure: true, room };
  // The file knows its own letters better than anybody who looks at them.
  return {
    alt: `${said} ${words.text}: „${found.text}“`,
    isSure: true,
    isQuoted: true,
    room: MAX_ALT_LENGTH
  };
}

/** What stands before the words at the end that need another one. */
function beforeBreak(text) {
  let kept = text;
  while (BROKEN_OFF.test(kept)) kept = kept.replace(BROKEN_OFF, '').trim();
  return kept;
}

/** `S`, `LG` or `und` alone sounds like a mistake, and counts as no description. */
function spelledOut(alt, words) {
  const said = alt.replace(/^[„“”"'\s]+|[„“”"'.\s]+$/gu, '');
  const isLettering = lettersOf(said) && (said.length <= FEW_LETTERS || !beforeBreak(said));
  return isLettering ? words.lettering(said) : alt;
}

/** Without a last sentence that breaks off. Of a single one, what stands before the break is kept. */
function withoutBrokenEnd(text, words) {
  if (!BROKEN_OFF.test(text)) return text;
  const whole = sentencesOf(text).slice(0, -1);
  if (whole.length) return whole.join(' ');
  const kept = beforeBreak(text);
  // Nothing breaks off when there is nothing before it: the picture shows this word, and no more.
  if (!kept) return lettersOf(text) ? text : '';
  return `${kept}. ${words.cut}`;
}

/** Entries of a list that is said in part. */
const FEWEST_IN_LIST = 4;

/** A text that is too long ends with its last whole sentence, or at least between two entries. */
function shortened(alt, most, words) {
  if (alt.length <= most) return alt;
  const room = most - words.cut.length - 2;
  let kept = '';
  for (const sentence of sentencesOf(alt)) {
    const longer = kept ? `${kept} ${sentence}` : sentence;
    if (longer.length > room) {
      // Of a long list, what has room is said.
      const entries = longer.slice(kept.length, room).split('; ').slice(0, -1);
      if (kept && entries.length >= FEWEST_IN_LIST) kept += `${entries.join('; ')}.`;
      break;
    }
    kept = longer;
  }
  if (kept) return `${kept} ${words.cut}`;
  const start = alt.slice(0, room);
  const end = Math.max(start.lastIndexOf('; '), start.lastIndexOf(', '), start.lastIndexOf(' '));
  return `${start.slice(0, end > 0 ? end : room).replace(/[,;:]$/, '')}. ${words.cut}`;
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
  const words = wordsIn(language);
  const description = tidy(answer.description);
  const whole = spelledOut(withoutBrokenEnd(description, words), words);
  const isUnbroken = withoutBrokenEnd(description, words) === description;
  // Values that the file ties to their names are said, whatever the model calls the picture.
  const hasRows = (facts.labels || []).some(({ isInField }) => isInField);
  const say = (answer.kind === 'chart' || hasRows) && !facts.diagram ? chartWords : contentWords;
  const spoken = taken => {
    const {
      alt: said,
      isSure,
      isMeasured = false,
      isSureWhenAllSaid = false,
      room = USUAL_LENGTH
    } = say({ ...answer, description: whole }, { near, facts, taken }, words);
    const { text: alt, isOpen } = said
      ? withLegend(said, facts, words, near)
      : { text: said, isOpen: false };
    return {
      said,
      isSure:
        !isOpen &&
        saysNumbersAt(alt, answer) &&
        (isSure || (isSureWhenAllSaid && isAllSaid(alt, facts, near))),
      isMeasured,
      room,
      alt
    };
  };
  let { said, isSure, isMeasured, room, alt } = spoken(0);
  // A point alone says nothing.
  if (!said || !lettersOf(said)) return null;
  // The legend is not cut off for the last values.
  if (alt.length > room) ({ alt, isSure } = spoken(alt.length - said.length));
  const isWhole = alt.length <= room && isUnbroken && answer.kind !== 'decoration';
  return {
    alt: shortened(alt, room, words),
    confidence: (isMeasured || answer.sure === true) && isSure && isWhole ? SURE : UNSURE,
    by: 'model'
  };
}

const answerIn = content => {
  const answer = typeof content === 'string' ? extractJson(content) : content;
  return answer && typeof answer === 'object' ? answer : {};
};

/**
 * What is said of a picture when the answers of the model have no words for it. Its own letters in
 * the file are quoted. Without them it is not read, when the model called it decoration. A person
 * looks at both.
 *
 * @param {Array<string|Object>} contents - All answers about this picture.
 * @param {Object} [picture] - As for `wordsOf`.
 * @returns {Object|null} Null when nobody can tell: the picture stays without a description.
 */
export function wordsWithoutDescription(contents, { facts = {}, language = 'de' } = {}) {
  const words = wordsIn(language);
  const texts = (facts.labels || []).map(({ text }) => tidy(text)).filter(lettersOf);
  const text = textIn(facts)?.text || texts.join('; ');
  if (text) {
    const alt = shortened(`${words.text}: „${text}“`, MAX_ALT_LENGTH, words);
    return { alt, confidence: UNSURE, by: 'file' };
  }
  return contents.some(content => answerIn(content).kind === 'decoration')
    ? { decorative: true, confidence: UNSURE, by: 'model' }
    : null;
}
