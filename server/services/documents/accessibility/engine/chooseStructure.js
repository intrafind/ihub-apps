// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A file that somebody tagged with care keeps its structure. One whose tags
 * leave out text, know no headings or tell the text in a strange order gets
 * the structure that was read from its pages.
 *
 * @module services/documents/accessibility/engine/chooseStructure
 */

const LEAST_COVERAGE = 0.97;
const LEAST_AGREEMENT = 0.85;

function rolesOf(nodes, counts = {}) {
  for (const node of nodes) {
    if (node.role) counts[node.role] = (counts[node.role] || 0) + 1;
    if (node.children) rolesOf(node.children, counts);
  }
  return counts;
}

/** The keys of a plan in reading order, as `page:key`. */
function orderOf(nodes) {
  const order = new Map();
  const visit = node => {
    for (const { page, keys = [] } of node.content || []) {
      for (const key of keys) {
        const place = `${page}:${key}`;
        if (!order.has(place)) order.set(place, order.size);
      }
    }
    node.children?.forEach(visit);
  };
  nodes.forEach(visit);
  return order;
}

const headingsOf = roles =>
  Object.entries(roles).reduce((sum, [role, count]) => sum + (/^H\d?$/.test(role) ? count : 0), 0);

/**
 * @param {Object} plan - Read from the pages.
 * @param {Object|null} old - From `readOldStructure`.
 * @param {Object[]} pages
 * @returns {{ isKept: boolean, coverage?: number, agreement?: number }}
 */
export function judgeOldStructure(plan, old, pages) {
  if (!old) return { isKept: false };
  const [ours, theirs] = [orderOf(plan.children), orderOf(old.children)];
  const lengths = new Map();
  for (const { index, characters } of pages) {
    for (const { code, text } of characters) {
      if (code <= 32) continue;
      const place = `${index}:${text.key}`;
      lengths.set(place, (lengths.get(place) || 0) + 1);
    }
  }
  let all = 0;
  let covered = 0;
  const places = [];
  for (const place of ours.keys()) {
    const length = lengths.get(place) || 0;
    if (!length) continue;
    all += length;
    if (!theirs.has(place)) continue;
    covered += length;
    places.push(theirs.get(place));
  }
  const coverage = all ? covered / all : 1;
  // How often the next text is the next one for both, or at least comes later.
  let forward = 0;
  for (let at = 1; at < places.length; at += 1) if (places[at] > places[at - 1]) forward += 1;
  const agreement = places.length > 1 ? forward / (places.length - 1) : 1;
  const [ourRoles, oldRoles] = [rolesOf(plan.children), rolesOf(old.children)];
  const isPoor =
    (headingsOf(ourRoles) >= 2 && headingsOf(oldRoles) < 0.34 * headingsOf(ourRoles)) ||
    (ourRoles.Table >= 1 && !oldRoles.Table) ||
    // Tables of which nobody hears what a value belongs to, and lists that are only lines.
    (oldRoles.Table >= 1 && !oldRoles.TH && ourRoles.TH >= 1) ||
    (ourRoles.L >= 3 && !oldRoles.L) ||
    // Every line a paragraph of its own.
    (oldRoles.P || 0) > 4 * ((ourRoles.P || 0) + (ourRoles.LI || 0) + (ourRoles.TD || 0) + 10);
  return {
    isKept: coverage >= LEAST_COVERAGE && agreement >= LEAST_AGREEMENT && !isPoor,
    coverage: Math.round(coverage * 1000) / 1000,
    agreement: Math.round(agreement * 1000) / 1000,
    isPoor
  };
}

/** Words somebody wrote for a picture go to the same picture in our plan. */
export function takeOverWords(plan, old) {
  if (!old) return;
  const visit = node => {
    if (node.role === 'Figure' && !node.alt) {
      for (const { page, keys = [] } of node.content || []) {
        for (const key of keys) {
          const alt = old.keys.get(`${page}:${key}`)?.alt;
          if (alt && isDescription(alt)) node.alt ||= alt;
        }
      }
    }
    node.children?.forEach(visit);
  };
  plan.children.forEach(visit);
}

/** `image1.png`, `Grafik 3` and paths say nothing about a picture. */
export const isDescription = alt =>
  alt.trim().length > 3 &&
  !/^\S+\.(jpe?g|png|gif|tiff?|bmp|eps|ai|psd|svg|pdf|wmf|emf)$/i.test(alt.trim()) &&
  !/^([A-Z]:\\|\/|file:|https?:)/i.test(alt.trim()) &&
  !/^(bild|grafik|foto|abbildung|image|picture|figure|graphic|logo|textfeld|rechteck|shape)?[\s_-]*\d*$/i.test(
    alt.trim()
  );

/** The old plan, with the texts it has forgotten where they belong. */
export function keepOldStructure(plan, old) {
  const has = ({ content = [], children = [] }) =>
    content.some(({ page, keys = [] }) => keys.some(key => old.keys.has(`${page}:${key}`))) ||
    children.some(has);
  const topOf = new Map();
  const mapTop = (node, top) => {
    for (const { page, keys = [] } of node.content || []) {
      for (const key of keys) topOf.set(`${page}:${key}`, top);
    }
    node.children?.forEach(child => mapTop(child, top));
  };
  // The first level with more than one node is where a text can be added.
  let level = old.children;
  while (level.length === 1 && level[0].children?.some(({ role }) => role))
    level = level[0].children;
  level.forEach(node => mapTop(node, node));
  const after = new Map();
  let last = null;
  for (const node of plan.children) {
    const keys = [...orderOf([node]).keys()];
    if (!has(node) && keys.length && node.role !== 'Figure') {
      if (!after.has(last)) after.set(last, []);
      after.get(last).push(node);
      continue;
    }
    last = keys.map(key => topOf.get(key)).findLast(Boolean) || last;
  }
  if (after.size) {
    const next = level.flatMap(node => [node, ...(after.get(node) || [])]);
    level.splice(0, level.length, ...(after.get(null) || []), ...next);
  }
  const visit = node => {
    if (node.role === 'Figure' && node.alt && !isDescription(node.alt)) delete node.alt;
    node.children?.forEach(visit);
  };
  old.children.forEach(visit);
  return { ...plan, children: old.children, isOldStructure: true };
}
