// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds the numbers and names in a drawing that nobody hears: a screen reader says the description
 * of a picture and not the letters in it. Whatever the description leaves out, and the page does not
 * say elsewhere, is lost. What only repeats or measures is no loss: the numbers of an axis, a scale,
 * years in a row, and keys that count up.
 *
 * @module services/documents/accessibility/engine/silentLabels
 */
import { factsOf, valueOf } from './chartFacts.js';
import { SCALE, SCALE_BAR } from './gatherMaps.js';
import { linesOf } from './legends.js';

/** What a description may leave out: so many different numbers or names, and this share of them. */
const LEFT_OUT = { numbers: 2, ofNumbers: 0.2, names: 4, ofNames: 0.3 };
/** An author who describes a picture chooses what matters. Only when much of it is lost, it counts. */
const LEFT_OUT_BY_AUTHOR = { numbers: 2, ofNumbers: 0.3, names: 5, ofNames: 0.5 };
/** With so few names on a photo each of them counts: it says who or what is shown. */
const FEW_ON_PHOTO = 5;
const NUMBER =
  /^[^\p{L}\d]{0,3}\d[\d\s.,’']*[^\p{L}\d]{0,3}(?:\s?(?:Tsd|Mio|Mrd|Kfz|Pkw|EUR|Euro|ha|km|t|kg|GWh|MWh|kWh|TWh)\b.{0,12})?$/u;
const YEAR = /^(?:19|20)\d\d$/;
const NAME = /\p{L}{3}/u;
const MEANT = /\p{L}{3,}|\d[\d.,]*\d|\d/gu;

const lettersOf = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const contentOf = node => [...(node.content || []), ...(node.children || []).flatMap(contentOf)];

/** Whether a text is heard: as one, or each of its words. */
function hearerOf(text) {
  const letters = lettersOf(text);
  const words = new Set((text.toLowerCase().match(MEANT) || []).map(lettersOf));
  const isHeard = own => letters.includes(lettersOf(own));
  return {
    number: own => (own.match(/\d[\d.,]*\d|\d/gu) || []).every(one => words.has(lettersOf(one))),
    name: own =>
      isHeard(own) || (own.match(MEANT) || []).every(word => letters.includes(lettersOf(word)))
  };
}

/** Numbers that count up from one, as the keys of a list or the sheets of a map do. */
function areKeys(numbers) {
  const sizes = [...numbers].map(valueOf);
  return sizes.every(Number.isInteger) && sizes.length >= 0.6 * Math.max(...sizes);
}

/** The labels of each kind that are not heard, when they are more than a description may leave out. */
function lostIn(labels, hears, most, isPhoto) {
  const distinct = own => new Set(own.map(({ text }) => text));
  const numbers = distinct(
    labels.filter(({ text, isAxis }) => !isAxis && NUMBER.test(text) && !YEAR.test(text.trim()))
  );
  // Streets and rivers run along their names on the ground of a map.
  const names = distinct(
    labels.filter(({ text, isTurned }) => !isTurned && NAME.test(text) && !SCALE.test(text))
  );
  const isList = text => (text.match(/\d+/g) || []).filter(own => YEAR.test(own)).length > 2;
  const quiet = (own, kind) => [...own].filter(text => !hears[kind](text));
  const [some, others] = [
    quiet(numbers, 'number').filter(text => !isList(text) && !SCALE_BAR.test(text)),
    quiet(names, 'name').filter(text => !NUMBER.test(text))
  ];
  // A chart has numbers, and the picture in it is only the pattern of its bars.
  const count = labels.filter(({ text }) => NUMBER.test(text)).length;
  const isFew = isPhoto && names.size <= FEW_ON_PHOTO && count <= most.numbers;
  const areLost = some.length > most.numbers && some.length > most.ofNumbers * numbers.size;
  return [
    ...(areLost && !areKeys(numbers) ? some : []),
    ...(isFew || (others.length > most.names && others.length > most.ofNames * names.size)
      ? others
      : [])
  ];
}

/**
 * @param {Object[]} figures - Nodes of the plan with their words.
 * @param {Object} plan
 * @param {Object[]} pages - From `readDocument`.
 * @param {Map<number, string>} read - From `wordsByPage`.
 * @param {Set<Object>} [ofAuthor] - The figures whose words come from the author of the file.
 * @returns {Array<{ page: number, id: number, texts: string[] }>} `page`: from 0.
 */
export function silentLabels(figures, plan, pages, read, ofAuthor = new Set()) {
  const byPage = new Map();
  for (const figure of figures) {
    const page = contentOf(figure)[0]?.page;
    if (!figure.alt || !pages[page]) continue;
    if (!byPage.has(page)) byPage.set(page, []);
    byPage.get(page).push(figure);
  }
  const doubtful = [...byPage].flatMap(([page, own]) => {
    const letters = Map.groupBy(
      pages[page].characters.filter(({ text }) => !text.isHidden && !text.isInvisible),
      ({ text }) => text.key
    );
    const hears = hearerOf([read.get(page) || '', ...own.map(({ alt }) => alt)].join(' '));
    const photos = new Set(
      pages[page].shapes.filter(({ isPicture }) => isPicture).map(({ key }) => key)
    );
    return own.flatMap(figure => {
      const isPhoto = contentOf(figure).some(({ keys = [] }) => keys.some(key => photos.has(key)));
      const most = ofAuthor.has(figure) ? LEFT_OUT_BY_AUTHOR : LEFT_OUT;
      const inside = contentOf(figure).flatMap(({ keys = [], from = 0, to = Infinity }) =>
        keys.flatMap(key => (letters.get(key) || []).slice(from, to))
      );
      if (!inside.length) return [];
      const lines = linesOf(inside);
      const lostOf = labels => lostIn(labels, hears, most, isPhoto);
      return lostOf(lines).length ? [{ page, figure, lines, lostOf }] : [];
    });
  });
  // Only now it is worth knowing which of the numbers stand at an axis.
  const facts = factsOf(
    doubtful.map(({ figure }) => figure),
    plan,
    pages
  );
  return doubtful.flatMap(({ page, figure: { id }, lines, lostOf }) => {
    const axis = new Set(
      (facts.get(id)?.labels || []).filter(({ isAxis }) => isAxis).map(({ text }) => text)
    );
    const texts = lostOf(lines.map(line => ({ ...line, isAxis: axis.has(line.text) })));
    return texts.length ? [{ page, id, texts }] : [];
  });
}
