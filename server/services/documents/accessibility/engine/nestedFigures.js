// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Pictures of an author that hold tagged parts: a photo and its frame, each a Figure in one more
 * Figure, or a chart with its labels as paragraphs. Every Figure needs words, and whoever listens
 * wants one description of the whole.
 *
 * @module services/documents/accessibility/engine/nestedFigures
 */

/** What keeps its kind outside of the picture. */
const WITH_PARTS = new Set(['Table', 'L', 'TOC', 'Link', 'Form', 'Sect', 'Note']);

const isFigure = ({ role }) => role === 'Figure';
/** Pictures, paths and shadings have keys such as `2/i0`, texts have numbers. */
const isDrawn = key => /(?:^|\/)[ips]\d+$/.test(key);
const showsPicture = ({ content = [] }) =>
  content.some(({ keys = [] }) => keys.some(key => isDrawn(key)));
const partsOf = ({ content, children = [] }) => [
  ...(content?.length ? [{ role: null, content }] : []),
  ...children
];

/** The outermost figures in some nodes. */
const figuresIn = nodes =>
  nodes.flatMap(node => (isFigure(node) ? [node] : figuresIn(node.children || [])));
/** Whether a node draws something outside of the figures in it. */
const drawsItself = node =>
  showsPicture(node) || (node.children || []).some(child => !isFigure(child) && drawsItself(child));

/**
 * One Figure for each picture. Parts without words of their own belong to the picture around them. A
 * Figure that only holds others, of which the author described some, is none.
 *
 * @param {Object[]} nodes - Of the structure of an author; changed.
 * @returns {Object[]}
 */
export function joinNestedFigures(nodes) {
  const withoutFrames = (children = []) =>
    children.flatMap(child => {
      if (child.children) child.children = withoutFrames(child.children);
      return isFigure(child) && !child.alt && !child.actualText ? partsOf(child) : [child];
    });
  return nodes.flatMap(node => {
    if (!isFigure(node)) {
      if (node.children) node.children = joinNestedFigures(node.children);
      return [node];
    }
    const inner = figuresIn(node.children || []);
    const isFrame = !node.alt && !drawsItself(node) && inner.some(({ alt }) => alt);
    if (isFrame) return joinNestedFigures(partsOf(node));
    if (inner.length) node.children = withoutFrames(node.children);
    return [node];
  });
}

const hasWords = ({ alt, actualText }) => Boolean(alt || actualText);
const hasText = ({ content = [], children = [] }) =>
  content.some(({ keys = [] }) => keys.some(key => !key.endsWith('/') && !isDrawn(key))) ||
  children.some(hasText);
const showsAny = node => showsPicture(node) || (node.children || []).some(showsAny);

/**
 * Pictures and formulas of an author without a description that are only text: in many files a
 * style of paragraphs has the wrong kind. Their letters are read, and nobody has to describe them. A
 * formula that is drawn is a picture like others.
 *
 * @param {Object[]} nodes - Of the structure of an author; changed.
 */
export function readTextPictures(nodes) {
  for (const node of nodes) {
    if (!hasWords(node) && (isFigure(node) || node.role === 'Formula')) {
      const isText = hasText(node) && !showsAny(node);
      node.role = isText ? 'P' : 'Figure';
    }
    readTextPictures(node.children || []);
  }
}

/**
 * What is left of a picture that tells nothing: the texts that are tagged in it. They were read before,
 * and nobody said that they are decoration.
 *
 * @param {Object} figure
 * @param {(node: Object) => string} textOf
 * @returns {Object[]}
 */
export const textsIn = (figure, textOf) =>
  (figure.children || [])
    .filter(child => child.role && !isFigure(child) && /[\p{L}\p{N}]/u.test(textOf(child)))
    // A heading in it has no level that fits here.
    .map(child => (WITH_PARTS.has(child.role) ? child : { ...child, role: 'P' }));
