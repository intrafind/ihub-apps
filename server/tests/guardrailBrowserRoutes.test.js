// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The browser check of the content guardrails (#4432, level 1):
 * `GET /api/guardrails/client-config` and `POST /api/guardrails/browser-events`
 * (`routes/guardrails.js`).
 *
 * Pinned here: only guardrails with the browser check on, applying to this
 * person, app and model, are sent; secrets of the installation never are; the
 * choices follow the override rule. A report names only a guardrail the
 * browser was given, in the mode it was given; it is recorded as a `browser`
 * event with kinds and counts, never text; too many reports are refused.
 *
 * Run: node --test server/tests/guardrailBrowserRoutes.test.js
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
// The harness first: it isolates the contents directory before the server loads.
import { startGoldenEnv } from './golden/harness.js';
import express from 'express';
import request from 'supertest';
import registerGuardrailRoutes from '../routes/guardrails.js';
import errorHandler from '../middleware/errorHandler.js';
import {
  flushGuardrailEvents,
  getGuardrailEventsDir
} from '../services/guardrails/guardrailEvents.js';
import {
  clearGuardrailStatsCache,
  getGuardrailSummary
} from '../services/guardrails/guardrailStats.js';
import { buildClientConfig } from '../services/guardrails/clientConfig.js';
import { compileGuardrail } from '../services/guardrails/guardrailConfig.js';

const guardrail = overrides => ({
  id: 'bank-details',
  name: { en: 'Bank details', de: 'Bankdaten' },
  enabled: true,
  stages: ['input'],
  detectors: [{ type: 'builtin', patterns: ['iban'] }],
  action: 'warn',
  message: { en: 'This message contains bank details.', de: 'Diese Nachricht enthält Bankdaten.' },
  appliesTo: { platform: true },
  browser: { enabled: true, mode: 'active' },
  ...overrides
});

let env;
let app;

async function guardrailEvents() {
  await flushGuardrailEvents();
  const dir = getGuardrailEventsDir();
  const files = await fs.readdir(dir).catch(() => []);
  const lines = [];
  for (const file of files) {
    const text = await fs.readFile(path.join(dir, file), 'utf8');
    lines.push(...text.split('\n').filter(Boolean));
  }
  return lines.map(line => JSON.parse(line));
}

function useGuardrails(...guardrails) {
  env.configCache.setCacheEntry('config/guardrails.json', { version: 1, guardrails });
}

before(async () => {
  env = await startGoldenEnv({
    features: { usageTracking: true, usageTrackingMode: 'pseudonymous' },
    platform: { auth: {} },
    groups: {
      groups: {
        users: { id: 'users', permissions: { apps: ['desk'], models: ['*'], prompts: [] } }
      }
    }
  });
  const user = env.principal({ id: 'u1', name: 'User One', groups: ['users'] });
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  registerGuardrailRoutes(app);
  app.use(errorHandler);
});

after(async () => {
  env.configCache.setCacheEntry('config/guardrails.json', { version: 1, guardrails: [] });
  await env?.stop();
});

test('client-config sends only guardrails with the browser check on, never secrets', async () => {
  useGuardrails(
    guardrail({
      detectors: [{ type: 'secrets' }, { type: 'builtin', patterns: ['iban', 'email'] }]
    }),
    guardrail({ id: 'no-browser', browser: { enabled: false, mode: 'test' } }),
    guardrail({ id: 'other-app', appliesTo: { apps: ['elsewhere'] } }),
    guardrail({ id: 'answers-only', stages: ['output'] }),
    guardrail({
      id: 'codenames',
      action: 'block',
      detectors: [{ type: 'wordlist', label: 'codenames', words: ['Falcon'] }],
      browser: { enabled: true, mode: 'test' }
    })
  );
  const res = await request(app)
    .get('/api/guardrails/client-config')
    .query({ appId: 'desk', modelId: 'm1', language: 'de' })
    .expect(200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.deepEqual(
    res.body.guardrails.map(entry => entry.id),
    ['bank-details', 'codenames']
  );
  const [bank, codenames] = res.body.guardrails;
  assert.deepEqual(bank.detectors, [{ type: 'builtin', patterns: ['iban', 'email'] }]);
  assert.equal(bank.name, 'Bankdaten');
  assert.equal(bank.message, 'Diese Nachricht enthält Bankdaten.');
  assert.equal(bank.mode, 'active');
  // A warning may be overruled by default, and masked.
  assert.deepEqual(bank.choices, ['edit', 'sendMasked', 'sendAnyway']);
  // A block offers only Edit unless the admin allows an override.
  assert.equal(codenames.mode, 'test');
  assert.deepEqual(codenames.choices, ['edit']);
  assert.doesNotMatch(JSON.stringify(res.body), /secrets/);
  assert.match(res.body.etag, /^"/);
});

test('choices follow warnChoices and the override rule, with its groups', () => {
  const compiled = [
    compileGuardrail(
      guardrail({ warnChoices: ['edit'], override: { allowed: true, groups: ['legal'] } })
    )
  ];
  const of = groups =>
    buildClientConfig({ user: { id: 'x', groups }, guardrails: compiled }).guardrails[0];
  assert.deepEqual(of(['users']).choices, ['edit']);
  assert.deepEqual(of(['legal']).choices, ['edit', 'sendAnyway']);
  const reason = compileGuardrail(guardrail({ override: { allowed: true, reasonRequired: true } }));
  assert.equal(
    buildClientConfig({ user: null, guardrails: [reason] }).guardrails[0].reasonRequired,
    true
  );
});

test('a report is recorded as a browser event with kinds, never text', async () => {
  useGuardrails(
    guardrail(),
    guardrail({
      id: 'codenames',
      action: 'block',
      detectors: [{ type: 'wordlist', label: 'codenames', words: ['Falcon'] }],
      browser: { enabled: true, mode: 'test' }
    })
  );
  await request(app)
    .post('/api/guardrails/browser-events')
    .send({
      items: [
        {
          guardrailId: 'bank-details',
          type: 'masked_in_browser',
          kinds: { iban: 1 },
          appId: 'desk'
        },
        { guardrailId: 'codenames', type: 'browser_would_warn', kinds: { word: 2 }, appId: 'desk' }
      ]
    })
    .expect(202);
  const events = (await guardrailEvents()).filter(event => event.src === 'browser');
  const masked = events.find(event => event.gid === 'bank-details');
  assert.equal(masked.type, 'masked_in_browser');
  assert.equal(masked.act, 'warn');
  assert.deepEqual(masked.kinds, { iban: 1 });
  assert.equal(masked.det, 'builtin');
  assert.equal(masked.app, 'desk');
  assert.ok(masked.uid, 'the person is counted, pseudonymously');
  assert.notEqual(masked.uid, 'u1');
  const would = events.find(event => event.gid === 'codenames');
  assert.equal(would.type, 'browser_would_warn');
  assert.equal(would.act, 'observe');
  assert.equal(would.would, 'block');
  assert.equal(would.det, 'wordlist');
  // In the Safety report they count as what browsers did, not as hits: the
  // server checks the same messages as well.
  clearGuardrailStatsCache();
  const summary = await getGuardrailSummary({ range: '24h' });
  assert.equal(summary.browser.masked, 1);
  assert.equal(summary.browser.wouldWarn, 1);
  assert.equal(
    summary.byGuardrail.some(row => row.key === 'codenames'),
    false,
    'a browser report is no guardrail hit'
  );
  assert.equal(summary.bySource.find(row => row.key === 'browser').events, 2);
});

test('the guardrails of an app the person cannot open are not sent', async () => {
  useGuardrails(guardrail({ id: 'secret-app', appliesTo: { apps: ['hidden'] } }));
  const res = await request(app)
    .get('/api/guardrails/client-config')
    .query({ appId: 'hidden' })
    .expect(200);
  assert.deepEqual(res.body.guardrails, []);
  const own = await request(app).get('/api/guardrails/client-config').query({ appId: 'desk' });
  assert.deepEqual(own.body.guardrails, []);
});

test('a report about a guardrail the browser was not given is refused', async () => {
  useGuardrails(
    guardrail(),
    guardrail({ id: 'no-browser', browser: { enabled: false, mode: 'test' } }),
    guardrail({ id: 'test-mode', browser: { enabled: true, mode: 'test' } })
  );
  const send = item =>
    request(app)
      .post('/api/guardrails/browser-events')
      .send({ items: [item] });

  let res = await send({ guardrailId: 'no-browser', type: 'edited', kinds: { iban: 1 } });
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'VALIDATION_FAILED');
  assert.equal(res.body.errors[0].pointer, '/items/0/guardrailId');

  res = await send({ guardrailId: 'nope', type: 'edited', kinds: { iban: 1 } });
  assert.equal(res.status, 400);

  // In test mode the browser warns nobody, so nobody can have edited after a warning.
  res = await send({ guardrailId: 'test-mode', type: 'edited', kinds: { iban: 1 } });
  assert.equal(res.status, 400);

  // Secrets are never found in a browser; text is no field of a report.
  res = await send({ guardrailId: 'bank-details', type: 'edited', kinds: { secret: 1 } });
  assert.equal(res.status, 400);
  res = await send({
    guardrailId: 'bank-details',
    type: 'edited',
    kinds: { iban: 1 },
    text: 'DE89370400440532013000'
  });
  assert.equal(res.status, 400);
});

test('too many reports are refused with 429', async () => {
  useGuardrails(guardrail());
  const item = { guardrailId: 'bank-details', type: 'edited', kinds: { iban: 1 } };
  let last;
  for (let i = 0; i < 40; i += 1) {
    last = await request(app)
      .post('/api/guardrails/browser-events')
      .send({ items: [item] });
    if (last.status === 429) break;
  }
  assert.equal(last.status, 429);
  assert.equal(last.body.code, 'RATE_LIMITED');
});
