// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reads, changes and writes a TrueType font program.
 *
 * Only the tables around the outlines change: widths, character tables, and
 * glyphs that are added at the end. An outline in the file stays byte for byte.
 *
 * @module services/documents/accessibility/engine/fonts/sfnt
 */
import { MAC_GLYPH_ORDER } from './fontData.js';
import { Reader, Writer, fromLatin, join, latin } from './bytes.js';

const COLLECTION = 'ttcf';
/** Device widths and signatures: wrong as soon as a width or a glyph changes. */
const DEPENDENT = ['hdmx', 'LTSH', 'VDMX', 'DSIG'];

/** Bits of a component in a glyph made of others. */
const WORDS = 1;
const OFFSETS = 2;
const ONE_SCALE = 8;
const MORE = 32;
const TWO_SCALES = 64;
const FOUR_SCALES = 128;

function readTables(bytes) {
  const reader = new Reader(bytes);
  let start = 0;
  if (reader.tag(0) === COLLECTION) start = reader.u32(12);
  const count = reader.u16(start + 4);
  const tables = new Map();
  for (let index = 0; index < count; index += 1) {
    const at = start + 12 + index * 16;
    const offset = reader.u32(at + 8);
    const length = reader.u32(at + 12);
    if (offset >= bytes.length) continue;
    tables.set(reader.tag(at), bytes.subarray(offset, Math.min(bytes.length, offset + length)));
  }
  return tables;
}

/** One character table as a Map from code to glyph number. */
function readMapping(table, start) {
  const reader = new Reader(table);
  const format = reader.u16(start);
  const map = new Map();
  if (format === 0) {
    for (let code = 0; code < 256; code += 1) map.set(code, reader.u8(start + 6 + code));
  } else if (format === 4) {
    const segments = reader.u16(start + 6) >> 1;
    const ends = start + 14;
    const starts = ends + segments * 2 + 2;
    const deltas = starts + segments * 2;
    const offsets = deltas + segments * 2;
    for (let index = 0; index < segments; index += 1) {
      const first = reader.u16(starts + index * 2);
      const last = reader.u16(ends + index * 2);
      const delta = reader.u16(deltas + index * 2);
      const offset = reader.u16(offsets + index * 2);
      for (let code = first; code <= last && code < 0xffff; code += 1) {
        let glyph = code;
        if (offset) glyph = reader.u16(offsets + index * 2 + offset + (code - first) * 2);
        if (glyph || !offset) glyph = (glyph + delta) & 0xffff;
        map.set(code, glyph);
      }
    }
  } else if (format === 6) {
    const first = reader.u16(start + 6);
    const count = reader.u16(start + 8);
    for (let index = 0; index < count; index += 1) {
      map.set(first + index, reader.u16(start + 10 + index * 2));
    }
  } else if (format === 12) {
    const groups = Math.min(reader.u32(start + 12), 0x10000);
    for (let index = 0; index < groups; index += 1) {
      const at = start + 16 + index * 12;
      const first = reader.u32(at);
      const last = Math.min(reader.u32(at + 4), first + 0xffff);
      const glyph = reader.u32(at + 8);
      for (let code = first; code <= last; code += 1) map.set(code, glyph + code - first);
    }
  }
  return { format, map };
}

function readMappings(table) {
  if (!table) return [];
  const reader = new Reader(table);
  const count = Math.min(reader.u16(2), 64);
  return Array.from({ length: count }, (_, index) => {
    const at = 4 + index * 8;
    return {
      platform: reader.u16(at),
      encoding: reader.u16(at + 2),
      ...readMapping(table, reader.u32(at + 4))
    };
  });
}

function readNames(table, count) {
  const names = [];
  if (!table) return names;
  const reader = new Reader(table);
  const format = reader.u32(0);
  if (format === 0x00010000) return MAC_GLYPH_ORDER.slice(0, count);
  if (format !== 0x00020000) return names;
  const listed = reader.u16(32);
  const own = [];
  let at = 34 + listed * 2;
  while (at < table.length) {
    const length = reader.u8(at);
    own.push(latin(table, at + 1, at + 1 + length));
    at += 1 + length;
  }
  for (let glyph = 0; glyph < Math.min(listed, count); glyph += 1) {
    const index = reader.u16(34 + glyph * 2);
    names[glyph] = index < 258 ? MAC_GLYPH_ORDER[index] : own[index - 258];
  }
  return names;
}

/** Codes one after the other whose glyphs also follow each other. */
function rowsOf(map) {
  const rows = [];
  for (const [code, glyph] of [...map].sort(([a], [b]) => a - b)) {
    const last = rows.at(-1);
    if (last && last.end + 1 === code && last.glyph + (code - last.start) === glyph)
      last.end = code;
    else rows.push({ start: code, end: code, glyph });
  }
  return rows;
}

function writeSegments(map) {
  const rows = [...rowsOf(map), { start: 0xffff, end: 0xffff, glyph: 0 }];
  const count = rows.length;
  const power = Math.floor(Math.log2(count));
  const range = 2 * 2 ** power;
  const out = new Writer().u16(4, 16 + count * 8, 0, count * 2, range, power, count * 2 - range);
  out.u16(...rows.map(({ end }) => end), 0);
  out.u16(...rows.map(({ start }) => start));
  out.u16(...rows.map(({ start, glyph }) => (start === 0xffff ? 1 : (glyph - start) & 0xffff)));
  out.u16(...rows.map(() => 0));
  return out.done();
}

function writeTrimmed(map) {
  const codes = [...map.keys()];
  const first = Math.min(...codes);
  const count = Math.max(...codes) - first + 1;
  const out = new Writer().u16(6, 10 + count * 2, 0, first, count);
  for (let code = first; code < first + count; code += 1) out.u16(map.get(code) || 0);
  return out.done();
}

function writeMappings(list) {
  const written = list.map(({ platform, map }) =>
    platform === 1 ? writeTrimmed(map) : writeSegments(map)
  );
  const out = new Writer().u16(0, list.length);
  let offset = 4 + list.length * 8;
  list.forEach(({ platform, encoding }, index) => {
    out.u16(platform, encoding).u32(offset);
    offset += written[index].length;
  });
  return join([out.done(), ...written]);
}

function checksum(bytes) {
  let sum = 0;
  for (let at = 0; at < bytes.length; at += 4) {
    const word =
      (bytes[at] << 24) |
      ((bytes[at + 1] ?? 0) << 16) |
      ((bytes[at + 2] ?? 0) << 8) |
      (bytes[at + 3] ?? 0);
    sum = (sum + (word >>> 0)) >>> 0;
  }
  return sum;
}

const padded = bytes =>
  bytes.length % 4 ? join([bytes, new Uint8Array(4 - (bytes.length % 4))]) : bytes;

function writeTables(tables) {
  const tags = [...tables.keys()].sort();
  const power = Math.floor(Math.log2(tags.length));
  const range = 16 * 2 ** power;
  const header = new Writer().u32(0x00010000);
  header.u16(tags.length, range, power, tags.length * 16 - range);
  const parts = [];
  let offset = 12 + tags.length * 16;
  let headAt = 0;
  for (const tag of tags) {
    let table = tables.get(tag);
    if (tag === 'head') {
      table = table.slice();
      table.fill(0, 8, 12);
      headAt = offset;
    }
    const part = padded(table);
    header.bytes(fromLatin(tag)).u32(checksum(part), offset, table.length);
    parts.push(part);
    offset += part.length;
  }
  const file = join([header.done(), ...parts]);
  if (headAt) {
    file.set(new Writer().u32((0xb1b0afba - checksum(file)) >>> 0).done(), headAt + 8);
  }
  return file;
}

/** The parts of a glyph made of others: `{ at, flags, glyph, dx, dy, matrix }`. */
function partsOf(bytes) {
  const reader = new Reader(bytes);
  const parts = [];
  let at = 10;
  let flags = MORE;
  while (flags & MORE && at < bytes.length) {
    const start = at;
    flags = reader.u16(at);
    const part = { at: start, flags, glyph: reader.u16(at + 2), dx: 0, dy: 0 };
    at += 4;
    if (flags & WORDS) {
      if (flags & OFFSETS) Object.assign(part, { dx: reader.i16(at), dy: reader.i16(at + 2) });
      at += 4;
    } else {
      const signed = value => (value > 127 ? value - 256 : value);
      if (flags & OFFSETS) {
        Object.assign(part, { dx: signed(reader.u8(at)), dy: signed(reader.u8(at + 1)) });
      }
      at += 2;
    }
    const scale = index => reader.i16(at + index * 2) / 16384;
    if (flags & ONE_SCALE) {
      part.matrix = [scale(0), 0, 0, scale(0)];
      at += 2;
    } else if (flags & TWO_SCALES) {
      part.matrix = [scale(0), 0, 0, scale(1)];
      at += 4;
    } else if (flags & FOUR_SCALES) {
      part.matrix = [scale(0), scale(1), scale(2), scale(3)];
      at += 8;
    } else part.matrix = [1, 0, 0, 1];
    parts.push(part);
  }
  return parts;
}

const isComposite = bytes => bytes.length > 10 && new Reader(bytes).i16(0) < 0;

function readContours(bytes) {
  const reader = new Reader(bytes);
  const count = reader.i16(0);
  if (count <= 0) return [];
  const ends = Array.from({ length: count }, (_, index) => reader.u16(10 + index * 2));
  const total = ends.at(-1) + 1;
  let at = 10 + count * 2;
  at += 2 + reader.u16(at);
  const flags = [];
  while (flags.length < total && at < bytes.length) {
    const flag = reader.u8(at);
    at += 1;
    flags.push(flag);
    if (flag & 8) {
      for (let repeat = reader.u8(at); repeat > 0; repeat -= 1) flags.push(flag);
      at += 1;
    }
  }
  const axis = (short, same) => {
    let value = 0;
    return flags.slice(0, total).map(flag => {
      if (flag & short) {
        value += flag & same ? reader.u8(at) : -reader.u8(at);
        at += 1;
      } else if (!(flag & same)) {
        value += reader.i16(at);
        at += 2;
      }
      return value;
    });
  };
  const xs = axis(2, 16);
  const ys = axis(4, 32);
  let first = 0;
  return ends.map(end => {
    const contour = [];
    for (let index = first; index <= end; index += 1) {
      contour.push({ x: xs[index], y: ys[index], on: Boolean(flags[index] & 1) });
    }
    first = end + 1;
    return contour;
  });
}

/** Contours as a glyph of its own, without instructions. */
function writeContours(contours) {
  const points = contours.flat();
  if (!points.length) return new Uint8Array(0);
  const xs = points.map(({ x }) => x);
  const ys = points.map(({ y }) => y);
  const out = new Writer().u16(contours.length);
  out.u16(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
  let last = -1;
  for (const { length } of contours) {
    last += length;
    out.u16(last);
  }
  out.u16(0);
  out.u8(...points.map(({ on }) => (on ? 1 : 0)));
  xs.forEach((x, index) => out.u16(x - (xs[index - 1] ?? 0)));
  ys.forEach((y, index) => out.u16(y - (ys[index - 1] ?? 0)));
  return out.done();
}

/** Whether the bytes are a font with TrueType outlines and what it takes to use them. */
export function isTrueType(bytes) {
  const tables = readTables(bytes);
  return ['head', 'hhea', 'hmtx', 'maxp', 'loca', 'glyf'].every(tag => tables.has(tag));
}

/** The bare CFF program of an OpenType font, or null. */
export function cffIn(bytes) {
  const head = latin(bytes, 0, 4);
  if (head !== 'OTTO' && head !== '\0\x01\0\0' && head !== 'true') return null;
  return readTables(bytes).get('CFF ') || null;
}

export class Sfnt {
  constructor(bytes) {
    // Without bytes it is the start of a new font.
    if (!bytes) return;
    this.tables = readTables(bytes);
    const { tables } = this;
    for (const tag of ['head', 'hhea', 'hmtx', 'maxp', 'loca', 'glyf']) {
      if (!tables.has(tag)) throw new Error(`The font has no table ${tag}`);
    }
    const head = new Reader(tables.get('head'));
    this.unitsPerEm = head.u16(18) || 1000;
    this.count = new Reader(tables.get('maxp')).u16(4);
    const loca = new Reader(tables.get('loca'));
    const isLong = head.i16(50) === 1;
    const place = index => (isLong ? loca.u32(index * 4) : loca.u16(index * 2) * 2);
    const outlines = tables.get('glyf');
    this.glyphs = Array.from({ length: this.count }, (_, glyph) => {
      const [start, end] = [place(glyph), place(glyph + 1)];
      return end > start ? outlines.subarray(start, end) : new Uint8Array(0);
    });
    const hmtx = new Reader(tables.get('hmtx'));
    const full = Math.min(new Reader(tables.get('hhea')).u16(34), hmtx.bytes.length >> 2);
    this.advances = [];
    this.bearings = [];
    for (let glyph = 0; glyph < this.count; glyph += 1) {
      const isFull = glyph < full;
      this.advances.push(isFull ? hmtx.u16(glyph * 4) : (this.advances[full - 1] ?? 0));
      this.bearings.push(hmtx.i16(isFull ? glyph * 4 + 2 : full * 4 + (glyph - full) * 2));
    }
    this.mappings = readMappings(tables.get('cmap'));
    this.names = readNames(tables.get('post'), this.count);
    this.changed = new Set();
  }

  mapping(platform, encoding) {
    return this.mappings.find(each => each.platform === platform && each.encoding === encoding);
  }

  /** The table from Unicode to glyphs, the largest one there is. */
  get unicode() {
    return (
      this.mapping(3, 10) ||
      this.mapping(3, 1) ||
      this.mappings.find(each => each.platform === 0)
    )?.map;
  }

  glyphOfName(name) {
    const glyph = this.names.indexOf(name);
    return glyph > 0 ? glyph : 0;
  }

  /** The width in thousandths of the font size. */
  widthOf(glyph) {
    return ((this.advances[glyph] ?? this.advances[0] ?? 0) * 1000) / this.unitsPerEm;
  }

  setWidth(glyph, width) {
    this.advances[glyph] = Math.max(0, Math.round((width * this.unitsPerEm) / 1000));
    this.changed.add('widths');
  }

  isBlank(glyph) {
    return !(this.glyphs[glyph]?.length > 10);
  }

  /** The bytes that draw a glyph. Two glyphs with the same ones look the same. */
  outlineKey(glyph) {
    const own = this.glyphs[glyph];
    if (!own?.length) return '';
    if (!isComposite(own)) return latin(own);
    return `${latin(own, 0, 10)}${partsOf(own)
      .map(
        ({ glyph: part, dx, dy, matrix }) =>
          `${dx},${dy},${matrix.join()}:${part === glyph ? '' : this.outlineKey(part)}`
      )
      .join('|')}`;
  }

  /** Adds a glyph that draws nothing, or what another one draws. */
  addGlyph({ from = null, width }) {
    const glyph = this.count;
    this.glyphs.push(from === null ? new Uint8Array(0) : this.glyphs[from]);
    this.bearings.push(from === null ? 0 : this.bearings[from]);
    this.advances.push(0);
    this.count += 1;
    this.setWidth(glyph, width);
    this.changed.add('glyphs');
    return glyph;
  }

  /** @param {Array<{ platform: number, encoding: number, map: Map<number, number> }>} list */
  setMappings(list) {
    this.mappings = list;
    this.changed.add('mappings');
  }

  /** The outline as points, with the parts of a composite glyph in their places. */
  contoursOf(glyph, depth = 0) {
    const bytes = this.glyphs[glyph];
    if (!bytes?.length || depth > 8) return [];
    if (!isComposite(bytes)) return readContours(bytes);
    return partsOf(bytes).flatMap(({ glyph: part, dx, dy, matrix: [a, b, c, d] }) =>
      this.contoursOf(part, depth + 1).map(contour =>
        contour.map(({ x, y, on }) => ({ x: x * a + y * c + dx, y: x * b + y * d + dy, on }))
      )
    );
  }

  #writeGlyphs() {
    const parts = [];
    const loca = new Writer();
    let offset = 0;
    for (const bytes of this.glyphs) {
      loca.u32(offset);
      const part = padded(bytes);
      parts.push(part);
      offset += part.length;
    }
    loca.u32(offset);
    this.tables.set('glyf', offset ? join(parts) : new Uint8Array(4));
    this.tables.set('loca', loca.done());
    const head = this.tables.get('head').slice();
    head.set([0, 1], 50);
    this.tables.set('head', head);
    const maxp = this.tables.get('maxp').slice();
    maxp.set([this.count >> 8, this.count & 255], 4);
    this.tables.set('maxp', maxp);
    const post = this.tables.get('post');
    if (post && new Reader(post).u32(0) !== 0x00030000) this.#writeNames(post);
  }

  /** The names again, longer by the glyphs that came in. */
  #writeNames(post) {
    const out = new Writer().u32(0x00020000).bytes(post.subarray(4, 32)).u16(this.count);
    const own = [];
    for (let glyph = 0; glyph < this.count; glyph += 1) {
      const name = this.names[glyph] || (glyph ? `glyph${glyph}` : '.notdef');
      const known = MAC_GLYPH_ORDER.indexOf(name);
      if (known >= 0) out.u16(known);
      else {
        out.u16(258 + own.length);
        own.push(name.slice(0, 255));
      }
    }
    for (const name of own) out.u8(name.length).bytes(fromLatin(name));
    this.tables.set('post', out.done());
  }

  /** @returns {Uint8Array} */
  save() {
    const { tables, changed } = this;
    if (changed.size) for (const tag of DEPENDENT) tables.delete(tag);
    if (changed.has('glyphs')) this.#writeGlyphs();
    if (changed.has('widths')) {
      const hmtx = new Writer();
      this.advances.forEach((advance, glyph) => hmtx.u16(advance, this.bearings[glyph]));
      tables.set('hmtx', hmtx.done());
      const hhea = tables.get('hhea').slice();
      hhea.set([this.count >> 8, this.count & 255], 34);
      const widest = Math.min(
        65535,
        this.advances.reduce((a, b) => Math.max(a, b), 0)
      );
      hhea.set([widest >> 8, widest & 255], 10);
      tables.set('hhea', hhea);
    }
    if (changed.has('mappings')) tables.set('cmap', writeMappings(this.mappings));
    return writeTables(tables);
  }

  /**
   * A new font with only some glyphs, each at the width the file wants.
   *
   * @param {Array<{ glyph: number, width: number, stretch?: number, shift?: number }>} wanted -
   *   A glyph of null draws nothing. `font` is another font the outline comes from.
   *   `stretch` makes the outline narrower, `shift` moves it to the right, in thousandths. The
   *   first one gets number 1; number 0 is the glyph for a missing character.
   */
  subset(wanted) {
    const font = new Sfnt(null);
    font.tables = new Map();
    for (const tag of ['head', 'hhea', 'maxp', 'cvt ', 'fpgm', 'prep', 'OS/2', 'name']) {
      if (this.tables.has(tag)) font.tables.set(tag, this.tables.get(tag));
    }
    const post = new Uint8Array(32);
    post.set((this.tables.get('post') || post).subarray(4, 16), 4);
    post.set([0, 3, 0, 0]);
    font.tables.set('post', post);
    Object.assign(font, { unitsPerEm: this.unitsPerEm, names: [], mappings: [] });
    font.changed = new Set(['glyphs', 'widths']);
    font.glyphs = [];
    font.advances = [];
    font.bearings = [];
    const all = [{ glyph: 0, width: this.widthOf(0) }, ...wanted];
    const added = new Map();
    for (let index = 0; index < all.length; index += 1) {
      const { glyph, font: other = this, width, stretch = 1, shift = 0, isPart } = all[index];
      let bytes = other.glyphs[glyph] || new Uint8Array(0);
      let bearing = other.bearings[glyph] ?? 0;
      if (stretch !== 1 || shift || other !== this) {
        const move = (shift * this.unitsPerEm) / 1000;
        const scale = this.unitsPerEm / other.unitsPerEm;
        const contours = other.contoursOf(glyph).map(contour =>
          contour.map(({ x, y, on }) => ({
            x: Math.round(x * scale * stretch + move),
            y: Math.round(y * scale),
            on
          }))
        );
        bytes = writeContours(contours);
        bearing = bytes.length ? new Reader(bytes).i16(2) : 0;
      } else if (isComposite(bytes)) {
        bytes = bytes.slice();
        for (const { at, glyph: part } of partsOf(bytes)) {
          if (!added.has(part)) {
            added.set(part, all.length);
            all.push({ glyph: part, width: this.widthOf(part), isPart: true });
          }
          const place = added.get(part);
          bytes.set([place >> 8, place & 255], at + 2);
        }
      }
      font.glyphs.push(bytes);
      font.bearings.push(bearing);
      font.advances.push(
        isPart ? this.advances[glyph] : Math.round((width * this.unitsPerEm) / 1000)
      );
    }
    font.count = font.glyphs.length;
    return font;
  }

  /** The name of the font inside the program, such as `Arimo-Bold`. */
  get postScriptName() {
    const table = this.tables.get('name');
    if (!table) return null;
    const reader = new Reader(table);
    const texts = reader.u16(4);
    for (let index = 0; index < reader.u16(2); index += 1) {
      const at = 6 + index * 12;
      if (reader.u16(at + 6) !== 6) continue;
      const start = texts + reader.u16(at + 10);
      const text = latin(table, start, start + reader.u16(at + 8)).replaceAll('\0', '');
      if (/^[\x21-\x7e]+$/.test(text)) return text.replace(/[[\](){}<>/%]/g, '');
    }
    return null;
  }
}
