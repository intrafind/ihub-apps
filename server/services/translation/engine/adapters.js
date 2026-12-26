// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { buildDocx, readDocx } from './docxAdapter.js';
import { buildPdf, readPdf } from './pdfAdapter.js';
import { buildPptx, copyPptxForPictures, readPptx } from './pptxAdapter.js';
import { buildXlsx, readXlsx } from './xlsxAdapter.js';

/**
 * Per format: `read(file)` gives the texts, `build(file, translations, options)` the new file,
 * `copyForPictures(file)` a copy that looks right in another program.
 * Excel files are looked at as tables and PDF files as they are, so there is none for them.
 */
export const ADAPTERS = Object.freeze({
  pptx: { read: readPptx, build: buildPptx, copyForPictures: copyPptxForPictures },
  docx: {
    read: readDocx,
    build: buildDocx,
    copyForPictures: async file => ({ buffer: Buffer.from(file) })
  },
  xlsx: { read: readXlsx, build: buildXlsx },
  pdf: { read: readPdf, build: buildPdf }
});
