// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** The texts of a deck that stand beside its slides: notes, charts and SmartArt; and smaller text. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { buildPptx, readPptx } from '../services/translation/engine/pptxAdapter.js';
import { openPackage } from '../services/documents/ooxml/opcPackage.js';
import { paragraph, presentation, run, shape } from './helpers/pptxFixture.js';

const JSZip = createRequire(import.meta.url)('jszip');
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const MS = 'http://schemas.microsoft.com/office/2007/relationships';
const SHEET = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';

const relsXml = (...list) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list
    .map(
      ([id, type, target, mode = '']) =>
        `<Relationship Id="${id}" Type="${type}" Target="${target}"${mode}/>`
    )
    .join('')}</Relationships>`;

const partOf = async (bytes, name) => (await openPackage(bytes)).file(name).async('string');

/** Translate by a dictionary; a text it does not know stays. */
async function translate(bytes, words, options) {
  const { segments, leftOut } = await readPptx(bytes);
  const known = segments.filter(({ source }) => words[source]);
  const map = new Map(known.map(({ id, source }) => [id, words[source]]));
  return { segments, leftOut, ...(await buildPptx(bytes, map, options)) };
}
const sourcesOf = ({ segments }) => segments.map(({ source }) => source);

describe('speaker notes', () => {
  const notes = `<p:notes ${A} xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree>${[
    shape({ ph: 'sldImg', paragraphs: [] }),
    shape({ ph: 'body', paragraphs: [paragraph('Smile'), paragraph('Speak slowly')] }),
    shape({ ph: 'hdr', paragraphs: [paragraph('Company meeting')] })
  ].join('')}</p:spTree></p:cSld></p:notes>`;
  const deck = slides =>
    presentation(slides, {
      slideRels: [['n', `${R}/notesSlide`, '../notesSlides/notesSlide1.xml']],
      extra: { 'ppt/notesSlides/notesSlide1.xml': notes }
    });

  it('translates the notes and not what else stands on their page', async () => {
    const result = await translate(await deck([[]]), { Smile: 'Lächeln' });
    assert.deepEqual(sourcesOf(result), ['Smile', 'Speak slowly']);
    assert.equal(result.segments[0].kind, 'notes');
    const xml = await partOf(result.buffer, 'ppt/notesSlides/notesSlide1.xml');
    assert.match(xml, />Lächeln</);
    assert.match(xml, />Speak slowly</);
  });

  it('reads a file that two slides share only once', async () => {
    const result = await translate(await deck([[], []]), {});
    assert.deepEqual(sourcesOf(result), ['Smile', 'Speak slowly']);
  });
});

/** An Excel file: the first row shared strings, the rest inline ones. */
function workbook({ table = false, formula = '', names = ['Region', 'Last year', 'Plan'] } = {}) {
  const zip = new JSZip();
  zip.file('_rels/.rels', relsXml(['w', `${R}/officeDocument`, 'xl/workbook.xml']));
  zip.file(
    'xl/workbook.xml',
    `<workbook xmlns="${SHEET}" xmlns:r="${R}"><sheets><sheet name="My Data" sheetId="1" r:id="s"/></sheets></workbook>`
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    relsXml(
      ['s', `${R}/worksheet`, 'worksheets/sheet1.xml'],
      ['t', `${R}/sharedStrings`, 'sharedStrings.xml']
    )
  );
  const header = ['Region', 'Last year', 'Plan'];
  zip.file(
    'xl/sharedStrings.xml',
    `<sst xmlns="${SHEET}">${header.map(text => `<si><t>${text}</t></si>`).join('')}</sst>`
  );
  const row = (n, label) =>
    `<row r="${n}"><c r="A${n}" t="inlineStr"><is><t>${label}</t></is></c><c r="B${n}">${formula}<v>1</v></c></row>`;
  zip.file(
    'xl/worksheets/sheet1.xml',
    `<worksheet xmlns="${SHEET}"><sheetData><row r="1">${['A', 'B', 'C']
      .map((column, i) => `<c r="${column}1" s="3" t="s"><v>${i}</v></c>`)
      .join('')}</row>${row(2, 'North')}${row(3, 'South')}</sheetData></worksheet>`
  );
  if (table) {
    zip.file(
      'xl/worksheets/_rels/sheet1.xml.rels',
      relsXml(['t', `${R}/table`, '../tables/table1.xml'])
    );
    zip.file(
      'xl/tables/table1.xml',
      `<table xmlns="${SHEET}" ref="A1:C3"><tableColumns count="3">${names
        .map((name, i) => `<tableColumn id="${i + 1}" name="${name}"/>`)
        .join('')}</tableColumns></table>`
    );
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

const CHART = 'ppt/charts/chart1.xml';
const BOOK = 'ppt/embeddings/book.xlsx';

function chartDeck(
  book,
  { external = false, link = true, inside = '', name = 'Last year', slides = [[]] } = {}
) {
  const cache = (formula, ...values) =>
    `<c:strRef><c:f>${formula}</c:f><c:strCache>${values
      .map((value, i) => `<c:pt idx="${i}"><c:v>${value}</c:v></c:pt>`)
      .join('')}</c:strCache></c:strRef>`;
  const chart = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ${A} xmlns:r="${R}">${inside}<c:chart><c:title><c:tx><c:rich>${paragraph('Revenue')}</c:rich></c:tx></c:title><c:ser><c:tx>${cache("'My Data'!$B$1", name)}</c:tx><c:cat>${cache("'My Data'!$A$2:$A$3", 'North', 'South')}</c:cat></c:ser><c:ser><c:tx>${cache("'My Data'!$C$1", 'Plan')}</c:tx><c:cat>${cache("'My Data'!$A$2:$A$3", 'North', 'South')}</c:cat></c:ser></c:chart>${link ? '<c:externalData r:id="b"/>' : ''}</c:chartSpace>`;
  const target = external
    ? ['b', `${R}/oleObject`, 'file:///C:/book.xlsx', ' TargetMode="External"']
    : ['b', `${R}/package`, '../embeddings/book.xlsx'];
  return presentation(slides, {
    slideRels: [['c', `${R}/chart`, '../charts/chart1.xml']],
    extra: {
      [CHART]: chart,
      'ppt/charts/_rels/chart1.xml.rels': relsXml(...(link ? [target] : [])),
      ...(book ? { [BOOK]: book } : {})
    }
  });
}

const WORDS = {
  Revenue: 'Umsatz',
  'Last year': 'Vorjahr',
  Plan: 'Planung',
  North: 'Norden',
  South: 'Süden'
};
const bookOf = async bytes => (await openPackage(bytes)).file(BOOK).async('nodebuffer');

describe('charts', () => {
  it('changes names in the chart, its Excel file and the table there', async () => {
    const deck = await chartDeck(await workbook({ table: true }));
    const result = await translate(deck, WORDS);
    assert.deepEqual(sourcesOf(result), ['Revenue', 'Last year', 'North', 'South', 'Plan']);
    assert.equal(result.leftOut.charts, 0);
    assert.deepEqual(result.findings, []);

    const chart = await partOf(result.buffer, CHART);
    assert.equal(chart.match(/<c:v>Norden<\/c:v>/g).length, 2);
    assert.doesNotMatch(chart, /North|South|Last year|Revenue/);

    const book = await bookOf(result.buffer);
    const sheet = await partOf(book, 'xl/worksheets/sheet1.xml');
    assert.match(
      sheet,
      /<c r="B1" s="3" t="inlineStr"><is><t xml:space="preserve">Vorjahr<\/t><\/is><\/c>/
    );
    assert.match(sheet, /<c r="A2" t="inlineStr"><is><t xml:space="preserve">Norden</);
    assert.match(sheet, /<c r="B2"><v>1<\/v><\/c>/);
    assert.match(await partOf(book, 'xl/tables/table1.xml'), /name="Region".*name="Vorjahr"/);
  });

  it('keeps a name in both places when the table would have it twice', async () => {
    const deck = await chartDeck(await workbook({ table: true }));
    const result = await translate(deck, { ...WORDS, Plan: 'region' });
    const plan = result.segments.find(({ source }) => source === 'Plan');
    assert.deepEqual(result.findings, [{ code: 'untranslated', slide: 1, id: plan.id }]);
    assert.match(await partOf(result.buffer, CHART), /<c:v>Plan<\/c:v>/);
    const book = await bookOf(result.buffer);
    assert.match(await partOf(book, 'xl/tables/table1.xml'), /name="Plan"/);
  });

  it('changes a chart without an Excel file on its own', async () => {
    const result = await translate(await chartDeck(null, { link: false }), WORDS);
    assert.equal(result.leftOut.charts, 0);
    assert.match(await partOf(result.buffer, CHART), /<c:v>Vorjahr<\/c:v>/);
  });

  it('keeps the names of both charts in an Excel file that two share', async () => {
    const zip = await JSZip.loadAsync(await chartDeck(await workbook()));
    const chart = await zip.file(CHART).async('string');
    const [first, second] = chart.match(/<c:ser>.*?<\/c:ser>/g);
    const slideRels = 'ppt/slides/_rels/slide1.xml.rels';
    const rels = await zip.file(slideRels).async('string');
    zip.file(CHART, chart.replace(second, ''));
    zip.file('ppt/charts/chart2.xml', chart.replace(first, ''));
    zip.file(
      'ppt/charts/_rels/chart2.xml.rels',
      await zip.file('ppt/charts/_rels/chart1.xml.rels').async('string')
    );
    zip.file(
      slideRels,
      rels.replace(
        '</Relationships>',
        `<Relationship Id="c2" Type="${R}/chart" Target="../charts/chart2.xml"/></Relationships>`
      )
    );
    const result = await translate(await zip.generateAsync({ type: 'nodebuffer' }), WORDS);
    const sheet = await partOf(await bookOf(result.buffer), 'xl/worksheets/sheet1.xml');
    assert.match(sheet, />Vorjahr<.*>Planung</);
  });

  it('changes a table column that charts on two slides show', async () => {
    const book = await workbook({ table: true });
    const zip = await JSZip.loadAsync(await chartDeck(book, { slides: [[], []] }));
    const copy = async (from, to, change = text => text) =>
      zip.file(to, change(await zip.file(from).async('string')));
    await copy(CHART, 'ppt/charts/chart2.xml', text => text.replace('Revenue', 'Costs'));
    await copy('ppt/charts/_rels/chart1.xml.rels', 'ppt/charts/_rels/chart2.xml.rels');
    const slideRels = 'ppt/slides/_rels/slide2.xml.rels';
    await copy(slideRels, slideRels, text => text.replace('chart1.xml', 'chart2.xml'));

    const result = await translate(await zip.generateAsync({ type: 'nodebuffer' }), {
      ...WORDS,
      Costs: 'Kosten'
    });
    assert.deepEqual(result.findings, []);
    const charts = { Umsatz: CHART, Kosten: 'ppt/charts/chart2.xml' };
    for (const [title, part] of Object.entries(charts)) {
      const chart = await partOf(result.buffer, part);
      assert.match(chart, new RegExp(`${title}.*Vorjahr.*Norden.*Planung`));
      assert.doesNotMatch(chart, /Last year|North|Plan</);
    }
  });

  it('translates the name of a series that was typed, not taken from a cell', async () => {
    const inside = '<c:ser><c:tx><c:v>Forecast</c:v></c:tx></c:ser>';
    const result = await translate(await chartDeck(null, { link: false, inside }), {
      Forecast: 'Prognose'
    });
    assert.match(await partOf(result.buffer, CHART), /<c:tx><c:v>Prognose<\/c:v>/);
  });

  const unsafe = {
    'is linked': [null, { external: true }],
    'cannot be read': [Buffer.from('not a file')],
    'has formulas': [workbook({ formula: '<f>SUM(B3)</f>' })],
    'has another text': [workbook(), { name: 'Previous year' }],
    'has a table with other names': [workbook({ table: true, names: ['Region', 'Old', 'Plan'] })],
    'feeds a pivot table': [workbook(), { inside: '<c:pivotSource/>' }]
  };
  for (const [reason, [book, options]] of Object.entries(unsafe)) {
    it(`leaves the names and says so when the Excel file ${reason}`, async () => {
      const deck = await chartDeck(await book, options);
      const result = await translate(deck, WORDS);
      assert.deepEqual(sourcesOf(result), ['Revenue']);
      assert.equal(result.leftOut.charts, 1);
      const chart = await partOf(result.buffer, CHART);
      assert.match(chart, />Umsatz</);
      assert.match(chart, /<c:v>North<\/c:v>/);
    });
  }
});

describe('SmartArt', () => {
  const NAMES = `${A} xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram"`;
  const DATA = 'ppt/diagrams/data1.xml';
  const DRAWING = 'ppt/diagrams/drawing1.xml';
  const deck = (texts, drawn, { drawing = true } = {}) =>
    presentation([[]], {
      slideRels: [
        ['d', `${R}/diagramData`, '../diagrams/data1.xml'],
        ...(drawing ? [['w', `${MS}/diagramDrawing`, '../diagrams/drawing1.xml']] : [])
      ],
      extra: {
        [DATA]: `<dgm:dataModel ${NAMES}><dgm:ptLst>${texts
          .map(text => `<dgm:pt><dgm:t><a:bodyPr/>${paragraph(text)}</dgm:t></dgm:pt>`)
          .join('')}</dgm:ptLst><dsp:dataModelExt relId="w"/></dgm:dataModel>`,
        [DRAWING]: `<dsp:drawing ${NAMES}><dsp:spTree>${drawn
          .map(
            text =>
              `<dsp:sp><dsp:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="508000"/></a:xfrm></dsp:spPr><dsp:txBody><a:bodyPr/>${paragraph(run(text, ' sz="1600"'))}</dsp:txBody></dsp:sp>`
          )
          .join('')}</dsp:spTree></dsp:drawing>`
      }
    });

  it('changes the data and the drawing', async () => {
    const result = await translate(await deck(['Plan', 'Build'], ['Plan', 'Build']), {
      Plan: 'Planen',
      Build: 'Bauen'
    });
    assert.deepEqual(sourcesOf(result), ['Plan', 'Build']);
    for (const name of [DATA, DRAWING]) {
      const xml = await partOf(result.buffer, name);
      assert.match(xml, />Planen<.*>Bauen</s);
      assert.doesNotMatch(xml, />Plan<|>Build</);
    }
  });

  it('makes only the drawn box smaller that is too full, and names its text', async () => {
    const result = await translate(await deck(['Plan', 'Build it'], ['Plan', 'Build it']), {
      Plan: 'Planen',
      'Build it': 'Gut aufbauen, dann testen'
    });
    const build = result.segments[1];
    assert.deepEqual(
      result.findings.map(({ code, id }) => [code, id]),
      [['textSmaller', build.id]]
    );
    const xml = await partOf(result.buffer, DRAWING);
    assert.match(xml, /sz="1600"[^>]*\/?>.*Planen/s);
    assert.match(xml, /sz="1[345]\d\d".*aufbauen/s);
    assert.doesNotMatch(await partOf(result.buffer, DATA), /sz=/);
  });

  it('leaves a diagram whose drawing shows other texts, or is missing', async () => {
    for (const bytes of [
      await deck(['Plan'], ['Plan', 'More']),
      await deck(['Plan'], ['Plan'], { drawing: false })
    ]) {
      const result = await translate(bytes, { Plan: 'Planen' });
      assert.deepEqual(result.segments, []);
      assert.equal(result.leftOut.diagrams, 1);
    }
  });
});

describe('smaller text', () => {
  const LONG = 'Ein Satz, der viel länger ist als das, was vorher hier stand und Platz hatte';
  const sizesOf = async (props, at, source = 'Short', text = LONG) => {
    const box = shape({ at, paragraphs: [paragraph(run(source, props))] });
    const { buffer, findings } = await translate(await presentation([[box]]), { [source]: text });
    const xml = await partOf(buffer, 'ppt/slides/slide1.xml');
    return { sizes: [...xml.matchAll(/ sz="(\d+)"/g)].map(match => Number(match[1])), findings };
  };

  it('keeps the size of a text that fits', async () => {
    const { sizes, findings } = await sizesOf('', [40, 40, 600, 200]);
    assert.deepEqual(sizes, []);
    assert.deepEqual(findings, []);
  });

  it('writes a real font size, as large as fits', async () => {
    const { sizes, findings } = await sizesOf(' sz="2000"', [40, 40, 330, 58]);
    assert.deepEqual(
      findings.map(({ code }) => code),
      ['textSmaller']
    );
    assert.equal(sizes[0] / 20, findings[0].percent);
    assert.ok(sizes[0] >= 1600 && sizes[0] < 2000, String(sizes));
  });

  it('makes the larger text smaller when a paragraph starts with a small one', async () => {
    const box = shape({
      at: [40, 40, 330, 58],
      paragraphs: [
        `<a:p>${run('A ', ' sz="900"')}${run('Short', ' sz="2000"')}<a:endParaRPr sz="900"/></a:p>`
      ]
    });
    const deck = await presentation([[box]]);
    const [{ source }] = (await readPptx(deck)).segments;
    const { buffer, findings } = await translate(deck, { [source]: source.replace('Short', LONG) });
    const xml = await partOf(buffer, 'ppt/slides/slide1.xml');
    const sizes = [...xml.matchAll(/ sz="(\d+)"/g)].map(match => Number(match[1]));
    assert.equal(findings[0].code, 'textSmaller');
    assert.equal(sizes[0], 900);
    assert.ok(sizes[1] >= 1600 && sizes[1] < 2000, String(sizes));
    assert.equal(sizes[2], 900);
  });

  it('stops at 80 percent, and at 10 points', async () => {
    const large = await sizesOf(' sz="1900"', [40, 40, 100, 30]);
    assert.equal(large.sizes[0], 1550);
    assert.deepEqual(
      large.findings.map(({ code }) => code),
      ['textSmaller', 'textTooLong']
    );
    assert.equal((await sizesOf(' sz="1100"', [40, 40, 60, 20])).sizes[0], 1000);
    const small = await sizesOf(' sz="900"', [40, 40, 60, 20]);
    assert.equal(small.sizes[0], 900);
    assert.deepEqual(
      small.findings.map(({ code }) => code),
      ['textTooLong']
    );
  });
});

it('sets the language of a text that has no properties of its own', async () => {
  const box = shape({ paragraphs: ['<a:p><a:r><a:t>Hello</a:t></a:r></a:p>'] });
  const { buffer } = await translate(
    await presentation([[box]]),
    { Hello: 'Hallo' },
    { language: 'de-DE' }
  );
  assert.match(
    await partOf(buffer, 'ppt/slides/slide1.xml'),
    /<a:r><a:rPr lang="de-DE"\/><a:t>Hallo</
  );
});
