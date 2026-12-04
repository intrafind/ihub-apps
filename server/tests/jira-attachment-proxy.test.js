// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `GET /api/integrations/jira/attachment/:attachmentId` (routes/integrations/jira.js): the
 * proxy that streams a Jira attachment from iHub's own origin.
 *
 * The bytes and the media type come from whoever attached the file in Jira. A type a browser
 * would run (SVG, HTML, XML, a list such as `image/png, text/html` that a browser reads as
 * HTML) must never run script in iHub's origin: it is sent as an `attachment` with `nosniff`
 * and the sandboxing CSP of `utils/sendProviderContent.js`. An image a browser only decodes
 * stays inline, as before; every other type stays a download, as before. The file name goes
 * into `Content-Disposition` through `utils/safeContentDisposition.js`, never as is.
 *
 * The Jira service is stubbed (`JiraService.getAttachmentProxy`); the router is the real one.
 *
 * Run: node --test server/tests/jira-attachment-proxy.test.js
 */
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import express from 'express';
import request from 'supertest';
import configCache from '../configCache.js';
import JiraService from '../services/integrations/JiraService.js';
import jiraRouter from '../routes/integrations/jira.js';
import errorHandler from '../middleware/errorHandler.js';

const USER = { id: 'user-ada', groups: ['users', 'authenticated'] };
const SANDBOX = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/** An app with the real Jira router behind a signed-in user. */
function appFor(user = USER) {
  const app = express();
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.use('/api/integrations/jira', jiraRouter);
  app.use(errorHandler);
  return app;
}

const originalGetAttachmentProxy = JiraService.getAttachmentProxy;
const originalGetFeatures = configCache.getFeatures;
const originalGetPlatform = configCache.getPlatform;
let attachment;
let calls;

before(() => {
  configCache.getFeatures = () => ({ integrations: true });
  configCache.getPlatform = () => ({ anonymousAuth: { enabled: false } });
});

after(() => {
  JiraService.getAttachmentProxy = originalGetAttachmentProxy;
  configCache.getFeatures = originalGetFeatures;
  configCache.getPlatform = originalGetPlatform;
});

beforeEach(() => {
  calls = [];
  attachment = null;
  JiraService.getAttachmentProxy = async args => {
    calls.push(args);
    const { body, ...meta } = attachment;
    // `size` is Jira's metadata, deliberately wrong: the length served is `contentLength`.
    return {
      ...meta,
      size: 999,
      contentLength: Buffer.byteLength(body),
      stream: Readable.from([Buffer.from(body)])
    };
  };
});

afterEach(() => {
  JiraService.getAttachmentProxy = originalGetAttachmentProxy;
});

/** Collect a response body as bytes, whatever its type (no multipart or JSON parsing). */
function rawBody(res, callback) {
  const chunks = [];
  res.on('data', chunk => chunks.push(Buffer.from(chunk)));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}

/**
 * Fetch attachment `10001` with the given metadata and body, as Jira would hand them over.
 * The body arrives as bytes in `res.body`.
 */
async function fetchAttachment(meta, { query = '' } = {}) {
  attachment = { body: 'x', ...meta };
  return request(appFor())
    .get(`/api/integrations/jira/attachment/10001${query}`)
    .buffer(true)
    .parse(rawBody);
}

/** Assert the response cannot run in iHub's origin: a sandboxed, unsniffed download. */
function assertSandboxedDownload(res) {
  assert.equal(res.status, 200);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['content-security-policy'], SANDBOX);
  assert.match(res.headers['content-disposition'], /^attachment(;|$)/);
}

describe('Given a Jira attachment of a type a browser would run', () => {
  it('When an SVG attachment is opened, then it is a sandboxed download with nosniff', async () => {
    const res = await fetchAttachment({
      filename: 'diagram.svg',
      mimeType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.cookie)</script></svg>'
    });

    assertSandboxedDownload(res);
    assert.match(res.headers['content-type'], /^image\/svg\+xml/);
  });

  it('When an HTML attachment is opened, then it is a sandboxed download with nosniff', async () => {
    const res = await fetchAttachment({
      filename: 'page.html',
      mimeType: 'text/html',
      body: '<script>alert(1)</script>'
    });

    assertSandboxedDownload(res);
  });

  it('When an XHTML or XML attachment is opened, then it is a sandboxed download with nosniff', async () => {
    for (const mimeType of ['application/xhtml+xml', 'text/xml', 'application/xml']) {
      const res = await fetchAttachment({ filename: 'doc.xml', mimeType });
      assertSandboxedDownload(res);
    }
  });

  it('When the type is the list "text/plain, text/html", then it is read as HTML and sandboxed', async () => {
    const res = await fetchAttachment({
      filename: 'notes.txt',
      mimeType: 'text/plain, text/html',
      body: '<script>alert(1)</script>'
    });

    assertSandboxedDownload(res);
    assert.match(res.headers['content-type'], /^text\/html/);
  });

  it('When the type is the list "image/png, text/html", then it is not shown inline as an image', async () => {
    const res = await fetchAttachment({
      filename: 'shot.png',
      mimeType: 'image/png, text/html',
      body: '<script>alert(1)</script>'
    });

    assertSandboxedDownload(res);
    assert.match(res.headers['content-type'], /^text\/html/);
  });

  it('When an XSLT or multipart/x-mixed-replace attachment is opened, then it is a sandboxed download', async () => {
    for (const mimeType of ['text/xsl', 'multipart/x-mixed-replace; boundary=b']) {
      const res = await fetchAttachment({ filename: 'x.bin', mimeType });
      assertSandboxedDownload(res);
    }
  });

  it('When a JavaScript attachment is opened, then it is sent as an opaque download', async () => {
    const res = await fetchAttachment({ filename: 'run.js', mimeType: 'text/javascript' });

    assertSandboxedDownload(res);
    assert.equal(res.headers['content-type'], 'application/octet-stream');
  });
});

describe('Given a Jira attachment of a passive type', () => {
  it('When a PNG attachment is opened, then it stays inline, with nosniff', async () => {
    const png = '\x89PNG';
    const res = await fetchAttachment({ filename: 'shot.png', mimeType: 'image/png', body: png });

    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'image/png');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.match(res.headers['content-disposition'], /^inline;/);
    assert.equal(res.headers['content-security-policy'], undefined);
    assert.equal(res.headers['content-length'], String(Buffer.byteLength(png)));
  });

  it('When a JPEG, GIF or WebP attachment is opened, then it stays inline', async () => {
    for (const mimeType of ['image/jpeg', 'image/gif', 'image/webp']) {
      const res = await fetchAttachment({ filename: 'photo', mimeType });
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.match(res.headers['content-disposition'], /^inline;/, mimeType);
    }
  });

  it('When an image of another type (AVIF, BMP, ICO) is opened, then it is a download', async () => {
    for (const mimeType of ['image/avif', 'image/bmp', 'image/x-icon']) {
      const res = await fetchAttachment({ filename: 'picture', mimeType });
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.match(res.headers['content-disposition'], /^attachment;/, mimeType);
    }
  });

  it('When a PNG attachment is opened with download=true, then it is a download', async () => {
    const res = await fetchAttachment(
      { filename: 'shot.png', mimeType: 'image/png' },
      { query: '?download=true' }
    );

    assert.equal(res.status, 200);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.match(res.headers['content-disposition'], /^attachment;/);
  });

  it('When a PDF attachment is opened, then it is a download with nosniff, as before', async () => {
    const res = await fetchAttachment({ filename: 'spec.pdf', mimeType: 'application/pdf' });

    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'application/pdf');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.match(res.headers['content-disposition'], /^attachment;/);
  });

  it('When Jira names no type, then it is an opaque download with nosniff', async () => {
    const res = await fetchAttachment({ filename: 'blob', mimeType: undefined });

    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'application/octet-stream');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.match(res.headers['content-disposition'], /^attachment;/);
  });

  it('When the attachment is opened, then its bytes are streamed and the signed-in user asks Jira', async () => {
    const res = await fetchAttachment({
      filename: 'a.txt',
      mimeType: 'text/plain',
      body: 'hello jira'
    });

    assert.equal(res.body.toString(), 'hello jira');
    assert.deepEqual(calls, [{ attachmentId: '10001', userId: 'user-ada' }]);
  });
});

describe('Given a Jira attachment whose file name holds header syntax or non-ASCII characters', () => {
  it('When it is opened, then Content-Disposition is one valid header with an RFC 5987 filename*', async () => {
    const filename = 'Prüfbericht "final"\r\nSet-Cookie: x=1.png';
    const res = await fetchAttachment({ filename, mimeType: 'image/png' });

    const disposition = res.headers['content-disposition'];
    assert.equal(res.status, 200);
    assert.equal(res.headers['set-cookie'], undefined);
    // Printable ASCII only; the quoted fallback holds no quote, backslash, CR or LF.
    assert.match(disposition, /^[\x20-\x7e]+$/);
    assert.match(disposition, /^inline; filename="Pr_fbericht _final___Set-Cookie: x=1\.png"; /);
    assert.match(disposition, /; filename\*=UTF-8''[A-Za-z0-9%!#$&+\-.^_`|~]+$/);
    const encoded = disposition.slice(disposition.indexOf("filename*=UTF-8''") + 17);
    assert.equal(decodeURIComponent(encoded), filename);
  });

  it('When a download is asked for, then the same safe file name is on the attachment', async () => {
    const res = await fetchAttachment(
      { filename: 'Größe "x".svg', mimeType: 'image/svg+xml' },
      { query: '?download=true' }
    );

    assert.equal(
      res.headers['content-disposition'],
      `attachment; filename="Gr__e _x_.svg"; filename*=UTF-8''Gr%C3%B6%C3%9Fe%20%22x%22.svg`
    );
  });

  it('When the name holds a lone surrogate, then it is served with U+FFFD in its place', async () => {
    const res = await fetchAttachment({
      filename: 'broken\uD83D.png',
      mimeType: 'image/png',
      body: 'png-bytes'
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.toString(), 'png-bytes');
    assert.equal(
      res.headers['content-disposition'],
      `inline; filename="broken_.png"; filename*=UTF-8''broken%EF%BF%BD.png`
    );
  });

  it('When the headers cannot be built, then the stream from Jira is destroyed', async () => {
    const upstream = Readable.from([Buffer.from('never sent')]);
    JiraService.getAttachmentProxy = async () => ({
      mimeType: 'image/png',
      get filename() {
        throw new Error('unreadable name');
      },
      stream: upstream
    });

    const res = await request(appFor()).get('/api/integrations/jira/attachment/10001');

    assert.equal(res.status, 500);
    assert.equal(upstream.destroyed, true);
  });

  it('When Jira names no file, then the download is named "download"', async () => {
    const res = await fetchAttachment({ filename: undefined, mimeType: 'application/zip' });

    assert.equal(
      res.headers['content-disposition'],
      `attachment; filename="download"; filename*=UTF-8''download`
    );
  });
});

describe('Given a request to the attachment proxy that may not or cannot be answered', () => {
  for (const [label, user] of [
    ['an anonymous user', { id: 'anonymous', groups: ['anonymous'] }],
    ['no user at all', null]
  ]) {
    it(`When ${label} asks, then it is refused with 401 and Jira is not asked`, async () => {
      attachment = { filename: 'a.png', mimeType: 'image/png', body: 'x' };

      const res = await request(appFor(user)).get('/api/integrations/jira/attachment/10001');

      assert.equal(res.status, 401);
      assert.equal(res.body.code, 'AUTH_REQUIRED');
      assert.deepEqual(calls, []);
    });
  }

  it('When the stream from Jira fails mid-response, then the response is cut off and the server keeps serving', async () => {
    const upstream = new Readable({ read() {} });
    JiraService.getAttachmentProxy = async () => ({
      filename: 'big.txt',
      mimeType: 'text/plain',
      stream: upstream
    });
    upstream.push('first part');
    const app = appFor();

    const pending = request(app)
      .get('/api/integrations/jira/attachment/10001')
      .then(
        res => res,
        error => error
      );
    setTimeout(() => upstream.destroy(new Error('upstream reset')), 50);
    const outcome = await pending;

    assert.ok(outcome instanceof Error, 'the client sees an incomplete response');
    assert.equal(upstream.destroyed, true);
    attachment = { filename: 'next.txt', mimeType: 'text/plain', body: 'still here' };
    JiraService.getAttachmentProxy = async () => ({
      filename: 'next.txt',
      mimeType: 'text/plain',
      stream: Readable.from([Buffer.from('still here')])
    });
    const next = await request(app).get('/api/integrations/jira/attachment/10001');
    assert.equal(next.text, 'still here');
  });
});
