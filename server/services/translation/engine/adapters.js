// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { buildDocx, readDocx } from './docxAdapter.js';
import { buildPptx, copyPptxForPictures, readPptx } from './pptxAdapter.js';

/**
 * Per format: `read(file)` gives the texts, `build(file, translations, options)` the new file,
 * `copyForPictures(file)` a copy that looks right in another program.
 */
export const ADAPTERS = Object.freeze({
  pptx: { read: readPptx, build: buildPptx, copyForPictures: copyPptxForPictures },
  docx: {
    read: readDocx,
    build: buildDocx,
    copyForPictures: async file => ({ buffer: Buffer.from(file) })
  }
});
