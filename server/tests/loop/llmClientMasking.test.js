// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Guardrails that mask at the model call (#4434): the provider gets
 * placeholders, the person gets the values back, the ledger keeps what the
 * person wrote, and the chat is told once.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeClient, sseResponse, openaiText } from './helpers/llmFixtures.js';
import { LLM_ERROR_CODES } from '../../services/loop/contracts/errors.js';
import { createContentGuardrails } from '../../services/guardrails/contentGuardrails.js';
import { compileGuardrail } from '../../services/guardrails/guardrailConfig.js';
import { guardrailsConfigSchema } from '../../validators/guardrailsConfigSchema.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { runLogEventDataSchemas } from '../../services/loop/contracts/runLogEvents.js';

const EMAIL = 'anna.schmidt@example.com';
const IBAN = 'DE89 3704 0044 0532 0130 00';

const RAW = {
  id: 'pd',
  name: { en: 'Personal data' },
  stages: ['input'],
  detectors: [{ type: 'builtin', patterns: ['email', 'iban'] }],
  action: 'mask',
  message: { en: 'Masked.' },
  appliesTo: { platform: true }
};

function setup({ overrides = {}, events: sse } = {}) {
  const guardrails = [compileGuardrail({ ...RAW, ...overrides })];
  const ledger = [];
  const recorded = [];
  const contentGuardrails = createContentGuardrails({
    resolve: stage => guardrails.filter(g => g.enabled && g.stages.includes(stage)),
    secrets: () => [],
    record: async ({ results }) => {
      recorded.push(...results);
      return results.length;
    },
    configIdentity: () => guardrails,
    offThread: null
  });
  const { client, calls } = makeClient({
    contentGuardrails,
    runLog: {
      append: (runId, type, data) => ledger.push({ runId, type, data }),
      getRunMeta: () => null
    },
    transport: async () =>
      sseResponse(sse || openaiText(["Ich schreibe an <pii type='em", "ail' id='1'/>."]))
  });
  return { client, calls, ledger, recorded };
}

async function drain(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return { chunks, text: chunks.map(c => c.content.join('')).join(''), result: stream.result() };
}

const sent = calls => JSON.stringify(calls.at(-1).request.body.messages);

test('the provider gets placeholders and the person the values', async () => {
  const { client, calls, ledger, recorded } = setup();
  const messages = [{ role: 'user', content: `Mail an ${EMAIL}, IBAN ${IBAN}` }];
  const { chunks, text, result } = await drain(
    await client.execute({ modelId: 'oa', messages, telemetry: { runId: 'r1', step: 3 } })
  );
  const body = sent(calls);
  assert.ok(
    body.includes("<pii type='email' id='1'/>") && body.includes("<pii type='iban' id='1'/>")
  );
  assert.ok(!body.includes(EMAIL) && !body.includes('DE89'));
  assert.equal(text, `Ich schreibe an ${EMAIL}.`);
  assert.equal(result.content, `Ich schreibe an ${EMAIL}.`);
  // The caller's messages are not changed.
  assert.equal(messages[0].content, `Mail an ${EMAIL}, IBAN ${IBAN}`);
  // The chat is told once, with kinds and counts, never a value.
  const notices = chunks.filter(c => c.guardrail);
  assert.equal(notices.length, 1);
  assert.deepEqual(notices[0].guardrail.counts, { email: 1, iban: 1 });
  assert.equal(notices[0].guardrail.kind, 'masked');
  assert.equal(notices[0].guardrail.step, 3);
  const logged = ledger.filter(e => e.type === RUN_LOG_EVENTS.GUARDRAIL_NOTICE);
  assert.equal(logged.length, 1);
  // The run log takes it: some kinds only, not every kind.
  const parsed = runLogEventDataSchemas[RUN_LOG_EVENTS.GUARDRAIL_NOTICE].safeParse(logged[0].data);
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
  assert.ok(
    !JSON.stringify(ledger).includes("<pii type='email' id='1'/>"),
    'the ledger keeps what the person wrote'
  );
  assert.ok(!JSON.stringify(logged).includes(EMAIL));
  // The guardrail's event says it masked.
  assert.equal(recorded[0].action, 'mask');
});

test('values of an earlier turn reach the model of a later turn as placeholders', async () => {
  const { client, calls } = setup({ events: openaiText(['ok']) });
  await drain(
    await client.execute({
      modelId: 'oa',
      messages: [
        { role: 'user', content: `Mail an ${EMAIL}` },
        { role: 'assistant', content: `Ich schreibe an ${EMAIL}.` },
        { role: 'user', content: 'Und jetzt?' }
      ]
    })
  );
  const body = sent(calls);
  assert.ok(!body.includes(EMAIL));
  assert.ok(body.includes("Ich schreibe an <pii type='email' id='1'/>."));
});

test('tool arguments come back with the values', async () => {
  const delta = call => ({
    choices: [{ index: 0, delta: { tool_calls: [call] }, finish_reason: null }]
  });
  const { client } = setup({
    events: [
      delta({ index: 0, id: 'c1', type: 'function', function: { name: 'send', arguments: '' } }),
      delta({ index: 0, function: { arguments: '{"to":"<pii type=\\"em' } }),
      delta({ index: 0, function: { arguments: 'ail\\" id=\\"1\\"/>"}' } }),
      { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
      '[DONE]'
    ]
  });
  const { chunks, result } = await drain(
    await client.execute({ modelId: 'oa', messages: [{ role: 'user', content: EMAIL }] })
  );
  assert.ok(chunks.filter(c => !c.complete).every(c => c.tool_calls.length === 0));
  assert.deepEqual(JSON.parse(result.toolCalls[0].function.arguments), { to: EMAIL });
});

test('with restore off the answer keeps the placeholders', async () => {
  const { client } = setup({ overrides: { restore: false } });
  const { text } = await drain(
    await client.execute({ modelId: 'oa', messages: [{ role: 'user', content: EMAIL }] })
  );
  assert.equal(text, "Ich schreibe an <pii type='email' id='1'/>.");
});

test('with restore off tools still get the values', async () => {
  const delta = call => ({
    choices: [{ index: 0, delta: { tool_calls: [call] }, finish_reason: null }]
  });
  const { client } = setup({
    overrides: { restore: false },
    events: [
      delta({ index: 0, id: 'c1', type: 'function', function: { name: 'send', arguments: '' } }),
      delta({ index: 0, function: { arguments: '{"to":"<pii type=\'email\' id=\'1\'/>"}' } }),
      { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
      '[DONE]'
    ]
  });
  const { result } = await drain(
    await client.execute({ modelId: 'oa', messages: [{ role: 'user', content: EMAIL }] })
  );
  assert.deepEqual(JSON.parse(result.toolCalls[0].function.arguments), { to: EMAIL });
});

test('a request that fails before the provider answers records no masked notice', async () => {
  const { client, ledger } = setup();
  client.transport = async () => {
    throw new Error('connection refused');
  };
  await assert.rejects(async () => {
    const stream = await client.execute({
      modelId: 'oa',
      messages: [{ role: 'user', content: EMAIL }]
    });
    await drain(stream);
  });
  assert.equal(ledger.filter(e => e.type === RUN_LOG_EVENTS.GUARDRAIL_NOTICE).length, 0);
});

test('a guardrail that refuses images refuses an image beside the text (imageData)', async () => {
  const { client, calls } = setup({ overrides: { nonText: 'block' } });
  await assert.rejects(
    client.execute({
      modelId: 'oa',
      messages: [
        { role: 'user', content: EMAIL, imageData: [{ base64: 'AAAA', fileType: 'image/png' }] }
      ]
    }),
    err => err.code === LLM_ERROR_CODES.GUARDRAIL_BLOCKED
  );
  assert.equal(calls.length, 0);
});

test('a guardrail that refuses images refuses a request with one', async () => {
  const { client, calls } = setup({ overrides: { nonText: 'block' } });
  await assert.rejects(
    client.execute({
      modelId: 'oa',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: EMAIL },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }
          ]
        }
      ]
    }),
    err => err.code === LLM_ERROR_CODES.GUARDRAIL_BLOCKED
  );
  assert.equal(calls.length, 0);
});

test('a request that cannot be masked completely is refused before the provider', async () => {
  const { client, calls } = setup();
  const many = Array.from({ length: 2100 }, (_, i) => `p${i}@example.com`).join(' ');
  await assert.rejects(
    client.execute({ modelId: 'oa', messages: [{ role: 'user', content: many }] }),
    err => err.code === LLM_ERROR_CODES.GUARDRAIL_BLOCKED
  );
  assert.equal(calls.length, 0);
  // More distinct values than one call holds, spread so the detectors never stop early.
  const spread = Array.from({ length: 41 }, (_, m) => ({
    role: 'user',
    content: Array.from({ length: 50 }, (_, i) => `m${m}x${i}@example.com`).join(' ')
  }));
  await assert.rejects(
    client.execute({ modelId: 'oa', messages: spread }),
    err => err.code === LLM_ERROR_CODES.GUARDRAIL_BLOCKED
  );
  assert.equal(calls.length, 0);
});

test('a request without findings goes out unchanged and says nothing', async () => {
  const { client, calls } = setup({ events: openaiText(['hi']) });
  const messages = [{ role: 'user', content: 'hello' }];
  const { chunks } = await drain(await client.execute({ modelId: 'oa', messages }));
  assert.deepEqual(calls[0].request.body.messages, messages);
  assert.ok(chunks.every(c => !c.guardrail));
});

test('the configuration allows masking on requests only', () => {
  const parse = guardrail => guardrailsConfigSchema.safeParse({ guardrails: [guardrail] });
  assert.equal(parse({ ...RAW, restore: false, nonText: 'block' }).success, true);
  assert.equal(parse({ ...RAW, stages: ['input', 'output'] }).success, false);
  assert.equal(parse({ ...RAW, browser: { enabled: true } }).success, false);
  assert.equal(parse({ ...RAW, action: 'block', restore: true }).success, false);
});

test('a guardrail change between the check and the masking runs both again', async () => {
  const blocking = compileGuardrail({ ...RAW, id: 'pd', action: 'block' });
  const masking = compileGuardrail(RAW);
  let current = [masking];
  let checks = 0;
  const base = createContentGuardrails({
    resolve: stage => current.filter(g => g.enabled && g.stages.includes(stage)),
    secrets: () => [],
    record: async ({ results }) => results.length,
    configIdentity: () => current,
    offThread: null
  });
  // The admin turns mask into block while the first check runs.
  const contentGuardrails = {
    ...base,
    checkInput(call) {
      checks += 1;
      const result = base.checkInput(call);
      if (checks === 1) current = [blocking];
      return result;
    }
  };
  const { client, calls } = makeClient({
    contentGuardrails,
    transport: async () => sseResponse(openaiText(['ok']))
  });
  await assert.rejects(
    async () =>
      drain(
        await client.execute({
          modelId: 'oa',
          messages: [{ role: 'user', content: `Mail an ${EMAIL}` }]
        })
      ),
    error => error.code === LLM_ERROR_CODES.GUARDRAIL_BLOCKED
  );
  assert.equal(checks, 2);
  assert.equal(calls.length, 0);
});

test('a tool call whose restored keys collide is refused', async () => {
  const toolCall = {
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: 'c1',
              type: 'function',
              function: {
                name: 'lookup',
                arguments: `{"<pii type='email' id='1'/>":1,"${EMAIL}":2}`
              }
            }
          ]
        },
        finish_reason: 'tool_calls'
      }
    ]
  };
  const { client } = setup({ events: [toolCall, '[DONE]'] });
  await assert.rejects(
    async () =>
      drain(
        await client.execute({
          modelId: 'oa',
          messages: [{ role: 'user', content: `Mail an ${EMAIL}` }]
        })
      ),
    error => error.code === LLM_ERROR_CODES.GUARDRAIL_BLOCKED
  );
});

test('a call whose guardrails only observe sends the values and records an observation', async () => {
  // The redaction app's own model call (#4436, Q3): personal data is what it is for.
  const { client, calls, recorded } = setup({ events: openaiText(['ok']) });
  const { chunks } = await drain(
    await client.execute({
      modelId: 'oa',
      messages: [{ role: 'user', content: `Mail an ${EMAIL}` }],
      guardrailMode: 'observe'
    })
  );
  assert.ok(sent(calls).includes(EMAIL), 'nothing is masked');
  assert.equal(chunks.filter(c => c.guardrail).length, 0, 'the chat is told nothing');
  assert.equal(recorded[0].action, 'observe');
});

test('a guardrail that blocks lets an observe-only call through', async () => {
  const { client, calls, recorded } = setup({
    overrides: { action: 'block' },
    events: openaiText(['ok'])
  });
  const { text } = await drain(
    await client.execute({
      modelId: 'oa',
      messages: [{ role: 'user', content: `IBAN ${IBAN}` }],
      guardrailMode: 'observe'
    })
  );
  assert.equal(text, 'ok');
  assert.ok(sent(calls).includes('DE89'));
  assert.equal(recorded[0].action, 'observe');
  // Without the mode the same guardrail refuses the call.
  const { client: strict } = setup({ overrides: { action: 'block' }, events: openaiText(['ok']) });
  await assert.rejects(
    async () =>
      drain(
        await strict.execute({
          modelId: 'oa',
          messages: [{ role: 'user', content: `IBAN ${IBAN}` }]
        })
      ),
    error => error.code === LLM_ERROR_CODES.GUARDRAIL_BLOCKED
  );
});
