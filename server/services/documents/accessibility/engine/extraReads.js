// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Limits what a file may cost for second looks: text recognition of pages that have text already,
 * to check or to correct it. Pages that are only pictures do not count, they have nothing else.
 *
 * What is not read any more stays a doubt for a person.
 *
 * @module services/documents/accessibility/engine/extraReads
 */

/**
 * Recognition takes hatching and the areas of plans and maps for thousands of letters. With so many
 * shapes in the place to read, it needs minutes and mostly finds nothing.
 */
export const MOST_SHAPES = 20_000;
/** One look, and all looks of a file together, in milliseconds. */
export const ONE_LOOK = 45_000;
export const ALL_LOOKS = 120_000;

const TOO_LATE = Symbol('too late');

/** Whether more shapes than this reach into a part of the page. */
function isCrowded({ shapes = [] }, part, most) {
  if (shapes.length <= most) return false;
  if (!part) return true;
  let count = 0;
  for (const { box } of shapes) {
    if (box[1] < part.top && box[3] > part.bottom && (count += 1) > most) return true;
  }
  return false;
}

async function within(limit, answer) {
  let timer;
  const late = new Promise(resolve => {
    timer = setTimeout(resolve, limit, TOO_LATE);
  });
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {(page: Object, at: number, total: number, part?: Object) => Promise<Object|null>} read
 * @param {{ mostShapes?: number, oneLook?: number, allLooks?: number }} [limits]
 * @returns {{ read: Function, skipped: Set<number> }} `read`: the same function, which answers null
 *   where a limit is reached. `skipped`: the pages, by index, that this has happened to.
 */
export function limitedReads(
  read,
  { mostShapes = MOST_SHAPES, oneLook = ONE_LOOK, allLooks = ALL_LOOKS } = {}
) {
  const skipped = new Set();
  /** Pages that took too long once. Another part of them would too. */
  const slow = new Set();
  let spent = 0;
  let busy = 0;
  let since = 0;
  // Looks side by side take their time only once.
  const spentUntilNow = () => spent + (busy ? performance.now() - since : 0);
  const limited = async (page, at, total, part) => {
    const left = Math.ceil(Math.min(oneLook, allLooks - spentUntilNow()));
    if (left <= 1 || slow.has(page.index) || isCrowded(page, part, mostShapes)) {
      skipped.add(page.index);
      return null;
    }
    if (!busy) since = performance.now();
    busy += 1;
    try {
      const answer = await within(left, read(page, at, total, part));
      if (answer !== TOO_LATE) return answer;
      slow.add(page.index);
      skipped.add(page.index);
      return null;
    } finally {
      busy -= 1;
      if (!busy) spent += performance.now() - since;
    }
  };
  return { read: limited, skipped };
}
