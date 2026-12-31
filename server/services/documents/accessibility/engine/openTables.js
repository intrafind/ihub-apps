// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The words of a chart can stand so regularly that they came out as a small table: the numbers of
 * its axis, its names, its legend. Such a table says nothing. Here it becomes loose texts again, so
 * that the chart can take them.
 *
 * @module services/documents/accessibility/engine/openTables
 */
import { join, middleOf, shareIn } from './boxes.js';
import { linesOf } from './legends.js';

/** Points around a chart in which its names, its legend and its title stand. */
const ROOM = 60;
/** Of the letters of a table that stand at charts. A real table has many elsewhere. */
const MOST_LETTERS = 0.85;
/** Of a chart that lies on its table. */
const ON_TABLE = 0.3;
const AROUND = 0.8;
/** Letters of a cell that can hold a number of the axis and a name. */
const SHORT = 60;

const contentOf = node => [...(node.content || []), ...(node.children || []).flatMap(contentOf)];
const cellsOf = node =>
  node.role === 'TD' || node.role === 'TH' ? [node] : (node.children || []).flatMap(cellsOf);

/** The texts of a short cell that stand apart from each other: `0` and the name under the bars. */
function piecesOf(content, page) {
  const letters = page.lettersOf({ content });
  if (letters.length > SHORT || content.some(({ keys }) => !keys)) return [content];
  const pieces = [];
  for (const item of content.flatMap(own => own.keys.map(key => ({ ...own, keys: [key] })))) {
    const last = pieces.at(-1);
    const isNext = last && linesOf(page.lettersOf({ content: [...last, item] })).length < 2;
    if (isNext) last.push(item);
    else pieces.push([item]);
  }
  return pieces;
}

function textsOf(cell, page, nextId) {
  if (cell.children?.length) return cell.children;
  return piecesOf(cell.content || [], page).flatMap(content => {
    const letters = page.lettersOf({ content });
    if (!letters.length) return [];
    return [
      {
        id: nextId(),
        role: 'P',
        text: page.spelled({ content }),
        box: letters.map(({ box }) => box).reduce(join),
        content
      }
    ];
  });
}

/**
 * @param {Object[]} nodes - Of one page.
 * @param {Array<{ box: number[], axis?: number[] }>} charts - From `provenCharts`.
 * @param {Object} page - The `Page` of `gatherCharts`.
 * @param {Function} nextId
 * @returns {Array<{ table: Object, texts: Object[] }>} The tables that are none, and what stands in
 *   their place.
 */
export function openTables(nodes, charts, page, nextId) {
  if (!charts.length) return [];
  return nodes.flatMap(table => {
    if (table.role !== 'Table' || !table.box) return [];
    if (contentOf(table).some(({ page: at, annotation }) => at !== page.index || annotation))
      return [];
    // Words above and under a chart on a photo came out as the rows of a table around it.
    const isAround = charts.some(
      ({ box, isOnPhoto }) => isOnPhoto && shareIn(box, table.box) > AROUND
    );
    const zones = charts
      .filter(({ box }) => shareIn(box, table.box) > ON_TABLE)
      .map(({ box, axis }) => (axis ? join(box, axis) : box))
      .map(([left, bottom, right, top]) => [left - ROOM, bottom - ROOM, right + ROOM, top + ROOM]);
    if (!zones.length) return [];
    const letters = page.lettersOf(table).filter(({ code }) => code > 32);
    const isAtChart = ({ box }) =>
      zones.some(
        zone =>
          middleOf(box, 0) > zone[0] &&
          middleOf(box, 0) < zone[2] &&
          middleOf(box, 1) > zone[1] &&
          middleOf(box, 1) < zone[3]
      );
    if (!isAround && letters.filter(isAtChart).length < MOST_LETTERS * letters.length) return [];
    return [{ table, texts: cellsOf(table).flatMap(cell => textsOf(cell, page, nextId)) }];
  });
}
