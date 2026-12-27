// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reading and writing the files of a translation in a worker thread: an
 * upload is untrusted, and a large one would hold up everybody else.
 *
 * @module services/translation/documentEngine
 */
import { ownFontsFor } from '../documents/fonts/ownFonts.js';
import { DocumentGenerationError, renderInWorker } from '../documents/renderService.js';
import { TranslationError } from './errors.js';

const TIMEOUT_MS = 120_000;

async function inWorker(format, payload) {
  try {
    return await renderInWorker(format, payload, { timeoutMs: TIMEOUT_MS });
  } catch (error) {
    if (!(error instanceof DocumentGenerationError)) throw error;
    // Why the file cannot be translated, as the engine said it.
    if (error.details?.code) {
      throw new TranslationError(error.details.code, error.message, { cause: error });
    }
    if (error.code === 'busy') {
      throw new TranslationError(
        'TRANSLATION_BUSY',
        'Too many documents are being worked on. Try again in a moment.',
        { cause: error }
      );
    }
    throw new TranslationError(
      'TRANSLATION_FILE_TOO_COMPLEX',
      'The file is too large or too complex to work on. Split it and try again.',
      { cause: error }
    );
  }
}

/**
 * @param {string} format - A key of `TRANSLATION_FORMATS`.
 * @param {Buffer} file
 * @returns {Promise<{ segments: Object[], parts: number, words: number, leftOut: Object }>}
 */
export async function readDocument(format, file) {
  const { buffer } = await inWorker('translationRead', { spec: { format }, assets: { file } });
  return JSON.parse(buffer.toString('utf8'));
}

/**
 * @param {string} format
 * @param {Buffer} file - The original.
 * @param {Array<[number, string]>} translations - Text by segment id.
 * @param {string} language - Of the translations.
 * @param {string[]} [fontNames] - The fonts the original names, as `readDocument` found them.
 * @returns {Promise<{ buffer: Buffer, findings: Object[] }>}
 */
export async function buildDocument(format, file, translations, language, fontNames = []) {
  const fonts = await ownFontsFor(fontNames);
  const { buffer, meta } = await inWorker('translationBuild', {
    spec: { format, translations, language },
    assets: { file, fonts }
  });
  return { buffer, findings: meta.findings };
}

/**
 * @param {string} format
 * @param {Buffer} file
 * @returns {Promise<Buffer>} A copy to make pictures from; never one to hand out.
 */
export async function copyForPictures(format, file) {
  return (await inWorker('translationPictures', { spec: { format }, assets: { file } })).buffer;
}
