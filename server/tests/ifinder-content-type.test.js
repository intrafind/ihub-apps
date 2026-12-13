// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The content of an iFinder document, opened through
 * `GET /api/integrations/ifinder/files/:id/content`, comes from another system
 * and is served from iHub's own origin. A type a browser would run (HTML, SVG,
 * XML, JavaScript) is sent as an `attachment` with `nosniff` and a sandboxing
 * CSP, whatever `Content-Type` and `Content-Disposition` iFinder sent; other
 * types keep iFinder's disposition.
 *
 * Driven end to end: the real files route, the real iFinder `files` connector
 * and `iFinderService.resolveDocumentLink`, against a stand-in iFinder on
 * 127.0.0.1 that answers the download link search and then the document.
 *
 * Slice S1a of the iFinder project browser (control C6, finding K3).
 */
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import request from 'supertest';
import configCache from '../configCache.js';
import integrationRegistry from '../services/integrations/definitions/IntegrationRegistry.js';
import { registerConnector } from '../services/integrations/protocols/native/connectors/index.js';
import ifinderFiles from '../services/integrations/protocols/native/connectors/ifinder/files.js';
import iFinderTokenProvider from '../services/integrations/iFinderTokenProvider.js';
import iFinderService from '../services/integrations/iFinderService.js';
import filesRoutes from '../routes/integrations/files.js';
import errorHandler from '../middleware/errorHandler.js';
import { installationsFor } from './helpers/installedIFinder.js';
import { idsOfQuery } from './helpers/ifinderIdQuery.js';
import {
  isActiveContentType,
  isInlineContentType,
  sendProviderContent
} from '../utils/sendProviderContent.js';
import { extractMimeEssence } from '../utils/activeContentHeaders.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const IFINDER_DEFINITION = JSON.parse(
  fs.readFileSync(
    path.join(
      here,
      '..',
      'defaults',
      'integration-definitions',
      'com.intrafind__ifinder',
      'integration.json'
    ),
    'utf8'
  )
);

const USER = {
  id: 'user-ada',
  email: 'ada@example.com',
  groups: ['users'],
  permissions: { integrations: new Set(['ifinder']) }
};

/** What the stand-in answers per document id: type, disposition and bytes. */
const DOCUMENTS = {
  'doc-html': {
    type: 'text/html; charset=utf-8',
    disposition: 'inline; filename="report.html"',
    body: '<html><body><script>alert(document.cookie)</script></body></html>'
  },
  'doc-svg': {
    type: 'image/svg+xml',
    disposition: 'inline; filename="logo.svg"',
    body: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
  },
  'doc-js': {
    type: 'application/javascript',
    disposition: null,
    body: 'alert(1)'
  },
  'doc-xml': {
    type: 'application/xml',
    disposition: 'inline',
    body: '<?xml version="1.0"?><x/>'
  },
  'doc-pdf': {
    type: 'application/pdf',
    disposition: 'inline; filename="contract.pdf"',
    body: '%PDF-1.4'
  }
};

let server;
let baseUrl;
const requests = [];

/** The stand-in iFinder: the download link search, then the document by its access link. */
function standIn(req, res) {
  const url = new URL(req.url, 'http://stand-in');
  requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams) });
  if (url.pathname === '/internal-api/v2/search') {
    const id = idsOfQuery(url.searchParams.get('sSearchTerm') || '')?.[0];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        documents: id
          ? [
              {
                links: [
                  { type: 'ACCESS', url: `internal-api/v2/docs?id=${encodeURIComponent(id)}` }
                ]
              }
            ]
          : []
      })
    );
    return;
  }
  if (url.pathname === '/internal-api/v2/docs') {
    const document = DOCUMENTS[url.searchParams.get('id')];
    if (!document) {
      res.writeHead(404);
      res.end();
      return;
    }
    const headers = { 'Content-Type': document.type };
    if (document.disposition) headers['Content-Disposition'] = document.disposition;
    res.writeHead(200, headers);
    res.end(document.body);
    return;
  }
  res.writeHead(404);
  res.end();
}

function appFor(user) {
  const app = express();
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.use('/api/integrations', filesRoutes);
  app.use(errorHandler);
  return app;
}

const open = id => request(appFor(USER)).get(`/api/integrations/ifinder/files/${id}/content`);

describe('Given iFinder returns `text/html` with a script for a document, when its content route is opened, then the response is `attachment` with `nosniff` and a sandboxing CSP', () => {
  const originals = {};

  before(async () => {
    server = http.createServer(standIn);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  });

  beforeEach(() => {
    requests.length = 0;
    originals.getIntegrations = configCache.getIntegrations;
    originals.registryGet = integrationRegistry.get;
    originals.authorization = iFinderTokenProvider.getAuthorizationHeader;
    const installations = installationsFor({
      iFinder: { baseUrl, defaultSearchProfile: 'standard' }
    });
    configCache.getIntegrations = () => ({ data: installations, etag: 'test' });
    integrationRegistry.get = id =>
      id === IFINDER_DEFINITION.id ? { definition: IFINDER_DEFINITION } : null;
    iFinderTokenProvider.getAuthorizationHeader = async () => 'Bearer test';
    registerConnector({ id: 'ifinder', actions: {}, files: ifinderFiles });
    iFinderService.resetConfig();
  });

  afterEach(() => {
    configCache.getIntegrations = originals.getIntegrations;
    integrationRegistry.get = originals.registryGet;
    iFinderTokenProvider.getAuthorizationHeader = originals.authorization;
    iFinderService.resetConfig();
  });

  it('an HTML document with a script is an attachment, with nosniff and a sandboxing CSP', async () => {
    const res = await open('doc-html');
    assert.equal(res.status, 200, res.text);
    assert.match(res.headers['content-type'], /^text\/html/);
    assert.match(res.headers['content-disposition'], /^attachment/);
    assert.match(res.headers['content-disposition'], /filename="report\.html"/);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.match(res.headers['content-security-policy'], /sandbox/);
    assert.match(res.headers['content-security-policy'], /default-src 'none'/);
    // The request names no profile, so the user's profile list is read once
    // for the default (2026-12-05 order); then the document is fetched through
    // its access link, as before.
    assert.deepEqual(
      requests.map(entry => [entry.path, entry.query.action ?? null]),
      [
        ['/internal-api/v2/search', 'getconfiguration'],
        ['/internal-api/v2/search', 'search'],
        ['/internal-api/v2/docs', null]
      ]
    );
  });

  it('an SVG and an XML document are attachments with nosniff and the sandbox too', async () => {
    for (const id of ['doc-svg', 'doc-xml']) {
      const res = await open(id);
      assert.equal(res.status, 200, `${id}: ${res.text}`);
      assert.match(res.headers['content-disposition'], /^attachment/, id);
      assert.equal(res.headers['x-content-type-options'], 'nosniff', id);
      assert.match(res.headers['content-security-policy'], /sandbox/, id);
    }
  });

  it('a script without a disposition is an attachment with nosniff and the sandbox', async () => {
    const res = await open('doc-js');
    assert.equal(res.status, 200, res.text);
    assert.equal(res.headers['content-disposition'], 'attachment');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.match(res.headers['content-security-policy'], /sandbox/);
  });

  it('a PDF keeps the inline disposition iFinder sent, with nosniff', async () => {
    const res = await open('doc-pdf');
    assert.equal(res.status, 200, res.text);
    assert.equal(res.headers['content-type'], 'application/pdf');
    assert.equal(res.headers['content-disposition'], 'inline; filename="contract.pdf"');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['content-security-policy'], undefined);
  });

  it('names exactly the active types', () => {
    for (const type of [
      'text/html',
      'TEXT/HTML; charset=utf-8',
      'application/xhtml+xml',
      'image/svg+xml',
      'application/xml',
      'text/xml',
      'text/javascript',
      'application/javascript',
      'application/ecmascript'
    ]) {
      assert.equal(isActiveContentType(type), true, type);
    }
    for (const type of ['application/pdf', 'image/png', 'text/plain', 'application/json', '']) {
      assert.equal(isActiveContentType(type), false, type);
    }
  });
});

/** The headers `sendProviderContent` answers a provider's content with. */
function served(content) {
  const headers = {};
  const res = {
    setHeader: (name, value) => (headers[name.toLowerCase()] = value),
    set: (name, value) => (headers[name.toLowerCase()] = value),
    removeHeader: name => delete headers[name.toLowerCase()],
    send: () => {}
  };
  sendProviderContent(res, { body: 'x', ...content });
  return headers;
}

describe('Given any connected system sends a type that is not on the passive allow-list, when it is served, then it is an attachment with nosniff and the sandbox', () => {
  it('reads a comma-joined type as a browser does: the last valid type wins', () => {
    assert.equal(extractMimeEssence('text/plain, text/html'), 'text/html');
    assert.equal(extractMimeEssence('text/html, nonsense'), 'text/html');
    assert.equal(extractMimeEssence('text/html, */*'), 'text/html');
    assert.equal(extractMimeEssence('text/plain; a="x,y", image/png'), 'image/png');
    assert.equal(extractMimeEssence('text/plain; a="x,text/html"'), 'text/plain');
    assert.equal(extractMimeEssence('nonsense'), null);
    assert.equal(extractMimeEssence(''), null);
  });

  it('keeps inline only for images, PDF, plain text, audio and video', () => {
    for (const type of [
      'image/png',
      'image/jpeg',
      'image/gif',
      'image/webp',
      'application/pdf',
      'text/plain; charset=utf-8',
      'audio/mpeg',
      'video/mp4'
    ]) {
      assert.equal(isInlineContentType(type), true, type);
    }
    for (const type of [
      'text/plain, text/html',
      'application/json',
      'text/css',
      'image/svg+xml',
      'text/xsl',
      'multipart/x-mixed-replace; boundary=x',
      'application/octet-stream',
      'nonsense',
      ''
    ]) {
      assert.equal(isInlineContentType(type), false, type);
    }
  });

  it('Given an `audio/*` or `video/*` type that is XML (`+xml`), when it is sent with `inline`, then it is an attachment with the sandbox, while `audio/mpeg` and `video/mp4` stay inline', () => {
    for (const type of ['audio/example+xml', 'video/example+xml; charset=utf-8']) {
      assert.equal(isActiveContentType(type), true, type);
      assert.equal(isInlineContentType(type), false, type);
      const headers = served({ contentType: type, contentDisposition: 'inline; filename="a.xml"' });
      assert.equal(headers['content-disposition'], 'attachment; filename="a.xml"', type);
      assert.match(headers['content-security-policy'], /\bsandbox\b/, type);
    }
    for (const type of ['audio/mpeg', 'video/mp4']) {
      const headers = served({ contentType: type, contentDisposition: 'inline' });
      assert.equal(headers['content-disposition'], 'inline', type);
      assert.equal(headers['content-security-policy'], undefined, type);
    }
  });

  it('Given `text/plain;charset=gbk, text/plain` with `inline`, when it is served, then it stays inline as plain text in `gbk`; the same list of HTML stays an attachment', () => {
    const text = served({
      contentType: 'text/plain;charset=gbk, text/plain',
      contentDisposition: 'inline'
    });
    assert.equal(text['content-type'], 'text/plain;charset=gbk');
    assert.equal(text['content-disposition'], 'inline');
    assert.equal(text['content-security-policy'], undefined);
    const html = served({
      contentType: 'text/html;charset=gbk, text/html',
      contentDisposition: 'inline'
    });
    assert.equal(html['content-type'], 'text/html');
    assert.equal(html['content-disposition'], 'attachment');
    assert.match(html['content-security-policy'], /\bsandbox\b/);
  });

  it('`text/plain, text/html` with `inline` is an attachment with the sandbox, served as HTML', () => {
    const headers = served({ contentType: 'text/plain, text/html', contentDisposition: 'inline' });
    assert.equal(headers['content-type'], 'text/html');
    assert.equal(headers['content-disposition'], 'attachment');
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.match(headers['content-security-policy'], /\bsandbox\b/);
  });

  it('`text/xsl` and `multipart/x-mixed-replace` count as active documents', () => {
    for (const type of ['text/xsl', 'multipart/x-mixed-replace; boundary=frame']) {
      assert.equal(isActiveContentType(type), true, type);
      const headers = served({ contentType: type, contentDisposition: 'inline' });
      assert.match(headers['content-disposition'], /^attachment/, type);
      assert.match(headers['content-security-policy'], /\bsandbox\b/, type);
    }
  });

  it('a script type is served as `application/octet-stream`, as an attachment with the sandbox', () => {
    for (const type of [
      'text/javascript',
      'application/x-javascript',
      'text/jscript; charset=utf-8'
    ]) {
      const headers = served({ contentType: type, contentDisposition: 'inline; filename="a.js"' });
      assert.equal(headers['content-type'], 'application/octet-stream', type);
      assert.equal(headers['content-disposition'], 'attachment; filename="a.js"', type);
      assert.match(headers['content-security-policy'], /\bsandbox\b/, type);
    }
  });

  it('a passive type outside the allow-list (JSON) is an attachment too, its type kept', () => {
    const headers = served({ contentType: 'application/json', contentDisposition: 'inline' });
    assert.equal(headers['content-type'], 'application/json');
    assert.equal(headers['content-disposition'], 'attachment');
    assert.match(headers['content-security-policy'], /\bsandbox\b/);
  });

  it('an image on the allow-list keeps its disposition and gets no sandbox', () => {
    const headers = served({
      contentType: 'image/png',
      contentDisposition: 'inline; filename="a.png"'
    });
    assert.equal(headers['content-disposition'], 'inline; filename="a.png"');
    assert.equal(headers['content-security-policy'], undefined);
  });
});
