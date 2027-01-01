// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Invisible text that lies over its own letters. Drawing programs write the letters of a plan as
 * lines and add the text without drawing it, so that it can be searched. What people see there is
 * the text: it is read like any other, and its drawn letters are no part of a drawing.
 *
 * @module services/documents/accessibility/engine/tracedText
 */
import { join } from './boxes.js';
import { nearIn } from './touching.js';

/** Fewer letters can lie over a drawing by chance. */
const FEWEST_LETTERS = 20;
const MOSTLY = 0.8;
/** One drawn part can be a whole word, but not a whole page of them. */
const MOST_OF_ONE = 12;

const isLetter = ({ code }) => code > 32 && code !== 160;
const middleOf = ([l, b, r, t]) => [(l + r) / 2, (b + t) / 2];
const holds = ([l, b, r, t], [x, y], room) =>
  x >= l - room && x <= r + room && y >= b - room && y <= t + room;
const thinnest = ([l, b, r, t]) => Math.min(t - b, r - l);
const longest = ([l, b, r, t]) => Math.max(t - b, r - l);

/** Whether a shape is drawn where the letter stands, and no larger than a word of its size. */
function isOfLetter(shape, box, size) {
  const [wide, high] = [shape[2] - shape[0], shape[3] - shape[1]];
  const [less, more] = wide < high ? [wide, high] : [high, wide];
  if (less > 1.4 * size || more > MOST_OF_ONE * size) return false;
  // A line below or through words is longer than a letter and has no height.
  if (more > 1.4 * size && less < 0.3 * size) return false;
  const room = 0.15 * size;
  return holds(box, middleOf(shape), room) || holds(shape, middleOf(box), 0);
}

/** The page with its traced text as text that is seen, without the shapes that draw the letters. */
export function withTracedText(page) {
  const invisible = page.characters.filter(own => isLetter(own) && own.text.isInvisible);
  if (invisible.length < FEWEST_LETTERS) return page;
  const pictures = page.shapes.filter(({ isPicture }) => isPicture).map(({ box }) => box);
  // Under a picture it is what somebody recognised on a scan.
  const letters = invisible.filter(
    ({ box }) => !pictures.some(picture => holds(picture, middleOf(box), 0))
  );
  if (letters.length < FEWEST_LETTERS) return page;
  const drawn = page.shapes.filter(({ isPicture }) => !isPicture);
  if (drawn.length * MOST_OF_ONE < letters.length) return page;
  const near = nearIn(drawn, ({ box }) => box);
  const proofs = new Map();
  let proven = 0;
  const used = new Set();
  for (const { box, text } of letters) {
    const size = Math.max(thinnest(box), 0.6 * longest(box));
    const own = near(box, 0.2 * size).filter(shape => isOfLetter(shape.box, box, size));
    const proof = proofs.get(text) || { all: 0, hit: 0, shapes: [] };
    proofs.set(text, proof);
    proof.all += 1;
    // A dot is no letter.
    const isDrawn = own.length && longest(own.map(shape => shape.box).reduce(join)) > 0.25 * size;
    if (isDrawn) {
      proof.hit += 1;
      proven += 1;
    }
    for (const shape of own) {
      proof.shapes.push(shape);
      used.add(shape);
    }
  }
  if (proven < MOSTLY * letters.length || used.size * MOST_OF_ONE < proven) return page;
  const shown = new Map();
  const gone = new Set();
  for (const [text, { all, hit, shapes }] of proofs) {
    if (hit < 0.5 * all) continue;
    shown.set(text, { ...text, isInvisible: false });
    for (const shape of shapes) gone.add(shape);
  }
  return {
    ...page,
    characters: page.characters.map(own =>
      shown.has(own.text) ? { ...own, text: shown.get(own.text) } : own
    ),
    texts: page.texts.map(text => shown.get(text) || text),
    shapes: page.shapes.filter(shape => !gone.has(shape))
  };
}
