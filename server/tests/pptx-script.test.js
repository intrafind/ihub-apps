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

describe('the checks of a scripted deck', () => {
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
