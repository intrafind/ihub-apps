// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Guardrails: `/api/admin/guardrails` (`routes/admin/guardrails.js`).
 *
 * Pinned here: the list is `{ items, nextCursor }` with an `ETag`; create
 * answers 201 with `Location` and refuses a taken id with 409; an invalid
 * guardrail is 400 with the field; a stale `If-Match` is 412 and writes
 * nothing; PUT keeps the id of the path; DELETE is 204; a switch from
 * observing to acting is an audit entry of its own; `_test` answers findings
 * with offsets and never lets the sample text into the audit log.
 */
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runHandler } from './helpers/runHandler.js';

const ROOT = fsSync.realpathSync(fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-guardrails-')));
fsSync.mkdirSync(path.join(ROOT, 'contents', 'config'), { recursive: true });
process.env.APP_ROOT_DIR = ROOT;
process.env.CONTENTS_DIR = 'contents';

const { default: registerRoutes } = await import('../routes/admin/guardrails.js');
const { default: configStore } = await import('../services/config/ConfigStore.js');
const { default: configCache } = await import('../configCache.js');
const { revisionOf } = await import('../utils/configRevision.js');
const { flushAuditLog, queryAuditLog } = await import('../services/AuditLogService.js');

const routes = [];
registerRoutes(
  Object.fromEntries(
    ['get', 'post', 'put', 'delete'].map(method => [
      method,
      (routePath, ...handlers) => routes.push({ method, routePath, handlers })
    ])
  )
);

function handlerOf(method, suffix) {
  const found = routes.find(entry => entry.method === method && entry.routePath.endsWith(suffix));
  assert.ok(found, `${method} ${suffix} must be registered`);
  return found.handlers[found.handlers.length - 1];
}

function makeResponse() {
  const res = { statusCode: 200, body: null, headers: {}, ended: false };
  res.status = code => {
    res.statusCode = code;
    return res;
  };
  res.json = value => {
    res.body = value;
    return res;
  };
  res.type = () => res;
  res.send = value => {
    res.body = value;
    return res;
  };
  res.end = () => {
    res.ended = true;
    return res;
  };
  res.setHeader = (name, value) => {
    res.headers[String(name).toLowerCase()] = value;
    return res;
  };
  res.set = res.setHeader;
  return res;
}

async function call(method, suffix, { body, params = {}, headers = {} } = {}) {
  const lower = Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value])
  );
  const req = {
    method: method.toUpperCase(),
    params,
    body,
    query: {},
    headers: lower,
    get: name => lower[String(name).toLowerCase()],
    user: { id: 'admin', username: 'admin', groups: ['admins'] },
    ip: '127.0.0.1',
    originalUrl: `/api/admin${suffix}`
  };
  const res = makeResponse();
  await runHandler(handlerOf(method, suffix), req, res);
  return { req, res };
}

function newGuardrail(overrides = {}) {
  return {
    id: 'project-names',
    name: { en: 'Project names', de: 'Projektnamen' },
    stages: ['input'],
    detectors: [{ type: 'wordlist', label: 'projects', words: ['Falcon'] }],
    action: 'observe',
    message: { en: 'This message names an internal project.' },
    appliesTo: { platform: true },
    ...overrides
  };
}

let stored;
let originals;

before(() => {
  originals = {
    updateJson: configStore.updateJson,
    readJsonStrict: configStore.readJsonStrict,
    refresh: configCache.refreshCacheEntry
  };
  configStore.readJsonStrict = async () => (stored === null ? null : structuredClone(stored));
  configStore.updateJson = async (_file, mutate) => {
    const next = await mutate(stored === null ? null : structuredClone(stored));
    if (next === undefined) return { data: stored, written: false };
    stored = structuredClone(next);
    return { data: next, written: true };
  };
  configCache.refreshCacheEntry = async () => {};
});

after(() => {
  configStore.updateJson = originals.updateJson;
  configStore.readJsonStrict = originals.readJsonStrict;
  configCache.refreshCacheEntry = originals.refresh;
  fsSync.rmSync(ROOT, { recursive: true, force: true });
});

beforeEach(() => {
  stored = {
    version: 1,
    guardrails: [
      newGuardrail({ id: 'existing', detectors: [{ type: 'builtin', patterns: ['email'] }] })
    ]
  };
});

describe('GET /api/admin/guardrails', () => {
  it('lists the guardrails with the revision as ETag', async () => {
    const { res } = await call('get', '/guardrails');
    assert.equal(res.statusCode, 200);
    assert.deepEqual(
      res.body.items.map(item => item.id),
      ['existing']
    );
    assert.equal(res.body.nextCursor, null);
    assert.equal(res.headers.etag, `"${revisionOf(stored)}"`);
  });

  it('answers an empty list when there is no file', async () => {
    stored = null;
    const { res } = await call('get', '/guardrails');
    assert.deepEqual(res.body.items, []);
  });
});

describe('POST /api/admin/guardrails', () => {
  it('creates a guardrail with 201 and Location', async () => {
    const { res } = await call('post', '/guardrails', { body: newGuardrail() });
    assert.equal(res.statusCode, 201);
    assert.match(res.headers.location, /\/api\/admin\/guardrails\/project-names$/);
    assert.equal(stored.guardrails.length, 2);
    // Defaults are filled in.
    assert.equal(stored.guardrails[1].unattended, 'observe');
  });

  it('refuses a taken id with 409', async () => {
    const { res } = await call('post', '/guardrails', { body: newGuardrail({ id: 'existing' }) });
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, 'CONFLICT');
    assert.equal(stored.guardrails.length, 1);
  });

  it('refuses a new guardrail whose id names an admin page', async () => {
    const { res } = await call('post', '/guardrails', { body: newGuardrail({ id: 'evaluation' }) });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, 'VALIDATION_FAILED');
    assert.equal(stored.guardrails.length, 1);
  });

  it('refuses an invalid guardrail with 400 and the field', async () => {
    const { res } = await call('post', '/guardrails', {
      body: newGuardrail({
        stages: ['output'],
        detectors: [{ type: 'regex', label: 'x', pattern: 'a+' }]
      })
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, 'VALIDATION_FAILED');
    assert.match(JSON.stringify(res.body), /detectors\.0\.pattern/);
  });

  it('refuses a stale If-Match with 412 and writes nothing', async () => {
    const { res } = await call('post', '/guardrails', {
      body: newGuardrail(),
      headers: { 'If-Match': '"stale"' }
    });
    assert.equal(res.statusCode, 412);
    assert.equal(stored.guardrails.length, 1);
  });
});

describe('PUT and DELETE /api/admin/guardrails/{id}', () => {
  it('replaces a guardrail and keeps the id of the path', async () => {
    const { res } = await call('put', '/guardrails/:id', {
      params: { id: 'existing' },
      body: newGuardrail({ id: 'other', action: 'warn' })
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.id, 'existing');
    assert.equal(stored.guardrails[0].action, 'warn');
  });

  it('audits a switch from observing to acting on its own', async () => {
    await call('put', '/guardrails/:id', {
      params: { id: 'existing' },
      body: newGuardrail({ action: 'block' })
    });
    await flushAuditLog();
    const { entries } = await queryAuditLog({ resource: 'guardrail', limit: 10 });
    assert.ok(
      entries.some(entry => /from observing to acting/.test(entry.summary || '')),
      JSON.stringify(entries.map(entry => entry.summary))
    );
  });

  it('answers 404 for an unknown id', async () => {
    const { res } = await call('put', '/guardrails/:id', {
      params: { id: 'nope' },
      body: newGuardrail()
    });
    assert.equal(res.statusCode, 404);
  });

  it('deletes with 204', async () => {
    const { res } = await call('delete', '/guardrails/:id', { params: { id: 'existing' } });
    assert.equal(res.statusCode, 204);
    assert.equal(stored.guardrails.length, 0);
  });
});

describe('POST /api/admin/guardrails/_test', () => {
  it('answers findings with offsets and the verdict', async () => {
    const text = 'Mail max.mustermann@example.com about Falcon';
    const { req, res } = await call('post', '/guardrails/_test', {
      body: {
        guardrail: newGuardrail({
          action: 'warn',
          detectors: [
            { type: 'builtin', patterns: ['email'] },
            { type: 'wordlist', label: 'projects', words: ['Falcon'] }
          ]
        }),
        text
      }
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.verdict, 'warn');
    assert.deepEqual(res.body.kinds, { email: 1, word: 1 });
    const [email] = res.body.findings;
    assert.equal(text.slice(email.start, email.end), 'max.mustermann@example.com');
    // The audit middleware must not copy the sample text into the audit log.
    assert.equal(req._auditLogged, true);
  });

  it('asks the check service even when a pattern refuses, and audits a credential it sends', async () => {
    const http = await import('node:http');
    const seen = [];
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', chunk => (raw += chunk));
      req.on('end', () => {
        seen.push({ headers: req.headers, body: JSON.parse(raw) });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ verdict: 'flag', categories: ['customer'] }));
      });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    configCache.setCacheEntry('config/credentials.json', {
      credentials: { 'dlp-token': { type: 'bearer', token: 'route-test-token' } }
    });
    try {
      const { port } = server.address();
      const text = 'Mail max.mustermann@example.com about K-4711';
      const { res } = await call('post', '/guardrails/_test', {
        body: {
          guardrail: newGuardrail({
            id: 'company-dlp',
            action: 'block',
            detectors: [
              { type: 'builtin', patterns: ['email'] },
              {
                type: 'webhook',
                url: `http://127.0.0.1:${port}/check`,
                credentialRef: 'dlp-token'
              }
            ]
          }),
          text
        }
      });
      assert.equal(res.statusCode, 200);
      assert.equal(seen.length, 1);
      assert.equal(seen[0].headers.authorization, 'Bearer route-test-token');
      assert.deepEqual(res.body.kinds, { email: 1, flagged: 1 });
      await flushAuditLog();
      const { entries } = await queryAuditLog({ resource: 'guardrail', limit: 20 });
      const entry = entries.find(each => /Try it sent credentials/.test(each.summary || ''));
      assert.ok(entry, JSON.stringify(entries.map(each => each.action)));
      assert.deepEqual(entry.details.credentialRefs, ['dlp-token']);
      assert.deepEqual(entry.details.hosts, [`127.0.0.1:${port}`]);
      assert.equal(JSON.stringify(entries).includes('K-4711'), false);
      assert.equal(JSON.stringify(entries).includes('route-test-token'), false);
    } finally {
      configCache.setCacheEntry('config/credentials.json', { credentials: {} });
      await new Promise(resolve => server.close(resolve));
    }
  });

  it('refuses a text over the limit', async () => {
    const { res } = await call('post', '/guardrails/_test', {
      body: { guardrail: newGuardrail(), text: 'x'.repeat(20001) }
    });
    assert.equal(res.statusCode, 400);
  });
});

describe('GET /api/admin/guardrail-templates', () => {
  it('answers templates that are valid guardrails once they have an id', async () => {
    const { guardrailSchema } = await import('../validators/guardrailsConfigSchema.js');
    const { res } = await call('get', '/guardrail-templates');
    assert.ok(res.body.items.length >= 3);
    for (const template of res.body.items) {
      // A model check's template leaves the model to the admin (#4435).
      const detectors = template.guardrail.detectors.map(detector =>
        detector.type === 'modelCheck' ? { ...detector, model: 'local-small' } : detector
      );
      assert.equal(
        guardrailSchema.safeParse({
          id: template.templateId,
          ...template.guardrail,
          detectors
        }).success,
        true,
        template.templateId
      );
    }
  });

  it('leaves the checking model of a model-check template to the admin', async () => {
    const { res } = await call('get', '/guardrail-templates');
    const injection = res.body.items.find(item => item.templateId === 'prompt-injection');
    assert.ok(injection);
    assert.equal(injection.guardrail.detectors[0].type, 'modelCheck');
    assert.equal(injection.guardrail.detectors[0].model, '');
    assert.equal(injection.guardrail.action, 'observe');
  });
});
