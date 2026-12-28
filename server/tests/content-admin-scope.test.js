// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a content admin (`permissions.contentAdmin`, no `adminAccess`) may manage
 * beyond apps, prompts and projects: skills, workflows and the marketplace items
 * of those types. Models, integrations, the registries, the user-skill settings
 * and the workflow executions of all users stay with full admins.
 *
 * Native ESM, so `jest.unstable_mockModule` + dynamic imports. Run with
 * `NODE_OPTIONS=--experimental-vm-modules`.
 */
import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';

const registryService = {
  listRegistries: jest.fn(),
  getAllItems: jest.fn(),
  getItemDetail: jest.fn(),
  createRegistry: jest.fn()
};
const contentInstaller = {
  install: jest.fn(),
  update: jest.fn(),
  uninstall: jest.fn(),
  detach: jest.fn()
};

jest.unstable_mockModule('../services/marketplace/RegistryService.js', () => ({
  default: registryService
}));
const realInstaller = await import('../services/marketplace/ContentInstaller.js');
jest.unstable_mockModule('../services/marketplace/ContentInstaller.js', () => ({
  ...realInstaller,
  default: contentInstaller
}));
jest.unstable_mockModule('../services/AuditLogService.js', () => ({
  logAuditDurably: async () => {},
  logAudit: () => {}
}));
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
}));
const realSse = await import('../utils/sseChannel.js');
// The workflow routes start an interval at import; the test must not keep the process alive.
jest.unstable_mockModule('../utils/sseChannel.js', () => ({
  ...realSse,
  startInactiveClientSweep: () => {}
}));

const { default: configCache } = await import('../configCache.js');
const { adminAuth } = await import('../middleware/adminAuth.js');
const { contentAdminAuth } = await import('../middleware/contentAdminAuth.js');
const { default: registerMarketplaceRoutes, CONTENT_ADMIN_MARKETPLACE_TYPES } =
  await import('../routes/admin/marketplace.js');
const { default: registerAdminSkillsRoutes } = await import('../routes/admin/skills.js');
const { default: registerWorkflowRoutes } = await import('../routes/workflow/workflowRoutes.js');
const { default: registerIntegrationBuilderRoutes } =
  await import('../routes/admin/integrationBuilder.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

configCache.getFeatures = () => ({ marketplace: true, workflows: true, skills: true });

const CONTENT_ADMIN = {
  id: 'carla',
  groups: ['content-admins'],
  isContentAdmin: true,
  // Groups that grant every app, prompt, skill and workflow.
  permissions: {
    apps: new Set(['*']),
    prompts: new Set(['*']),
    skills: new Set(['*']),
    workflows: new Set(['*'])
  }
};
const ADMIN = { id: 'root', groups: ['admins'], isAdmin: true, isContentAdmin: true };

/** The routes a register function adds, with their handlers in order. */
function captureRoutes(register) {
  const routes = [];
  const record =
    method =>
    (routePath, ...handlers) =>
      routes.push({ method, routePath, handlers });
  register({
    get: record('get'),
    post: record('post'),
    put: record('put'),
    patch: record('patch'),
    delete: record('delete'),
    use: () => {}
  });
  return routes;
}

/** The guard of a route: `content` for contentAdminAuth, `admin` for adminAuth. */
function guardOf(routes, method, routePath) {
  const found = routes.find(r => r.method === method && r.routePath.endsWith(routePath));
  if (!found) throw new Error(`${method.toUpperCase()} ${routePath} is not registered`);
  if (found.handlers.includes(contentAdminAuth)) return 'content';
  if (found.handlers.includes(adminAuth)) return 'admin';
  return 'none';
}

describe('which routes a content admin may call', () => {
  const skills = captureRoutes(registerAdminSkillsRoutes);
  const workflows = captureRoutes(registerWorkflowRoutes);
  const marketplace = captureRoutes(registerMarketplaceRoutes);
  const builder = captureRoutes(registerIntegrationBuilderRoutes);

  it.each([
    ['get', '/api/admin/skills'],
    ['get', '/api/admin/skills/:name'],
    ['put', '/api/admin/skills/:name'],
    ['delete', '/api/admin/skills/:name'],
    ['post', '/api/admin/skills/:name/_toggle'],
    ['get', '/api/admin/skills/:name/export'],
    ['post', '/api/admin/skills/_import'],
    ['get', '/api/admin/skills/:name/files/*filePath']
  ])('skills: %s %s', (method, routePath) => {
    expect(guardOf(skills, method, routePath)).toBe('content');
  });

  it('keeps the user-skill settings with full admins', () => {
    expect(guardOf(skills, 'get', '/api/admin/user-skills/settings')).toBe('admin');
    expect(guardOf(skills, 'put', '/api/admin/user-skills/settings')).toBe('admin');
  });

  it.each([
    ['post', '/api/workflows'],
    ['put', '/api/workflows/:id'],
    ['delete', '/api/workflows/:id'],
    ['post', '/api/workflows/:id/publish'],
    ['get', '/api/admin/workflows'],
    ['post', '/api/admin/workflows/:id/_toggle']
  ])('workflows: %s %s', (method, routePath) => {
    expect(guardOf(workflows, method, routePath)).toBe('content');
  });

  it('keeps the executions of all users with full admins', () => {
    expect(guardOf(workflows, 'get', '/api/admin/workflows/executions')).toBe('admin');
  });

  it('lets the workflow editor read the tool list, and nothing else of the integration builder', () => {
    expect(guardOf(builder, 'get', '/api/admin/integrations/tools')).toBe('content');
    expect(guardOf(builder, 'post', '/api/admin/integrations/builder/_import')).toBe('admin');
  });

  it.each([
    ['get', '/api/admin/marketplace'],
    ['get', '/api/admin/marketplace/registries'],
    ['get', '/api/admin/marketplace/registries/:registryId/items/:type/:name'],
    ['post', '/api/admin/marketplace/registries/:registryId/items/:type/:name/_install'],
    ['post', '/api/admin/marketplace/registries/:registryId/items/:type/:name/_update'],
    ['post', '/api/admin/marketplace/registries/:registryId/items/:type/:name/_uninstall'],
    ['post', '/api/admin/marketplace/registries/:registryId/items/:type/:name/_detach'],
    ['get', '/api/admin/marketplace/installations'],
    ['get', '/api/admin/marketplace/updates']
  ])('marketplace: %s %s', (method, routePath) => {
    expect(guardOf(marketplace, method, routePath)).toBe('content');
  });

  it.each([
    ['post', '/api/admin/marketplace/registries'],
    ['get', '/api/admin/marketplace/registries/:registryId'],
    ['put', '/api/admin/marketplace/registries/:registryId'],
    ['delete', '/api/admin/marketplace/registries/:registryId'],
    ['post', '/api/admin/marketplace/registries/:registryId/_refresh'],
    ['post', '/api/admin/marketplace/registries/_test']
  ])('keeps the registries with full admins: %s %s', (method, routePath) => {
    expect(guardOf(marketplace, method, routePath)).toBe('admin');
  });
});

describe('the marketplace for a content admin', () => {
  let user;
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = user;
    next();
  });
  registerMarketplaceRoutes(app);
  app.use(errorHandler);

  const item = (type, action) =>
    `/api/admin/marketplace/registries/main/items/${type}/thing${action ? `/${action}` : ''}`;

  beforeEach(() => {
    user = CONTENT_ADMIN;
    for (const fn of [...Object.values(registryService), ...Object.values(contentInstaller)]) {
      fn.mockReset();
    }
  });

  it('offers apps, prompts, skills and workflows only', () => {
    expect(CONTENT_ADMIN_MARKETPLACE_TYPES).toEqual(['app', 'prompt', 'skill', 'workflow']);
  });

  it('asks the catalog for the content types only; a full admin gets every type', async () => {
    registryService.getAllItems.mockResolvedValue({ items: [], nextCursor: null, total: 0 });
    await request(app).get('/api/admin/marketplace?type=model').expect(200);
    expect(registryService.getAllItems.mock.calls[0][0]).toMatchObject({
      types: CONTENT_ADMIN_MARKETPLACE_TYPES,
      type: 'model'
    });

    user = ADMIN;
    await request(app).get('/api/admin/marketplace').expect(200);
    expect(registryService.getAllItems.mock.calls[1][0].types).toBeNull();
  });

  it('lists the registries without their source or credentials', async () => {
    registryService.listRegistries.mockResolvedValue([
      {
        id: 'main',
        name: 'Main',
        enabled: true,
        source: 'https://example.com/catalog.json',
        auth: { type: 'bearer', token: '***REDACTED***' }
      }
    ]);
    const res = await request(app).get('/api/admin/marketplace/registries').expect(200);
    expect(res.body).toEqual({ items: [{ id: 'main', name: 'Main', enabled: true }] });

    user = ADMIN;
    const full = await request(app).get('/api/admin/marketplace/registries').expect(200);
    expect(full.body.items[0].source).toBe('https://example.com/catalog.json');
  });

  it.each(['app', 'prompt', 'skill', 'workflow'])('installs a %s', async type => {
    contentInstaller.install.mockResolvedValue({ type, itemId: 'thing' });
    await request(app).post(item(type, '_install')).send({}).expect(201);
    expect(contentInstaller.install).toHaveBeenCalledWith(
      'main',
      type,
      'thing',
      expect.any(String),
      {
        replaceLocal: false,
        version: undefined
      }
    );
  });

  it.each([
    ['model', '_install'],
    ['integration', '_install'],
    ['model', '_update'],
    ['integration', '_uninstall'],
    ['model', '_detach']
  ])('refuses a %s (%s) with FORBIDDEN and changes nothing', async (type, action) => {
    const res = await request(app).post(item(type, action)).send({}).expect(403);
    expect(res.body.code).toBe('FORBIDDEN');
    for (const fn of Object.values(contentInstaller)) expect(fn).not.toHaveBeenCalled();
  });

  it('refuses the detail of an integration, and serves the one of a skill', async () => {
    const res = await request(app).get(item('integration')).expect(403);
    expect(res.body.code).toBe('FORBIDDEN');
    expect(registryService.getItemDetail).not.toHaveBeenCalled();

    registryService.getItemDetail.mockResolvedValue({ type: 'app', name: 'thing' });
    await request(app).get(item('app')).expect(200);
  });

  it('lets a full admin install an integration', async () => {
    user = ADMIN;
    contentInstaller.install.mockResolvedValue({ type: 'integration', itemId: 'thing' });
    await request(app).post(item('integration', '_install')).send({}).expect(201);
  });

  it('refuses to add a registry', async () => {
    const res = await request(app)
      .post('/api/admin/marketplace/registries')
      .send({ id: 'x' })
      .expect(403);
    expect(res.body.code).toBe('FORBIDDEN');
    expect(registryService.createRegistry).not.toHaveBeenCalled();
  });

  it('lists the installations of the content types only', async () => {
    const realGetInstallations = configCache.getInstallations;
    configCache.getInstallations = () => ({
      data: {
        installations: {
          'app:a': { type: 'app', itemId: 'a' },
          'model:m': { type: 'model', itemId: 'm' },
          'integration:i': { type: 'integration', itemId: 'i' },
          'skill:s': { type: 'skill', itemId: 's' }
        }
      }
    });
    try {
      const res = await request(app).get('/api/admin/marketplace/installations').expect(200);
      expect(Object.keys(res.body).sort()).toEqual(['app:a', 'skill:s']);

      user = ADMIN;
      const full = await request(app).get('/api/admin/marketplace/installations').expect(200);
      expect(Object.keys(full.body)).toHaveLength(4);
    } finally {
      configCache.getInstallations = realGetInstallations;
    }
  });

  describe('whose groups grant single items (#4339)', () => {
    const NARROW = {
      ...CONTENT_ADMIN,
      permissions: { apps: new Set(['mine']), skills: new Set(['mine']) }
    };
    const own = (type, name, action) =>
      `/api/admin/marketplace/registries/main/items/${type}/${name}/${action}`;

    beforeEach(() => {
      user = NARROW;
    });

    it.each(['_update', '_uninstall', '_detach'])(
      'refuses to %s an item their groups do not grant',
      async action => {
        const res = await request(app)
          .post(own('app', 'theirs', action))
          .send({})
          .expect(403);
        expect(res.body.code).toBe('FORBIDDEN');
        for (const fn of Object.values(contentInstaller)) expect(fn).not.toHaveBeenCalled();
      }
    );

    it('refuses to replace local content their groups do not grant', async () => {
      await request(app)
        .post(own('skill', 'theirs', '_install'))
        .send({ replaceLocal: true })
        .expect(403);
      expect(contentInstaller.install).not.toHaveBeenCalled();
    });

    it('uninstalls an item their groups grant', async () => {
      contentInstaller.uninstall.mockResolvedValue();
      await request(app)
        .post(own('app', 'mine', '_uninstall'))
        .send({})
        .expect(204);
    });

    it('lists only the installations of content they manage', async () => {
      const realGetInstallations = configCache.getInstallations;
      configCache.getInstallations = () => ({
        data: {
          installations: {
            'app:mine': { type: 'app', itemId: 'mine' },
            'app:theirs': { type: 'app', itemId: 'theirs' },
            'skill:mine': { type: 'skill', itemId: 'mine' }
          }
        }
      });
      try {
        const res = await request(app).get('/api/admin/marketplace/installations').expect(200);
        expect(Object.keys(res.body).sort()).toEqual(['app:mine', 'skill:mine']);
      } finally {
        configCache.getInstallations = realGetInstallations;
      }
    });
  });

  it('refuses a user who is neither admin nor content admin', async () => {
    user = { id: 'u', groups: ['users'] };
    const res = await request(app).get('/api/admin/marketplace').expect(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });
});

describe('skills and workflows for a content admin whose groups grant single items (#4339)', () => {
  const NARROW = {
    ...CONTENT_ADMIN,
    permissions: { skills: new Set(['mine']), workflows: new Set(['mine']) }
  };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = NARROW;
    next();
  });
  registerAdminSkillsRoutes(app);
  registerWorkflowRoutes(app);
  app.use(errorHandler);

  it('lists only the skills their groups grant', async () => {
    const realGetSkills = configCache.getSkills;
    configCache.getSkills = () => ({
      data: [{ name: 'mine' }, { name: 'theirs' }],
      etag: 'skills'
    });
    try {
      const res = await request(app).get('/api/admin/skills').expect(200);
      expect(res.body.skills.map(skill => skill.name)).toEqual(['mine']);
    } finally {
      configCache.getSkills = realGetSkills;
    }
  });

  it.each([
    ['get', '/api/admin/skills/theirs'],
    ['put', '/api/admin/skills/theirs'],
    ['post', '/api/admin/skills/theirs/_toggle'],
    ['delete', '/api/admin/skills/theirs'],
    ['get', '/api/admin/skills/theirs/export'],
    ['get', '/api/admin/skills/theirs/files/SKILL.md'],
    ['put', '/api/workflows/theirs'],
    ['delete', '/api/workflows/theirs'],
    ['post', '/api/workflows/theirs/publish'],
    ['post', '/api/admin/workflows/theirs/_toggle']
  ])('refuses %s %s', async (method, url) => {
    const res = await request(app)[method](url).send({}).expect(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });
});
