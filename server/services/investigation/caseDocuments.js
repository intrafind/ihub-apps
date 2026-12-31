// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Turns files into documents of a case: the text of each page under its page number.
 *
 * A PDF has pages. A Word file gets them when a PDF conversion service is set up; without one, and
 * for text files and e-mails, the whole text is page 1 and `pagesKnown` is false, so nobody takes
 * the 1 for a page of the original.
 *
 * Nothing here logs a file name or a text.
 *
 * @module services/investigation/caseDocuments
 */
import path from 'node:path';
import configCache from '../../configCache.js';
import { runsOutsideOrganisation } from '../../../shared/redaction/modelHosting.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { ocrSettings, recognizeScannedPdf } from '../ocr/textRecognition.js';
import { convertToPdf, isPdfConversionAvailable } from '../pdfConversion/pdfConversion.js';
import { extractText, PDF_MIME } from '../projects/extractText.js';
import { investigationSettings } from './investigationSettings.js';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PAGE_LINE = /^\[Page (\d+)(?: \(printed: [^\])]*\))?(: no extractable text)?\]$/;

export const CASE_FORMATS = Object.freeze(['pdf', 'docx', 'txt', 'eml']);

export const formatOf = name => path.extname(String(name)).slice(1).toLowerCase();
const baseName = name => path.basename(String(name), path.extname(String(name)));

const unsupported = () =>
  new ServiceError(
    'INVESTIGATION_FILE_UNSUPPORTED',
    'This file type cannot be added. Possible: PDF, DOCX, TXT, EML, and a ZIP with a load file.'
  );
const unreadable = cause =>
  new ServiceError('INVESTIGATION_FILE_UNREADABLE', 'The file could not be read', { cause });
const noText = () => new ServiceError('INVESTIGATION_NO_TEXT', 'The file holds no text');

/** The byte order of UTF-16 without a mark: western text has a zero in every second byte. */
function utf16Of(bytes) {
  const start = bytes.subarray(0, 1000);
  const zeros = [0, 0];
  start.forEach((byte, index) => {
    if (!byte) zeros[index % 2] += 1;
  });
  const most = start.length / 4;
  if (!zeros[0] && zeros[1] > most) return 'utf-16le';
  return !zeros[1] && zeros[0] > most ? 'utf-16be' : null;
}

/** Text of a file in UTF-8, UTF-16, or the Windows western code page. */
export function decodeText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  if (bytes.includes(0)) {
    const utf16 = utf16Of(bytes);
    if (!utf16) throw unsupported();
    return new TextDecoder(utf16).decode(bytes);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** A text as pages: a form feed starts a new page. */
export function pagesOfText(text) {
  const parts = text
    .replace(/\r\n?/g, '\n')
    .replace(/\f\s*$/, '')
    .split('\f');
  if (!parts.some(part => part.trim())) throw noText();
  return {
    pages: parts.map((part, index) => ({ page: index + 1, text: part })),
    pagesKnown: parts.length > 1
  };
}

/**
 * The pages of an extracted PDF text. A line that only looks like a marker is text: a marker names
 * the next page.
 *
 * @param {string} text - With a `[Page N]` line in front of each page.
 * @returns {Array<{ page: number, text: string }>}
 */
export function splitPdfText(text) {
  const pages = [];
  for (const line of text.split('\n')) {
    const marker = PAGE_LINE.exec(line.trim());
    if (marker && Number(marker[1]) === pages.length + 1) {
      pages.push({ page: pages.length + 1, lines: [] });
    } else if (pages.length) pages.at(-1).lines.push(line);
    else if (line.trim()) pages.push({ page: 1, lines: [line] });
  }
  return pages.map(({ page, lines }) => ({ page, text: lines.join('\n').trim() }));
}

/** Refuses text recognition by a model that would take the pages out of the organisation. */
function assertOwnRecognition() {
  const platform = configCache.getPlatform?.() || {};
  const { enabled, integrationId, modelId } = ocrSettings(platform);
  if (!enabled) throw noText();
  if (integrationId || investigationSettings(platform).allowCloudModels) return;
  const model = (configCache.getModels?.()?.data || []).find(({ id }) => id === modelId);
  if (!model || runsOutsideOrganisation(model)) {
    throw new ServiceError(
      'INVESTIGATION_SCAN_CLOUD_REFUSED',
      'This is a scan, and the text recognition of this installation runs outside the organisation'
    );
  }
}

async function readPdf(data, { user, recognize }) {
  let text = '';
  let truncated = false;
  try {
    ({ text, truncated } = await extractText({
      bytes: data,
      contentType: PDF_MIME,
      name: 'document.pdf'
    }));
  } catch (error) {
    if (error?.code !== 'NO_TEXT') throw unreadable(error);
  }
  const isScan = !text;
  if (isScan || text.includes(': no extractable text]')) {
    try {
      assertOwnRecognition();
      // Without the name: it would stand in the audit log and go to the engine.
      const result = await recognize(data, {
        ...(isScan ? {} : { extractedText: text }),
        user,
        confidential: true
      });
      if (result) {
        ({ text } = result);
        truncated ||= Boolean(result.recognition.truncated || result.recognition.failedPages);
      }
    } catch (error) {
      // A few pages without text do not cost the whole document; they are counted and shown.
      if (isScan) {
        throw error instanceof ServiceError ? error : noText();
      }
    }
  }
  return { pages: splitPdfText(text), pagesKnown: true, truncated };
}

async function readWord(data, { user, toPdf, recognize }) {
  if (toPdf) {
    try {
      const pdf = await toPdf(data, { mimeType: DOCX_MIME }, { user });
      return await readPdf(pdf, { user, recognize });
    } catch {
      // Without pages is better than not at all; `pagesKnown` says so.
    }
  }
  return readWithoutPages(data, DOCX_MIME, 'document.docx');
}

async function readWithoutPages(bytes, contentType, name) {
  try {
    const { text, truncated } = await extractText({ bytes, contentType, name });
    return { pages: [{ page: 1, text }], pagesKnown: false, truncated };
  } catch (error) {
    throw error?.code === 'NO_TEXT' ? noText() : unreadable(error);
  }
}

/**
 * Read one file.
 *
 * @param {{ name: string, data: Buffer, title?: string }} file
 * @param {Object} context
 * @param {Object} context.user
 * @param {Function|null} [context.toPdf] - Converts Word files; null when nothing does.
 * @param {Function} [context.recognize] - Reads scans.
 * @returns {Promise<{ title: string, fileName: string, pages: Array<{ page: number, text: string }>,
 *   pagesKnown: boolean, truncated: boolean }>} `truncated`: a part of the file is missing.
 * @throws {ServiceError}
 */
export async function readCaseFile(
  { name, data, title },
  {
    user,
    toPdf = isPdfConversionAvailable() ? convertToPdf : null,
    recognize = recognizeScannedPdf
  } = {}
) {
  const format = formatOf(name);
  if (!CASE_FORMATS.includes(format)) throw unsupported();
  if (!data.length) throw noText();
  const read = {
    pdf: () => readPdf(data, { user, recognize }),
    docx: () => readWord(data, { user, toPdf, recognize }),
    eml: () => readWithoutPages(data, 'message/rfc822', 'message.eml'),
    txt: () => pagesOfText(decodeText(data))
  }[format];
  const { pages, pagesKnown, truncated = false } = await read();
  if (!pages.some(({ text }) => text.trim())) throw noText();
  return {
    title: (title || baseName(name)).slice(0, 300),
    fileName: path.basename(name).slice(0, 300),
    pages,
    pagesKnown,
    truncated
  };
}
