// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Draws the glyphs of a CFF font, as contours of short straight lines.
 *
 * @module services/documents/accessibility/engine/fonts/cffOutlines
 */

const CURVE_STEPS = 6;
const DEEPEST = 10;
const MOST_STEPS = 20000;
const STEMS = new Set([1, 3, 18, 23]);
const HINTS = new Set([19, 20]);

const biasOf = ({ length }) => (length < 1240 ? 107 : length < 33900 ? 1131 : 32768);

/** Follows the pen. Every number is the way from the last point. */
class Pen {
  constructor() {
    this.contours = [];
    this.x = 0;
    this.y = 0;
  }

  move(dx, dy) {
    this.x += dx;
    this.y += dy;
    this.contours.push([{ x: this.x, y: this.y, on: true }]);
  }

  line(dx, dy) {
    this.x += dx;
    this.y += dy;
    this.contours.at(-1)?.push({ x: this.x, y: this.y, on: true });
  }

  curve(dx1, dy1, dx2, dy2, dx3, dy3) {
    const xs = [this.x, this.x + dx1, this.x + dx1 + dx2, this.x + dx1 + dx2 + dx3];
    const ys = [this.y, this.y + dy1, this.y + dy1 + dy2, this.y + dy1 + dy2 + dy3];
    for (let step = 1; step <= CURVE_STEPS; step += 1) {
      const part = step / CURVE_STEPS;
      const rest = 1 - part;
      const at = ([a, b, c, d]) =>
        rest ** 3 * a + 3 * rest ** 2 * part * b + 3 * rest * part ** 2 * c + part ** 3 * d;
      this.contours.at(-1)?.push({ x: at(xs), y: at(ys), on: true });
    }
    [this.x, this.y] = [xs[3], ys[3]];
  }
}

const DRAWING = {
  21: (pen, n) => pen.move(...n.slice(-2)),
  22: (pen, n) => pen.move(n.at(-1), 0),
  4: (pen, n) => pen.move(0, n.at(-1)),
  5: (pen, n) => {
    for (let at = 0; at + 1 < n.length; at += 2) pen.line(n[at], n[at + 1]);
  },
  6: (pen, n) => n.forEach((way, at) => (at % 2 ? pen.line(0, way) : pen.line(way, 0))),
  7: (pen, n) => n.forEach((way, at) => (at % 2 ? pen.line(way, 0) : pen.line(0, way))),
  8: (pen, n) => {
    for (let at = 0; at + 5 < n.length; at += 6) pen.curve(...n.slice(at, at + 6));
  },
  24: (pen, n) => {
    DRAWING[8](pen, n.slice(0, -2));
    pen.line(...n.slice(-2));
  },
  25: (pen, n) => {
    DRAWING[5](pen, n.slice(0, -6));
    pen.curve(...n.slice(-6));
  },
  26: (pen, n) => {
    let aside = n.length % 4 ? n[0] : 0;
    for (let at = n.length % 4 ? 1 : 0; at + 3 < n.length; at += 4) {
      pen.curve(aside, n[at], n[at + 1], n[at + 2], 0, n[at + 3]);
      aside = 0;
    }
  },
  27: (pen, n) => {
    let aside = n.length % 4 ? n[0] : 0;
    for (let at = n.length % 4 ? 1 : 0; at + 3 < n.length; at += 4) {
      pen.curve(n[at], aside, n[at + 1], n[at + 2], n[at + 3], 0);
      aside = 0;
    }
  },
  30: (pen, n) => turning(pen, n, false),
  31: (pen, n) => turning(pen, n, true),
  1234: (pen, [a, b, c, d, e, f, g]) => {
    pen.curve(a, 0, b, c, d, 0);
    pen.curve(e, 0, f, -c, g, 0);
  },
  1235: (pen, n) => {
    pen.curve(...n.slice(0, 6));
    pen.curve(...n.slice(6, 12));
  },
  1236: (pen, [a, b, c, d, e, f, g, h, i]) => {
    pen.curve(a, b, c, d, e, 0);
    pen.curve(f, 0, g, h, i, -(b + d + h));
  },
  1237: (pen, n) => {
    const sum = first => [0, 2, 4, 6, 8].reduce((all, at) => all + n[at + first], 0);
    const [dx, dy] = [sum(0), sum(1)];
    const isFlat = Math.abs(dx) > Math.abs(dy);
    pen.curve(...n.slice(0, 6));
    pen.curve(...n.slice(6, 10), isFlat ? n[10] : -dx, isFlat ? -dy : n[10]);
  }
};

/** Curves that start flat and upright in turn. */
function turning(pen, n, startsFlat) {
  let isFlat = startsFlat;
  for (let at = 0; at + 3 < n.length; at += 4) {
    const last = n.length - at === 5 ? n[at + 4] : 0;
    if (isFlat) pen.curve(n[at], 0, n[at + 1], n[at + 2], last, n[at + 3]);
    else pen.curve(0, n[at], n[at + 1], n[at + 2], n[at + 3], last);
    isFlat = !isFlat;
  }
}

/**
 * @param {Uint8Array} glyph
 * @param {Uint8Array[]} subrs
 * @param {Uint8Array[]} globalSubrs
 * @returns {Array<Array<{ x: number, y: number, on: boolean }>>} In the units of the glyph.
 */
export function contoursOfCff(glyph, subrs, globalSubrs) {
  const pen = new Pen();
  let stack = [];
  let stems = 0;
  let steps = 0;
  const run = (bytes, depth) => {
    let at = 0;
    while (at < bytes.length) {
      steps += 1;
      if (steps > MOST_STEPS) return true;
      const byte = bytes[at];
      const next = bytes[at + 1] ?? 0;
      at += 1;
      if (byte === 28) {
        stack.push((((next << 8) | (bytes[at + 1] ?? 0)) << 16) >> 16);
        at += 2;
      } else if (byte === 255) {
        const [a = 0, b = 0, c = 0, d = 0] = bytes.subarray(at, at + 4);
        stack.push(((a << 24) | (b << 16) | (c << 8) | d) / 65536);
        at += 4;
      } else if (byte >= 251) {
        stack.push(-(byte - 251) * 256 - next - 108);
        at += 1;
      } else if (byte >= 247) {
        stack.push((byte - 247) * 256 + next + 108);
        at += 1;
      } else if (byte >= 32) stack.push(byte - 139);
      else if (byte === 10 || byte === 29) {
        const list = byte === 10 ? subrs : globalSubrs;
        const called = list[stack.pop() + biasOf(list)];
        if (!called || depth >= DEEPEST) return true;
        if (run(called, depth + 1)) return true;
      } else if (byte === 11) return false;
      else if (byte === 14) return true;
      else if (STEMS.has(byte) || HINTS.has(byte)) {
        stems += stack.length >> 1;
        stack = [];
        if (HINTS.has(byte)) at += (stems + 7) >> 3;
      } else {
        const operator = byte === 12 ? 1200 + next : byte;
        if (byte === 12) at += 1;
        // Arithmetic is not used in glyphs since long. Without it no letter fits, and none is said.
        if (!DRAWING[operator]) return true;
        DRAWING[operator](pen, stack);
        stack = [];
      }
    }
    return false;
  };
  run(glyph, 0);
  return pen.contours;
}
