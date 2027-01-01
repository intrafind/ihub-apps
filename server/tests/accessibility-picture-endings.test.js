// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Every way in which a model can fail to describe a picture. No answer may leave a picture in the
 * reading without words, and nothing is made up: a person is told.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { MAX_ALT_LENGTH } from '../../shared/pdfAccessibility/repair.js';
import { fontProgram } from '../services/documents/accessibility/fontPrograms.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';
import { createPictureDescriber } from '../services/documents/accessibility/service/describePictures.js';
import { picturesOf } from '../services/documents/accessibility/service/pictures.js';
import { renderPreviewPage } from '../services/guardrails/redaction/pdfPages.js';

const answer = (more = {}) => JSON.stringify({ kind: 'content', description: '', ...more });
const DOUBTFUL = answer({ kind: 'decoration', sure: false });
const GOOD = answer({ description: 'Ein Baum vor einem Haus.', sure: true });
const OPEN_DECORATION = { decorative: true, confidence: 0.4, by: 'model' };

/** What is known of a picture after these answers, one for each call, and how often was asked. */
async function wordsAfter(answers, facts = {}) {
  const asked = [];
  const llmClient = {
    async complete({ messages }) {
      const next = answers[asked.length];
      asked.push(messages.at(-1).content);
      if (next instanceof Error) throw next;
      return next?.finishReason ? next : { content: next };
    }
  };
  const describePictures = createPictureDescriber({ llmClient, model: { id: 'eyes' }, user: {} });
  const pictures = [{ id: 1, png: Buffer.from('png'), near: '', facts }];
  const words = await describePictures({ pictures, language: 'de-DE' });
  return { words: words.get(1) ?? null, asked };
}

describe('an answer without a description', () => {
  const empty = {
    'a doubtful decoration': DOUBTFUL,
    'no description': answer({ sure: true }),
    'a blank description': answer({ description: ' \n ', sure: true }),
    'a description of points only': answer({ description: '...', sure: true }),
    'an unknown kind': answer({ kind: 'photo', sure: true }),
    'a chart without a sentence and values': answer({ kind: 'chart', sure: true }),
    'no JSON': 'I cannot help with this picture.',
    'JSON that breaks off': '{"kind":"content","descr',
    'an empty answer': ''
  };
  for (const [name, content] of Object.entries(empty)) {
    it(`is followed by a second question: ${name}`, async () => {
      const { words, asked } = await wordsAfter([content, GOOD]);
      assert.equal(asked.length, 2);
      assert.match(asked[1], /no description that could be used/);
      assert.equal(words.alt, 'Ein Baum vor einem Haus.');
    });

    it(`leaves the picture out, for a person to check, when it was called decoration: ${name}`, async () => {
      const { words, asked } = await wordsAfter([content, DOUBTFUL]);
      assert.equal(asked.length, 2);
      assert.deepEqual(words, OPEN_DECORATION);
    });
  }

  it('is not made up when no answer called it decoration', async () => {
    assert.equal((await wordsAfter([answer(), answer()])).words, null);
  });

  it('quotes the words in the picture instead, and is never sure of that', async () => {
    const facts = { labels: [{ text: 'Rathaus', place: [10, 20] }] };
    const sure = answer({ kind: 'decoration', sure: true });
    for (const answers of [
      [sure, sure],
      [DOUBTFUL, DOUBTFUL],
      [answer(), answer()]
    ]) {
      const { words } = await wordsAfter(answers, facts);
      assert.match(words.alt, /Rathaus/);
      assert.ok(words.confidence < 0.7);
      assert.equal(words.by, 'file');
    }
  });

  it('keeps a first "decoration" when the second call fails', async () => {
    const { words, asked } = await wordsAfter([DOUBTFUL, new Error('down')]);
    assert.equal(asked.length, 2);
    assert.deepEqual(words, OPEN_DECORATION);
  });
});

describe('an answer that needs no second question', () => {
  it('is a sure decoration, or a description', async () => {
    const sure = await wordsAfter([answer({ kind: 'decoration', sure: true })]);
    assert.equal(sure.asked.length, 1);
    assert.deepEqual(sure.words, { decorative: true, by: 'model' });
    assert.equal((await wordsAfter([GOOD])).asked.length, 1);
  });

  it('is a description that is too long: it is cut, not lost', async () => {
    const description = `${'Ein Haus mit vielen Fenstern steht am Fluss. '.repeat(400)}`;
    const { words, asked } = await wordsAfter([answer({ description, sure: true })]);
    assert.equal(asked.length, 1);
    assert.ok(words.alt.length > 100 && words.alt.length <= MAX_ALT_LENGTH);
  });
});

describe('no answer', () => {
  it('says nothing about the picture when the model is down', async () => {
    const { words, asked } = await wordsAfter([new Error('down'), GOOD]);
    assert.equal(asked.length, 1);
    assert.equal(words, null);
  });

  it('says nothing about the picture when a guardrail stopped the call', async () => {
    const { words, asked } = await wordsAfter([{ finishReason: 'guardrail', content: 'x' }, GOOD]);
    assert.equal(asked.length, 1);
    assert.equal(words, null);
  });
});

describe('a picture nobody could describe in the repaired file', async () => {
  const source = await PDFDocument.create();
  const font = await source.embedFont(StandardFonts.Helvetica);
  source.addPage([200, 200]).drawCircle({ x: 100, y: 100, size: 60 });
  const { png } = await renderPreviewPage(await source.save(), { page: 0, width: 200 });
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const plain = await doc.embedFont(font.name);
  for (const [at, text] of ['Die Gemeinde baut ein Haus.', 'Es steht am Fluss.'].entries())
    page.drawText(text, { x: 60, y: 760 - at * 400, size: 11, font: plain });
  page.drawImage(await doc.embedPng(png), { x: 60, y: 480, width: 200, height: 200 });
  const bytes = await doc.save();

  async function repairWith(entry) {
    let plan = null;
    const descriptions = [];
    const describeFigures = async (figures, current) => {
      plan = structuredClone(current);
      if (entry) descriptions.push([figures[0].id, entry]);
      return new Map(descriptions);
    };
    const { reading, report } = await repairPdf(bytes, { fontProgram, describeFigures });
    return {
      figures: reading.filter(({ role }) => role === 'Figure'),
      reasons: report.needsPerson.flatMap(({ reasons }) => reasons),
      pictures: picturesOf({ plan, descriptions })
    };
  }

  it('is not read and flagged when it may be decoration', async () => {
    const { figures, reasons, pictures } = await repairWith(OPEN_DECORATION);
    assert.deepEqual(figures, []);
    assert.deepEqual(reasons, ['picture-text']);
    assert.equal(pictures[0].isOpen, true);
    assert.equal(pictures[0].isDecorative, true);
  });

  it('is not flagged once a person has said that it is decoration', async () => {
    const { figures, reasons, pictures } = await repairWith({ decorative: true, by: 'person' });
    assert.deepEqual(figures, []);
    assert.deepEqual(reasons, []);
    assert.equal(pictures[0].isOpen, false);
  });

  it('stays in the reading, flagged, when nobody answered', async () => {
    const { figures, reasons, pictures } = await repairWith(null);
    assert.equal(figures.length, 1);
    assert.ok(!figures[0].alt);
    assert.deepEqual(reasons, ['picture-text']);
    assert.equal(pictures[0].isOpen, true);
  });
});

describe('an answer that leaves out what the picture shows', () => {
  const has = (legend, numbers, areas) => ({ legend, numbers, areas });
  const title = answer({
    description: 'Karte der Lärmschutzzonen.',
    has: has(true, false, true),
    sure: true
  });
  const facts = { title: 'Lärmschutzzonen', labels: [] };
  const entry = { group: '', text: 'Zone 1', sign: 'rote Fläche' };
  const whole = answer({
    description: 'Karte der Lärmschutzzonen. Zone 1 umgibt den Flughafen im Süden der Stadt.',
    legend: [entry],
    has: has(true, false, true),
    sure: true
  });

  it('is asked for once more, with what is missing', async () => {
    const { words, asked } = await wordsAfter([title, whole], facts);
    assert.equal(asked.length, 2);
    assert.match(asked[1], /left out: the legend: each .*; which areas or places are marked/);
    assert.match(words.alt, /Zone 1 umgibt den Flughafen/);
    assert.match(words.alt, /Legende/);
  });

  it('goes to a person when the second one is no better', async () => {
    for (const second of [title, 'nothing', new Error('gone')]) {
      const { words, asked } = await wordsAfter([title, second], facts);
      assert.equal(asked.length, 2);
      assert.match(words.alt, /^Karte der Lärmschutzzonen\./);
      assert.ok(words.confidence < 0.7);
    }
  });

  it('is taken as it is when it says what it has', async () => {
    assert.equal((await wordsAfter([whole], facts)).asked.length, 1);
    const plain = answer({ description: 'Ein Foto.', has: has(false, false, false), sure: true });
    assert.equal((await wordsAfter([plain])).asked.length, 1);
  });

  it('is taken as it is when it does not say at all what the picture has', async () => {
    for (const nothing of [null, undefined, 'x', []]) {
      const { words, asked } = await wordsAfter([
        answer({ description: 'Ein Foto.', has: nothing, sure: true })
      ]);
      assert.equal(asked.length, 1);
      assert.match(words.alt, /^Ein Foto/);
    }
  });

  it('is a chart without its values, or without the highest one', async () => {
    const value = (category, size) => ({ series: '', category, value: size, from: 'estimate' });
    const chart = values =>
      answer({ kind: 'chart', description: 'Die Zahl der Gäste steigt.', values, sure: true });
    const none = await wordsAfter([chart([]), chart([value('2020', '5')])]);
    assert.match(none.asked[1], /left out: all values of the chart/);
    assert.match(none.words.alt, /2020/);
    const bars = { isUpright: true, rows: [{ series: '', highest: ['Mai'], lowest: ['Juni'] }] };
    const labels = [{ text: 'Mai', place: [1, 2] }];
    const low = chart([value('Juni', '5'), value('Juli', '6')]);
    const { words, asked } = await wordsAfter([low, low], { bars, labels });
    assert.match(asked[1], /left out: the value of the highest bar, at "Mai"/);
    assert.ok(words.confidence < 0.7);
  });
});
