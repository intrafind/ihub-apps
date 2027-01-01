// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Signs that are drawn and not written, as a cross in a box or a bar over a name, in a structure
 * of the author that says nothing of them. The smallest part of his tree with the same texts gives
 * way to ours, which has them in their places: a cell, a line, or the whole table. A row with
 * nothing but such signs follows the row that stands before it.
 *
 * @module services/documents/accessibility/engine/signsInOld
 */
const nodesIn = node => [node, ...(node.children || []).flatMap(nodesIn)];
const hasSign = node => nodesIn(node).some(({ isSign }) => isSign);

/** A text that is divided is `5#0`, `5#1`; the old structure knows only the whole. */
function keysOf(nodes) {
  const keys = new Set();
  for (const { content = [] } of nodes) {
    for (const { page, keys: own = [] } of content)
      for (const key of own) keys.add(`${page}:${key.split('#')[0]}`);
  }
  return keys;
}

/** A cell of the one has to stay a cell of the other. */
const WHOLE = new Set(['Table', 'P', 'TD', 'TH', 'LBody', 'Span', 'H1', 'H2', 'H3', 'H4', 'H5']);
const isAlike = (ours, theirs) =>
  WHOLE.has(theirs.role) && (ours.role === 'Table') === (theirs.role === 'Table');

/**
 * @param {Object} plan - Ours. Is changed: signs without a place in the other tree are left out.
 * @param {Object} old - From `readOldStructure`. Is changed.
 * @returns {number[]} Pages with a sign that nobody hears.
 */
export function putSignsIn(plan, old) {
  if (!plan.children.some(hasSign)) return [];
  const theirs = old.children.flatMap(nodesIn).map(node => ({ node, keys: keysOf(nodesIn(node)) }));
  const lost = new Set();

  const isPlaced = ours => {
    const own = keysOf(nodesIn(ours));
    const known = [...own].filter(key => old.keys.has(key));
    if (!known.length) return false;
    // A text that goes to several parts would lose the others.
    const isInPart = ({ from, to }) => from !== undefined || to !== undefined;
    if (nodesIn(ours).some(({ content = [] }) => content.some(isInPart))) return false;
    // The last one is the innermost of those with the same texts.
    const same = theirs.findLast(
      ({ node, keys }) =>
        keys.size === known.length && known.every(key => keys.has(key)) && isAlike(ours, node)
    );
    if (!same || same.node.alt || same.node.actualText) return false;
    const { node } = same;
    delete node.content;
    delete node.children;
    if (ours.content) node.content = ours.content;
    if (ours.children) node.children = ours.children;
    if (ours.text) node.text = ours.text;
    for (const key of own) old.keys.set(key, node);
    return true;
  };
  /** The row of the author, and its place among its neighbours, that holds these texts. */
  const rowOf = known => {
    for (const { node, keys } of theirs) {
      const at = (node.children || []).findIndex(
        child => child.role === 'TR' && known.some(key => keysOf(nodesIn(child)).has(key))
      );
      if (at >= 0 && known.some(key => keys.has(key))) return { rows: node.children, at };
    }
    return null;
  };
  let before = null;
  const isRowPlaced = row => {
    const own = keysOf(nodesIn(row));
    const known = [...own].filter(key => old.keys.has(key));
    if (known.length) {
      before = rowOf(known);
      return false;
    }
    if (!before || !hasSign(row)) return false;
    const parts = nodesIn(row).filter(({ content }) => content?.length);
    if (!parts.every(({ isSign }) => isSign)) return false;
    before.at += 1;
    const next = before.rows[before.at];
    // His own row for it is there, with nothing in it.
    const isFree = next?.role === 'TR' && !keysOf(nodesIn(next)).size;
    const isEven = isFree && next.children?.length === row.children.length;
    if (isEven) next.children.forEach((cell, at) => (cell.children = row.children[at].children));
    else {
      const cells = row.children.map(cell => ({ ...cell, role: 'TD', scope: undefined }));
      before.rows.splice(before.at, isFree ? 1 : 0, { ...row, children: cells });
    }
    for (const key of own) old.keys.set(key, row);
    return true;
  };
  const visit = (node, parent) => {
    if (node.role === 'TR' && isRowPlaced(node)) return;
    if (!hasSign(node)) return node.children?.forEach(child => visit(child, node));
    const isKnown = [...keysOf(nodesIn(node))].every(key => old.keys.has(key));
    if (isKnown) return;
    if (node.isSign) {
      for (const { page } of node.content) lost.add(page);
      parent.children = parent.children.filter(other => other !== node);
      return;
    }
    if (WHOLE.has(node.role) && isPlaced(node)) return;
    for (const child of [...(node.children || [])]) visit(child, node);
  };
  for (const node of [...plan.children]) visit(node, plan);
  return [...lost];
}
