// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Just enough of Parquet and ZIP to read the two public datasets without a package:
 * Snappy or uncompressed v1 pages, plain or dictionary values, no nulls, one value per row.
 */
import zlib from 'node:zlib';

/** Thrift compact protocol: a struct as `{ [fieldId]: value }`. */
function thriftReader(buffer, offset) {
  let at = offset;
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const byte = buffer[at++];
      value |= BigInt(byte & 127) << shift;
      if (byte < 128) return value;
    }
  };
  const zigzag = () => {
    const value = varint();
    return Number((value >> 1n) ^ -(value & 1n));
  };
  const read = type => {
    if (type === 3) return buffer.readInt8(at++);
    if (type >= 4 && type <= 6) return zigzag();
    if (type === 7) return buffer.readDoubleLE((at += 8) - 8);
    if (type === 8) {
      const length = Number(varint());
      return buffer.subarray(at, (at += length));
    }
    if (type === 9 || type === 10) {
      const head = buffer[at++];
      const length = head >> 4 === 15 ? Number(varint()) : head >> 4;
      const item = head & 15;
      return Array.from({ length }, () => (item < 3 ? buffer[at++] === 1 : read(item)));
    }
    if (type === 12) return struct();
    throw new Error(`Unsupported Thrift type ${type}`);
  };
  const struct = () => {
    const fields = {};
    let id = 0;
    for (;;) {
      const head = buffer[at++];
      if (head === 0) return fields;
      id = head >> 4 ? id + (head >> 4) : zigzag();
      const type = head & 15;
      fields[id] = type < 3 ? type === 1 : read(type);
    }
  };
  return { struct, position: () => at };
}

function unsnappy(input) {
  let at = 0;
  let size = 0;
  for (let shift = 0; ; shift += 7) {
    const byte = input[at++];
    size |= (byte & 127) << shift;
    if (byte < 128) break;
  }
  const out = Buffer.alloc(size);
  let end = 0;
  while (at < input.length) {
    const tag = input[at++];
    const kind = tag & 3;
    if (kind === 0) {
      let length = tag >> 2;
      if (length >= 60) {
        const bytes = length - 59;
        length = input.readUIntLE(at, bytes);
        at += bytes;
      }
      input.copy(out, end, at, at + length + 1);
      at += length + 1;
      end += length + 1;
      continue;
    }
    const length = kind === 1 ? ((tag >> 2) & 7) + 4 : (tag >> 2) + 1;
    let distance;
    if (kind === 1) distance = ((tag >> 5) << 8) | input[at++];
    else {
      const bytes = kind === 2 ? 2 : 4;
      distance = input.readUIntLE(at, bytes);
      at += bytes;
    }
    for (let i = 0; i < length; i++, end++) out[end] = out[end - distance];
  }
  return out;
}

/** The run-length / bit-packed hybrid of dictionary indexes. */
function readIndexes(page, start, count) {
  const width = page[start];
  const bytes = Math.ceil(width / 8);
  const indexes = [];
  let at = start + 1;
  while (indexes.length < count) {
    let head = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = page[at++];
      head |= (byte & 127) << shift;
      if (byte < 128) break;
    }
    if (head & 1) {
      const values = (head >> 1) * 8;
      for (let i = 0; i < values; i++) {
        let value = 0;
        for (let bit = 0; bit < width; bit++) {
          const position = i * width + bit;
          value |= ((page[at + (position >> 3)] >> (position & 7)) & 1) << bit;
        }
        indexes.push(value);
      }
      at += (values * width) / 8;
    } else {
      const value = bytes ? page.readUIntLE(at, bytes) : 0;
      at += bytes;
      for (let i = 0; i < head >> 1; i++) indexes.push(value);
    }
  }
  return indexes.slice(0, count);
}

function readPlain(page, start, count, type) {
  const values = [];
  let at = start;
  for (let i = 0; i < count; i++) {
    if (type === 1) {
      values.push(page.readInt32LE(at));
      at += 4;
    } else if (type === 6) {
      const length = page.readUInt32LE(at);
      values.push(page.toString('utf8', at + 4, at + 4 + length));
      at += 4 + length;
    } else throw new Error(`Unsupported Parquet type ${type}`);
  }
  return values;
}

function readColumn(file, meta, levels) {
  const type = meta[1];
  const decode = meta[4] === 1 ? unsnappy : meta[4] === 0 ? page => page : null;
  if (!decode) throw new Error(`Unsupported Parquet compression ${meta[4]}`);
  const values = [];
  let dictionary = null;
  let at = meta[11] ?? meta[9];
  while (values.length < meta[5]) {
    const reader = thriftReader(file, at);
    const header = reader.struct();
    at = reader.position() + header[3];
    const page = decode(file.subarray(reader.position(), at));
    if (header[1] === 2) {
      dictionary = readPlain(page, 0, header[7][1], type);
      continue;
    }
    if (header[1] !== 0) throw new Error(`Unsupported Parquet page type ${header[1]}`);
    const [count, encoding] = [header[5][1], header[5][2]];
    let start = 0;
    for (let i = 0; i < levels; i++) start += 4 + page.readUInt32LE(start);
    if (encoding === 0) values.push(...readPlain(page, start, count, type));
    else for (const index of readIndexes(page, start, count)) values.push(dictionary[index]);
  }
  return values;
}

/**
 * @param {Buffer} file - A Parquet file.
 * @returns {Object<string, Array>} The columns by their dotted path.
 */
export function readParquet(file) {
  const size = file.readUInt32LE(file.length - 8);
  const meta = thriftReader(file, file.length - 8 - size).struct();
  const columns = {};
  for (const group of meta[4]) {
    for (const chunk of group[1]) {
      const path = chunk[3][3].map(String);
      // A list has repetition and definition levels before its values, a flat column one of them.
      const values = readColumn(file, chunk[3], path.length > 1 ? 2 : 1);
      if (values.length !== group[3]) throw new Error(`${path.join('.')}: not one value per row`);
      (columns[path.join('.')] ||= []).push(...values);
    }
  }
  return columns;
}

/**
 * @param {Buffer} file - A ZIP file.
 * @param {string} ending - The end of the wanted entry's name.
 * @returns {string} The entry's text.
 */
export function readZipEntry(file, ending) {
  const end = file.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  let at = file.readUInt32LE(end + 16);
  for (let i = file.readUInt16LE(end + 10); i > 0; i--) {
    const nameLength = file.readUInt16LE(at + 28);
    const name = file.toString('utf8', at + 46, at + 46 + nameLength);
    if (name.endsWith(ending) && !name.startsWith('__MACOSX')) {
      const local = file.readUInt32LE(at + 42);
      const start = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
      const data = file.subarray(start, start + file.readUInt32LE(at + 20));
      return (file.readUInt16LE(at + 10) ? zlib.inflateRawSync(data) : data).toString('utf8');
    }
    at += 46 + nameLength + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
  }
  throw new Error(`No ${ending} in the ZIP file`);
}
