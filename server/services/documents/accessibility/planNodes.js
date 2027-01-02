// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** The nodes of a plan, in their order: each before what is in it. */
export function everyNode(nodes, visit) {
  for (const node of nodes) {
    visit(node);
    if (node.children) everyNode(node.children, visit);
  }
}

/** The index of the page a node starts on, or `undefined` for one without content. */
export function pageOf(node) {
  const page = node.content?.[0]?.page;
  if (page !== undefined) return page;
  for (const child of node.children || []) {
    const found = pageOf(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** A node and all that is in it, in their order. */
export const nodesIn = node => [node, ...(node.children || []).flatMap(nodesIn)];

/** What a node holds of its pages: `{ page, keys, from, to }` of a text or a drawing, or `{ page, annotation }`. */
export const contentOf = node => [
  ...(node.content || []),
  ...(node.children || []).flatMap(contentOf)
];
export const pagesOf = node => contentOf(node).map(({ page }) => page);
export const keysIn = node => new Set(contentOf(node).flatMap(({ keys = [] }) => keys));
export const isFilled = ({ content, children }) => Boolean(content?.length || children?.length);

/** The highest number of a node: a new one gets a higher one. */
export function lastIdOf(plan) {
  let last = 0;
  everyNode(plan.children, ({ id }) => (last = Math.max(last, id || 0)));
  return last;
}

export const isCell = ({ role }) => role === 'TD' || role === 'TH';

/** The rows of a table: its cells as they stand in the plan. */
export function rowsOf(table) {
  const rows = [];
  const visit = node => {
    if (node.role === 'TR') rows.push(node);
    else if (node.role !== 'Caption') node.children?.forEach(visit);
  };
  table.children?.forEach(visit);
  return rows;
}

/** The cells of each row of a table. */
export const cellsIn = table => rowsOf(table).map(({ children = [] }) => children);

/** The columns of a table by its rows of cells, with cells over several rows. */
export function gridOf(rows) {
  const taken = rows.map(() => []);
  rows.forEach((cells, at) => {
    let column = 0;
    for (const cell of cells) {
      while (taken[at][column]) column += 1;
      const [wide, high] = [cell.colSpan || 1, cell.rowSpan || 1];
      for (let down = 0; down < high && at + down < rows.length; down += 1) {
        for (let right = 0; right < wide; right += 1) {
          taken[at + down][column + right] = { cell, isFirst: !down && !right, isBelow: down > 0 };
        }
      }
      column += wide;
    }
  });
  return taken;
}
