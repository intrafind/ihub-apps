// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Web slides (`create_web_slides`, `edit_web_slides`): a deck stored as its slide plan and the
 * look of the slide template, changed in place, and downloaded as PowerPoint.
 *
 * Run: node --test server/tests/web-slides.test.js
 */
import { after, afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'ihub-web-slides-'));
process.env.IHUB_CONFIG_DIR = root;

const { runCreateWebSlides, runEditWebSlides, pptxOfWebSlides } =
  await import('../services/documents/webSlides/webSlidesTools.js');
const { sendWebSlidesAsPptx } = await import('../services/documents/webSlides/webSlidesExport.js');
const { CREATE_WEB_SLIDES_TOOL } =
  await import('../services/documents/webSlides/webSlidesToolDefinitions.js');
const { clearHeldGeneratedFiles, heldGeneratedFile } =
  await import('../services/documents/generatedFiles.js');
const { readSource, sourceViewOf } = await import('../services/documents/editableSource.js');
const { getSkillContent } = await import('../services/skillLoader.js');
const { parseWebSlides, webDeckOf } = await import('../../shared/webSlides.js');
const { generatedFileKind } = await import('../../shared/generatedFiles.js');
const { ARTIFACT_KINDS } = await import('../services/artifacts/artifactPolicy.js');

after(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => clearHeldGeneratedFiles());

const trusted = { user: { id: 'ada' }, chatId: 'chat-1' };
const SLIDES = [
  { layout: 'title', title: 'City Library 2027', subtitle: 'Plan' },
  {
    title: 'Three steps open the evenings',
    reveal: true,
    steps: [
      { title: 'Ask', text: 'Survey' },
      { title: 'Try', text: 'One branch' }
    ]
  },
  { title: 'Visits grew', text: '- 412,000 visits', notes: 'Pause here' }
];
const create = (args = {}) =>
  runCreateWebSlides({
    filename: 'library-2027',
    title: 'City Library 2027',
    language: 'en-US',
    slides: JSON.stringify(SLIDES),
    transition: 'slide',
    ...args,
    ...trusted
  });
const bytesOf = result => heldGeneratedFile(trusted.user, result.file.id).data;

describe('create_web_slides', () => {
  it('stores the plan and the look of the slides, and no PowerPoint file', async () => {
    const result = await create();
    assert.equal(result.success, true, result.error);
    assert.equal(result.file.name, 'library-2027.slides');
    assert.equal(result.file.slides, 3);
    assert.equal(result.warnings, undefined, 'web-only fields are no unknown fields');

    const text = bytesOf(result).toString('utf8');
    const deck = webDeckOf(text);
    assert.equal(deck.transition, 'slide');
    assert.deepEqual(
      deck.slides.map(slide => slide.reveal),
      [false, true, false]
    );
    // Each slide has the boxes of its layout; the two content slides share one stored layout.
    assert.ok(deck.look.slides.every(slide => slide.title.box.width > 0 && slide.background));
    assert.equal(parseWebSlides(text).look.layouts.length, 2);
    assert.match(deck.theme.colors.accent1, /^#[0-9A-F]{6}$/);
  });

  it('is stored as a document of the chat', async () => {
    const { mimeType } = (await create()).file;
    assert.equal(generatedFileKind(mimeType), 'document');
    assert.ok(ARTIFACT_KINDS.get('document').has(mimeType));
  });

  it('takes the accent colour, and reveals the whole deck when asked', async () => {
    const deck = webDeckOf(
      bytesOf(await create({ primaryColor: '#7C2D12', reveal: true })).toString('utf8')
    );
    assert.ok(Object.values(deck.theme.colors).includes('#7C2D12'));
    assert.ok(deck.slides.every(slide => slide.reveal));
  });

  it('reports what the slides cannot show, and refuses a call without slides', async () => {
    const odd = await create({ slides: [{ title: 'A', nonsense: 1, text: 'b' }] });
    assert.match(odd.warnings.join(' '), /nonsense/);
    const none = await create({ slides: '[]' });
    assert.equal(none.success, false);
    assert.match(none.error, /slides/);
  });

  it('offers the slide grammar of create_pptx and its own settings', () => {
    const { properties } = CREATE_WEB_SLIDES_TOOL.parameters;
    assert.match(properties.slides.description, /cards/);
    assert.deepEqual(properties.transition.enum, ['fade', 'slide', 'none']);
    assert.equal(properties.templateFileId, undefined);
  });
});

describe('edit_web_slides', () => {
  it('changes slides, texts and settings under the same name', async () => {
    await create();
    const result = await runEditWebSlides({
      filename: 'library-2027.slides',
      changes: [
        { op: 'delete', slide: 2 },
        { op: 'update', slide: 2, set: { title: 'Visits grew again' } }
      ],
      edits: [{ oldText: '412,000', newText: '450,000' }],
      set: { transition: 'none' },
      ...trusted
    });
    assert.equal(result.success, true, result.error);
    assert.equal(result.edited, 4);
    assert.match(result.message, /^Updated the web deck "library-2027\.slides" \(2 slides\)/);
    const deck = webDeckOf(bytesOf(result).toString('utf8'));
    assert.equal(deck.transition, 'none');
    assert.equal(deck.slides[1].title, 'Visits grew again');
    assert.equal(deck.slides[1].text, '- 450,000 visits');
    assert.equal(deck.language, 'en-US');
  });

  it('keeps the template the deck was made on when another one becomes the default', async () => {
    const { deleteTemplate, saveTemplate } =
      await import('../services/documents/templates/DocumentTemplateService.js');
    const template = id => ({ id, name: { en: id }, enabled: true, default: true });
    await saveTemplate('first', template('first'), { create: true });
    try {
      assert.equal((await create()).template, 'first');
      await saveTemplate('second', template('second'), { create: true });
      const result = await runEditWebSlides({
        filename: 'library-2027.slides',
        set: { footer: 'x' },
        ...trusted
      });
      assert.equal(result.template, 'first', result.error);
    } finally {
      await deleteTemplate('first');
      await deleteTemplate('second');
    }
  });

  it('refuses an edit that changes nothing, or a file that is no web deck', async () => {
    await create();
    const same = await runEditWebSlides({
      filename: 'library-2027.slides',
      set: { transition: 'slide' },
      ...trusted
    });
    assert.match(same.error, /change nothing/);
    const { runCreateFile } = await import('../services/documents/files/fileTools.js');
    await runCreateFile({ name: 'notes.txt', content: 'x', ...trusted });
    const other = await runEditWebSlides({
      filename: 'notes.txt',
      set: { footer: 'x' },
      ...trusted
    });
    assert.match(other.error, /not a web deck/);
  });

  it('reads as the JSON of its slides', async () => {
    const view = sourceViewOf(parseWebSlides(bytesOf(await create()).toString('utf8')));
    assert.equal(view.editTool, 'edit_web_slides');
    assert.equal(JSON.parse(view.text)[2].notes, 'Pause here');
  });
});

describe('a web deck as PowerPoint', () => {
  it('is a file create_pptx could have made, without the web-only fields', async () => {
    const pptx = await pptxOfWebSlides(bytesOf(await create()));
    const source = await readSource(pptx);
    assert.equal(source.tool, 'create_pptx');
    assert.equal(source.args.slides.length, 3);
    assert.equal(source.args.transition, undefined);
    assert.ok(source.args.slides.every(slide => !('reveal' in slide)));
  });

  it('is sent as a download with the name of the deck', async () => {
    const { file } = await create();
    const headers = {};
    let sent;
    const res = {
      setHeader: (name, value) => (headers[name] = value),
      send: body => (sent = body)
    };
    const { data } = heldGeneratedFile(trusted.user, file.id);
    await sendWebSlidesAsPptx(res, { data, mimeType: file.mimeType, name: file.name });
    assert.equal(sent.subarray(0, 2).toString(), 'PK');
    assert.match(headers['Content-Disposition'], /attachment.*library-2027\.pptx/);
    await assert.rejects(
      sendWebSlidesAsPptx(res, { data, mimeType: 'application/pdf', name: 'a.pdf' }),
      { code: 'BAD_REQUEST' }
    );
  });
});

describe('the web-slides skill', () => {
  it('takes the slide rules over from the pptx skill', async () => {
    const { body } = await getSkillContent('web-slides');
    for (const heading of ['What a good slide looks like', 'Slides', 'Design rules']) {
      assert.match(body, new RegExp(`^## ${heading}$`, 'm'));
    }
    assert.ok(!/include-sections|create_pptx|edit_pptx/.test(body));
    assert.ok(!body.includes('Web slides or PowerPoint'));
    const both = await getSkillContent('web-slides', undefined, { available: ['pptx'] });
    assert.match(both.body, /Web slides or PowerPoint/);
  });
});
