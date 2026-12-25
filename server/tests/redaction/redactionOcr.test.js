// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The redaction app, slice 5 (#4436): scanned PDF pages.
 *
 * Pinned here: a page without text is read with text recognition
 * (tesseract.js, with the language data that ships with iHub, no download);
 * its words get boxes on the page, so personal data on a scan is found,
 * shown and burnt in like on any other page; the user is told to check
 * those pages; and an admin can switch the recognition off, which leaves
 * the page unsearched with the old warning.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { runHandler } from '../helpers/runHandler.js';
import { startTestStorage } from '../helpers/testStorage.js';

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-redaction-ocr-')));
fs.mkdirSync(path.join(ROOT, 'contents', 'config'), { recursive: true });
process.env.APP_ROOT_DIR = ROOT;
process.env.CONTENTS_DIR = 'contents';

const { default: registerRoutes } = await import('../../routes/redactionRoutes.js');
const { default: configCache } = await import('../../configCache.js');
const { default: tokenStorageService } = await import('../../services/TokenStorageService.js');
const store = await import('../../services/guardrails/redaction/redactionStore.js');
const service = await import('../../services/guardrails/redaction/RedactionJobService.js');
const pdfPages = await import('../../services/guardrails/redaction/pdfPages.js');
const ocrPages = await import('../../services/guardrails/redaction/ocrPages.js');
const { getContentsPath } = await import('../../utils/contentsPath.js');

const routes = [];
const recorder = Object.fromEntries(
  ['get', 'post', 'patch', 'delete'].map(method => [
    method,
    (routePath, ...handlers) => routes.push({ method, routePath, handlers })
  ])
);
registerRoutes(recorder);
service._stopRedactionSweep();

const APP = {
  id: 'redact-document',
  type: 'redaction',
  enabled: true,
  redactionConfig: {
    engines: ['patterns'],
    outputs: ['blackOut', 'labels'],
    maxFileSizeMB: 5,
    maxPages: 3,
    pdfDpi: 100,
    retentionHours: 24
  }
};

const ANNA = {
  id: 'anna',
  username: 'anna',
  groups: ['users'],
  permissions: { apps: new Set(['*']) }
};

const EMAIL = 'jana.weber@example.com';

/** A scan: a page of printed text, drawn as a picture into a PDF without text. */
async function scannedPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText('Lease between Jana Weber and Example Homes.', { x: 60, y: 760, size: 14, font });
  page.drawText(`Mail: ${EMAIL}, phone +49 89 1234567`, { x: 60, y: 730, size: 14, font });
  const { png } = await pdfPages.renderPreviewPage(await doc.save(), { page: 0, width: 1240 });
  const scan = await PDFDocument.create();
  const picture = await scan.embedPng(png);
  scan.addPage([595, 842]).drawImage(picture, { x: 0, y: 0, width: 595, height: 842 });
  return Buffer.from(await scan.save());
}

function route(method, pattern) {
  const found = routes.find(
    entry => entry.method === method && entry.routePath.endsWith(`/api/redaction-jobs${pattern}`)
  );
  assert.ok(found, `${method} ${pattern} must be registered`);
  return found;
}

function makeResponse() {
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = code => {
    res.statusCode = code;
    return res;
  };
  res.json = value => {
    res.body = value;
    return res;
  };
  res.send = value => {
    res.body = value;
    return res;
  };
  res.end = () => res;
  res.setHeader = (name, value) => {
    res.headers[String(name).toLowerCase()] = value;
    return res;
  };
  res.set = res.setHeader;
  res.location = value => res.setHeader('location', value);
  return res;
}

async function call(method, pattern, { user = ANNA, body, params = {}, query = {}, file } = {}) {
  const req = {
    method: method.toUpperCase(),
    params,
    body,
    query,
    file,
    headers: {},
    get: () => undefined,
    is: () => false,
    user,
    ip: '127.0.0.1',
    originalUrl: `/api/redaction-jobs${pattern}`
  };
  const res = makeResponse();
  const { handlers } = route(method, pattern);
  await runHandler(handlers[handlers.length - 1], req, res);
  return res;
}

function upload(buffer, name = 'contract.pdf') {
  return call('post', '', {
    body: { appId: APP.id },
    file: { buffer, originalname: name, size: buffer.length }
  });
}

async function settled(id, wanted = ['review', 'ready', 'failed']) {
  for (let i = 0; i < 6000; i += 1) {
    const res = await call('get', '/:id', { params: { id } });
    if (wanted.includes(res.body?.state)) return res.body;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('The job did not settle');
}

let storage;
let scan;
const originalApp = configCache.getAppForRequest;
const originalGuardrails = configCache.getGuardrails;

before(async () => {
  storage = await startTestStorage({ prefix: 'ihub-redaction-ocr-storage-' });
  await tokenStorageService.initializeEncryptionKey();
  configCache.getAppForRequest = appId => (String(appId).toLowerCase() === APP.id ? APP : null);
  configCache.getGuardrails = () => ({ version: 1, guardrails: [] });
  scan = await scannedPdf();
});

after(async () => {
  configCache.getAppForRequest = originalApp;
  configCache.getGuardrails = originalGuardrails;
  await storage.stop();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

beforeEach(async () => {
  delete APP.redactionConfig.ocr;
  for await (const job of store.allJobs()) {
    await store.deleteJobDocument(job.id);
    await store.removeJobFiles(job.id);
  }
});

describe('text recognition', () => {
  it('gives each character of a word a share of the word box, as fractions of the page', () => {
    const read = ocrPages.textOfLines(
      [
        {
          words: [
            { text: 'Jana', bbox: { x0: 100, y0: 100, x1: 140, y1: 120 } },
            { text: 'Weber', bbox: { x0: 150, y0: 100, x1: 200, y1: 120 } }
          ]
        },
        { words: [{ text: ' ', bbox: { x0: 0, y0: 0, x1: 1, y1: 1 } }] },
        { words: [{ text: 'Mail', bbox: { x0: 100, y0: 200, x1: 140, y1: 220 } }] }
      ],
      1000,
      2000
    );
    assert.equal(read.text, 'Jana Weber\nMail\n');
    assert.equal(read.boxes.length, read.text.length);
    assert.equal(read.boxes[4], null, 'the space between words has no box');
    const [left, top, right, bottom] = read.boxes[0];
    // The word grows by 15 % of its height on each side (3 px), then splits in four.
    assert.ok(
      Math.abs(left - 0.097) < 1e-9 && Math.abs(right - 0.1085) < 1e-9,
      String(read.boxes[0])
    );
    assert.ok(Math.abs(top - 0.0485) < 1e-9 && Math.abs(bottom - 0.0615) < 1e-9);
    assert.ok(read.boxes[3][2] > 0.14, 'the last letter reaches the end of the word');
  });

  it("uses the letters' own boxes when there is one per letter, joined halfway", () => {
    const read = ocrPages.textOfLines(
      [
        {
          words: [
            {
              text: 'Wi',
              bbox: { x0: 100, y0: 100, x1: 140, y1: 120 },
              symbols: [
                { text: 'W', bbox: { x0: 100, y0: 100, x1: 125, y1: 120 } },
                { text: 'i', bbox: { x0: 131, y0: 100, x1: 140, y1: 120 } }
              ]
            },
            {
              text: '7.',
              bbox: { x0: 200, y0: 100, x1: 230, y1: 120 },
              symbols: [
                { text: '7', bbox: { x0: 200, y0: 100, x1: 222, y1: 120 } },
                { text: '.', bbox: { x0: 212, y0: 100, x1: 230, y1: 120 } }
              ]
            }
          ]
        }
      ],
      1000,
      1000
    );
    const spans = read.boxes
      .filter(Boolean)
      .map(box => [box[0], box[2]].map(value => Math.round(value * 1000)));
    assert.deepEqual(spans, [
      [97, 128],
      [128, 143],
      // Letters that overlap share the box of both.
      [197, 233],
      [197, 233]
    ]);
  });

  it('reads a scanned page with the shipped language data', async () => {
    const page = await ocrPages.recognisePdfPage(scan, { page: 0, pageWidth: 595 });
    assert.match(page.text, /Jana Weber/);
    assert.ok(page.text.includes(EMAIL), page.text);
    assert.equal(page.boxes.length, page.text.length);
    const box = page.boxes[page.text.indexOf('Jana')];
    // Near the top left of the page, where it was printed.
    assert.ok(box[0] > 0.05 && box[0] < 0.4 && box[1] > 0.05 && box[1] < 0.15, String(box));
    // The language data is set up in iHub's data folder, not the system temp folder.
    assert.equal(ocrPages.languageDirOf(), getContentsPath(...ocrPages.OCR_LANGUAGE_DIR));
  });
});

describe('a scanned PDF from upload to download', () => {
  it('finds the data on the scan, warns, and burns it in', async () => {
    const created = await upload(scan, 'lease.pdf');
    assert.equal(created.statusCode, 202, JSON.stringify(created.body));
    const job = await settled(created.body.id);
    assert.equal(job.state, 'review', JSON.stringify(job));
    assert.deepEqual(
      job.warnings.map(warning => warning.code),
      ['ocrPages']
    );
    assert.deepEqual(job.warnings[0].pages, [1]);
    assert.equal(job.pages[0].ocr, true);
    const findings = (await call('get', '/:id/findings', { params: { id: job.id } })).body.items;
    const email = findings.find(finding => finding.text === EMAIL);
    assert.ok(email, JSON.stringify(findings.map(finding => finding.text)));
    assert.equal(email.boxes.length, 1, 'one word, one box on the page');
    assert.equal(email.boxes[0].page, 1);

    const applied = await call('post', '/:id/_apply', {
      params: { id: job.id },
      body: { output: 'blackOut', deleteOriginal: false }
    });
    assert.equal(applied.statusCode, 202, JSON.stringify(applied.body));
    const ready = await settled(job.id, ['ready', 'failed']);
    assert.equal(ready.state, 'ready', JSON.stringify(ready));
    const result = await call('get', '/:id/result', { params: { id: job.id } });
    const reread = await ocrPages.recognisePdfPage(Buffer.from(result.body), {
      page: 0,
      pageWidth: 595
    });
    assert.ok(!reread.text.includes('example.com'), reread.text);
    assert.match(reread.text, /Lease between/, 'the rest of the page stays readable');
  });

  it('leaves a scan unsearched when the admin switched recognition off', async () => {
    APP.redactionConfig.ocr = false;
    const created = await upload(scan, 'lease.pdf');
    const job = await settled(created.body.id);
    assert.equal(job.state, 'review', JSON.stringify(job));
    assert.deepEqual(
      job.warnings.map(warning => warning.code),
      ['scannedPages']
    );
    assert.equal(job.pages[0].ocr, undefined);
  });
});
