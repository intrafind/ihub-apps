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
