// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What an answer about a chart, a map or a diagram leaves out although the picture shows it: its
 * values, the highest one, its legend, the areas marked on it. An answer with only the title of a
 * map sounds complete to somebody who cannot see it. Such an answer is asked for once more, and when
 * the second one is no better a person looks at the picture.
 *
 * @module services/documents/accessibility/service/thinAnswer
 */
import { peaksLeftOut } from './curveCheck.js';
import { guessesCompass, unsaidNumbers } from './pictureAnswer.js';

/** A description with fewer words that its title and the page do not say already is only a title. */
const FEWEST_OWN_WORDS = 3;
const MEANT = /\p{L}{4,}/gu;
/** These say only what kind of picture it is. */
const KIND =
  /^(?:karte|plan|lageplan|stadtplan|übersichtskarte|diagramm|\p{L}*diagramm|grafik|schaubild|abbildung|darstellung|titel|zeigt|zeigen|dargestellt|darstellt|eine[rmns]?|über|nach|sind|wird|werden|dieser?|picture|chart|diagram|graph|shows?|showing|with|this|title)$/u;
const LONGEST_NAME = 80;

const tidy = text => (typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '');
const lettersOf = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const listIn = (answer, key) => (Array.isArray(answer[key]) ? answer[key] : []);
const isSame = (one, other) => lettersOf(tidy(one)) === lettersOf(tidy(other));
/** Words of a file go to the model as they are, but short and without a sign of the markup. */
const named = names =>
  names.map(name => `"${tidy(name).replaceAll('<', '').slice(0, LONGEST_NAME)}"`).join(', ');

/** Whether a description says no more than the title and the words around the picture. */
function isOnlyTitle(description, { title = '', inside = '' }, near) {
  const known = lettersOf(`${title} ${inside} ${near}`);
  const own = (description.toLowerCase().match(MEANT) || []).filter(
    word => !KIND.test(word) && !known.includes(lettersOf(word))
  );
  return new Set(own).size < FEWEST_OWN_WORDS;
}

/**
 * @param {Object} answer - Of the model.
 * @param {{ near?: string, facts?: Object }} picture
 * @returns {Array<{ text: string, isOpen: boolean }>} What is missing, in the words of the question
 *   that is asked again. `isOpen`: without it a person has to look at the picture.
 */
export function lacksOf(answer, { near = '', facts = {} }) {
  const { description: said, kind } = answer;
  // Not every model keeps to the form of the answer: it can be null.
  const has = answer.has ?? {};
  const description = tidy(said);
  if (!description || kind === 'decoration' || facts.diagram || facts.pyramid) return [];
  const lacks = [];
  const add = (text, isOpen = true, count = 1) => lacks.push({ text, isOpen, count });
  const values = listIn(answer, 'values');
  const withNumber = values.filter(value => /\d/.test(String(value?.value ?? '')));
  const isChart = !facts.isMap && (kind === 'chart' || Boolean(facts.bars || facts.curves));

  if (isChart) {
    const isSaid = /\d/.test(description.replace(/(?:19|20)\d\d/g, ''));
    const isInFile = (facts.labels || []).some(({ isInField }) => isInField);
    if (!values.length && !isSaid && !isInFile) {
      // The highest and the lowest bar are measured in the drawing, and are said.
      add(
        'all values of the chart; read them off the axis when no number is written there',
        !facts.bars?.rows
      );
    }
    const highest = (facts.bars?.rows || []).flatMap(row => {
      const own = withNumber.filter(({ series, category }) =>
        row.highest.some(name => isSame(name, category) || isSame(name, series))
      );
      return withNumber.length && row.highest.length && !own.length ? [row.highest[0]] : [];
    });
    const peaks = peaksLeftOut(values, facts);
    if (highest.length) add(`the value of the highest bar, at ${named(highest)}`);
    if (peaks.length)
      add(
        `the highest value of ${peaks.some(Boolean) ? named(peaks.filter(Boolean)) : 'the curve'}`
      );
    return lacks;
  }

  const unsaid = unsaidNumbers(answer, facts);
  if (unsaid)
    add(
      `about ${unsaid} numbers on the map: one entry in "places" for each, with the name of the street or the area it stands at`,
      true,
      unsaid
    );
  // What is said of the north without an arrow is dropped, and with it all of its sentence.
  if (guessesCompass({ ...answer, description }, { near, facts }))
    add(
      'where things lie in the words of the page, such as "at the top" and "on the left": you saw no north arrow that points up, so name no north, south, east or west',
      false
    );
  const legend = [...listIn(answer, 'legend'), ...(facts.legend || [])];
  const places = [...listIn(answer, 'places'), ...(facts.values || [])];
  const isTitle = isOnlyTitle(description, facts, near);
  if (has.legend === true && !legend.length) add('the legend: each of its entries with its sign');
  if (has.areas === true && !places.length && isTitle)
    add('which areas or places are marked and what the marks mean');
  if (has.numbers === true && isTitle && !withNumber.length && !places.length)
    add('the numbers in the picture with what they count');
  return lacks;
}
