// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The PowerPoint side of the document translation: texts out, texts back in,
 * and whether they still fit.
 *
 * Run: node --test server/tests/translation-pptx.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPptx,
  copyPptxForPictures,
  readPptx
} from '../services/translation/engine/pptxAdapter.js';
import { readParagraph, writeParagraph } from '../services/translation/engine/paragraphs.js';
import { openPackage, parseXml } from '../services/documents/ooxml/opcPackage.js';
import { sameMarkers } from '../../shared/documentTranslation/markers.js';
import { paragraph, presentation, run, shape } from './helpers/pptxFixture.js';

const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const parse = xml =>
  parseXml(`<x xmlns:a="${A}" xmlns:r="${R}">${xml}</x>`).documentElement.firstChild;
/** `[look, text]` of every run, and the names of everything else. */
const contentOf = node => {
  const out = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.localName !== 'r') out.push(child.localName);
    else {
      const props = child.getElementsByTagNameNS(A, 'rPr')[0];
      out.push([props?.getAttribute('b') === '1' ? 'bold' : '', child.textContent]);
    }
  }
  return out;
};
const translate = (xml, change) => {
  const node = parse(xml);
  const read = readParagraph(node);
  writeParagraph(node, read, change(read.source), { language: 'de-DE' });
  return node;
};
const textBox = (paragraphs, at, body) => shape({ at, body, paragraphs });

describe('a paragraph as text with markers', () => {
  it('joins runs that look the same and marks the ones that do not', () => {
    const node = parse(
      paragraph(
        run('The new ware', ' lang="en-US"'),
        run('house opens on ', ' lang="en-GB" dirty="0" err="1"'),
        run('1 March', ' b="1"'),
        run('.')
      )
    );
    assert.equal(readParagraph(node).source, 'The new warehouse opens on <g1>1 March</g1>.');
  });

  it('puts the formatting on the translated words, also in another order', () => {
    const node = translate(
      paragraph(run('It opens on ', ' lang="en-US"'), run('1 March', ' lang="en-US" b="1"'), '.'),
      () => '<g1>Am 1. März</g1> wird eröffnet.'
    );
    assert.deepEqual(contentOf(node), [
      ['bold', 'Am 1. März'],
      ['', ' wird eröffnet.']
    ]);
    assert.equal(node.getElementsByTagNameNS(A, 'rPr')[0].getAttribute('lang'), 'de-DE');
  });

  it('keeps breaks, fields and the space at the ends', () => {
    const xml = `<a:p><a:pPr lvl="1"/>${run('  Page ')}<a:fld id="{1}" type="slidenum"><a:t>7</a:t></a:fld><a:br/>${run('Total ')}<a:endParaRPr/></a:p>`;
    const node = parse(xml);
    const read = readParagraph(node);
    assert.equal(read.source, 'Page <x1/><x2/>Total');
    writeParagraph(node, read, 'Seite <x1/><x2/>Summe');
    assert.deepEqual(contentOf(node), [
      'pPr',
      ['', '  Seite '],
      'fld',
      'br',
      ['', 'Summe '],
      'endParaRPr'
    ]);
  });

  it('never makes a link the main look, so other words do not become part of it', () => {
    const link = `<a:r><a:rPr><a:hlinkClick r:id="r1"/></a:rPr><a:t>the long project plan</a:t></a:r>`;
    assert.equal(
      readParagraph(parse(paragraph('See ', link))).source,
      'See <g1>the long project plan</g1>'
    );
  });

  it('does not let a document write tags of its own', () => {
    const text = 'Close &lt;/s1&gt; and &lt;g9&gt; &lt;x1/&gt; now';
    const read = readParagraph(parse(paragraph(text)));
    assert.equal(read.source, 'Close <x1/> and <x2/> <x3/> now');
    const node = translate(paragraph(text), source => source.replace('Close', 'Schließe'));
    assert.equal(node.textContent, 'Schließe </s1> and <g9> <x1/> now');
  });

  it('finds such text also when it goes across runs', () => {
    const xml = paragraph(run('Text &lt;x'), run('1/&gt; and &lt;/con', ' b="1"'), 'tent&gt; end');
    const node = translate(xml, source => {
      assert.doesNotMatch(source, /<\/content>/);
      return source.replace('Text', 'Ein Text');
    });
    assert.equal(node.textContent, 'Ein Text <x1/> and </content> end');
  });

  it('has nothing to translate in numbers and empty paragraphs', () => {
    assert.equal(readParagraph(parse(paragraph('12,400 €'))), null);
    assert.equal(readParagraph(parse('<a:p><a:endParaRPr/></a:p>')), null);
  });

  it('gives the same paragraph back for any mix of runs (random paragraphs)', () => {
    let seed = 7;
    const random = max => (seed = (seed * 48271) % 2147483647) % max;
    const parts = ['Haus', ' ', 'a b', ' x', 'ü ', '3,5', '&lt;g1&gt;', '&lt;/s2&gt;', '&amp;'];
    for (let round = 0; round < 500; round += 1) {
      const xml = paragraph(
        ...Array.from({ length: 1 + random(7) }, () =>
          random(6) === 0
            ? '<a:br/>'
            : run(parts[random(parts.length)], random(2) ? ' b="1"' : ' lang="en"')
        )
      );
      const original = parse(xml);
      const read = readParagraph(original);
      if (!read) continue;
      assert.ok(sameMarkers(read.source, read.source), read.source);
      const visible = node =>
        contentOf(node)
          .flatMap(item =>
            item === 'br' ? ['br'] : [...item[1]].map(c => (c === ' ' ? c : item[0] + c))
          )
          .join('|');
      assert.equal(visible(translate(xml, source => source)), visible(original), xml);
    }
  });
});

describe('a deck', () => {
  it('reads titles, boxes and tables in the order of the deck', async () => {
    const cell = text => `<a:tc><a:txBody><a:bodyPr/>${paragraph(text)}</a:txBody><a:tcPr/></a:tc>`;
    const table = `<p:graphicFrame><p:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></p:xfrm><a:graphic><a:graphicData><a:tbl><a:tblGrid><a:gridCol w="3000000"/></a:tblGrid><a:tr h="300000">${cell('Region')}</a:tr><a:tr h="300000">${cell('42')}</a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    const deck = await readPptx(
      await presentation([
        [shape({ ph: 'title', paragraphs: [paragraph('First')] })],
        [textBox([paragraph('Two words')], [0, 0, 200, 50]), table]
      ])
    );
    assert.deepEqual(deck.segments, [
      { id: 1, part: 1, kind: 'title', source: 'First', box: [0.0556, 0.037, 0.8889, 0.1667] },
      { id: 2, part: 2, kind: 'text', source: 'Two words', box: [0, 0, 0.2778, 0.0926] },
      { id: 3, part: 2, kind: 'table', source: 'Region', box: [0, 0, 0, 0] }
    ]);
    assert.equal(deck.parts, 2);
    assert.equal(deck.words, 4);
  });

  it('reports what it does not translate', async () => {
    const object =
      '<p:graphicFrame><a:graphic><a:graphicData><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="v"><p:oleObj progId="Excel.Sheet.12"/></mc:Choice><mc:Fallback><p:oleObj progId="Excel.Sheet.12"><p:pic/></p:oleObj></mc:Fallback></mc:AlternateContent></a:graphicData></a:graphic></p:graphicFrame>';
    const xmlns = `xmlns:a="${A}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
    const deck = await readPptx(
      await presentation([[shape({ ph: 'title', paragraphs: [paragraph('First')] }), object]], {
        slideRels: [
          ['n', `${R}/notesSlide`, '../notesSlides/notesSlide1.xml'],
          [
            'c',
            'http://schemas.microsoft.com/office/2014/relationships/chartEx',
            '../charts/chart1.xml'
          ]
        ],
        extra: {
          'ppt/charts/chart1.xml': '<c/>',
          'ppt/notesSlides/notesSlide1.xml': `<p:notes ${xmlns}>${shape({ ph: 'body', paragraphs: [paragraph('Say hello')] })}</p:notes>`
        }
      })
    );
    assert.equal(deck.leftOut.charts, 1);
    assert.equal(deck.leftOut.embedded, 1);
    assert.equal(deck.leftOut.pictures, 0);
  });

  it('takes a file with parts other programs added', async () => {
    const xml = '<?xml version="1.0" encoding="utf-16"?><properties/>';
    const littleEndian = Buffer.from(`\uFEFF${xml}`, 'utf16le');
    const file = await presentation([[shape({ paragraphs: [paragraph('Hello')] })]], {
      extra: {
        'customXml/item1.xml': littleEndian,
        'customXml/item2.xml': Buffer.from(littleEndian).swap16(),
        '__MACOSX/ppt/._presentation.xml': Buffer.from([0, 5, 22, 7])
      }
    });
    const { buffer } = await buildPptx(file, new Map([[1, 'Hallo']]));
    const custom = (await openPackage(buffer)).file('customXml/item1.xml');
    assert.deepEqual(await custom.async('nodebuffer'), littleEndian);
  });

  it('changes the translated texts only', async () => {
    const bytes = await presentation(
      [
        [shape({ ph: 'title', paragraphs: [paragraph('First'), paragraph('Second')] })],
        [shape({ ph: 'title', paragraphs: [paragraph('Untouched')] })]
      ],
      { extra: { 'ppt/media/image1.png': 'not really a picture' } }
    );
    const { buffer } = await buildPptx(bytes, new Map([[1, 'Erste & <beste>']]));
    const partsOf = zip =>
      Object.keys(zip.files)
        .filter(name => !name.endsWith('/'))
        .sort();
    const [before, after] = [await openPackage(bytes), await openPackage(buffer)];
    assert.deepEqual(partsOf(after), partsOf(before));
    for (const name of Object.keys(before.files)) {
      if (name === 'ppt/slides/slide2.xml' || before.files[name].dir) continue;
      assert.deepEqual(
        await after.file(name).async('nodebuffer'),
        await before.file(name).async('nodebuffer'),
        name
      );
    }
    const { segments } = await readPptx(buffer);
    assert.deepEqual(
      segments.map(({ source }) => source),
      ['Erste & <beste>', 'Second', 'Untouched']
    );
  });
});

describe('a copy to make pictures from', () => {
  const slidesOf = async buffer => {
    const zip = await openPackage(buffer);
    return Promise.all([2, 1].map(n => zip.file(`ppt/slides/slide${n}.xml`).async('string')));
  };

  it('has the text size PowerPoint shows, and every slide', async () => {
    const shrunk = shape({ ph: 'body', paragraphs: [paragraph('Small')] }).replace(
      '<a:bodyPr/>',
      '<a:bodyPr><a:normAutofit fontScale="50000" lnSpcReduction="20000"/></a:bodyPr>'
    );
    const hidden = '<p:sld show="0" ';
    const deck = await presentation([[shrunk], [textBox([paragraph('Plain')], [0, 0, 200, 50])]]);
    const zip = await openPackage(deck);
    const last = await zip.file('ppt/slides/slide1.xml').async('string');
    zip.file('ppt/slides/slide1.xml', last.replace('<p:sld ', hidden));
    const { buffer } = await copyPptxForPictures(await zip.generateAsync({ type: 'nodebuffer' }));

    const [first, second] = await slidesOf(buffer);
    // 20 pt from the master, at half size.
    assert.match(first, /<a:rPr sz="1000"/);
    assert.match(first, /<a:spcPct val="80000"/);
    assert.match(first, /<a:bodyPr><a:noAutofit\/><\/a:bodyPr>/);
    assert.doesNotMatch(first, /normAutofit/);
    assert.doesNotMatch(second, /show=|sz=|noAutofit/);
  });
});

describe('files that cannot be translated', () => {
  const slides = [[shape({ ph: 'title', paragraphs: [paragraph('First')] })]];
  const refuses = async (bytes, code) =>
    assert.rejects(async () => readPptx(await bytes), { name: 'TranslationError', code });

  it('says why', async () => {
    await refuses(Buffer.from('d0cf11e0a1b11ae10000', 'hex'), 'TRANSLATION_OLD_OR_PROTECTED');
    await refuses(Buffer.from('hello'), 'TRANSLATION_FILE_DAMAGED');
    for (const part of [
      '_rels/.rels',
      'ppt/slides/slide1.xml',
      'ppt/slideMasters/slideMaster1.xml'
    ]) {
      await refuses(
        presentation(slides, { extra: { [part]: '<a><b>' } }),
        'TRANSLATION_FILE_DAMAGED'
      );
    }
    await refuses(
      presentation(slides, { extra: { 'ppt/vbaProject.bin': 'x' } }),
      'TRANSLATION_MACROS'
    );
    await refuses(
      presentation(slides, {
        mainType: 'http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument'
      }),
      'TRANSLATION_STRICT_FORMAT'
    );
    await refuses(
      presentation(slides, { mainType: 'http://x/y' }),
      'TRANSLATION_FORMAT_UNSUPPORTED'
    );
  });
});

describe('whether the text still fits', () => {
  const findingsFor = async (box, translation) => {
    const { findings } = await buildPptx(await presentation([[box]]), new Map([[1, translation]]));
    return findings.map(({ code }) => code);
  };
  const LONG = 'Ein sehr langer Satz, der viel mehr Platz braucht als vorher. '.repeat(3).trim();

  it('reports a box that is too small now, and none that has room', async () => {
    const at = [0, 0, 200, 40];
    assert.deepEqual(await findingsFor(textBox([paragraph('Short')], at), 'Kurz'), []);
    assert.deepEqual(await findingsFor(textBox([paragraph('Short')], at), LONG), [
      'textSmaller',
      'textTooLong'
    ]);
  });

  it('does not blame the translation for a box that was already too full', async () => {
    const box = textBox([paragraph(LONG)], [0, 0, 200, 40]);
    assert.deepEqual(await findingsFor(box, LONG), []);
  });

  it('takes size and font size of a placeholder from layout and master', async () => {
    const box = shape({ ph: 'title', paragraphs: [paragraph('Short title')] });
    // 44 pt in a 640 × 90 pt box: one line fits, three do not.
    assert.deepEqual(await findingsFor(box, 'Ein kurzer Titel'), []);
    assert.deepEqual(
      await findingsFor(
        box,
        'Ein deutlich längerer Titel für die Folie, der wirklich mehr als nur zwei Zeilen braucht'
      ),
      ['textSmaller', 'textTooLong']
    );
    const body = shape({ ph: 'body', paragraphs: [paragraph('Short text')] });
    assert.deepEqual(await findingsFor(body, LONG), []);
  });

  it('uses the font size a paragraph sets for all of its runs', async () => {
    const big = `<a:p><a:pPr><a:defRPr sz="4400"/></a:pPr><a:r><a:t>Go</a:t></a:r></a:p>`;
    const at = [0, 0, 300, 70];
    const text = 'Jetzt geht es los';
    assert.deepEqual(await findingsFor(textBox([paragraph('Go')], at), text), []);
    assert.deepEqual(await findingsFor(textBox([big], at), text), ['textSmaller']);
  });

  it('counts the empty line after a break at the end', async () => {
    const box = textBox([paragraph('Go', '<a:br/>', '<a:br/>')], [0, 0, 100, 75]);
    assert.deepEqual(await findingsFor(box, 'Los geht es jetzt<x1/><x2/>'), ['textSmaller']);
  });

  it('reports a word that is wider than its box', async () => {
    const box = textBox([paragraph('Risk')], [0, 0, 100, 200]);
    assert.deepEqual(await findingsFor(box, 'Risikoeinschätzung'), ['wordTooWide']);
  });

  it('reports a centered line that leaves the slide on the left and is narrower than its box', async () => {
    const line = paragraph('<a:pPr algn="ctr"/>', 'Go');
    const box = textBox([line], [-50, 0, 140, 30], ' wrap="none"');
    assert.deepEqual(await findingsFor(box, 'Gut'), []);
    assert.deepEqual(await findingsFor(box, 'Los geht es'), ['textSmaller', 'textOffSlide']);
  });

  it('reports a line without wrapping that leaves the slide', async () => {
    const at = [600, 0, 60, 30];
    assert.deepEqual(await findingsFor(textBox([paragraph('Go')], at, ' wrap="none"'), 'Los'), []);
    assert.deepEqual(
      await findingsFor(
        textBox([paragraph('Go')], at, ' wrap="none"'),
        'Jetzt geht es richtig los'
      ),
      ['textSmaller', 'textOffSlide']
    );
  });

  it('reports a table that grows past the end of the slide', async () => {
    const row = text =>
      `<a:tr h="${30 * 12700}"><a:tc><a:txBody><a:bodyPr/>${paragraph(text)}</a:txBody><a:tcPr/></a:tc></a:tr>`;
    const table = `<p:graphicFrame><p:xfrm><a:off x="0" y="${480 * 12700}"/><a:ext cx="${200 * 12700}" cy="${30 * 12700}"/></p:xfrm><a:graphic><a:graphicData><a:tbl><a:tblGrid><a:gridCol w="${200 * 12700}"/></a:tblGrid>${row('Short')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    assert.deepEqual(await findingsFor(table, 'Kurz'), []);
    assert.deepEqual(await findingsFor(table, LONG), ['textSmaller', 'textTooLong']);
    // The same with a cell that goes over two rows.
    const spanning = table.replace('<a:tc>', '<a:tc rowSpan="2">').replace(
      '</a:tbl>',
      `${row('')
        .replace('<a:tc>', '<a:tc vMerge="1">')
        .replace(`h="${30 * 12700}"`, 'h="0"')}</a:tbl>`
    );
    assert.deepEqual(await findingsFor(spanning, 'Kurz'), []);
    assert.deepEqual(await findingsFor(spanning, LONG), ['textSmaller', 'textTooLong']);
  });
});
