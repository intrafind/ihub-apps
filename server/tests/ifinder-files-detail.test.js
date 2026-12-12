// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The document id is not handed on where nobody needs it (slice S1b of the
 * iFinder project browser, carry-over of the S1a review):
 *
 *  - the iFinder `files` connector (`GET /api/integrations/ifinder/files/…`)
 *    answers a refusal or a missing document with a generic `detail`
 *    ("Document not found", "iFinder refused access to this document"),
 *    never with the service's message, which names the id;
 *  - the progress event of a document fetch (`getContent`) carries the phase
 *    and the search profile, not the document id.
 *
 * A stand-in iFinder answers a search with no hits (the document is not
 * there), a document link lookup with 403, and a document fetch with text.
 */
import { jest } from '@jest/globals';
import http from 'node:http';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';

const DOC = 'zq-files-doc-8d3c';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const { default: ifinderFiles } =
  await import('../services/integrations/protocols/native/connectors/ifinder/files.js');
const { default: iFinderService } = await import('../services/integrations/iFinderService.js');
const { observeEmittedEnvelopes } = await import('../services/loop/RunStream.js');
const { default: filesRouter } = await import('../routes/integrations/files.js');
const { default: integrationRegistry } =
  await import('../services/integrations/definitions/IntegrationRegistry.js');
const { registerConnector } =
  await import('../services/integrations/protocols/native/connectors/index.js');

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
const originalRegistryGet = integrationRegistry.get;
const { default: errorHandler } = await import('../middleware/errorHandler.js');

/** The files routes as the server mounts them, for Ada. */
const app = express();
app.use((req, _res, next) => {
  req.user = { ...ADA, groups: [...ADA.groups] };
  next();
});
app.use('/api/integrations', filesRouter);
app.use(errorHandler);

/** How the stand-in answers a document fetch: `ok` or a status. */
let docsMode = 'ok';
const RETRIEVAL = '/public-api/retrieval/api/v1/search-profiles/';
const upstream = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://stand-in');
  req.resume();
  req.on('end', () => {
    const json = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname.startsWith(RETRIEVAL) && url.pathname.endsWith('/_search')) {
      return json(200, { results: [], metadata: { total_hits: 0, took: 1 } });
    }
    if (url.pathname.startsWith(RETRIEVAL) && url.pathname.includes('/docs/')) {
      if (typeof docsMode === 'number') return json(docsMode, { error: `no ${DOC}` });
      return json(200, {
        document: { id: DOC, title: 'Lease', content: 'The lease runs a year.' },
        metadata: { took: 1 }
      });
    }
    return json(403, { error: `refused ${DOC}` });
  });
});
await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
const UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}`;

afterAll(async () => {
  integrationRegistry.get = originalRegistryGet;
  upstream.closeAllConnections?.();
  await new Promise(resolve => upstream.close(resolve));
  await h.close();
});

beforeEach(() => {
  h.reset();
  h.setPlatform({
    iFinder: { baseUrl: UPSTREAM_URL, defaultSearchProfile: 'standard', timeout: 2000 }
  });
  docsMode = 'ok';
  // The installed iFinder and its files connector, as the server registers them.
  integrationRegistry.get = id =>
    id === IFINDER_DEFINITION.id ? { definition: IFINDER_DEFINITION } : null;
  registerConnector({ id: 'ifinder', actions: {}, files: ifinderFiles });
});

async function failureOf(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a failure');
}

describe('Given the files routes cannot serve a document, then the detail is generic', () => {
  test('Given iFinder does not find the document, when GET /files/{id} is asked, then the answer is 404 "Document not found" without the id', async () => {
    const res = await request(app).get(`/api/integrations/ifinder/files/${DOC}`);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
    expect(res.body.detail).toBe('Document not found');
    expect(JSON.stringify(res.body)).not.toContain(DOC);
  });

  test('Given iFinder refuses the document link, when GET /files/{id}/content is asked, then the answer is 403 without the id', async () => {
    const res = await request(app).get(`/api/integrations/ifinder/files/${DOC}/content`);
    expect(res.status).toBe(403);
    expect(res.body.detail).toBe('iFinder refused access to this document');
    expect(JSON.stringify(res.body)).not.toContain(DOC);
  });

  test('Given iFinder answers a text download with 404, when the text is asked, then the answer is 404 without the id', async () => {
    docsMode = 404;
    const res = await request(app).get(
      `/api/integrations/ifinder/files/${DOC}/content?format=text`
    );
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain(DOC);
  });

  test('the connector itself throws the generic message with the status', async () => {
    const error = await failureOf(ifinderFiles.metadata({ ref: { id: DOC }, user: ADA }));
    expect(error.status).toBe(404);
    expect(error.message).toBe('Document not found');
  });
});

describe('Given a document is fetched for a chat, then its progress event carries no document id', () => {
  test('the event names the phase and the profile only', async () => {
    const envelopes = [];
    const stop = observeEmittedEnvelopes(envelope => envelopes.push(envelope));
    try {
      const result = await iFinderService.getContent({
        documentId: DOC,
        chatId: 'chat-files',
        user: ADA
      });
      expect(result.content).toContain('The lease runs a year.');
    } finally {
      stop();
    }
    const progress = envelopes.filter(envelope => JSON.stringify(envelope).includes('ifinder'));
    expect(progress.length).toBeGreaterThan(0);
    expect(JSON.stringify(envelopes)).not.toContain(DOC);
  });

  test('an interactive call (progress: false) emits no progress event at all', async () => {
    const envelopes = [];
    const stop = observeEmittedEnvelopes(envelope => envelopes.push(envelope));
    try {
      await iFinderService.getContent({
        documentId: DOC,
        chatId: 'chat-files',
        user: ADA,
        progress: false
      });
    } finally {
      stop();
    }
    expect(envelopes).toEqual([]);
  });
});

jest.setTimeout(20000);
