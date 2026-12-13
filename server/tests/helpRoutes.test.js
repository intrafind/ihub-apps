// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Help (`/api/help/*`) serves the user pages of the shipped documentation to everyone who may use
 * iHub: only pages whose front-matter says `audience: user`, only the files those pages refer to,
 * anonymous visitors only when the platform allows anonymous access, and nothing at all when the
 * `help` feature is off.
 *
 * Native ESM, so `jest.unstable_mockModule` + dynamic imports. Run with
 * `NODE_OPTIONS=--experimental-vm-modules`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockState = { platform: {}, features: {} };

jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
}));
jest.unstable_mockModule('../pathUtils.js', () => ({
  getRootDir: () => '/nonexistent-root'
}));
jest.unstable_mockModule('../configCache.js', () => ({
  default: {
    getPlatform: () => mockState.platform,
    getFeatures: () => mockState.features
  }
}));

const { default: registerHelpRoutes } = await import('../routes/help.js');
const { listDocAssets, loadDocsToc } = await import('../utils/docsLibrary.js');
const { isFeatureEnabled } = await import('../featureRegistry.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

let rootDir;
let docsDir;
let app;

const userPage = (title, body) =>
  `---\ndescription: For users.\naudience: user\ntype: tutorial\n---\n\n# ${title}\n\n${body}\n`;

beforeAll(() => {
  rootDir = mkdtempSync(path.join(os.tmpdir(), 'ihub-help-'));
  docsDir = path.join(rootDir, 'docs');
  mkdirSync(path.join(docsDir, 'assets', 'screenshots'), { recursive: true });
  writeFileSync(
    path.join(docsDir, 'SUMMARY.md'),
    [
      '[Introduction](README.md)',
      '# Get started',
      '- [Admin UI](admin-ui.md)',
      '- [User Guide](user-guide.md)',
      '# Build apps',
      '- [Apps](apps.md)',
      '  - [Compare Mode](compare-mode.md)',
      '# Operate',
      '- [Platform](platform.md)',
      '# FAQ',
      '- [FAQ](faq.md)'
    ].join('\n')
  );
  writeFileSync(path.join(docsDir, 'README.md'), '# iHub Apps\n\nWelcome.\n');
  writeFileSync(
    path.join(docsDir, 'admin-ui.md'),
    '---\naudience: admin\n---\n\n# Admin UI\n\nConfigure zebras.\n\n![Admin](assets/screenshots/admin.png)\n'
  );
  writeFileSync(
    path.join(docsDir, 'user-guide.md'),
    userPage(
      'User Guide',
      'Chat with zebras.\n\n![Start](assets/screenshots/start.png)\n\n<img src="./assets/screenshots/html.png" alt="">\n\nSee [Admin UI](admin-ui.md).'
    )
  );
  writeFileSync(path.join(docsDir, 'apps.md'), '---\naudience: admin\n---\n\n# Apps\n\nApps.\n');
  writeFileSync(path.join(docsDir, 'compare-mode.md'), userPage('Compare Mode', 'Two models.'));
  writeFileSync(
    path.join(docsDir, 'platform.md'),
    '---\naudience: developer\n---\n\n# Platform\n\nPlatform.\n'
  );
  writeFileSync(path.join(docsDir, 'faq.md'), userPage('FAQ', 'Questions.'));
  writeFileSync(path.join(docsDir, 'orphan-user.md'), userPage('Orphan', 'Not in summary.'));
  writeFileSync(path.join(docsDir, 'orphan-admin.md'), '# Orphan admin\n');
  for (const name of ['start.png', 'html.png', 'admin.png', 'unused.png']) {
    writeFileSync(path.join(docsDir, 'assets', 'screenshots', name), 'png');
  }

  app = express();
  // Stands in for the auth setup: `x-test-user` signs a user in.
  app.use((req, res, next) => {
    const id = req.headers['x-test-user'];
    req.user = id ? { id, groups: ['users'] } : { id: 'anonymous', groups: ['anonymous'] };
    next();
  });
  registerHelpRoutes(app, { docsDir });
  app.use(errorHandler);
});

afterAll(() => {
  rmSync(rootDir, { recursive: true, force: true });
});

beforeEach(() => {
  mockState.platform = { anonymousAuth: { enabled: false } };
  mockState.features = {};
});

const asUser = req => req.set('x-test-user', 'alice');

describe('the help feature', () => {
  test('is on by default', () => {
    expect(isFeatureEnabled('help', {})).toBe(true);
  });
});

describe('access', () => {
  test('a signed-in user who is not an admin gets the contents', async () => {
    const res = await asUser(request(app).get('/api/help/toc'));
    expect(res.status).toBe(200);
  });

  test('an anonymous visitor is refused when anonymous access is off', async () => {
    const res = await request(app).get('/api/help/toc');
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('AUTH_REQUIRED');
  });

  test('an anonymous visitor gets Help when anonymous access is on', async () => {
    mockState.platform = { anonymousAuth: { enabled: true } };
    const res = await request(app).get('/api/help/pages/user-guide.md');
    expect(res.status).toBe(200);
  });

  test.each([
    ['/api/help/toc'],
    ['/api/help/pages/user-guide.md'],
    ['/api/help/search?q=zebras'],
    ['/api/help/assets/screenshots/start.png']
  ])('%s is NOT_FOUND when Help is switched off', async url => {
    mockState.features = { help: false };
    const res = await asUser(request(app).get(url));
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
  });
});

describe('GET /api/help/toc', () => {
  test('lists only user pages, in SUMMARY order, under the parts that have them', async () => {
    const res = await asUser(request(app).get('/api/help/toc'));
    expect(res.body.toc).toEqual([
      { title: 'Get started', path: null, part: true, children: [] },
      { title: 'User Guide', path: 'user-guide.md', description: 'For users.', children: [] },
      { title: 'Build apps', path: null, part: true, children: [] },
      { title: 'Compare Mode', path: 'compare-mode.md', description: 'For users.', children: [] },
      { title: 'FAQ', path: null, part: true, children: [] },
      { title: 'FAQ', path: 'faq.md', description: 'For users.', children: [] }
    ]);
    expect(res.body.unlisted).toEqual(['orphan-user.md']);
  });

  test('without an audience the library still returns every page', async () => {
    const { toc } = await loadDocsToc(docsDir);
    expect(toc.map(node => node.path)).toContain('admin-ui.md');
  });
});

describe('GET /api/help/pages/:pageName', () => {
  test('returns a user page', async () => {
    const res = await asUser(request(app).get('/api/help/pages/user-guide.md'));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      path: 'user-guide.md',
      title: 'User Guide',
      audience: 'user'
    });
    expect(res.body.markdown).toContain('Chat with zebras');
  });

  test.each(['admin-ui.md', 'platform.md', 'README.md', 'orphan-admin.md', 'nope.md', '..%2Fx.md'])(
    '%s is NOT_FOUND',
    async name => {
      const res = await asUser(request(app).get(`/api/help/pages/${name}`));
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('NOT_FOUND');
    }
  );
});

describe('GET /api/help/search', () => {
  test('finds user pages and never admin pages', async () => {
    const res = await asUser(request(app).get('/api/help/search').query({ q: 'zebras' }));
    expect(res.status).toBe(200);
    expect(res.body.items.map(item => item.path)).toEqual(['user-guide.md']);
  });

  test('an empty query returns no items', async () => {
    const res = await asUser(request(app).get('/api/help/search'));
    expect(res.body).toEqual({ query: '', items: [] });
  });
});

describe('GET /api/help/assets/*', () => {
  test('lists the files the user pages refer to', async () => {
    const assets = await listDocAssets(docsDir, { audience: 'user' });
    expect([...assets].sort()).toEqual(['screenshots/html.png', 'screenshots/start.png']);
  });

  test.each(['screenshots/start.png', 'screenshots/html.png'])('serves %s', async file => {
    const res = await asUser(request(app).get(`/api/help/assets/${file}`));
    expect(res.status).toBe(200);
  });

  test.each(['screenshots/admin.png', 'screenshots/unused.png', '../user-guide.md', 'nope.png'])(
    'refuses %s',
    async file => {
      const res = await asUser(request(app).get(`/api/help/assets/${file}`));
      expect(res.status).toBe(404);
    }
  );
});
