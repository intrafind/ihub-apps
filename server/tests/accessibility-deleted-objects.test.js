// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** What the author deleted never comes back, whichever list of objects the file has. */
import { describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const name = text => PDFName.of(text);
const latin = bytes => Buffer.from(bytes).toString('latin1');
const KINDS = ['table', 'stream', 'hybrid'];

const line = (text, y) => `BT /F1 11 Tf 60 ${y} Td (${text}) Tj ET\n`;
const stream = (content, entries = '') =>
  `<<${entries}/Length ${content.length}>>\nstream\n${content}\nendstream`;
const PAGE_TEXT =
  line('The city looks after many parks and playgrounds', 750) +
  line('and it plants new trees along the streets.', 736);

/** Objects by number of a file with one page; `more` adds to them or replaces some. */
const paper = (more = {}) => ({
  1: '<</Type/Catalog/Pages 2 0 R>>',
  2: '<</Type/Pages/Kids[3 0 R]/Count 1>>',
  3: '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>/Annots[6 0 R]>>',
  4: stream(PAGE_TEXT),
  5: '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>',
  6: '<</Type/Annot/Subtype/Square/Rect[60 300 160 360]/C[1 0 0]/Contents(secret remark)/F 4>>',
  ...more
});

/**
 * A revision of a file. `free`: numbers that its list has as free, `{ number: generation }`.
 * `generations`: of objects that are not the first with their number.
 */
function revise(before, kind, objects, { free = {}, generations = {} } = {}) {
  let file = before || '%PDF-1.5\n';
  const last = [...file.matchAll(/startxref\n(\d+)/g)].at(-1);
  const prev = last ? `/Prev ${last[1]}` : '';
  const lines = new Map(Object.entries(free).map(([at, next]) => [Number(at), [0, 0, next]]));
  if (!before) lines.set(0, [0, 0, 65535]);
  for (const [number, body] of Object.entries(objects)) {
    const generation = generations[number] || 0;
    if (!lines.has(Number(number))) lines.set(Number(number), [1, file.length, generation]);
    file += `${number} ${generation} obj\n${body}\nendobj\n`;
  }
  const entries = [...lines].sort((a, b) => a[0] - b[0]);
  const bytesOf = (value, length) =>
    Array.from({ length }, (_, at) =>
      String.fromCharCode((value >> (8 * (length - 1 - at))) & 255)
    ).join('');
  const asStream = (list, more) => {
    const own = 90 + [...file.matchAll(/\/Type\/XRef/g)].length;
    const at = file.length;
    const all = [...list, [own, [1, at, 0]]];
    const index = all.map(([number]) => `${number} 1`).join(' ');
    const rows = all.map(([, [a, b, c]]) => bytesOf(a, 1) + bytesOf(b, 4) + bytesOf(c, 2));
    // As most programs write it: each byte is the difference to the one in the row before.
    const steps = rows.map((row, line) => [
      2,
      ...[...row].map((byte, x) => byte.charCodeAt(0) - (rows[line - 1]?.charCodeAt(x) || 0))
    ]);
    const content = latin(deflateSync(Uint8Array.from(steps.flat())));
    const packing = '/Filter/FlateDecode/DecodeParms<</Predictor 12/Columns 7>>';
    const head = `/Type/XRef/Size 100/Root 1 0 R/W[1 4 2]/Index[${index}]${packing}${more}`;
    file += `${own} 0 obj\n${stream(content, head)}\nendobj\n`;
    return at;
  };
  let start;
  if (kind === 'stream') start = asStream(entries, prev);
  else {
    const isHybrid = kind === 'hybrid';
    // Programs that do not know streams are not to see the newest kinds of objects: for them, the
    // table says free, and a second table without entries leads to the stream.
    const isHidden = ([number, [type]]) => isHybrid && type === 1 && number > 5;
    const beside = isHybrid ? asStream(entries.filter(isHidden), '') : 0;
    const digits = (value, length) => String(value).padStart(length, '0');
    start = file.length;
    file += 'xref\n';
    for (const entry of entries) {
      const [number, [type, place, generation]] = entry;
      const isUsed = type === 1 && !isHidden(entry);
      const next = isHidden(entry) ? 65535 : generation;
      file += `${number} 1\n${digits(isUsed ? place : 0, 10)} ${digits(next, 5)} ${isUsed ? 'n' : 'f'} \n`;
    }
    file += `trailer\n<</Size 100/Root 1 0 R${prev}>>\n`;
    if (isHybrid) {
      const first = start;
      start = file.length;
      file += `xref\n0 0\ntrailer\n<</Size 100/Root 1 0 R/Prev ${first}/XRefStm ${beside}>>\n`;
    }
  }
  return `${file}startxref\n${start}\n%%EOF\n`;
}

async function repaired(file) {
  const result = await repairPdf(new Uint8Array(Buffer.from(file, 'latin1')), {
    fileName: 'test.pdf',
    describeFigures: async figures => new Map(figures.map(({ id }) => [id, { alt: 'A park' }]))
  });
  assert.equal(result.report.refused, null);
  const doc = await PDFDocument.load(result.bytes);
  /** All that is in the file, seen or not. */
  const everything = doc.context
    .enumerateIndirectObjects()
    .map(([, object]) =>
      object instanceof PDFRawStream
        ? `${object.dict}\n${latin(decodePDFRawStream(object).decode())}`
        : String(object)
    )
    .join('\n');
  const annotations = doc.getPages().flatMap(page => page.node.Annots()?.asArray() || []);
  return {
    ...result,
    doc,
    everything,
    subtypes: annotations.map(ref => String(doc.context.lookup(ref).lookup(name('Subtype'))))
  };
}

const hex = text => Buffer.from(text, 'latin1').toString('hex').toUpperCase();
const holds = ({ everything }, text) =>
  everything.includes(text) || everything.toUpperCase().includes(hex(text));

for (const kind of KINDS) {
  describe(`deleted parts of a file with its objects in a ${kind}`, () => {
    it('keeps a comment that is not deleted', async () => {
      const result = await repaired(revise('', kind, paper()));
      assert.deepEqual(result.subtypes, ['/Square']);
      assert.ok(holds(result, 'playgrounds'));
    });

    it('drops a deleted comment that its page still names', async () => {
      const first = revise('', kind, paper());
      const result = await repaired(revise(first, kind, {}, { free: { 6: 1 } }));
      assert.deepEqual(result.subtypes, []);
      assert.ok(!holds(result, 'secret remark'));
      assert.ok(holds(result, 'playgrounds'));
    });

    it('drops a comment that the first list has as free already', async () => {
      const result = await repaired(revise('', kind, paper(), { free: { 6: 1 } }));
      assert.deepEqual(result.subtypes, []);
      assert.ok(!holds(result, 'secret remark'));
    });

    it('drops a comment whose number another object has now', async () => {
      const first = revise('', kind, paper());
      const freed = revise(first, kind, {}, { free: { 6: 1 } });
      const own = { 6: '<</Type/Other>>' };
      const result = await repaired(revise(freed, kind, own, { generations: { 6: 1 } }));
      assert.deepEqual(result.subtypes, []);
      assert.ok(!holds(result, 'secret remark'));
    });

    it('drops a deleted drawing when no viewer shows it any more', async () => {
      const objects = paper({
        3: paper()[3].replace('/Resources<<', '/Resources<</XObject<</X1 7 0 R>>'),
        4: stream(`${PAGE_TEXT}q 1 0 0 1 60 400 cm /X1 Do Q\n`),
        7: stream(
          `0 0 1 rg 0 0 90 30 re f ${line('secret drawing', 5)}`,
          '/Type/XObject/Subtype/Form/BBox[0 0 300 300]'
        )
      });
      const first = revise('', kind, objects);
      assert.ok(holds(await repaired(first), 'secret drawing'));
      const result = await repaired(revise(first, kind, {}, { free: { 7: 1 } }));
      // For lists in tables, viewers such as Chrome still show it, and a wrong list must lose nothing.
      assert.equal(holds(result, 'secret drawing'), kind !== 'stream');
      assert.ok(holds(result, 'playgrounds'));
    });

    it('does not bring back what an older revision of an object said', async () => {
      const first = revise('', kind, paper());
      const own = { 6: paper()[6].replace('secret remark', 'new words') };
      const result = await repaired(revise(first, kind, own));
      assert.deepEqual(result.subtypes, ['/Square']);
      assert.ok(holds(result, 'new words') && !holds(result, 'secret remark'));
    });

    it('keeps what a page needs when a wrong list has it as free', async () => {
      const result = await repaired(revise('', kind, paper(), { free: { 4: 0, 5: 0 } }));
      assert.ok(holds(result, 'playgrounds'));
      assert.ok(result.report.marks.marked > 0);
    });
  });
}

describe('what is in a file but on no page', () => {
  it('drops a comment that only its window and its answer name', async () => {
    const objects = paper({
      3: paper()[3].replace('[6 0 R]', '[7 0 R 8 0 R]'),
      7: '<</Type/Annot/Subtype/Text/Rect[60 300 80 320]/Contents(an answer)/IRT 6 0 R/F 4>>',
      8: '<</Type/Annot/Subtype/Popup/Rect[90 300 180 360]/Parent 6 0 R/F 4>>'
    });
    const result = await repaired(revise('', 'table', objects));
    assert.ok(holds(result, 'an answer'));
    assert.ok(!holds(result, 'secret remark'));
  });

  it('drops a page that is not in the document any more, to which a link leads', async () => {
    const objects = paper({
      6: '<</Type/Annot/Subtype/Link/Rect[60 740 160 760]/Contents(next page)/Dest[7 0 R/Fit]/F 4>>',
      7: '<</Type/Page/MediaBox[0 0 595 842]/Contents 8 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
      8: stream(line('secret page', 700))
    });
    const result = await repaired(revise('', 'table', objects));
    assert.deepEqual(result.subtypes, ['/Link']);
    assert.ok(!holds(result, 'secret page'));
  });

  it('drops a deleted page that the list of pages still names', async () => {
    const objects = paper({
      2: '<</Type/Pages/Kids[3 0 R 7 0 R]/Count 2>>',
      7: '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 8 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
      8: stream(line('secret page', 700))
    });
    const own = { 2: '<</Type/Pages/Kids[3 0 R 7 0 R]/Count 1>>' };
    const first = revise('', 'stream', objects);
    const result = await repaired(revise(first, 'stream', own, { free: { 7: 1, 8: 1 } }));
    assert.equal(result.doc.getPageCount(), 1);
    assert.ok(!holds(result, 'secret page'));
  });

  it('repairs a file whose list cannot be read as a viewer does', async () => {
    const file = revise('', 'table', paper()).replace(/startxref\n\d+/, 'startxref\n7');
    const result = await repaired(file);
    assert.deepEqual(result.subtypes, ['/Square']);
  });
});
