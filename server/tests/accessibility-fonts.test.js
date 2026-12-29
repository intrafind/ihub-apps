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
import { Type1 } from '../services/documents/accessibility/engine/fonts/type1.js';
import { textOfName } from '../services/documents/accessibility/engine/fonts/glyphNames.js';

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
