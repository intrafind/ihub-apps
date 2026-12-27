// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { DOMParser, onErrorStopParsing } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { parseTheme, themePartOf } from '../../../../shared/slideTheme.js';
import { readTemplateLook } from '../../../../shared/templateLook.js';
import { packLook } from '../../../../shared/webSlides.js';
import { renderPptx } from '../pptx/renderPptx.js';

/** An XML part as a document, or null when it does not parse. */
function parseXml(xml) {
  try {
    return new DOMParser({ onError: onErrorStopParsing }).parseFromString(xml, 'application/xml');
  } catch {
    return null;
  }
}

/**
 * Lay out a web deck, in the current thread (the render worker calls this).
 *
 * The slides are built once on the PowerPoint template, in memory: that says which layout each
 * slide takes, where its title and content go, and what does not fit, exactly as in a PowerPoint
 * file. Only the look is kept, as JSON; the PowerPoint file is dropped.
 *
 * @param {Object} spec - As `renderPptx` takes it.
 * @param {Object} [assets]
 * @returns {Promise<{ buffer: Buffer, meta: { slides: number }, warnings: string[] }>} The buffer
 *   holds `{theme, look}`.
 */
export async function renderWebSlides(spec, assets = {}) {
  const { buffer, meta, warnings } = await renderPptx(spec, assets);
  const zip = await JSZip.loadAsync(buffer);
  const themePart = themePartOf(Object.keys(zip.files));
  const theme = parseTheme(themePart ? await zip.file(themePart).async('string') : null);
  const parts = {
    parseXml,
    text: async part => (await zip.file(part)?.async('string')) ?? null,
    base64: async part => (await zip.file(part)?.async('base64')) ?? null
  };
  const look = packLook(await readTemplateLook(parts, meta.slides, theme.colors));
  return { buffer: Buffer.from(JSON.stringify({ theme, look }), 'utf8'), meta, warnings };
}
