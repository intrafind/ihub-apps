// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The structured elements of a generated slide (cards, steps, callouts, a split
 * bar, a source line), the warnings for slide content the tool cannot use, the
 * smallest size of a slide title, and how a layout with a subtitle line under
 * its title is classified.
 *
 * Run: node --test server/tests/pptx-slide-elements.test.js
 */
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-slide-elements-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');
after(() => fsSync.rmSync(baseDir, { recursive: true, force: true }));

const { sanitizeSlides, ELEMENT_LIMITS, MIN_TITLE_SCALE } =
  await import('../services/documents/pptx/buildPptx.js');
const {
  analyzePowerpointTemplate,
  chooseLayouts,
  contentPlaceholders,
  layoutKind,
  loadPresentationTemplate,
  subtitleLine
} = await import('../services/documents/pptx/pptxTemplate.js');
const { toneStyles } = await import('../services/documents/pptx/pptxShapes.js');
const { contrast } = await import('../services/documents/pptx/pptxXml.js');
const { INCH, render, shape, templateWith, textsOf } =
  await import('./helpers/pptxTemplateFixtures.js');

/** The shapes of a slide by name prefix, with their position, size and fill. */
function boxes(xml, prefix) {
  const out = [];
  const pattern = new RegExp(
    `<p:cNvPr id="\\d+" name="(${prefix} \\d+)"/>[^]*?<a:off x="(\\d+)" y="(\\d+)"/><a:ext cx="(\\d+)" cy="(\\d+)"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>(?:<a:solidFill><a:srgbClr val="([0-9A-F]{6})"/>)?`,
    'g'
  );
  for (const m of xml.matchAll(pattern)) {
    out.push({ name: m[1], x: +m[2], y: +m[3], cx: +m[4], cy: +m[5], fill: m[6] });
  }
  return out;
}

const COLOURS = {
  dk1: '000000',
  lt1: 'FFFFFF',
  dk2: '58585A',
  lt2: 'FFFFFF',
  accent1: '58585A',
  accent2: 'AB0D19'
};

// --- Layout classification ---------------------------------------------------------

describe('a layout with a subtitle line under its title', () => {
  // "Title, Subtitle and Content": a thin body placeholder between the title and the content.
  const STRIP = shape(40, 'Text Placeholder 4', 'type="body" sz="quarter" idx="12"', [
    Math.round(0.5 * INCH),
    Math.round(1.25 * INCH),
    11 * INCH,
    Math.round(0.4 * INCH)
  ]);
  const BODY = shape(41, 'Content Placeholder 2', 'idx="1"', [
    Math.round(0.5 * INCH),
    Math.round(1.8 * INCH),
    11 * INCH,
    Math.round(4.5 * INCH)
  ]);

  it('is a content layout with a subtitle, not a two-column layout', async () => {
    const { buffer } = await templateWith([
      'Title Only',
      'Title, Subtitle and Content',
      STRIP + BODY
    ]);
    const template = await loadPresentationTemplate(buffer);
    const layout = template.layouts.find(l => l.name === 'Title, Subtitle and Content');
    // Copied from "Title Only", so it carries that type: judge it by its placeholders.
    const untyped = { ...layout, type: 'cust' };
    assert.equal(contentPlaceholders(untyped).length, 1);
    assert.equal(layoutKind(untyped), 'content');
    // Listed before the real two-column layout, it no longer takes two-column slides.
    const twoContent = template.layouts.find(l => l.name === 'Two Content');
    const chosen = chooseLayouts([untyped, { ...twoContent, type: 'cust' }]);
    assert.equal(chosen.twoColumn.name, 'Two Content');
    const analysis = await analyzePowerpointTemplate(buffer);
    const roles = analysis.layouts
      .find(l => l.name === 'Title, Subtitle and Content')
      .elements.map(e => e.role);
    assert.ok(roles.includes('subtitle'));
    assert.equal(roles.filter(r => r === 'content').length, 1);
  });

  it('keeps a body placeholder that reaches into the content area a content area', async () => {
    const overlapping = shape(42, 'Side note', 'type="body" idx="13"', [
      Math.round(0.5 * INCH),
      Math.round(1.6 * INCH),
      11 * INCH,
      Math.round(0.5 * INCH)
    ]);
    const { buffer } = await templateWith(['Title Only', 'Overlap', overlapping + BODY]);
    const template = await loadPresentationTemplate(buffer);
    const layout = template.layouts.find(l => l.name === 'Overlap');
    assert.equal(contentPlaceholders(layout).length, 2);
  });
});

/** The built-in template with a subtitle strip above the content of "Title and Content". */
async function withSubtitleStrip() {
  const { buffer } = await templateWith();
  const template = await loadPresentationTemplate(buffer);
  const layout = template.layouts.find(l => l.name === 'Title and Content');
  const content = layout.placeholders.find(p => p.idx === '1').rect;
  const height = Math.round(0.4 * INCH);
  const strip = shape(40, 'Subtitle line', 'type="body" sz="quarter" idx="12"', [
    content.x,
    Math.round(content.y - height - 0.05 * INCH),
    content.cx,
    height
  ]);
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file(layout.path).async('string');
  zip.file(layout.path, xml.replace('</p:spTree>', `${strip}</p:spTree>`));
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('the subtitle of a content slide', () => {
  it('goes into the subtitle line under the title', async () => {
    const { slideXml, warnings } = await render(
      [{ title: 'Intro' }, { title: 'A', subtitle: 'Why it matters', text: '- a' }],
      await withSubtitleStrip()
    );
    assert.match(slideXml[1], /<p:ph type="body" idx="12"\/>[^]*?Why it matters/);
    assert.deepEqual(warnings, []);
  });

  it('has no line in a layout whose strips head its columns', async () => {
    const { buffer } = await templateWith();
    const twoContent = (await loadPresentationTemplate(buffer)).layouts.find(
      l => l.name === 'Two Content'
    );
    const height = Math.round(0.4 * INCH);
    // "Comparison": a heading strip above each column.
    const headers = twoContent.placeholders
      .filter(p => p.idx === '1' || p.idx === '2')
      .map((p, i) =>
        shape(40 + i, `Heading ${i + 1}`, `type="body" sz="quarter" idx="${13 + i}"`, [
          p.rect.x,
          Math.round(p.rect.y - height - 0.05 * INCH),
          p.rect.cx,
          height
        ])
      )
      .join('');
    const template = await loadPresentationTemplate(
      (await templateWith(['Two Content', 'Comparison', headers])).buffer
    );
    const comparison = template.layouts.find(l => l.name === 'Comparison');
    assert.equal(comparison.placeholders.filter(p => p.strip).length, 2);
    assert.equal(contentPlaceholders(comparison).length, 2);
    assert.equal(subtitleLine(comparison), null);
    const withStrip = (await loadPresentationTemplate(await withSubtitleStrip())).layouts.find(
      l => l.name === 'Title and Content'
    );
    assert.equal(subtitleLine(withStrip)?.idx, '12');
  });

  it('is reported when the layout has no subtitle line', async () => {
    const { slideXml, warnings } = await render([
      { title: 'Intro' },
      { title: 'A', subtitle: 'Why it matters', text: '- a' }
    ]);
    assert.ok(!textsOf(slideXml[1]).includes('Why it matters'));
    assert.deepEqual(warnings, [
      "Slide 2: its layout has no subtitle line, so the subtitle was left out. Put it into the slide's text."
    ]);
  });
});

// --- Warnings for content the tool cannot use --------------------------------------

describe('slide content the tool cannot use', () => {
  it('is reported field by field, for the slide and for its columns', () => {
    const warnings = [];
    sanitizeSlides(
      [
        { title: 'A', items: ['x'], cards: [{ title: 'ok' }] },
        {
          layout: 'two-column',
          title: 'B',
          left: { bullets: ['y'], text: 'z' },
          right: { text: 'w' }
        }
      ],
      { warnings, imageBytes: 0 }
    );
    assert.match(
      warnings[0],
      /^Slide 1: "items" is not a field of a slide and was left out\. Slide fields: /
    );
    assert.match(warnings[1], /^Slide 2, left column: "bullets" is not a field of a column/);
    assert.equal(warnings.length, 2);
  });

  it('reports a known field in a form it cannot read, a layout it does not know and a slide left empty', () => {
    const warnings = [];
    const [first, second] = sanitizeSlides(
      [{ title: 'Intro' }, { title: 'A', metrics: [{ foo: 1 }], text: 42, layout: 'grid' }],
      { warnings, imageBytes: 0 }
    );
    assert.equal(first.kind, 'title');
    assert.equal(second.kind, 'content');
    assert.deepEqual(warnings, [
      'Slide 2: "text", "metrics" could not be read and were left out (see the slide fields in the tool description).',
      'Slide 2: "grid" is not a layout; the slide was built as content. Layouts: title, section, content, two-column, title-only, blank.',
      'Slide 2: the slide shows nothing but its title. Give it content (text, cards, steps, callout, split, metrics, table, chart, image, a diagram or shapes), or use layout "title-only" or "section".'
    ]);
  });

  it('takes text as a list of lines, each a bullet', () => {
    const warnings = [];
    const [slide] = sanitizeSlides([{ title: 'A', text: ['One', '- Two', '1. Three'] }], {
      warnings,
      imageBytes: 0
    });
    assert.equal(slide.text, '- One\n- Two\n1. Three');
    assert.deepEqual(warnings, []);
  });

  it('cuts cards and other elements to their limits, and says so', () => {
    const warnings = [];
    const cards = Array.from({ length: ELEMENT_LIMITS.cards + 2 }, (_, i) => ({ title: `C${i}` }));
    const [slide] = sanitizeSlides([{ title: 'A', cards }], { warnings, imageBytes: 0 });
    assert.equal(slide.cards.length, ELEMENT_LIMITS.cards);
    assert.deepEqual(warnings, [
      `Slide 1: only the first ${ELEMENT_LIMITS.cards} cards were kept.`
    ]);
  });

  it('reads tones, highlights and aliases of the box fields', () => {
    const [slide] = sanitizeSlides(
      [
        {
          title: 'A',
          cards: [
            { heading: 'H', body: 'B', highlight: true },
            { title: 'T', tone: 'dark' },
            { number: 1 }
          ],
          callout: { text: 'Quote' },
          split: [
            { value: '60 %', label: 'set' },
            { value: '40 %', label: 'open' }
          ]
        }
      ],
      { warnings: [], imageBytes: 0 }
    );
    assert.deepEqual(
      slide.cards.map(c => [c.title, c.text, c.number, c.tone]),
      [
        ['H', 'B', '', 'accent'],
        ['T', '', '', 'dark'],
        ['', '', '1', 'light']
      ]
    );
    assert.deepEqual(slide.callout, [
      { number: '', label: '', title: '', text: 'Quote', tone: 'dark' }
    ]);
    assert.deepEqual(
      slide.split.map(p => [p.share, p.tone]),
      [
        [60, 'dark'],
        [40, 'accent']
      ]
    );
  });
});

describe('slide fields the slide kind has no place for', () => {
  it('are reported on title and section slides', async () => {
    const { warnings } = await render([
      { layout: 'title', title: 'Deck', subtitle: 'Sub', cards: [{ title: 'C' }] },
      { layout: 'section', title: 'Part', text: 'Lead in' },
      { layout: 'section', title: 'Part 2', subtitle: 'Sub', text: 'Lead in', source: 'S' }
    ]);
    assert.deepEqual(warnings, [
      'Slide 1: a title slide shows only its title and subtitle; its cards was left out. Use a content slide for them.',
      'Slide 3: a section slide shows only its title and subtitle; its text, source were left out. Use a content slide for them.'
    ]);
  });

  it('are reported on a two-column slide with columns, and its source runs under both', async () => {
    const { slideXml, warnings } = await render([
      { title: 'Intro' },
      {
        title: 'Compare',
        left: { text: '- a' },
        right: { text: '- b' },
        text: 'lost',
        cards: [{ title: 'C' }],
        source: 'Source: survey 2026'
      }
    ]);
    assert.deepEqual(warnings, [
      'Slide 2: with "left" and "right", the slide\'s own text, cards were left out. Put them into a column.'
    ]);
    const xml = slideXml[1];
    assert.ok(!textsOf(xml).includes('lost'));
    // Each shape's name and position, for the shapes that have one.
    const rects = xml
      .split('<p:sp>')
      .map(part =>
        /name="([^"]*)"[^]*?<a:off x="(\d+)" y="(\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(part)
      )
      .filter(Boolean)
      .map(([, name, ...numbers]) => [name, ...numbers.map(Number)]);
    const [, , sourceY, sourceWidth] = rects.find(([name]) => name.startsWith('Source'));
    assert.ok(sourceWidth > 8 * INCH, 'the source spans both columns');
    const columns = rects.filter(([name]) => name.startsWith('Content'));
    assert.equal(columns.length, 2);
    for (const [, , y, , cy] of columns) assert.ok(y + cy <= sourceY, 'a column ends above it');
  });

  it('draws the slide source under both columns when there are no columns', async () => {
    const { slideXml, warnings } = await render([
      { title: 'Intro' },
      { layout: 'two-column', title: 'Compare', text: '- a', right: { text: '- b' }, source: 'S1' }
    ]);
    assert.deepEqual(warnings, []);
    assert.equal(textsOf(slideXml[1]).filter(t => t === 'S1').length, 1);
  });
});

describe('a slide without a title', () => {
  it('is reported, with a hint when the slide before is a section slide with only a title', () => {
    const warnings = [];
    sanitizeSlides(
      [
        { layout: 'title', title: 'Deck' },
        { layout: 'section', title: 'Schwerpunkt 01' },
        { text: '- a' },
        { text: '- b' },
        { layout: 'blank' }
      ],
      { warnings, imageBytes: 0 }
    );
    assert.deepEqual(warnings, [
      'Slide 3: the slide has no title. Give it the heading of its page or its takeaway as "title". If "Schwerpunkt 01" on slide 2 is the label above this heading, delete slide 2 and put it into "slots": {"kicker": "…"} of this slide.',
      'Slide 4: the slide has no title. Give it the heading of its page or its takeaway as "title".'
    ]);
  });
});

describe('a kicker the layout has no placeholder for', () => {
  it('runs across the top of both columns of a two-column slide', async () => {
    const { slideXml, warnings } = await render([
      { title: 'Intro' },
      {
        title: 'Compare',
        slots: { kicker: 'Schwerpunkt 01' },
        left: { text: '- a' },
        right: { text: '- b' }
      }
    ]);
    assert.deepEqual(warnings, []);
    const rects = slideXml[1]
      .split('<p:sp>')
      .map(part =>
        /name="([^"]*)"[^]*?<a:off x="(\d+)" y="(\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(part)
      )
      .filter(Boolean)
      .map(([, name, ...numbers]) => [name, ...numbers.map(Number)]);
    const [, , kickerY, kickerWidth, kickerHeight] = rects.find(([name]) => name === 'Kicker');
    assert.ok(kickerWidth > 8 * INCH, 'the kicker spans both columns');
    const columns = rects.filter(([name]) => name.startsWith('Content'));
    assert.equal(columns.length, 2);
    for (const [, , y] of columns)
      assert.ok(y >= kickerY + kickerHeight, 'a column starts below it');
  });

  it('is left out on title and section slides, and the model is told', async () => {
    const { slideXml, warnings } = await render([
      { layout: 'title', title: 'Deck', slots: { kicker: 'Produktperspektive' } },
      { layout: 'section', title: 'Part', slots: { kicker: 'Kapitel 1' } }
    ]);
    assert.ok(!slideXml.some(xml => xml.includes('name="Kicker"')));
    assert.deepEqual(warnings, [
      'Slide 1: a title slide has no place for a kicker; "Produktperspektive" was left out. Put it into the subtitle, or leave it out.',
      'Slide 2: a section slide has no place for a kicker; "Kapitel 1" was left out. Put it into the subtitle, or leave it out.'
    ]);
  });

  it('is left out of a content area too small for it, and the model is told', async () => {
    const { buffer } = await templateWith();
    const layout = (await loadPresentationTemplate(buffer)).layouts.find(
      l => l.name === 'Title and Content'
    );
    const { x, y, cx } = layout.placeholders.find(p => p.idx === '1').rect;
    // The content placeholder, one inch high: too low for a kicker band and text below it.
    const short = `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${INCH}"/></a:xfrm></p:spPr>`;
    const zip = await JSZip.loadAsync(buffer);
    const xml = await zip.file(layout.path).async('string');
    const placeholder = '<p:ph idx="1"/></p:nvPr></p:nvSpPr>';
    assert.ok(xml.includes(`${placeholder}<p:spPr></p:spPr>`));
    // A line the template draws under the title: the kicker cannot go above the title then.
    const line = `<p:sp><p:nvSpPr><p:cNvPr id="90" name="Line"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y - 20000}"/><a:ext cx="${cx}" cy="9525"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:sp>`;
    zip.file(
      layout.path,
      xml
        .replace(`${placeholder}<p:spPr></p:spPr>`, placeholder + short)
        .replace('</p:spTree>', `${line}</p:spTree>`)
    );
    const { slideXml, warnings } = await render(
      [{ title: 'Intro' }, { title: 'A', slots: { kicker: 'Schwerpunkt 01' }, text: '- a' }],
      await zip.generateAsync({ type: 'nodebuffer' })
    );
    assert.ok(!slideXml[1].includes('name="Kicker"'));
    assert.deepEqual(warnings, [
      'Slide 2: the content area is too small for a kicker; "Schwerpunkt 01" was left out.'
    ]);
  });

  it('shows inline Markdown as formatting, not as characters', async () => {
    const { slideXml, warnings } = await render([
      { title: 'Intro' },
      { title: 'A', slots: { kicker: 'Schwerpunkt **01**' }, text: '- a' }
    ]);
    assert.deepEqual(warnings, []);
    const kicker = slideXml[1].split('<p:sp>').find(part => part.includes('name="Kicker"'));
    assert.ok(!kicker.includes('**'));
    assert.match(kicker, /b="1"[^>]*>[^]*?<a:t>01<\/a:t>/);
  });

  it('is left out when it is longer than one line, and the model is told', async () => {
    const kicker = 'Ein sehr langer Kicker, '.repeat(8);
    const { slideXml, warnings } = await render([
      { title: 'Intro' },
      { title: 'A', slots: { kicker }, text: '- a' }
    ]);
    assert.ok(!slideXml[1].includes('name="Kicker"'));
    assert.equal(warnings.length, 1);
    assert.match(
      warnings[0],
      /^Slide 2: the kicker "Ein sehr langer Kicker, Ein sehr langer " is longer than one line and was left out; keep it to about \d+ characters\.$/
    );
  });

  it('is in an accent colour that is readable on white', () => {
    const styles = toneStyles({ ...COLOURS, accent2: 'FFD54F' });
    assert.ok(contrast(styles.kicker, 'FFFFFF') >= 4.5, styles.kicker);
    assert.equal(toneStyles(COLOURS).kicker, 'AB0D19');
  });
});

// --- Slide titles ------------------------------------------------------------------

describe('a slide title', () => {
  it('counts its line breaks as lines', async () => {
    const { slideXml, warnings } = await render([
      { title: 'Short', text: '- a' },
      { title: 'One\vTwo\vThree\vFour', text: '- b' }
    ]);
    assert.match(slideXml[1], /name="Title \d+"[^]*?fontScale="/);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^Slide 2: the title is too long for the template's title box/);
  });

  it('shrinks no further than its smallest size, and a longer one is reported', async () => {
    const title = 'A very long slide title that goes on and on, '.repeat(4);
    const { slideXml, warnings } = await render([
      { title: 'Short', text: '- a' },
      { title, text: '- b' }
    ]);
    assert.doesNotMatch(slideXml[0], /fontScale/);
    const scale = Number(/name="Title \d+"[^]*?fontScale="(\d+)"/.exec(slideXml[1])[1]);
    assert.equal(scale, MIN_TITLE_SCALE * 100000);
    assert.equal(warnings.length, 1);
    assert.match(
      warnings[0],
      /^Slide 2: the title is too long for the template's title box; about \d+ characters fit\./
    );
  });
});

// --- Structured elements -----------------------------------------------------------

describe('cards', () => {
  it('stand side by side in the template colours, a highlighted one in the accent colour', async () => {
    const { slideXml, warnings } = await render(
      [
        {
          title: 'Market',
          cards: [
            { label: 'SEARCH', title: 'Glean', text: 'Context layer.' },
            { label: 'PLATFORMS', title: 'Langdock', text: 'Search added.' },
            {
              label: 'OUR ANSWER',
              title: 'We are the search',
              text: 'Others dock on.',
              tone: 'accent'
            }
          ]
        }
      ],
      null,
      { brand: { primaryColor: '#AB0D19' } }
    );
    assert.deepEqual(warnings, []);
    const cards = boxes(slideXml[0], 'Card');
    assert.equal(cards.length, 3);
    assert.ok(cards[0].x < cards[1].x && cards[1].x < cards[2].x);
    assert.equal(new Set(cards.map(c => c.y)).size, 1);
    assert.equal(new Set(cards.map(c => c.cy)).size, 1);
    assert.equal(cards[2].fill, 'AB0D19');
    assert.notEqual(cards[0].fill, 'AB0D19');
    // Light cards get a rule in the accent colour; the accent card needs none.
    assert.equal(boxes(slideXml[0], 'Card \\d+ rule').length, 0);
    assert.equal((slideXml[0].match(/name="Card \d+ rule"/g) || []).length, 2);
    assert.deepEqual(textsOf(slideXml[0]).slice(1, 4), ['SEARCH', 'Glean', 'Context layer.']);
  });

  it('fill the free height up to a cap, and five go into two rows', async () => {
    const five = Array.from({ length: 5 }, (_, i) => ({ title: `Card ${i + 1}`, text: 'Short.' }));
    const { slideXml } = await render([{ title: 'Five', cards: five }]);
    const cards = boxes(slideXml[0], 'Card');
    assert.equal(cards.length, 5);
    assert.equal(new Set(cards.map(c => c.y)).size, 2);
    // Two rows share the content area instead of ending halfway down the slide.
    assert.ok(cards[0].cy > 1.5 * INCH && cards[0].cy <= 3.4 * INCH);
    const one = boxes(
      (await render([{ title: 'One row', cards: five.slice(0, 3) }])).slideXml[0],
      'Card'
    );
    assert.ok(one[0].cy <= 3.4 * INCH + 1);
  });

  it('stack in a column of a two-column slide', async () => {
    const { slideXml } = await render([
      {
        layout: 'two-column',
        title: 'Two',
        left: { cards: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] },
        right: { text: '- x' }
      }
    ]);
    const cards = boxes(slideXml[0], 'Card');
    assert.equal(new Set(cards.map(c => c.x)).size, 1);
    assert.ok(cards[0].y < cards[1].y && cards[1].y < cards[2].y);
  });

  it('keep a positive height in a column with little room left', async () => {
    // Metrics, a split bar, steps, text and a source leave less room than the
    // gaps between six stacked cards would take at full size.
    const { slideXml } = await render([
      {
        layout: 'two-column',
        title: 'Crowded',
        left: {
          metrics: [{ value: '42', label: 'Answer' }],
          split: [
            { value: '60 %', share: 60 },
            { value: '40 %', share: 40 }
          ],
          steps: [{ title: 'One' }, { title: 'Two' }],
          text: '- Body',
          cards: Array.from({ length: 6 }, (_, i) => ({ title: `Card ${i + 1}` })),
          source: 'Source'
        },
        right: { text: '- x' }
      }
    ]);
    const cards = boxes(slideXml[0], 'Card');
    assert.equal(cards.length, 6);
    for (const card of cards) assert.ok(card.cy > 1, `${card.name}: ${card.cy}`);
    for (let i = 1; i < cards.length; i++) {
      assert.ok(cards[i].y >= cards[i - 1].y + cards[i - 1].cy, `${cards[i].name} overlaps`);
    }
    assert.doesNotMatch(slideXml[0], /cy="-\d/);
  });

  it('count every line break of their text as a line', async () => {
    // Forty short lines: few characters, but far more lines than a card holds.
    const lines = Array.from({ length: 40 }, (_, i) => `Point ${i + 1}`).join('\n');
    const { warnings } = await render([
      { title: 'Lines', cards: [{ title: 'A', text: lines }, { title: 'B' }, { title: 'C' }] }
    ]);
    assert.equal(warnings.length, 1, warnings.join('\n'));
    assert.match(warnings[0], /^Slide 1: the text of card 1 does not fit its box/);
  });

  it('report text that does not fit, with about how much does', async () => {
    // Three long cards stacked in a column: each gets a third of its height.
    const long = 'A sentence that goes on. '.repeat(60);
    const { warnings } = await render([
      {
        layout: 'two-column',
        title: 'Full',
        left: { cards: Array.from({ length: 3 }, () => ({ title: 'T', text: long })) },
        right: { text: '- x' }
      }
    ]);
    assert.equal(warnings.length, 3);
    assert.match(
      warnings[0],
      /^Slide 1, left column: the text of card 1 does not fit its box; keep it to about \d+ characters, or use fewer cards\.$/
    );
  });
});

describe('steps, callouts, a split bar and a source line', () => {
  it('place a short introduction above the steps and the cards below them', async () => {
    const { slideXml, warnings } = await render([
      {
        title: 'One search',
        text: 'One input field that understands what is meant.',
        steps: [
          { label: 'Today', title: 'Query rewriting' },
          { label: '2027', title: 'Intent detection', tone: 'dark' },
          { label: 'Vision', title: 'Understanding interface' }
        ],
        cards: [{ title: 'Flexible' }, { title: 'First results' }]
      }
    ]);
    assert.deepEqual(warnings, []);
    const xml = slideXml[0];
    const steps = boxes(xml, 'Step');
    const cards = boxes(xml, 'Card');
    assert.equal(steps.length, 3);
    assert.equal(new Set(steps.map(s => s.y)).size, 1);
    assert.ok(cards[0].y > steps[0].y + steps[0].cy);
    const intro = /<a:off x="\d+" y="(\d+)"\/>[^]*?One input field/.exec(xml);
    assert.ok(Number(intro[1]) < steps[0].y);
  });

  it('put callouts beside the text, or below cards as a banner without text', async () => {
    const { slideXml } = await render([
      {
        title: 'Beside',
        text: '**MCP native**\nOur search as an MCP server.',
        callout: [
          { label: 'Positioning', title: 'You build the agents.' },
          { text: 'Result.', tone: 'light' }
        ]
      },
      {
        title: 'Banner',
        cards: [{ title: 'A' }, { title: 'B' }],
        callout: { label: 'Feature parity', text: 'Label management.', tone: 'light' }
      }
    ]);
    const [beside, banner] = slideXml.map(xml => boxes(xml, 'Callout'));
    assert.equal(beside.length, 2);
    assert.ok(beside[0].x > 4 * INCH);
    assert.ok(beside[1].y > beside[0].y);
    // A single line break in the text is a line break on the slide.
    assert.match(slideXml[0], /<a:t>MCP native<\/a:t><\/a:r><a:br>/);
    const cards = boxes(slideXml[1], 'Card');
    assert.equal(banner.length, 1);
    assert.ok(banner[0].y > cards[0].y + cards[0].cy);
    assert.ok(banner[0].cx > cards[0].cx * 2);
  });

  it('split a bar by the shares of its parts and add the source at the bottom', async () => {
    const { slideXml } = await render([
      {
        title: 'Core and flexibility',
        split: [
          { value: '~60 %', label: 'set', share: 60 },
          { value: '~40 %', label: 'dynamic', share: 40 }
        ],
        cards: [{ title: 'Set' }],
        source: 'Source: survey 2026'
      }
    ]);
    const parts = boxes(slideXml[0], 'Split');
    assert.equal(parts.length, 2);
    assert.ok(Math.abs(parts[0].cx / parts[1].cx - 1.5) < 0.01);
    const source = /name="Source"[^]*?<a:off x="\d+" y="(\d+)"\/>[^]*?Source: survey 2026/.exec(
      slideXml[0]
    );
    assert.ok(Number(source[1]) > boxes(slideXml[0], 'Card')[0].y);
  });
});

describe('a source line and a split bar at their limits', () => {
  it('show a source on a slide that has nothing else', async () => {
    const { slideXml, warnings } = await render([
      { title: 'Sources', source: 'Survey 2026' },
      { layout: 'blank', title: 'References', source: 'Census 2025' }
    ]);
    assert.ok(textsOf(slideXml[0]).includes('Survey 2026'));
    assert.ok(textsOf(slideXml[1]).includes('Census 2025'));
    assert.deepEqual(warnings, []);
  });

  it('keep the ratio of huge shares and finite widths', async () => {
    const { slideXml } = await render([
      { title: 'Intro' },
      {
        title: 'Split',
        split: [
          { label: 'a', share: 3e307 },
          { label: 'b', share: 2e307 }
        ]
      }
    ]);
    const parts = boxes(slideXml[1], 'Split');
    assert.equal(parts.length, 2);
    assert.ok(parts.every(p => Number.isFinite(p.cx) && p.cx > 0));
    assert.ok(Math.abs(parts[0].cx / parts[1].cx - 1.5) < 0.01);
  });
});

describe('the tones', () => {
  it('make a light card visible on a white slide when the theme has no light tint', () => {
    const styles = toneStyles(COLOURS);
    assert.notEqual(styles.light.fill, 'FFFFFF');
    assert.equal(styles.dark.fill, '58585A');
    assert.equal(styles.dark.text, 'FFFFFF');
    // The highlight is the first accent that is a colour, not the grey accent1.
    assert.equal(styles.accent.fill, 'AB0D19');
    assert.equal(styles.rule, 'AB0D19');
  });

  it('keep text readable on a light accent', () => {
    const styles = toneStyles({ ...COLOURS, accent2: 'FFD54F' });
    assert.equal(styles.accent.text, '262626');
  });

  it('keep text readable on a mid grey accent, where white and dark grey both fail', () => {
    const { accent2, ...greys } = COLOURS;
    assert.ok(accent2);
    const styles = toneStyles({ ...greys, accent1: '777777' });
    assert.equal(styles.accent.fill, '777777');
    assert.ok(contrast(styles.accent.text, '777777') >= 4.5, styles.accent.text);
    assert.ok(contrast(styles.accent.label, '777777') >= 4.5, styles.accent.label);
  });
});
