// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Fields of a form that the tags of the author forgot, in a table of his: the box of the first row
 * was read at the end of the page. Its cell is there and empty, and the boxes of the other rows
 * tell which one it is.
 *
 * @module services/documents/accessibility/engine/fieldsInCells
 */

const joinBoxes = boxes => [
  Math.min(...boxes.map(box => box[0])),
  Math.min(...boxes.map(box => box[1])),
  Math.max(...boxes.map(box => box[2])),
  Math.max(...boxes.map(box => box[3]))
];

const nodesIn = node => [node, ...(node.children || []).flatMap(nodesIn)];

/** All rows of the plan, each with its cells. */
const rowsOf = plan =>
  plan.children
    .flatMap(nodesIn)
    .filter(({ role }) => role === 'Table')
    .map(table =>
      nodesIn(table)
        .filter(({ role }) => role === 'TR')
        .map(({ children = [] }) => children.filter(({ role }) => role === 'TD' || role === 'TH'))
    );

/**
 * Puts fields without a place into the empty cell where they stand.
 *
 * @param {Object} plan - Is changed.
 * @param {Object[]} pages - From `readDocument`.
 */
export function placeInCells(plan, pages) {
  const items = plan.children.flatMap(nodesIn).flatMap(({ content = [] }) => content);
  const placed = new Set(
    items
      .filter(({ annotation }) => annotation !== undefined)
      .map(({ page, annotation }) => `${page}/${annotation}`)
  );
  const lost = pages.flatMap(({ index, annotations = [] }) =>
    annotations
      .filter(
        ({ subtype, isHidden, index: own }) =>
          subtype === 'Widget' && !isHidden && !placed.has(`${index}/${own}`)
      )
      .map(field => ({ page: index, field }))
  );
  if (!lost.length) return;
  const keyed = new Map();
  for (const { page } of lost) {
    for (const { box, text, code } of pages[page].characters || []) {
      if (!box || !text || code <= 32) continue;
      const key = `${page}/${text.key}`;
      if (!keyed.has(key)) keyed.set(key, []);
      keyed.get(key).push(box);
    }
  }
  const boxOn = (page, cell) => {
    const boxes = nodesIn(cell)
      .flatMap(({ content = [] }) => content)
      .filter(item => item.page === page)
      .flatMap(({ annotation, keys = [], from = 0, to = Infinity }) =>
        annotation === undefined
          ? keys.flatMap(key => (keyed.get(`${page}/${key}`) || []).slice(from, to))
          : [pages[page].annotations[annotation]?.box].filter(Boolean)
      );
    return boxes.length ? joinBoxes(boxes) : null;
  };
  const isEmpty = cell => nodesIn(cell).every(({ content, text }) => !content?.length && !text);
  let id = Math.max(0, ...plan.children.flatMap(nodesIn).map(node => node.id || 0));
  const tables = rowsOf(plan);
  for (const { page, field } of lost) {
    const [l, b, r, t] = field.box;
    const middle = (b + t) / 2;
    const cells = tables.flatMap(rows => {
      const laid = rows.map(cellsOfRow =>
        cellsOfRow.map(cell => ({ cell, box: boxOn(page, cell) }))
      );
      return laid.flatMap(row => {
        const known = row.filter(({ box }) => box).map(({ box }) => box);
        if (!known.length) return [];
        const [, low, , high] = joinBoxes(known);
        if (middle < low || middle > high) return [];
        // The same place in the other rows lies above or below the field.
        return row
          .filter(
            ({ cell }, at) =>
              isEmpty(cell) &&
              laid.some(
                other =>
                  other.length === row.length &&
                  other[at].box &&
                  other[at].box[0] < r &&
                  other[at].box[2] > l
              )
          )
          .map(({ cell }) => cell);
      });
    });
    if (cells.length !== 1) continue;
    id += 1;
    const node = { id, role: 'Form', content: [{ page, annotation: field.index }], box: field.box };
    cells[0].children = [...(cells[0].children || []), node];
  }
}
