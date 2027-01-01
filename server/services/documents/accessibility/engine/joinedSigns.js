// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Signs that stand for several letters, such as one drawing for `tt`. All letters of such a sign come
 * with the place of the whole sign. Each gets its own part of it, or they look like letters drawn on
 * top of each other, and a word falls apart: `Mit tel`.
 *
 * @module services/documents/accessibility/engine/joinedSigns
 */
const LONGEST = 4;

const isDrawn = ({ code, box }) => code > 32 && code !== 160 && box[2] > box[0];
/** `tt` can be one drawing. Two `4` on one place are a number that was drawn twice. */
const canJoin = (a, b) => a.code !== b.code || /[flstz]/.test(String.fromCodePoint(a.code));
const isSamePlace = (a, b) =>
  a.text === b.text &&
  a.x === b.x &&
  a.y === b.y &&
  a.box.every((edge, at) => edge === b.box[at]) &&
  canJoin(a, b);

/** The parts of a box along the text. Null for text that runs across the page. */
function partsOf([l, b, r, t], [a, slope], count) {
  const part = (from, to, at) => from + ((to - from) * at) / count;
  const each = Array.from({ length: count }, (_, at) => at);
  if (Math.abs(slope) < 0.03 * Math.abs(a)) {
    const [from, to] = a > 0 ? [l, r] : [r, l];
    return each.map(at => {
      const ends = [part(from, to, at), part(from, to, at + 1)];
      return [Math.min(...ends), b, Math.max(...ends), t];
    });
  }
  if (Math.abs(a) < 0.03 * Math.abs(slope)) {
    const [from, to] = slope > 0 ? [b, t] : [t, b];
    return each.map(at => {
      const ends = [part(from, to, at), part(from, to, at + 1)];
      return [l, Math.min(...ends), r, Math.max(...ends)];
    });
  }
  return null;
}

/** @param {Object[]} characters - Of a page, from `readPages`. Their boxes are changed. */
export function partJoinedSigns(characters) {
  for (let at = 0; at < characters.length; at += 1) {
    const first = characters[at];
    if (!isDrawn(first)) continue;
    let end = at + 1;
    while (end < characters.length && end - at < LONGEST && isSamePlace(first, characters[end])) {
      end += 1;
    }
    if (end - at > 1) {
      const whole = first.box;
      const parts = partsOf(whole, first.text.matrix, end - at);
      parts?.forEach((box, index) => (characters[at + index].box = box));
      // A space drawn inside such a sign is no gap between two words.
      const next = characters[end];
      const isInside =
        next?.code === 32 &&
        next.text === first.text &&
        next.y === first.y &&
        parts &&
        next.box[0] >= whole[0] &&
        next.box[2] <= whole[2] &&
        next.box[1] >= whole[1] &&
        next.box[3] <= whole[3];
      if (isInside) next.box = [parts[0][0], parts[0][1], parts[0][0], parts[0][3]];
    }
    at = end - 1;
  }
}
