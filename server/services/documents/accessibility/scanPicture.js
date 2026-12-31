// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Prepares the grey picture of a page for text recognition.
 *
 * A picture is `{ width, height, data }` with one byte per pixel, 0 for black.
 *
 * @module services/documents/accessibility/scanPicture
 */

const DARK = 150;
const WHITE = 255;
/** The lines of a table are at least this long and thinner than this, in pixels at 300 dpi. */
const LEAST_RULE = 150;
const MOST_THICKNESS = 9;
/** Specks of light in a line do not end it. */
const MOST_GAP = 2;

/** Grain stronger than this, as the usual step from pixel to pixel on the paper, is taken out. */
const MOST_GRAIN = 2;
/** Every so many pixels the grain is measured. */
const SAMPLE = 7;
/** The paper is lighter than this. */
const LIGHT = 128;
/** Only on paper this light are grain and lines apart from the letters. On a dark page the paper would be one line. */
const LEAST_PAPER = 180;

/** The middle of all values, from how often each one occurs. */
function middleOf(counts) {
  let left = counts.reduce((sum, number) => sum + number, 0) / 2;
  return counts.findIndex(number => (left -= number) <= 0);
}

/** The usual value of the paper, and how much its pixels differ from their neighbours, or null on a dark page. */
function paperOf({ width, height, data }) {
  const values = new Uint32Array(256);
  const steps = new Uint32Array(256);
  let count = 0;
  let all = 0;
  for (let at = width; at < width * (height - 1) - 1; at += SAMPLE) {
    all += 1;
    if (data[at] < LIGHT || data[at + 1] < LIGHT) continue;
    values[data[at]] += 1;
    steps[Math.abs(data[at] - data[at + 1])] += 1;
    count += 1;
  }
  const value = middleOf(values);
  return count > all / 2 && value >= LEAST_PAPER ? { value, grain: middleOf(steps) } : null;
}

/**
 * The picture with even paper, when it has strong grain: recognition takes the
 * grain for thousands of letters, needs minutes for it and misses short lines.
 *
 * @param {{ width: number, height: number, data: Uint8Array }} picture
 * @returns {{ width: number, height: number, data: Uint8Array }}
 */
export function withoutGrain(picture) {
  const { width, height, data } = picture;
  const paper = paperOf(picture);
  if (!paper || paper.grain <= MOST_GRAIN) return picture;
  const { value } = paper;
  const out = Buffer.alloc(data.length, WHITE);
  const distances = new Uint32Array(256);
  const columns = new Uint16Array(width);
  for (let y = 1; y < height - 1; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      columns[x] = data[row - width + x] + data[row + x] + data[row + width + x];
    }
    for (let x = 1; x < width - 1; x += 1) {
      const mean = (columns[x - 1] + columns[x] + columns[x + 1]) / 9;
      out[row + x] = mean;
      if (mean >= LIGHT) distances[Math.round(Math.abs(mean - value))] += 1;
    }
  }
  // Half of the paper is nearer to its usual value than this. What grain is left ends far before the limit.
  const limit = value - 6 * middleOf(distances);
  for (let at = 0; at < out.length; at += 1) if (out[at] >= limit) out[at] = WHITE;
  return { width, height, data: out };
}

/** Takes the thin long lines out of `out` that run along the pixels `start + step * at`. */
function clearLines(data, out, { lines, length, step, across }) {
  for (let line = 0; line < lines; line += 1) {
    const start = line * across;
    let from = -1;
    let last = -1;
    for (let at = 0; at <= length; at += 1) {
      if (at < length && data[start + at * step] < DARK) {
        if (from < 0) from = at;
        last = at;
        continue;
      }
      if (from < 0 || (at < length && at - last <= MOST_GAP)) continue;
      if (last - from >= LEAST_RULE)
        clearRun(data, out, { line, lines, start, step, across, from, last });
      from = -1;
    }
  }
}

function clearRun(data, out, { line, lines, start, step, across, from, last }) {
  for (let at = from; at <= last; at += 1) {
    const place = start + at * step;
    let [low, high] = [0, 0];
    while (low < MOST_THICKNESS && line - low > 0 && data[place - (low + 1) * across] < DARK)
      low += 1;
    while (
      high < MOST_THICKNESS &&
      line + high < lines - 1 &&
      data[place + (high + 1) * across] < DARK
    )
      high += 1;
    // Thicker here: a letter stands on the line, or it is no line at all.
    if (low + high + 1 >= MOST_THICKNESS) continue;
    const first = Math.max(-low - 1, -line);
    const end = Math.min(high + 1, lines - 1 - line);
    for (let next = first; next <= end; next += 1) out[place + next * across] = WHITE;
  }
}

/**
 * The picture without the lines of its tables. Recognition takes a line beside
 * a number for a part of it, and reads neither.
 *
 * @param {{ width: number, height: number, data: Uint8Array }} picture
 * @returns {{ width: number, height: number, data: Uint8Array }}
 */
export function withoutRules(picture) {
  if (!paperOf(picture)) return picture;
  const { width, height, data } = picture;
  const out = Buffer.from(data);
  clearLines(data, out, { lines: height, length: width, step: 1, across: width });
  clearLines(data, out, { lines: width, length: height, step: width, across: 1 });
  return { width, height, data: out };
}

/** Room around a piece that is cut out: of the page, and of white paper. */
const PAD = 8;
const MARGIN = 20;
/** So many dark pixels are no speck. */
const LEAST_INK = 30;

const inside = ({ width, height }, { x0, y0, x1, y1 }, room = 0) => ({
  x0: Math.max(0, Math.round(x0) - room),
  y0: Math.max(0, Math.round(y0) - room),
  x1: Math.min(width, Math.round(x1) + room),
  y1: Math.min(height, Math.round(y1) + room)
});

/** A piece of the picture with white paper around it, or null when it is nearly nothing. */
export function cutOut(picture, bbox) {
  const { x0, y0, x1, y1 } = inside(picture, bbox, PAD);
  const [width, height] = [x1 - x0 + 2 * MARGIN, y1 - y0 + 2 * MARGIN];
  if (x1 - x0 < 2 * PAD || y1 - y0 < 2 * PAD) return null;
  const data = Buffer.alloc(width * height, WHITE);
  for (let y = y0; y < y1; y += 1) {
    const from = y * picture.width;
    data.set(picture.data.subarray(from + x0, from + x1), (y - y0 + MARGIN) * width + MARGIN);
  }
  return { width, height, data };
}

/** How many pixels are dark in each row or column of a part of the picture. */
function countDark({ width, data }, { x0, y0, x1, y1 }, isByRow) {
  const counts = new Uint32Array(Math.max(0, isByRow ? y1 - y0 : x1 - x0));
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      if (data[y * width + x] < DARK) counts[isByRow ? y - y0 : x - x0] += 1;
    }
  }
  return counts;
}

/** The room between two words is wider than this, in the height of a word. */
const LETTER_GAP = 0.2;

/** Whether a box ends within a word: there are letters right beside it, not the line of a table. */
export function isPiece(picture, bbox) {
  const { x0, y0, x1, y1 } = inside(picture, bbox);
  const height = y1 - y0;
  const room = Math.round(LETTER_GAP * height);
  const tall = inside(picture, bbox, Math.round(0.25 * height));
  const sides = [
    { x0: Math.max(0, x0 - room), x1: x0 },
    { x0: x1, x1: Math.min(picture.width, x1 + room) }
  ];
  return sides.some(side => {
    const beside = countDark(picture, { ...side, y0, y1 }, false);
    const all = countDark(picture, { ...side, y0: tall.y0, y1: tall.y1 }, false);
    return beside.some((dark, at) => dark > 2 && all[at] < 0.8 * (tall.y1 - tall.y0));
  });
}

/** Runs of rows or columns with something in them, as `[from, to]`. */
function runsOf(counts, least, gap) {
  const runs = [];
  let from = -1;
  let last = -1;
  for (let at = 0; at <= counts.length; at += 1) {
    if (at < counts.length && counts[at] >= least) {
      if (from < 0) from = at;
      last = at;
    } else if (from >= 0 && (at === counts.length || at - last > gap)) {
      runs.push([from, last + 1]);
      from = -1;
    }
  }
  return runs;
}

export function hasInk(picture, bbox) {
  const counts = countDark(picture, inside(picture, bbox), true);
  return counts.reduce((sum, count) => sum + count, 0) >= LEAST_INK;
}

/** The rows of ink in a part of the picture, each with its box. */
export function inkRows(picture, bbox) {
  const area = inside(picture, bbox);
  return runsOf(countDark(picture, area, true), 2, 4).flatMap(([from, to]) => {
    const row = { ...area, y0: area.y0 + from, y1: area.y0 + to };
    const columns = runsOf(countDark(picture, row, false), 1, 0);
    if (!columns.length) return [];
    return [{ ...row, x0: area.x0 + columns[0][0], x1: area.x0 + columns.at(-1)[1] }];
  });
}

/** The box of the first sign in a word, or null. */
export function inkSpan(picture, bbox) {
  const area = inside(picture, bbox, 2);
  const [first] = runsOf(countDark(picture, area, false), 1, 0);
  if (!first) return null;
  const column = { ...area, x0: area.x0 + first[0], x1: area.x0 + first[1] };
  const rows = runsOf(countDark(picture, column, true), 1, 1);
  return { ...column, y0: area.y0 + rows[0][0], y1: area.y0 + rows.at(-1)[1] };
}

/** A digit is at least this high, in the height of its number. A comma and specks are not. */
const DIGIT_HEIGHT = 0.55;
/** Digits have equal steps. One this much wider has a comma, a point or a space in it. */
const WIDE_STEP = 1.28;

/**
 * Where a number has room for a sign between its digits, also when the sign itself is too faint.
 *
 * @param {{ width: number, height: number, data: Uint8Array }} picture
 * @param {Object} bbox - Of the number.
 * @param {number} count - How many digits it has.
 * @returns {Array<{ behind: number, x: number }>|null} Each place, with how many digits stand behind
 *   it. Null when the digits cannot be told apart.
 */
export function roomBetweenDigits(picture, bbox, count) {
  const area = inside(picture, bbox);
  const digits = runsOf(countDark(picture, area, false), 2, 0).flatMap(([from, to]) => {
    const column = { ...area, x0: area.x0 + from, x1: area.x0 + to };
    const rows = runsOf(countDark(picture, column, true), 1, 3);
    const height = Math.max(0, ...rows.map(([low, high]) => high - low));
    return height >= DIGIT_HEIGHT * (area.y1 - area.y0) ? [(from + to) / 2] : [];
  });
  if (digits.length !== count || count < 3) return null;
  const steps = digits.slice(1).map((x, at) => x - digits[at]);
  // Of three digits one step may be the wide one, so the smaller half is the measure.
  const usual = [...steps].sort((a, b) => a - b)[Math.floor((steps.length - 1) / 2)];
  return steps.flatMap((step, at) =>
    step > WIDE_STEP * usual
      ? [{ behind: count - 1 - at, x: Math.round((digits[at] + digits[at + 1]) / 2) }]
      : []
  );
}

/** A piece of ink smaller than this is a speck or a dot, and one of these sizes can be a letter, in pixels at 300 dpi. */
const SPECK = 6;
const LETTER_HEIGHT = [12, 80];
const LETTER_WIDTH = 120;

/**
 * Counts the pieces of ink that hang together, and how many of them have the size of a letter. On a
 * page of text most have, whichever way up it lies; a map is made of thousands of others.
 *
 * @param {{ width: number, height: number, data: Uint8Array }} picture
 * @param {number} size - Of the squares.
 * @returns {{ pieces: number, letters: number, squares: Map<string, { pieces: number, letters: number }> }}
 *   Without specks. `squares`: the same by `column/row` of the square the middle of a piece is in.
 */
export function inkPieces({ width, height, data }, size) {
  const seen = new Uint8Array(data.length);
  const open = [];
  const squares = new Map();
  let pieces = 0;
  let letters = 0;
  for (let start = 0; start < data.length; start += 1) {
    if (seen[start] || data[start] >= DARK) continue;
    seen[start] = 1;
    open.push(start);
    let [left, right, top, bottom] = [width, 0, height, 0];
    while (open.length) {
      const at = open.pop();
      const x = at % width;
      const y = (at - x) / width;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
      for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row += 1) {
        for (let column = Math.max(0, x - 1); column <= Math.min(width - 1, x + 1); column += 1) {
          const next = row * width + column;
          if (seen[next] || data[next] >= DARK) continue;
          seen[next] = 1;
          open.push(next);
        }
      }
    }
    const [wide, high] = [right - left, bottom - top];
    if (Math.max(wide, high) < SPECK) continue;
    const isLetter =
      high >= LETTER_HEIGHT[0] && high <= LETTER_HEIGHT[1] && wide <= LETTER_WIDTH ? 1 : 0;
    const square = `${Math.floor((left + right) / 2 / size)}/${Math.floor((top + bottom) / 2 / size)}`;
    if (!squares.has(square)) squares.set(square, { pieces: 0, letters: 0 });
    const own = squares.get(square);
    own.pieces += 1;
    own.letters += isLetter;
    pieces += 1;
    letters += isLetter;
  }
  return { pieces, letters, squares };
}

/** The picture with white paper in the squares, each `[column, row]`, except in the boxes to keep. */
export function withoutSquares({ width, height, data }, squares, size, keep) {
  const out = Buffer.from(data);
  for (const [column, row] of squares) {
    const [left, right] = [column * size, Math.min(width, (column + 1) * size)];
    for (let y = row * size; y < Math.min(height, (row + 1) * size); y += 1) {
      out.fill(WHITE, y * width + left, y * width + right);
    }
  }
  for (const bbox of keep) {
    const { x0, y0, x1, y1 } = inside({ width, height }, bbox, SPECK);
    for (let y = y0; y < y1; y += 1)
      out.set(data.subarray(y * width + x0, y * width + x1), y * width + x0);
  }
  return { width, height, data: out };
}

/** Pieces in which the lines of a page are measured, in pixels at 300 dpi: a few lines high. */
const PIECE = 256;
/** Share of dark pixels in a piece with text. */
const TEXT_SHARE = [0.01, 0.4];
/** Pieces of a page that must agree. A photo has few. */
const LEAST_PIECES = 40;
/** How much more the rows of text differ from each other than its columns. It is above 2 for text. */
const IS_UPRIGHT = 1.6;
const IS_LYING = 0.65;
/** Share of a page that is paper. A photo that fills the page has less. */
const LEAST_WHITE = 0.6;
const LIGHTEST = 200;

const spreadOf = counts => {
  const mean = counts.reduce((sum, count) => sum + count, 0) / counts.length;
  return Math.sqrt(counts.reduce((sum, count) => sum + (count - mean) ** 2, 0));
};

/**
 * Tells from the ink alone which way the lines of a page run, and whether it is a photo. It takes
 * some 20 ms, where recognition needs seconds to fail.
 *
 * @param {{ width: number, height: number, data: Uint8Array }} picture
 * @returns {{ lines: 'upright'|'lying'|null, isPhoto: boolean }} `upright` can be upside down, too.
 */
export function layOf({ width, height, data }) {
  let [inRows, inColumns, pieces, white] = [0, 0, 0, 0];
  for (let top = 0; top + PIECE <= height; top += PIECE) {
    for (let left = 0; left + PIECE <= width; left += PIECE) {
      const [rows, columns] = [new Uint32Array(PIECE), new Uint32Array(PIECE)];
      let dark = 0;
      for (let y = 0; y < PIECE; y += 1) {
        const start = (top + y) * width + left;
        for (let x = 0; x < PIECE; x += 1) {
          const value = data[start + x];
          if (value >= LIGHTEST) white += 1;
          if (value >= DARK) continue;
          dark += 1;
          rows[y] += 1;
          columns[x] += 1;
        }
      }
      const share = dark / PIECE ** 2;
      if (share < TEXT_SHARE[0] || share > TEXT_SHARE[1]) continue;
      inRows += spreadOf(rows);
      inColumns += spreadOf(columns);
      pieces += 1;
    }
  }
  const measured = Math.floor(width / PIECE) * Math.floor(height / PIECE) * PIECE ** 2;
  const isPhoto = measured > 0 && white < LEAST_WHITE * measured;
  if (isPhoto || pieces < LEAST_PIECES) return { lines: null, isPhoto };
  const ratio = inRows / Math.max(1, inColumns);
  return {
    lines: ratio > IS_UPRIGHT ? 'upright' : ratio < IS_LYING ? 'lying' : null,
    isPhoto
  };
}
