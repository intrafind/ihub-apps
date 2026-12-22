// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The template's own layouts by name: a slide that names one is built on it,
 * the model is told each layout's fields, the admin's note on what it is for
 * and how the slides in the template file fill it, and a layout the admin hid
 * is not offered.
 *
 * Run: node --test server/tests/pptx-named-layouts.test.js
 */
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-named-layouts-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');
after(() => fsSync.rmSync(baseDir, { recursive: true, force: true }));

const { analyzePowerpointTemplate } = await import('../services/documents/pptx/pptxTemplate.js');
const { buildSlideGuide } = await import('../services/documents/pptx/slideGuide.js');
const { buildBaseTemplate } = await import('../services/documents/pptx/baseTemplate.js');
const { documentTemplateSchema, MAX_LAYOUT_NOTES } =
  await import('../validators/documentTemplateSchema.js');
const { INCH, render, shape, templateWith, textsOf } =
  await import('./helpers/pptxTemplateFixtures.js');

// A 4 × 3 pixel PNG.
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEklEQVR4nGP4z8DAwMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==';

/** iHub's template with an "Agenda" layout and a "Picture right" layout (text left, picture placeholder right). */
const template = await templateWith(
  ['Title and Content', 'Agenda', ''],
  [
    'Title Only',
    'Picture right',
    shape(10, 'Text Placeholder 3', 'type="body" idx="11"', [
      0.5 * INCH,
      1.5 * INCH,
      5 * INCH,
      4.5 * INCH
    ]) +
      shape(11, 'Picture Placeholder 4', 'type="pic" idx="12"', [
        6.5 * INCH,
        1.5 * INCH,
        6 * INCH,
        4.5 * INCH
      ])
  ]
);

const deck = [
  { layout: 'agenda', title: 'Agenda', text: '1. Status\n2. Plan' },
  { layout: ' Picture right ', title: 'Our office', text: 'Opened in May', image: { data: PNG } },
  { layout: 'Fancy', title: 'Other', text: 'Text' }
];

describe('a slide on a layout named by the model', () => {
  it('is built on that layout, ignoring case and spaces at the ends', async () => {
    const { layoutOf, warnings } = await render(deck, template.buffer);
    assert.equal(layoutOf[0], template.parts[0]);
    assert.equal(layoutOf[1], template.parts[1]);
    // An unknown name lists the template's layouts.
    const unknown = warnings.find(w => w.startsWith('Slide 3: "Fancy" is not a layout'));
    assert.ok(unknown);
    assert.match(unknown, /one of the template's: .*"Agenda".*"Picture right"/);
  });

  it('puts the picture into the picture placeholder and the text into the text area', async () => {
    const { slideXml } = await render(deck, template.buffer);
    const xml = slideXml[1];
    const offset = /<p:pic>.*?<a:off x="(\d+)" y="(\d+)"\/>/s.exec(xml);
    assert.ok(offset, 'a picture');
    assert.ok(Number(offset[1]) >= 6.5 * INCH, 'in the picture placeholder on the right');
    assert.ok(textsOf(xml).includes('Opened in May'));
  });
});

describe('a layout the admin hid ("Do not use")', () => {
  it('cannot be named by a slide, and is not offered in the warning', async () => {
    const { layoutOf, warnings } = await render(
      [{ layout: 'Agenda', title: 'Agenda', text: 'a' }],
      template.buffer,
      { hiddenLayouts: [' agenda'] }
    );
    assert.notEqual(layoutOf[0], template.parts[0]);
    const warning = warnings.find(w => w.startsWith('Slide 1: "Agenda" is not a layout'));
    assert.ok(warning);
    assert.doesNotMatch(warning, /"Agenda"[,.]/);
    assert.match(warning, /"Picture right"/);
  });

  it('stays in use when a standard slide type is built on it', async () => {
    const plain = await render([{ title: 'A', text: 'b' }], template.buffer);
    const hidden = await render([{ title: 'A', text: 'b' }], template.buffer, {
      hiddenLayouts: ['Title and Content']
    });
    assert.equal(hidden.layoutOf[0], plain.layoutOf[0]);
  });
});

describe('what the model is told about the named layouts', () => {
  it('lists each layout with its fields, the admin note and an example of the template file', async () => {
    // The deck built on the template holds slides on its layouts: as a template, its examples.
    const { zip } = await render(deck.slice(0, 2), template.buffer);
    const analysis = await analyzePowerpointTemplate(
      await zip.generateAsync({ type: 'nodebuffer' })
    );
    assert.deepEqual(analysis.examples[0], {
      layout: 'Agenda',
      texts: [
        { role: 'title', text: 'Agenda' },
        { role: 'content', text: 'Status / Plan' }
      ]
    });
    const guide = buildSlideGuide(analysis, {
      layoutNotes: {
        Agenda: { description: { en: 'The agenda at the start of the deck' } },
        'Two Content': { hidden: true }
      }
    });
    const line = name => guide.split('\n').find(l => l.startsWith(`- "${name}"`));
    assert.match(guide, /"layout" can also be one of these names/);
    assert.match(
      line('Agenda'),
      /^- "Agenda" \(content\): title; text, table, chart or picture area \([\d.]+ × [\d.]+ in\)\. The agenda at the start of the deck\. Example in the template: title "Agenda", text "Status \/ Plan"\.$/
    );
    assert.match(line('Picture right'), /\(content\): title; .*picture placeholder/);
    assert.equal(line('Two Content'), undefined, 'a hidden layout is not offered');
    assert.equal(line('Blank'), undefined, 'nor a blank one');
  });

  it('describes a layout by the kind its slides are built as', async () => {
    // A section header with a picture: one text area and a picture, so built as content.
    const withPicture = await templateWith([
      'Section Header',
      'Section with picture',
      shape(11, 'Picture Placeholder 4', 'type="pic" idx="12"', [
        7 * INCH,
        1 * INCH,
        5 * INCH,
        5 * INCH
      ])
    ]);
    const analysis = await analyzePowerpointTemplate(withPicture.buffer);
    const line = buildSlideGuide(analysis)
      .split('\n')
      .find(l => l.startsWith('- "Section with picture"'));
    assert.match(line, /\(content\): title; .*area.*picture placeholder/);
    assert.doesNotMatch(line, /subtitle/);
  });

  it('says nothing about names for a template with only the layouts of its slide types', async () => {
    const analysis = await analyzePowerpointTemplate(await buildBaseTemplate({}));
    assert.doesNotMatch(buildSlideGuide(analysis), /can also be one of these names/);
  });

  it('is in German for a German chat', async () => {
    const analysis = await analyzePowerpointTemplate(template.buffer);
    assert.match(
      buildSlideGuide(analysis, { language: 'de' }),
      /"layout" kann auch einer dieser Namen sein/
    );
  });
});

describe('the admin notes on layouts', () => {
  const base = { id: 'corp', name: { en: 'Corporate' } };

  it('are stored by layout name, with a description or hidden', () => {
    const parsed = documentTemplateSchema.parse({
      ...base,
      pptx: { layoutNotes: { Agenda: { description: { en: 'Start' } }, Blank: { hidden: true } } }
    });
    assert.deepEqual(parsed.pptx.layoutNotes.Blank, { hidden: true });
  });

  it('are limited in number and fields', () => {
    const many = Object.fromEntries(
      Array.from({ length: MAX_LAYOUT_NOTES + 1 }, (_, i) => [`L${i}`, { hidden: true }])
    );
    assert.equal(
      documentTemplateSchema.safeParse({ ...base, pptx: { layoutNotes: many } }).success,
      false
    );
    assert.equal(
      documentTemplateSchema.safeParse({ ...base, pptx: { layoutNotes: { A: { colour: 'red' } } } })
        .success,
      false
    );
  });
});
