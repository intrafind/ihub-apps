// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The content route of an iFinder document (`GET /api/integrations/ifinder/files/:id/content`
 * and `…/content/:filename`) for every `Content-Type` and `Content-Disposition`
 * an indexed file can come back with (slice S1a of the iFinder project browser,
 * control C6, finding K3). Extends `ifinder-content-type.test.js` with the
 * spellings a browser treats alike: upper case, parameters, missing type, the
 * XML family, and iFinder's own disposition in each form.
 *
 * Rule under test (`utils/sendProviderContent.js`):
 *   - every answer carries `X-Content-Type-Options: nosniff`;
 *   - a type a browser runs (HTML, XHTML, SVG, any XML, JavaScript) is an
 *     `attachment` with a `sandbox` CSP, whatever iFinder sent;
 *   - every other type keeps iFinder's disposition (a PDF stays inline).
 *
 * Driven end to end against a stand-in iFinder on 127.0.0.1: the download link
 * search, then the document's bytes with the headers of the table below.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import request from 'supertest';
import { idsOfQuery } from './helpers/ifinderIdQuery.js';

const { default: configCache } = await import('../configCache.js');
const { default: integrationRegistry } =
  await import('../services/integrations/definitions/IntegrationRegistry.js');
const { registerConnector } =
  await import('../services/integrations/protocols/native/connectors/index.js');
const { default: ifinderFiles } =
  await import('../services/integrations/protocols/native/connectors/ifinder/files.js');
const { default: iFinderTokenProvider } =
  await import('../services/integrations/iFinderTokenProvider.js');
const { default: iFinderService } = await import('../services/integrations/iFinderService.js');
const { default: filesRoutes } = await import('../routes/integrations/files.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { installationsFor } = await import('./helpers/installedIFinder.js');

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

const SCRIPT = '<script>alert(document.domain)</script>';

/** id → the headers and bytes the stand-in answers the document with. */
const DOCUMENTS = new Map();
const doc = (id, type, disposition, body = SCRIPT) =>
  DOCUMENTS.set(id, { type, disposition, body });

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://stand-in');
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
    const entry = DOCUMENTS.get(url.searchParams.get('id'));
    if (!entry) {
      res.writeHead(404);
      res.end();
      return;
    }
    const headers = {};
    if (entry.type !== null) headers['Content-Type'] = entry.type;
    if (entry.disposition) headers['Content-Disposition'] = entry.disposition;
    res.writeHead(200, headers);
    res.end(entry.body);
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const BASE_URL = `http://127.0.0.1:${server.address().port}`;

function app() {
  const instance = express();
  instance.use((req, _res, next) => {
    req.user = USER;
    next();
  });
  instance.use('/api/integrations', filesRoutes);
  instance.use(errorHandler);
  return instance;
}

const open = (id, suffix = '') =>
  request(app()).get(`/api/integrations/ifinder/files/${encodeURIComponent(id)}/content${suffix}`);

const originals = {};
beforeAll(() => {
  originals.getIntegrations = configCache.getIntegrations;
  originals.registryGet = integrationRegistry.get;
  originals.authorization = iFinderTokenProvider.getAuthorizationHeader;
  const installations = installationsFor({
    iFinder: { baseUrl: BASE_URL, defaultSearchProfile: 'standard' }
  });
  configCache.getIntegrations = () => ({ data: installations, etag: 'test' });
  integrationRegistry.get = id =>
    id === IFINDER_DEFINITION.id ? { definition: IFINDER_DEFINITION } : null;
  iFinderTokenProvider.getAuthorizationHeader = async () => 'Bearer test';
  registerConnector({ id: 'ifinder', actions: {}, files: ifinderFiles });
  iFinderService.resetConfig();
});

afterAll(async () => {
  configCache.getIntegrations = originals.getIntegrations;
  integrationRegistry.get = originals.registryGet;
  iFinderTokenProvider.getAuthorizationHeader = originals.authorization;
  iFinderService.resetConfig();
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
});

/** Types a browser runs, as iFinder may spell them, each sent with `inline`. */
const ACTIVE = [
  ['text/html', 'text/html'],
  ['image/svg+xml', 'image/svg+xml'],
  ['application/xhtml+xml', 'application/xhtml+xml'],
  ['text/xml', 'text/xml'],
  ['application/xml', 'application/xml'],
  ['application/javascript', 'application/javascript'],
  ['text/javascript', 'text/javascript'],
  ['upper case with a charset', 'Text/HTML; charset=utf-8'],
  ['upper-case SVG with a charset', 'IMAGE/SVG+XML; charset=UTF-8'],
  ['JavaScript with a charset', 'text/javascript;charset=UTF-8'],
  ['an XML subtype', 'application/rss+xml'],
  ['spaces around the type', '  text/html ; charset=utf-8']
];

describe('Given iFinder returns a type a browser would run, with `inline`, when the content route is opened, then the response is an `attachment` with `nosniff` and a sandboxing CSP', () => {
  test.each(ACTIVE)('%s', async (label, type) => {
    const id = `active-${label.replace(/\W+/g, '-')}`;
    doc(id, type, 'inline; filename="evil.html"');
    const res = await open(id);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/^attachment/);
    expect(res.headers['content-disposition']).toContain('filename="evil.html"');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toMatch(/\bsandbox\b/);
    expect(res.headers['content-security-policy']).toMatch(/default-src 'none'/);
  });

  test.each([
    ['upper-case INLINE', 'INLINE; filename="a.html"'],
    ['inline with an RFC 5987 file name', "inline; filename*=UTF-8''b%C3%A4.html"],
    ['a bare inline', 'inline'],
    ['no disposition', null]
  ])('HTML sent with %s is an attachment', async (label, disposition) => {
    const id = `html-${label.replace(/\W+/g, '-')}`;
    doc(id, 'text/html', disposition);
    const res = await open(id);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/^attachment/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toMatch(/\bsandbox\b/);
  });

  test('HTML opened under a file name (`…/content/:filename`) is an attachment too', async () => {
    doc('html-named', 'text/html', null);
    const res = await open('html-named', '/report.html');
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/^attachment/);
    expect(res.headers['content-security-policy']).toMatch(/\bsandbox\b/);
  });

  test('HTML that iFinder already sends as an attachment stays one', async () => {
    doc('html-attachment', 'text/html', 'attachment; filename="x.html"');
    const res = await open('html-attachment');
    expect(res.headers['content-disposition']).toBe('attachment; filename="x.html"');
    expect(res.headers['content-security-policy']).toMatch(/\bsandbox\b/);
  });
});

describe('Given iFinder returns a passive type, when the content route is opened, then iFinder’s disposition is kept, with `nosniff`', () => {
  test('a PDF stays inline, without a sandbox', async () => {
    doc('pdf', 'application/pdf', 'inline; filename="contract.pdf"', '%PDF-1.4');
    const res = await open('pdf');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe('inline; filename="contract.pdf"');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBeUndefined();
  });

  test('plain text stays inline', async () => {
    doc('text', 'text/plain; charset=utf-8', 'inline', SCRIPT);
    const res = await open('text');
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.headers['content-disposition']).toBe('inline');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  test('a missing type is served as `application/octet-stream` with `nosniff`', async () => {
    doc('untyped', null, 'inline; filename="unknown"');
    const res = await request(app())
      .get('/api/integrations/ifinder/files/untyped/content')
      .buffer(true)
      .parse((response, callback) => {
        let data = '';
        response.on('data', chunk => (data += chunk));
        response.on('end', () => callback(null, data));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('Given iFinder sends a comma-joined `Content-Type`, when the content route is opened, then it is not served inline', () => {
  // Browsers read a comma-joined Content-Type as a list and take the last type
  // they can parse (WHATWG Fetch, "extract a MIME type"), so `text/plain,
  // text/html` renders as HTML. `extractMimeEssence` (`utils/activeContentHeaders.js`)
  // reads it the same way, and only the passive allow-list of
  // `utils/sendProviderContent.js` keeps `inline`.
  test('`text/plain, text/html` is an attachment with a sandbox', async () => {
    doc('comma', 'text/plain, text/html', 'inline');
    const res = await open('comma');
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/^attachment/);
    expect(res.headers['content-security-policy']).toMatch(/\bsandbox\b/);
  });
});
