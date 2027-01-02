// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The title of a page that has only a picture below it, as on slides. Nothing says that it is a
 * heading, for no text follows it. But when other pages of the file have a heading at the same place
 * in the same letters, it is one too, and it is read before the picture.
 *
 * @module services/documents/accessibility/engine/pageTitles
 */
const FEWEST_PAGES = 3;
/** Points: two titles at the same place, and in the same size. */
const SAME_PLACE = 3;
const SAME_SIZE = 0.3;
const MOST_LETTERS = 200;
const HEADING = /^H[1-6]$/;

const pageOf = ({ content, children = [] }) =>
  content?.[0]?.page ?? children.map(pageOf).find(page => page !== undefined);

/** Where a text stands and what its letters look like, from the first letter of it. */
function lookOf({ box, content = [] }, pages) {
  const [{ page, keys = [] } = {}] = content;
  const letter = pages[page]?.characters.find(
    ({ text, code }) => code > 32 && keys.includes(text.key)
  );
  if (!box || !letter) return null;
  const { fontSize, matrix, font, isBold } = letter.text;
  return {
    left: box[0],
    top: box[3],
    size: fontSize * Math.hypot(matrix[2], matrix[3]),
    font: `${font?.name.replace(/^[A-Z]{6}\+/, '')}|${Boolean(isBold)}`
  };
}

const isLike = (one, other) =>
  one.font === other.font &&
  Math.abs(one.size - other.size) < SAME_SIZE &&
  Math.abs(one.left - other.left) < SAME_PLACE &&
  Math.abs(one.top - other.top) < SAME_PLACE;

/**
 * @param {Object} plan - Changed in place.
 * @param {Object[]} pages - From `readDocument`.
 * @returns {number} How many titles were found.
 */
export function markPageTitles(plan, pages) {
  const byPage = Map.groupBy(
    plan.children.filter(node => pageOf(node) !== undefined),
    pageOf
  );
  const open = [];
  for (const [page, nodes] of byPage) {
    if (!nodes.some(({ role }) => role === 'Figure')) continue;
    if (nodes.some(({ role }) => HEADING.test(role))) continue;
    const texts = nodes.filter(({ role, box }) => role === 'P' && box);
    const [title] = [...texts].sort((a, b) => b.box[3] - a.box[3]);
    if (!title) continue;
    const isOnTop = nodes.every(
      node => node === title || !node.box || node.box[3] <= title.box[1] + 2
    );
    const own = new Set(title.content?.flatMap(({ keys = [] }) => keys));
    const letters = pages[page].characters.filter(
      ({ text, code }) => code > 32 && own.has(text.key)
    ).length;
    if (isOnTop && letters && letters < MOST_LETTERS) open.push({ page, title });
  }
  if (!open.length) return 0;
  const heads = [...byPage].flatMap(([page, nodes]) =>
    nodes
      .filter(({ role }) => HEADING.test(role))
      .map(node => ({ page, role: node.role, look: lookOf(node, pages) }))
      .filter(({ look }) => look)
  );
  let found = 0;
  for (const { title, page } of open) {
    const look = lookOf(title, pages);
    const same = look ? heads.filter(head => isLike(head.look, look)) : [];
    if (new Set(same.map(head => head.page)).size < FEWEST_PAGES) continue;
    const roles = Map.groupBy(same, ({ role }) => role);
    const [[role]] = [...roles].sort(([, a], [, b]) => b.length - a.length);
    title.role = role;
    const { children } = plan;
    children.splice(children.indexOf(title), 1);
    children.splice(
      children.findIndex(node => pageOf(node) === page),
      0,
      title
    );
    found += 1;
  }
  return found;
}
