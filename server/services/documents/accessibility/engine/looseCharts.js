// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds charts that nobody hears as one: the drawing stands on the page, and its numbers are read as
 * loose texts. Looks at the finished plan, whoever made it, so that no later step takes the doubt
 * away. A chart whose numbers stand in a table or in a picture is none of these.
 *
 * @module services/documents/accessibility/engine/looseCharts
 */
import { areaOf, join, shareIn } from './boxes.js';
import { provenCharts } from './chartEvidence.js';
import { linesOf } from './legends.js';
import { NUMBER } from './levelCharts.js';
import { ringsIn } from './rings.js';

/** Numbers of a chart that are read alone, and their share of all its numbers. */
const FEWEST_NUMBERS = 3;
const MOST_LOOSE = 0.5;
/** Points around a chart where its numbers stand. */
const ROOM = 15;

/** Page → key → `Figure`, `Table` or `text`. */
function kindsIn(plan, pages) {
  const kinds = pages.map(() => new Map());
  const visit = ({ role, content = [], children = [] }, above) => {
    const kind = above === 'text' && (role === 'Figure' || role === 'Table') ? role : above;
    for (const { page, keys = [] } of content) for (const key of keys) kinds[page]?.set(key, kind);
    for (const child of children) visit(child, kind);
  };
  for (const node of plan.children) visit(node, 'text');
  return kinds;
}

/**
 * @param {Object} plan - As it is written.
 * @param {Object[]} pages - From `readDocument`.
 * @returns {number[]} The pages with such a chart.
 */
export function looseCharts(plan, pages) {
  const kinds = kindsIn(plan, pages);
  return pages.flatMap(({ index, characters, shapes, pageBox }, at) => {
    const kindOf = ({ text: { key } }) => kinds[at].get(key);
    const isNumber = ({ text }) => NUMBER.test(text);
    const loose = linesOf(characters.filter(own => kindOf(own) === 'text')).filter(isNumber);
    if (loose.length < FEWEST_NUMBERS) return [];
    const area = areaOf(pageBox);
    const lines = linesOf(characters);
    const charts = [...provenCharts(lines, shapes, area), ...ringsIn(lines, shapes)];
    const isLoose = ({ box, axis = box, words = [] }) => {
      const [l, b, r, t] = [box, axis, ...words].reduce(join);
      const place = [l - ROOM, b - ROOM, r + ROOM, t + ROOM];
      const on = own => own.filter(({ box }) => shareIn(box, place) > 0.9).length;
      const count = on(loose);
      return count >= FEWEST_NUMBERS && count > MOST_LOOSE * on(lines.filter(isNumber));
    };
    return charts.some(isLoose) ? [index] : [];
  });
}
