// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The redaction app, slice 2 (#4436): PDF files from upload to download.
 *
 * Pinned here: the pages are read with a box for every character, form field
 * values and turned pages included; the review gets each finding's boxes and
 * a picture of each page; a box can be drawn on a page; the result is
 * pictures only, at the pages' sizes, with every redacted character black
 * and nothing of the redacted text left; labels are written in the boxes; a
 * password-protected, broken or too long PDF is refused at the upload; and a
 * downloaded job keeps neither the original nor its text.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { PNG } from 'pngjs';
import { runHandler } from '../helpers/runHandler.js';
import { startTestStorage } from '../helpers/testStorage.js';

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-redaction-pdf-')));
fs.mkdirSync(path.join(ROOT, 'contents', 'config'), { recursive: true });
process.env.APP_ROOT_DIR = ROOT;
process.env.CONTENTS_DIR = 'contents';

const { default: registerRoutes } = await import('../../routes/redactionRoutes.js');
const { default: configCache } = await import('../../configCache.js');
const { default: tokenStorageService } = await import('../../services/TokenStorageService.js');
const store = await import('../../services/guardrails/redaction/redactionStore.js');
const service = await import('../../services/guardrails/redaction/RedactionJobService.js');
const pdfPages = await import('../../services/guardrails/redaction/pdfPages.js');
const pdfDocument = await import('../../services/guardrails/redaction/pdfDocument.js');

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

const EMAIL = 'anna.schmidt@example.com';
const IBAN = 'DE89370400440532013000';

/** Two pages: printed text and a filled form field, then a page turned by 90°. */
async function contractPdf({ pages = 2 } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const first = doc.addPage([595, 842]);
  first.drawText('Contract between Anna Schmidt and the firm.', { x: 50, y: 780, size: 12, font });
  first.drawText(`Mail: ${EMAIL}, phone +49 89 1234567`, { x: 50, y: 760, size: 12, font });
  const field = doc.getForm().createTextField('iban');
  field.setText(IBAN);
  field.addToPage(first, { x: 50, y: 700, width: 250, height: 20 });
  for (let index = 1; index < pages; index += 1) {
    const page = doc.addPage([595, 842]);
    page.setRotation(degrees(90));
    page.drawText(`Page ${index + 1} mentions Anna Schmidt again.`, {
      x: 50,
      y: 780,
      size: 12,
      font
    });
  }
  return Buffer.from(await doc.save());
}

/** A PDF protected with a password (standard security handler, revision 2). */
function encryptedPdf() {
  const hex = 'ab'.repeat(32);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
    `<< /Filter /Standard /V 1 /R 2 /O <${hex}> /U <${hex}> /P -4 >>`
  ];
  let body = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  const id = 'cd'.repeat(16);
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Encrypt 4 0 R /ID [<${id}> <${id}>] >>\n`;
  body += `startxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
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
  for (let i = 0; i < 400; i += 1) {
    const res = await call('get', '/:id', { params: { id } });
    if (wanted.includes(res.body?.state)) return res.body;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('The job did not settle');
}

async function findingsOf(id) {
  const res = await call('get', '/:id/findings', { params: { id } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  return res.body.items;
}

async function applyAndRead(id, output) {
  const applied = await call('post', '/:id/_apply', {
    params: { id },
    body: { output, deleteOriginal: false }
  });
  assert.equal(applied.statusCode, 202, JSON.stringify(applied.body));
  const ready = await settled(id, ['ready', 'failed']);
  assert.equal(ready.state, 'ready', JSON.stringify(ready));
  const result = await call('get', '/:id/result', { params: { id } });
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers['content-type'], 'application/pdf');
  return Buffer.from(result.body);
}

/** How many of the boxes are not all black in the result's page. */
async function notBlack(pdf, page, boxes) {
  const drawn = await pdfPages.drawRedactedPage(pdf, { page, dpi: 100, cover: [], hidden: boxes });
  return drawn.uncovered;
}

let storage;
const originalApp = configCache.getAppForRequest;
const originalGuardrails = configCache.getGuardrails;

before(async () => {
  storage = await startTestStorage({ prefix: 'ihub-redaction-pdf-storage-' });
  await tokenStorageService.initializeEncryptionKey();
  configCache.getAppForRequest = appId => (String(appId).toLowerCase() === APP.id ? APP : null);
  configCache.getGuardrails = () => ({ version: 1, guardrails: [] });
});

after(async () => {
  configCache.getAppForRequest = originalApp;
  configCache.getGuardrails = originalGuardrails;
  await storage.stop();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

beforeEach(async () => {
  for await (const job of store.allJobs()) {
    await store.deleteJobDocument(job.id);
    await store.removeJobFiles(job.id);
  }
});

describe('PDF pages', () => {
  it('reads every character with its box, form values and turned pages included', async () => {
    const layout = await pdfPages.readPdfLayout(await contractPdf());
    assert.equal(layout.pageCount, 2);
    const [first, second] = layout.pages;
    assert.match(first.text, /anna\.schmidt@example\.com/);
    assert.ok(first.text.includes(IBAN), 'the value of the form field is text of the page');
    assert.equal(first.text.length, first.boxes.length);
    const at = first.text.indexOf('Anna');
    const box = first.boxes[at];
    // Near the top left of an upright page.
    assert.ok(box[0] > 0.05 && box[0] < 0.3 && box[1] < 0.1, JSON.stringify(box));
    // A page turned by 90° is wide, and its text runs down the right side.
    assert.ok(second.width > second.height);
    const turned = second.boxes[second.text.indexOf('Anna')];
    assert.ok(turned[0] > 0.8, JSON.stringify(turned));
  });

  it('paints boxes black and tells which characters are still visible', async () => {
    const pdf = await contractPdf({ pages: 1 });
    const layout = await pdfPages.readPdfLayout(pdf);
    const page = layout.pages[0];
    const start = page.text.indexOf(EMAIL);
    const chars = page.boxes.slice(start, start + EMAIL.length).filter(Boolean);
    const painted = await pdfPages.drawRedactedPage(pdf, {
      page: 0,
      dpi: 100,
      cover: chars,
      hidden: chars
    });
    assert.equal(painted.uncovered, 0);
    const unpainted = await pdfPages.drawRedactedPage(pdf, {
      page: 0,
      dpi: 100,
      cover: [],
      hidden: chars
    });
    assert.ok(unpainted.uncovered > 0);
  });

  it('joins the pages into one text and finds the boxes of a range, line by line', async () => {
    const layout = await pdfPages.readPdfLayout(await contractPdf());
    const doc = pdfDocument.joinLayout(layout);
    assert.equal(doc.pages.length, 2);
    assert.equal(doc.text.slice(doc.pages[1].start, doc.pages[1].end), layout.pages[1].text);
    const start = doc.text.indexOf(EMAIL);
    const places = pdfDocument.boxesOfRange(doc, start, start + EMAIL.length);
    assert.deepEqual([...places.keys()], [0]);
    assert.equal(places.get(0).rects.length, 1, 'one line, one box');
    assert.equal(places.get(0).chars.length, EMAIL.length);
    const stored = pdfDocument.boxesFromBytes(pdfDocument.boxesToBytes(doc.boxes));
    assert.deepEqual([...stored.slice(0, 40)], [...doc.boxes.slice(0, 40)]);
  });
});

describe('the check of a PDF result', () => {
  it('counts a box that lies over blank paper, not over its character', async () => {
    const pdf = await contractPdf({ pages: 1 });
    const page = (await pdfPages.readPdfLayout(pdf)).pages[0];
    const start = page.text.indexOf(EMAIL);
    const chars = page.boxes.slice(start, start + EMAIL.length).filter(Boolean);
    const inPlace = await pdfPages.drawRedactedPage(pdf, {
      page: 0,
      dpi: 100,
      cover: chars,
      hidden: chars,
      inked: chars
    });
    assert.equal(inPlace.blank, 0);
    // The same boxes half a page lower: painted black, but over nothing.
    const moved = chars.map(([x0, y0, x1, y1]) => [x0, y0 + 0.5, x1, y1 + 0.5]);
    const misplaced = await pdfPages.drawRedactedPage(pdf, {
      page: 0,
      dpi: 100,
      cover: moved,
      hidden: moved,
      inked: moved
    });
    assert.equal(misplaced.uncovered, 0, 'the black read-back alone would pass');
    assert.equal(misplaced.blank, moved.length);
  });

  it('counts the characters of a finding that have no box', async () => {
    const doc = pdfDocument.joinLayout(await pdfPages.readPdfLayout(await contractPdf()));
    const start = doc.text.indexOf(EMAIL);
    const end = start + EMAIL.length;
    assert.equal(pdfDocument.inkOfRange(doc, doc.text, start, end).missing, 0);
    // Two characters lose their box, as when pdfium has none for a glyph.
    doc.boxes.fill(0xffff, (start + 3) * 4, (start + 5) * 4);
    const ink = pdfDocument.inkOfRange(doc, doc.text, start, end);
    assert.equal(ink.missing, 2);
    assert.equal(ink.byPage.get(0).length, EMAIL.length - 2);
  });

  it('writes a page without colour in grey', async () => {
    const pdf = await contractPdf({ pages: 1 });
    const grey = await pdfPages.drawRedactedPage(pdf, { page: 0, dpi: 50, cover: [], hidden: [] });
    assert.equal(grey.gray, true);
    const doc = await PDFDocument.create();
    doc
      .addPage([200, 200])
      .drawRectangle({ x: 10, y: 10, width: 50, height: 50, color: rgb(1, 0, 0) });
    const red = await pdfPages.drawRedactedPage(Buffer.from(await doc.save()), {
      page: 0,
      dpi: 50,
      cover: [],
      hidden: []
    });
    assert.equal(red.gray, false);
    const built = await pdfDocument.buildRedactedPdf([grey, red]);
    const read = await pdfPages.readPdfLayout(built);
    assert.equal(read.pageCount, 2);
  });

  it('takes a picture of a page with a few stamped words for a scan', async () => {
    const png = new PNG({ width: 20, height: 20 });
    png.data.fill(128);
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const image = await doc.embedPng(PNG.sync.write(png));
    const scan = doc.addPage([595, 842]);
    scan.drawImage(image, { x: 0, y: 0, width: 595, height: 842 });
    scan.drawText('Fax 089 1234 - Seite 1 von 2', { x: 20, y: 820, size: 8, font });
    const layout = await pdfPages.readPdfLayout(Buffer.from(await doc.save()));
    assert.ok(layout.pages[0].imageShare > 0.9, String(layout.pages[0].imageShare));
    assert.equal(pdfDocument.joinLayout(layout).pages[0].scanned, true);
    const text = pdfDocument.joinLayout(await pdfPages.readPdfLayout(await contractPdf()));
    assert.equal(text.pages[0].scanned, false);
  });
});

describe('a PDF from upload to download', () => {
  it('finds, shows the pages, takes a drawn box, and burns everything in', async () => {
    const created = await upload(await contractPdf());
    assert.equal(created.statusCode, 202, JSON.stringify(created.body));
    const job = await settled(created.body.id);
    assert.equal(job.state, 'review', JSON.stringify(job));
    assert.equal(job.format, 'pdf');
    assert.equal(job.pages.length, 2);
    assert.ok(job.pages[1].width > job.pages[1].height);

    const findings = await findingsOf(job.id);
    const byKind = Object.fromEntries(findings.map(finding => [finding.kind, finding]));
    assert.equal(byKind.email.text, EMAIL);
    assert.equal(byKind.iban.text, IBAN);
    assert.equal(byKind.email.boxes[0].page, 1);
    assert.equal(byKind.email.boxes[0].box.length, 4);

    const units = await call('get', '/:id/units', { params: { id: job.id } });
    const second = units.body.items.find(unit => unit.text.includes('Page 2'));
    assert.equal(second.page, 2);

    const picture = await call('get', '/:id/pages/:page/image', {
      params: { id: job.id, page: '1' },
      query: { width: 400 }
    });
    assert.equal(picture.statusCode, 200);
    assert.equal(picture.headers['content-type'], 'image/png');
    assert.equal(picture.headers['cache-control'], 'private, no-store');
    assert.deepEqual([...picture.body.subarray(1, 4)], [...Buffer.from('PNG')]);
    const missing = await call('get', '/:id/pages/:page/image', {
      params: { id: job.id, page: '9' }
    });
    assert.equal(missing.statusCode, 404);

    // The name on the turned page, selected, and a box drawn on page 1.
    const nameAt = second.text.indexOf('Anna Schmidt');
    const changed = await call('patch', '/:id/findings', {
      params: { id: job.id },
      body: {
        addText: [{ unit: second.id, start: nameAt, end: nameAt + 12, kind: 'name' }],
        addArea: [{ page: 1, box: [0.6, 0.6, 0.8, 0.7] }],
        remove: [byKind.phone.id]
      }
    });
    assert.equal(changed.statusCode, 200, JSON.stringify(changed.body));
    const name = changed.body.items.find(item => item.kind === 'name');
    assert.equal(name.boxes[0].page, 2);
    const area = changed.body.items.find(item => item.area);
    assert.deepEqual(area.boxes, [{ page: 1, box: [0.6, 0.6, 0.8, 0.7] }]);

    const pdf = await applyAndRead(job.id, 'blackOut');
    const read = await pdfPages.readPdfLayout(pdf);
    assert.equal(read.pageCount, 2);
    assert.deepEqual(
      read.pages.map(page => [Math.round(page.width), Math.round(page.height)]),
      [
        [595, 842],
        [842, 595]
      ],
      'each page keeps its size as shown'
    );
    assert.equal(
      read.pages
        .map(page => page.text)
        .join('')
        .trim(),
      '',
      'pictures only'
    );
    assert.doesNotMatch(pdf.toString('latin1'), /AcroForm|\/Annots|Anna/);

    const black = box => [box];
    assert.equal(await notBlack(pdf, 0, black(byKind.email.boxes[0].box)), 0);
    assert.equal(await notBlack(pdf, 0, black(byKind.iban.boxes[0].box)), 0);
    assert.equal(await notBlack(pdf, 1, black(name.boxes[0].box)), 0);
    assert.equal(await notBlack(pdf, 0, black([0.6, 0.6, 0.8, 0.7])), 0);
    assert.equal(
      await notBlack(pdf, 0, black(byKind.phone.boxes[0].box)),
      1,
      'the unticked phone number stays readable'
    );
  });

  it('writes the labels into the boxes and hands out the label map', async () => {
    const created = await upload(await contractPdf({ pages: 1 }));
    const job = await settled(created.body.id);
    const pdf = await applyAndRead(job.id, 'labels');
    const read = await pdfPages.readPdfLayout(pdf);
    const words = read.pages[0].text;
    assert.match(words, /\[EMAIL_1\]/);
    assert.match(words, /\[IBAN_1\]/);
    assert.ok(!words.includes(EMAIL));
    const mapping = await call('get', '/:id/mapping', { params: { id: job.id } });
    assert.equal(mapping.statusCode, 200);
    assert.match(
      mapping.body.toString('utf8'),
      /"\[EMAIL_1\]","email","anna\.schmidt@example\.com"/
    );
  });

  it('keeps neither the original nor its text once the result is downloaded', async () => {
    const created = await upload(await contractPdf({ pages: 1 }));
    const job = await settled(created.body.id);
    await call('post', '/:id/_apply', {
      params: { id: job.id },
      body: { output: 'blackOut', deleteOriginal: true }
    });
    await settled(job.id, ['ready', 'failed']);
    await call('get', '/:id/result', { params: { id: job.id } });
    const { data } = await store.readJob(job.id);
    for (const name of ['original', 'findings', 'layout', 'boxes']) {
      assert.equal(data.files[name], undefined, name);
    }
    const picture = await call('get', '/:id/pages/:page/image', {
      params: { id: job.id, page: '1' }
    });
    assert.equal(picture.statusCode, 404);
  });

  it('refuses a protected, a broken and a too long PDF at the upload', async () => {
    const locked = await upload(encryptedPdf());
    assert.equal(locked.statusCode, 400);
    assert.equal(locked.body.code, 'REDACTION_ENCRYPTED_FILE');
    const broken = await upload(Buffer.from('%PDF-1.7 nothing here'));
    assert.equal(broken.statusCode, 415);
    assert.equal(broken.body.code, 'REDACTION_UNSUPPORTED_FILE');
    const long = await upload(await contractPdf({ pages: 4 }));
    assert.equal(long.statusCode, 413);
    assert.equal(long.body.code, 'REDACTION_TOO_MANY_PAGES');
    const jobs = [];
    for await (const job of store.allJobs()) jobs.push(job);
    assert.equal(jobs.length, 0, 'nothing is stored');
  });

  it('draws boxes on PDF pages only', async () => {
    const buffer = Buffer.from('Mail anna@example.com', 'utf8');
    const created = await call('post', '', {
      body: { appId: APP.id },
      file: { buffer, originalname: 'note.txt', size: buffer.length }
    });
    const job = await settled(created.body.id);
    const res = await call('patch', '/:id/findings', {
      params: { id: job.id },
      body: { addArea: [{ page: 1, box: [0.1, 0.1, 0.2, 0.2] }] }
    });
    assert.equal(res.statusCode, 400);
  });
});
