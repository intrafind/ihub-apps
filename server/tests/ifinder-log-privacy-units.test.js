// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The small pieces of the S1a log privacy (plan 4.8, control C4, security
 * review #12 and #15), each checked on its own; the end-to-end sweep is
 * `ifinder-privacy-sweep.test.js`.
 *
 *   - `auditItemName` never names an iFinder document by its id or title;
 *   - the error middleware names a request by its route pattern, and one no
 *     route matched (the smart-collection write guard's refusal) as `<unmatched>`;
 *   - `authDebugService` writes no clear-text name or e-mail and no query string;
 *   - `iFinderService` has no `download()` that hands out an authorization
 *     header, and its `_handleError` keeps the status iFinder answered with.
 */
import { jest } from '@jest/globals';

const DOC = 'zq-units-doc-61f3';
const EMAIL = 'zq-units-mail@example.com';
const NAME = 'Zq Units Person';
const TERMS = 'zq-units-terms';

const records = [];
const record =
  level =>
  (...args) =>
    records.push({ level, args });
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: Object.fromEntries(
    ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly', 'log'].map(level => [
      level,
      record(level)
    ])
  )
}));

const { serializeLogRecords } = await import('./helpers/serializeLogRecords.js');
const { default: configCache } = await import('../configCache.js');
const { auditItemName } = await import('../services/projects/projectAudit.js');
await import('../services/projects/kinds/linkKinds.js');
const {
  default: errorHandler,
  captureRouteMount,
  logPathOf
} = await import('../middleware/errorHandler.js');
const { default: authDebugService } = await import('../utils/authDebugService.js');
const { default: iFinderService } = await import('../services/integrations/iFinderService.js');
const { ServiceError } = await import('../utils/ServiceError.js');
const { assertIFinderWriteAllowed } = await import('../middleware/projectAccess.js');
const { default: express } = await import('express');
const { default: request } = await import('supertest');

const logged = () => serializeLogRecords(records);

beforeEach(() => {
  records.length = 0;
});

describe('Given a captured record that holds an Error, when `logged()` serializes the records, then its message and stack are inspected', () => {
  test('an Error named after the document is caught', () => {
    records.push({ level: 'error', args: ['failed', { error: new Error(DOC) }] });
    expect(logged()).toContain(DOC);
  });

  test('an Error whose cause alone names the document is caught', () => {
    records.push({
      level: 'error',
      args: ['failed', { error: new Error('outer', { cause: DOC }) }]
    });
    expect(logged()).toContain(DOC);
  });
});

describe('Given an iFinder document item, when an audit summary names it, then neither its id nor its title appears', () => {
  test('an unnamed document (named after its id) is called by its kind', () => {
    expect(
      auditItemName({ kind: 'ifinder-document', name: DOC, ref: { documentId: DOC } }, 'itm_1')
    ).toBe('iFinder document');
  });

  test('a document named after its title is called by its kind too', () => {
    expect(
      auditItemName({
        kind: 'ifinder-document',
        name: 'Abmahnung Müller',
        ref: { documentId: DOC }
      })
    ).toBe('iFinder document');
  });

  test('an item of another kind whose name is its document id is called by its kind', () => {
    expect(auditItemName({ kind: 'page', name: DOC, ref: { documentId: DOC } })).toBe('iHub page');
  });

  test('a link to a document of another project, which takes the name of the original, is called a linked document', () => {
    const names = [TERMS, 'Abmahnung Müller', DOC].map(name =>
      auditItemName({ kind: 'project-item', name, ref: { projectId: 'p1', itemId: 'itm_9' } })
    );
    expect(names).toEqual(['Linked document', 'Linked document', 'Linked document']);
    expect(auditItemName({ kind: 'project-item', ref: { projectId: 'p1', itemId: 'i' } })).toBe(
      'Linked document'
    );
  });

  test('other items keep their name, and the fallback is used without one', () => {
    expect(auditItemName({ kind: 'upload', name: 'report.pdf' })).toBe('report.pdf');
    expect(auditItemName({ kind: 'upload' }, 'itm_2')).toBe('itm_2');
  });
});

describe('Given a request that matched a route fails, when the error middleware logs it, then it names the route pattern, not the path', () => {
  function respond() {
    const res = {
      headersSent: false,
      statusCode: 200,
      setHeader: () => {},
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      }
    };
    return res;
  }

  test('a 4xx of a route of the app itself logs the pattern', () => {
    const req = {
      method: 'GET',
      path: `/api/projects/p1/items/${DOC}`,
      baseUrl: '',
      route: { path: '/api/projects/:projectId/items/:itemId' }
    };
    errorHandler(new ServiceError('NOT_FOUND', 'gone'), req, respond(), () => {});
    expect(logged()).not.toContain(DOC);
    expect(records[0].args[1].path).toBe('/api/projects/:projectId/items/:itemId');
  });

  test('a request no route matched is named `<unmatched>`, not by its path', () => {
    expect(logPathOf({ path: `/api/projects/${DOC}`, baseUrl: `/api/projects/${DOC}` })).toBe(
      '<unmatched>'
    );
  });
});

describe('Given a route of a mounted router fails, when the global error middleware logs it, then it names the full route pattern, not the path', () => {
  /**
   * Real express, wired as `startup/worker.js` wires it: `captureRouteMount` first, the routers
   * mounted on their paths, the global error middleware last. By the time the error middleware
   * runs, express has restored `req.baseUrl` to the app's, while `req.route` still names the
   * route inside the router.
   */
  function mountedApp(mount, router, { capture = true } = {}) {
    const app = express();
    if (capture) app.use(captureRouteMount);
    app.use(mount, router);
    app.use(errorHandler);
    return app;
  }

  /** A router with the content route of `routes/integrations/files.js`, failing with `error`. */
  function filesRouter(error) {
    const router = express.Router();
    router.get(
      ['/:integration/files/:id/content', '/:integration/files/:id/content/:filename'],
      () => {
        throw error;
      }
    );
    return router;
  }

  const FILES_PATTERN =
    '/api/integrations/:integration/files/:id/content|/:integration/files/:id/content/:filename';

  test('a 500 is logged with the mount and the route pattern, and no document id', async () => {
    const app = mountedApp('/api/integrations', filesRouter(new Error('boom')));
    const res = await request(app).get(`/api/integrations/ifinder/files/${DOC}/content`);
    expect(res.status).toBe(500);
    expect(records).toHaveLength(1);
    expect(records[0].level).toBe('error');
    expect(records[0].args[1]).toMatchObject({ method: 'GET', path: FILES_PATTERN, status: 500 });
    expect(logged()).not.toContain(DOC);
  });

  test('a 4xx is logged with the full pattern too', async () => {
    const app = mountedApp('/api/integrations', filesRouter(new ServiceError('NOT_FOUND', 'gone')));
    const res = await request(app).get(`/api/integrations/ifinder/files/${DOC}/content/a.pdf`);
    expect(res.status).toBe(404);
    expect(records).toHaveLength(1);
    expect(records[0].level).toBe('debug');
    expect(records[0].args[1]).toMatchObject({ path: FILES_PATTERN, status: 404 });
    expect(logged()).not.toContain(DOC);
  });

  test('a route of a router inside a router is logged with both mounts', async () => {
    const outer = express.Router();
    outer.use('/inner', filesRouter(new Error('boom')));
    const app = mountedApp('/api/outer', outer);
    const res = await request(app).get(`/api/outer/inner/ifinder/files/${DOC}/content`);
    expect(res.status).toBe(500);
    expect(records[0].args[1].path).toBe(
      '/api/outer/inner/:integration/files/:id/content|/:integration/files/:id/content/:filename'
    );
    expect(logged()).not.toContain(DOC);
  });

  test('a route of the app reached past a router that matched nothing keeps no mount', async () => {
    const app = express();
    app.use(captureRouteMount);
    app.use('/api/integrations', filesRouter(new Error('not reached')));
    app.get('/api/integrations/:integration/other/:id', () => {
      throw new Error('boom');
    });
    app.use(errorHandler);
    const res = await request(app).get(`/api/integrations/ifinder/other/${DOC}`);
    expect(res.status).toBe(500);
    expect(records[0].args[1].path).toBe('/api/integrations/:integration/other/:id');
    expect(logged()).not.toContain(DOC);
  });

  test('without the capture the mount is lost: what `captureRouteMount` is for', async () => {
    const app = mountedApp('/api/integrations', filesRouter(new Error('boom')), {
      capture: false
    });
    await request(app).get(`/api/integrations/ifinder/files/${DOC}/content`);
    expect(records[0].args[1].path).toBe(
      '/:integration/files/:id/content|/:integration/files/:id/content/:filename'
    );
    expect(logged()).not.toContain(DOC);
  });
});

describe('Given the write guard of `/api/projects/:projectId` refuses a write to a smart collection, when the error middleware logs it, then the line names no project id', () => {
  // A smart collection id as `ifinderProjectIdOf` makes it, unique enough to search the log for.
  const COLLECTION = 'ifc_7d2e51a0-0c4b-4e2a-9f3d-5b1c2a7e9d41';

  /** Real express: the guard as `registerProjectRoutes` mounts it, the global error middleware last. */
  function guardedApp(guard) {
    const app = express();
    app.use('/api/projects/:projectId', (req, _res, next) => {
      guard(req);
      next();
    });
    app.use(errorHandler);
    return app;
  }

  test('a 403 of the guard (no route matched yet) is logged as `<unmatched>`', async () => {
    const app = guardedApp(req => assertIFinderWriteAllowed(req, req.params.projectId));
    const res = await request(app).put(`/api/projects/${COLLECTION}/members`).send({});
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('PROJECT_READ_ONLY');
    expect(records).toHaveLength(1);
    expect(records[0].args[1]).toMatchObject({ method: 'PUT', path: '<unmatched>', status: 403 });
    expect(logged()).not.toContain(COLLECTION);
  });

  test('a 500 thrown before any route matched is logged as `<unmatched>` too', async () => {
    const app = guardedApp(() => {
      throw new Error('boom');
    });
    const res = await request(app).delete(`/api/projects/${COLLECTION}/items/${DOC}`);
    expect(res.status).toBe(500);
    expect(records).toHaveLength(1);
    expect(records[0].level).toBe('error');
    expect(records[0].args[1]).toMatchObject({
      method: 'DELETE',
      path: '<unmatched>',
      status: 500
    });
    expect(logged()).not.toContain(COLLECTION);
    expect(logged()).not.toContain(DOC);
  });
});

describe('Given auth debug logging is on, when a provider logs a user, then the line holds no clear-text name, e-mail or query string', () => {
  function enableAuthDebug(extra = {}) {
    configCache.setCacheEntry('config/platform.json', {
      auth: { debug: { enabled: true, ...extra } }
    });
  }
  afterEach(() => configCache.setCacheEntry('config/platform.json', {}));

  test('names, e-mail addresses and the query string are left out; the user id stays', () => {
    enableAuthDebug();
    authDebugService.log('oidc', 'info', 'user_fields_extracted', {
      userId: 'user-1',
      email: EMAIL,
      userEmail: EMAIL,
      name: NAME,
      userName: NAME,
      preferred_username: EMAIL,
      url: `/api/projects/pickers/ifinder/search?q=${TERMS}`,
      hasEmail: true
    });
    expect(records).toHaveLength(1);
    const text = logged();
    for (const sentinel of [EMAIL, NAME, TERMS]) expect(text).not.toContain(sentinel);
    const entry = records[0].args[1];
    expect(entry.userId).toBe('user-1');
    expect(entry.hasEmail).toBe(true);
    expect(entry.url).toBe('/api/projects/pickers/ifinder/search');
  });

  test('the authentication middleware line of a signed-in user carries no name', async () => {
    enableAuthDebug();
    const { authRequired } = await import('../middleware/authRequired.js');
    authRequired(
      {
        url: `/api/x?q=${TERMS}`,
        method: 'GET',
        headers: {},
        user: { id: 'user-1', name: NAME, email: EMAIL, groups: ['users'] }
      },
      {},
      () => {}
    );
    expect(records.length).toBeGreaterThan(0);
    for (const sentinel of [EMAIL, NAME, TERMS]) expect(logged()).not.toContain(sentinel);
  });
});

describe('iFinderService', () => {
  test('has no download() that returns an authorization header (security review #12)', () => {
    expect(iFinderService.download).toBeUndefined();
  });

  test('_handleError keeps the status iFinder answered with', () => {
    const upstream = Object.assign(new Error('iFinder content fetch failed with status 502'), {
      status: 502
    });
    expect(() => iFinderService._handleError(upstream)).toThrow(
      expect.objectContaining({ status: 502 })
    );
    const refused = Object.assign(new Error('iFinder search failed with status 403'), {
      status: 403
    });
    expect(() => iFinderService._handleError(refused)).toThrow(
      expect.objectContaining({ status: 403 })
    );
  });
});
