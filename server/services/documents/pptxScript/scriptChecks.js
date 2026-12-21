// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import JSZip from 'jszip';
import { PLACEHOLDER } from '../pptx/deckChecks.js';

/**
 * Checks of a presentation a script built, read from the file itself: what
 * the model cannot see but a reader would. Each finding is a warning with
 * the slide number.
 *
 * - A shape that reaches beyond the slide.
 * - Text smaller than 10 pt.
 * - Text that looks unfinished ("Lorem ipsum", "[Insert …]", "TODO").
 */

const EMU_PER_INCH = 914400;
/** How far (EMU) a shape may reach beyond the slide before it is reported: a bleed. */
const TOLERANCE = 0.05 * EMU_PER_INCH;

const inches = emu => (emu / EMU_PER_INCH).toFixed(2);

/**
 * @param {Buffer} buffer - The .pptx.
 * @returns {Promise<string[]>}
 */
export async function scriptDeckWarnings(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const presentation = (await zip.file('ppt/presentation.xml')?.async('string')) || '';
  const size = /<p:sldSz cx="(\d+)" cy="(\d+)"/.exec(presentation);
  const width = size ? Number(size[1]) : 12192000;
  const height = size ? Number(size[2]) : 6858000;
  const warnings = [];
  for (let n = 1; zip.file(`ppt/slides/slide${n}.xml`); n += 1) {
    const xml = await zip.file(`ppt/slides/slide${n}.xml`).async('string');
    const outside = [];
    for (const m of xml.matchAll(
      /<p:cNvPr id="\d+" name="([^"]*)"[^]*?<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/g
    )) {
      const [x, y, cx, cy] = [m[2], m[3], m[4], m[5]].map(Number);
      if (
        x < -TOLERANCE ||
        y < -TOLERANCE ||
        x + cx > width + TOLERANCE ||
        y + cy > height + TOLERANCE
      ) {
        outside.push(
          `"${m[1].slice(0, 30)}" (x ${inches(x)}, y ${inches(y)}, w ${inches(cx)}, h ${inches(cy)} in)`
        );
      }
    }
    if (outside.length) {
      warnings.push(
        `Slide ${n}: ${outside.slice(0, 3).join(', ')} ${outside.length > 1 ? 'reach' : 'reaches'} beyond the slide (${inches(width)} × ${inches(height)} in).`
      );
    }
    const small = [...xml.matchAll(/<a:rPr[^>]*\bsz="(\d+)"/g)]
      .map(m => Number(m[1]))
      .filter(sz => sz < 1000);
    if (small.length) {
      warnings.push(
        `Slide ${n}: text at ${Math.min(...small) / 100} pt is too small to read; use at least 10 pt (12 pt for body text).`
      );
    }
    const text = [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map(m => m[1]).join(' ');
    const hit = PLACEHOLDER.exec(text);
    if (hit) warnings.push(`Slide ${n}: "${hit[0].slice(0, 30)}" looks unfinished.`);
  }
  return warnings;
}
