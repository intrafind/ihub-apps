// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Presentations from a PptxGenJS script (`create_pptx_script`): the child
 * process that runs the script and what it may not reach, the checks of the
 * deck it builds, the brand the script gets, and the Preview feature the
 * tool needs.
 *
 * Run: node --test server/tests/pptx-script.test.js
 */
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-pptx-script-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');
after(() => fsSync.rmSync(baseDir, { recursive: true, force: true }));

const { hostArguments, runSlideScript } =
  await import('../services/documents/pptxScript/scriptRunner.js');
const { scriptDeckWarnings } = await import('../services/documents/pptxScript/scriptChecks.js');
const { pptxScriptsEnabled, scriptBrandFor } =
  await import('../services/documents/pptxScript/pptxScriptTools.js');
const { systemSkillToolsFor } = await import('../services/systemSkillTools.js');
const { skillOffered } = await import('../services/systemSkillFeatures.js');

const SIZE = { width: 13.333, height: 7.5 };
const fails = async (script, pattern, options = {}) =>
  assert.rejects(runSlideScript({ script, size: SIZE, ...options }), error => {
    assert.match(error.message, pattern);
    return true;
  });

describe('the script host', () => {
  it('runs a script and returns the deck it built, with its log', async () => {
    const { buffer, slides, log } = await runSlideScript({
      size: SIZE,
      brand: { colors: { accent1: '0F766E' } },
      script: `
        const s = pres.addSlide();
        s.addText('Hello', { x: 0.5, y: 0.5, w: 6, h: 1, color: brand.colors.accent1 });
        s.addChart(pres.ChartType.bar, [{ name: 'A', labels: ['x', 'y'], values: [1, 2] }], { x: 1, y: 2, w: 6, h: 4 });
        console.log('slides', pres.slides.length);
      `
    });
    assert.equal(slides, 1);
    assert.deepEqual(log, ['slides 1']);
    const zip = await JSZip.loadAsync(buffer);
    assert.match(await zip.file('ppt/slides/slide1.xml').async('string'), /0F766E/);
    assert.ok(zip.file('ppt/charts/chart1.xml'));
    // The slide size is the template's.
    assert.match(
      await zip.file('ppt/presentation.xml').async('string'),
      /<p:sldSz cx="12191695" cy="6858000"/
    );
  });

  it('gives the script no buffers, whose memory lies outside the heap limit', async () => {
    const { log } = await runSlideScript({
      size: SIZE,
      script: `
        pres.addSlide();
        console.log(typeof ArrayBuffer, typeof Uint8Array, typeof WebAssembly, typeof SharedArrayBuffer);
      `
    });
    assert.deepEqual(log, ['undefined undefined undefined undefined']);
  });

  it('runs under the permission model with no network permission', () => {
    const args = hostArguments();
    assert.ok(args.includes('--permission'));
    assert.ok(args.includes('--disallow-code-generation-from-strings'));
    assert.ok(
      !args.some(arg => /--allow-(net|child-process|worker|addons|wasi|fs-write)/.test(arg))
    );
  });

  it('names the line of a failing script and returns its log', async () => {
    await assert.rejects(
      runSlideScript({
        size: SIZE,
        script: "console.log('before');\nconst s = pres.addSlide();\ns.nope();"
      }),
      error => {
        assert.equal(error.code, 'invalid');
        assert.match(error.message, /at line 3: s\.nope is not a function/);
        assert.deepEqual(error.details, { log: ['before'] });
        return true;
      }
    );
  });

  it('reports a syntax error and a script that adds no slides', async () => {
    await fails('const = 1;', /Syntax error/);
    await fails('const x = 1;', /added no slides/);
  });

  it('gives the script no require, process, eval or network', async () => {
    await fails('require("fs")', /require is not defined/);
    await fails('process.exit(1)', /process is not defined/);
    await fails(
      'pres.constructor.constructor("return process")()',
      /Code generation from strings disallowed/
    );
    await fails(
      'await fetch("https://example.com")',
      /fetch is not defined|Network access is not available/
    );
  });

  it('refuses images from files or URLs and a script that saves the deck itself', async () => {
    await fails(
      'pres.addSlide().addImage({ path: "/etc/passwd", x: 0, y: 0, w: 1, h: 1 })',
      /"path" \(files and URLs\) is not available/
    );
    await fails('pres.addSlide(); await pres.writeFile({ fileName: "x.pptx" })', /saved for you/);
  });

  it('stops a script that runs too long', async () => {
    await assert.rejects(
      runSlideScript({ size: SIZE, script: 'while (true) {}', timeoutMs: 3000 }),
      error => {
        assert.ok(['timeout', 'invalid'].includes(error.code));
        assert.match(error.message, /timed out|longer than/i);
        return true;
      }
    );
  });
});

describe('what the host puts right in a script', () => {
  const slideOf = async (script, options = {}) => {
    const { buffer, warnings } = await runSlideScript({ size: SIZE, script, ...options });
    const zip = await JSZip.loadAsync(buffer);
    return { buffer, warnings, xml: await zip.file('ppt/slides/slide1.xml').async('string') };
  };
  const box = xml => {
    const m = /<a:xfrm([^>]*)><a:off x="(\d+)" y="(\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"/.exec(
      xml.slice(xml.indexOf('<p:cxnSp>') < 0 ? xml.indexOf('<p:sp>') : xml.indexOf('<p:cxnSp>'))
    );
    return { flips: m[1], rect: m.slice(2).map(v => Number(v) / 914400) };
  };

  it('draws a line with an end point there, not across the slide', async () => {
    const flat = box(
      (
        await slideOf(`pres.addSlide().addShape(pres.ShapeType.line,
        { x: 1, y: 2, x2: 5, y2: 2, line: { color: '333333', width: 1 } });`)
      ).xml
    );
    assert.deepEqual(flat.rect, [1, 2, 4, 0]);
    const up = box(
      (
        await slideOf(`pres.addSlide().addShape(pres.ShapeType.line,
        { x: 1, y: 4, x2: 3, y2: 3, line: { color: '333333', width: 1 } });`)
      ).xml
    );
    assert.deepEqual(up.rect, [1, 3, 2, 1]);
    assert.match(up.flips, /flipV="1"/);
  });

  it('makes typed bullets real ones, with one set of paragraph properties', async () => {
    const { xml } = await slideOf(`pres.addSlide().addText([
      { text: '• First ', options: {} },
      { text: 'point', options: { bold: true, breakLine: true } },
      { text: '• Second' }
    ], { x: 1, y: 1, w: 6, h: 2 });`);
    assert.match(xml, /<a:buChar/);
    assert.ok(!/<a:t>•/.test(xml));
    for (const paragraph of xml.match(/<a:p>.*?<\/a:p>/gs)) {
      assert.ok((paragraph.match(/<a:pPr/g) || []).length <= 1);
    }
  });

  it('gives the script a kit that lays out whole slides without a warning', async () => {
    const { brand } = await scriptBrandFor({}, undefined);
    const { buffer, warnings, xml } = await slideOf(
      `
        const { slide, area } = kit.slide({ kicker: 'Plan', title: 'The library opens in three steps' });
        const [top, bottom] = kit.rows(area, [2, 1]);
        const [cards, chart] = kit.columns(top, [3, 2]);
        kit.chart(slide, chart, { type: 'column', categories: ['2025', '2026'], values: [378, 412] });
        kit.cards(slide, cards, [
          { title: 'Build', text: 'The walls and the roof stand by the end of June, one month before the first move.', icon: 'home', tone: 'green' },
          { title: 'Fill', text: 'Forty thousand books move in over the summer, sorted by floor and by subject.', icon: 'book-open' },
          { title: 'Open', text: 'Doors open in September, with longer hours in the evening and on Saturdays.', tone: 'dark' }
        ]);
        kit.banner(slide, bottom, { title: 'Next', text: 'Approve the plan in March.' });
      `,
      { brand }
    );
    assert.deepEqual(warnings, []);
    assert.match(xml, /The library opens in three steps/);
    assert.deepEqual(await scriptDeckWarnings(buffer), []);
  });
});

describe('the checks of a scripted deck', () => {
  it('report a line through text and text that cannot be read on its box', async () => {
    const { buffer } = await runSlideScript({
      size: SIZE,
      script: `
        const s = pres.addSlide();
        s.addText('A sentence that fills this box from left to right', { x: 1, y: 1, w: 5, h: 1, fontSize: 18 });
        s.addShape(pres.ShapeType.line, { x: 0.8, y: 1.5, w: 6, h: 0, line: { color: '333333', width: 1 } });
        s.addText('Dark on dark', { x: 1, y: 4, w: 5, h: 1, fontSize: 18, color: '8B0000', fill: { color: '1E1E1E' } });
      `
    });
    const warnings = (await scriptDeckWarnings(buffer)).join('\n');
    assert.match(warnings, /^Slide 1: .*line.*A sentence/im);
    assert.match(warnings, /^Slide 1: .*Dark on dark/im);
  });

  it('say nothing about text beside the boxes, or a line that rises past a text', async () => {
    const { buffer } = await runSlideScript({
      size: SIZE,
      script: `
        const { slide, area } = kit.slide({ title: 'Two columns' });
        const [left, right] = kit.columns(area, [1, 1]);
        kit.cards(slide, left, [{ title: 'One', text: 'First point.' }, { title: 'Two', text: 'Second point.' }]);
        kit.text(slide, right, ['The first reason, in a sentence.', 'The second reason, in a sentence.']);
        const other = pres.addSlide();
        other.addText('Upper left corner', { x: 1, y: 1, w: 3, h: 1.2, fontSize: 40 });
        other.addShape(pres.ShapeType.line, { x: 1, y: 1, w: 8, h: 5, flipV: true, line: { color: '000000', width: 1 } });
      `
    });
    const warnings = (await scriptDeckWarnings(buffer)).join('\n');
    assert.doesNotMatch(warnings, /of the slide is empty/);
    assert.doesNotMatch(warnings, /runs across/);
  });

  it('stay quick on a slide with thousands of texts', async () => {
    const { buffer } = await runSlideScript({
      size: SIZE,
      script: `
        const s = pres.addSlide();
        for (let i = 0; i < 4000; i += 1) s.addText('t' + i, { x: (i % 80) / 7, y: Math.floor(i / 80) / 8, w: 0.1, h: 0.1 });
      `
    });
    // Without the limit, the pairs alone take seconds and hundreds of megabytes.
    const before = process.memoryUsage().heapUsed;
    const warnings = await scriptDeckWarnings(buffer);
    assert.ok(process.memoryUsage().heapUsed - before < 400e6);
    assert.ok(!warnings.some(w => /on top of each other/.test(w)));
  });

  it('report shapes beyond the slide, tiny text and unfinished text', async () => {
    const { buffer } = await runSlideScript({
      size: SIZE,
      script: `
        const s = pres.addSlide();
        s.addShape(pres.ShapeType.rect, { x: 12, y: 1, w: 3, h: 1, fill: { color: 'FF0000' } });
        s.addText('TODO later', { x: 1, y: 3, w: 3, h: 1, fontSize: 8 });
        pres.addSlide().addText('Fine', { x: 1, y: 1, w: 4, h: 1, fontSize: 18 });
      `
    });
    const warnings = await scriptDeckWarnings(buffer);
    assert.equal(warnings.length, 3);
    assert.match(warnings[0], /^Slide 1: .* reaches beyond the slide \(13\.33 × 7\.50 in\)/);
    assert.match(warnings[1], /^Slide 1: text at 8 pt is too small/);
    assert.match(warnings[2], /^Slide 1: "TODO" looks unfinished/);
  });
});

describe('the brand a script gets', () => {
  it("carries the template's colours, fonts, tones and slide size", async () => {
    const { brand, size } = await scriptBrandFor({}, undefined);
    assert.equal(size.width, 13.333);
    assert.equal(size.height, 7.5);
    assert.match(brand.colors.accent1, /^[0-9A-F]{6}$/);
    assert.ok(brand.fonts.heading && brand.fonts.body);
    assert.match(brand.highlight, /^[0-9A-F]{6}$/);
    assert.ok(Object.keys(brand.hues).length > 0);
    for (const tone of ['light', 'dark', 'accent']) {
      assert.match(brand.tones[tone].fill, /^[0-9A-F]{6}$/);
      assert.match(brand.tones[tone].text, /^[0-9A-F]{6}$/);
    }
  });
});

describe('the Preview feature', () => {
  it('is off by default, and the tool is offered only while it is on', () => {
    assert.equal(pptxScriptsEnabled({}), false);
    assert.equal(pptxScriptsEnabled({ pptxScripts: true }), true);
    const skill = { name: 'pptx-script', isSystem: true, providedTools: ['create_pptx_script'] };
    assert.deepEqual(systemSkillToolsFor([skill]), []);
  });

  it('hides the pptx-script skill while the feature is off, and no other skill', () => {
    const skill = { name: 'pptx-script', isSystem: true, providedTools: ['create_pptx_script'] };
    assert.equal(skillOffered(skill, {}), false);
    assert.equal(skillOffered(skill, { pptxScripts: true }), true);
    assert.equal(
      skillOffered(
        { name: 'pptx', isSystem: true, providedTools: ['create_pptx', 'edit_pptx'] },
        {}
      ),
      true
    );
    assert.equal(skillOffered({ name: 'mine' }, {}), true);
  });
});
