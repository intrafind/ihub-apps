// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { buildPptx, readPptx } from './pptxAdapter.js';

/** Per format: `read(file)` gives the texts, `build(file, translations, options)` the new file. */
export const ADAPTERS = Object.freeze({
  pptx: { read: readPptx, build: buildPptx }
});
