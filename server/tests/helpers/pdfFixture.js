// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** PDF files made for tests, and what a reader sees in one. */
import { PDFDocument, PDFOperator, StandardFonts, rgb } from 'pdf-lib';
import { readPages } from '../../services/translation/engine/pdfPages.js';

/**
 * @param {Array<(page: Object, tools: { fonts: Object, doc: PDFDocument, write: Function }) => void>}
 *   pages - Each draws one page. `write(text, x, y, options)` sets a line; several texts in a row
 *   have to be written with instructions of their own.
 * @param {(doc: PDFDocument) => void|Promise<void>} [finish]
 */
export async function pdf(pages, finish = () => {}) {
  const doc = await PDFDocument.create();
  const fonts = {
    plain: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold)
  };
  for (const draw of pages) {
    const page = doc.addPage([595, 842]);
    const write = (text, x, y, { font = 'plain', size = 11, ...options } = {}) =>
      page.drawText(text, { x, y, size, font: fonts[font], ...options });
    await draw(page, { fonts, doc, write });
  }
  await finish(doc);
  return Buffer.from(await doc.save());
}

export const RED = rgb(1, 0, 0);

/** Instructions as they stand in the file. */
export const raw = (page, text) => page.pushOperators(PDFOperator.of(text));

/** Per page the texts with their place: `{ text, x, y, size, color, font }`. */
export async function textsOf(file) {
  const pages = [];
  await readPages(file, ({ characters, shapes }) => {
    const texts = [];
    let last = null;
    for (const { code, x, y, text } of characters) {
      if (last?.key !== text.key) {
        last = {
          key: text.key,
          text: '',
          x: Math.round(x),
          y: Math.round(y),
          size: Math.round(text.fontSize * 10) / 10,
          color: text.color.join(),
          font: text.font.name,
          isBold: text.isBold
        };
        texts.push(last);
      }
      last.text += String.fromCodePoint(code);
    }
    pages.push({ texts, shapes, all: texts.map(({ text }) => text.trim()).join(' ') });
  });
  return pages;
}
