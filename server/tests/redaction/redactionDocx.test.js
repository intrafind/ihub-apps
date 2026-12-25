// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The redaction app, slice 3 (#4436): Word files from upload to download.
 *
 * Pinned here: the text of the body, headers, footnotes and comments is read
 * with every value found, also one split over several runs; tracked changes
 * are accepted (deleted text never comes back) and embedded objects removed,
 * with warnings; pictures are findings "Picture", ticked, and a ticked one is
 * replaced by a grey picture while an unticked one stays; the result holds
 * none of the redacted values anywhere a reader could look (text, link
 * targets, field codes, picture descriptions, properties, authors); labels
 * replace the values; and a protected or broken file is refused.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  Document,
  ExternalHyperlink,
  Footer,
  Header,
  ImageRun,
  Packer,
  Paragraph,
  TextRun,
  DeletedTextRun,
  InsertedTextRun,
  CommentRangeStart,
  CommentRangeEnd,
  CommentReference
} from 'docx';
import { runHandler } from '../helpers/runHandler.js';
import { startTestStorage } from '../helpers/testStorage.js';

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-redaction-docx-')));
fs.mkdirSync(path.join(ROOT, 'contents', 'config'), { recursive: true });
process.env.APP_ROOT_DIR = ROOT;
process.env.CONTENTS_DIR = 'contents';

const { default: registerRoutes } = await import('../../routes/redactionRoutes.js');
const { default: configCache } = await import('../../configCache.js');
const { default: tokenStorageService } = await import('../../services/TokenStorageService.js');
const store = await import('../../services/guardrails/redaction/redactionStore.js');
const service = await import('../../services/guardrails/redaction/RedactionJobService.js');
const docxDocument = await import('../../services/guardrails/redaction/docxDocument.js');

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
    retentionHours: 24
  }
};

const ANNA = {
  id: 'anna',
  username: 'anna',
  groups: ['users'],
  permissions: { apps: new Set(['*']) }
};

const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const EMAIL = 'anna.schmidt@example.com';
const IBAN = 'DE89370400440532013000';
const OLD_EMAIL = 'old.address@example.com';

/** A 2×2 red PNG. */
const RED_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAwMDAwMAAAA0EAf8bVZQYAAAAAElFTkSuQmCC',
  'base64'
);

/**
 * A contract: the e-mail address split over two runs and linked, an IBAN in
 * the header, a tracked deletion of an old address and a tracked insertion,
 * a comment, two pictures, and the author in the properties.
 */
async function contractDocx({ extraParagraphs = 0 } = {}) {
  const tracked = { id: 1, author: 'Anna Schmidt', date: '2026-12-01T10:00:00Z' };
  const doc = new Document({
    creator: 'Anna Schmidt',
    lastModifiedBy: 'Anna Schmidt',
    title: `Contract ${EMAIL}`,
    comments: {
      children: [
        {
          id: 0,
          author: 'Anna Schmidt',
          initials: 'AS',
          date: new Date('2026-12-01T10:00:00Z'),
          children: [new Paragraph(`Ask ${EMAIL} again`)]
        }
      ]
    },
    sections: [
      {
        headers: { default: new Header({ children: [new Paragraph(`Account ${IBAN}`)] }) },
        footers: { default: new Footer({ children: [new Paragraph('Page footer')] }) },
        children: [
          new Paragraph({
            children: [
              new CommentRangeStart(0),
              new TextRun('Mail: '),
              new ExternalHyperlink({
                link: `mailto:${EMAIL}`,
                children: [
                  new TextRun('anna.schmidt@'),
                  new TextRun({ text: 'example.com', bold: true })
                ]
              }),
              new CommentRangeEnd(0),
              new TextRun({ children: [new CommentReference(0)] })
            ]
          }),
          new Paragraph({
            children: [
              new TextRun('Before: '),
              new DeletedTextRun({ text: OLD_EMAIL, ...tracked }),
              new InsertedTextRun({ text: 'new text', ...tracked, id: 2 })
            ]
          }),
          new Paragraph({
            children: [
              new ImageRun({
                type: 'png',
                data: RED_PNG,
                transformation: { width: 120, height: 60 },
                altText: {
                  name: 'Passport',
                  description: `Passport of ${EMAIL}`,
                  title: 'Passport'
                }
              }),
              new ImageRun({
                type: 'png',
                data: RED_PNG,
                transformation: { width: 40, height: 40 },
                altText: { name: 'Logo', description: 'Logo', title: 'Logo' }
              })
            ]
          }),
          ...Array.from({ length: extraParagraphs }, (_, index) => new Paragraph(`Line ${index}`))
        ]
      }
    ]
  });
  return Packer.toBuffer(doc);
}

/** Add an embedded object (an OLE part) to a Word file, as Word writes one. */
async function withEmbeddedObject(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  zip.file('word/embeddings/oleObject1.bin', Buffer.from(`secret ${EMAIL}`));
  const rels = await zip.file('word/_rels/document.xml.rels').async('string');
  zip.file(
    'word/_rels/document.xml.rels',
    rels.replace(
      '</Relationships>',
      '<Relationship Id="rIdOle1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="embeddings/oleObject1.bin"/></Relationships>'
    )
  );
  const types = await zip.file('[Content_Types].xml').async('string');
  zip.file(
    '[Content_Types].xml',
    types.replace(
      '</Types>',
      '<Override PartName="/word/embeddings/oleObject1.bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/></Types>'
    )
  );
  const body = await zip.file('word/document.xml').async('string');
  zip.file(
    'word/document.xml',
    body.replace(
      '</w:body>',
      '<w:p><w:r><w:object><o:OLEObject xmlns:o="urn:schemas-microsoft-com:office:office" Type="Embed" ProgID="Excel.Sheet.12" r:id="rIdOle1"/></w:object></w:r></w:p></w:body>'
    )
  );
  return zip.generateAsync({ type: 'nodebuffer' });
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

function upload(buffer, name = 'contract.docx') {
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
  assert.equal(result.headers['content-type'], DOCX_TYPE);
  return Buffer.from(result.body);
}

let storage;
const originalApp = configCache.getAppForRequest;
const originalGuardrails = configCache.getGuardrails;

before(async () => {
  storage = await startTestStorage({ prefix: 'ihub-redaction-docx-storage-' });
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

/** Every file of a package, unpacked to text, for "is the value anywhere" checks. */
async function everything(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const pieces = [];
  for (const [name, entry] of Object.entries(zip.files)) {
    if (!entry.dir) pieces.push(`${name}\n${await entry.async('string')}`);
  }
  return pieces.join('\n');
}

describe('Word text', () => {
  it('reads body, header, footer and comments, accepting tracked changes', async () => {
    const docx = await docxDocument.openDocx(await contractDocx());
    const { text, pictures } = docxDocument.readDocxText(docx);
    assert.ok(text.includes(`Mail: ${EMAIL}`), 'runs of one paragraph are one line');
    assert.ok(text.includes(`Account ${IBAN}`), 'the header is read');
    assert.ok(text.includes('Page footer'));
    assert.ok(text.includes(`Ask ${EMAIL} again`), 'comments are read');
    assert.ok(text.includes('Before: new text'), 'an insertion is kept');
    assert.ok(!text.includes(OLD_EMAIL), 'a deletion is gone');
    assert.ok(docx.removed.revisions >= 2);
    assert.deepEqual(
      pictures.map(picture => picture.name),
      ['Passport', 'Logo']
    );
  });

  it('removes embedded objects and their parts', async () => {
    const bytes = await withEmbeddedObject(await contractDocx());
    const docx = await docxDocument.openDocx(bytes);
    assert.equal(docx.removed.objects, 1);
    const written = await docxDocument.writeRedactedDocx(bytes, [], [], 'blackOut');
    const all = await everything(written.bytes);
    assert.ok(!all.includes('oleObject1'), 'the part, its relationship and its type are gone');
    assert.ok(!all.includes(EMAIL.split('@')[0] + '@example.com secret'));
  });

  it('removes the preview, the data store, the title copy, the template path and the SVG of a ticked picture', async () => {
    const bytes = await withHiddenParts(await contractDocx());
    const before = await everything(bytes);
    assert.ok(before.includes('svgBlip'), 'the fixture has an SVG version');
    const docx = await docxDocument.openDocx(bytes);
    const { pictures } = docxDocument.readDocxText(docx);
    const written = await docxDocument.writeRedactedDocx(
      bytes,
      [],
      [{ part: pictures[0].part, index: pictures[0].index }],
      'blackOut'
    );
    const all = await everything(written.bytes);
    for (const copy of [
      `preview ${EMAIL}`,
      `<CompanyEmail>${EMAIL}`,
      `Contract ${EMAIL}`,
      `<text>${EMAIL}`
    ]) {
      assert.ok(!all.includes(copy), `${copy} is gone`);
    }
    assert.ok(!all.includes('thumbnail'), 'the preview and its relationship are gone');
    assert.ok(!all.includes('customXml'), 'the data store and the references to it are gone');
    assert.ok(!all.includes('anna.schmidt/Templates'), 'the template path is gone');
    assert.ok(!all.includes('Passport'), 'the ticked picture has no name or alt text left');
    assert.ok(all.includes('Logo'), 'the unticked picture keeps its name');
    const zip = await JSZip.loadAsync(written.bytes);
    assert.equal(zip.file('word/media/passport.svg'), null, 'the SVG version is gone');
    // The text check reads the properties: the title copy must not fail it.
    const visible = await docxDocument.visibleTextOfDocx(written.bytes);
    assert.ok(!visible.includes(`Contract ${EMAIL}`));
  });
});

/**
 * Add what Word writes beside the text: a preview of page 1, a data store
 * item a cover page binds to, the title in app.xml, an attached template
 * with the author's account in its path, and an SVG version of the first
 * picture.
 */
async function withHiddenParts(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  zip.file('docProps/thumbnail.jpeg', Buffer.from(`preview ${EMAIL}`));
  const rootRels = await zip.file('_rels/.rels').async('string');
  zip.file(
    '_rels/.rels',
    rootRels.replace(
      '</Relationships>',
      '<Relationship Id="rIdThumb" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail" Target="docProps/thumbnail.jpeg"/></Relationships>'
    )
  );
  zip.file(
    'customXml/item1.xml',
    `<CoverPageProperties xmlns="http://schemas.microsoft.com/office/2006/coverPageProps"><CompanyEmail>${EMAIL}</CompanyEmail></CoverPageProperties>`
  );
  zip.file(
    'customXml/_rels/item1.xml.rels',
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps" Target="itemProps1.xml"/></Relationships>'
  );
  zip.file(
    'customXml/itemProps1.xml',
    '<ds:datastoreItem xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml" ds:itemID="{55AF091B-3C7A-41E3-B477-F2FDAA23CFDA}"/>'
  );
  const appXml = (await zip.file('docProps/app.xml')?.async('string')) || '';
  zip.file(
    'docProps/app.xml',
    appXml.includes('</Properties>')
      ? appXml.replace(
          '</Properties>',
          `<TitlesOfParts><vt:vector xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes" size="1" baseType="lpstr"><vt:lpstr>Contract ${EMAIL}</vt:lpstr></vt:vector></TitlesOfParts></Properties>`
        )
      : `<Properties xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><TitlesOfParts><vt:vector size="1" baseType="lpstr"><vt:lpstr>Contract ${EMAIL}</vt:lpstr></vt:vector></TitlesOfParts></Properties>`
  );
  const docRels = await zip.file('word/_rels/document.xml.rels').async('string');
  zip.file(
    'word/_rels/document.xml.rels',
    docRels.replace(
      '</Relationships>',
      '<Relationship Id="rIdItem1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item1.xml"/><Relationship Id="rIdSvg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/passport.svg"/></Relationships>'
    )
  );
  zip.file(
    'word/media/passport.svg',
    `<svg xmlns="http://www.w3.org/2000/svg"><text>${EMAIL}</text></svg>`
  );
  zip.file(
    'word/_rels/settings.xml.rels',
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdTpl" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" Target="file:///C:/Users/anna.schmidt/Templates/Contract.dotx" TargetMode="External"/></Relationships>'
  );
  const settings = await zip.file('word/settings.xml').async('string');
  zip.file(
    'word/settings.xml',
    settings.replace(/(<w:settings[^>]*>)/, '$1<w:attachedTemplate r:id="rIdTpl"/>')
  );
  const body = await zip.file('word/document.xml').async('string');
  // The first picture gets an SVG version, as Word writes one for an icon.
  zip.file(
    'word/document.xml',
    body.replace(
      /(<a:blip [^>]*r:embed="[^"]+"[^>]*)(\/>|>)/,
      (match, open, close) =>
        `${open}><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="rIdSvg1"/></a:ext></a:extLst>${close === '/>' ? '</a:blip>' : ''}`
    )
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('a Word file from upload to download', () => {
  it('finds, lists pictures ticked, and writes a file without the values', async () => {
    const created = await upload(await withEmbeddedObject(await contractDocx()));
    assert.equal(created.statusCode, 202, JSON.stringify(created.body));
    const job = await settled(created.body.id);
    assert.equal(job.state, 'review', JSON.stringify(job));
    assert.equal(job.format, 'docx');
    assert.deepEqual(job.warnings.map(warning => warning.code).sort(), [
      'embeddedRemoved',
      'trackedChangesAccepted'
    ]);

    const findings = await findingsOf(job.id);
    const emails = findings.filter(finding => finding.kind === 'email');
    assert.equal(emails.length, 2, 'the body and the comment');
    assert.ok(findings.some(finding => finding.kind === 'iban' && finding.text === IBAN));
    const pictures = findings.filter(finding => finding.kind === 'picture');
    assert.deepEqual(
      pictures.map(picture => [picture.text, picture.picture, picture.state]),
      [
        ['Passport', true, 'proposed'],
        ['Logo', true, 'proposed']
      ]
    );
    assert.equal(pictures[0].start, pictures[0].end, 'a picture is a place on its line');
    assert.ok(pictures[0].unit);

    // The logo stays.
    const changed = await call('patch', '/:id/findings', {
      params: { id: job.id },
      body: { remove: [pictures[1].id], everyOccurrence: [pictures[0].id] }
    });
    assert.equal(changed.statusCode, 200, JSON.stringify(changed.body));

    const result = await applyAndRead(job.id, 'blackOut');
    const all = await everything(result);
    for (const value of [EMAIL, IBAN, OLD_EMAIL, 'Anna Schmidt', 'oleObject']) {
      assert.ok(!all.includes(value), `${value} is nowhere in the file`);
    }
    assert.ok(!all.includes('anna.schmidt@'), 'no part of a split value is left');
    const zip = await JSZip.loadAsync(result);
    const media = Object.keys(zip.files).filter(
      name => name.startsWith('word/media/') && !zip.files[name].dir
    );
    assert.equal(media.length, 2, 'the grey passport and the logo');
    const grey = media.find(name => name.includes('redacted'));
    assert.ok(grey, 'the passport is replaced');
    const logo = media.find(name => name !== grey);
    assert.deepEqual(await zip.file(logo).async('nodebuffer'), RED_PNG, 'the unticked logo stays');
    const body = await zip.file('word/document.xml').async('string');
    assert.match(body, /cx="1143000" cy="571500"/, 'the grey picture keeps the size');

    const read = docxDocument.readDocxText(await docxDocument.openDocx(result));
    assert.ok(read.text.includes('Mail: ██████'));
    assert.ok(read.text.includes('Account ██████'));
  });

  it('writes labels in place of the values and hands out the label map', async () => {
    const created = await upload(await contractDocx());
    const job = await settled(created.body.id);
    const result = await applyAndRead(job.id, 'labels');
    const read = docxDocument.readDocxText(await docxDocument.openDocx(result));
    assert.ok(read.text.includes('Mail: [EMAIL_1]'), read.text);
    assert.ok(read.text.includes('Ask [EMAIL_1] again'));
    assert.ok(read.text.includes('Account [IBAN_1]'));
    assert.ok(!(await everything(result)).includes(EMAIL));
    const mapping = await call('get', '/:id/mapping', { params: { id: job.id } });
    assert.equal(mapping.statusCode, 200);
    assert.match(
      mapping.body.toString('utf8'),
      /"\[EMAIL_1\]","email","anna\.schmidt@example\.com"/
    );
  });

  it('keeps a value the person unticked, and the check lets it through', async () => {
    const created = await upload(await contractDocx());
    const job = await settled(created.body.id);
    const findings = await findingsOf(job.id);
    const iban = findings.find(finding => finding.kind === 'iban');
    await call('patch', '/:id/findings', { params: { id: job.id }, body: { remove: [iban.id] } });
    const result = await applyAndRead(job.id, 'blackOut');
    const read = docxDocument.readDocxText(await docxDocument.openDocx(result));
    assert.ok(read.text.includes(`Account ${IBAN}`));
    assert.ok(!read.text.includes(EMAIL));
  });

  it('refuses a protected, a broken and a too long Word file at the upload', async () => {
    // What Word writes for a file with a password: an OLE compound file.
    const ole = Buffer.alloc(1024);
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(ole);
    const locked = await upload(ole);
    assert.equal(locked.statusCode, 400);
    assert.equal(locked.body.code, 'REDACTION_ENCRYPTED_FILE');
    const broken = await upload(Buffer.from('PK not a zip'));
    assert.equal(broken.statusCode, 415);
    assert.equal(broken.body.code, 'REDACTION_UNSUPPORTED_FILE');
    const long = await upload(await contractDocx({ extraParagraphs: 160 }));
    assert.equal(long.statusCode, 413);
    assert.equal(long.body.code, 'REDACTION_TOO_MANY_PAGES');
    const jobs = [];
    for await (const job of store.allJobs()) jobs.push(job);
    assert.equal(jobs.length, 0, 'nothing is stored');
  });
});
