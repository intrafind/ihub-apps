// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Unpacks the streams of a PDF. A file of some hundred kilobytes can hold
 * gigabytes, so both a stream and a whole file have a limit.
 *
 * @module services/documents/accessibility/engine/unpack
 */
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { RepairRefusal } from '../errors.js';

const MEGABYTE = 1024 * 1024;
export const MOST_IN_STREAM = 128 * MEGABYTE;
export const MOST_IN_FILE = 512 * MEGABYTE;

const name = text => PDFName.of(text);

/** Document → what its streams have been unpacked to; a stream that is read twice counts once. */
const unpacked = new WeakMap();

function count(stream, size) {
  const { context } = stream.dict;
  if (!unpacked.has(context)) unpacked.set(context, { seen: new WeakSet(), size: 0 });
  const file = unpacked.get(context);
  if (file.seen.has(stream)) return;
  file.seen.add(stream);
  file.size += size;
  if (file.size > MOST_IN_FILE) throw new RepairRefusal('too-large', 'The PDF unpacks to too much');
}

/** The reader of every filter asks here for room before it writes. */
function withLimit(reader) {
  for (let at = reader; at; at = at.stream) {
    const { ensureBuffer } = at;
    if (typeof ensureBuffer !== 'function') continue;
    at.ensureBuffer = function ensureSomeBuffer(size) {
      if (size > MOST_IN_STREAM) {
        throw new RepairRefusal('too-large', 'A part of the PDF unpacks to too much');
      }
      return ensureBuffer.call(this, size);
    };
  }
  return reader;
}

/** The way a filter was set up; a list has one entry for each filter. */
function setUpOf(dict) {
  const [filter, setUp] = [dict.lookup(name('Filter')), dict.lookup(name('DecodeParms'))];
  if (!(setUp instanceof PDFArray)) return setUp;
  // pdf-lib undoes the filters one after another; the rows belong to the last one.
  const last = filter instanceof PDFArray ? filter.size() - 1 : 0;
  return last >= 0 && last < setUp.size() ? setUp.lookup(last) : undefined;
}

/** Some writers filter the rows of a compressed stream first, which pdf-lib leaves in. */
function withoutPredictor(bytes, dict) {
  const setUp = setUpOf(dict);
  if (!(setUp instanceof PDFDict)) return bytes;
  const number = (key, otherwise) => {
    const value = setUp.lookup(name(key));
    return value instanceof PDFNumber ? value.asNumber() : otherwise;
  };
  const predictor = number('Predictor', 1);
  if (predictor < 2) return bytes;
  const bits = number('Colors', 1) * number('BitsPerComponent', 8);
  const size = Math.max(1, bits >> 3);
  const width = Math.ceil((number('Columns', 1) * bits) / 8);
  if (!(width > 0)) return bytes;
  if (predictor === 2) {
    const out = Uint8Array.from(bytes);
    for (let at = 0; at < out.length; at += 1) if (at % width >= size) out[at] += out[at - size];
    return out;
  }
  const rows = Math.ceil(bytes.length / (width + 1));
  const out = new Uint8Array(Math.max(0, bytes.length - rows));
  for (let row = 0; row < rows; row += 1) {
    const kind = bytes[row * (width + 1)];
    for (let index = 0; index < width; index += 1) {
      const at = row * width + index;
      if (at >= out.length) break;
      const left = index >= size ? out[at - size] : 0;
      const up = row ? out[at - width] : 0;
      const corner = row && index >= size ? out[at - width - size] : 0;
      let guess = 0;
      if (kind === 1) guess = left;
      else if (kind === 2) guess = up;
      else if (kind === 3) guess = (left + up) >> 1;
      else if (kind === 4) {
        const sum = left + up - corner;
        const [a, b, c] = [Math.abs(sum - left), Math.abs(sum - up), Math.abs(sum - corner)];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[at] = bytes[row * (width + 1) + 1 + index] + guess;
    }
  }
  return out;
}

/** @returns {Uint8Array} What a stream holds, without its filters. */
export function unpack(stream) {
  if (stream instanceof PDFRawStream) {
    // Written without a byte: nothing to unpack, whatever its filter.
    if (!stream.contents.length) return new Uint8Array();
    const bytes = withLimit(decodePDFRawStream(stream)).decode();
    count(stream, bytes.length);
    return withoutPredictor(bytes, stream.dict);
  }
  return stream?.getUnencodedContents?.() || new Uint8Array();
}
