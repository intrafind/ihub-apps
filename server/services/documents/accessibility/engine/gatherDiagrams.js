// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A diagram of boxes and arrows is one figure with its words. Without this its words are read one
 * after the other, or as a table, and nobody hears what leads to what. It is one when the drawing
 * proves it (`joinedBoxes.js`).
 *
 * Called by `gatherCharts` for each page, after the charts.
 *
 * @module services/documents/accessibility/engine/gatherDiagrams
 */
import { areaOf, common, join, shareIn } from './boxes.js';
import { diagramsIn, looseBoxesIn, partedBy } from './joinedBoxes.js';
import { linesOf } from './legends.js';

/** Of the letters of a text, or of a figure: when more stand in a diagram it belongs to it. */
const MOSTLY_IN = 0.8;
/** Letters of a text between the boxes of a network. */
const SHORT = 60;
/** Of a figure that is there: a diagram that covers less is only a part of it. */
const MOST_OF_FIGURE = 0.5;
/** Of a diagram: a chart that covers more shows that it is none. */
const IS_CHART = 0.3;

const contentOf = node => [...(node.content || []), ...(node.children || []).flatMap(contentOf)];

const isField = ({ content = [], children = [] }) =>
  content.some(({ annotation }) => annotation !== undefined) || children.some(isField);

/**
 * Whether the words of an author say what stands in the boxes. Words such as `Organigramm` were
 * enough for a picture whose letters were texts of the page, and are not for one that holds them.
 */
function saysBoxes(alt, { boxes }) {
  const said = alt.toLowerCase();
  const isSaid = ({ lines }) =>
    (
      lines
        .join(' ')
        .toLowerCase()
        .match(/\p{L}{4,}/gu) || []
    ).some(word => said.includes(word));
  return boxes.filter(isSaid).length > MOST_OF_FIGURE * boxes.length;
}

/** A node in two: what stands in a place, and the rest. Lists and tables are not cut. */
function splitAt(node, isIn, page) {
  const [own, rest] = [[], []];
  for (const item of node.content || []) {
    for (const key of item.keys || []) {
      const { from = 0, to = Infinity } = item;
      const letters = (page.letters.get(key) || []).slice(from, to);
      const count = letters.filter(isIn).length;
      (count > 0.5 * letters.length ? own : rest).push({ ...item, keys: [key] });
    }
  }
  return { own, rest };
}

/**
 * Diagrams that their drawing proves. A table or a figure that holds only their words goes away.
 *
 * @returns {Array<{ node: Object, before: Object, parts: Object[] }>} The figures, what each was
 *   before, and what is now in it.
 */
export function drawnDiagrams(nodes, page, nextId) {
  const letters = [...page.letters.values()]
    .flat()
    .filter(({ text }) => !text.isHidden && !text.isInvisible);
  const found = [];
  const lines = linesOf(letters);
  for (const diagram of diagramsIn(lines, page.shapes, page.pageBox)) {
    const { box } = diagram;
    if (page.fields.some(field => common(field, box) > 0)) continue;
    if (page.proven.some(chart => common(chart.box, box) > IS_CHART * areaOf(chart.box))) continue;
    const isIn = letter => shareIn(letter.box, box) > 0.5;
    const isInBox = letter => diagram.boxes.some(own => shareIn(letter.box, own.box) > 0.5);
    const parts = [];
    const cut = [];
    for (const node of nodes) {
      if (isField(node)) continue;
      const own = page.lettersOf(node).filter(({ code }) => code > 32);
      const share = own.length ? own.filter(isIn).length / own.length : 0;
      if (node.role === 'Figure') {
        const isPart = node.box && shareIn(node.box, box) > MOSTLY_IN;
        const isWhole =
          node.box &&
          !node.isPicture &&
          shareIn(box, node.box) > MOSTLY_IN &&
          areaOf(box) > MOST_OF_FIGURE * areaOf(node.box);
        if (isPart || isWhole) parts.push(node);
      } else if (share > MOSTLY_IN) parts.push(node);
      else if (own.some(isInBox)) cut.push(node);
    }
    const texts = parts.filter(({ role }) => role !== 'Figure');
    if (!parts.length || (!texts.length && parts.length === 1)) {
      // It is a figure already.
      if (parts.length) parts[0].isDiagram = true;
      continue;
    }
    // A table with other words too is one, and its boxes are cells.
    if (cut.some(({ children }) => children?.length)) continue;
    // The words of a part that stand beside the boxes: what stands with them, such as the rest of an
    // address, goes with them.
    const place = [box, ...parts.map(part => page.look(part)?.box || part.box || box)].reduce(join);
    parts.push(
      ...nodes.filter(
        node =>
          !parts.includes(node) &&
          !cut.includes(node) &&
          node.role !== 'Figure' &&
          !node.children?.length &&
          !isField(node) &&
          shareIn(page.look(node)?.box || [0, 0, 0, 0], place) > 0.95
      )
    );
    const pieces = cut.map(node => {
      const { own, rest } = splitAt(node, isInBox, page);
      if (rest.length) {
        node.content = rest;
        delete node.text;
        node.text = page.textOf(node);
        node.box = page.look(node)?.box || node.box;
      }
      return own;
    });
    const held = new Set(parts.flatMap(contentOf).flatMap(({ keys = [] }) => keys));
    const free = new Set(page.free);
    const keys = diagram.shapes
      .filter(shape => free.has(shape) && !held.has(shape.key))
      .map(shape => page.hold(shape));
    const alt = parts.find(part => part.role === 'Figure' && part.alt)?.alt;
    const node = {
      id: nextId(),
      role: 'Figure',
      box: place,
      isPicture: false,
      isDiagram: true,
      ...(alt ? { alt, ...(saysBoxes(alt, diagram) ? {} : { isUnsaid: true }) } : {}),
      content: [
        ...parts.flatMap(contentOf),
        ...pieces.flat(),
        ...(keys.length ? [{ page: page.index, keys }] : [])
      ]
    };
    found.push({ node, before: parts[0], parts });
  }
  const taken = new Set(found.flatMap(({ parts }) => parts));
  let parted;
  for (const figure of nodes) {
    if (figure.role !== 'Figure' || figure.isPicture || taken.has(figure) || !figure.box) continue;
    parted ??= linesOf(letters, undefined, partedBy(page.shapes));
    const loose = looseBoxesIn(parted, page.shapes, page.pageBox, figure.box);
    if (!loose) continue;
    figure.isDiagram = true;
    const parts = nodes.filter(node => {
      if (node === figure || node.role === 'Figure' || node.children?.length || isField(node))
        return false;
      const seen = page.look(node);
      if (!seen) return false;
      const isBetween = seen.count < SHORT && shareIn(seen.box, figure.box) > 0.95;
      return isBetween || loose.boxes.some(({ box }) => shareIn(seen.box, box) > 0.9);
    });
    if (!parts.length) continue;
    const node = { ...figure, content: [figure, ...parts].flatMap(contentOf) };
    if (figure.alt && !saysBoxes(figure.alt, loose)) node.isUnsaid = true;
    found.push({ node, before: figure, parts: [figure, ...parts] });
  }
  return found;
}
