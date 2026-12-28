// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Calls of a workflow's webhook (#4655): the same call starts one run, the
 * answer names it, and the secret is encrypted where it is stored.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import {
  acceptWorkflowWebhookCall,
  startDataOfBody
} from '../services/workflow/triggers/webhookCalls.js';
import {
  openWebhookSecret,
  sealWebhookSecret
} from '../services/workflow/triggers/webhookSecrets.js';
import { TriggerManager } from '../services/workflow/triggers/TriggerManager.js';
import { WebhookNonceStore, signWebhookCall } from '../services/scheduler/tasks/taskWebhooks.js';
import { EtagMismatchError } from '../storage/errors.js';
import { isWebhookCall } from '../middleware/setup.js';
import tokenStorageService from '../services/TokenStorageService.js';
import { up } from '../migrations/V300__encrypt_workflow_webhook_secrets.js';

const SECRET = 'a-secret-of-sixteen-or-more';
const NOW = Date.UTC(2026, 11, 28, 20, 0, 0);

const key = tokenStorageService.encryptionKey;
before(() => {
  tokenStorageService.encryptionKey = 'ab'.repeat(32);
});
after(() => {
  tokenStorageService.encryptionKey = key;
});

/** The document store in memory, with its rule for a first write. */
function memoryDocuments() {
  const docs = new Map();
  return {
    docs,
    put: async (_namespace, id, data, { etag } = {}) => {
      if (etag === null && docs.has(id)) throw new EtagMismatchError('exists');
      if (etag && etag !== JSON.stringify(docs.get(id))) throw new EtagMismatchError('changed');
      docs.set(id, structuredClone(data));
      return { data };
    },
    get: async (_namespace, id) =>
      docs.has(id) ? { data: docs.get(id), etag: JSON.stringify(docs.get(id)) } : null,
    delete: async (_namespace, id) => docs.delete(id)
  };
}

let manager;
let documents;
let deps;
let started;
let paused;

beforeEach(() => {
  started = new Map();
  paused = false;
  documents = memoryDocuments();
  manager = new TriggerManager();
  manager.engine = {
    start: async (workflow, initialData, options) => {
      const state = {
        executionId: options.executionId,
        status: 'running',
        createdAt: '2026-12-28T20:00:01.000Z',
        initialData
      };
      started.set(options.executionId, state);
      return state;
    },
    getState: async id => started.get(id) || null
  };
  const workflow = {
    id: 'wf-hook',
    schemaVersion: 2,
    steps: [{ id: 'start', kind: 'start', inputs: { topic: { type: 'text' } } }],
    triggers: [{ id: 'push', type: 'webhook', secret: sealWebhookSecret(SECRET) }]
  };
  manager.workflowLoader = async () => [workflow];
  manager.readPause = async () => ({ paused });
  deps = { manager, nonces: new WebhookNonceStore({ documents }) };
});

const bytes = body => Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');

/** A call signed with iHub's headers. */
function call(body = { topic: 'Offices' }, { at = NOW, nonce = 'n'.repeat(32), now = NOW } = {}) {
  const rawBody = bytes(body);
  const timestamp = String(Math.floor(at / 1000));
  return {
    workflowId: 'wf-hook',
    triggerId: 'push',
    headers: {
      'x-ihub-timestamp': timestamp,
      'x-ihub-nonce': nonce,
      'x-ihub-signature': signWebhookCall(SECRET, timestamp, nonce, rawBody)
    },
    rawBody,
    now
  };
}

/** A call that signs its body only, as GitHub does. */
function bodyCall(body, header = 'x-hub-signature-256') {
  const rawBody = bytes(body);
  const hmac = crypto.createHmac('sha256', SECRET).update(rawBody).digest('hex');
  return {
    workflowId: 'wf-hook',
    triggerId: 'push',
    headers: { [header]: `sha256=${hmac}` },
    rawBody,
    now: NOW
  };
}

const refusal = (reason, code) => error => error.webhookOutcome === reason && error.code === code;

describe('a call of a workflow webhook', () => {
  it('starts a run and names it', async () => {
    const { run, outcome } = await acceptWorkflowWebhookCall(call(), deps);
    assert.equal(outcome, 'accepted');
    assert.match(run.executionId, /^wf-exec-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    assert.equal(run.workflowId, 'wf-hook');
    assert.equal(run.status, 'running');
    assert.deepEqual([...started.keys()], [run.executionId]);
    assert.equal(started.get(run.executionId).initialData.topic, 'Offices');
  });

  it('starts one run when it is sent twice, and names that run', async () => {
    const { run } = await acceptWorkflowWebhookCall(call(), deps);
    await assert.rejects(
      acceptWorkflowWebhookCall(call(), deps),
      error =>
        refusal('replayed', 'WEBHOOK_REPLAYED')(error) &&
        error.details.executionId === run.executionId
    );
    assert.equal(started.size, 1);
    await acceptWorkflowWebhookCall(call(undefined, { nonce: 'm'.repeat(32) }), deps);
    assert.equal(started.size, 2, 'a new delivery id is a new call');
  });

  it('takes a call that signs its body only, once for the same body', async () => {
    await acceptWorkflowWebhookCall(bodyCall('{"b": 2, "a": 1}'), deps);
    await assert.rejects(
      acceptWorkflowWebhookCall(bodyCall('{"b": 2, "a": 1}', 'x-signature'), deps),
      refusal('replayed', 'WEBHOOK_REPLAYED')
    );
    await acceptWorkflowWebhookCall(bodyCall('{"b": 3}'), deps);
    assert.equal(started.size, 2);
  });

  it('refuses a wrong signature, an old call and a call without a signature', async () => {
    const forged = { ...call(), rawBody: bytes({ topic: 'Changed' }) };
    await assert.rejects(
      acceptWorkflowWebhookCall(forged, deps),
      refusal('bad_signature', 'WEBHOOK_SIGNATURE_INVALID')
    );
    await assert.rejects(
      acceptWorkflowWebhookCall({ ...bodyCall('{}'), rawBody: bytes('{ }') }, deps),
      refusal('bad_signature', 'WEBHOOK_SIGNATURE_INVALID')
    );
    await assert.rejects(
      acceptWorkflowWebhookCall(call(undefined, { at: NOW - 6 * 60 * 1000 }), deps),
      refusal('stale', 'WEBHOOK_SIGNATURE_INVALID')
    );
    await assert.rejects(
      acceptWorkflowWebhookCall({ ...call(), headers: {} }, deps),
      refusal('malformed', 'WEBHOOK_SIGNATURE_INVALID')
    );
    assert.equal(started.size, 0);
    assert.equal(documents.docs.size, 0, 'a refused call leaves nothing behind');
  });

  it('cannot get past the time check with a second signature header', async () => {
    const old = call(undefined, { at: NOW - 6 * 60 * 1000 });
    old.headers['x-hub-signature-256'] = bodyCall({ topic: 'Offices' }).headers[
      'x-hub-signature-256'
    ];
    await assert.rejects(
      acceptWorkflowWebhookCall(old, deps),
      refusal('stale', 'WEBHOOK_SIGNATURE_INVALID')
    );
  });

  it('finds the run of a delivery that stopped half-way', async () => {
    const markDone = deps.nonces.markDone;
    deps.nonces.markDone = async () => {
      throw new Error('the server stopped');
    };
    await assert.rejects(acceptWorkflowWebhookCall(call(), deps), /the server stopped/);
    deps.nonces.markDone = markDone;
    const { run, outcome } = await acceptWorkflowWebhookCall(call(), deps);
    assert.equal(outcome, 'completed');
    assert.deepEqual([...started.keys()], [run.executionId]);
  });

  it('takes a call signed again with a new time as a new call, once the first is too old', async () => {
    const { run } = await acceptWorkflowWebhookCall(call(), deps);
    const later = NOW + 6 * 60 * 1000;
    const again = await acceptWorkflowWebhookCall(call(undefined, { at: later, now: later }), deps);
    assert.equal(again.outcome, 'accepted');
    assert.notEqual(again.run.executionId, run.executionId);
    assert.equal(started.size, 2);
  });

  it('takes the same body again after 30 days, although nothing swept the first call', async () => {
    const DAY = 24 * 60 * 60 * 1000;
    await acceptWorkflowWebhookCall(bodyCall('{"a": 1}'), deps);
    await assert.rejects(
      acceptWorkflowWebhookCall({ ...bodyCall('{"a": 1}'), now: NOW + 29 * DAY }, deps),
      refusal('replayed', 'WEBHOOK_REPLAYED')
    );
    const { outcome } = await acceptWorkflowWebhookCall(
      { ...bodyCall('{"a": 1}'), now: NOW + 31 * DAY },
      deps
    );
    assert.equal(outcome, 'accepted');
    assert.equal(started.size, 2);
  });

  it('finds the run of a body-only call that stopped half-way, a minute later', async () => {
    const markDone = deps.nonces.markDone;
    deps.nonces.markDone = async () => {
      throw new Error('the server stopped');
    };
    await assert.rejects(acceptWorkflowWebhookCall(bodyCall('{"a": 1}'), deps));
    deps.nonces.markDone = markDone;
    const { run, outcome } = await acceptWorkflowWebhookCall(
      { ...bodyCall('{"a": 1}'), now: NOW + 60_000 },
      deps
    );
    assert.equal(outcome, 'completed');
    assert.deepEqual([...started.keys()], [run.executionId]);
  });

  it('gives a call back that started nothing', async () => {
    paused = true;
    await assert.rejects(
      acceptWorkflowWebhookCall(call(), deps),
      refusal('paused', 'UNATTENDED_RUNS_PAUSED')
    );
    paused = false;
    const { outcome } = await acceptWorkflowWebhookCall(call(), deps);
    assert.equal(outcome, 'accepted');
    assert.equal(started.size, 1);
  });

  it('refuses a body that is not JSON', async () => {
    await assert.rejects(
      acceptWorkflowWebhookCall(call('not json'), deps),
      refusal('bad_body', 'BAD_REQUEST')
    );
  });
});

describe('the start data of a body', () => {
  const workflowWith = inputs => ({ steps: [{ kind: 'start', inputs }] });

  it('gives the whole body to the one structured input', () => {
    const body = { action: 'opened', issue: { title: 'Broken' }, _workflow: 'x' };
    const data = startDataOfBody(body, workflowWith({ event: { type: 'data' } }));
    assert.deepEqual(data.event, { action: 'opened', issue: { title: 'Broken' } });
    assert.equal(Object.hasOwn(data, '_workflow'), false);
    assert.deepEqual(startDataOfBody([1, 2], workflowWith({ list: { type: 'data' } })), {
      list: [1, 2]
    });
  });

  it('keeps the field the body has for it', () => {
    const inputs = { event: { type: 'data' } };
    assert.deepEqual(startDataOfBody({ event: { a: 1 } }, workflowWith(inputs)), {
      event: { a: 1 }
    });
    const two = { ...inputs, other: { type: 'data' } };
    assert.deepEqual(startDataOfBody({ a: 1 }, workflowWith(two)), { a: 1 });
  });
});

describe('the raw body', () => {
  it('is left alone for both kinds of webhook', () => {
    const post = path => isWebhookCall({ method: 'POST', path, originalUrl: path, url: path });
    assert.equal(post('/api/workflows/wf-hook/webhooks/push'), true);
    assert.equal(post('/api/workflows/wf-hook/webhooks/push/'), true);
    assert.equal(post('/api/workflows/wf-hook/execute'), false);
  });
});

describe('a webhook secret at rest', () => {
  it('is encrypted, opened for the check, and unreadable without the key', () => {
    const stored = sealWebhookSecret(SECRET);
    assert.equal(stored.includes(SECRET), false);
    assert.equal(sealWebhookSecret(stored), stored);
    assert.equal(openWebhookSecret(stored), SECRET);
    assert.equal(openWebhookSecret(SECRET), SECRET, 'written into the file by hand');
    tokenStorageService.encryptionKey = 'cd'.repeat(32);
    assert.equal(openWebhookSecret(stored), undefined);
    tokenStorageService.encryptionKey = 'ab'.repeat(32);
  });

  it('is encrypted in the stored files by migration V300', async () => {
    const sealed = sealWebhookSecret('already-sealed-secret');
    const files = {
      'workflows/a.json': {
        id: 'a',
        triggers: [
          { id: 'x', type: 'webhook', secret: SECRET },
          { id: 'y', type: 'webhook', secret: sealed },
          { id: 'z', type: 'schedule', cron: '0 0 * * *' }
        ]
      },
      'workflows/b.json': { id: 'b' }
    };
    const writes = [];
    const ctx = {
      listFiles: async () => ['a.json', 'b.json', 'broken.json'],
      readJson: async path => {
        if (!files[path]) throw new Error('not JSON');
        return structuredClone(files[path]);
      },
      writeJson: async (path, data) => {
        writes.push(path);
        files[path] = data;
      },
      log: () => {},
      warn: () => {}
    };
    await up(ctx);
    const [x, y, z] = files['workflows/a.json'].triggers;
    assert.equal(openWebhookSecret(x.secret), SECRET);
    assert.equal(JSON.stringify(files).includes(SECRET), false);
    assert.equal(y.secret, sealed);
    assert.equal('secret' in z, false);
    await up(ctx);
    assert.deepEqual(writes, ['workflows/a.json'], 'a second run changes nothing');
  });
});
