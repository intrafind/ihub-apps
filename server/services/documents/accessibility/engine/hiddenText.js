// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Text that is drawn and that nobody sees: cut away by the window it stands in, under an area, or in
 * the color of its ground. A program that puts the parts of long pages into windows leaves the lines
 * of the neighboring pages in the file.
 *
 * The places and colors only say which texts to look at. The proof is the page itself: it is drawn
 * with and without them. Where nothing changes, a text can still say what a picture or a drawing at
 * its place shows. Such a text is read, and somebody has to look at the page.
 *
 * @module services/documents/accessibility/engine/hiddenText
 */
import { cornersOn, drawn, drawPages, objectsOf, pixelsOf } from './drawnPages.js';
import { oldLayerOf } from './oldLayer.js';
import { nearIn } from './touching.js';

const INVISIBLE = 3;
const PIXELS_PER_POINT = 2;
const LONGEST_SIDE = 3000;
/** Pixels between two strips of a page that are drawn, and how many there are at most. */
const STRIP_GAP = 60;
const MOST_STRIPS = 4;
/**
 * From so many objects on a page is drawn in rows of this many pixels, and only where they are
 * needed: for each object pdfium goes through the whole picture that is asked for.
 */
const MANY_OBJECTS = 5000;
const ROW = 64;
/** Steps of a color channel. Up to the first nothing changes, up to the second hardly anything. */
const SAME = 4;
const FAINT = 20;
/** All of a place has one color. */
const FLAT = 12;
/** A color this near to its ground is worth a look. */
const NEAR_COLOR = 40;
/** The share of its letters a text needs to be the copy of another. */
const MOSTLY = 0.9;
/** A picture over this share of a page is the page, not a part of it. */
const SHEET = 0.6;
/** A shape with more points than a frame can be a letter without curves. */
const MANY_POINTS = 6;

const centerOf = ([l, b, r, t]) => [(l + r) / 2, (b + t) / 2];
const holds = ([l, b, r, t], [x, y]) => x >= l && x <= r && y >= b && y <= t;
const join = (a, b) => [
  Math.min(a[0], b[0]),
  Math.min(a[1], b[1]),
  Math.max(a[2], b[2]),
  Math.max(a[3], b[3])
];
const sizeOf = ([l, b, r, t]) => (r - l) * (t - b);
const isApart = (a, b) => a[2] <= b[0] || a[0] >= b[2] || a[3] <= b[1] || a[1] >= b[3];
const isNear = (one, other) => one.every((value, at) => Math.abs(value - other[at]) <= NEAR_COLOR);
const WHITE = [255, 255, 255];
const isLetter = ({ code }) => code > 32 && code !== 160;
const isSign = ({ code }) => code > 32 && /[\p{L}\p{N}]/u.test(String.fromCodePoint(code));
const isDrawn = ({ isInvisible, isClipping, alpha }) =>
  !isInvisible && !isClipping && !(alpha < 0.02);

/** Why nobody may see a text, or null. Asks only for places and colors. */
function reasonOf({ text, letters }, groundsNear) {
  if (text.clip && letters.every(({ box }) => isApart(box, text.clip))) return 'cut';
  const centers = letters.map(({ box }) => centerOf(box));
  const areas = groundsNear([...centers[0], ...centers[0]]).filter(({ box, clip }) =>
    centers.every(center => holds(box, center) && (!clip || holds(clip, center)))
  );
  if (areas.some(({ order }) => order > text.order)) return 'covered';
  const ground = areas.at(-1);
  if (ground?.isPicture || ground?.isShading) return null;
  return isNear(text.color, ground?.color || WHITE) ? 'colored' : null;
}

/**
 * Of a text that is drawn twice at one place, pdfium gives the letters only once. The other one can be
 * the one that is seen, so the two are looked at together.
 */
function doublesOf(page) {
  const read = new Set(page.characters.map(({ text }) => text));
  const mute = page.texts.filter(text => !read.has(text) && isDrawn(text));
  const placeOf = ({ matrix: [, , , , x, y] }) => [x, y, x, y];
  const muteNear = nearIn(mute, placeOf);
  return text => {
    const { matrix, fontSize } = text;
    const room = 0.5 * fontSize * Math.hypot(matrix[2], matrix[3]);
    return muteNear(placeOf(text), room).filter(other =>
      [4, 5].every(at => Math.abs(other.matrix[at] - matrix[at]) <= room)
    );
  };
}

/** The texts of a page that have to be looked at, by what stands at their place. */
function suspectsOf(page) {
  const byText = new Map();
  for (const letter of page.characters) {
    if (!isLetter(letter) || !isDrawn(letter.text)) continue;
    if (!holds(page.pageBox, centerOf(letter.box))) continue;
    if (!byText.has(letter.text)) byText.set(letter.text, []);
    byText.get(letter.text).push(letter);
  }
  const doubles = doublesOf(page);
  const groundsNear = nearIn(
    page.shapes.filter(({ isPicture, isShading, isFilled }) => isPicture || isShading || isFilled)
  );
  const suspects = [...byText].flatMap(([text, letters]) => {
    const reason = reasonOf({ text, letters }, groundsNear);
    if (!reason) return [];
    const box = letters.map(own => own.box).reduce(join);
    // What belongs to a link or a field stays with it.
    return page.annotations.some(own => !isApart(own.box, box))
      ? []
      : [{ text, letters, box, reason, isWord: letters.some(isSign), doubles: doubles(text) }];
  });
  // Dots and dashes alone are not worth a look.
  if (!suspects.some(({ isWord }) => isWord)) return [];
  // The old text of a scan lies under its picture or stands on it in white.
  return suspects.some(({ reason }) => reason !== 'cut') && oldLayerOf(page)
    ? suspects.filter(({ reason }) => reason === 'cut')
    : suspects;
}

/** Tells for texts nobody sees whether something at their place may show the same words. */
function copyFinder({ characters, shapes, pageBox }, suspects) {
  const own = new Set(suspects.map(({ text }) => text));
  const seen = characters.filter(
    letter => isLetter(letter) && isDrawn(letter.text) && !own.has(letter.text)
  );
  const windows = new Set(seen.flatMap(({ text }) => (text.clip ? [String(text.clip)] : [])));
  const byCode = new Map();
  for (const letter of seen) {
    if (!byCode.has(letter.code)) byCode.set(letter.code, []);
    byCode.get(letter.code).push(letter.box);
  }
  const nearOf = new Map();
  const twinsNear = (code, ...place) => {
    if (!nearOf.has(code))
      nearOf.set(
        code,
        nearIn(byCode.get(code) || [], box => box)
      );
    return nearOf.get(code)(...place);
  };
  const hasTwin = ({ code, box }) => {
    const [x, y] = centerOf(box);
    const room = 0.5 * Math.max(box[3] - box[1], box[2] - box[0]);
    return twinsNear(code, [x, y, x, y], room).some(other => {
      const [left, low] = centerOf(other);
      return Math.abs(left - x) <= room && Math.abs(low - y) <= room;
    });
  };
  const drawingsNear = nearIn(
    shapes.filter(
      ({ isPicture, isShading, hasCurves, points }) =>
        isPicture || isShading || hasCurves || points > MANY_POINTS
    )
  );
  const sheets = shapes.filter(own => own.isPicture && sizeOf(own.box) >= SHEET * sizeOf(pageBox));
  return ({ text, letters, box, reason, spread }) => {
    // Under the picture of a whole page is what the page says, also where it looks empty.
    const isUnder = own => own.order > text.order && holds(own.box, centerOf(box));
    if (reason !== 'cut' && sheets.some(isUnder)) return true;
    if (spread <= FLAT) return false;
    // Other text of the same window can be seen: it is a real window, and this stands beside it.
    if (reason === 'cut' && windows.has(String(text.clip))) return false;
    if (letters.filter(hasTwin).length >= MOSTLY * letters.length) return false;
    // Words can be a picture, or be drawn as shapes.
    return drawingsNear(box).some(
      shape => !isApart(shape.clip || shape.box, box) && !isApart(shape.box, box)
    );
  };
}

/** Like `drawn`, but row by row. Rows without one of the places stay empty. */
function drawnInRows(module, page, size, [left, top, right, bottom], places) {
  const line = 4 * (right - left);
  const data = new Uint8Array(line * (bottom - top));
  for (let from = top; from < bottom; from += ROW) {
    const to = Math.min(bottom, from + ROW);
    if (!places.some(([, y0, , y1]) => y0 < to && y1 > from)) continue;
    data.set(drawn(module, page, size, [left, from, right, to]), line * (from - top));
  }
  return data;
}

/** The largest step between two pictures in a box, and between two pixels of the first one there. */
function compare([before, after], width, [x0, y0, x1, y1]) {
  let step = 0;
  const [low, high] = [
    [255, 255, 255],
    [0, 0, 0]
  ];
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      for (let channel = 0; channel < 3; channel += 1) {
        const at = (y * width + x) * 4 + channel;
        const value = before[at];
        step = Math.max(step, Math.abs(value - after[at]));
        if (value < low[channel]) low[channel] = value;
        if (value > high[channel]) high[channel] = value;
      }
    }
  }
  return { step, spread: Math.max(...high.map((value, channel) => value - low[channel])) };
}

/** Boxes that lie one above the other, joined to few strips: less has to be drawn than the page. */
function stripsOf(boxes) {
  const strips = [];
  for (const box of [...boxes].sort((a, b) => a[1] - b[1])) {
    const last = strips.at(-1);
    if (last && box[1] - last[3] < STRIP_GAP) strips[strips.length - 1] = join(last, box);
    else strips.push(box);
  }
  return strips.length > MOST_STRIPS ? [strips.reduce(join)] : strips;
}

/** Draws the places of the suspects of a page with and without them. */
function lookAt(module, page, suspects, isCrowded) {
  const size = pixelsOf(module, page, PIXELS_PER_POINT, LONGEST_SIDE);
  const places = cornersOn(
    module,
    page,
    size,
    suspects.map(({ box }) => box)
  ).map(([left, top, right, bottom]) => [
    Math.max(0, left - 2),
    Math.max(0, top - 2),
    Math.min(size.width, right + 2),
    Math.min(size.height, bottom + 2)
  ]);
  const isOnPage = ([x0, y0, x1, y1]) => x1 > x0 && y1 > y0;
  const seen = places.filter(isOnPage);
  const strips = stripsOf(seen);
  const draw = isCrowded ? drawnInRows : drawn;
  const pictures = () => strips.map(strip => draw(module, page, size, strip, seen));
  const objects = objectsOf(module, page);
  const before = pictures();
  for (const { key } of suspects.flatMap(({ text, doubles }) => [text, ...doubles]))
    module._FPDFTextObj_SetTextRenderMode(objects.get(key), INVISIBLE);
  const after = pictures();
  suspects.forEach((suspect, index) => {
    const [x0, y0, x1, y1] = places[index];
    const no = strips.findIndex(([, top, , bottom]) => y0 >= top && y1 <= bottom);
    if (no < 0 || !isOnPage(places[index])) return;
    const [left, top, right] = strips[no];
    const box = [x0 - left, y0 - top, x1 - left, y1 - top];
    Object.assign(suspect, compare([before[no], after[no]], right - left, box));
  });
}

/** The same texts at the same places look the same when the file is read again. */
const placeOf = suspects =>
  suspects.map(({ text, reason, box }) => [text.key, reason, ...box.map(Math.round)]).join();

/**
 * Marks the texts of pages that nobody sees with `isHidden`, and those of which that is not sure
 * with `isHardToSee`. Pages without a suspect are not drawn.
 *
 * @param {Object} module - pdfium.
 * @param {Uint8Array} bytes - The file of the pages.
 * @param {Object[]} pages - As `readDocument` returns them.
 * @param {Map<string, Object[]>} [looks] - What was seen on pages before. Gets what is seen now.
 */
export function markHiddenText(module, bytes, pages, looks = new Map()) {
  const wanted = pages.flatMap(page => {
    const suspects = suspectsOf(page);
    const place = `${page.index}:${placeOf(suspects)}`;
    return suspects.length ? [{ page, suspects, place }] : [];
  });
  drawPages(
    module,
    bytes,
    wanted.filter(({ place }) => !looks.has(place)),
    (own, { page, suspects }) =>
      lookAt(module, own, suspects, page.shapes.length + page.texts.length >= MANY_OBJECTS)
  );
  for (const { page, suspects, place } of wanted) {
    if (!looks.has(place)) {
      looks.set(
        place,
        suspects.map(({ step = Infinity, spread }) => ({ step, spread }))
      );
    }
    looks.get(place).forEach((look, at) => Object.assign(suspects[at], look));
    const mayBeCopy = copyFinder(page, suspects);
    for (const suspect of suspects) {
      if (suspect.step > FAINT) continue;
      if (suspect.step <= SAME && !mayBeCopy(suspect)) suspect.text.isHidden = true;
      else if (suspect.isWord) suspect.text.isHardToSee = true;
    }
  }
}

/** The pages on which a plan reads a text that perhaps nobody sees. */
export function pagesWithDoubt(plan, pages) {
  const doubts = pages.map(
    ({ texts }) => new Set(texts.filter(own => own.isHardToSee).map(({ key }) => key))
  );
  const found = new Set();
  const visit = ({ content = [], children = [] }) => {
    for (const { page, keys = [] } of content) {
      if (keys.some(key => doubts[page]?.has(key))) found.add(page);
    }
    children.forEach(visit);
  };
  if (doubts.some(({ size }) => size)) plan.children.forEach(visit);
  return [...found];
}
