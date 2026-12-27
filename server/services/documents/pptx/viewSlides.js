// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `view_slides`: slides of a presentation of the chat as one picture for the
 * model, so it sees what the user will see and can correct it. The PDF
 * conversion service of the installation draws the deck; without one the tool
 * is not offered (`requiresPdfConversion` in `systemSkillTools.js`).
 */
import { createHash } from 'node:crypto';
import logger from '../../../utils/logger.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import { convertToPdf } from '../../pdfConversion/pdfConversion.js';
import { toolFailure } from '../documentToolHelpers.js';
import { chatFileToEdit } from '../editableSource.js';
import { GeneratedFileError } from '../generatedFiles.js';
import { pageList, pageNumbersOf, PPTX_MIME, VIEW_PDF_MAX_PAGES } from './pptxTools.js';

/** A deck is looked at in parts, one call after the other: its PDF is kept this long. */
const KEEP_MS = 5 * 60 * 1000;
/** … and at most this many of them. */
const KEEP_DECKS = 4;
/** What the model has to know to read the picture. */
const HOW_TO_LOOK =
  'Check each slide for text that is cut off, runs into something else or is too small to read, for lines across text, and for boxes or areas that are mostly empty. The picture was not drawn by PowerPoint: letter widths can differ a little.';

/** The PDFs of the decks looked at last: hash of the file to `{ pdf, until }`. */
const kept = new Map();

/**
 * The PDF of a deck. The slides of one deck are asked for in several calls,
 * often at the same time, and the service draws the whole deck each time: the
 * calls share one conversion. The key is the file's content, so only a caller
 * who has the file gets its PDF.
 */
function pdfOf(data, name, { user, convert }) {
  const now = Date.now();
  for (const [key, entry] of kept) if (entry.until <= now) kept.delete(key);
  const key = createHash('sha256').update(data).digest('hex');
  const known = kept.get(key);
  if (known) return known.pdf;
  const pdf = convert(data, { name, mimeType: PPTX_MIME }, { user });
  kept.set(key, { pdf, until: now + KEEP_MS });
  while (kept.size > KEEP_DECKS) kept.delete(kept.keys().next().value);
  // A failed conversion is tried again by the next call.
  pdf.catch(() => kept.get(key)?.pdf === pdf && kept.delete(key));
  return pdf;
}

/** Forget the kept PDFs (tests). */
export function clearSlidePdfs() {
  kept.clear();
}

/**
 * @param {Object} params - `filename`, `slides`, plus the trusted context (`user`, `chatId`).
 * @param {Object} [deps] - Overridden in tests.
 * @param {Function} [deps.convert]
 * @returns {Promise<Object>}
 */
export async function runViewSlides(params, { convert = convertToPdf } = {}) {
  try {
    const asked = pageNumbersOf(params.slides, 'slides');
    const { name, data } = await chatFileToEdit(params);
    if (!/\.pptx$/i.test(name)) {
      throw new GeneratedFileError(`"${name}" is not a PowerPoint presentation.`, 'invalid');
    }
    const pdf = await pdfOf(data, name, { user: params.user, convert });
    const { renderPdfPageSheet } = await import('../../projects/extractionPool.js');
    const sheet = await renderPdfPageSheet(pdf, asked);
    const count = `${sheet.pages} slide${sheet.pages === 1 ? '' : 's'}`;
    if (!sheet.rendered.length) {
      return {
        success: false,
        error: `"${name}" has ${count}; there is no slide ${pageList(asked)}.`
      };
    }
    const next = sheet.rendered.at(-1) + 1;
    const last = Math.min(sheet.pages, next + VIEW_PDF_MAX_PAGES - 1);
    const message = [
      `Slide${sheet.rendered.length === 1 ? '' : 's'} ${pageList(sheet.rendered)} of ${sheet.pages} of "${name}"${sheet.rendered.length > 1 ? ', two a row, left to right and top to bottom' : ''}.`,
      HOW_TO_LOOK,
      ...(next <= sheet.pages
        ? [
            `Call it again with slides "${next === last ? next : `${next}-${last}`}" for the next ones.`
          ]
        : [])
    ].join(' ');
    return {
      success: true,
      slides: sheet.rendered,
      slideCount: sheet.pages,
      message,
      imageData: {
        type: 'image',
        base64: sheet.base64,
        format: 'image/png',
        filename: `${name} — slides ${pageList(sheet.rendered)} of ${sheet.pages}`,
        note: message
      }
    };
  } catch (error) {
    if (error instanceof GeneratedFileError) {
      return toolFailure(error, 'The slides could not be shown.');
    }
    // The deck itself is fine: only the look at it failed.
    logger.warn('Slides could not be shown to the model', {
      component: 'PptxService',
      errorType: error instanceof ServiceError ? error.code : error?.code || error?.name || 'Error'
    });
    return {
      success: false,
      error:
        'The slides could not be shown. The presentation is not affected: go on without looking at it, and do not call view_slides again for it.'
    };
  }
}
