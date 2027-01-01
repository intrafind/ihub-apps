// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A drawing of circles with words along them, such as rings with a name each or a seal, is one figure
 * with its words. Its letters turn with the circle, so the text of the page cannot hold them.
 *
 * Called by `gatherCharts` for each page, before the charts.
 *
 * @module services/documents/accessibility/engine/gatherRound
 */
import { areaOf, common, heightOf, join, middleOf, shareIn, widthOf } from './boxes.js';
import { curvedTextsIn, ringsOf } from './curvedTexts.js';

/** Of its width: how far the middle and the height of a circle may be off. */
const ROUND = 0.03;
/** Of the ring of its outer word: a larger circle has something else in it. */
const LARGEST = 1.6;
/** Letters of a text in such a drawing. */
const MOST_LETTERS = 200;
/** Of the drawing: a figure that is larger shows more than this. */
const MUCH_LARGER = 1.6;

const contentOf = node => [...(node.content || []), ...(node.children || []).flatMap(contentOf)];
const isField = ({ content = [], children = [] }) =>
  content.some(({ annotation }) => annotation !== undefined) || children.some(isField);

/** The circles around a middle, with the words on them: how far the drawing reaches. */
function reachOf(curves, shapes) {
  const { middle } = curves[0];
  const outer = Math.max(...curves.map(({ radius, size }) => radius + size / 2));
  const circles = shapes.filter(({ box, hasCurves, isPicture }) => {
    const wide = widthOf(box);
    return (
      hasCurves &&
      !isPicture &&
      Math.abs(wide - heightOf(box)) < ROUND * wide &&
      [0, 1].every(axis => Math.abs(middleOf(box, axis) - middle[axis]) < ROUND * wide) &&
      wide / 2 < LARGEST * outer
    );
  });
  return circles.length ? Math.max(outer, ...circles.map(({ box }) => widthOf(box) / 2)) : null;
}

/**
 * @param {Object[]} nodes - Of one page.
 * @param {Object} page - The `Page` of `gatherCharts`.
 * @param {Function} nextId
 * @returns {Array<{ node: Object, before: Object, parts: Object[] }>} New figures, the node each of
 *   them stands before, and the nodes whose words and shapes it has now.
 */
export function gatherRound(nodes, page, nextId) {
  const curves = curvedTextsIn([...page.letters.values()].flat());
  const found = [];
  const taken = new Set();
  for (const own of ringsOf(curves)) {
    const reach = reachOf(own, page.shapes);
    if (!reach) continue;
    const [x, y] = own[0].middle;
    const place = [x - reach, y - reach, x + reach, y + reach];
    const isIn = ({ box }) =>
      Math.hypot(middleOf(box, 0) - x, middleOf(box, 1) - y) < reach + own[0].size / 2;
    const letters = new Set(own.flatMap(curve => curve.letters));
    const isPart = node => {
      if (taken.has(node) || node.role === 'Table' || node.children?.length || isField(node))
        return false;
      if (node.role === 'Figure')
        return (
          node.box &&
          areaOf(node.box) < MUCH_LARGER * areaOf(place) &&
          common(node.box, place) > 0.5 * Math.min(areaOf(node.box), areaOf(place))
        );
      const seen = page.lettersOf(node).filter(({ code }) => code > 32);
      return seen.length > 0 && seen.length < MOST_LETTERS && seen.every(isIn);
    };
    const parts = nodes.filter(isPart);
    if (!parts.length) continue;
    const held = new Set(parts.flatMap(contentOf).flatMap(({ keys = [] }) => keys));
    const keys = [];
    // What a larger picture behind it holds of the drawing.
    for (const figure of nodes.filter(({ role }) => role === 'Figure')) {
      if (parts.includes(figure) || taken.has(figure) || !figure.content) continue;
      const isOwn = key => {
        const shape = page.shapes.find(other => other.key === key);
        if (shape) return !shape.isPicture && shareIn(shape.box, place) > 0.9;
        const texts = page.letters.get(key)?.filter(({ code }) => code > 32) || [];
        return texts.length > 0 && texts.every(letter => letters.has(letter) || isIn(letter));
      };
      figure.content = figure.content.flatMap(item => {
        if (!item.keys || item.page !== page.index) return [item];
        const moved = item.keys.filter(isOwn);
        if (!moved.length) return [item];
        keys.push(...moved);
        const left = item.keys.filter(key => !moved.includes(key));
        return left.length ? [{ ...item, keys: left }] : [];
      });
      if (figure.text) figure.text = page.gather({ content: figure.content }).text;
    }
    const free = page.free.filter(
      ({ box, isPicture, key }) => !isPicture && !held.has(key) && shareIn(box, place) > 0.9
    );
    keys.push(...free.map(shape => page.hold(shape)));
    parts.forEach(part => taken.add(part));
    const alt = parts.map(part => part.alt).filter(Boolean);
    const texts = parts.filter(({ role }) => role !== 'Figure');
    found.push({
      node: {
        id: nextId(),
        role: 'Figure',
        box: parts
          .map(part => page.look(part)?.box || part.box)
          .filter(Boolean)
          .reduce(join, place),
        isPicture: false,
        isRound: true,
        ...(alt.length ? { alt: alt.join(' ') } : {}),
        content: [...parts.flatMap(contentOf), ...(keys.length ? [{ page: page.index, keys }] : [])]
      },
      before: texts[0] || parts[0],
      parts
    });
  }
  return found;
}
