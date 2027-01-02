// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What stands on the pages of a PDF: every character with its place and its
 * look, and the lines and pictures around it, read with pdfium.
 *
 * A PDF has no paragraphs. It has instructions that draw some characters
 * somewhere, and pdfium makes one text object of each. The objects are
 * numbered as they stand in the file, so `pdfContent` finds the instruction of
 * an object again.
 *
 * @module services/translation/engine/pdfPages
 */
import { PDFiumLibrary } from '@hyzyla/pdfium';
import { TranslationError } from '../errors.js';

const TEXT = 1;
const PATH = 2;
const PICTURE = 3;
const SHADING = 4;
const FORM = 5;
/** Text that is not drawn, as text recognition puts it behind the picture of a page. */
const INVISIBLE = 3;
/** From here on a text cuts out what is drawn after it. */
const CLIPPING = 4;
/** Forms in forms in forms: no real file goes deeper. */
const DEEPEST = 8;
const PASSWORD_ERROR = 4;

const BOLD_NAME = /bold|black|heavy|demi(?!c)|-medi$|-medi(?=ital)|-(bd|blk|hv)|^(cm|sf)bx|\.B$/i;
/** Only a name that says nothing leaves it to the number in the file, which is often a guess. */
const NO_NAME = /^$|^[A-Z0-9+]{6,}(-|$)|^CIDFont/;
const ITALIC_NAME = /italic|oblique|-ital?$|[a-z]it$|obl$|slant|^(cm|sf)ti|^cmmi|\.I$/i;

let library = null;
/** One per thread; a worker that is asked for one file has its own. */
const pdfium = async () => {
  library ??= await PDFiumLibrary.init();
  return library.module;
};

/** Calls into pdfium that write their results into memory. */
class Memory {
  constructor(module) {
    this.module = module;
    this.at = module.wasmExports.malloc(64);
  }

  floats(count, call) {
    if (!call(this.at)) return null;
    // Asked several times for each object and each letter: a view of the memory would cost more.
    const { HEAPF32 } = this.module;
    const first = this.at >> 2;
    const values = new Array(count);
    for (let index = 0; index < count; index += 1) values[index] = HEAPF32[first + index];
    return values;
  }

  /** @param {2|4} count */
  numbers(count, call) {
    const { at } = this;
    // pdfium takes exactly as many places as it has numbers.
    if (!(count === 2 ? call(at, at + 4) : call(at, at + 4, at + 8, at + 12))) return null;
    const { HEAPU32 } = this.module;
    const values = new Array(count);
    for (let index = 0; index < count; index += 1) values[index] = HEAPU32[(at >> 2) + index];
    return values;
  }

  text(call) {
    const size = call(0, 0);
    if (!size) return '';
    const at = this.module.wasmExports.malloc(size);
    call(at, size);
    const text = Buffer.from(this.module.HEAPU8.subarray(at, at + size - 1)).toString('utf8');
    this.module.wasmExports.free(at);
    return text;
  }

  free() {
    this.module.wasmExports.free(this.at);
  }
}

/** `[a b c d e f]` of `inner`, seen from outside `outer`. */
export const multiply = (inner, outer) => [
  inner[0] * outer[0] + inner[1] * outer[2],
  inner[0] * outer[1] + inner[1] * outer[3],
  inner[2] * outer[0] + inner[3] * outer[2],
  inner[2] * outer[1] + inner[3] * outer[3],
  inner[4] * outer[0] + inner[5] * outer[2] + outer[4],
  inner[4] * outer[1] + inner[5] * outer[3] + outer[5]
];
const IDENTITY = [1, 0, 0, 1, 0, 0];
const CURVE = 1;
const MOVE = 2;

function boxIn(matrix, [left, bottom, right, top]) {
  const xs = [];
  const ys = [];
  for (const [x, y] of [
    [left, bottom],
    [left, top],
    [right, bottom],
    [right, top]
  ]) {
    xs.push(x * matrix[0] + y * matrix[2] + matrix[4]);
    ys.push(x * matrix[1] + y * matrix[3] + matrix[5]);
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The font of a text object: its name without the subset prefix, and its weight. */
function fontOf(module, memory, object, known) {
  const font = module._FPDFTextObj_GetFont(object);
  if (!known.has(font)) {
    const name = memory
      .text((at, size) => module._FPDFFont_GetBaseFontName(font, at, size))
      .replace(/^[A-Z]{6}\+/, '');
    const flags = module._FPDFFont_GetFlags(font);
    known.set(font, {
      name,
      isBold:
        BOLD_NAME.test(name) || (NO_NAME.test(name) && module._FPDFFont_GetWeight(font) >= 600),
      isItalic: ITALIC_NAME.test(name) || Boolean(flags & 64),
      isSerif: Boolean(flags & 2),
      isFixed: Boolean(flags & 1)
    });
  }
  return known.get(font);
}

/** A line of letters has some hundred points; a map drawn in one go has many thousands. */
const MOST_POINTS = 12000;
const FEW_POINTS = 16;
/** Corners of an arrow, and its largest side in points. */
const [FEWEST_CORNERS, MOST_CORNERS] = [3, 9];
const LARGEST_ARROW = 160;
/** Points. Of a smaller round shape nobody asks for its outline. */
const LARGE_ROUND = 12;
/** Points. A line this wide with so many corners can be the curve of a chart. */
const WIDE_LINE = 60;
const MOST_IN_COURSE = 600;

/**
 * The box of a drawn line from its points, and its ends. pdfium's own box is several times as
 * high as the line, because it leaves room for sharp corners.
 */
function lineBox(module, memory, object, matrix) {
  const count = module._FPDFPath_CountSegments(object);
  if (count < 2 || count > FEW_POINTS) return null;
  const own = memory.floats(6, at => module._FPDFPageObj_GetMatrix(object, at)) || IDENTITY;
  const width = memory.floats(1, at => module._FPDFPageObj_GetStrokeWidth(object, at))?.[0] || 0;
  const [a, b, c, d, e, f] = multiply(own, matrix);
  const half = (width * Math.sqrt(Math.abs(a * d - b * c))) / 2;
  const xs = [];
  const ys = [];
  for (let index = 0; index < count; index += 1) {
    const segment = module._FPDFPath_GetPathSegment(object, index);
    const point = memory.floats(2, at => module._FPDFPathSegment_GetPoint(segment, at, at + 4));
    if (!point) return null;
    xs.push(a * point[0] + c * point[1] + e);
    ys.push(b * point[0] + d * point[1] + f);
  }
  const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const isUpright = box[3] - box[1] > box[2] - box[0];
  const isClosed = xs[0] === xs.at(-1) && ys[0] === ys.at(-1);
  return {
    // Only across the line: its ends are where they are.
    box: isUpright
      ? [box[0] - half, box[1], box[2] + half, box[3]]
      : [box[0], box[1] - half, box[2], box[3] + half],
    // Where a line with corners begins and ends, as between two boxes of a diagram.
    ...(count > 2 && !isClosed ? { ends: [0, count - 1].map(at => [xs[at], ys[at]]) } : {})
  };
}

/** The points a line goes through, without those that only pull its curves. */
function courseOf(module, memory, object, points, matrix) {
  const own = memory.floats(6, at => module._FPDFPageObj_GetMatrix(object, at)) || IDENTITY;
  const [a, b, c, d, e, f] = multiply(own, matrix);
  const course = [];
  let pulls = 0;
  for (let index = 0; index < points; index += 1) {
    const segment = module._FPDFPath_GetPathSegment(object, index);
    const isCurve = module._FPDFPathSegment_GetType(segment) === CURVE;
    pulls = isCurve ? pulls + 1 : 0;
    // A curve is two points that pull, and the one where it ends.
    if (isCurve && pulls % 3) continue;
    const point = memory.floats(2, at => module._FPDFPathSegment_GetPoint(segment, at, at + 4));
    if (!point) return null;
    const [x, y] = point;
    course.push([a * x + c * y + e, b * x + d * y + f]);
  }
  return course;
}

/** What two boxes share; without one of them it is the other. */
const shared = (one, other) =>
  one && other
    ? [
        Math.max(one[0], other[0]),
        Math.max(one[1], other[1]),
        Math.min(one[2], other[2]),
        Math.min(one[3], other[3])
      ]
    : one || other;

/** What can be seen of an object at most: the box all its clip paths share. */
function clipOf(module, memory, object, matrix) {
  const clip = module._FPDFPageObj_GetClipPath(object);
  const count = clip ? module._FPDFClipPath_CountPaths(clip) : 0;
  let seen = null;
  for (let path = 0; path < Math.min(count, FEW_POINTS); path += 1) {
    const points = module._FPDFClipPath_CountPathSegments(clip, path);
    if (points < 1 || points > 16 * FEW_POINTS) continue;
    const xs = [];
    const ys = [];
    for (let index = 0; index < points; index += 1) {
      const segment = module._FPDFClipPath_GetPathSegment(clip, path, index);
      const point = memory.floats(2, at => module._FPDFPathSegment_GetPoint(segment, at, at + 4));
      if (!point) continue;
      xs.push(point[0]);
      ys.push(point[1]);
    }
    if (!xs.length) continue;
    const box = boxIn(matrix, [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
    seen = shared(seen, box);
  }
  return seen;
}

/** Whether a drawn path is round somewhere; the start of a long one is enough to tell. */
function hasCurves(module, object, points) {
  for (let index = 0; index < Math.min(points, 4 * FEW_POINTS); index += 1) {
    const segment = module._FPDFPath_GetPathSegment(object, index);
    if (module._FPDFPathSegment_GetType(segment) === CURVE) return true;
  }
  return false;
}

/**
 * The box of a round shape and points on its outline. The box of pdfium goes around the points that pull the curves, which lie
 * outside of them: the slices of two charts then seem to overlap.
 */
function roundOf(module, memory, object, points, matrix) {
  const all = [];
  for (let index = 0; index < points; index += 1) {
    const segment = module._FPDFPath_GetPathSegment(object, index);
    const point = memory.floats(2, at => module._FPDFPathSegment_GetPoint(segment, at, at + 4));
    if (!point) return null;
    all.push({ point, isCurve: module._FPDFPathSegment_GetType(segment) === CURVE });
  }
  const seen = [];
  for (let index = 0; index < all.length; index += 1) {
    const curve = all.slice(index, index + 3);
    if (!index || curve.length < 3 || !curve.every(({ isCurve }) => isCurve)) {
      seen.push(all[index].point);
      continue;
    }
    const [from, one, two, to] = [all[index - 1], ...curve].map(({ point }) => point);
    for (const t of [0.25, 0.5, 0.75, 1]) {
      const rest = 1 - t;
      seen.push(
        [0, 1].map(
          axis =>
            rest ** 3 * from[axis] +
            3 * rest ** 2 * t * one[axis] +
            3 * rest * t ** 2 * two[axis] +
            t ** 3 * to[axis]
        )
      );
    }
    index += 2;
  }
  const [xs, ys] = [0, 1].map(axis => seen.map(point => point[axis]));
  const [a, b, c, d, e, f] = matrix;
  return {
    box: boxIn(matrix, [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]),
    outline: seen.map(([x, y]) => [a * x + c * y + e, b * x + d * y + f])
  };
}

/**
 * The box of every part of a filled path. Office programs draw all borders of a table row, or all
 * bars of a chart, as one path; the box around all of them says nothing.
 */
function partsOf(module, memory, object, points, matrix) {
  const parts = [];
  let xs = [];
  let ys = [];
  const close = () => {
    if (xs.length > 1) {
      parts.push(
        boxIn(matrix, [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)])
      );
    }
    xs = [];
    ys = [];
  };
  for (let index = 0; index < points; index += 1) {
    const segment = module._FPDFPath_GetPathSegment(object, index);
    if (module._FPDFPathSegment_GetType(segment) === MOVE) close();
    const point = memory.floats(2, at => module._FPDFPathSegment_GetPoint(segment, at, at + 4));
    if (!point) continue;
    xs.push(point[0]);
    ys.push(point[1]);
  }
  close();
  return parts;
}

/** Whether a path can be a line of letters drawn in one go, upright or level. */
function isWide([left, bottom, right, top], points) {
  const [width, height] = [right - left, top - bottom];
  const count = Math.max(width, height) / Math.max(0.1, Math.min(width, height));
  return count > 1.5 && points > 24 && points > 8 * count && points < MOST_POINTS;
}

/** Every object of a page: the texts by address, and where lines and pictures are. */
function objectsOf(module, memory, page, fonts, onlyLetters) {
  const texts = new Map();
  const shapes = [];
  const counts = new Map();
  // What is drawn later lies above what was drawn before.
  let order = 0;
  const walk = (count, get, matrix, key, depth, window = null) => {
    let textAt = 0;
    let formAt = 0;
    let pathAt = 0;
    let pictureAt = 0;
    let shadingAt = 0;
    for (let index = 0; index < count; index += 1) {
      const object = get(index);
      const type = module._FPDFPageObj_GetType(object);
      order += 1;
      if (type === TEXT) {
        const mode = module._FPDFTextObj_GetTextRenderMode(object);
        const size = memory.floats(1, at => module._FPDFTextObj_GetFontSize(object, at));
        const own = memory.floats(6, at => module._FPDFPageObj_GetMatrix(object, at)) || IDENTITY;
        const color = memory.numbers(4, (...at) => module._FPDFPageObj_GetFillColor(object, ...at));
        const font = fontOf(module, memory, object, fonts);
        const clip = onlyLetters ? null : shared(window, clipOf(module, memory, object, matrix));
        texts.set(object, {
          key: `${key}${textAt}`,
          order,
          mcid: key ? -1 : module._FPDFPageObj_GetMarkedContentID(object),
          isInvisible: mode === INVISIBLE,
          isClipping: mode >= CLIPPING,
          matrix: multiply(own, matrix),
          fontSize: size?.[0] || 0,
          color: color ? color.slice(0, 3) : [0, 0, 0],
          alpha: color ? color[3] / 255 : 1,
          font,
          isBold: font.isBold || mode === 2,
          ...(clip ? { clip } : {})
        });
        textAt += 1;
        continue;
      }
      if (type === FORM && depth < DEEPEST) {
        const own = memory.floats(6, at => module._FPDFPageObj_GetMatrix(object, at)) || IDENTITY;
        walk(
          module._FPDFFormObj_CountObjects(object),
          inner => module._FPDFFormObj_GetObject(object, inner),
          multiply(own, matrix),
          `${key}${formAt}/`,
          depth + 1,
          onlyLetters ? null : shared(window, clipOf(module, memory, object, matrix))
        );
        formAt += 1;
        continue;
      }
      if (onlyLetters) continue;
      const box = memory.floats(4, at =>
        module._FPDFPageObj_GetBounds(object, at, at + 4, at + 8, at + 12)
      );
      const shape = { isPicture: type === PICTURE, order };
      if (type === PICTURE) {
        shape.key = `${key}i${pictureAt}`;
        pictureAt += 1;
      }
      if (type === SHADING) {
        shape.key = `${key}s${shadingAt}`;
        shape.isShading = true;
        shadingAt += 1;
      }
      if (type === PATH) {
        shape.key = `${key}p${pathAt}`;
        pathAt += 1;
        shape.color = memory
          .numbers(4, (...at) => module._FPDFPageObj_GetFillColor(object, ...at))
          ?.slice(0, 3);
        shape.lineColor = memory
          .numbers(4, (...at) => module._FPDFPageObj_GetStrokeColor(object, ...at))
          ?.slice(0, 3);
        const drawn = memory.numbers(2, (...at) => module._FPDFPath_GetDrawMode(object, ...at));
        shape.isLine = drawn?.[1] === 1;
        shape.isFilled = Boolean(drawn?.[0]);
        shape.points = module._FPDFPath_CountSegments(object);
        shape.hasCurves = hasCurves(module, object, shape.points);
        if (shape.isFilled && !shape.hasCurves && shape.points <= 16 * FEW_POINTS) {
          // The points of a path are in its own space; the bounds of the object are not.
          const own = memory.floats(6, at => module._FPDFPageObj_GetMatrix(object, at));
          const parts = partsOf(
            module,
            memory,
            object,
            shape.points,
            own ? multiply(own, matrix) : matrix
          );
          if (parts.length > 1) shape.rects = parts;
        }
        if (shape.hasCurves && shape.points <= 4 * FEW_POINTS) {
          const own = memory.floats(6, at => module._FPDFPageObj_GetMatrix(object, at));
          const round = roundOf(
            module,
            memory,
            object,
            shape.points,
            own ? multiply(own, matrix) : matrix
          );
          if (round) {
            shape.roundBox = round.box;
            const sides = [0, 1].map(axis => round.box[axis + 2] - round.box[axis]);
            if (shape.isFilled && Math.max(...sides) > LARGE_ROUND) shape.outline = round.outline;
          }
        }
        if (shape.isFilled && shape.hasCurves && box && isWide(box, shape.points)) {
          const own = memory.floats(6, at => module._FPDFPageObj_GetMatrix(object, at));
          const contours = partsOf(
            module,
            memory,
            object,
            shape.points,
            own ? multiply(own, matrix) : matrix
          );
          if (contours.length > 3) shape.contours = contours;
        }
      }
      const drawn = shape.isLine ? lineBox(module, memory, object, matrix) : null;
      if (!box) continue;
      if (drawn?.ends && !shape.isFilled) shape.ends = drawn.ends;
      const { points } = shape;
      if (shape.isLine && !shape.isFilled && points > 2 && points <= MOST_IN_COURSE) {
        const [left, , right] = boxIn(matrix, box);
        const course =
          right - left > WIDE_LINE ? courseOf(module, memory, object, points, matrix) : null;
        if (course) shape.course = course;
      }
      // What can be an arrow: only its corners tell where it points.
      if (type === PATH && !shape.hasCurves && points >= FEWEST_CORNERS && points <= MOST_CORNERS) {
        const [left, bottom, right, top] = boxIn(matrix, box);
        const isSmall = right - left < LARGEST_ARROW && top - bottom < LARGEST_ARROW;
        const corners = isSmall && courseOf(module, memory, object, points, matrix);
        const isSlanted = ([x, y], at) => {
          const [a, b] = corners[at - 1] || [x, y];
          return Math.abs(a - x) > 0.3 && Math.abs(b - y) > 0.3;
        };
        if (corners && corners.some(isSlanted)) shape.corners = corners;
      }
      const clip = clipOf(module, memory, object, matrix);
      shapes.push({ ...shape, box: drawn?.box || boxIn(matrix, box), ...(clip ? { clip } : {}) });
    }
    counts.set(key, {
      texts: textAt,
      forms: formAt,
      paths: pathAt,
      pictures: pictureAt,
      shadings: shadingAt
    });
  };
  walk(
    module._FPDFPage_CountObjects(page),
    index => module._FPDFPage_GetObject(page, index),
    IDENTITY,
    '',
    0
  );
  return { texts, shapes, counts };
}

/** The characters pdfium read, each with the text object it belongs to. */
function charactersOf(module, memory, textPage, texts) {
  const characters = [];
  const count = module._FPDFText_CountChars(textPage);
  // In tight lines only pdfium knows where a word ends: it adds a space that the file does not have.
  let isAfterGap = false;
  for (let index = 0; index < count; index += 1) {
    if (module._FPDFText_IsGenerated(textPage, index) === 1) {
      isAfterGap = true;
      continue;
    }
    const text = texts.get(module._FPDFText_GetTextObject(textPage, index));
    if (!text) continue;
    const box = memory.floats(4, at => module._FPDFText_GetLooseCharBox(textPage, index, at));
    const origin = memory.floats(4, at =>
      module._FPDFText_GetCharOrigin(textPage, index, at, at + 8)
    );
    if (!box || !origin) continue;
    // Two numbers of eight bytes each. `malloc` starts at a place that they can be read from.
    const [x, y] = [0, 1].map(index => module.HEAPF64[(memory.at >> 3) + index]);
    characters.push({
      code: module._FPDFText_GetUnicode(textPage, index),
      hasNoText: module._FPDFText_HasUnicodeMapError(textPage, index) === 1,
      // left, bottom, right, top
      box: [box[0], box[3], box[2], box[1]],
      x,
      y,
      isAfterGap,
      text
    });
    isAfterGap = false;
  }
  return characters;
}

/**
 * @typedef {Object} PageText - A text object: what one instruction of the file draws.
 * @property {string} key - Its address: `4` is the fifth text of the page, `0/4` that of the first form.
 * @property {number[]} matrix - Of the text, on the page.
 * @property {number} fontSize - Before the matrix.
 * @property {number[]} [clip] - The box outside of which nothing of it is drawn.
 */

/**
 * Read every page.
 *
 * @param {Uint8Array} file
 * @param {(page: Object, index: number) => void} onPage - Gets `{ width, height, characters, texts,
 *   shapes, counts }`; one page at a time, so a long file needs little memory.
 * @param {{ onlyLetters?: boolean, only?: Set<number> }} [options] - `onlyLetters`: `shapes` is empty,
 *   `counts` has texts and forms only, and no text has a `clip`. `only`: the pages to read.
 * @returns {Promise<number>} The number of pages.
 */
export async function readPages(file, onPage, { onlyLetters = false, only } = {}) {
  const module = await pdfium();
  const memory = new Memory(module);
  const at = module.wasmExports.malloc(file.length);
  module.HEAPU8.set(file, at);
  const document = module._FPDF_LoadMemDocument(at, file.length, 0);
  try {
    if (!document) {
      throw module._FPDF_GetLastError() === PASSWORD_ERROR
        ? new TranslationError(
            'TRANSLATION_PDF_PROTECTED',
            'The PDF is protected. Save a copy without protection and try again.'
          )
        : new TranslationError('TRANSLATION_FILE_DAMAGED', 'The file is damaged');
    }
    const fonts = new Map();
    const total = module._FPDF_GetPageCount(document);
    for (let index = 0; index < total; index += 1) {
      if (only && !only.has(index)) continue;
      const page = module._FPDF_LoadPage(document, index);
      if (!page) {
        throw new TranslationError('TRANSLATION_FILE_DAMAGED', 'A page of the file is damaged');
      }
      const textPage = module._FPDFText_LoadPage(page);
      const { texts, shapes, counts } = objectsOf(module, memory, page, fonts, onlyLetters);
      const characters = charactersOf(module, memory, textPage, texts);
      onPage({ characters, texts: [...texts.values()], shapes, counts }, index);
      module._FPDFText_ClosePage(textPage);
      module._FPDF_ClosePage(page);
      fonts.clear();
    }
    return total;
  } finally {
    if (document) module._FPDF_CloseDocument(document);
    module.wasmExports.free(at);
    memory.free();
  }
}
