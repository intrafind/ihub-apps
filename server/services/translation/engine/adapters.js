// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { buildPptx, copyPptxForPictures, readPptx } from './pptxAdapter.js';

/**
 * Per format: `read(file)` gives the texts, `build(file, translations, options)` the new file,
 * `copyForPictures(file)` a copy that looks right in another program.
 */
export const ADAPTERS = Object.freeze({
  pptx: { read: readPptx, build: buildPptx, copyForPictures: copyPptxForPictures }
});
