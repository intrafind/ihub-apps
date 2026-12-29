// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reads, changes and writes a CFF font program.
 *
 * What draws a glyph stays as it is. The width stands in front of it, so a
 * new width only changes the first number of a glyph.
 *
 * @module services/documents/accessibility/engine/fonts/cff
 */
import {
  CFF_EXPERT,
  CFF_STRINGS,
  EXPERT_CHARSET,
  EXPERT_SUBSET_CHARSET,
  STANDARD
} from './fontData.js';
import { contoursOfCff } from './cffOutlines.js';
import { Reader, Writer, fromLatin, join, latin } from './bytes.js';

/** Operators of the dictionaries; `1200 + n` is the two byte operator `12 n`. */
const OP = {
  charset: 15,
  encoding: 16,
  charStrings: 17,
  private: 18,
  subrs: 19,
  defaultWidth: 20,
  nominalWidth: 21,
  charStringType: 1206,
  fontMatrix: 1207,
  ros: 1230,
  cidCount: 1234,
  fdArray: 1236,
  fdSelect: 1237
};
const PREDEFINED_CHARSETS = [null, EXPERT_CHARSET, EXPERT_SUBSET_CHARSET];

function readIndex(bytes, start) {
  const reader = new Reader(bytes);
  const count = reader.u16(start);
  if (!count) return { items: [], end: start + 2 };
  const size = reader.u8(start + 2);
  if (size < 1 || size > 4) throw new Error('An index of the font is damaged');
  const place = index => {
    let value = 0;
    for (let at = 0; at < size; at += 1)
      value = value * 256 + reader.u8(start + 3 + index * size + at);
    return value;
  };
  const base = start + 2 + (count + 1) * size;
  const items = [];
  for (let index = 0; index < count; index += 1) {
    items.push(bytes.subarray(base + place(index), base + place(index + 1)));
  }
  return { items, end: base + place(count) };
}

function writeIndex(items) {
  if (!items.length) return new Uint8Array(2);
  const out = new Writer().u16(items.length).u8(4);
  let offset = 1;
  out.u32(offset);
  for (const item of items) {
    offset += item.length;
    out.u32(offset);
  }
  return join([out.done(), ...items]);
}

function readReal(bytes, start) {
  let text = '';
  let at = start;
  for (;;) {
    const byte = bytes[at] ?? 0xff;
    at += 1;
    for (const nibble of [byte >> 4, byte & 15]) {
      if (nibble === 15) return { value: Number(text) || 0, end: at };
      text += ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', 'E', 'E-', '', '-'][nibble];
    }
  }
}

/** A dictionary as a Map from operator to its numbers and its bytes. */
function readDict(bytes) {
  const reader = new Reader(bytes);
  const dict = new Map();
  let numbers = [];
  let start = 0;
  let at = 0;
  while (at < bytes.length) {
    const byte = bytes[at];
    if (byte <= 21) {
      const operator = byte === 12 ? 1200 + reader.u8(at + 1) : byte;
      at += byte === 12 ? 2 : 1;
      dict.set(operator, { numbers, bytes: bytes.subarray(start, at) });
      numbers = [];
      start = at;
    } else if (byte === 28) {
      numbers.push(reader.i16(at + 1));
      at += 3;
    } else if (byte === 29) {
      numbers.push(reader.u32(at + 1) | 0);
      at += 5;
    } else if (byte === 30) {
      const { value, end } = readReal(bytes, at + 1);
      numbers.push(value);
      at = end;
    } else if (byte >= 32 && byte <= 246) {
      numbers.push(byte - 139);
      at += 1;
    } else if (byte >= 247 && byte <= 250) {
      numbers.push((byte - 247) * 256 + reader.u8(at + 1) + 108);
      at += 2;
    } else if (byte >= 251 && byte <= 254) {
      numbers.push(-(byte - 251) * 256 - reader.u8(at + 1) - 108);
      at += 2;
    } else at += 1;
  }
  return dict;
}

const operatorBytes = operator => (operator >= 1200 ? [12, operator - 1200] : [operator]);

/** A dictionary again, with some entries replaced by numbers of a fixed length. */
function writeDict(dict, replaced) {
  const out = [];
  for (const [operator, { bytes }] of dict) if (!replaced.has(operator)) out.push(bytes);
  for (const [operator, numbers] of replaced) {
    if (!numbers) continue;
    const writer = new Writer();
    for (const number of numbers) writer.u8(29).u32(number);
    out.push(writer.u8(...operatorBytes(operator)).done());
  }
  return join(out);
}

/** A number the way a glyph writes it. */
function glyphNumber(value) {
  const whole = Math.round(value);
  if (Math.abs(value - whole) > 0.005) {
    return new Writer()
      .u8(255)
      .u32(Math.round(value * 65536))
      .done();
  }
  if (whole >= -107 && whole <= 107) return Uint8Array.of(whole + 139);
  if (whole >= 108 && whole <= 1131) {
    return Uint8Array.of(247 + ((whole - 108) >> 8), (whole - 108) & 255);
  }
  if (whole <= -108 && whole >= -1131) {
    return Uint8Array.of(251 + ((-whole - 108) >> 8), (-whole - 108) & 255);
  }
  return new Writer().u8(28).u16(whole).done();
}

const biasOf = ({ length }) => (length < 1240 ? 107 : length < 33900 ? 1131 : 32768);

/** How many numbers the first drawing operator of a glyph takes without a width. */
const takes = (operator, held) => {
  if ([1, 3, 18, 23, 19, 20].includes(operator)) return held - (held % 2);
  if (operator === 21) return 2;
  if (operator === 22 || operator === 4) return 1;
  if (operator === 14) return held >= 4 ? 4 : 0;
  return held;
};

const ARITHMETIC = {
  3: ([a, b]) => [Number(Boolean(a && b))],
  4: ([a, b]) => [Number(Boolean(a || b))],
  9: ([a]) => [Math.abs(a)],
  10: ([a, b]) => [a + b],
  11: ([a, b]) => [a - b],
  12: ([a, b]) => [b ? a / b : 0],
  14: ([a]) => [-a],
  18: () => [],
  24: ([a, b]) => [a * b],
  26: ([a]) => [Math.sqrt(a)],
  27: ([a]) => [a, a],
  28: ([a, b]) => [b, a]
};
const ONE_NUMBER = new Set([9, 14, 18, 26, 27]);

/**
 * Runs a glyph up to its first drawing operator.
 *
 * @returns {{ width: number|null, first: { start: number, end: number }|null, numbers: number[],
 *   rest: Uint8Array }} `width` is null when the glyph has the usual one. `first` is where the width
 *   stands in the glyph itself. `rest` is everything from the drawing operator on.
 */
function startOf(glyph, subrs, globalSubrs) {
  const stack = [];
  const calls = [];
  let bytes = glyph;
  let at = 0;
  for (let steps = 0; steps < 10000; steps += 1) {
    if (at >= bytes.length) {
      if (!calls.length) break;
      ({ bytes, at } = calls.pop());
      continue;
    }
    const byte = bytes[at];
    const start = at;
    const reader = new Reader(bytes);
    const push = (value, length) => {
      at += length;
      stack.push({ value, place: calls.length ? null : { start, end: at } });
    };
    if (byte === 28) push(reader.i16(at + 1), 3);
    else if (byte === 255) push((reader.u32(at + 1) | 0) / 65536, 5);
    else if (byte >= 251) push(-(byte - 251) * 256 - reader.u8(at + 1) - 108, 2);
    else if (byte >= 247) push((byte - 247) * 256 + reader.u8(at + 1) + 108, 2);
    else if (byte >= 32) push(byte - 139, 1);
    else if (byte === 11) {
      if (!calls.length) break;
      ({ bytes, at } = calls.pop());
    } else if (byte === 10 || byte === 29) {
      const list = byte === 10 ? subrs : globalSubrs;
      const called = list[(stack.pop()?.value ?? 0) + biasOf(list)];
      if (!called || calls.length > 10) throw new Error('A glyph calls a part that does not exist');
      calls.push({ bytes, at: at + 1 });
      bytes = called;
      at = 0;
    } else if (byte === 12 && ARITHMETIC[bytes[at + 1]]) {
      const operator = bytes[at + 1];
      const taken = stack.splice(ONE_NUMBER.has(operator) ? -1 : -2).map(({ value }) => value);
      for (const value of ARITHMETIC[operator](taken)) stack.push({ value, place: null });
      at += 2;
    } else {
      const numbers = stack.map(({ value }) => value);
      const hasWidth = stack.length > takes(byte, stack.length);
      const rests = [
        bytes.subarray(at),
        ...calls.reverse().map(call => call.bytes.subarray(call.at))
      ];
      const rest = join(
        rests.map((part, index) =>
          index < rests.length - 1 && part.at(-1) === 11 ? part.subarray(0, -1) : part
        )
      );
      return {
        width: hasWidth ? numbers[0] : null,
        first: hasWidth ? stack[0].place : null,
        numbers: hasWidth ? numbers.slice(1) : numbers,
        rest
      };
    }
  }
  return { width: null, first: null, numbers: [], rest: Uint8Array.of(14) };
}

/** Numbers one after the other as `[first, count]` pairs. */
function rangesOf(numbers) {
  const ranges = [];
  for (const number of numbers) {
    const last = ranges.at(-1);
    if (last && last[0] + last[1] === number) last[1] += 1;
    else ranges.push([number, 1]);
  }
  return ranges;
}

export class Cff {
  constructor(bytes) {
    this.bytes = bytes;
    const reader = new Reader(bytes);
    if (reader.u8(0) !== 1) throw new Error('Not a CFF font');
    const names = readIndex(bytes, reader.u8(2));
    const tops = readIndex(bytes, names.end);
    const strings = readIndex(bytes, tops.end);
    const globals = readIndex(bytes, strings.end);
    this.header = bytes.subarray(0, reader.u8(2));
    this.fontNames = names.items;
    this.strings = strings.items.map(item => latin(item));
    this.globalSubrs = globals.items;
    this.top = readDict(tops.items[0]);
    if (this.#number(OP.charStringType, 2) !== 2) throw new Error('Unknown glyphs in the font');
    this.charStrings = readIndex(bytes, this.#number(OP.charStrings, 0)).items;
    if (!this.charStrings.length) throw new Error('The font has no glyphs');
    this.isCid = this.top.has(OP.ros);
    this.#readCharset(reader);
    if (this.isCid) this.#readFonts(reader);
    else {
      this.privates = [this.#readPrivate(this.top)];
      this.select = null;
      this.#readEncoding(reader);
    }
    this.isChanged = false;
  }

  /** Outlines and widths come out in thousandths. */
  get unitsPerEm() {
    return 1000;
  }

  get count() {
    return this.charStrings.length;
  }

  #number(operator, otherwise) {
    return this.top.get(operator)?.numbers.at(-1) ?? otherwise;
  }

  textOf(id) {
    return id < CFF_STRINGS.length ? CFF_STRINGS[id] : this.strings[id - CFF_STRINGS.length];
  }

  #idOf(text) {
    const standard = CFF_STRINGS.indexOf(text);
    if (standard >= 0) return standard;
    let own = this.strings.indexOf(text);
    if (own < 0) own = this.strings.push(text) - 1;
    return own + CFF_STRINGS.length;
  }

  /** `ids` has the CID or the name number of each glyph. */
  #readCharset(reader) {
    const start = this.#number(OP.charset, 0);
    const { count } = this;
    if (start <= 2) {
      const names = PREDEFINED_CHARSETS[start];
      this.ids = Array.from({ length: count }, (_, glyph) =>
        names && !this.isCid ? Math.max(0, CFF_STRINGS.indexOf(names[glyph])) : glyph
      );
      return;
    }
    const format = reader.u8(start);
    this.ids = [0];
    let at = start + 1;
    while (this.ids.length < count && at < this.bytes.length) {
      const first = reader.u16(at);
      at += 2;
      let left = 0;
      if (format === 1) left = reader.u8(at);
      if (format === 2) left = reader.u16(at);
      at += format;
      for (let index = 0; index <= left && this.ids.length < count; index += 1) {
        this.ids.push(first + index);
      }
    }
    while (this.ids.length < count) this.ids.push(0);
  }

  #readPrivate(dict) {
    const [size, offset] = dict.get(OP.private)?.numbers ?? [0, 0];
    const own = readDict(this.bytes.subarray(offset, offset + size));
    const at = own.get(OP.subrs)?.numbers[0];
    return {
      dict: own,
      subrs: at ? readIndex(this.bytes, offset + at).items : [],
      usual: own.get(OP.defaultWidth)?.numbers[0] ?? 0,
      nominal: own.get(OP.nominalWidth)?.numbers[0] ?? 0,
      matrix: dict.get(OP.fontMatrix)?.numbers
    };
  }

  #readFonts(reader) {
    this.fonts = readIndex(this.bytes, this.#number(OP.fdArray, 0)).items.map(readDict);
    this.privates = this.fonts.map(dict => this.#readPrivate(dict));
    const start = this.#number(OP.fdSelect, 0);
    this.select = [];
    if (reader.u8(start) === 0) {
      for (let glyph = 0; glyph < this.count; glyph += 1) {
        this.select.push(reader.u8(start + 1 + glyph));
      }
      return;
    }
    const ranges = reader.u16(start + 1);
    for (let index = 0; index < ranges; index += 1) {
      const at = start + 3 + index * 3;
      const end = Math.min(this.count, reader.u16(at + 3));
      for (let glyph = reader.u16(at); glyph < end; glyph += 1) {
        this.select[glyph] = reader.u8(at + 2);
      }
    }
  }

  /** `encoding` has the glyph of each code. */
  #readEncoding(reader) {
    const start = this.#number(OP.encoding, 0);
    this.encoding = new Array(256).fill(0);
    if (start <= 1) {
      const names = start ? CFF_EXPERT : STANDARD;
      names.forEach((name, code) => {
        if (name) this.encoding[code] = this.glyphOfName(name);
      });
      return;
    }
    const format = reader.u8(start);
    const count = reader.u8(start + 1);
    let at = start + 2;
    let glyph = 1;
    for (let index = 0; index < count; index += 1) {
      const first = reader.u8(at);
      const left = format & 1 ? reader.u8(at + 1) : 0;
      at += format & 1 ? 2 : 1;
      for (let step = 0; step <= left; step += 1) {
        if (first + step < 256 && glyph < this.count) this.encoding[first + step] = glyph;
        glyph += 1;
      }
    }
    if (!(format & 128)) return;
    const more = reader.u8(at);
    for (let index = 0; index < more; index += 1) {
      const code = reader.u8(at + 1 + index * 3);
      this.encoding[code] = Math.max(0, this.ids.indexOf(reader.u16(at + 2 + index * 3)));
    }
  }

  nameOf(glyph) {
    return glyph ? this.textOf(this.ids[glyph]) : '.notdef';
  }

  get names() {
    return this.ids.map((_, glyph) => this.nameOf(glyph));
  }

  /** Two glyphs can have the same name; the last one counts, as in other readers. */
  glyphOfName(name) {
    if (!this.places || this.places.size === 0 || this.places.count !== this.count) {
      this.places = new Map(this.names.map((each, glyph) => [each, glyph]));
      this.places.count = this.count;
    }
    return this.places.get(name) ?? 0;
  }

  glyphOfCid(cid) {
    if (this.cidPlaces?.count !== this.count) {
      this.cidPlaces = new Map(this.ids.map((id, glyph) => [id, glyph]));
      this.cidPlaces.count = this.count;
    }
    return this.cidPlaces.get(cid) ?? 0;
  }

  #privateOf(glyph) {
    return this.privates[this.select?.[glyph] ?? 0] ?? this.privates[0];
  }

  /** From the units of the glyphs to thousandths. */
  #scaleOf(glyph) {
    const top = this.top.get(OP.fontMatrix)?.numbers;
    const own = this.isCid ? this.#privateOf(glyph).matrix : null;
    if (top && own) return (top[0] * own[0] + top[1] * own[2]) * 1000 || 1;
    return ((own || top)?.[0] ?? 0.001) * 1000 || 1;
  }

  #startOf(glyph) {
    return startOf(this.charStrings[glyph], this.#privateOf(glyph).subrs, this.globalSubrs);
  }

  widthOf(glyph) {
    if (glyph >= this.count) return this.widthOf(0);
    const { usual, nominal } = this.#privateOf(glyph);
    const { width } = this.#startOf(glyph);
    return (width === null ? usual : width + nominal) * this.#scaleOf(glyph);
  }

  isBlank(glyph) {
    const { rest, numbers } = this.#startOf(glyph);
    return rest[0] === 14 && numbers.length < 4;
  }

  outlineKey(glyph) {
    const { rest, numbers } = this.#startOf(glyph);
    return this.isBlank(glyph) ? '' : `${numbers.join()} ${latin(rest)}`;
  }

  /** The outline as points, in thousandths of the font size. */
  contoursOf(glyph) {
    if (!this.charStrings[glyph]) return [];
    const scale = this.#scaleOf(glyph);
    const { subrs } = this.#privateOf(glyph);
    return contoursOfCff(this.charStrings[glyph], subrs, this.globalSubrs).map(contour =>
      contour.map(({ x, y, on }) => ({ x: x * scale, y: y * scale, on }))
    );
  }

  setWidth(glyph, width) {
    const { nominal } = this.#privateOf(glyph);
    const written = glyphNumber(width / this.#scaleOf(glyph) - nominal);
    const bytes = this.charStrings[glyph];
    const start = this.#startOf(glyph);
    if (start.width === null) this.charStrings[glyph] = join([written, bytes]);
    else if (start.first) {
      const { start: from, end } = start.first;
      this.charStrings[glyph] = join([bytes.subarray(0, from), written, bytes.subarray(end)]);
    } else {
      this.charStrings[glyph] = join([written, ...start.numbers.map(glyphNumber), start.rest]);
    }
    this.isChanged = true;
  }

  /** Adds a glyph that draws nothing, or what another one draws, under a name or a CID. */
  addGlyph({ from = null, width, name, cid }) {
    const glyph = this.count;
    this.charStrings.push(from === null ? Uint8Array.of(14) : this.charStrings[from]);
    this.ids.push(this.isCid ? cid : this.#idOf(name));
    if (this.select) this.select.push(this.select[from ?? 0] ?? 0);
    this.setWidth(glyph, width);
    return glyph;
  }

  #writeCharset() {
    const out = new Writer().u8(2);
    for (const [first, count] of rangesOf(this.ids.slice(1))) out.u16(first, count - 1);
    return out.done();
  }

  #writeEncoding() {
    const codes = new Map();
    const more = [];
    this.encoding.forEach((glyph, code) => {
      if (!glyph) return;
      if (codes.has(glyph)) more.push([code, this.ids[glyph]]);
      else codes.set(glyph, code);
    });
    // The first list goes by glyphs, without a gap. What stands behind a gap goes to the second one.
    const first = [];
    while (codes.has(first.length + 1) && first.length < 255)
      first.push(codes.get(first.length + 1));
    for (const [glyph, code] of codes) if (glyph > first.length) more.push([code, this.ids[glyph]]);
    const out = new Writer().u8(more.length ? 128 : 0, first.length, ...first);
    if (more.length) out.u8(more.length);
    for (const [code, id] of more) out.u8(code).u16(id);
    return out.done();
  }

  #writeSelect() {
    const out = new Writer().u8(3);
    const rows = [];
    this.select.forEach((font, glyph) => {
      if (rows.at(-1)?.font !== font) rows.push({ font, glyph });
    });
    out.u16(rows.length);
    for (const { font, glyph } of rows) out.u16(glyph).u8(font);
    return out.u16(this.count).done();
  }

  /** @returns {Uint8Array} */
  save() {
    const strings = writeIndex(this.strings.map(fromLatin));
    const isStandard = !this.isCid && this.#number(OP.encoding, 0) <= 1;
    const replaced = new Map([
      [OP.charset, [0]],
      [OP.charStrings, [0]]
    ]);
    if (this.isCid) {
      replaced.set(OP.fdArray, [0]).set(OP.fdSelect, [0]);
      replaced.set(OP.cidCount, [Math.max(...this.ids, this.#number(OP.cidCount, 8720) - 1) + 1]);
    } else {
      replaced.set(OP.private, [0, 0]);
      if (!isStandard) replaced.set(OP.encoding, [0]);
    }
    const ros = this.top.get(OP.ros);
    // The operator that says "this font has CIDs" must be the first one.
    const topOf = () => {
      if (!ros) return writeDict(this.top, replaced);
      const others = new Map([...this.top].filter(([operator]) => operator !== OP.ros));
      return join([ros.bytes, writeDict(others, replaced)]);
    };
    const before = [this.header, writeIndex(this.fontNames)];
    const behind = [strings, writeIndex(this.globalSubrs)];
    const parts = [];
    let offset =
      [...before, ...behind].reduce((sum, { length }) => sum + length, 0) +
      writeIndex([topOf()]).length;
    const add = part => {
      const at = offset;
      parts.push(part);
      offset += part.length;
      return at;
    };
    replaced.set(OP.charset, [add(this.#writeCharset())]);
    if (this.isCid) replaced.set(OP.fdSelect, [add(this.#writeSelect())]);
    else if (!isStandard) replaced.set(OP.encoding, [add(this.#writeEncoding())]);
    replaced.set(OP.charStrings, [add(writeIndex(this.charStrings))]);
    const places = this.privates.map(({ dict, subrs }) => {
      const size = writeDict(dict, new Map([[OP.subrs, subrs.length ? [0] : null]])).length;
      const written = writeDict(dict, new Map([[OP.subrs, subrs.length ? [size] : null]]));
      const at = add(written);
      if (subrs.length) add(writeIndex(subrs));
      return [size, at];
    });
    if (this.isCid) {
      const fonts = this.fonts.map((dict, index) =>
        writeDict(dict, new Map([[OP.private, places[index]]]))
      );
      replaced.set(OP.fdArray, [add(writeIndex(fonts))]);
    } else replaced.set(OP.private, places[0]);
    return join([...before, writeIndex([topOf()]), ...behind, ...parts]);
  }
}
