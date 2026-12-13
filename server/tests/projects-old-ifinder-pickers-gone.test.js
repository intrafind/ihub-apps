// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The project pickers of iFinder (`/api/projects/pickers/ifinder/profiles`,
 * `/search` and `/metadata`) are gone (S6c): the iFinder browser
 * (`/api/integrations/ifinder/*`) finds documents and the batch add
 * (`POST /api/projects/{projectId}/items/_batch`) adds them.
 *
 * The project routes are mounted on a real express app, for a user whose
 * groups grant iFinder on an installation that has iFinder configured, so
 * nothing but the missing route can answer 404. The other pickers of the same
 * router still answer, and iFinder is never asked.
 */
import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createHarness } from './helpers/ifinderTierHarness.js';

const ADA = {
  id: 'user-ada',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  groups: ['authenticated']
};

const h = await createHarness({ users: [ADA] });
const { default: registerProjectRoutes } = await import('../routes/projectRoutes.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

const app = express();
app.use((req, _res, next) => {
  req.user = { ...ADA, groups: [...ADA.groups] };
  next();
});
app.use(express.json());
registerProjectRoutes(app);
app.use(errorHandler);
const server = http.createServer(app);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

after(async () => {
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
  await h.close();
});
beforeEach(() => {
  h.reset();
  h.ifinder.addDocument('doc-a', { title: 'Lease agreement', content: 'lease terms' });
});

const OLD_ROUTES = [
  '/api/projects/pickers/ifinder/profiles',
  '/api/projects/pickers/ifinder/search?q=lease',
  '/api/projects/pickers/ifinder/search?q=lease&profile=standard',
  '/api/projects/pickers/ifinder/metadata?documentId=doc-a'
];

describe('Given the old iFinder project pickers, when a granted user calls them, then they answer 404', () => {
  for (const path of OLD_ROUTES) {
    it(`GET ${path} → 404, and iFinder is not asked`, async () => {
      const res = await fetch(`${baseUrl}${path}`);
      assert.equal(res.status, 404, await res.text());
      assert.deepEqual(h.ifinder.requests, []);
    });
  }

  it('no route of the project router is registered under /api/projects/pickers/ifinder', () => {
    const paths = h.projects.routes.map(route => route.routePath);
    assert.deepEqual(
      paths.filter(path => path.includes('/pickers/ifinder')),
      [],
      JSON.stringify(paths)
    );
    // The other pickers stay.
    for (const kept of ['/pickers/pages', '/pickers/url/_check', '/pickers/cloud']) {
      assert.ok(
        paths.some(path => path.endsWith(kept)),
        `${kept} must stay registered: ${JSON.stringify(paths)}`
      );
    }
  });

  it('the page picker of the same router still answers 200 on this app', async () => {
    const res = await fetch(`${baseUrl}/api/projects/pickers/pages`);
    assert.equal(res.status, 200, await res.text());
  });
});
