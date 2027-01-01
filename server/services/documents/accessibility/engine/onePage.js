// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A picture stands on one page. A paragraph that begins beside it can go on at the top of the next
 * page, and what stands there is no part of the picture: it becomes a text of its own again, at the
 * place where that page begins.
 *
 * @module services/documents/accessibility/engine/onePage
 */
import { gathererOf } from './readingView.js';

const contentOf = node => [...(node.content || []), ...(node.children || []).flatMap(contentOf)];
const firstPage = node => contentOf(node)[0]?.page;

/**
 * @param {Object} plan - Is changed: no figure holds the words of another page any more.
 * @param {Object[]} pages - From `readDocument`.
 * @returns {number} How many texts were set free.
 */
export function freeOtherPages(plan, pages) {
  let gather = null;
  let id = 0;
  const wide = [];
  const visit = node => {
    id = Math.max(id, node.id || 0);
    const own = node.role === 'Figure' && node.content?.length ? firstPage(node) : undefined;
    if (own !== undefined && node.content.some(({ page }) => page !== undefined && page !== own))
      wide.push({ figure: node, own });
    node.children?.forEach(visit);
  };
  plan.children.forEach(visit);
  let count = 0;
  for (const { figure, own } of wide) {
    const others = figure.content.filter(({ page }) => page !== undefined && page !== own);
    figure.content = figure.content.filter(part => !others.includes(part));
    gather ??= gathererOf(pages);
    figure.text = gather({ content: figure.content }).text;
    for (const [page, content] of Map.groupBy(others, part => part.page)) {
      const { text } = gather({ content });
      if (!text) continue;
      const next = plan.children.findIndex(node => (firstPage(node) ?? -1) >= page);
      const at = next < 0 ? plan.children.length : next;
      plan.children.splice(at, 0, { id: (id += 1), role: 'P', text, content });
      count += 1;
    }
  }
  return count;
}
