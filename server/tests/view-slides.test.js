// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `view_slides`: the model looks at a presentation of the chat. When the tool
 * is offered, what the model gets, and that a failing service costs only the look.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import configCache from '../configCache.js';
import { ServiceError } from '../utils/ServiceError.js';
import {
  clearHeldGeneratedFiles,
  holdGeneratedFile
} from '../services/documents/generatedFiles.js';
import { PPTX_MIME } from '../services/documents/pptx/pptxTools.js';
import { clearSlidePdfs, runViewSlides } from '../services/documents/pptx/viewSlides.js';
import { imageLiftSeam } from '../services/loop/seams/imageLiftSeam.js';
import { skillOffered } from '../services/systemSkillFeatures.js';
import { systemSkillToolsFor } from '../services/systemSkillTools.js';
import integrationRegistry from '../services/integrations/definitions/IntegrationRegistry.js';

const user = { id: 'u-view-slides' };
// Not a stored chat: the tool finds the files held for this turn.
const chatId = 'agent:view-slides-test';
const INTEGRATIONS = 'config/integrations.json';

const hold = (name, text = name, mimeType = PPTX_MIME) =>
  holdGeneratedFile({ user, chatId, data: Buffer.from(text), mimeType, name });

/** A conversion that returns a PDF of `pages` pages, and the calls it got. */
function converter(pages) {
  const calls = [];
  const convert = async (data, file, options) => {
    calls.push({ data, file, options });
    const doc = await PDFDocument.create();
    for (let i = 0; i < pages; i += 1) doc.addPage([640, 360]);
    return Buffer.from(await doc.save());
  };
  return { calls, convert };
}

afterEach(() => {
  clearHeldGeneratedFiles();
  clearSlidePdfs();
});

describe('looking at slides', () => {
  it('shows up to four slides in one picture and names the next ones', async () => {
    const file = hold('plan');
    const { calls, convert } = converter(6);
    const first = await runViewSlides({ filename: file.name, user, chatId }, { convert });
    assert.equal(first.success, true, first.error);
    assert.deepEqual(first.slides, [1, 2, 3, 4]);
    assert.equal(first.slideCount, 6);
    assert.equal(first.imageData.format, 'image/png');
    assert.match(first.message, /^Slides 1–4 of 6 of "plan\.pptx", two a row/);
    assert.match(first.message, /slides "5-6" for the next ones\.$/);

    const last = await runViewSlides(
      { filename: file.name, slides: '5-6', user, chatId },
      { convert }
    );
    assert.deepEqual(last.slides, [5, 6]);
    assert.doesNotMatch(last.message, /next ones/);
    assert.equal(calls.length, 1, 'both calls share one conversion');
    assert.deepEqual(calls[0].options, { user });
  });

  it('draws a corrected deck again', async () => {
    const { calls, convert } = converter(1);
    const first = hold('plan', 'first version');
    await runViewSlides({ filename: first.id, user, chatId }, { convert });
    const second = hold('plan', 'second version');
    await runViewSlides({ filename: second.id, user, chatId }, { convert });
    assert.deepEqual(
      calls.map(call => call.data.toString()),
      ['first version', 'second version']
    );
  });

  it('gives the model the picture with the words on how to read it', async () => {
    const file = hold('plan');
    const result = await runViewSlides(
      { filename: file.name, user, chatId },
      { convert: converter(1).convert }
    );
    const outcome = { rawResult: result, message: { role: 'tool', content: '{}' } };
    imageLiftSeam.postTool({}, {}, outcome);
    assert.equal(outcome.message.imageData.base64, result.imageData.base64);
    assert.match(
      outcome.message.content,
      /^Retrieved image: plan\.pptx — slides 1 of 1\nSlide 1 of 1/
    );
    assert.match(outcome.message.content, /cut off/);
  });

  it('says what is wrong with the call: no such slide, no presentation, another chat', async () => {
    const { calls, convert } = converter(2);
    const deck = hold('plan');
    const look = params => runViewSlides({ user, chatId, ...params }, { convert });
    assert.equal(
      (await look({ filename: deck.name, slides: '7' })).error,
      '"plan.pptx" has 2 slides; there is no slide 7.'
    );
    assert.match((await look({ filename: deck.name, slides: 'all' })).error, /"slides" must name/);
    const pdf = hold('report', '%PDF-', 'application/pdf');
    assert.match((await look({ filename: pdf.name })).error, /not a PowerPoint presentation/);
    const other = await look({ filename: deck.name, chatId: 'agent:other' });
    assert.equal(other.success, false);
    assert.equal(calls.length, 1);
  });

  it('goes on without the look when the service fails, and tries again on the next call', async () => {
    const file = hold('plan');
    const failing = async () => {
      throw new ServiceError('SERVICE_UNAVAILABLE', 'http://internal-host is busy');
    };
    const failed = await runViewSlides({ filename: file.name, user, chatId }, { convert: failing });
    assert.equal(failed.success, false);
    assert.match(failed.error, /The presentation is not affected/);
    assert.doesNotMatch(failed.error, /internal-host/);
    const again = await runViewSlides(
      { filename: file.name, user, chatId },
      { convert: converter(1).convert }
    );
    assert.equal(again.success, true);
  });
});

describe('when view_slides is offered', () => {
  const skill = {
    name: 'pptx',
    isSystem: true,
    providedTools: ['create_pptx', 'view_slides']
  };
  const offered = model => systemSkillToolsFor([skill], { model }).map(tool => tool.id);
  const seeing = { supportsImages: true };
  const install = installed => configCache.setCacheEntry(INTEGRATIONS, { installed });
  let definition;

  beforeEach(async () => {
    await integrationRegistry.ensureLoaded?.();
    definition = 'com.intrafind/pdf-conversion';
  });
  afterEach(() => install([]));

  it('needs a conversion service that is switched on, and a model that reads images', () => {
    install([]);
    assert.deepEqual(offered(seeing), ['create_pptx']);
    install([{ id: 'pdf', definition, enabled: false }]);
    assert.deepEqual(offered(seeing), ['create_pptx']);
    install([{ id: 'pdf', definition, enabled: true }]);
    assert.deepEqual(offered(seeing), ['create_pptx', 'view_slides']);
    assert.deepEqual(offered({ supportsImages: false }), ['create_pptx']);
  });

  it('does not bring back the script skill while its feature is off', () => {
    const script = {
      name: 'pptx-script',
      isSystem: true,
      providedTools: ['create_pptx_script', 'view_slides']
    };
    assert.equal(skillOffered(script, {}), false);
    assert.equal(skillOffered(script, { pptxScripts: true }), true);
  });
});
