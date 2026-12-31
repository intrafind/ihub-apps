// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A diagram of boxes and arrows is one figure with its words, when a name such as `Abbildung 2`
 * stands at it and nobody has found a picture there. Without this its words are read one after the
 * other, and nobody hears what leads to what.
 *
 * Called by `gatherCharts` for each page, after the charts.
 *
 * @module services/documents/accessibility/engine/gatherDiagrams
 */
import { areaOf, common, gapsOf, heightOf, join, shareIn, widthOf } from './boxes.js';
import { linesOf } from './legends.js';
import { touchingIn } from './touching.js';

/** What names a picture. A sentence can begin like this too: then no boxes stand beside it. */
const NAME =
  /^\W*(?:Abb(?:ildung)?|Schaubild|Grafik|Graphik|Diagramm|Bild|Fig(?:ure)?|Chart)\.?\s*\d/iu;
const LONGEST_NAME = 250;
/** Boxes with words that stand apart from each other. The cells of a table touch. */
const FEWEST_BOXES = 3;
/** Of the page: a larger shape is its ground. */
const LARGEST = 0.6;
const SMALLEST = 0.03;
/** Letters. A longer text is one of the page, on a ground of its own. */
const MOST_LETTERS = 1500;
/** Heights of a letter between two parts of a diagram, two of its boxes, and it and its name. */
const TOUCH = 1.5;
const APART = 0.3;
const TO_NAME = 5;
/** Of a box: a shape that covers more of the diagram is its frame. */
const FRAME = 0.7;

const contentOf = node => [...(node.content || []), ...(node.children || []).flatMap(contentOf)];

/** Boxes with words in them, without the ground or the frame around others. */
function wordBoxes({ shapes, box }, lines) {
  const held = shapes
    .filter(shape => areaOf(shape.box) < FRAME * areaOf(box))
    .filter(shape => lines.some(line => shareIn(line.box, shape.box) > 0.9))
    .sort((a, b) => areaOf(a.box) - areaOf(b.box));
  const inner = [];
  for (const shape of held) {
    if (!inner.some(other => common(other.box, shape.box) > 0)) inner.push(shape);
  }
  return inner;
}

/** Whether boxes stand apart, each from all others. */
const standApart = (boxes, room) =>
  boxes.filter(({ box }) =>
    boxes.every(other => other.box === box || Math.max(...gapsOf(box, other.box)) > room)
  ).length >= FEWEST_BOXES;

/**
 * @param {Object[]} nodes - Of one page.
 * @param {Object} page - The `Page` of `gatherCharts`.
 * @param {Function} nextId
 * @returns {Array<{ node: Object, before: Object, parts: Object[] }>} New figures, the first node
 *   each of them stands before, and the nodes whose words it has now.
 */
export function gatherDiagrams(nodes, page, nextId) {
  const names = nodes.filter(
    node =>
      node.role !== 'Figure' &&
      node.role !== 'Table' &&
      page.textOf(node).length < LONGEST_NAME &&
      NAME.test(page.textOf(node))
  );
  if (!names.length) return [];
  const free = page.free.filter(
    ({ box, isPicture }) => !isPicture && areaOf(box) < LARGEST * page.area
  );
  if (free.length < FEWEST_BOXES) return [];
  const lines = linesOf([...page.letters.values()].flat());
  const found = [];
  const taken = new Set();
  for (const name of names) {
    const seen = page.look(name);
    if (!seen) continue;
    const { size, box: place } = seen;
    const isBeside = ({ box }) => {
      const [across, up] = gapsOf(box, place);
      return across === 0 && up < TO_NAME * size && common(box, place) === 0;
    };
    const [cluster] = touchingIn(free, TOUCH * size)
      .filter(({ box }) => areaOf(box) > SMALLEST * page.area && heightOf(box) > TO_NAME * size)
      .filter(isBeside)
      .sort((a, b) => gapsOf(a.box, place)[1] - gapsOf(b.box, place)[1]);
    if (!cluster || widthOf(cluster.box) < TO_NAME * size) continue;
    const isOther = node =>
      (node.role === 'Figure' || node.role === 'Table') &&
      node.box &&
      common(node.box, cluster.box) > 0;
    if (nodes.some(isOther)) continue;
    if (!standApart(wordBoxes(cluster, lines), APART * size)) continue;
    const parts = nodes.filter(
      node =>
        node !== name &&
        !taken.has(node) &&
        contentOf(node).every(
          ({ page: at, annotation }) => at === page.index && annotation === undefined
        ) &&
        shareIn(page.look(node)?.box || [0, 0, 0, 0], cluster.box) > 0.8
    );
    const letters = parts.reduce((sum, node) => sum + page.look(node).count, 0);
    if (!parts.length || letters > MOST_LETTERS) continue;
    parts.forEach(node => taken.add(node));
    const keys = cluster.shapes.map(shape => page.hold(shape));
    const node = {
      id: nextId(),
      role: 'Figure',
      box: parts.map(part => page.look(part).box).reduce(join, cluster.box),
      isPicture: false,
      content: [...parts.flatMap(contentOf), { page: page.index, keys }]
    };
    found.push({ node, before: parts[0], parts });
  }
  return found;
}
