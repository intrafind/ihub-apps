// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The guardrail chain (`services/guardrails/GuardrailChain.js`), the config
 * schema and the event lines.
 *
 * Pinned here: the strictest verdict wins and a block ends the chain; scope
 * decides which parts a guardrail reads; `onError` decides what a failing or
 * slow detector does; a warning becomes the `unattended` action where nobody
 * can answer it; installation secrets are found only when long and random;
 * the shipped defaults are valid (secrets block, personal data off); event
 * lines never hold the matched text; overrides follow the admin's rule.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import configCache from '../../configCache.js';
import { checkText } from '../../services/guardrails/GuardrailChain.js';
import {
  appliesTo,
  compileGuardrail,
  mayOverride,
  resolveApplicable
} from '../../services/guardrails/guardrailConfig.js';
import {
  guardrailSchema,
  guardrailsConfigSchema,
  regexMayExceed
} from '../../validators/guardrailsConfigSchema.js';
import {
  collectInstallationSecrets,
  detectSecrets,
  looksLikeWords,
  qualifiesAsSecret
} from '../../services/guardrails/detectors/secrets.js';
import {
  CUSTOM_REGEX_TIMEOUT_MS,
  runCustomRegex
} from '../../services/guardrails/detectors/customRegex.js';
import { buildGuardrailEvent } from '../../services/guardrails/guardrailEvents.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function guardrail(overrides = {}) {
  const parsed = guardrailSchema.parse({
    id: 'test',
    name: { en: 'Test' },
    stages: ['input'],
    detectors: [{ type: 'builtin', patterns: ['email', 'iban'] }],
    action: 'observe',
    message: { en: 'Found something.' },
    appliesTo: { platform: true },
    ...overrides
  });
  return compileGuardrail(parsed);
}

const SECRET = 'q8Zr2LmXv0Tn5Kp9Wd3Yh7Bs'; // gitleaks:allow (test value)
const noSecrets = { secrets: () => [], runRegex: undefined };

describe('checkText', () => {
  it('passes a clean message', () => {
    const { verdict, results } = checkText(
      {
        stage: 'input',
        parts: [{ part: 'userMessage', text: 'Hello there' }],
        guardrails: [guardrail()]
      },
      noSecrets
    );
    assert.equal(verdict, 'pass');
    assert.equal(results[0].action, 'pass');
  });

  it('lets the strictest verdict win and stops at a block', () => {
    const guardrails = [
      guardrail({ id: 'a', action: 'observe' }),
      guardrail({ id: 'b', action: 'warn' }),
      guardrail({ id: 'c', action: 'block' }),
      guardrail({ id: 'd', action: 'warn' })
    ];
    const { verdict, results } = checkText(
      { stage: 'input', parts: [{ part: 'userMessage', text: 'mail a@example.com' }], guardrails },
      noSecrets
    );
    assert.equal(verdict, 'block');
    assert.deepEqual(
      results.map(result => [result.guardrailId, result.action]),
      [
        ['a', 'observe'],
        ['b', 'warn'],
        ['c', 'block']
      ]
    );
  });

  it('reads only the parts in scope', () => {
    const scoped = guardrail({ action: 'warn', scope: ['userMessage'] });
    const { verdict } = checkText(
      {
        stage: 'input',
        parts: [
          { part: 'systemPrompt', text: 'Example: a@example.com' },
          { part: 'userMessage', text: 'hello' }
        ],
        guardrails: [scoped]
      },
      noSecrets
    );
    assert.equal(verdict, 'pass');
  });

  it('turns a warning into the unattended action where nobody can answer', () => {
    const warns = guardrail({ action: 'warn', unattended: 'block' });
    const { verdict, results } = checkText(
      {
        stage: 'input',
        parts: [{ part: 'userMessage', text: 'a@example.com' }],
        unattended: true,
        guardrails: [warns]
      },
      noSecrets
    );
    assert.equal(verdict, 'block');
    assert.equal(results[0].unconfirmed, true);
  });

  it('follows onError when a detector fails', () => {
    const failing = () => {
      const error = new Error('slow');
      error.code = 'GUARDRAIL_TIMEOUT';
      throw error;
    };
    const custom = { detectors: [{ type: 'regex', label: 'x', pattern: 'x{1,3}' }] };
    const open = checkText(
      {
        stage: 'input',
        parts: [{ part: 'userMessage', text: 'xxx' }],
        guardrails: [guardrail({ ...custom, action: 'block', onError: 'open' })]
      },
      { secrets: () => [], runRegex: failing }
    );
    assert.equal(open.verdict, 'pass');
    assert.equal(open.results[0].failure, 'timeout');
    const closed = checkText(
      {
        stage: 'input',
        parts: [{ part: 'userMessage', text: 'xxx' }],
        guardrails: [guardrail({ ...custom, action: 'observe', onError: 'closed' })]
      },
      { secrets: () => [], runRegex: failing }
    );
    assert.equal(closed.verdict, 'block');
  });

  it('keeps the built-in findings of a guardrail whose custom pattern ran out of time', () => {
    const failing = () => {
      const error = new Error('slow');
      error.code = 'GUARDRAIL_TIMEOUT';
      throw error;
    };
    const checked = checkText(
      {
        stage: 'input',
        parts: [{ part: 'userMessage', text: 'write to max@example.com' }],
        guardrails: [
          guardrail({
            action: 'block',
            onError: 'open',
            detectors: [
              { type: 'builtin', patterns: ['email'] },
              { type: 'regex', label: 'x', pattern: 'x{1,3}' }
            ]
          })
        ]
      },
      { secrets: () => [], runRegex: failing }
    );
    assert.equal(checked.results[0].failure, 'timeout');
    assert.deepEqual(checked.results[0].kinds, { email: 1 });
    assert.equal(checked.verdict, 'block');
  });

  it('finds installation secrets in messages and answers', () => {
    const secrets = guardrail({
      stages: ['input', 'output'],
      detectors: [{ type: 'secrets' }],
      action: 'block'
    });
    const { verdict, results } = checkText(
      {
        stage: 'output',
        parts: [{ part: 'answer', text: `the key is ${SECRET}.` }],
        guardrails: [secrets]
      },
      { secrets: () => [SECRET] }
    );
    assert.equal(verdict, 'block');
    assert.deepEqual(results[0].kinds, { secret: 1 });
    assert.ok(!JSON.stringify(results).includes(SECRET));
  });
});

describe('custom regex runner', () => {
  it('stops a catastrophic pattern after its budget', () => {
    const started = Date.now();
    assert.throws(
      // An admin's catastrophic pattern arrives as data (guardrails.json), so
      // the test reads it as data too rather than writing a regex literal.
      () => runCustomRegex(JSON.parse('{"pattern":"(a|aa)+$"}'), `${'a'.repeat(40)}b`),
      error => error.code === 'GUARDRAIL_TIMEOUT'
    );
    assert.ok(Date.now() - started < CUSTOM_REGEX_TIMEOUT_MS * 50);
  });

  it('returns ranges', () => {
    assert.deepEqual(runCustomRegex({ pattern: 'PRJ-\\d{4}', flags: 'i' }, 'a prj-1234 b'), [
      { start: 2, end: 10 }
    ]);
  });
});

describe('installation secrets', () => {
  it('counts only long, random-looking values', () => {
    assert.equal(qualifiesAsSecret(SECRET), true);
    assert.equal(qualifiesAsSecret('short'), false);
    assert.equal(qualifiesAsSecret('aaaaaaaaaaaaaaaaaaaaaaaa'), false);
    assert.equal(qualifiesAsSecret('${OPENAI_API_KEY}'), false);
  });

  it('does not count values made of words, such as a tenant name or a passphrase', () => {
    for (const value of [
      'acme-production-eu',
      'my-otlp-tenant-2024',
      'CorrectHorseBatteryStaple',
      'tenant_production_main_region'
    ]) {
      assert.equal(looksLikeWords(value), true, value);
      assert.equal(qualifiesAsSecret(value), false, value);
    }
    for (const value of [
      SECRET,
      'xKqPzRtWmNvBcLdFgHjK',
      'a1b2c3d4e5f6a7b8c9d0',
      // Generated keys of letters only are checked too.
      'qwhfkzrtmplxbvnsgdjc',
      'kqzxwvbnmplrtgyhsdfa',
      'mxkqjzpwtrvbnlgfhdsc',
      'ZXQWKTRPLMNBVCGHJDSF'
    ]) {
      assert.equal(looksLikeWords(value), false, value);
      assert.equal(qualifiesAsSecret(value), true, value);
    }
  });

  it('collects model, provider, credential, platform and environment secrets', () => {
    const secrets = collectInstallationSecrets({
      platform: { auth: { jwtSecret: 'Jw7Tq2Lm9Xc4Vb8Nz1Kp5Rs' } }, // gitleaks:allow (test value)
      credentials: { c1: { type: 'bearer', token: 'Bt4Rx9Mw2Qe7Ly1Pn6Zs3Kd' } }, // gitleaks:allow (test value)
      models: [{ id: 'm', apiKey: 'Mk3Vn8Rt1Yw6Qa9Ls2Xc5Bp' }], // gitleaks:allow (test value)
      providers: [{ id: 'p', apiKey: 'short' }],
      env: { MY_API_KEY: 'Ek2Tz7Ww4Rn9Pq1Lv6Xm3Cb', PATH: '/usr/bin:/bin:/usr/local/bin/extra' }, // gitleaks:allow (test value)
      keys: []
    });
    assert.equal(secrets.length, 4);
    assert.ok(!secrets.includes('/usr/bin:/bin:/usr/local/bin/extra'));
  });

  it('collects the encryption key, the signing secret and their environment variables', () => {
    const secrets = collectInstallationSecrets({
      platform: {},
      credentials: {},
      models: [],
      providers: [],
      env: {
        TOKEN_ENCRYPTION_KEY: 'a3f9c1e7b2d84f6091ac5e3b7d2f8c41', // gitleaks:allow (test value)
        TOKEN_ENCRYPTION_KEY_PREVIOUS: '9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b', // gitleaks:allow (test value)
        JWT_PUBLIC_KEY_PATH: '/etc/ihub/keys/jwt-public-key.pem'
      },
      keys: ['Gq5Wv1Hz8Lm3Tc6Rx9Np2Ks4Yb', null] // gitleaks:allow (test value)
    });
    assert.equal(secrets.length, 3);
  });

  it('reports every occurrence', () => {
    assert.equal(detectSecrets(`${SECRET} and ${SECRET}`, [SECRET]).length, 2);
  });
});

describe('guardrails configuration', () => {
  it('accepts the shipped defaults: secrets block, personal data off', () => {
    const file = path.join(here, '../../defaults/config/guardrails.json');
    const config = guardrailsConfigSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
    const byId = Object.fromEntries(config.guardrails.map(entry => [entry.id, entry]));
    assert.equal(byId['installation-secrets'].action, 'block');
    assert.equal(byId['installation-secrets'].enabled, true);
    assert.equal(byId['installation-secrets'].override.allowed, false);
    assert.equal(byId['personal-data'].enabled, false);
  });

  it('refuses unbounded patterns on answers', () => {
    assert.equal(regexMayExceed('\\d+'), true);
    assert.equal(regexMayExceed('a{2,}'), true);
    assert.equal(regexMayExceed('[a-z]{1,300}'), true);
    assert.equal(regexMayExceed('PRJ-\\d{4}'), false);
    assert.equal(regexMayExceed('[+*]{1,3}'), false);
    const result = guardrailSchema.safeParse({
      id: 'x',
      name: { en: 'X' },
      stages: ['output'],
      detectors: [{ type: 'regex', label: 'x', pattern: 'a+' }],
      action: 'block',
      message: { en: 'm' },
      appliesTo: { platform: true }
    });
    assert.equal(result.success, false);
  });

  it('loads a stored guardrail whose id names an admin page', () => {
    const guardrail = id => ({
      id,
      name: { en: 'X' },
      stages: ['input'],
      detectors: [{ type: 'builtin', patterns: ['email'] }],
      action: 'warn',
      message: { en: 'm' },
      appliesTo: { platform: true }
    });
    // A stored guardrail named like an admin page still loads; only creating one is refused.
    assert.equal(guardrailSchema.safeParse(guardrail('evaluation')).success, true);
    assert.equal(guardrailSchema.safeParse(guardrail('evaluation-2')).success, true);
  });

  it('refuses a browser check on a secrets-only guardrail, and duplicate ids', () => {
    const base = {
      name: { en: 'X' },
      stages: ['input'],
      detectors: [{ type: 'secrets' }],
      action: 'block',
      message: { en: 'm' },
      appliesTo: { platform: true }
    };
    assert.equal(
      guardrailSchema.safeParse({ ...base, id: 'x', browser: { enabled: true } }).success,
      false
    );
    assert.equal(
      guardrailsConfigSchema.safeParse({
        guardrails: [
          { ...base, id: 'x' },
          { ...base, id: 'x' }
        ]
      }).success,
      false
    );
  });

  it('requires a place to apply and an English message', () => {
    const base = {
      id: 'x',
      name: { en: 'X' },
      stages: ['input'],
      detectors: [{ type: 'secrets' }],
      action: 'block',
      message: { en: 'm' },
      appliesTo: { platform: true }
    };
    assert.equal(guardrailSchema.safeParse({ ...base, appliesTo: {} }).success, false);
    assert.equal(guardrailSchema.safeParse({ ...base, message: { de: 'm' } }).success, false);
  });

  it('refuses a pattern that does not compile with its flags', () => {
    const base = {
      id: 'x',
      name: { en: 'X' },
      stages: ['input'],
      action: 'block',
      message: { en: 'm' },
      appliesTo: { platform: true }
    };
    const withPattern = (pattern, flags) =>
      guardrailSchema.safeParse({
        ...base,
        detectors: [{ type: 'regex', label: 'x', pattern, flags }]
      });
    // An escaped hyphen is fine without flags and a syntax error with `u`.
    const unicode = withPattern('\\d{3}\\-\\d{4}', 'u');
    assert.equal(unicode.success, false);
    assert.ok(unicode.error.issues.some(issue => issue.path.includes('pattern')));
    assert.equal(withPattern('\\d{3}-\\d{4}', 'u').success, true);
  });
});

describe('applies to and overrides', () => {
  it('matches platform, model, app or one of the groups', () => {
    const scoped = guardrail({ appliesTo: { apps: ['hr-assistant'], groups: ['interns'] } });
    assert.equal(appliesTo(scoped, { appId: 'HR-Assistant' }), true);
    assert.equal(appliesTo(scoped, { groups: ['users', 'interns'] }), true);
    assert.equal(appliesTo(scoped, { appId: 'chat', groups: ['users'] }), false);
    const disabled = guardrail({ enabled: false });
    assert.deepEqual(resolveApplicable({ stage: 'input', guardrails: [disabled] }), []);
  });

  it('allows overruling a warning with Send anyway, a block only when the admin said so', () => {
    assert.equal(mayOverride(guardrail({ action: 'warn' }), {}), true);
    assert.equal(mayOverride(guardrail({ action: 'warn', warnChoices: ['edit'] }), {}), false);
    assert.equal(mayOverride(guardrail({ action: 'block' }), {}), false);
    const someGroups = guardrail({
      action: 'block',
      override: { allowed: true, groups: ['editors'], reasonRequired: true }
    });
    assert.equal(mayOverride(someGroups, { groups: ['users'] }), false);
    assert.equal(mayOverride(someGroups, { groups: ['editors'] }), true);
    assert.equal(someGroups.override.reasonRequired, true);
  });

  it('counts the groups a user inherits', () => {
    const original = configCache.getGroups;
    configCache.getGroups = () => ({
      data: { groups: { admins: { inherits: ['editors'] }, editors: { inherits: ['users'] } } }
    });
    try {
      const scoped = guardrail({ appliesTo: { groups: ['users'] } });
      assert.equal(
        resolveApplicable({ stage: 'input', user: { groups: ['admins'] }, guardrails: [scoped] })
          .length,
        1
      );
      const someGroups = guardrail({
        action: 'block',
        override: { allowed: true, groups: ['editors'] }
      });
      assert.equal(mayOverride(someGroups, { groups: ['admins'] }), true);
      assert.equal(mayOverride(someGroups, { groups: ['users'] }), false);
    } finally {
      configCache.getGroups = original;
    }
  });
});

describe('event lines', () => {
  it('carry kinds and offsets of the message, never its text or offsets in attachments', () => {
    const text = 'mail max.mustermann@example.com';
    const { results } = checkText(
      {
        stage: 'input',
        parts: [
          { part: 'userMessage', text },
          { part: 'attachments', text: 'other@example.com' }
        ],
        guardrails: [guardrail()]
      },
      noSecrets
    );
    const event = buildGuardrailEvent(
      results[0],
      { stage: 'input', appId: 'chat', modelId: 'm', surface: 'chat', user: { groups: ['users'] } },
      { uid: 'u1', cid: 'c1' },
      'pseudonymous'
    );
    assert.equal(event.type, 'hit');
    assert.deepEqual(event.kinds, { email: 2 });
    assert.deepEqual(event.parts.sort(), ['attachments', 'userMessage']);
    assert.equal(event.spans.length, 1);
    assert.deepEqual(event.grp, ['users']);
    assert.ok(!JSON.stringify(event).includes('mustermann'));
    assert.ok(!JSON.stringify(event).includes('other@'));
    const anonymous = buildGuardrailEvent(
      results[0],
      { stage: 'input', user: { groups: ['users'] } },
      { uid: null, cid: null },
      'anonymous'
    );
    assert.equal(anonymous.grp, undefined);
  });
});
