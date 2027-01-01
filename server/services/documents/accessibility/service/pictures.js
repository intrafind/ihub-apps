// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The pictures of a repaired file with their words, for the person who checks them.
 *
 * @module services/documents/accessibility/service/pictures
 */

const childrenOf = node => node.children || [];

function everyNode(nodes, visit) {
  for (const node of nodes) {
    visit(node);
    everyNode(childrenOf(node), visit);
  }
}

function pageOf(node) {
  if (node.content?.length) return node.content[0].page;
  for (const child of childrenOf(node)) {
    const page = pageOf(child);
    if (page !== undefined) return page;
  }
  return undefined;
}

function boxOf(node) {
  if (node.box) return node.box;
  const page = pageOf(node);
  const boxes = childrenOf(node)
    .filter(child => pageOf(child) === page)
    .map(boxOf)
    .filter(Boolean);
  if (!boxes.length) return null;
  return [
    Math.min(...boxes.map(box => box[0])),
    Math.min(...boxes.map(box => box[1])),
    Math.max(...boxes.map(box => box[2])),
    Math.max(...boxes.map(box => box[3]))
  ];
}

/** Whether a person has to write or confirm the words of a picture, or that it has none. */
const isOpenPicture = ({ alt, decorative, confidence = 1 }) =>
  confidence < 0.7 || (!decorative && !alt);

/** Words that only repeat the caption are none, but better than nothing. */
const wordsOfFile = ({ alt, isUnsaid }) => ({
  alt,
  by: 'file',
  ...(isUnsaid ? { confidence: 0 } : {})
});

/** The words of every picture: what a person or a model said, else what the file says itself. */
export function picturesOf({ plan, descriptions = [] }) {
  const known = new Map(descriptions);
  const pictures = [];
  everyNode(plan.children, node => {
    if (node.role !== 'Figure') return;
    const words = known.get(node.id) || (node.alt ? wordsOfFile(node) : {});
    pictures.push({
      id: node.id,
      page: (pageOf(node) ?? 0) + 1,
      box: boxOf(node),
      alt: words.alt ?? '',
      isDecorative: Boolean(words.decorative),
      by: words.by ?? null,
      isOpen: isOpenPicture(words)
    });
  });
  return pictures;
}
