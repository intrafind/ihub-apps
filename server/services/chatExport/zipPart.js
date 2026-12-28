// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One ZIP file of an export: handed on in pieces of a fixed size, so no file is ever whole in
 * memory, and encrypted with AES-256 when the export has a password.
 *
 * `archiver`, which iHub uses for its other archives, cannot encrypt.
 *
 * @module services/chatExport/zipPart
 */
import { Uint8ArrayReader, ZipWriter, configure } from '@zip.js/zip.js';

// Its workers are those of a browser.
configure({ useWebWorkers: false });

/**
 * @param {Object} options
 * @param {string} [options.password] - Without it the file is not encrypted
 * @param {number} options.chunkBytes
 * @param {(number: number, data: Buffer) => Promise<unknown>} options.putChunk
 */
export function createZipPart({ password, chunkBytes, putChunk }) {
  let pending = [];
  let pendingBytes = 0;
  let bytes = 0;
  let chunks = 0;
  let contentBytes = 0;

  const flush = async () => {
    const data = Buffer.concat(pending, pendingBytes);
    pending = [];
    pendingBytes = 0;
    await putChunk(chunks, data);
    chunks += 1;
    bytes += data.length;
  };
  const sink = new WritableStream({
    async write(piece) {
      // The writer may use the memory of a piece again.
      pending.push(Buffer.from(piece));
      pendingBytes += piece.length;
      if (pendingBytes >= chunkBytes) await flush();
    }
  });
  const writer = new ZipWriter(sink, {
    ...(password ? { password, encryptionStrength: 3 } : {}),
    level: 6
  });

  return {
    /** Content written so far, before compression. */
    contentBytes: () => contentBytes,

    /** @param {string} path @param {string|Buffer} data @param {Date} [date] */
    async add(path, data, date) {
      const content = Buffer.from(data);
      contentBytes += content.length;
      await writer.add(path, new Uint8ArrayReader(content), {
        ...(date && !Number.isNaN(date.getTime()) ? { lastModDate: date } : {})
      });
    },

    /** @returns {Promise<{bytes: number, chunks: number}>} */
    async close() {
      await writer.close();
      if (pendingBytes > 0) await flush();
      return { bytes, chunks };
    }
  };
}
