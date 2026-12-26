// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The free room around the paragraphs of a PDF page: up to the next text, the
 * next picture, the edge of the box they stand in, or the margin of the page.
 *
 * @module services/translation/engine/pdfRoom
 */
import { boxAlong } from './pdfParagraphs.js';

/** Text and what is beside it keep this many letter heights between them. */
const GUTTER = 0.6;
const LETTER_TOP = 0.8;
const LETTER_BOTTOM = 0.25;

const boundsOf = lines => ({
  u0: Math.min(...lines.map(({ u0 }) => u0)),
  u1: Math.max(...lines.map(({ u1 }) => u1)),
  top: Math.max(...lines.map(({ v, size }) => v + LETTER_TOP * size)),
  bottom: Math.min(...lines.map(({ v, size }) => v - LETTER_BOTTOM * size))
});

const holds = (outer, inner) =>
  outer.u0 <= inner.u0 + 1 &&
  outer.u1 >= inner.u1 - 1 &&
  outer.bottom <= inner.bottom + 1 &&
  outer.top >= inner.top - 1;

/**
 * @param {{ paragraphs: Object[], others: Object[] }} page - From `paragraphsOf`.
 * @param {Array<{ box: number[], isPicture: boolean }>} shapes
 * @param {number[]} pageBox - left, bottom, right, top.
 * @returns {(paragraph: Object) => { left: number, right: number, bottom: number }}
 */
export function roomFinder({ paragraphs, others }, shapes, pageBox) {
  const texts = [...paragraphs, ...others].map(({ turn, lines }) => ({
    turn,
    lines,
    ...boundsOf(lines)
  }));
  const along = [0, 1, 2, 3].map(turn => {
    const own = texts.filter(text => text.turn === turn);
    const [u0, bottom, u1, top] = boxAlong(turn, pageBox);
    const sheet = { u0, u1, top, bottom };
    // The margins of the page, as its text keeps them.
    const margin = own.length
      ? {
          u0: Math.min(...own.map(text => text.u0)),
          u1: Math.max(...own.map(text => text.u1)),
          bottom: Math.min(...own.map(text => text.bottom))
        }
      : sheet;
    const boxes = shapes
      .filter(({ isUnderline }) => !isUnderline)
      .map(({ box }) => {
        const [left, low, right, high] = boxAlong(turn, box);
        return { u0: left, u1: right, bottom: low, top: high };
      });
    return { own, sheet, margin, boxes };
  });

  return ({ turn, lines, size, leaders }) => {
    const { own, sheet, margin, boxes } = along[turn];
    const place = boundsOf(lines);
    const gutter = GUTTER * size;
    const mirrored = Math.max(4, Math.min(margin.u0 - sheet.u0, 72));
    let left = Math.min(place.u0, margin.u0);
    let right = Math.max(place.u1, margin.u1, sheet.u1 - mirrored);
    let bottom = Math.min(place.bottom, margin.bottom);

    for (const box of boxes) {
      if (holds(box, place)) {
        // Its own box: keep the distance to the edges that the text has now.
        const inset = Math.min(gutter, Math.max(2, place.u0 - box.u0));
        left = Math.max(left, Math.min(place.u0, box.u0 + inset));
        right = Math.min(right, Math.max(place.u1, box.u1 - inset));
        bottom = Math.max(bottom, Math.min(place.bottom, box.bottom + 1));
        continue;
      }
      const isBeside = box.top > place.bottom && box.bottom < place.top - 1;
      if (isBeside && box.u0 >= place.u1 - 1) {
        right = Math.min(right, Math.max(place.u1, box.u0 - gutter / 2));
      }
      if (isBeside && box.u1 <= place.u0 + 1) {
        left = Math.max(left, Math.min(place.u0, box.u1 + gutter / 2));
      }
    }
    for (const text of own) {
      if (text.lines === lines || leaders.some(leader => leader.lines === text.lines)) continue;
      const isBeside = text.top > place.bottom + 1 && text.bottom < place.top - 1;
      if (isBeside && text.u0 >= place.u1 - 1) {
        right = Math.min(right, Math.max(place.u1, text.u0 - gutter));
      }
      if (isBeside && text.u1 <= place.u0 + 1) {
        left = Math.max(left, Math.min(place.u0, text.u1 + gutter));
      }
    }
    // Below: whatever comes first under the width it may take.
    for (const other of [...own, ...boxes]) {
      if (other.lines === lines || holds(other, place)) continue;
      if (other.top > place.bottom + 1 || other.u1 < place.u0 || other.u0 > right) continue;
      bottom = Math.max(bottom, Math.min(place.bottom, other.top + 1));
    }
    return { left, right, bottom: bottom + LETTER_BOTTOM * size };
  };
}
