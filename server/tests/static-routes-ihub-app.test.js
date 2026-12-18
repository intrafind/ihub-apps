// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `<ihub-app>` for host pages on another origin is served at
 * `/packages/ihub-app/`: its script and ES modules need the CORS headers, the hashed files are cached for good, and the files with
 * fixed names are revalidated, so that an upgrade reaches the host pages.
 */

import { jest } from '@jest/globals';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';

jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}));
const HOST = 'https://portal.example.com';
jest.unstable_mockModule('../configCache.js', () => ({
  default: {
    getUI: () => ({ data: {} }),
    getPlatform: () => ({ cors: { origin: [HOST], credentials: true } })
  }
}));

const { default: registerStaticRoutes } = await import('../routes/staticRoutes.js');
const { setupMiddleware } = await import('../middleware/setup.js');

const FILES = [
  'es/ihub-app.js',
  'es/assets/main-abc123.js',
  'umd/bundle.js',
  'umd/app/ihub-app.js',
  'umd/app/assets/main-abc123.js'
];
let rootDir;

beforeAll(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-app-'));
  for (const folder of ['public/packages/ihub-app', 'packages/ihub-app']) {
    for (const file of FILES) {
      const target = path.join(rootDir, folder, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, '// iHub');
    }
  }
});

afterAll(() => {
  fs.rmSync(rootDir, { recursive: true, force: true });
});

function buildApp(isPackaged) {
  const app = express();
  setupMiddleware(app, {});
  registerStaticRoutes(app, { isPackaged, rootDir, basePath: '' });
  return app;
}

describe.each([
  ['production', true],
  ['development', false]
])('/packages/ihub-app in %s', (_mode, isPackaged) => {
  test.each(FILES)('%s is served to an allowed host page', async file => {
    const res = await request(buildApp(isPackaged))
      .get(`/packages/ihub-app/${file}`)
      .set('Origin', HOST);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/javascript/);
    expect(res.headers['access-control-allow-origin']).toBe(HOST);
  });

  test('another origin gets no CORS permission', async () => {
    const res = await request(buildApp(isPackaged))
      .get('/packages/ihub-app/es/ihub-app.js')
      .set('Origin', 'https://other.example.com');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

test('only the files with a hash in their name are cached without revalidation', async () => {
  const app = buildApp(true);
  const cacheControl = async file =>
    (await request(app).get(`/packages/ihub-app/${file}`)).headers['cache-control'];
  expect(await cacheControl('es/assets/main-abc123.js')).toContain('immutable');
  expect(await cacheControl('umd/app/assets/main-abc123.js')).toContain('immutable');
  expect(await cacheControl('umd/bundle.js')).not.toContain('immutable');
  expect(await cacheControl('es/ihub-app.js')).not.toContain('immutable');
  expect(await cacheControl('umd/app/ihub-app.js')).not.toContain('immutable');
});
