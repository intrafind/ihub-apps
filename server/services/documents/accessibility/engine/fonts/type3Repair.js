// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Repairs a Type 3 font, whose glyphs are small drawings in the PDF.
 *
 * @module services/documents/accessibility/engine/fonts/type3Repair
 */
import { PDFName, PDFStream } from 'pdf-lib';
import { instructionsOf } from '../../../../translation/engine/pdfContent.js';
import { namesOfType3 } from '../fontUsage.js';
import { fromLatin, join, latin } from './bytes.js';
import { bytesOfStream, dictIn, name, putStream } from './pdfObjects.js';
import { isListed, textOfName } from './glyphNames.js';
import { SimpleWidths, TOLERANCE } from './repairContext.js';

/** The width a drawing states, and where the number stands. */
function widthIn(bytes) {
  for (const { name: operator, operands } of instructionsOf(bytes)) {
    if (operator !== 'd0' && operator !== 'd1') continue;
    const first = operands.at(operator === 'd0' ? -2 : -6);
    if (!first) return null;
    return { ...first, width: Number(latin(bytes, first.start, first.end)) || 0 };
  }
  return null;
}

const DRAWS = new Set(['f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'S', 's', 'Do', 'EI', 'ID', 'sh']);
const drawsNothing = bytes => {
  for (const { name: operator } of instructionsOf(bytes)) {
    if (DRAWS.has(operator) || /^T[jJ]$|^['"]$/.test(operator)) return false;
  }
  return true;
};

export function repairType3(repair, { font, fontName, use }) {
  const names = namesOfType3(font);
  const drawings = dictIn(font, 'CharProcs') ?? repair.context.obj({});
  const widths = new SimpleWidths(font, null);
  const renamed = new Map();
  const added = new Map();
  const blank = new Map();
  let corrected = 0;
  const has = new Set(drawings.keys().map(key => key.decodeText()));
  const freshName = code => {
    let fresh = `code${code}`;
    while (has.has(fresh)) fresh += 'x';
    has.add(fresh);
    return fresh;
  };
  const wanted = new Map();
  for (const code of [...use.codes].sort((a, b) => a - b)) {
    const glyphName = names[code];
    const drawing = glyphName ? drawings.lookup(PDFName.of(glyphName)) : null;
    const width = widths.of(code) ?? 0;
    if (!widths.isStated(code)) widths.add(code, width);
    if (!(drawing instanceof PDFStream) || glyphName === '.notdef') {
      // Without a drawing nothing is shown. An empty one says so.
      const isUsable = glyphName && glyphName !== '.notdef' && !has.has(glyphName);
      const fresh = isUsable ? glyphName : freshName(code);
      has.add(fresh);
      const bytes =
        drawing instanceof PDFStream ? bytesOfStream(drawing) : fromLatin(`${width} 0 d0`);
      added.set(fresh, bytes);
      if (!isUsable) renamed.set(code, fresh);
      blank.set(code, drawsNothing(bytes));
      continue;
    }
    const bytes = bytesOfStream(drawing);
    blank.set(code, drawsNothing(bytes));
    const stated = widthIn(bytes);
    if (!stated || Math.abs(stated.width - width) <= TOLERANCE) continue;
    const written = join([
      bytes.subarray(0, stated.start),
      fromLatin(String(width)),
      bytes.subarray(stated.end)
    ]);
    corrected += 1;
    if (wanted.has(glyphName) && wanted.get(glyphName) !== width) {
      const fresh = freshName(code);
      added.set(fresh, written);
      renamed.set(code, fresh);
    } else {
      wanted.set(glyphName, width);
      added.set(glyphName, written);
    }
  }
  repair.fix('width-of-glyph', corrected);
  if (added.size) {
    // Other fonts can share the drawings.
    const own = drawings.clone(repair.context);
    for (const [glyphName, bytes] of added) putStream(repair.doc, own, glyphName, bytes);
    font.set(name('CharProcs'), repair.context.register(own));
  }
  if (renamed.size) {
    const list = [];
    for (const [code, glyphName] of renamed) names[code] = glyphName;
    names.forEach((glyphName, code) => {
      if (glyphName) list.push(code, name(glyphName));
    });
    font.set(name('Encoding'), repair.context.obj({ Type: 'Encoding', Differences: list }));
    repair.fix('encoding-of-font');
  }
  repair.repairTexts({
    font,
    fontName,
    use,
    about: code => ({
      name: names[code] && isListed(names[code]) ? names[code] : null,
      *guesses() {
        yield textOfName(names[code]);
      },
      isBlank: blank.get(code) ?? false,
      width: widths.of(code) ?? 0
    })
  });
  if (widths.save(repair.context)) repair.fix('list-of-widths');
}
