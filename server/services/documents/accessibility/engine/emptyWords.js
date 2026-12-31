// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds pictures whose description in the file says nothing: it only repeats
 * the caption or the text of the page, or a program wrote it.
 *
 * @module services/documents/accessibility/engine/emptyWords
 */
import { isDescription } from './chooseStructure.js';
import { repeatOf } from './repeatedWords.js';

/** What office programs write when nobody describes a picture. */
const BY_PROGRAM =
  /automatisch generiert|automatically generated|KI-generierte Inhalte|AI-generated content|^(?:Ein Bild, das|A picture containing)/iu;
/** A picture and the text that names it can be this far apart, in points. */
const NEAR = 100;
/** Letters. What is longer is no caption. */
const LONGEST_CAPTION = 300;
/** Square points. The name beside a logo is its description. */
const SMALLEST_AREA = 5000;
/** Share of a description that may stand beside the words of the caption. */
const MOST_NEW = 0.15;

const lettersOf = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const pageOf = node =>
  node.content?.[0]?.page ?? node.children?.map(pageOf).find(page => page !== undefined);
const gapOf = (a, b) => Math.max(0, a[0] - b[2], b[0] - a[2], a[1] - b[3], b[1] - a[3]);

function repeats(alt, text) {
  const [own, other] = [lettersOf(alt), lettersOf(text)];
  if (!own || !other) return !own;
  return (
    other.includes(own) ||
    (own.includes(other) && own.length - other.length <= MOST_NEW * own.length)
  );
}

/**
 * Marks these pictures with `isUnsaid`. Their old words stay until there are better ones.
 *
 * @param {Object[]} nodes - Of a plan.
 */
export function findEmptyWords(nodes) {
  const figures = [];
  const texts = [];
  const visit = node => {
    if (node.role === 'Figure') figures.push(node);
    else if (node.text && node.box) texts.push(node);
    else {
      const parts = node.children || [];
      parts.forEach(visit);
      // A caption in parts: its number, its words.
      if (parts.length > 1 && parts.every(({ text, box }) => text && box)) {
        texts.push({ ...parts[0], text: parts.map(({ text }) => text).join(' ') });
      }
    }
  };
  nodes.forEach(visit);
  const onPage = new Map();
  for (const node of texts) {
    onPage.set(pageOf(node), `${onPage.get(pageOf(node)) ?? ''} ${node.text}`);
  }
  const captions = texts.filter(({ text }) => text.length <= LONGEST_CAPTION);
  for (const figure of figures) {
    const { alt, box } = figure;
    if (!alt) continue;
    const isLarge = box && (box[2] - box[0]) * (box[3] - box[1]) >= SMALLEST_AREA;
    const page = pageOf(figure);
    if (
      !isDescription(alt) ||
      BY_PROGRAM.test(alt) ||
      repeatOf(alt, onPage.get(page)) ||
      (isLarge &&
        captions.some(
          node => pageOf(node) === page && gapOf(node.box, box) < NEAR && repeats(alt, node.text)
        ))
    ) {
      figure.isUnsaid = true;
    }
  }
}
