// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The files of an upload: PDFs as they are, archives entry by entry.
 *
 * Nothing in an archive is trusted. Entries are read one at a time from the
 * file on disk, never written to it, and stop at the size they declare; their
 * number and size are limited before the first one is read. A name that leads
 * out of the archive is cleaned, a link and an encrypted entry are left out.
 *
 * @module services/documents/accessibility/service/uploadedFiles
 */
import { open, readFile } from 'node:fs/promises';
import path from 'node:path';
import yauzl from 'yauzl';
import { ServiceError } from '../../../../utils/ServiceError.js';
import { uniqueArchivePath } from '../../../artifacts/artifactZip.js';
import { REPORT_FILES, REPORT_FOLDER } from './repairReport.js';

const MB = 1024 * 1024;
const ZIP_START = Buffer.from('PK\u0003\u0004', 'latin1');
/** Of an archive without entries. */
const EMPTY_ZIP_START = Buffer.from('PK\u0005\u0006', 'latin1');
const MAX_NAME = 200;
const MAX_PATH = 1000;
const LINK = 0o120000;
const FILE_TYPE = 0o170000;
const ARCHIVE_NAMES = /\.(zip|7z|rar|tar|t?gz|bz2|xz)$/i;

const tooLarge = (code, message, details) => new ServiceError(code, message, { details });

/** Entries that are an archiver's bookkeeping, not content. */
const isNoise = name => /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$)/.test(name);

/**
 * A path inside the result that unpacks on every system and stays in its
 * folder: no root, no drive, no `..`, no characters Windows forbids.
 */
export function cleanPath(name) {
  return (
    name
      .replaceAll('\\', '/')
      .split('/')
      .map(part =>
        part

          .replace(/[:*?"<>|\u0000-\u001f\u007f]+/g, ' ')
          .trim()
          .replace(/[.\s]+$/, '')
      )
      .filter(Boolean)
      .map(part => {
        const { name: base, ext } = path.posix.parse(part);
        return part.length > MAX_NAME ? `${base.slice(0, MAX_NAME - ext.length)}${ext}` : part;
      })
      .join('/')
      .slice(-MAX_PATH)
      .replace(/^\/+/, '') || 'file'
  );
}

const isPdfName = name => /\.pdf$/i.test(name);

async function isArchive({ path: file }) {
  const handle = await open(file);
  try {
    const { buffer } = await handle.read(Buffer.alloc(4), 0, 4, 0);
    return buffer.equals(ZIP_START) || buffer.equals(EMPTY_ZIP_START);
  } finally {
    await handle.close();
  }
}

async function openArchive(file) {
  try {
    // The names are decoded and cleaned here: one bad name must not lose the archive.
    return await yauzl.openPromise(file, {
      lazyEntries: true,
      decodeStrings: false,
      autoClose: false
    });
  } catch (error) {
    throw new ServiceError('REPAIR_ARCHIVE_UNREADABLE', 'The ZIP archive is damaged', {
      cause: error
    });
  }
}

const nameOf = entry =>
  yauzl.getFileNameLowLevel(entry.generalPurposeBitFlag, entry.fileName, entry.extraFields, false);

/** The entries of an archive: the list only, nothing is unpacked. */
async function entriesOf(zip, limits) {
  const entries = [];
  let bytes = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      const name = nameOf(entry);
      if (/[\\/]$/.test(name) || isNoise(name)) continue;
      entries.push({ entry, name });
      bytes += entry.uncompressedSize;
      if (entries.length > limits.maxFiles) {
        throw tooLarge('REPAIR_TOO_MANY_FILES', `More than ${limits.maxFiles} files`, {
          maxFiles: limits.maxFiles
        });
      }
      if (bytes > limits.maxUnpackedMB * MB) {
        throw tooLarge('REPAIR_TOO_LARGE', 'The archive is too large when it is unpacked', {
          maxMB: limits.maxUnpackedMB
        });
      }
    }
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    throw new ServiceError('REPAIR_ARCHIVE_UNREADABLE', 'The ZIP archive is damaged', {
      cause: error
    });
  }
  return { entries, bytes };
}

async function contentOf(zip, entry) {
  const stream = await zip.openReadStreamPromise(entry);
  const parts = [];
  // yauzl ends the stream with an error when an entry holds more than it declares.
  for await (const part of stream) parts.push(part);
  return Buffer.concat(parts);
}

function reasonOf({ entry }, limits) {
  const type = (entry.externalFileAttributes >>> 16) & FILE_TYPE;
  if (type === LINK) return 'unsafe-name';
  if (entry.isEncrypted()) return 'password';
  if (entry.uncompressedSize > limits.maxFileMB * MB) return 'too-large';
  return null;
}

/**
 * The files of an upload as `AccessibilityRepairRepository.create` takes them.
 * What is over a limit is refused here, before anything is stored.
 *
 * @param {Array<{ path: string, originalname: string, size: number }>} uploads - On disk.
 * @param {Object} limits - `repairSettings()`
 */
export async function openUpload(uploads, limits) {
  const sources = [];
  const close = () => {
    for (const { zip } of sources) zip?.close();
  };
  try {
    let count = 0;
    let bytes = 0;
    let pdfs = 0;
    for (const upload of uploads) {
      if (await isArchive(upload)) {
        const zip = await openArchive(upload.path);
        const source = { upload, zip };
        sources.push(source);
        const listed = await entriesOf(zip, limits);
        source.entries = listed.entries;
        bytes += listed.bytes;
        count += listed.entries.length;
        pdfs += listed.entries.filter(({ name }) => isPdfName(name)).length;
      } else {
        sources.push({ upload });
        count += 1;
        // The engine says why something else is no PDF.
        pdfs += 1;
      }
    }
    if (count > limits.maxFiles) {
      throw tooLarge('REPAIR_TOO_MANY_FILES', `More than ${limits.maxFiles} files`, {
        maxFiles: limits.maxFiles
      });
    }
    if (bytes > limits.maxUnpackedMB * MB) {
      throw tooLarge('REPAIR_TOO_LARGE', 'The archives are too large when they are unpacked', {
        maxMB: limits.maxUnpackedMB
      });
    }
    if (!pdfs) throw new ServiceError('REPAIR_NOTHING_TO_REPAIR', 'The upload holds no PDF');
  } catch (error) {
    close();
    throw error;
  }

  const isOneArchive = sources.length === 1 && Boolean(sources[0].zip);
  // Ours in the archive that is handed back.
  const used = new Set([REPORT_FOLDER, ...Object.values(REPORT_FILES)]);
  const place = name => uniqueArchivePath(cleanPath(name), used);

  /** Named in the list, but not handed back: its content was not read. */
  const lost = (name, bytes) => ({
    path: name,
    bytes,
    pages: 0,
    pagesToCheck: 0,
    status: isPdfName(name) ? 'refused' : 'skipped',
    isMissing: true
  });

  function fileOf(name, bytes, data) {
    const file = { path: name, bytes, pages: 0, pagesToCheck: 0 };
    if (!isPdfName(name)) {
      const reason = ARCHIVE_NAMES.test(name) ? 'nested-archive' : 'other-type';
      return { ...file, data, status: 'skipped', reason };
    }
    return { ...file, data, status: 'waiting' };
  }

  async function* files() {
    for (const { upload, zip, entries } of sources) {
      if (!zip) {
        const name = cleanPath(upload.originalname || 'document.pdf');
        const pdfName = uniqueArchivePath(isPdfName(name) ? name : `${name}.pdf`, used);
        yield upload.size > limits.maxFileMB * MB
          ? { ...lost(pdfName, upload.size), reason: 'too-large' }
          : fileOf(pdfName, upload.size, await readFile(upload.path));
        continue;
      }
      const folder = isOneArchive ? '' : `${path.parse(upload.originalname || 'archive').name}/`;
      for (const item of entries) {
        const name = place(`${folder}${item.name}`);
        const reason = reasonOf(item, limits);
        const data = reason ? null : await contentOf(zip, item.entry).catch(() => null);
        yield data
          ? fileOf(name, data.length, data)
          : { ...lost(name, item.entry.uncompressedSize), reason: reason || 'damaged' };
      }
    }
  }
  return { files, close };
}
