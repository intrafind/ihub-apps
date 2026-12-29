// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { once } from 'node:events';
import { ZipArchive } from 'archiver';

/**
 * Write a ZIP archive to a response as its files come, one at a time.
 *
 * @param {AsyncIterable<{ path: string, data: Buffer|string }>} entries
 * @param {import('node:stream').Writable} output
 * @returns {Promise<void>} Also resolves when the reader has gone.
 */
export async function sendArchive(entries, output) {
  const archive = new ZipArchive({ zlib: { level: 6 } });
  const gone = new AbortController();
  output.once('close', () => {
    if (!output.writableFinished) gone.abort();
  });
  archive.pipe(output);
  try {
    for await (const { path, data } of entries) {
      if (gone.signal.aborted) break;
      // The next file is read when this one is out. `once` rejects on an error of the archive.
      const written = once(archive, 'entry', { signal: gone.signal });
      archive.append(data, { name: path });
      await written;
    }
    if (!gone.signal.aborted) await archive.finalize();
  } catch (error) {
    if (!gone.signal.aborted) throw error;
  }
  if (gone.signal.aborted) archive.abort();
}
