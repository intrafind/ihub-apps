// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Guards for decks as models write them: titles on templates whose title placeholders carry
 * an idx, text with escaped line breaks, a slide that is only a title, chart labels and colours.
 */
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'pptx-quality-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');
after(() => fsSync.rmSync(baseDir, { recursive: true, force: true }));

const { sanitizeSlides } = await import('../services/documents/pptx/buildPptx.js');
const { deckWarnings } = await import('../services/documents/pptx/deckChecks.js');
const { firstChromatic, sanitizeChart } = await import('../services/documents/pptx/charts.js');
const { editedTemplate, render, textsOf } = await import('./helpers/pptxTemplateFixtures.js');

describe('decks as models write them', () => {
  it('match the slide title to the layout by type, whatever idx the template gives it', async () => {
    // Some templates give their title placeholders an idx that links nothing.
    const template = await editedTemplate(async zip => {
      for (const file of Object.keys(zip.files).filter(f => /slideLayout\d+\.xml$/.test(f))) {
        const xml = await zip.file(file).async('string');
        zip.file(
          file,
          xml.replaceAll('<p:ph type="title"/>', '<p:ph type="title" idx="4294967295"/>')
        );
      }
    });
    const { slideXml } = await render(
      [{ title: 'Deck' }, { title: 'Seen', text: '- a' }],
      template
    );
    const title = /<p:sp>(?:(?!<\/p:sp>).)*?<p:ph type="title"[^>]*>/s.exec(slideXml[1])[0];
    assert.doesNotMatch(title, /idx=/);
    assert.ok(textsOf(slideXml[1]).includes('Seen'));
  });

  it('read a literal "\\n" in text as a line break', () => {
    const [slide] = sanitizeSlides([{ title: 'A', text: 'First\\n- second' }], {
      warnings: [],
      imageBytes: 0
    });
    assert.equal(slide.text, 'First\n- second');
  });

  it('build a content slide with nothing but its title as a section slide', () => {
    const warnings = [];
    const slides = sanitizeSlides([{ title: 'Deck' }, { layout: 'content', title: 'Part two' }], {
      warnings,
      imageBytes: 0
    });
    assert.equal(slides[1].kind, 'section');
    assert.deepEqual(warnings, []);
  });

  it('give one series one colour, never a grey when the theme has a colour', () => {
    assert.equal(firstChromatic(['58585A', 'AB0D19', '328F42']), 'AB0D19');
    assert.equal(firstChromatic(['777777', '888888']), '777777');
  });

  it('label pie and doughnut slices as percentages, whatever number format the model gives', async () => {
    const { zip } = await render([
      { title: 'Deck' },
      {
        title: 'Mix',
        chart: {
          type: 'doughnut',
          categories: ['A', 'B'],
          series: [{ name: 'Share', values: [41, 59] }],
          showValues: true,
          numberFormat: '0"%"'
        }
      }
    ]);
    const chart = Object.keys(zip.files).find(f => /charts\/chart\d+\.xml$/.test(f));
    const xml = await zip.file(chart).async('string');
    assert.match(xml, /formatCode="0%"/);
    assert.doesNotMatch(xml, /formatCode="0&quot;%&quot;"/);
  });

  it('draws metrics with one short sentence large, their text centred in the card', async () => {
    const cardHeight = xml => {
      const m = /name="Metric card \d+"[\s\S]*?<a:ext cx="\d+" cy="(\d+)"/.exec(xml);
      return Number(m[1]) / 914400;
    };
    const metrics = [
      { value: '0.6 s', label: 'First token' },
      { value: '3x', label: 'Faster search' }
    ];
    const { slideXml } = await render([
      { title: 'Deck', layout: 'title' },
      { title: 'Speed', metrics, text: 'Answers start before you finish reading the question.' },
      { title: 'Speed', metrics, text: 'Short.', cards: [{ title: 'a', text: 'b' }] }
    ]);
    assert.ok(cardHeight(slideXml[1]) > 2.5, `hero card ${cardHeight(slideXml[1])} in`);
    assert.match(slideXml[1], /anchor="ctr"><a:normAutofit\/>/);
    assert.ok(cardHeight(slideXml[2]) <= 1.6, `banded card ${cardHeight(slideXml[2])} in`);
  });

  it('report slides that leave most of their page empty, in a deck of some length', async () => {
    const thin = { title: 'We start in May', text: 'Two teams move first.' };
    const full = {
      title: 'Costs fall',
      cards: [
        { title: 'Rent', text: 'One floor less.' },
        { title: 'Energy', text: 'New windows.' }
      ]
    };
    const { warnings } = await render([{ title: 'Deck' }, thin, full, { ...full, title: 'More' }]);
    assert.equal(warnings.filter(w => /^Slide 2 leaves most of the page empty/.test(w)).length, 1);
    const short = await render([{ title: 'Deck' }, thin]);
    assert.ok(!short.warnings.some(w => /page empty/.test(w)));
  });

  it('divide a slide into rows, each with its own columns', async () => {
    const { slideXml, warnings } = await render([
      { title: 'Deck' },
      {
        title: 'The library opens in 2027',
        rows: [
          {
            cards: [
              { title: 'Reading room', text: 'Open until ten.', tone: 'green' },
              { title: 'Workshop', text: 'Tools to borrow.', tone: 'dark' }
            ]
          },
          { callout: { title: 'Decision', text: 'Approve the plan in March.', tone: 'dark' } }
        ]
      }
    ]);
    assert.deepEqual(warnings, []);
    const top = text => {
      const shape = slideXml[1].split('<p:sp>').find(part => part.includes(text));
      return Number(/<a:off x="\d+" y="(\d+)"/.exec(shape)[1]);
    };
    assert.equal(top('Reading room'), top('Workshop'));
    assert.ok(top('Decision') > top('Reading room'));
  });

  it('draw a solid colour of the canvas in the colour, not in its text colour', async () => {
    const { slideXml } = await render([
      { title: 'Deck' },
      {
        title: 'Canvas',
        shapes: ['blue-solid', 'blue', 'blue-light'].map((fill, i) => ({
          type: 'rect',
          fill,
          x: i * 30,
          y: 10,
          w: 20,
          h: 20
        }))
      }
    ]);
    const fills = [
      ...slideXml[1].matchAll(/<\/a:prstGeom><a:solidFill><a:srgbClr val="(\w+)"/g)
    ].map(m => m[1]);
    assert.equal(fills.length, 3);
    assert.ok(!fills.includes('FFFFFF'));
    assert.notEqual(fills[1], fills[2]);
  });

  it('count rows as more than bullet text', () => {
    const row = { columns: [{ cards: [{ title: 'x' }] }] };
    const slides = ['One', 'Two', 'Three', 'Four'].map(title => ({
      kind: 'content',
      title,
      text: 'A lead sentence.',
      rows: [row]
    }));
    assert.deepEqual(deckWarnings(slides), []);
  });

  it('keep the heading of a slide of text as its first line', async () => {
    const { slideXml } = await render([
      { title: 'Deck' },
      { title: 'T', heading: 'Above the list', text: '- a\n- b' },
      { title: 'U', heading: 'Above the cards', cards: [{ title: 'x' }] }
    ]);
    assert.doesNotMatch(slideXml[1], /name="Heading"/);
    assert.match(slideXml[1], /Above the list/);
    assert.match(slideXml[2], /name="Heading"/);
  });

  it('say when a chart cannot highlight what the model named', () => {
    const chart = (extra, count = 1) => {
      const warnings = [];
      const result = sanitizeChart(
        {
          categories: ['Q1', 'Q2'],
          series: Array.from({ length: count }, () => ({ name: 'A', values: [1, 2] })),
          ...extra
        },
        warnings
      );
      return { highlight: result.highlight, warnings: warnings.length };
    };
    assert.deepEqual(chart({ highlight: 'Q2' }), { highlight: [1], warnings: 0 });
    assert.deepEqual(chart({}), { highlight: [], warnings: 0 });
    assert.deepEqual(chart({ highlight: 'Q9' }), { highlight: [], warnings: 1 });
    assert.deepEqual(chart({ highlight: 'Q2', type: 'area' }), { highlight: [], warnings: 1 });
    assert.deepEqual(chart({ highlight: 'Q2' }, 2), { highlight: [], warnings: 1 });
  });

  it('never give a row a negative height, with cards under the rows', async () => {
    const cards = Array.from({ length: 6 }, () => ({ title: 'Card', text: 'word '.repeat(60) }));
    const { slideXml } = await render([
      { title: 'Deck' },
      { title: 'Full', rows: [{ cards }, { cards }, { cards }], cards }
    ]);
    assert.doesNotMatch(slideXml[1], /c[xy]="-/);
  });
});
