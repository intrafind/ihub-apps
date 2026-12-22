// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The webhook detector of the content guardrails (#4434 slice 3): the
 * configuration rules, the call to a check service (answers, failures,
 * sign-in, signature, the person's id), the break after repeated failures,
 * and how its findings join the chain's result.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import configCache from '../../configCache.js';
import { guardrailSchema } from '../../validators/guardrailsConfigSchema.js';
import { compileGuardrail } from '../../services/guardrails/guardrailConfig.js';
import { checkText } from '../../services/guardrails/GuardrailChain.js';
import {
  CIRCUIT,
  MAX_WEBHOOK_RESPONSE_BYTES,
  callWebhook,
  findingsOf,
  isOutage,
  labelOf,
  readLimited,
  resetWebhookCircuits
} from '../../services/guardrails/detectors/webhook.js';
import { precheckChatMessage } from '../../services/guardrails/chatPrecheck.js';
import {
  addRemoteFindings,
  resetRemoteAnswers
} from '../../services/guardrails/remoteDetectors.js';
import { toolGuardrailSeam } from '../../services/guardrails/toolGuardrailSeam.js';
import { createContentGuardrails } from '../../services/guardrails/contentGuardrails.js';

const BASE = {
  id: 'company-dlp',
  name: { en: 'Company DLP' },
  message: { en: 'Our DLP service flagged this.' },
  stages: ['input'],
  action: 'block',
  appliesTo: { platform: true }
};

const webhookGuardrail = (detector, extra = {}) =>
  compileGuardrail(
    guardrailSchema.parse({ ...BASE, detectors: [{ type: 'webhook', ...detector }], ...extra })
  );

/** A local check service: answers what `respond` says and records each request. */
async function startService() {
  const calls = [];
  let respond = () => ({ status: 200, body: { verdict: 'allow' } });
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => (raw += chunk));
    req.on('end', async () => {
      const call = { path: req.url, headers: req.headers, raw, body: raw ? JSON.parse(raw) : null };
      calls.push(call);
      const answer = await respond(call);
      if (answer.delayMs) await new Promise(resolve => setTimeout(resolve, answer.delayMs));
      res.writeHead(answer.status, {
        'Content-Type': 'application/json',
        ...(answer.headers || {})
      });
      res.end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/check`,
    calls,
    answer(fn) {
      respond = fn;
    },
    close: () => new Promise(resolve => server.close(resolve))
  };
}

describe('webhook detector: configuration', () => {
  const parse = (detector, extra = {}) =>
    guardrailSchema.safeParse({
      ...BASE,
      detectors: [{ type: 'webhook', url: 'https://dlp.example.internal/check', ...detector }],
      ...extra
    });

  it('accepts a check service with sign-in, signature, time limit and user id', () => {
    const result = parse({
      credentialRef: 'dlp-bearer',
      signingCredentialRef: 'dlp-hmac',
      timeoutMs: 3000,
      includeUser: true
    });
    assert.equal(result.success, true, JSON.stringify(result.error?.issues));
  });

  it('takes https, and plain http only for this machine', () => {
    assert.equal(parse({ url: 'http://127.0.0.1:9000/check' }).success, true);
    assert.equal(parse({ url: 'http://localhost/check' }).success, true);
    assert.equal(parse({ url: 'http://dlp.example.internal/check' }).success, false);
    assert.equal(parse({ url: 'ftp://dlp.example.internal/check' }).success, false);
  });

  it('keeps the time limit between 100 and 10,000 ms', () => {
    assert.equal(parse({ timeoutMs: 50 }).success, false);
    assert.equal(parse({ timeoutMs: 10_001 }).success, false);
    assert.equal(parse({ timeoutMs: 10_000 }).success, true);
  });

  it('refuses answers while they stream and masking', () => {
    const output = parse({}, { stages: ['output'] });
    assert.equal(output.success, false);
    assert.match(output.error.issues[0].message, /not answers while they stream/);
    const mask = parse({}, { action: 'mask' });
    assert.equal(mask.success, false);
    assert.ok(mask.error.issues.some(issue => /cannot mask yet/.test(issue.message)));
  });

  it('works at the tool stages', () => {
    const result = parse(
      {},
      { stages: ['toolArguments', 'toolResult'], appliesTo: { tools: ['mcp:crm:*'] } }
    );
    assert.equal(result.success, true, JSON.stringify(result.error?.issues));
  });

  it('never turns on the browser check for a guardrail with only server detectors', () => {
    const result = parse({}, { browser: { enabled: true, mode: 'test' } });
    assert.equal(result.success, false);
    assert.match(result.error.issues[0].message, /asked by the server only/);
  });

  it('allows at most three check services', () => {
    const detector = { type: 'webhook', url: 'https://dlp.example.internal/check' };
    const result = guardrailSchema.safeParse({
      ...BASE,
      detectors: [detector, detector, detector, detector]
    });
    assert.equal(result.success, false);
  });

  it('runs after the detectors in process', () => {
    const guardrail = compileGuardrail(
      guardrailSchema.parse({
        ...BASE,
        detectors: [
          { type: 'webhook', url: 'https://dlp.example.internal/check' },
          { type: 'builtin', patterns: ['email'] }
        ]
      })
    );
    assert.deepEqual(
      guardrail.detectors.map(detector => detector.type),
      ['builtin', 'webhook']
    );
  });
});

describe('webhook detector: answers', () => {
  it('turns passages in code points into string offsets', () => {
    // The emoji is two UTF-16 units but one code point.
    const texts = [{ id: 't1', part: 'userMessage', text: '😀 Kundennummer K-4711 bitte' }];
    const findings = findingsOf(
      {
        verdict: 'flag',
        spans: [{ textId: 't1', start: 15, end: 21, category: 'customer number' }]
      },
      texts
    );
    assert.equal(findings.length, 1);
    const [finding] = findings;
    assert.equal(texts[0].text.slice(finding.start, finding.end), 'K-4711');
    assert.equal(finding.kind, 'flagged');
    assert.equal(finding.detector, 'webhook');
    assert.equal(finding.label, 'customer_number');
  });

  it('gives one finding per category when the service says no passage', () => {
    const findings = findingsOf(
      { verdict: 'block', categories: ['customer_data', 'customer_data', 'export control'] },
      [{ id: 't1', part: 'toolResult', text: 'abc' }]
    );
    assert.deepEqual(
      findings.map(finding => [finding.part, finding.label, finding.start, finding.end]),
      [
        ['toolResult', 'customer_data', 0, 0],
        ['toolResult', 'export_control', 0, 0]
      ]
    );
  });

  it('finds nothing on allow', () => {
    assert.deepEqual(findingsOf({ verdict: 'allow' }, [{ id: 't1', part: 'x', text: 'a' }]), []);
  });

  it('keeps only labels a finding may carry', () => {
    assert.equal(labelOf('PII / Name'), 'PII_Name');
    assert.equal(labelOf('42'), undefined);
    assert.equal(labelOf(7), undefined);
  });
});

describe('webhook detector: the call', () => {
  let service;
  const credentials = {
    'dlp-bearer': { type: 'bearer', token: 'bearer-token-for-tests' },
    'dlp-hmac': { type: 'secret', value: 'hmac-secret-for-tests' },
    'dlp-oauth': {
      type: 'oauth2',
      tokenUrl: 'https://idp.example/token',
      clientId: 'a',
      clientSecret: 'b'
    }
  };
  const request = (parts, context = {}) => ({
    parts,
    stage: 'input',
    guardrailId: 'company-dlp',
    context: { requestId: 'req-1', appId: 'support', modelId: 'gpt-cloud', ...context }
  });

  before(async () => {
    service = await startService();
    configCache.setCacheEntry('config/credentials.json', { credentials });
  });
  after(async () => {
    await service.close();
    configCache.setCacheEntry('config/credentials.json', { credentials: {} });
  });
  beforeEach(() => {
    service.calls.length = 0;
    service.answer(() => ({ status: 200, body: { verdict: 'allow' } }));
    resetWebhookCircuits();
  });

  it('sends the texts, the call and no user id by default', async () => {
    const findings = await callWebhook(
      { url: service.url },
      request([{ part: 'userMessage', text: 'Hallo' }], { user: { id: 'u-42' }, toolId: 'tool:x' })
    );
    assert.deepEqual(findings, []);
    const [call] = service.calls;
    assert.deepEqual(call.body, {
      version: 1,
      requestId: 'req-1',
      stage: 'input',
      guardrailId: 'company-dlp',
      toolId: 'tool:x',
      appId: 'support',
      modelId: 'gpt-cloud',
      texts: [{ id: 't1', part: 'userMessage', text: 'Hallo' }]
    });
    assert.equal(call.headers.authorization, undefined);
    assert.equal(call.headers['x-ihub-signature'], undefined);
  });

  it('sends the user id only with includeUser', async () => {
    await callWebhook(
      { url: service.url, includeUser: true },
      request([{ part: 'userMessage', text: 'Hallo' }], { user: { id: 'u-42' } })
    );
    assert.equal(service.calls[0].body.user, 'u-42');
  });

  it('signs in with the credential and signs the body', async () => {
    await callWebhook(
      { url: service.url, credentialRef: 'dlp-bearer', signingCredentialRef: 'dlp-hmac' },
      request([{ part: 'userMessage', text: 'Hallo' }])
    );
    const [call] = service.calls;
    assert.equal(call.headers.authorization, 'Bearer bearer-token-for-tests');
    const timestamp = call.headers['x-ihub-timestamp'];
    const expected = crypto
      .createHmac('sha256', 'hmac-secret-for-tests')
      .update(`${timestamp}.${call.raw}`)
      .digest('hex');
    assert.equal(call.headers['x-ihub-signature'], `sha256=${expected}`);
  });

  it('fails without calling when a credential is missing or of a type it cannot send', async () => {
    for (const credentialRef of ['nope', 'dlp-oauth']) {
      await assert.rejects(
        callWebhook({ url: service.url, credentialRef }, request([{ part: 'x', text: 'a' }])),
        { code: 'WEBHOOK_CREDENTIAL' }
      );
    }
    assert.equal(service.calls.length, 0);
  });

  it('returns the flagged passages', async () => {
    service.answer(() => ({
      status: 200,
      body: { verdict: 'flag', spans: [{ textId: 't2', start: 0, end: 4, category: 'secret' }] }
    }));
    const findings = await callWebhook(
      { url: service.url },
      request([
        { part: 'userMessage', text: 'Hallo' },
        { part: 'attachments', text: 'Geheim' }
      ])
    );
    assert.deepEqual(findings, [
      {
        part: 'attachments',
        kind: 'flagged',
        detector: 'webhook',
        start: 0,
        end: 4,
        label: 'secret'
      }
    ]);
  });

  const failures = [
    ['an error status', () => ({ status: 500, body: {} }), 'WEBHOOK_HTTP_ERROR'],
    [
      'a redirect',
      () => ({ status: 302, body: {}, headers: { Location: 'http://127.0.0.1:1/x' } }),
      'WEBHOOK_REDIRECT'
    ],
    ['no JSON', () => ({ status: 200, body: 'not json' }), 'WEBHOOK_INVALID'],
    ['no verdict', () => ({ status: 200, body: { ok: true } }), 'WEBHOOK_INVALID'],
    [
      'a passage outside its text',
      () => ({
        status: 200,
        body: { verdict: 'flag', spans: [{ textId: 't1', start: 0, end: 99 }] }
      }),
      'WEBHOOK_INVALID'
    ],
    [
      'an answer over 1 MB',
      () => ({ status: 200, body: { verdict: 'allow', pad: 'x'.repeat(1024 * 1024 + 10) } }),
      'WEBHOOK_TOO_LARGE'
    ]
  ];
  for (const [what, answer, code] of failures) {
    it(`fails on ${what}`, async () => {
      service.answer(answer);
      await assert.rejects(
        callWebhook({ url: service.url }, request([{ part: 'userMessage', text: 'Hallo' }])),
        { code }
      );
      // A redirect is not followed.
      assert.equal(service.calls.length, 1);
    });
  }

  it('fails when the service takes longer than its time limit', async () => {
    service.answer(() => ({ status: 200, body: { verdict: 'allow' }, delayMs: 500 }));
    await assert.rejects(
      callWebhook(
        { url: service.url, timeoutMs: 100 },
        request([{ part: 'userMessage', text: 'Hallo' }])
      ),
      { code: 'WEBHOOK_TIMEOUT' }
    );
  });

  it('skips the service for a while after repeated failures', async () => {
    service.answer(() => ({ status: 503, body: {} }));
    let now = 1_000_000;
    const ask = () =>
      callWebhook({ url: service.url }, request([{ part: 'userMessage', text: 'Hallo' }]), {
        now: () => now
      });
    for (let index = 0; index < CIRCUIT.failures; index++) {
      await assert.rejects(ask(), { code: 'WEBHOOK_HTTP_ERROR' });
    }
    await assert.rejects(ask(), { code: 'WEBHOOK_CIRCUIT_OPEN' });
    assert.equal(service.calls.length, CIRCUIT.failures);
    now += CIRCUIT.cooldownMs + 1;
    service.answer(() => ({ status: 200, body: { verdict: 'allow' } }));
    assert.deepEqual(await ask(), []);
    assert.equal(service.calls.length, CIRCUIT.failures + 1);
  });

  it('counts only failures within the window', async () => {
    service.answer(() => ({ status: 503, body: {} }));
    let now = 2_000_000;
    const ask = () =>
      callWebhook({ url: service.url }, request([{ part: 'userMessage', text: 'Hallo' }]), {
        now: () => now
      });
    for (let index = 0; index < CIRCUIT.failures - 1; index++) {
      await assert.rejects(ask(), { code: 'WEBHOOK_HTTP_ERROR' });
    }
    now += CIRCUIT.windowMs + 1;
    await assert.rejects(ask(), { code: 'WEBHOOK_HTTP_ERROR' });
    await assert.rejects(ask(), { code: 'WEBHOOK_HTTP_ERROR' });
  });

  it('sends nothing for empty texts', async () => {
    assert.deepEqual(
      await callWebhook({ url: service.url }, request([{ part: 'x', text: '' }])),
      []
    );
    assert.equal(service.calls.length, 0);
  });
});

describe('webhook detector: in the chain', () => {
  const parts = [{ part: 'userMessage', text: 'Bitte an K-4711 schicken' }];
  const flagAll = async (detector, { parts: read }) => [
    { part: read[0].part, kind: 'flagged', detector: 'webhook', start: 0, end: 5 }
  ];
  const failing = code => async () => {
    throw Object.assign(new Error('failed'), { code });
  };
  const run = async (guardrails, call, extra = {}) =>
    addRemoteFindings(
      checkText({ stage: 'input', parts, guardrails, unattended: extra.unattended ?? true }),
      { guardrails, parts, stage: 'input', unattended: extra.unattended ?? true, ...extra },
      { call }
    );

  beforeEach(() => resetRemoteAnswers());

  it('a flag takes the guardrail action', async () => {
    const guardrail = webhookGuardrail({ url: 'https://dlp.example/check' });
    const outcome = await run([guardrail], flagAll);
    assert.equal(outcome.verdict, 'block');
    assert.equal(outcome.results[0].action, 'block');
    assert.deepEqual(outcome.results[0].kinds, { flagged: 1 });
    assert.deepEqual(outcome.results[0].detectors, ['webhook']);
  });

  it('an observing guardrail only records the flag', async () => {
    const guardrail = webhookGuardrail({ url: 'https://dlp.example/check' }, { action: 'observe' });
    const outcome = await run([guardrail], flagAll);
    assert.equal(outcome.verdict, 'observe');
  });

  it('a warning where nobody can answer becomes the unattended action', async () => {
    const guardrail = webhookGuardrail(
      { url: 'https://dlp.example/check' },
      { action: 'warn', unattended: 'block' }
    );
    const outcome = await run([guardrail], flagAll);
    assert.equal(outcome.verdict, 'block');
    assert.equal(outcome.results[0].unconfirmed, true);
  });

  it('a failure follows onError', async () => {
    const closed = webhookGuardrail({ url: 'https://dlp.example/check' });
    const refused = await run([closed], failing('WEBHOOK_TIMEOUT'));
    assert.equal(refused.verdict, 'block');
    assert.equal(refused.results[0].failure, 'timeout');
    assert.deepEqual(refused.results[0].serviceErrors, ['WEBHOOK_TIMEOUT']);

    const open = webhookGuardrail({ url: 'https://dlp.example/check' }, { onError: 'open' });
    const passed = await run([open], failing('WEBHOOK_HTTP_ERROR'));
    assert.equal(passed.verdict, 'pass');
    assert.equal(passed.results[0].failure, 'error');
  });

  it('is not asked when the chain refused already', async () => {
    const local = compileGuardrail(
      guardrailSchema.parse({
        ...BASE,
        id: 'emails',
        detectors: [{ type: 'builtin', patterns: ['email'] }]
      })
    );
    const remote = webhookGuardrail({ url: 'https://dlp.example/check' });
    let asked = 0;
    const counting = async () => {
      asked++;
      return [];
    };
    const emailParts = [{ part: 'userMessage', text: 'anna@example.com' }];
    const guardrails = [local, remote];
    const outcome = await addRemoteFindings(
      checkText({ stage: 'input', parts: emailParts, guardrails, unattended: true }),
      { guardrails, parts: emailParts, stage: 'input', unattended: true },
      { call: counting }
    );
    assert.equal(outcome.verdict, 'block');
    assert.equal(asked, 0);
  });

  it('reads only the parts in the guardrail scope', async () => {
    const guardrail = webhookGuardrail(
      { url: 'https://dlp.example/check' },
      { scope: ['attachments'] }
    );
    const seen = [];
    await addRemoteFindings(
      { verdict: 'pass', results: [{ guardrailId: guardrail.id, action: 'pass', findings: [] }] },
      {
        guardrails: [guardrail],
        parts: [
          { part: 'userMessage', text: 'a' },
          { part: 'attachments', text: 'b' }
        ],
        stage: 'input'
      },
      {
        call: async (detector, { parts: read }) => {
          seen.push(...read.map(part => part.part));
          return [];
        }
      }
    );
    assert.deepEqual(seen, ['attachments']);
  });

  it('keeps an answer a minute, and asks again when told to', async () => {
    const guardrail = webhookGuardrail({ url: 'https://dlp.example/check' });
    let asked = 0;
    const counting = async (...args) => {
      asked++;
      return flagAll(...args);
    };
    await run([guardrail], counting);
    await run([guardrail], counting);
    assert.equal(asked, 1);
    await run([guardrail], counting, { fresh: true });
    assert.equal(asked, 2);
  });
});

describe('webhook detector: where guardrails check', () => {
  beforeEach(() => resetRemoteAnswers());

  it('refuses the model call when the service flags the request', async () => {
    const guardrail = webhookGuardrail({ url: 'https://dlp.example/check' });
    const asked = [];
    const guardrails = createContentGuardrails({
      resolve: stage => (stage === 'input' ? [guardrail] : []),
      secrets: () => [],
      record: async () => 0,
      offThread: null,
      configIdentity: () => 'one',
      callWebhook: async (detector, request) => {
        asked.push(request);
        return [{ part: 'userMessage', kind: 'flagged', detector: 'webhook', start: 0, end: 5 }];
      }
    });
    const result = guardrails.checkInput({
      messages: [{ role: 'user', content: 'Kunde K-4711' }],
      model: { id: 'gpt-cloud' },
      appId: 'support',
      requestId: 'req-9',
      language: 'en'
    });
    assert.ok(result instanceof Promise, 'a check that asks a service is a promise');
    await assert.rejects(result, { code: 'GUARDRAIL_BLOCKED' });
    assert.equal(asked.length, 1);
    assert.equal(asked[0].stage, 'input');
    assert.equal(asked[0].context.requestId, 'req-9');
    assert.equal(asked[0].context.appId, 'support');
    assert.equal(asked[0].context.modelId, 'gpt-cloud');
  });

  it('asks no service for a check that records nothing (a failover candidate vetted)', async () => {
    const guardrail = webhookGuardrail({ url: 'https://dlp.example/check' });
    const asked = [];
    const guardrails = createContentGuardrails({
      resolve: stage => (stage === 'input' ? [guardrail] : []),
      secrets: () => [],
      record: async () => 0,
      offThread: null,
      configIdentity: () => 'one',
      callWebhook: async (detector, request) => {
        asked.push(request);
        return [{ part: 'userMessage', kind: 'flagged', detector: 'webhook', start: 0, end: 5 }];
      }
    });
    const call = {
      messages: [{ role: 'user', content: 'Kunde K-4711' }],
      model: { id: 'gpt-cloud' },
      language: 'en'
    };
    assert.deepEqual(await guardrails.checkInput({ ...call, record: false }), { verdict: 'pass' });
    assert.equal(asked.length, 0, 'nothing leaves iHub for a vetting check');
    // The message really sent is checked by the service, with no kept answer.
    await assert.rejects(Promise.resolve(guardrails.checkInput(call)), {
      code: 'GUARDRAIL_BLOCKED'
    });
    assert.equal(asked.length, 1);
  });

  it('lets the model call through when the service allows it', async () => {
    const guardrail = webhookGuardrail({ url: 'https://dlp.example/check' });
    const guardrails = createContentGuardrails({
      resolve: stage => (stage === 'input' ? [guardrail] : []),
      secrets: () => [],
      record: async () => 0,
      offThread: null,
      configIdentity: () => 'one',
      callWebhook: async () => []
    });
    const outcome = await guardrails.checkInput({
      messages: [{ role: 'user', content: 'Hallo' }],
      model: { id: 'gpt-cloud' }
    });
    assert.equal(outcome.verdict, 'pass');
  });

  const CRM = {
    id: 'crm__get_customer',
    _mcp: { serverId: 'crm', originalName: 'get_customer' },
    dataFlow: 'external'
  };
  const seamCtx = notices => ({
    runId: 'run-1',
    iteration: 1,
    model: { id: 'gpt-cloud' },
    refs: { appId: 'support', chatId: 'chat-1' },
    request: { language: 'en', user: { id: 'u1', groups: ['users'] } },
    reportGuardrailNotice: notice => notices.push(notice)
  });
  const callInfo = args => ({
    call: { id: 'call_1' },
    toolDef: CRM,
    toolId: CRM.id,
    name: CRM.id,
    args
  });

  it('withholds a tool result the service flags', async () => {
    const guardrail = webhookGuardrail(
      { url: 'https://dlp.example/check' },
      { stages: ['toolResult'], appliesTo: { tools: ['mcp:crm:*'] } }
    );
    const asked = [];
    const seam = toolGuardrailSeam({
      resolve: stage => (stage === 'toolResult' ? [guardrail] : []),
      secrets: () => [],
      record: async () => 0,
      offThread: null,
      callWebhook: async (detector, request) => {
        asked.push(request);
        return [{ part: 'toolResult', kind: 'flagged', detector: 'webhook', start: 0, end: 0 }];
      }
    });
    const notices = [];
    const result = { rawResult: { customer: 'K-4711', revenue: '1.2m' } };
    await seam.filterResult(seamCtx(notices), callInfo({}), result);
    assert.equal(asked.length, 1);
    assert.equal(asked[0].stage, 'toolResult');
    assert.equal(asked[0].context.toolId, 'mcp:crm:get_customer');
    assert.equal(asked[0].context.requestId, 'run-1');
    assert.equal(result.replaced, true);
    assert.ok(!JSON.stringify(result.rawResult).includes('K-4711'));
    assert.equal(notices[0].kind, 'toolWithheld');
  });

  it('stops a tool call whose arguments the service flags', async () => {
    const guardrail = webhookGuardrail(
      { url: 'https://dlp.example/check' },
      { stages: ['toolArguments'], appliesTo: { tools: ['mcp:crm:*'] } }
    );
    const seam = toolGuardrailSeam({
      resolve: stage => (stage === 'toolArguments' ? [guardrail] : []),
      secrets: () => [],
      record: async () => 0,
      offThread: null,
      callWebhook: async () => [
        { part: 'toolArguments', kind: 'flagged', detector: 'webhook', start: 0, end: 0 }
      ]
    });
    const notices = [];
    const handled = await seam.preTool(seamCtx(notices), callInfo({ customer: 'K-4711' }));
    assert.equal(handled?.handled, true);
    assert.equal(notices[0].kind, 'toolBlocked');
  });
});

describe('webhook detector: the break and the answer', () => {
  let service;
  const credentials = {
    'dlp-a': { type: 'bearer', token: 'token-a-for-tests' },
    'dlp-basic': { type: 'basic', username: 'u', password: 'p-for-tests' },
    _dlp: { type: 'secret', value: 'underscore-secret' }
  };
  const ask = (detector, options = {}) =>
    callWebhook(
      { url: service.url, ...detector },
      {
        parts: [{ part: 'userMessage', text: 'Hallo' }],
        stage: 'input',
        guardrailId: 'company-dlp',
        context: {}
      },
      options
    );

  before(async () => {
    service = await startService();
    configCache.setCacheEntry('config/credentials.json', { credentials });
  });
  after(async () => {
    await service.close();
    configCache.setCacheEntry('config/credentials.json', { credentials: {} });
  });
  beforeEach(() => {
    service.calls.length = 0;
    service.answer(() => ({ status: 200, body: { verdict: 'allow' } }));
    resetWebhookCircuits();
  });

  it('counts only outages toward the break', () => {
    assert.equal(isOutage({ code: 'WEBHOOK_TIMEOUT' }), true);
    assert.equal(isOutage({ code: 'WEBHOOK_UNREACHABLE' }), true);
    assert.equal(isOutage({ code: 'WEBHOOK_HTTP_ERROR', status: 503 }), true);
    assert.equal(isOutage({ code: 'WEBHOOK_HTTP_ERROR', status: 429 }), true);
    assert.equal(isOutage({ code: 'WEBHOOK_HTTP_ERROR', status: 413 }), false);
    for (const code of [
      'WEBHOOK_CREDENTIAL',
      'WEBHOOK_INSECURE_URL',
      'WEBHOOK_REDIRECT',
      'WEBHOOK_INVALID',
      'WEBHOOK_TOO_LARGE'
    ]) {
      assert.equal(isOutage({ code }), false, code);
    }
  });

  it('one message the service refuses does not switch the check off for everybody', async () => {
    service.answer(() => ({ status: 413, body: {} }));
    for (let index = 0; index <= CIRCUIT.failures; index++) {
      await assert.rejects(ask({}), { code: 'WEBHOOK_HTTP_ERROR' });
    }
    assert.equal(service.calls.length, CIRCUIT.failures + 1);
  });

  it('keeps one break per address and credentials', async () => {
    service.answer(() => ({ status: 503, body: {} }));
    for (let index = 0; index < CIRCUIT.failures; index++) {
      await assert.rejects(ask({ credentialRef: 'dlp-a' }), { code: 'WEBHOOK_HTTP_ERROR' });
    }
    await assert.rejects(ask({ credentialRef: 'dlp-a' }), { code: 'WEBHOOK_CIRCUIT_OPEN' });
    service.answer(() => ({ status: 200, body: { verdict: 'allow' } }));
    assert.deepEqual(await ask({}), []);
  });

  it('a call without the break neither waits for it nor feeds it', async () => {
    service.answer(() => ({ status: 503, body: {} }));
    for (let index = 0; index < CIRCUIT.failures; index++) {
      await assert.rejects(ask({}, { circuit: false }), { code: 'WEBHOOK_HTTP_ERROR' });
    }
    service.answer(() => ({ status: 200, body: { verdict: 'allow' } }));
    assert.deepEqual(await ask({}), []);
    for (let index = 0; index < CIRCUIT.failures; index++) {
      service.answer(() => ({ status: 503, body: {} }));
      await assert.rejects(ask({}), { code: 'WEBHOOK_HTTP_ERROR' });
    }
    await assert.rejects(ask({}), { code: 'WEBHOOK_CIRCUIT_OPEN' });
    service.answer(() => ({ status: 200, body: { verdict: 'allow' } }));
    // Try it reaches a fixed service while the break is open.
    assert.deepEqual(await ask({}, { circuit: false }), []);
  });

  it('signs only with a secret, and takes ids that start with an underscore', async () => {
    await assert.rejects(ask({ signingCredentialRef: 'dlp-basic' }), {
      code: 'WEBHOOK_CREDENTIAL'
    });
    assert.equal(service.calls.length, 0);
    assert.deepEqual(await ask({ signingCredentialRef: '_dlp' }), []);
    assert.match(service.calls[0].headers['x-ihub-signature'], /^sha256=[0-9a-f]{64}$/u);
    const parsed = guardrailSchema.safeParse({
      ...BASE,
      detectors: [{ type: 'webhook', url: 'https://dlp.example/check', credentialRef: '_dlp' }]
    });
    assert.equal(parsed.success, true);
  });

  it('stops reading an answer without a length at the limit', async () => {
    let read = 0;
    const chunk = Buffer.alloc(64 * 1024, 120);
    const endless = {
      headers: { get: () => null },
      body: {
        async *[Symbol.asyncIterator]() {
          for (;;) {
            read++;
            yield chunk;
          }
        }
      }
    };
    await assert.rejects(readLimited(endless), { code: 'WEBHOOK_TOO_LARGE' });
    assert.ok(read <= Math.ceil(MAX_WEBHOOK_RESPONSE_BYTES / chunk.length) + 1);
  });

  it('a service that stalls after its headers runs out of time', async () => {
    const stalling = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write('{"verdict":');
      });
    });
    await new Promise(resolve => stalling.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = stalling.address();
      await assert.rejects(
        callWebhook(
          { url: `http://127.0.0.1:${port}/check`, timeoutMs: 150 },
          {
            parts: [{ part: 'userMessage', text: 'Hallo' }],
            stage: 'input',
            guardrailId: 'company-dlp'
          }
        ),
        { code: 'WEBHOOK_TIMEOUT' }
      );
    } finally {
      stalling.closeAllConnections();
      await new Promise(resolve => stalling.close(resolve));
    }
  });
});

describe('webhook detector: when it is asked', () => {
  const parts = [{ part: 'userMessage', text: 'Bitte an K-4711 schicken' }];
  beforeEach(() => resetRemoteAnswers());

  it('asks again for another app or model', async () => {
    const guardrail = webhookGuardrail({ url: 'https://dlp.example/check' });
    let asked = 0;
    const counting = async () => {
      asked++;
      return [];
    };
    const run = context =>
      addRemoteFindings(
        checkText({ stage: 'input', parts, guardrails: [guardrail], unattended: true }),
        { guardrails: [guardrail], parts, stage: 'input', unattended: true, context },
        { call: counting }
      );
    await run({ appId: 'a', modelId: 'internal' });
    await run({ appId: 'a', modelId: 'internal' });
    assert.equal(asked, 1);
    await run({ appId: 'a', modelId: 'gpt-cloud' });
    await run({ appId: 'b', modelId: 'internal' });
    assert.equal(asked, 3);
  });

  it('asks the services of one guardrail at the same time', async () => {
    const guardrail = compileGuardrail(
      guardrailSchema.parse({
        ...BASE,
        detectors: [
          { type: 'webhook', url: 'https://one.example/check' },
          { type: 'webhook', url: 'https://two.example/check' },
          { type: 'webhook', url: 'https://three.example/check' }
        ]
      })
    );
    let running = 0;
    let most = 0;
    const slow = async () => {
      running++;
      most = Math.max(most, running);
      await new Promise(resolve => setTimeout(resolve, 20));
      running--;
      return [];
    };
    await addRemoteFindings(
      checkText({ stage: 'input', parts, guardrails: [guardrail], unattended: true }),
      { guardrails: [guardrail], parts, stage: 'input', unattended: true },
      { call: slow }
    );
    assert.equal(most, 3);
  });

  it('a fresh question leaves the break alone', async () => {
    const guardrail = webhookGuardrail({ url: 'https://dlp.example/check' });
    const options = [];
    const call = async (detector, request, option) => {
      options.push(option);
      return [];
    };
    const run = fresh =>
      addRemoteFindings(
        checkText({ stage: 'input', parts, guardrails: [guardrail], unattended: true }),
        { guardrails: [guardrail], parts, stage: 'input', unattended: true, fresh },
        { call }
      );
    await run(true);
    resetRemoteAnswers();
    await run(false);
    assert.equal(options[0].circuit, false);
    assert.equal(options[1].circuit, undefined);
  });
});

describe('webhook detector: the chat before a turn', () => {
  const emails = compileGuardrail(
    guardrailSchema.parse({
      ...BASE,
      id: 'emails',
      detectors: [{ type: 'builtin', patterns: ['email'] }]
    })
  );
  const service = webhookGuardrail({ url: 'https://dlp.example/check' }, { id: 'company-dlp' });
  const precheck = (content, guardrails, asked) =>
    precheckChatMessage(
      {
        user: { id: 'u-1', groups: ['users'] },
        ownerId: 'u-1',
        chatId: 'chat-1',
        appId: 'support',
        modelId: 'gpt-cloud',
        content,
        requestId: 'msg-1'
      },
      {
        resolve: () => guardrails,
        secrets: () => [],
        record: async () => 0,
        offThread: null,
        callWebhook: async (detector, request) => {
          asked.push(request);
          return [];
        }
      }
    );
  beforeEach(() => resetRemoteAnswers());

  it('sends nothing to a service when another guardrail refuses the message for good', async () => {
    const asked = [];
    const outcome = await precheck('Write to anna@example.com', [emails, service], asked);
    assert.equal(outcome.refusal?.code, 'GUARDRAIL_BLOCKED');
    assert.equal(asked.length, 0);
  });

  it('asks the service with the app, model and message id', async () => {
    const asked = [];
    const outcome = await precheck('Kunde K-4711', [emails, service], asked);
    assert.equal(outcome.refusal, undefined);
    assert.equal(asked.length, 1);
    assert.equal(asked[0].context.appId, 'support');
    assert.equal(asked[0].context.modelId, 'gpt-cloud');
    assert.equal(asked[0].context.requestId, 'msg-1');
  });
});
