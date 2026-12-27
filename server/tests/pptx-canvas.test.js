// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The free canvas of a generated slide (`shapes`), the ready-made diagrams
 * (matrix, timeline, funnel, agenda, quote), icons on slides and boxes, and
 * the checks of a whole deck.
 *
 * Run: node --test server/tests/pptx-canvas.test.js
 */
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-pptx-canvas-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');
after(() => fsSync.rmSync(baseDir, { recursive: true, force: true }));

const { arcToCubics, iconName, ICON_NAMES, iconShape, pathCommands, similarIcons } =
  await import('../services/documents/pptx/icons.js');
const { placeShapes, sanitizeShapes } = await import('../services/documents/pptx/canvas.js');
const { sanitizeDiagram } = await import('../services/documents/pptx/diagrams.js');
const { deckWarnings } = await import('../services/documents/pptx/deckChecks.js');
const { assertWellFormed, openPackage } = await import('../services/documents/ooxml/opcPackage.js');
const { render, textsOf } = await import('./helpers/pptxTemplateFixtures.js');

const IN = 914400;
const names = xml => [...xml.matchAll(/<p:cNvPr id="\d+" name="([^"]*)"/g)].map(m => m[1]);

describe('icons', () => {
  it('know the Heroicons outline set by name, by component name and by alias', () => {
    assert.ok(ICON_NAMES.length > 300);
    assert.equal(iconName('light-bulb'), 'light-bulb');
    assert.equal(iconName('LightBulbIcon'), 'light-bulb');
    assert.equal(iconName('idea'), 'light-bulb');
    assert.equal(iconName('no-such-icon'), null);
    assert.ok(similarIcons('chart').includes('chart-bar'));
  });

  it('turn SVG path data into absolute DrawingML commands', () => {
    const commands = pathCommands('M2 2h4v4H2Z m1 1 l1 1');
    assert.deepEqual(
      commands.map(c => c.op),
      ['moveTo', 'lnTo', 'lnTo', 'lnTo', 'close', 'moveTo', 'lnTo']
    );
    assert.deepEqual(commands[2].points, [6, 6]);
    // After a close, a relative move starts from the subpath's start.
    assert.deepEqual(commands[5].points, [3, 3]);
  });

  it('draw an arc as quarter-turn curves that end at its end point', () => {
    const half = arcToCubics(0, 10, 10, 10, 0, 0, 1, 20, 10);
    assert.equal(half.length, 2);
    assert.deepEqual(half.at(-1).slice(4), [20, 10]);
    // The middle of a half circle over (0,10)–(20,10) with sweep 1 lies at y = 0.
    assert.ok(Math.abs(half[0][5] - 0) < 1e-6);
  });

  it('write an icon as a freeform with a round line in the given colour', () => {
    const xml = iconShape({
      id: 5,
      name: 'rocket-launch',
      rect: { x: 0, y: 0, cx: IN, cy: IN / 2 },
      color: 'scheme:accent1'
    });
    assert.match(xml, /<a:custGeom>/);
    assert.match(xml, /<a:ext cx="457200" cy="457200"\/>/);
    assert.match(xml, /<a:ln w="\d+" cap="rnd"><a:solidFill><a:schemeClr val="accent1"\/>/);
    assert.doesNotMatch(xml, /NaN/);
  });
});

describe('shapes', () => {
  it('read types, aliases, colours and lines, and report what they cannot use', () => {
    const warnings = [];
    const shapes = sanitizeShapes(
      [
        { type: 'circle', x: 10, y: 10, w: 20, h: 20, fill: 'accent', text: 'Hub' },
        { type: 'star12', fill: '#0F766E' },
        { type: 'line', x: 0, y: 0, x2: 50, y2: 50, arrow: 'end', dash: 'dash' },
        { type: 'hologram' },
        { type: 'icon', icon: 'unicorn' },
        { type: 'image', data: 'https://example.com/a.png' },
        { fill: 'sparkly' }
      ],
      message => warnings.push(message)
    );
    assert.deepEqual(
      shapes.map(s => s.kind),
      ['ellipse', 'star12', 'line', 'rect', 'rect']
    );
    assert.deepEqual(shapes[0].fill, { tone: 'accent' });
    assert.deepEqual(shapes[1].fill, { hex: '0F766E' });
    assert.equal(shapes[2].arrow, 'end');
    assert.equal(shapes[2].dash, 'dash');
    assert.equal(warnings.length, 4);
    assert.match(warnings[0], /"hologram" is not a shape type/);
    assert.match(warnings[1], /"unicorn" is not an icon/);
    assert.match(warnings[2], /image was left out/);
    assert.match(warnings[3], /"fill" is not a colour/);
  });

  it('take no name from the object prototype', () => {
    assert.equal(iconName('constructor'), null);
    assert.equal(iconName('Constructor'), null);
    const warnings = [];
    const [shape] = sanitizeShapes(
      [{ type: 'constructor', dash: 'constructor', align: 'constructor', valign: 'toString' }],
      message => warnings.push(message)
    );
    assert.equal(shape.kind, 'rect');
    assert.equal(shape.dash, null);
    assert.equal(shape.align, null);
    assert.equal(shape.valign, null);
    assert.match(warnings[0], /"constructor" is not a shape type/);
  });

  it('name a shape in a warning by its place in the list the model sent', async () => {
    const { warnings } = await render([
      {
        title: 'Numbers',
        shapes: [
          { type: 'icon', icon: 'unicorn' },
          {
            type: 'rect',
            x: 0,
            y: 0,
            w: 10,
            h: 5,
            text: 'A sentence far too long for a box this small.'
          }
        ]
      }
    ]);
    assert.ok(warnings.some(w => /shape 1: "unicorn" is not an icon/.test(w)));
    assert.ok(warnings.some(w => /the text of shape 2 does not fit it/.test(w)));
    assert.ok(!warnings.some(w => /the text of shape 1 /.test(w)));
  });

  it('place shapes by percent of the content area or the slide, and move strays inside', () => {
    const warnings = [];
    const area = { x: IN, y: IN, cx: 10 * IN, cy: 5 * IN };
    const placed = placeShapes(
      sanitizeShapes(
        [
          { x: 50, y: 0, w: 50, h: 20 },
          { x: 90, y: 90, w: 30, h: 30 },
          { x: 0, y: 0, w: 100, h: 100, area: 'slide' }
        ],
        () => {}
      ),
      area,
      { cx: 12 * IN, cy: 7 * IN },
      message => warnings.push(message)
    );
    assert.deepEqual(placed[0].rect, { x: 6 * IN, y: IN, cx: 5 * IN, cy: IN });
    // 30 % wide at x 90 % reaches beyond: moved back to x 70 %, y 70 %.
    assert.equal(Math.round(placed[1].rect.x), 8 * IN);
    assert.equal(Math.round(placed[1].rect.y), 4.5 * IN);
    assert.deepEqual(placed[2].rect, { x: 0, y: 0, cx: 12 * IN, cy: 7 * IN });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /shape 2 reached beyond its area and was moved inside/);
  });

  it('draw native shapes, lines with arrows, icons and text on a slide', async () => {
    const { zip, slideXml, warnings } = await render([
      {
        layout: 'title-only',
        title: 'A hub with spokes',
        shapes: [
          { type: 'ellipse', x: 40, y: 35, w: 20, h: 30, fill: 'accent', text: '**iHub**' },
          { type: 'roundRect', x: 0, y: 0, w: 25, h: 20, fill: 'light', text: 'Search' },
          { type: 'line', x: 25, y: 20, x2: 40, y2: 40, arrow: 'end' },
          { type: 'line', x: 75, y: 20, x2: 60, y2: 40, arrow: 'both' },
          { type: 'icon', icon: 'sparkles', x: 46, y: 70, w: 8, h: 12, color: 'accent2' },
          { type: 'text', x: 0, y: 90, w: 100, h: 10, text: 'Source: survey', size: 12 }
        ]
      }
    ]);
    assert.deepEqual(warnings, []);
    const xml = slideXml[0];
    assert.match(xml, /<a:prstGeom prst="ellipse">/);
    assert.match(xml, /<a:prstGeom prst="roundRect">/);
    assert.equal((xml.match(/<p:cxnSp>/g) || []).length, 2);
    assert.match(xml, /<a:tailEnd type="triangle"\/>/);
    assert.match(xml, /flipH="1"/);
    assert.match(xml, /<a:headEnd type="triangle"\/><a:tailEnd type="triangle"\/>/);
    assert.match(xml, /name="Icon sparkles"/);
    assert.match(xml, /<a:schemeClr val="accent2"\/>/);
    assert.ok(textsOf(xml).includes('iHub'));
    assert.ok(textsOf(xml).includes('Source: survey'));
    // Readable text on the accent fill, and a package PowerPoint opens.
    await assertWellFormed(await openPackage(await zip.generateAsync({ type: 'nodebuffer' })));
  });

  it('report text that does not fit its shape and texts on top of each other', async () => {
    const { warnings } = await render([
      {
        title: 'Crowded',
        shapes: [
          {
            type: 'rect',
            x: 0,
            y: 0,
            w: 10,
            h: 5,
            text: 'A sentence far too long for a box this small.'
          },
          { type: 'text', x: 40, y: 40, w: 30, h: 20, text: 'First' },
          { type: 'text', x: 42, y: 42, w: 30, h: 20, text: 'Second' }
        ]
      }
    ]);
    assert.ok(warnings.some(w => /Slide 1: the text of shape 1 does not fit it/.test(w)));
    assert.ok(
      warnings.some(w =>
        /Slide 1: the texts of shape 2 and shape 3 lie on top of each other/.test(w)
      )
    );
  });
});

describe('diagrams', () => {
  it('report a diagram it cannot read instead of dropping it silently', () => {
    const warnings = [];
    assert.equal(
      sanitizeDiagram('agenda', '1. Status\n2. Plan', m => warnings.push(m)),
      null
    );
    assert.equal(
      sanitizeDiagram('quote', { author: 'X' }, m => warnings.push(m)),
      null
    );
    assert.match(warnings[0], /"agenda" must be an object or a list/);
    assert.match(warnings[1], /"quote" has no "text"/);
  });

  it('read a matrix, and report one that has not four quadrants', () => {
    const warnings = [];
    const matrix = sanitizeDiagram(
      'matrix',
      {
        xAxis: 'Effort',
        yAxis: 'Impact',
        quadrants: [{ title: 'A' }, { title: 'B' }, { title: 'C' }]
      },
      message => warnings.push(message)
    );
    assert.equal(matrix.quadrants.length, 4);
    assert.equal(matrix.quadrants[1].tone, 'accent');
    assert.match(warnings[0], /exactly 4 quadrants/);
  });

  it('cut a timeline at its limit and read strings as agenda items', () => {
    const warnings = [];
    const timeline = sanitizeDiagram(
      'timeline',
      Array.from({ length: 10 }, (_, i) => ({ date: `Q${i + 1}`, title: `Step ${i + 1}` })),
      message => warnings.push(message)
    );
    assert.equal(timeline.items.length, 8);
    assert.match(warnings[0], /only the first 8 items of "timeline"/);
    const agenda = sanitizeDiagram('agenda', ['One', { title: 'Two', current: true }], () => {});
    assert.deepEqual(
      agenda.items.map(item => [item.title, item.current]),
      [
        ['One', false],
        ['Two', true]
      ]
    );
  });

  it('lay out each diagram as shapes on its slide', async () => {
    const { slideXml, warnings } = await render([
      {
        title: 'Effort versus impact',
        matrix: {
          xAxis: 'Effort',
          yAxis: 'Impact',
          quadrants: [
            { title: 'Big bets' },
            { title: 'Quick wins', icon: 'bolt' },
            { title: 'Pits' },
            { title: 'Fill-ins' }
          ]
        }
      },
      {
        title: 'Four steps to GA',
        timeline: [
          { date: 'Q1', title: 'Canvas' },
          { date: 'Q2', title: 'Slides', current: true },
          { date: 'Q3', title: 'Check' }
        ]
      },
      {
        title: 'Most leads drop out',
        funnel: [
          { value: '1,200', title: 'Leads', text: 'All' },
          { value: '45', title: 'Deals' }
        ]
      },
      { title: 'Agenda', agenda: ['Status', 'Plan', 'Budget'] },
      {
        layout: 'title-only',
        title: 'In their words',
        quote: { text: 'It just works.', author: 'A customer' }
      }
    ]);
    assert.deepEqual(
      warnings.filter(w => !/most of the page empty/.test(w)),
      []
    );
    assert.equal(names(slideXml[0]).filter(n => /^Quadrant \d$/.test(n)).length, 4);
    assert.ok(names(slideXml[0]).includes('Icon bolt'));
    assert.match(slideXml[0], /rot="16200000"/);
    assert.equal(names(slideXml[1]).filter(n => /^Marker \d$/.test(n)).length, 3);
    assert.equal(names(slideXml[2]).filter(n => /^Stage \d$/.test(n)).length, 2);
    assert.ok(textsOf(slideXml[3]).includes('Budget'));
    assert.ok(textsOf(slideXml[4]).includes('— A customer'));
  });

  it('keep one chart, table, picture or diagram per slide and say what was left out', async () => {
    const { warnings } = await render([
      {
        title: 'Too much',
        chart: { type: 'column', categories: ['A'], series: [{ name: 'S', values: [1] }] },
        funnel: [{ title: 'A' }, { title: 'B' }],
        quote: 'Also this'
      }
    ]);
    assert.ok(warnings.some(w => /only one diagram fits a slide; "quote" was left out/.test(w)));
    assert.ok(warnings.some(w => /its funnel was left out/.test(w)));
  });
});

describe('icons on cards, steps and callouts', () => {
  it('draw the icon in the box and report a name that is no icon', async () => {
    const { slideXml, warnings } = await render([
      {
        title: 'Three bets',
        cards: [
          { title: 'Growth', icon: 'rocket' },
          { title: 'Trust', icon: 'shield', tone: 'accent' },
          { title: 'Magic', icon: 'unicornz' }
        ]
      }
    ]);
    assert.ok(names(slideXml[0]).includes('Icon rocket-launch'));
    assert.ok(names(slideXml[0]).includes('Icon shield-check'));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /"unicornz" is not an icon/);
  });
});

describe('checks of the whole deck', () => {
  const slide = (title, extra = {}) => ({ kind: 'content', title, text: '- a', ...extra });

  it('report unfinished text, the same title twice and a run of bullet slides', () => {
    const warnings = deckWarnings([
      { kind: 'title', title: 'Deck' },
      slide('One', { text: 'Lorem ipsum dolor' }),
      slide('Two'),
      slide('Two'),
      slide('Four', { text: 'See [Insert chart here]' }),
      slide('Five', { cards: [{ title: 'x' }] })
    ]);
    assert.equal(warnings.length, 4);
    assert.match(warnings[0], /Slides 2 \("Lorem ipsum"\), 5 \("\[Insert chart here\]"\)/);
    assert.match(warnings[1], /Slides 3, 4 have the same title/);
    assert.match(warnings[2], /Slides 2–5 are all bullet text/);
    assert.match(warnings[3], /Slides 2–5 leave most of the page empty/);
  });

  it('take "todo" in Spanish or Portuguese and a Markdown link for finished text', () => {
    assert.deepEqual(
      deckWarnings([
        { kind: 'title', title: 'Deck' },
        slide('Uno', { text: 'Todo el equipo, todo incluido' }),
        slide('Dos', { text: 'See [Your account](https://example.com)' })
      ]),
      []
    );
    assert.match(deckWarnings([slide('Three', { text: 'TODO: numbers' })])[0], /"TODO"/);
  });

  it('say nothing about a varied, finished deck', () => {
    const text = 'The team answers the same questions every week. '.repeat(6);
    assert.deepEqual(
      deckWarnings([
        { kind: 'title', title: 'Deck' },
        slide('One', { text }),
        slide('Two', { cards: [{ title: 'x' }] }),
        slide('Three', { text, callout: [{ title: 'y' }] }),
        { kind: 'section', title: 'Part' },
        slide('Four', { text, notes: 'TODO: rehearse' })
      ]),
      []
    );
  });
});
