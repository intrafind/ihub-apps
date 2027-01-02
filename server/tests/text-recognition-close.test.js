// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** A text recognition that is closed while it reads: redaction and accessibility repair share it. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { PDFDocument } from 'pdf-lib';
import { startRecognition } from '../services/documents/ocr/textRecognition.js';
import { createScanReader } from '../services/documents/accessibility/scanReader.js';
import { recognisePdfPage } from '../services/guardrails/redaction/ocrPages.js';

/** A white picture of this size. */
const sheet = (width, height) =>
  new Uint8Array(
    Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`), Buffer.alloc(width * height, 255)])
  );
/** Everything nobody caught while `work` ran and shortly after it. */
async function uncaughtIn(work) {
  const found = [];
  const note = error => found.push(String(error));
  const names = ['unhandledRejection', 'uncaughtException'];
  const before = names.map(name => process.listeners(name));
  names.forEach(name => process.removeAllListeners(name).on(name, note));
  try {
    await work();
    await wait(50);
  } finally {
    names.forEach((name, at) => {
      process.removeListener(name, note);
      before[at].forEach(listener => process.on(name, listener));
    });
  }
  return found;
}

describe('a text recognition that is closed', () => {
  it('ends what it is reading with no result, also right after it was asked', async () => {
    const recognition = await startRecognition({ languages: ['deu'] });
    const answers = [];
    const uncaught = await uncaughtIn(async () => {
      const first = recognition.read(sheet(1200, 1600));
      await wait(5);
      const second = recognition.read(sheet(40, 40), { isLine: true });
      await recognition.close();
      answers.push(await first, await second, await recognition.read(sheet(40, 40)));
      await recognition.close();
    });
    assert.deepEqual(uncaught, []);
    assert.deepEqual(answers, [null, null, null]);
  });

  it('hides no error of a recognition that is open', async () => {
    const recognition = await startRecognition({
      createWorker: async () => ({
        recognize: async () => {
          throw new Error('broken');
        },
        terminate: async () => {}
      })
    });
    await assert.rejects(recognition.read(sheet(4, 4)), /broken/);
    await recognition.close();
  });

  it('leaves no late read behind when the time for a page is over', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]).drawText('Die Gemeinde gibt bekannt', { x: 50, y: 700, size: 20 });
    const bytes = new Uint8Array(await doc.save());
    const started = [];
    const start = async options => {
      const recognition = await startRecognition(options);
      started.push(recognition);
      return recognition;
    };
    const uncaught = await uncaughtIn(async () => {
      const reader = createScanReader({ start, pageMs: 400 });
      // The page is given up while its words are read, whenever that is.
      const reading = reader.readScan({ page: 0, bytes, language: 'de' });
      while (!started.length) await wait(5);
      await started[0].close();
      assert.equal(await reading, null);
      await reader.close();
    });
    assert.deepEqual(uncaught, []);
  });

  it('is not taken for a page without text by the redaction', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 100]);
    const createWorker = async () => ({
      recognize: async () => undefined,
      terminate: async () => {}
    });
    await assert.rejects(
      recognisePdfPage(
        new Uint8Array(await doc.save()),
        { page: 0, pageWidth: 200 },
        { createWorker }
      ),
      /ended before/
    );
  });
});
