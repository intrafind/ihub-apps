// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The font repair for accessible PDFs, on small files made here. Each file
 * breaks one rule of PDF/UA-1 (7.21), as published files do.
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { fontProgram } from '../services/documents/accessibility/fontPrograms.js';
import { repairFonts } from '../services/documents/accessibility/engine/fontRepair.js';
import { readFontUsage } from '../services/documents/accessibility/engine/fontUsage.js';
import {
  arrayIn,
  bytesOfStream,
  dictIn,
  nameIn,
  numberIn,
  streamIn
} from '../services/documents/accessibility/engine/fonts/pdfObjects.js';
import {
  readCharacterMap,
  writeTexts
} from '../services/documents/accessibility/engine/fonts/characterMaps.js';
import { Sfnt } from '../services/documents/accessibility/engine/fonts/sfnt.js';
import { Cff } from '../services/documents/accessibility/engine/fonts/cff.js';
import { Judge, boxedShape } from '../services/documents/accessibility/engine/fonts/likeness.js';
import { Type1 } from '../services/documents/accessibility/engine/fonts/type1.js';
import { MAC_GLYPH_ORDER } from '../services/documents/accessibility/engine/fonts/fontData.js';
import { textOfName } from '../services/documents/accessibility/engine/fonts/glyphNames.js';
import {
  isBadlyRecognised,
  oddWordsOf,
  readsBadly,
  readsWell
} from '../services/documents/accessibility/engine/fonts/wordTest.js';

const name = text => PDFName.of(text);
/** Set it to look at the files with another tool, such as veraPDF. */
const FOLDER = process.env.ACCESSIBILITY_FONTS_FOLDER;

/** A page that shows some bytes in one font, saved, repaired and read again. */
async function repaired(makeFont, content, label) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 100]);
  const { context } = doc;
  const font = context.register(context.obj(makeFont(context)));
  page.node.set(name('Resources'), context.obj({ Font: { F1: font } }));
  page.node.set(name('Contents'), context.register(context.flateStream(content)));
  const before = await doc.save();
  const read = await PDFDocument.load(before);
  const result = await repairFonts(read, { fontProgram });
  const bytes = await read.save();
  if (FOLDER) {
    mkdirSync(FOLDER, { recursive: true });
    writeFileSync(path.join(FOLDER, `${label}.pdf`), bytes);
  }
  const after = await PDFDocument.load(bytes);
  const fonts = dictIn(after.getPage(0).node.Resources(), 'Font');
  return { result, font: dictIn(fonts, 'F1'), doc: after };
}

const show = hex => `BT /F1 20 Tf 10 40 Td <${hex}> Tj ET`;
const codesOf = ({ result }, list) => result[list].map(({ code }) => code);
const programOf = (font, key = 'FontFile2') =>
  bytesOfStream(streamIn(dictIn(font, 'FontDescriptor'), key));
const textsOf = font => readCharacterMap(bytesOfStream(streamIn(font, 'ToUnicode')));

const arimo = async letters => {
  const font = new Sfnt(await fontProgram('Arial'));
  const wanted = [...letters].map(letter => {
    const glyph = font.unicode.get(letter.codePointAt(0));
    return { glyph, width: font.widthOf(glyph) };
  });
  return font.subset(wanted);
};

const descriptorWith = (context, bytes, { key = 'FontFile2', entries = {}, ...more } = {}) =>
  context.register(
    context.obj({
      Type: 'FontDescriptor',
      FontName: 'ABCDEF+Arial',
      Flags: 32,
      FontBBox: [0, -200, 1000, 900],
      ItalicAngle: 0,
      Ascent: 900,
      Descent: -200,
      CapHeight: 700,
      StemV: 80,
      [key]: context.register(context.flateStream(bytes, entries)),
      ...more
    })
  );

/** A Type 1 program with the glyphs `.notdef` and `A`, an unencrypted sketch of it first. */
function smallType1() {
  const encrypt = (bytes, start) => {
    let key = start;
    return bytes.map(plain => {
      const cipher = (plain ^ (key >> 8)) & 255;
      key = ((cipher + key) * 52845 + 22719) & 0xffff;
      return cipher;
    });
  };
  const latin = text => [...text].map(char => char.charCodeAt(0));
  const glyph = bytes => encrypt([0, 0, 0, 0, ...bytes], 4330);
  // 0 600 hsbw, 100 0 rmoveto, 400 hlineto, 700 vlineto, closepath, endchar
  const letter = glyph([139, 248, 236, 13, 239, 139, 21, 248, 36, 6, 249, 80, 7, 9, 14]);
  const nothing = glyph([139, 247, 142, 13, 14]);
  const secret = [
    ...latin('\0\0\0\0dup /Private 8 dict dup begin\n/lenIV 4 def\n'),
    ...latin('/RD {string currentfile exch readstring pop} executeonly def\n'),
    ...latin('/ND {noaccess def} executeonly def\n/Subrs 0 array\n2 index\n'),
    ...latin('/CharStrings 2 dict dup begin\n'),
    ...latin(`/.notdef ${nothing.length} RD `),
    ...nothing,
    ...latin(` ND\n/A ${letter.length} RD `),
    ...letter,
    ...latin(' ND\nend\nend\nreadonly put\nmark currentfile closefile\n')
  ];
  const clear = `%!PS-AdobeFont-1.0: Small 001.000
11 dict begin
/FontInfo 1 dict dup begin /Weight (Regular) readonly def end readonly def
/FontName /Small def
/PaintType 0 def
/FontType 1 def
/FontMatrix [0.001 0 0 0.001 0 0] readonly def
/Encoding 256 array 0 1 255 {1 index exch /.notdef put} for
dup 65 /A put
readonly def
/FontBBox {0 0 600 700} readonly def
currentdict end
currentfile eexec
`;
  const cipher = encrypt(secret, 55665);
  const tail = `\n${`${'0'.repeat(64)}\n`.repeat(8)}cleartomark\n`;
  return {
    bytes: Uint8Array.from([...latin(clear), ...cipher, ...latin(tail)]),
    lengths: { Length1: clear.length, Length2: cipher.length, Length3: tail.length }
  };
}

describe('fonts the file only names', () => {
  test('Arial comes into the file with the widths of the file', async () => {
    const found = await repaired(
      () => ({
        Type: 'Font',
        Subtype: 'TrueType',
        BaseFont: 'Arial',
        Encoding: 'WinAnsiEncoding',
        FirstChar: 65,
        LastChar: 66,
        Widths: [667, 500]
      }),
      show('4142'),
      'not-embedded'
    );
    assert.deepEqual(codesOf(found, 'fixes'), ['font-embedded']);
    assert.deepEqual(found.result.problems, []);
    assert.match(nameIn(found.font, 'BaseFont'), /^[A-Z]{6}\+Arimo-Regular$/);
    const program = new Sfnt(programOf(found.font));
    const glyph = program.unicode.get(66);
    assert.ok(Math.abs(program.widthOf(glyph) - 500) <= 1);
    // The letter is made narrower, as readers do it with a font of their own.
    const xs = program.contoursOf(glyph).flatMap(contour => contour.map(({ x }) => x));
    assert.ok((Math.max(...xs) * 1000) / program.unitsPerEm < 500);
  });

  test('a standard font without widths gets them', async () => {
    const { font } = await repaired(
      () => ({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }),
      show('4869'),
      'standard-font'
    );
    assert.equal(numberIn(font, 'FirstChar'), 72);
    assert.equal(arrayIn(font, 'Widths').size(), 34);
    assert.equal(arrayIn(font, 'Widths').lookup(0).asNumber(), 722);
  });

  test('signs of a standard font get the standard widths, not those of the free font', async () => {
    const { font, result } = await repaired(
      () => ({
        Type: 'Font',
        Subtype: 'Type1',
        BaseFont: 'Helvetica',
        Encoding: 'WinAnsiEncoding'
      }),
      show('80B7B1F741'),
      'standard-signs'
    );
    const widths = arrayIn(font, 'Widths');
    const widthOf = code => widths.lookup(code - numberIn(font, 'FirstChar')).asNumber();
    assert.deepEqual([0x80, 0xb7, 0xb1, 0xf7, 0x41].map(widthOf), [556, 278, 584, 584, 667]);
    // Readers do not agree on the width of the euro sign, so a person looks at the page.
    assert.deepEqual(result.problems, [{ code: 'font-width', font: 'Helvetica', pages: [0] }]);
  });

  test('bold that readers drew light until now is a problem for a person', async () => {
    const withStem = StemV =>
      repaired(
        context => ({
          Type: 'Font',
          Subtype: 'TrueType',
          BaseFont: 'OpenSans-Bold',
          Encoding: 'WinAnsiEncoding',
          FirstChar: 65,
          LastChar: 65,
          Widths: [690],
          FontDescriptor: context.obj({
            Type: 'FontDescriptor',
            FontName: 'OpenSans-Bold',
            Flags: 32,
            StemV
          })
        }),
        show('41'),
        `bold-${StemV}`
      );
    const light = await withStem(0);
    assert.match(nameIn(light.font, 'BaseFont'), /OpenSans-Bold$/);
    assert.deepEqual(light.result.problems, [
      { code: 'font-weight', font: 'OpenSans-Bold', pages: [0] }
    ]);
    assert.deepEqual((await withStem(140)).result.problems, []);
  });

  test('a font without a free twin is a problem for a person', async () => {
    const found = await repaired(
      () => ({
        Type: 'Font',
        Subtype: 'Type1',
        BaseFont: 'Titillium',
        Encoding: 'WinAnsiEncoding'
      }),
      show('41'),
      'replaced'
    );
    assert.deepEqual(found.result.problems, [
      { code: 'font-replaced', font: 'Titillium', pages: [0] }
    ]);
  });

  test('a weight or a design no free font has is a problem for a person', async () => {
    const problemsOf = async BaseFont =>
      (
        await repaired(
          () => ({ Type: 'Font', Subtype: 'Type1', BaseFont, Encoding: 'WinAnsiEncoding' }),
          show('41'),
          `weight-${BaseFont}`
        )
      ).result.problems.map(({ code }) => code);
    for (const name of ['Calibri-Light', 'Roboto-Medium', 'OpenSans-Light', 'Helvetica-Black'])
      assert.deepEqual(await problemsOf(name), ['font-weight'], name);
    assert.deepEqual(await problemsOf('TimesTen-Roman'), ['font-replaced']);
    for (const name of ['Calibri', 'Roboto-Regular', 'Helvetica-Bold', 'Times-Roman'])
      assert.deepEqual(await problemsOf(name), [], name);
  });

  test('ZapfDingbats keeps its check mark', async () => {
    const { font, result } = await repaired(
      () => ({ Type: 'Font', Subtype: 'Type1', BaseFont: 'ZapfDingbats' }),
      show('34'),
      'dingbats'
    );
    assert.deepEqual(result.problems, []);
    assert.equal(textsOf(font).textOf(0x34), '\u2714');
  });

  test('numbers of glyphs in a font nobody has, without texts, stay a problem', async () => {
    const found = await repaired(
      context => ({
        Type: 'Font',
        Subtype: 'Type0',
        BaseFont: 'Unknown',
        Encoding: 'Identity-H',
        DescendantFonts: [
          context.obj({ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'Unknown' })
        ]
      }),
      show('0024'),
      'no-way'
    );
    assert.ok(codesOf(found, 'problems').includes('font-not-embedded'));
  });
});

describe('simple TrueType fonts', () => {
  const simple =
    (bytes, more = {}, descriptor = {}) =>
    context => ({
      Type: 'Font',
      Subtype: 'TrueType',
      BaseFont: 'ABCDEF+Arial',
      FirstChar: 65,
      LastChar: 66,
      Widths: [667, 667],
      FontDescriptor: descriptorWith(context, bytes, descriptor),
      ...more
    });
  const withMapping = async (platform, encoding, codes) => {
    const program = await arimo('AB');
    program.setMappings([{ platform, encoding, map: new Map(codes) }]);
    return program.save();
  };

  test('a right font stays as it is', async () => {
    const bytes = await withMapping(3, 1, [
      [65, 1],
      [66, 2]
    ]);
    const found = await repaired(
      simple(bytes, { Encoding: 'WinAnsiEncoding' }),
      show('4142'),
      'right'
    );
    assert.deepEqual(found.result, { fixes: [], problems: [] });
    assert.deepEqual(programOf(found.font), bytes);
  });

  test('the program takes the width of the file, the file does not change', async () => {
    const bytes = await withMapping(3, 1, [
      [65, 1],
      [66, 2]
    ]);
    const found = await repaired(
      simple(bytes, { Encoding: 'WinAnsiEncoding', Widths: [700, 667] }),
      show('4142'),
      'width'
    );
    assert.deepEqual(found.result.fixes, [{ code: 'width-of-glyph', count: 1 }]);
    const program = new Sfnt(programOf(found.font));
    assert.ok(Math.abs(program.widthOf(1) - 700) <= 1);
    assert.equal(arrayIn(found.font, 'Widths').lookup(0).asNumber(), 700);
    assert.deepEqual(program.glyphs[1], new Sfnt(bytes).glyphs[1]);
  });

  test('one glyph with two widths becomes two glyphs', async () => {
    const bytes = await withMapping(3, 1, [
      [65, 1],
      [66, 1]
    ]);
    const { font } = await repaired(
      simple(bytes, { Encoding: 'WinAnsiEncoding', Widths: [667, 500] }),
      show('4142'),
      'two-widths'
    );
    const program = new Sfnt(programOf(font));
    const glyphs = [65, 66].map(code => program.mapping(3, 0).map.get(0xf000 + code));
    assert.notEqual(glyphs[0], glyphs[1]);
    assert.deepEqual(
      glyphs.map(glyph => Math.round(program.widthOf(glyph))),
      [667, 500]
    );
    assert.equal(program.outlineKey(glyphs[0]), program.outlineKey(glyphs[1]));
    assert.deepEqual(
      [65, 66].map(code => textsOf(font).textOf(code)),
      ['A', 'B']
    );
  });

  test('an encoding that does not fit the program goes, the letters stay', async () => {
    const bytes = await withMapping(1, 0, [
      [65, 1],
      [66, 2]
    ]);
    const { font, result } = await repaired(
      simple(bytes, { Encoding: 'WinAnsiEncoding' }, { Flags: 4 }),
      show('4142'),
      'encoding'
    );
    assert.ok(result.fixes.some(({ code }) => code === 'encoding-of-font'));
    assert.equal(font.has(name('Encoding')), false);
    assert.equal(numberIn(dictIn(font, 'FontDescriptor'), 'Flags') & 36, 4);
    const program = new Sfnt(programOf(font));
    assert.equal(program.mapping(3, 0).map.get(0xf041), 1);
    assert.equal(program.mapping(1, 0).map.get(66), 2);
    assert.equal(textsOf(font).textOf(65), 'A');
  });

  test('letters without any text are read by their shape', async () => {
    const program = await arimo('Rg');
    program.setMappings([
      {
        platform: 1,
        encoding: 0,
        map: new Map([
          [1, 1],
          [2, 2]
        ])
      }
    ]);
    const { font, result } = await repaired(
      simple(program.save(), { FirstChar: 1, LastChar: 2, Widths: [722, 556] }, { Flags: 4 }),
      show('0102'),
      'by-shape'
    );
    assert.equal(textsOf(font).textOf(1) + textsOf(font).textOf(2), 'Rg');
    assert.deepEqual(
      result.fixes.find(({ code }) => code === 'text-read-by-shape'),
      {
        code: 'text-read-by-shape',
        count: 2
      }
    );
  });

  test('a glyph nobody knows is said to be unknown, not guessed', async () => {
    const program = await arimo('Rg');
    program.setMappings([
      {
        platform: 1,
        encoding: 0,
        map: new Map([
          [1, 1],
          [2, 2]
        ])
      }
    ]);
    const { font, result } = await repaired(
      simple(
        program.save(),
        { BaseFont: 'ABCDEF+Mystery', FirstChar: 1, LastChar: 2, Widths: [722, 556] },
        { Flags: 4 }
      ),
      show('0102'),
      'unknown'
    );
    assert.equal(textsOf(font).textOf(1), '\ufffd');
    assert.deepEqual(result.problems, [
      { code: 'unknown-character', font: 'Mystery', count: 2, pages: [0] }
    ]);
  });
});

describe('fonts whose glyphs have names', () => {
  const small =
    (more = {}) =>
    context => {
      const { bytes, lengths } = smallType1();
      return {
        Type: 'Font',
        Subtype: 'Type1',
        BaseFont: 'ABCDEF+Small',
        FirstChar: 32,
        LastChar: 65,
        Widths: [278, ...new Array(32).fill(0), 640],
        Encoding: 'WinAnsiEncoding',
        FontDescriptor: descriptorWith(context, bytes, {
          key: 'FontFile',
          entries: lengths,
          FontName: 'ABCDEF+Small',
          CharSet: PDFString.of('/A/B')
        }),
        ...more
      };
    };

  test('Type 1: the width changes and the missing space comes in', async () => {
    const { font, result } = await repaired(small(), show('412041'), 'type1');
    assert.deepEqual(result.problems, []);
    const descriptor = dictIn(font, 'FontDescriptor');
    const program = new Type1(programOf(font, 'FontFile'));
    assert.deepEqual(program.names.sort(), ['.notdef', 'A', 'space']);
    assert.equal(program.widthOf(program.glyphOfName('A')), 640);
    assert.equal(program.widthOf(program.glyphOfName('space')), 278);
    assert.ok(program.isBlank(program.glyphOfName('space')));
    const names = descriptor.lookup(name('CharSet')).decodeText().split('/').filter(Boolean);
    assert.deepEqual(names.sort(), ['A', 'space']);
    const stream = streamIn(descriptor, 'FontFile');
    const lengths = [1, 2, 3].map(part => numberIn(stream.dict, `Length${part}`));
    assert.equal(
      lengths.reduce((a, b) => a + b),
      bytesOfStream(stream).length
    );
  });

  test('a code without a name gets one', async () => {
    const { font } = await repaired(
      small({ FirstChar: 1, Widths: [278, ...new Array(63).fill(0), 640] }),
      show('4101'),
      'notdef'
    );
    const differences = arrayIn(font.lookup(name('Encoding')), 'Differences');
    assert.equal(differences.lookup(0).asNumber(), 1);
    assert.notEqual(differences.lookup(1).decodeText(), '.notdef');
    assert.match(textsOf(font).textOf(1), /^\s$/);
  });

  test('CFF: a new width and a new glyph, and all other glyphs as before', async () => {
    const bytes = await fontProgram('Symbol');
    const before = new Cff(bytes);
    const program = new Cff(bytes);
    const alpha = program.glyphOfName('alpha');
    program.setWidth(alpha, 700);
    program.addGlyph({ width: 333, name: 'uni00A0' });
    const after = new Cff(program.save());
    assert.ok(Math.abs(after.widthOf(after.glyphOfName('alpha')) - 700) < 0.01);
    assert.equal(after.widthOf(after.glyphOfName('uni00A0')), 333);
    assert.equal(after.count, before.count + 1);
    assert.deepEqual(after.encoding.slice(33, 127), before.encoding.slice(33, 127));
    for (let glyph = 0; glyph < before.count; glyph += 1) {
      assert.equal(after.outlineKey(glyph), before.outlineKey(glyph));
      if (glyph !== alpha) assert.equal(after.widthOf(glyph), before.widthOf(glyph));
    }
  });
});

describe('composite fonts', () => {
  const composite =
    (bytes, { font = () => ({}), inner = {} } = {}) =>
    context => ({
      Type: 'Font',
      Subtype: 'Type0',
      BaseFont: 'ABCDEF+Arial',
      Encoding: 'Identity-H',
      DescendantFonts: [
        context.register(
          context.obj({
            Type: 'Font',
            Subtype: 'CIDFontType2',
            BaseFont: 'ABCDEF+Arial',
            CIDSystemInfo: {
              Registry: PDFString.of('Adobe'),
              Ordering: PDFString.of('Identity'),
              Supplement: 0
            },
            W: [1, [667, 667]],
            FontDescriptor: descriptorWith(context, bytes, { Flags: 4 }),
            ...inner
          })
        )
      ],
      ...font(context)
    });
  const innerOf = font => arrayIn(font, 'DescendantFonts').lookup(0);
  const texts = codes => context => ({
    ToUnicode: context.register(
      context.flateStream(writeTexts(new Map(codes), { allSpaces: [], sizeOf: () => 2 }))
    )
  });

  test('texts that say nothing are replaced, the others stay', async () => {
    const program = await arimo('AB');
    const { font } = await repaired(
      composite(program.save(), {
        font: texts([
          [1, 'x'],
          [2, '\0']
        ]),
        inner: { CIDToGIDMap: 'Identity' }
      }),
      show('00010002'),
      'texts'
    );
    assert.equal(textsOf(font).textOf(1), 'x');
    assert.equal(textsOf(font).textOf(2), '\ufffd');
  });

  test('a hyphen that nobody would hear is one, unless it only divides words', async () => {
    const program = await arimo('Sn-3');
    const says = async (hex, label) => {
      const { font } = await repaired(
        composite(program.save(), {
          font: texts([
            [1, 'S'],
            [2, 'n'],
            [3, '\u00ad'],
            [4, '3']
          ]),
          inner: { CIDToGIDMap: 'Identity' }
        }),
        show(hex),
        label
      );
      return textsOf(font).textOf(3);
    };
    assert.equal(await says('0001000300040003', 'typed'), '-');
    assert.equal(await says('0002000300010002', 'typed-name'), '-');
    // `n­n` in a line, and one at the end of it.
    assert.equal(await says('00020003000200020003', 'dividing'), '\u00ad');
  });

  test('the missing table of glyphs comes in', async () => {
    const program = await arimo('AB');
    const { font, result } = await repaired(
      composite(program.save(), {
        font: texts([
          [1, 'A'],
          [2, 'B']
        ])
      }),
      show('00010002'),
      'no-table'
    );
    assert.deepEqual(result, { fixes: [{ code: 'numbers-of-glyphs', count: 1 }], problems: [] });
    assert.equal(nameIn(innerOf(font), 'CIDToGIDMap'), 'Identity');
  });

  test('glyph number 0 and a number that does not exist get glyphs of their own', async () => {
    const program = await arimo('AB');
    program.glyphs[0] = new Uint8Array(0);
    program.changed.add('glyphs');
    const { font, result } = await repaired(
      composite(program.save(), {
        font: texts([[1, 'A']]),
        inner: { CIDToGIDMap: 'Identity', DW: 400 }
      }),
      show('000100000063'),
      'glyph-zero'
    );
    assert.deepEqual(result.problems, []);
    const map = readCharacterMap(bytesOfStream(streamIn(font, 'Encoding')));
    const table = bytesOfStream(streamIn(innerOf(font), 'CIDToGIDMap'));
    const saved = new Sfnt(programOf(innerOf(font)));
    assert.equal(map.cidOf(1), 1);
    for (const code of [0, 0x63]) {
      const cid = map.cidOf(code);
      assert.ok(cid > 0);
      const glyph = table[cid * 2] * 256 + table[cid * 2 + 1];
      assert.ok(glyph > 0 && glyph < saved.count);
      assert.ok(Math.abs(saved.widthOf(glyph) - 400) <= 1);
      assert.equal(textsOf(font).textOf(code), ' ');
    }
  });

  test('bullets of Wingdings become real characters', async () => {
    const program = await arimo('AB');
    const { font } = await repaired(
      composite(program.save(), {
        font: context => ({
          ...texts([
            [1, '\uf0a7'],
            [2, '\uf0fc']
          ])(context),
          BaseFont: 'ABCDEF+Wingdings-Regular'
        }),
        inner: { CIDToGIDMap: 'Identity' }
      }),
      show('00010002'),
      'wingdings'
    );
    assert.equal(textsOf(font).textOf(1) + textsOf(font).textOf(2), '\u25aa\u2713');
  });
});

describe('fonts that do not say what their codes mean', () => {
  const PANGRAM = 'Falsches Üben von Xylophonmusik quält jeden größeren Zwerg, Il+1379 BDGIKRT';
  const letters = [...new Set(PANGRAM.replaceAll(' ', ''))];
  const hexOf = (numbers, size) =>
    numbers.map(number => number.toString(16).padStart(size, '0')).join('');
  const readBack = (font, codes) => codes.map(code => textsOf(font).textOf(code)).join('');
  /** Null when the repair wrote no texts, because the file says them already. */
  const textsIn = (font, codes) => (font.has(name('ToUnicode')) ? readBack(font, codes) : null);
  const mapOf = (context, codes, texts) => {
    const lines = codes.map((code, index) => {
      const text = texts[index].charCodeAt(0).toString(16).padStart(4, '0');
      return `<${hexOf([code], 4)}> <${text}>`;
    });
    return context.register(
      context.flateStream(
        `1 begincodespacerange <0000> <ffff> endcodespacerange ${lines.length} beginbfchar ${lines.join(' ')} endbfchar`
      )
    );
  };

  /** A simple font whose codes only the usual encodings explain, or `entries` of the file. */
  async function simpleFont(text, codeOf, fontName, family = 'Arial', entries = {}) {
    const source = new Sfnt(await fontProgram(family));
    const wanted = [...text].map(letter => {
      const glyph = source.unicode.get(letter.codePointAt(0));
      return { glyph, width: source.widthOf(glyph) };
    });
    const program = source.subset(wanted);
    const codes = [...text].map(codeOf);
    const map = new Map(codes.map((code, index) => [code, index + 1]));
    program.setMappings([{ platform: 1, encoding: 0, map }]);
    const widths = new Array(256).fill(0);
    codes.forEach((code, index) => (widths[code] = wanted[index].width));
    const bytes = program.save();
    const found = await repaired(
      context => ({
        Type: 'Font',
        Subtype: 'TrueType',
        BaseFont: `ABCDEF+${fontName}`,
        FirstChar: 0,
        LastChar: 255,
        Widths: widths,
        FontDescriptor: descriptorWith(context, bytes, { Flags: 4 }),
        ...entries
      }),
      show(hexOf(codes, 2)),
      `silent-${fontName}-${text.length}`
    );
    return { ...found, codes, text: textsIn(found.font, codes) };
  }

  /** A composite font whose codes are numbers of glyphs. `numberOf` says which one a letter has. */
  async function compositeFont(
    text,
    numberOf,
    fontName,
    family = 'Arial',
    claims = null,
    drawnAs = {}
  ) {
    const source = new Sfnt(await fontProgram(family));
    const codes = [...text].map(numberOf);
    const wanted = Array.from({ length: Math.max(...codes) }, () => ({ glyph: null, width: 0 }));
    [...text].forEach((letter, index) => {
      const glyph = source.unicode.get((drawnAs[letter] ?? letter).codePointAt(0));
      wanted[codes[index] - 1] = { glyph, width: source.widthOf(glyph) };
    });
    const bytes = source.subset(wanted).save();
    const found = await repaired(
      context => ({
        Type: 'Font',
        Subtype: 'Type0',
        BaseFont: `ABCDEF+${fontName}`,
        Encoding: 'Identity-H',
        ...(claims && { ToUnicode: mapOf(context, codes, claims) }),
        DescendantFonts: [
          context.obj({
            Type: 'Font',
            Subtype: 'CIDFontType2',
            BaseFont: `ABCDEF+${fontName}`,
            CIDToGIDMap: 'Identity',
            W: [1, wanted.map(({ width }) => width)],
            FontDescriptor: descriptorWith(context, bytes, { Flags: 4 })
          })
        ]
      }),
      show(hexOf(codes, 4)),
      `silent-composite-${fontName}-${text.length}`
    );
    return { ...found, codes, text: textsIn(found.font, codes) };
  }

  test('reads two letters in one glyph that the file calls unknown, where outline and words agree', async () => {
    const readAs = async text => {
      const letters = [...new Set(text)];
      const numberOf = letter => letters.indexOf(letter) + 1;
      const claims = [...text].map(letter => (/[ﬁﬂ]/.test(letter) ? '\ufffd' : letter));
      const found = await compositeFont(text, numberOf, 'Arial', 'Arial', claims);
      return { text: found.text, problems: found.result.problems };
    };
    const good = await readAs('filﬁnden Fﬂäche');
    assert.equal(good.text, 'filfinden Ffläche');
    assert.deepEqual(good.problems, []);
    // No word has "fi" before "n" and before "ä".
    const odd = await readAs('filﬁnden Fﬁäche');
    assert.equal(odd.text, 'fil\ufffdnden F\ufffdäche');
    assert.deepEqual(
      odd.problems.map(({ code }) => code),
      ['unknown-character']
    );
    // Without the single letters there is nothing to compare it with.
    assert.equal((await readAs('Lﬁnden')).text, 'L\ufffdnden');
  });

  const macCode = letter =>
    ({ Ü: 0x86, ä: 0x8a, ö: 0x9a, ß: 0xa7 })[letter] ?? letter.charCodeAt(0);
  const byOrder = shift => letter => letter.charCodeAt(0) + shift;
  const usual = letters.filter(letter => letter <= '~').join('');

  for (const fontName of ['Arial', 'Mystery']) {
    test(`${fontName}: letters that look alike keep the character of their code`, async () => {
      const windows = await simpleFont(letters.join(''), letter => letter.charCodeAt(0), fontName);
      assert.equal(windows.text, letters.join(''));
      assert.deepEqual(windows.result.problems, []);
    });

    test(`${fontName}: umlauts of a Macintosh font are found by their outlines`, async () => {
      const { text, result } = await simpleFont(letters.join(''), macCode, fontName);
      assert.equal(text, letters.join(''));
      assert.deepEqual(result.problems, []);
    });

    test(`${fontName}: numbers of glyphs in the usual order become letters`, async () => {
      const { text, result } = await compositeFont(usual, byOrder(-29), fontName);
      assert.equal(text, usual);
      assert.deepEqual(result.problems, []);
    });
  }

  test('an order nobody knows counts when enough outlines speak for it', async () => {
    const { text, result } = await compositeFont(usual, byOrder(40), 'Mystery', 'Times New Roman');
    assert.equal(text, usual);
    assert.deepEqual(result.problems, []);
  });

  test('few letters are read, and a person has to look at them', async () => {
    const { text, result } = await compositeFont('Haken', byOrder(-29), 'Mystery');
    assert.equal(text, 'Haken');
    assert.deepEqual(result.problems, [
      { code: 'unsure-character', font: 'Mystery', pages: [0], count: 5 }
    ]);
  });

  test('without an order nothing is guessed', async () => {
    const mixed = letter => 1 + ((usual.indexOf(letter) * 17) % usual.length);
    const { text, result } = await compositeFont(usual.slice(0, 7), mixed, 'Mystery');
    assert.equal(text, '\ufffd'.repeat(7));
    assert.deepEqual(codesOf({ result }, 'problems'), ['unknown-character']);
  });

  test('many letters without an order are read by their design, and none is wrong', async () => {
    const mixed = letter => 1 + ((usual.indexOf(letter) * 17) % usual.length);
    const { text } = await compositeFont(usual, mixed, 'Mystery');
    const wrong = [...text].filter((each, at) => each !== '\ufffd' && each !== usual[at]);
    assert.deepEqual(wrong, []);
    assert.ok([...text].filter(each => each !== '\ufffd').length > usual.length * 0.8);
  });

  test('codes that are not letters do not become letters', async () => {
    const { text } = await simpleFont('Haken', letter => 33 + 'Haken'.indexOf(letter), 'Mystery');
    assert.equal(text, '\ufffd'.repeat(5));
  });

  test('a CFF font shows its outlines, and is read like the others', async () => {
    const source = new Sfnt(await fontProgram('Arial'));
    const signs = new Cff(await fontProgram('Symbol'));
    const greek = new Judge(new Sfnt(await fontProgram('DejaVu Sans')), 'αβγδλπωΣΩ');
    for (const [glyphName, text] of Object.entries({ alpha: 'α', lambda: 'λ', Sigma: 'Σ' })) {
      const shape = boxedShape(signs, signs.glyphOfName(glyphName));
      assert.equal(greek.ranking(shape)[0].text, text);
    }
    const number = value => [28, (value >> 8) & 255, value & 255];
    const codes = [...usual].map(letter => {
      const glyph = source.unicode.get(letter.charCodeAt(0));
      const width = source.widthOf(glyph);
      const code = signs.addGlyph({ width, name: `g${letter.charCodeAt(0) - 29}` });
      let at = { x: 0, y: 0 };
      const drawing = source.contoursOf(glyph).flatMap(contour =>
        contour.flatMap((point, index) => {
          const next = { x: Math.round(point.x / 2.048), y: Math.round(point.y / 2.048) };
          const step = [...number(next.x - at.x), ...number(next.y - at.y), index ? 5 : 21];
          at = next;
          return step;
        })
      );
      signs.charStrings[code] = Uint8Array.from([...drawing, 14]);
      signs.setWidth(code, width);
      return code;
    });
    const bytes = signs.save();
    const found = await repaired(
      context => ({
        Type: 'Font',
        Subtype: 'Type0',
        BaseFont: 'ABCDEF+Arial',
        Encoding: 'Identity-H',
        DescendantFonts: [
          context.obj({
            Type: 'Font',
            Subtype: 'CIDFontType0',
            BaseFont: 'ABCDEF+Arial',
            FontDescriptor: descriptorWith(context, bytes, {
              key: 'FontFile3',
              entries: { Subtype: 'CIDFontType0C' },
              Flags: 4
            }),
            W: codes.flatMap(code => [code, [signs.widthOf(code)]])
          })
        ]
      }),
      show(hexOf(codes, 4)),
      'silent-cff'
    );
    const text = readBack(found.font, codes);
    const wrong = [...text].filter((each, at) => each !== '\ufffd' && each !== usual[at]);
    assert.deepEqual(wrong, []);
    assert.ok([...text].filter(each => each !== '\ufffd').length > usual.length * 0.8, text);
  });

  test('pictures of Wingdings fonts have the character of their code', async () => {
    const pictures = async (codes, fontName) => {
      const list = [...'ABCDE'].slice(0, codes.length).join('');
      return (await simpleFont(list, letter => codes[list.indexOf(letter)], fontName)).text;
    };
    assert.equal(await pictures([0x6c, 0xa7, 0xfc, 0xe0, 0xfe], 'Wingdings-Regular'), '●▪✓→☑');
    assert.equal(await pictures([0x50, 0x52, 0xa3, 0x6a], 'Wingdings2'), '✓☑□①');
    assert.equal(await pictures([0x22, 0x7d, 0x81], 'Wingdings 3'), '→►▲');
    assert.equal(await pictures([0x61, 0x34], 'Webdings'), '✔►');
  });

  test('pictures without a code are read by their outlines, for a person to check', async () => {
    const { text, result } = await compositeFont(
      '✓●',
      letter => (letter === '●' ? 9 : 5),
      'Wingdings',
      'DejaVu Sans'
    );
    assert.equal(text, '✓●');
    assert.deepEqual(codesOf({ result }, 'problems'), ['unsure-character']);
  });

  /** The names a file gives its codes, whatever the font draws. */
  const naming = (codes, texts) => ({
    Encoding: {
      Type: 'Encoding',
      BaseEncoding: 'WinAnsiEncoding',
      Differences: codes.flatMap((code, index) => {
        const hex = texts[index].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');
        return [code, `uni${hex}`];
      })
    }
  });
  const upFrom = first => text => letter => first + text.indexOf(letter);
  const WORDS = 'HeizungabelrdktomSchwVB';
  const claimed = [...new Set(WORDS)].join('');
  const moved = [...claimed].map(letter => String.fromCharCode(letter.charCodeAt(0) + 3)).join('');
  const mixedUp = [...claimed].map((_, at) => claimed[(at * 5 + 3) % claimed.length]).join('');

  for (const fontName of ['Arial', 'Mystery']) {
    test(`${fontName}: names that belong to other letters give way to the outlines`, async () => {
      const codeOf = upFrom(48)(claimed);
      const codes = [...claimed].map(codeOf);
      const { text, result } = await simpleFont(
        claimed,
        codeOf,
        fontName,
        'Arial',
        naming(codes, moved)
      );
      assert.equal(text, claimed);
      assert.deepEqual(result.problems, []);
    });
  }

  test('mixed up names are never replaced by a guess, and a person has to look', async () => {
    const codeOf = upFrom(48)(claimed);
    const entries = naming([...claimed].map(codeOf), mixedUp);
    const { text, result } = await simpleFont(
      claimed.slice(0, 9),
      codeOf,
      'Mystery',
      'DejaVu Sans',
      entries
    );
    assert.equal(text ?? mixedUp.slice(0, 9), mixedUp.slice(0, 9));
    assert.deepEqual(codesOf({ result }, 'problems'), ['text-against-outline']);
  });

  test('a wrong list of texts stays, and a person has to look', async () => {
    const numberOf = upFrom(1)(claimed);
    const wrong = await compositeFont(claimed, numberOf, 'Mystery', 'Arial', mixedUp);
    assert.equal(wrong.text, mixedUp);
    assert.deepEqual(codesOf(wrong, 'problems'), ['text-against-outline']);
    const right = await compositeFont(claimed, numberOf, 'Mystery', 'Arial', claimed);
    assert.equal(right.text, claimed);
    assert.deepEqual(right.result.problems, []);
  });

  test('capitals in the place of small letters and pictures keep what the file says', async () => {
    const small = 'abdeghnrtmq';
    const capitals = small.toUpperCase();
    const codeOf = upFrom(97)(capitals);
    const entries = naming([...capitals].map(codeOf), small);
    const drawnCapitals = await simpleFont(capitals, codeOf, 'Mystery', 'Arial', entries);
    assert.equal(drawnCapitals.text ?? small, small);
    assert.deepEqual(drawnCapitals.result.problems, []);

    const pictures = '✓●■▲►◆☐☑';
    const pictureOf = upFrom(65)(pictures);
    const signs = await simpleFont(
      pictures,
      pictureOf,
      'Mystery',
      'DejaVu Sans',
      naming([...pictures].map(pictureOf), pictures)
    );
    assert.equal(signs.text ?? pictures, pictures);
    assert.deepEqual(signs.result.problems, []);
  });

  test('letters that look odd are read when the result is made of words', async () => {
    // A display font: many of its letters look more like other ones.
    const drawnAs = { e: 'ø', a: 'æ', n: 'æ', d: 'þ', s: 'æ', u: 'ø', k: 'þ', R: 'þ', f: '?' };
    const read = text => compositeFont(text, byOrder(40), 'Mystery', 'DejaVu Sans', null, drawnAs);
    const german = 'WillkommenimRathausderStadthierfindenSieunsereLeistungen';
    const { text } = await read(german);
    const wrong = [...text].filter((each, at) => each !== '\ufffd' && each !== german[at]);
    assert.deepEqual(wrong, []);
    assert.ok([...text].filter(each => each !== '\ufffd').length > german.length * 0.9, text);

    const senseless = [...german].sort(
      (a, b) => ((a.charCodeAt(0) * 7) % 13) - ((b.charCodeAt(0) * 7) % 13)
    );
    const nothing = await read(senseless.join(''));
    assert.equal(nothing.text, '\ufffd'.repeat(german.length));
    assert.ok(codesOf(nothing, 'problems').includes('unknown-character'));
  });

  test('one unknown sign is a problem in a word, and none as an ornament', async () => {
    const problemsOf = async (text, claims) => {
      // The space, and one number for each letter.
      const letters = [...new Set(text)];
      const codeOf = letter => letters.indexOf(letter) + 1;
      const { result } = await compositeFont(text, codeOf, 'Mystery', 'DejaVu Sans', claims);
      return codesOf({ result }, 'problems');
    };
    const long = 'Die Stadt informiert alle Menschen im Bezirk über neue Wege im Park';
    const ornament = `${long} ❦ ${long}`;
    assert.deepEqual(await problemsOf(ornament, ornament.replace('❦', '\ufffd')), []);
    const word = `${long} häufiger ${long}`;
    assert.deepEqual(await problemsOf(word, word.replaceAll('f', '\ufffd')), ['unknown-character']);
    const short = '❦ Park';
    assert.deepEqual(await problemsOf(short, short.replace('❦', '\ufffd')), ['unknown-character']);
  });

  test('a proven order of glyphs is trusted for umlauts and joined letters', async () => {
    const order = new Map(MAC_GLYPH_ORDER.map((each, at) => [textOfName(each), at]));
    const text = `${usual.replace(/[^A-Za-z]/g, '')}öüß`;
    const joined = '\ufb01\ufb02';
    const { text: read, result } = await compositeFont(
      text + joined,
      letter => order.get(letter.normalize('NFKC')) ?? order.get(letter),
      'Mystery',
      'DejaVu Sans'
    );
    assert.equal(read.normalize('NFKC'), `${text}fifl`);
    assert.deepEqual(result.problems, []);
  });

  test('a shift that fits the small letters says nothing about the capitals', async () => {
    const small = 'abcdefghijklmnopqrstuvwxyz';
    const capitals = 'ABDEFGHKLMNPRT';
    const { text, result } = await compositeFont(
      small + capitals,
      letter => letter.charCodeAt(0) + (small.includes(letter) ? 40 : 46),
      'Mystery',
      'Times New Roman'
    );
    assert.equal(text.slice(0, small.length), small);
    const wrong = [...text.slice(small.length)].filter(
      (each, at) => each !== '\ufffd' && each !== capitals[at]
    );
    assert.deepEqual(wrong, []);
    if (text.includes('\ufffd')) {
      assert.ok(codesOf({ result }, 'problems').includes('unknown-character'));
    }
  });
});

describe('fonts made of small drawings', () => {
  test('the drawing states the width of the file', async () => {
    const { font, result } = await repaired(
      context => ({
        Type: 'Font',
        Subtype: 'Type3',
        FontBBox: [0, 0, 750, 750],
        FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
        CharProcs: {
          bullet: context.register(context.flateStream('1000 0 0 0 750 750 d1 0 0 750 750 re f'))
        },
        Encoding: { Type: 'Encoding', Differences: [97, 'bullet'] },
        FirstChar: 97,
        LastChar: 97,
        Widths: [900],
        Resources: {}
      }),
      show('6162'),
      'type3'
    );
    assert.deepEqual(result.problems, []);
    const drawing = bytesOfStream(streamIn(dictIn(font, 'CharProcs'), 'bullet'));
    assert.match(Buffer.from(drawing).toString(), /^900 0 0 0 750 750 d1/);
  });
});

describe('which characters a file shows', () => {
  test('forms take the font of the page, and hidden text is told apart', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    const { context } = doc;
    const font = context.register(
      context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' })
    );
    const form = context.register(
      context.flateStream('BT (\\103) Tj ET', { Type: 'XObject', Subtype: 'Form' })
    );
    page.node.set(name('Resources'), context.obj({ Font: { F1: font }, XObject: { X1: form } }));
    const content = 'BT /F1 9 Tf (A) Tj 3 Tr [(B) 20 <44>] TJ ET q 0 Tr /X1 Do Q';
    page.node.set(name('Contents'), context.register(context.flateStream(content)));
    const { codes, visible, pages } = readFontUsage(doc).get(font.tag);
    assert.deepEqual([...codes].sort(), [65, 66, 67, 68]);
    assert.deepEqual([...visible].sort(), [65, 67]);
    assert.deepEqual([...pages], [0]);
  });
});

describe('text that a recognition put behind the picture of a page', () => {
  const GOOD =
    'Der Antrag auf Leistungen zur Teilhabe wird bei der zuständigen Stelle eingereicht. Bitte ' +
    'fügen Sie alle Unterlagen bei, die Ihre Angaben belegen, damit wir den Antrag schnell ' +
    'bearbeiten können. Fragen beantwortet das Amt gerne auch am Telefon oder nach Absprache.';
  const JUNK =
    'Dcr Äntr4g aul Lc1stungcn zvr Tcilh^be wtrd bc1 dcr zvst"nd1gcn Stcllc cingcrcicht B1ttc ' +
    'fvgcn S1c allc Vntcrlagcn bc1 dtc lhrc Ang4bcn bclcgcn dam1t wtr dcn Äntr4g schncll ' +
    'bcarbc1tcn k"nncn Fr4gcn bcantwortct d4s Ämt gcrnc avch 4m Tclcfon odcr n4ch Äbspr4chc';

  const hidden = (text, mode = 3) => {
    const hex = Buffer.from(text, 'latin1').toString('hex');
    return repaired(
      () => ({
        Type: 'Font',
        Subtype: 'Type1',
        BaseFont: 'Helvetica',
        Encoding: 'WinAnsiEncoding'
      }),
      `BT /F1 9 Tf ${mode} Tr 10 40 Td <${hex}> Tj ET`,
      `hidden-${mode}-${text.length}`
    );
  };

  test('a person has to look at it when many words are none', async () => {
    const { result } = await hidden(JUNK);
    const [problem] = result.problems.filter(({ code }) => code === 'badly-recognised');
    assert.deepEqual(problem.pages, [0]);
  });

  test('good text, and text that is drawn, is left alone', async () => {
    assert.ok(!codesOf(await hidden(GOOD), 'problems').includes('badly-recognised'));
    assert.ok(!codesOf(await hidden(JUNK, 0), 'problems').includes('badly-recognised'));
  });

  test('words are told from letters in a senseless order', () => {
    const mixed = GOOD.replace(/[a-z]/g, each => String.fromCharCode(219 - each.charCodeAt(0)));
    assert.ok(readsWell(GOOD) && !readsBadly(GOOD));
    assert.ok(readsWell('The form is sent to the office that is responsible for the applicant.'));
    assert.ok(readsBadly(mixed) && !readsWell(mixed));
    assert.ok(!readsWell('Amt') && !readsBadly('xqzk'), 'few letters say nothing');
    assert.equal(oddWordsOf(GOOD).share, 0);
    assert.ok(isBadlyRecognised(JUNK) && !isBadlyRecognised(JUNK.slice(0, 60)));
  });
});

test('names of glyphs say what they mean', () => {
  const meanings = {
    adieresis: 'ä',
    uni00E4: 'ä',
    f_f_i: 'ffi',
    fi: 'fi',
    'a.sc': 'a',
    u1F600: '😀',
    a20: '✔',
    registerserif: '®',
    g17: null,
    '.notdef': null,
    uniD800: null
  };
  for (const [glyphName, text] of Object.entries(meanings)) {
    assert.equal(textOfName(glyphName), text, glyphName);
  }
});
