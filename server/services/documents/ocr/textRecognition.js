// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Text recognition with tesseract.js, for everything that reads pictures of
 * pages: the redaction app and the accessibility repair of PDFs.
 *
 * The language data ships with iHub (`@tesseract.js-data/*`, the small
 * "best_int" models) and is read from disk: nothing is downloaded, so this
 * works without internet access.
 *
 * It imports nothing of the server: it also runs in threads that open files of
 * strangers, where no setting or key of the server belongs.
 *
 * @module services/documents/ocr/textRecognition
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { threadId } from 'node:worker_threads';

const require = createRequire(import.meta.url);

/** The languages a page is read in. */
export const OCR_LANGUAGES = Object.freeze(['eng', 'deu']);

/** The resolution a page is drawn at for reading. */
export const OCR_DPI = 300;

/** The widest picture of a page that is read, in pixels (a poster stays readable in memory). */
export const MAX_WIDTH = 5000;

/** Where the folder with the language files is built, under iHub's own data. */
export const OCR_LANGUAGE_DIR = ['data', 'tmp', 'ocr-languages'];

let languageDir = null;

/**
 * One folder with the language files, as tesseract.js wants them: links to
 * the files of the installed data packages, or copies where links fail. The
 * server puts it into iHub's data folder, which is writable wherever iHub runs
 * (also with a read-only root file system); the system's temp folder is only
 * for programs without one, or when that fails.
 *
 * @param {string} [base]
 */
export function languageDirOf(base) {
  if (languageDir && fs.existsSync(languageDir)) return languageDir;
  for (const dir of [base, path.join(os.tmpdir(), 'ihub-ocr-languages')].filter(Boolean)) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      for (const language of OCR_LANGUAGES) {
        const file = `${language}.traineddata.gz`;
        const source = require.resolve(`@tesseract.js-data/${language}/4.0.0_best_int/${file}`);
        const target = path.join(dir, file);
        if (fs.existsSync(target) && fs.statSync(target).size === fs.statSync(source).size)
          continue;
        // Made under a name of its own, then renamed into place: another
        // thread doing the same at once never sees half a file.
        const own = `${target}.${process.pid}-${threadId}`;
        fs.rmSync(own, { force: true });
        try {
          fs.symlinkSync(source, own);
        } catch {
          fs.copyFileSync(source, own);
        }
        fs.renameSync(own, target);
      }
      languageDir = dir;
      return dir;
    } catch {
      // Not writable: the next place.
    }
  }
  throw new Error('No writable folder for the language data of text recognition');
}

/**
 * Starts the recognition. It takes about a second and some hundred MB, so read
 * all pages of a file with one, and close it.
 *
 * @param {{createWorker?: Function, languages?: readonly string[], languageDir?: string}} [options] - `languages`: from
 *   `OCR_LANGUAGES`; the first one decides where a sign can be read in more than one way.
 *   `languageDir`: see `languageDirOf`. `createWorker`: tests.
 * @returns {Promise<{ read: (picture: Uint8Array, options?: { isLine?: boolean }) => Promise<{ lines: Object[], confidence: number }|null>,
 *   close: () => Promise<void> }>} `read` takes a picture file, such as PNG or PGM; with `isLine` it is one line of text. Its lines have
 *   `words: [{ text, confidence, bbox: { x0, y0, x1, y1 } }]` in pixels from the top left;
 *   `confidence` goes from 0 to 100. Null is no result: the recognition was closed before the picture
 *   was read. That is not a picture without text.
 */
export async function startRecognition({
  createWorker,
  languages = OCR_LANGUAGES,
  languageDir: base
} = {}) {
  const tesseract = (await import('tesseract.js')).default;
  const start = createWorker ?? tesseract.createWorker;
  const worker = await start([...languages], tesseract.OEM.LSTM_ONLY, {
    langPath: languageDirOf(base),
    gzip: true,
    cacheMethod: 'none',
    logger: () => {},
    errorHandler: () => {}
  });
  let isClosed = false;
  /** What ends the reads that are still open. The thread says nothing about them once it is ended. */
  const open = new Set();
  return {
    async read(picture, { isLine = false } = {}) {
      if (isClosed) return null;
      const options = isLine ? { tessedit_pageseg_mode: tesseract.PSM.SINGLE_LINE } : {};
      let end;
      const closed = new Promise(resolve => (end = () => resolve(null)));
      open.add(end);
      try {
        const answer = await Promise.race([
          worker.recognize(picture, options, { blocks: true }),
          closed
        ]);
        if (!answer || isClosed) return null;
        const { data } = answer;
        return {
          lines: (data.blocks || []).flatMap(block =>
            (block.paragraphs || []).flatMap(paragraph => paragraph.lines || [])
          ),
          confidence: data.confidence ?? 0
        };
      } catch (error) {
        if (isClosed) return null;
        throw error;
      } finally {
        open.delete(end);
      }
    },
    async close() {
      if (isClosed) return;
      isClosed = true;
      for (const end of open) end();
      // tesseract.js hands a picture to its thread a moment after it was asked to. When the thread is
      // gone by then, it throws where nobody can catch it, and that ends the process.
      await nextTurn();
      await worker.terminate();
    }
  };
}
