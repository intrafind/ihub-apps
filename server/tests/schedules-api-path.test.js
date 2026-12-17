// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The scheduled-work API lives at `/api/schedules` and `/api/admin/schedules`.
 * The old paths `/api/scheduled-tasks` and `/api/admin/scheduled-tasks` were
 * removed without a redirect: they answer 404 problem+json like any unknown API
 * path, and no server or client code still calls them (the grep gate below).
 */
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';

const ROOT = fsSync.realpathSync(fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-schedules-')));
fsSync.mkdirSync(path.join(ROOT, 'contents', 'config'), { recursive: true });
process.env.APP_ROOT_DIR = ROOT;
process.env.CONTENTS_DIR = 'contents';

const { default: registerRoutes, agentFilter } = await import('../routes/scheduledTasks.js');
const { default: registerAdminRoutes } = await import('../routes/admin/scheduledTasks.js');
const { default: apiNotFound } = await import('../middleware/apiNotFound.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { SCHEDULES_API_PATH, ADMIN_SCHEDULES_API_PATH } =
  await import('../services/scheduler/tasks/paths.js');

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function registeredPaths(register) {
  const paths = [];
  const record = method => routePath => paths.push(`${method} ${routePath}`);
  register({
    get: record('GET'),
    post: record('POST'),
    put: record('PUT'),
    patch: record('PATCH'),
    delete: record('DELETE'),
    use: () => {}
  });
  return paths;
}

function app() {
  const server = express();
  server.use(express.json());
  registerRoutes(server);
  registerAdminRoutes(server);
  server.use('/api/', apiNotFound);
  server.use(errorHandler);
  return server;
}

describe('schedules API path', () => {
  it('registers every route under /api/schedules or /api/admin/schedules', () => {
    assert.equal(SCHEDULES_API_PATH, '/api/schedules');
    assert.equal(ADMIN_SCHEDULES_API_PATH, '/api/admin/schedules');
    const own = registeredPaths(registerRoutes);
    const admin = registeredPaths(registerAdminRoutes);
    assert.ok(own.length > 20, 'the owner routes are registered');
    assert.ok(admin.length > 5, 'the admin routes are registered');
    for (const entry of own) {
      assert.match(entry, /^[A-Z]+ \/api\/schedules(\/|$)/, entry);
    }
    for (const entry of admin) {
      assert.match(entry, /^[A-Z]+ \/api\/admin\/schedules(\/|$)/, entry);
    }
  });

  it('operations that are not CRUD are _action segments', () => {
    const own = registeredPaths(registerRoutes);
    for (const action of ['_run', '_pause', '_resume', '_duplicate']) {
      assert.ok(own.includes(`POST /api/schedules/:taskId/${action}`), action);
    }
    for (const verb of ['run', 'pause', 'resume']) {
      assert.ok(!own.includes(`POST /api/schedules/:taskId/${verb}`), verb);
    }
  });

  it('the old paths answer 404 problem+json', async () => {
    for (const [method, url] of [
      ['get', '/api/scheduled-tasks'],
      ['post', '/api/scheduled-tasks'],
      ['get', '/api/scheduled-tasks/st-1'],
      ['post', '/api/scheduled-tasks/st-1/_run'],
      ['get', '/api/scheduled-tasks/_notifications'],
      ['get', '/api/admin/scheduled-tasks'],
      ['put', '/api/admin/scheduled-tasks/settings']
    ]) {
      const res = await request(app())[method](url).expect(404);
      assert.match(res.headers['content-type'], /^application\/problem\+json/, url);
      assert.equal(res.body.code, 'NOT_FOUND', url);
    }
  });
});

describe('agentId list filter', () => {
  it('is absent by default and accepts one valid id', () => {
    assert.equal(agentFilter({ query: {} }), undefined);
    assert.equal(agentFilter({ query: { agentId: 'agent-1' } }), 'agent-1');
  });

  it('refuses an unsafe or repeated id with 400', () => {
    for (const agentId of ['../x', '', ['a', 'b']]) {
      assert.throws(
        () => agentFilter({ query: { agentId } }),
        error => error.code === 'BAD_REQUEST',
        JSON.stringify(agentId)
      );
    }
  });
});

/**
 * Files that may still name the old API path: this test, the module that
 * records the move, and the e2e check that the old path answers 404.
 */
const OLD_PATH_ALLOWED = new Set([
  'server/tests/schedules-api-path.test.js',
  'server/services/scheduler/tasks/paths.js',
  'tests/e2e/scheduled-tasks.spec.js'
]);

function sourceFiles(dir, out = []) {
  for (const entry of fsSync.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (/\.(c|m)?jsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('grep gate: nothing calls the old API path', () => {
  it('server, client, shared and tests name only /api/schedules', () => {
    const offenders = [];
    for (const dir of ['server', 'client/src', 'shared', 'tests', 'scripts']) {
      const abs = path.join(repoRoot, dir);
      if (!fsSync.existsSync(abs)) continue;
      for (const file of sourceFiles(abs)) {
        const rel = path.relative(repoRoot, file).split(path.sep).join('/');
        if (OLD_PATH_ALLOWED.has(rel)) continue;
        const text = fsSync.readFileSync(file, 'utf8');
        // The API path, and a client call relative to the API base.
        if (
          /\/api\/(admin\/)?scheduled-tasks/.test(text) ||
          /(apiClient\.\w+|makeAdminApiCall)\(\s*[`'"]\/(admin\/)?scheduled-tasks/.test(text)
        ) {
          offenders.push(rel);
        }
      }
    }
    assert.deepEqual(offenders, []);
  });
});
