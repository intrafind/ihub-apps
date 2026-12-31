// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Of two charts under each other, the legend of the upper one stands close above the lower one, and
 * its signs are often taken for a part of it. Each legend goes to the chart it stands closest to.
 *
 * @module services/documents/accessibility/engine/sortLegends
 */
import { areaOf, gapsOf, isBeside, join, padded, shareIn } from './boxes.js';
import { legendsIn, linesOf } from './legends.js';

/** Points between a chart and its legend. */
const LEGEND_GAP = 40;
/** Points the other chart must be further away. */
const CLEARLY = 10;
/** Of the largest shape of a drawing. Its bars and slices are larger, the signs of a legend smaller. */
const SIGN_SHARE = 0.02;

const keysOf = node => (node.content || []).flatMap(({ keys = [] }) => keys);

/** What a figure draws without its legend: its large shapes. */
function bodyOf(node, page) {
  const shapes = page.shapesOf(node).filter(({ isPicture }) => !isPicture);
  if (!shapes.length || node.isPicture || node.children?.length) return null;
  // A page can have more shapes than a function takes arguments.
  const largest = shapes.reduce((most, { box }) => Math.max(most, areaOf(box)), 0);
  if (!largest) return null;
  return shapes
    .filter(({ box }) => areaOf(box) > SIGN_SHARE * largest)
    .map(({ box }) => box)
    .reduce(join);
}

/**
 * @param {Object[]} figures - Of one page. The keys of a legend move from one to another.
 * @param {Object} page - The `Page` of `gatherCharts`.
 */
export function sortLegends(figures, page) {
  const drawings = figures
    .map(node => ({ node, body: bodyOf(node, page) }))
    .filter(({ body }) => body);
  if (drawings.length < 2) return;
  const changed = new Set();
  for (const { box } of legendsIn(linesOf([...page.letters.values()].flat()), page.shapes)) {
    const near = drawings
      .map(drawing => ({ ...drawing, gap: Math.hypot(...gapsOf(drawing.body, box)) }))
      .sort((a, b) => a.gap - b.gap);
    const [home, next] = near;
    const isAt = isBeside(box, home.body, 0) || isBeside(box, home.body, 1);
    if (!isAt || !home.gap || home.gap > LEGEND_GAP || next.gap < home.gap + CLEARLY) continue;
    const frame = padded(box);
    const isIn = key => {
      const own = page.boxOf(key);
      return Boolean(own) && shareIn(padded(own), frame) > 0.9;
    };
    for (const { node } of near.slice(1)) {
      const moved = node.content.flatMap(({ keys = [], from, to }) =>
        from === undefined && to === undefined ? keys.filter(isIn) : []
      );
      if (!moved.length || moved.length === keysOf(node).length) continue;
      node.content = node.content
        .map(item => (item.keys ? { ...item, keys: item.keys.filter(key => !isIn(key)) } : item))
        .filter(({ keys }) => !keys || keys.length);
      home.node.content = [...home.node.content, { page: page.index, keys: moved }];
      changed.add(node).add(home.node);
    }
  }
  for (const node of changed) {
    node.text = page.gather({ content: node.content }).text;
    node.box = page.drawnBy(node).core.map(value => Math.round(value * 100) / 100);
  }
}
