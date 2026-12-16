// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A content admin manages only the apps and prompts their groups grant (#4339),
 * by the same rule as the catalog: group membership, inheritance, the `*`
 * wildcard, ids matched without regard to case. A full admin manages all of
 * them. An app or prompt a content admin creates is granted to their own
 * content-admin groups, so they keep it.
 *
 * Native ESM: run with `node --experimental-vm-modules` (the test scripts do).
 */
import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';

/** In-memory `contents/`, keyed by relative path. */
const store = {};
const audits = [];
const clone = value => JSON.parse(JSON.stringify(value));
const listOf = kind =>
  Object.entries(store)
    .filter(([key]) => key.startsWith(`${kind}/`))
    .map(([, value]) => clone(value));

const GROUPS = {
  groups: {
    admins: { id: 'admins', name: 'Admins', permissions: { apps: ['*'], adminAccess: true } },
    editors: {
      id: 'editors',
      name: 'Editors',
      permissions: { apps: ['Chat'], prompts: ['summary'], contentAdmin: true }
    },
    authenticated: { id: 'authenticated', name: 'Authenticated', permissions: { apps: [] } }
  }
};

const chatApp = (id, extra = {}) => ({
  id,
  name: { en: id },
  description: { en: 'An app' },
  color: '#4F46E5',
  icon: 'chat-bubbles',
  system: { en: 'You are a helpful assistant.' },
  enabled: true,
  ...extra
});
const prompt = id => ({ id, name: { en: id }, prompt: { en: 'Do it' }, enabled: true });

/** A content admin of `editors`: their groups grant the app `chat` and the prompt `summary`. */
const EDITOR = {
  id: 'erin',
  username: 'erin',
  isContentAdmin: true,
  groups: ['editors', 'authenticated'],
  permissions: { apps: new Set(['Chat']), prompts: new Set(['summary']) }
};
const FULL_ADMIN = {
  id: 'alice',
  username: 'alice',
  isAdmin: true,
  isContentAdmin: true,
  groups: ['admins', 'authenticated'],
  permissions: { apps: new Set(['*']), prompts: new Set() }
};

jest.unstable_mockModule('../middleware/contentAdminAuth.js', () => ({
  contentAdminAuth: (req, res, next) => next()
}));

jest.unstable_mockModule('../configCache.js', () => ({
  default: {
    getApps: () => ({ data: listOf('apps'), etag: 'apps-etag' }),
    getPrompts: () => ({ data: listOf('prompts'), etag: 'prompts-etag' }),
    getGroups: () => ({ data: clone(store['config/groups.json']) }),
    getPlatform: () => ({ auth: {} }),
    refreshAppsCache: async () => {},
    refreshPromptsCache: async () => {},
    refreshCacheEntry: async () => {}
  }
}));

jest.unstable_mockModule('../services/config/ConfigStore.js', () => ({
  default: {
    readJson: async rel => (rel in store ? clone(store[rel]) : null),
    writeJson: async (rel, data) => {
      store[rel] = clone(data);
    },
    createJson: async (rel, data) => {
      if (rel in store) {
        const error = new Error('exists');
        error.code = 'EEXIST';
        throw error;
      }
      store[rel] = clone(data);
    },
    updateJson: async (rel, mutate) => {
      const next = await mutate(clone(store[rel]));
      if (next !== undefined) store[rel] = clone(next);
      return { data: store[rel], written: next !== undefined };
    },
    remove: async rel => {
      if (!(rel in store)) return false;
      delete store[rel];
      return true;
    },
    resolveIdToPath: async (kind, id) => `${kind}/${id}.json`
  }
}));

jest.unstable_mockModule('../utils/installationCleanup.js', () => ({
  removeMarketplaceInstallation: async () => {}
}));
jest.unstable_mockModule('../services/AuditLogService.js', () => ({
  logAudit: async ({ req: _req, ...entry }) => {
    audits.push(entry);
  }
}));
jest.unstable_mockModule('../services/ChangeHistoryService.js', () => ({
  saveSnapshot: async () => {}
}));

const { default: registerAdminAppsRoutes } = await import('../routes/admin/apps.js');
const { default: registerAdminPromptsRoutes } = await import('../routes/admin/prompts.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { mayManageContent, manageableContent, managesAllContent } =
  await import('../utils/contentAdminScope.js');

function server(user) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  registerAdminAppsRoutes(app);
  registerAdminPromptsRoutes(app);
  app.use(errorHandler);
  return app;
}

beforeEach(() => {
  for (const key of Object.keys(store)) delete store[key];
  store['apps/chat.json'] = chatApp('chat', { order: 1 });
  store['apps/hr-bot.json'] = chatApp('hr-bot', { order: 2 });
  store['apps/translator.json'] = chatApp('translator', { order: 3 });
  store['prompts/summary.json'] = prompt('summary');
  store['prompts/secret.json'] = prompt('secret');
  store['config/groups.json'] = clone(GROUPS);
  audits.length = 0;
});

describe('contentAdminScope', () => {
  it('lets a full admin manage everything', () => {
    expect(managesAllContent(FULL_ADMIN, 'prompts')).toBe(true);
    expect(mayManageContent(FULL_ADMIN, 'prompts', 'anything')).toBe(true);
  });

  it('lets a content admin manage what their groups grant, ignoring case', () => {
    expect(mayManageContent(EDITOR, 'apps', 'chat')).toBe(true);
    expect(mayManageContent(EDITOR, 'apps', 'hr-bot')).toBe(false);
    expect(managesAllContent(EDITOR, 'apps')).toBe(false);
  });

  it('follows the wildcard', () => {
    const wide = { ...EDITOR, permissions: { apps: ['*'] } };
    expect(managesAllContent(wide, 'apps')).toBe(true);
    expect(mayManageContent(wide, 'apps', 'hr-bot')).toBe(true);
  });

  it('gives app access alone no admin rights', () => {
    const user = { id: 'u', permissions: { apps: new Set(['*']) } };
    expect(mayManageContent(user, 'apps', 'chat')).toBe(false);
    expect(manageableContent(user, 'apps', [{ id: 'chat' }])).toEqual([]);
  });
});

describe('apps for a content admin', () => {
  it('lists only the apps their groups grant', async () => {
    const res = await request(server(EDITOR)).get('/api/admin/apps');
    expect(res.status).toBe(200);
    expect(res.body.items.map(a => a.id)).toEqual(['chat']);
    // Not the ETag of the full list, which a full admin gets.
    const full = await request(server(FULL_ADMIN)).get('/api/admin/apps');
    expect(full.body.items).toHaveLength(3);
    expect(res.headers.etag).not.toBe(full.headers.etag);
  });

  it('offers only their apps to copy', async () => {
    const res = await request(server(EDITOR)).get('/api/admin/apps/templates');
    expect(res.body.items.map(a => a.id)).toEqual(['chat']);
  });

  it.each([
    ['open', r => r.get('/api/admin/apps/hr-bot')],
    ['edit', r => r.put('/api/admin/apps/hr-bot').send(chatApp('hr-bot'))],
    ['unpublish', r => r.post('/api/admin/apps/hr-bot/_toggle').send({ enabled: false })],
    ['delete', r => r.delete('/api/admin/apps/hr-bot')],
    ['reorder', r => r.post('/api/admin/apps/_reorder').send({ ids: ['hr-bot', 'chat'] })]
  ])('refuses to %s an app their groups do not grant', async (_label, call) => {
    const before = clone(store['apps/hr-bot.json']);
    const res = await call(request(server(EDITOR)));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
    expect(store['apps/hr-bot.json']).toEqual(before);
  });

  it('answers an unknown app like one they may not manage', async () => {
    const res = await request(server(EDITOR)).get('/api/admin/apps/nowhere');
    expect(res.status).toBe(403);
  });

  it('opens and edits an app their groups grant', async () => {
    const get = await request(server(EDITOR)).get('/api/admin/apps/chat');
    expect(get.status).toBe(200);
    const put = await request(server(EDITOR))
      .put('/api/admin/apps/chat')
      .send(chatApp('chat', { order: 1, description: { en: 'Changed' } }));
    expect(put.status).toBe(200);
    expect(store['apps/chat.json'].description.en).toBe('Changed');
  });

  it('switches off only their own apps with the wildcard', async () => {
    const res = await request(server(EDITOR))
      .post('/api/admin/apps/*/_toggle')
      .send({ enabled: false });
    expect(res.status).toBe(200);
    expect(store['apps/chat.json'].enabled).toBe(false);
    expect(store['apps/hr-bot.json'].enabled).toBe(true);
    expect(store['apps/translator.json'].enabled).toBe(true);
  });

  it('grants a new app to their content-admin group, so they keep it', async () => {
    const res = await request(server(EDITOR)).post('/api/admin/apps').send(chatApp('helper'));
    expect(res.status).toBe(201);
    const groups = store['config/groups.json'].groups;
    expect(groups.editors.permissions.apps).toEqual(['Chat', 'helper']);
    // Not the group every signed-in user carries.
    expect(groups.authenticated.permissions.apps).toEqual([]);
    expect(audits.some(a => a.resource === 'group' && a.resourceId === 'editors')).toBe(true);
  });
});

describe('apps for a full admin', () => {
  it('opens any app and changes no group when creating one', async () => {
    expect((await request(server(FULL_ADMIN)).get('/api/admin/apps/hr-bot')).status).toBe(200);
    const res = await request(server(FULL_ADMIN)).post('/api/admin/apps').send(chatApp('helper'));
    expect(res.status).toBe(201);
    expect(store['config/groups.json']).toEqual(GROUPS);
  });
});

describe('prompts for a content admin', () => {
  it('lists only the prompts their groups grant', async () => {
    const res = await request(server(EDITOR)).get('/api/admin/prompts');
    expect(res.status).toBe(200);
    expect(res.body.items.map(p => p.id)).toEqual(['summary']);
  });

  it.each([
    ['open', r => r.get('/api/admin/prompts/secret')],
    ['edit', r => r.put('/api/admin/prompts/secret').send(prompt('secret'))],
    ['disable', r => r.post('/api/admin/prompts/secret/_toggle').send({ enabled: false })],
    ['delete', r => r.delete('/api/admin/prompts/secret')]
  ])('refuses to %s a prompt their groups do not grant', async (_label, call) => {
    const res = await call(request(server(EDITOR)));
    expect(res.status).toBe(403);
    expect(store['prompts/secret.json']).toEqual(prompt('secret'));
  });

  it('opens a prompt their groups grant', async () => {
    const res = await request(server(EDITOR)).get('/api/admin/prompts/summary');
    expect(res.status).toBe(200);
  });

  it('grants a new prompt to their content-admin group', async () => {
    const res = await request(server(EDITOR)).post('/api/admin/prompts').send(prompt('fresh'));
    expect(res.status).toBe(201);
    expect(store['config/groups.json'].groups.editors.permissions.prompts).toEqual([
      'summary',
      'fresh'
    ]);
  });
});
