// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reads, changes and writes a Type 1 font program.
 *
 * The program is a text with an encrypted part, which holds one encrypted
 * piece for each glyph. A new width changes the start of such a piece, a new
 * glyph comes in front of the first one.
 *
 * @module services/documents/accessibility/engine/fonts/type1
 */
import { STANDARD } from './fontData.js';
import { Reader, Writer, fromLatin, join, latin } from './bytes.js';

const PROGRAM_KEY = 55665;
const GLYPH_KEY = 4330;
const HEX = /^[0-9a-fA-F\s]{8}/;

function decrypt(bytes, start) {
  let key = start;
  return Uint8Array.from(bytes, cipher => {
    const plain = cipher ^ (key >> 8);
    key = ((cipher + key) * 52845 + 22719) & 0xffff;
    return plain;
  });
}

function encrypt(bytes, start) {
  let key = start;
  return Uint8Array.from(bytes, plain => {
    const cipher = plain ^ (key >> 8);
    key = ((cipher + key) * 52845 + 22719) & 0xffff;
    return cipher;
  });
}

/** Takes out the marks of a font file for Windows, which a PDF must not have. */
function withoutMarks(bytes) {
  if (bytes[0] !== 0x80) return bytes;
  const parts = [];
  let at = 0;
  while (bytes[at] === 0x80 && bytes[at + 1] !== 3 && at + 6 < bytes.length) {
    const size =
      bytes[at + 2] + bytes[at + 3] * 256 + bytes[at + 4] * 65536 + bytes[at + 5] * 16777216;
    parts.push(bytes.subarray(at + 6, at + 6 + size));
    at += 6 + size;
  }
  return join(parts);
}

const isSpace = byte => byte === 32 || (byte >= 9 && byte <= 13);

/** Where the encrypted part ends: in front of 512 zeros and `cleartomark`. */
function endOfSecret(bytes, start) {
  const text = latin(bytes, start);
  const mark = text.lastIndexOf('cleartomark');
  if (mark < 0) return bytes.length;
  let at = start + mark;
  let zeros = 0;
  while (at > start && zeros < 512 && (isSpace(bytes[at - 1]) || bytes[at - 1] === 48)) {
    at -= 1;
    if (bytes[at] === 48) zeros += 1;
  }
  return at;
}

function fromHex(bytes) {
  const digits = latin(bytes).replace(/[^0-9a-fA-F]/g, '');
  const out = new Uint8Array(digits.length >> 1);
  for (let at = 0; at < out.length; at += 1) out[at] = parseInt(digits.substr(at * 2, 2), 16);
  return out;
}

function numberBytes(value) {
  const whole = Math.round(value);
  if (whole >= -107 && whole <= 107) return Uint8Array.of(whole + 139);
  if (whole >= 108 && whole <= 1131) {
    return Uint8Array.of(247 + ((whole - 108) >> 8), (whole - 108) & 255);
  }
  if (whole <= -108 && whole >= -1131) {
    return Uint8Array.of(251 + ((-whole - 108) >> 8), (-whole - 108) & 255);
  }
  return new Writer().u8(255).u32(whole).done();
}

/** The numbers in front of the operator that sets the side and the width of a glyph. */
function startOf(bytes, lead) {
  const reader = new Reader(bytes);
  const numbers = [];
  let at = lead;
  while (at < bytes.length) {
    const byte = bytes[at];
    if (byte >= 32 && byte <= 246) {
      numbers.push(byte - 139);
      at += 1;
    } else if (byte >= 247 && byte <= 250) {
      numbers.push((byte - 247) * 256 + reader.u8(at + 1) + 108);
      at += 2;
    } else if (byte >= 251 && byte <= 254) {
      numbers.push(-(byte - 251) * 256 - reader.u8(at + 1) - 108);
      at += 2;
    } else if (byte === 255) {
      numbers.push(reader.u32(at + 1) | 0);
      at += 5;
    } else if (byte === 12 && bytes[at + 1] === 12 && numbers.length > 1) {
      const [a, b] = numbers.splice(-2);
      numbers.push(b ? a / b : 0);
      at += 2;
    } else if (byte === 13 && numbers.length >= 2) {
      return { numbers, end: at };
    } else if (byte === 12 && bytes[at + 1] === 7 && numbers.length >= 4) {
      return { numbers, end: at };
    } else return null;
  }
  return null;
}

export class Type1 {
  constructor(raw) {
    const bytes = withoutMarks(raw);
    const text = latin(bytes);
    const mark = text.indexOf('eexec');
    if (mark < 0) throw new Error('Not a Type 1 font');
    let start = mark + 5;
    while (isSpace(bytes[start])) start += 1;
    const end = endOfSecret(bytes, start);
    this.clear = bytes.subarray(0, start);
    this.tail = bytes.subarray(end);
    let secret = bytes.subarray(start, end);
    this.isHex = HEX.test(latin(secret, 0, 8));
    if (this.isHex) secret = fromHex(secret);
    this.secret = decrypt(secret, PROGRAM_KEY);
    this.head = latin(this.clear);
    this.matrix = /\/FontMatrix\s*\[([^\]]*)\]/
      .exec(this.head)?.[1]
      .trim()
      .split(/\s+/)
      .map(Number) ?? [0.001];
    this.#readGlyphs();
    this.#readEncoding();
    this.isChanged = false;
  }

  #readGlyphs() {
    const text = latin(this.secret);
    this.lead = Number(/\/lenIV\s+(-?\d+)/.exec(text)?.[1] ?? 4);
    const from = text.lastIndexOf('/CharStrings');
    if (from < 0) throw new Error('The font has no glyphs');
    const pattern = /\/([^\s/{}[\]()<>%]*)\s+(\d+)\s+(RD|-\||\S+) /g;
    pattern.lastIndex = from + 12;
    this.glyphs = [];
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      const [, name, size, word] = match;
      const start = pattern.lastIndex;
      const end = start + Number(size);
      if (end > text.length) break;
      const close = /^\s*(ND|\|-|noaccess\s+def|def|readonly\s+def|\S+)/.exec(
        text.slice(end, end + 40)
      );
      const stop = end + (close?.[0].length ?? 0);
      const data = this.secret.subarray(start, end);
      this.glyphs.push({
        name,
        word,
        close: close?.[1] ?? 'ND',
        from: match.index,
        end: stop,
        bytes: this.lead < 0 ? data : decrypt(data, GLYPH_KEY)
      });
      pattern.lastIndex = stop;
      if (/^\s*end\b/.test(text.slice(stop, stop + 12))) break;
    }
    if (!this.glyphs.length) throw new Error('The font has no glyphs');
    this.original = this.glyphs.length;
    this.countAt = from;
  }

  #readEncoding() {
    this.encoding = new Array(256).fill('');
    if (/\/Encoding\s+StandardEncoding\b/.test(this.head)) {
      this.encoding = [...STANDARD];
      return;
    }
    const start = this.head.indexOf('/Encoding');
    if (start < 0) return;
    const pattern = /\bdup\s+(\d+#)?([0-9a-fA-F]+)\s*\/([^\s/{}[\]()<>%]+)\s+put\b/g;
    pattern.lastIndex = start;
    for (let match = pattern.exec(this.head); match; match = pattern.exec(this.head)) {
      const code = parseInt(match[2], match[1] ? parseInt(match[1], 10) : 10);
      if (code < 256) this.encoding[code] = match[3] === '.notdef' ? '' : match[3];
    }
  }

  get count() {
    return this.glyphs.length;
  }

  get names() {
    return this.glyphs.map(({ name }) => name);
  }

  nameOf(glyph) {
    return this.glyphs[glyph]?.name;
  }

  /** @returns {number} -1 when the font does not have it. */
  glyphOfName(name) {
    return this.glyphs.findIndex(each => each.name === name);
  }

  #leadOf() {
    return Math.max(0, this.lead);
  }

  get scale() {
    return this.matrix[0] * 1000 || 1;
  }

  widthOf(glyph) {
    const start = startOf(this.glyphs[glyph].bytes, this.#leadOf());
    if (!start) throw new Error('A glyph of the font has no width');
    const { numbers } = start;
    return (numbers.length >= 4 ? numbers.at(-2) : numbers.at(-1)) * this.scale;
  }

  isBlank(glyph) {
    const { bytes } = this.glyphs[glyph];
    const start = startOf(bytes, this.#leadOf());
    // Nothing between the width and the end draws: no line, no curve, no accent, no call.
    if (!start) return false;
    const rest = bytes.subarray(start.end + (bytes[start.end] === 12 ? 2 : 1));
    return rest.length <= 2 && rest.includes(14);
  }

  outlineKey(glyph) {
    const { bytes } = this.glyphs[glyph];
    const start = startOf(bytes, this.#leadOf());
    return this.isBlank(glyph) || !start
      ? ''
      : `${start.numbers[0]} ${latin(bytes, start.end + 1)}`;
  }

  setWidth(glyph, width) {
    const each = this.glyphs[glyph];
    const lead = this.#leadOf();
    const start = startOf(each.bytes, lead);
    if (!start) throw new Error('A glyph of the font has no width');
    const { numbers, end } = start;
    // The side can be a fraction, which only the bytes in the font say exactly.
    const value = Math.round(width / this.scale);
    const isWide = numbers.length >= 4;
    const written = isWide
      ? [numbers.at(-4), numbers.at(-3), value, numbers.at(-1)]
      : [numbers.at(-2), value];
    each.bytes = join([
      each.bytes.subarray(0, lead),
      ...written.map(numberBytes),
      each.bytes.subarray(end)
    ]);
    each.isChanged = true;
    this.isChanged = true;
  }

  /** Adds a glyph that draws nothing, or what another one draws. */
  addGlyph({ from = null, width, name }) {
    const first = this.glyphs[0];
    const bytes =
      from === null
        ? Uint8Array.of(...new Array(this.#leadOf()).fill(0), 139, 139, 13, 14)
        : this.glyphs[from].bytes;
    this.glyphs.push({ name, word: first.word, close: first.close, bytes, isNew: true });
    this.setWidth(this.count - 1, width);
    return this.count - 1;
  }

  /** @returns {{ bytes: Uint8Array, lengths: number[] }} The program and the length of its parts. */
  save() {
    const written = ({ name, word, close, bytes }) => {
      const data = this.lead < 0 ? bytes : encrypt(bytes, GLYPH_KEY);
      return join([
        fromLatin(`/${name} ${data.length} ${word} `),
        data,
        fromLatin(`${/^\S/.test(close) ? ' ' : ''}${close}`)
      ]);
    };
    const parts = [];
    const added = this.glyphs.slice(this.original);
    const head = latin(this.secret, this.countAt, this.glyphs[0].from);
    // The number behind /CharStrings is the room for glyphs.
    parts.push(
      this.secret.subarray(0, this.countAt),
      fromLatin(head.replace(/\d+/, size => String(Number(size) + added.length)))
    );
    for (const glyph of added) parts.push(written(glyph), fromLatin('\n'));
    let copied = this.glyphs[0].from;
    for (const glyph of this.glyphs.slice(0, this.original)) {
      if (!glyph.isChanged) continue;
      parts.push(this.secret.subarray(copied, glyph.from), written(glyph));
      copied = glyph.end;
    }
    parts.push(this.secret.subarray(copied));
    const secret = join(parts);
    let cipher = encrypt(secret, PROGRAM_KEY);
    // The first four bytes mean nothing, but must not look like a hex number.
    for (let step = 1; HEX.test(latin(cipher, 0, 8)) || isSpace(cipher[0]); step += 1) {
      secret[0] = (secret[0] + step) & 255;
      cipher = encrypt(secret, PROGRAM_KEY);
    }
    const tail = this.tail.length
      ? this.tail
      : fromLatin(`\n${`${'0'.repeat(64)}\n`.repeat(8)}cleartomark\n`);
    return {
      bytes: join([this.clear, cipher, tail]),
      lengths: [this.clear.length, cipher.length, tail.length]
    };
  }
}
