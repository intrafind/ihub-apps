// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reading and joining bytes, without the `Buffer` of Node.
 *
 * @module services/documents/accessibility/engine/fonts/bytes
 */

/** @returns {Uint8Array} */
export function join(parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const PIECE = 0x8000;
/** @returns {string} One character for each byte. */
export function latin(bytes, start = 0, end = bytes.length) {
  let text = '';
  for (let at = start; at < end; at += PIECE) {
    text += String.fromCharCode(...bytes.subarray(at, Math.min(end, at + PIECE)));
  }
  return text;
}

/** @returns {Uint8Array} One byte for each character. */
export const fromLatin = text => Uint8Array.from(text, char => char.charCodeAt(0));

/** Numbers of a font, high byte first. Behind the end of the bytes everything is 0. */
export class Reader {
  constructor(bytes) {
    this.bytes = bytes;
  }

  u8(at) {
    return this.bytes[at] ?? 0;
  }

  u16(at) {
    return (this.u8(at) << 8) | this.u8(at + 1);
  }

  i16(at) {
    const value = this.u16(at);
    return value > 0x7fff ? value - 0x10000 : value;
  }

  u32(at) {
    return this.u16(at) * 0x10000 + this.u16(at + 2);
  }

  tag(at) {
    return latin(this.bytes, at, at + 4);
  }
}

/** Collects numbers, high byte first. */
export class Writer {
  constructor() {
    this.out = [];
  }

  get length() {
    return this.out.length;
  }

  u8(...values) {
    for (const value of values) this.out.push(value & 255);
    return this;
  }

  u16(...values) {
    for (const value of values) this.out.push((value >> 8) & 255, value & 255);
    return this;
  }

  u32(...values) {
    for (const value of values) {
      this.out.push((value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255);
    }
    return this;
  }

  bytes(list) {
    for (const value of list) this.out.push(value);
    return this;
  }

  done() {
    return Uint8Array.from(this.out);
  }
}
