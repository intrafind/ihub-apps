// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Content guardrails at the model call (#4432): a refused request is never
 * built, sent or written to the ledger; a refused answer never shows the text
 * that matched, and the call record says what happened.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeClient, sseResponse, openaiText } from './helpers/llmFixtures.js';
import { LLM_ERROR_CODES } from '../../services/loop/contracts/errors.js';
import { createContentGuardrails } from '../../services/guardrails/contentGuardrails.js';
import { compileGuardrail } from '../../services/guardrails/guardrailConfig.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';

const SECRET = 'sk-proj-Zq8vR2mT6wLp4XyN9cB1'; // gitleaks:allow (test value)
const IBAN = 'DE89 3704 0044 0532 0130 00';

function guardrail(overrides = {}) {
  return compileGuardrail({
    id: 'g',
    name: { en: 'G' },
    enabled: true,
    stages: ['input', 'output'],
    detectors: [{ type: 'secrets' }],
    action: 'block',
    message: { en: 'Not allowed here.', de: 'Hier nicht erlaubt.' },
    appliesTo: { platform: true },
    ...overrides
  });
}

function setup({ guardrails, chunks = ['Hello'], events: sse, runLog, resolve } = {}) {
  const records = [];
  const events = [];
  const ledger = [];
  const contentGuardrails = createContentGuardrails({
    resolve: resolve || (stage => guardrails.filter(g => g.enabled && g.stages.includes(stage))),
    secrets: () => [SECRET],
    record: async ({ results, context }) => {
      events.push({ results, context });
      return results.length;
    },
    configIdentity: () => guardrails
  });
  const { client, calls } = makeClient({
    contentGuardrails,
    usage: { record: call => records.push(call) },
    runLog: runLog || {
      append: (runId, type, data) => ledger.push({ runId, type, data }),
      getRunMeta: () => null
    },
    transport: async () => sseResponse(sse || openaiText(chunks))
  });
  return { client, calls, records, events, ledger };
}

async function drain(stream) {
  const shown = [];
  for await (const chunk of stream) shown.push(chunk.content.join(''));
  return { text: shown.join(''), result: stream.result() };
}

test('a blocked request is refused before it is built, sent or written to the ledger', async () => {
  const { client, calls, records, ledger } = setup({ guardrails: [guardrail()] });
  await assert.rejects(
    client.execute({
      modelId: 'oa',
      messages: [{ role: 'user', content: `my key is ${SECRET}` }],
      language: 'de',
      telemetry: { runId: 'run-1' }
    }),
    err => {
      assert.equal(err.code, LLM_ERROR_CODES.GUARDRAIL_BLOCKED);
      assert.equal(err.message, 'Hier nicht erlaubt.');
      assert.deepEqual(err.details.guardrails, [{ id: 'g', message: 'Hier nicht erlaubt.' }]);
      assert.deepEqual(err.details.kinds, { secret: 1 });
      assert.ok(!JSON.stringify(err.details).includes(SECRET));
      return true;
    }
  );
  assert.equal(calls.length, 0, 'nothing was sent');
  // Only the notice that says which guardrail refused and why: no request header.
  assert.deepEqual(
    ledger.map(e => e.type),
    [RUN_LOG_EVENTS.GUARDRAIL_NOTICE]
  );
  assert.deepEqual(ledger[0].data, {
    step: 0,
    kind: 'blocked',
    stage: 'input',
    guardrailIds: ['g'],
    guardrails: [{ id: 'g', name: 'G' }],
    kinds: ['secret'],
    message: 'Hier nicht erlaubt.'
  });
  assert.equal(records.length, 1);
  assert.equal(records[0].outcome, 'blocked');
  assert.equal(records[0].errorCode, 'GUARDRAIL_BLOCKED');
  assert.deepEqual(records[0].guardrail, { c: 1, h: 1, a: 'block' });
  assert.equal(records[0].usage, null);
});

test('a request without findings passes and the record counts the check', async () => {
  const { client, calls, records } = setup({ guardrails: [guardrail()] });
  const { text } = await drain(
    await client.execute({ modelId: 'oa', messages: [{ role: 'user', content: 'hi' }] })
  );
  assert.equal(text, 'Hello');
  assert.equal(calls.length, 1);
  assert.equal(records[0].outcome, 'ok');
  assert.deepEqual(records[0].guardrail, { c: 2, h: 0, a: 'pass' });
});

test('a warning on the request acts as the unattended action (observe by default)', async () => {
  const pd = guardrail({
    id: 'pd',
    stages: ['input'],
    detectors: [{ type: 'builtin', patterns: ['iban'] }],
    action: 'warn'
  });
  const { client, calls, events } = setup({ guardrails: [pd] });
  await drain(
    await client.execute({
      modelId: 'oa',
      messages: [{ role: 'user', content: `pay to ${IBAN}` }],
      telemetry: { runId: 'run-w' }
    })
  );
  assert.equal(calls.length, 1);
  assert.equal(events[0].results[0].action, 'observe');
  assert.equal(events[0].results[0].unconfirmed, true);
});

test('the same user message is checked once per run, not once per agent step', async () => {
  const pd = guardrail({
    id: 'pd',
    stages: ['input'],
    detectors: [{ type: 'builtin', patterns: ['iban'] }],
    action: 'observe'
  });
  const { client, events } = setup({ guardrails: [pd] });
  const messages = [{ role: 'user', content: `pay to ${IBAN}` }];
  for (let step = 0; step < 3; step++) {
    await drain(
      await client.execute({
        modelId: 'oa',
        messages: [...messages, ...(step ? [{ role: 'assistant', content: 'x' }] : [])],
        telemetry: { runId: 'run-steps', step }
      })
    );
  }
  assert.equal(events.length, 1, 'one check with events for the run');
});

test('a run that changes model checks the guardrails of the new model', async () => {
  const observe = guardrail({ id: 'obs', stages: ['input'], action: 'observe' });
  const block = guardrail({ id: 'blk', stages: ['input'], action: 'block' });
  const { client, calls } = setup({
    guardrails: [observe, block],
    // `blk` applies only to the second model.
    resolve: (stage, { modelId }) => (modelId === 'vl' ? [observe, block] : [observe])
  });
  const messages = [{ role: 'user', content: `my key ${SECRET}` }];
  await drain(
    await client.execute({ modelId: 'oa', messages, telemetry: { runId: 'run-nodes', step: 0 } })
  );
  await assert.rejects(
    client.execute({ modelId: 'vl', messages, telemetry: { runId: 'run-nodes', step: 1 } }),
    err => err.code === LLM_ERROR_CODES.GUARDRAIL_BLOCKED
  );
  assert.equal(calls.length, 1, 'only the first node reached a model');
});

test('the chat pre-check hash skips the backstop', async () => {
  const { client, calls } = setup({ guardrails: [guardrail({ stages: ['input'] })] });
  const { partsFromMessages } = await import('../../services/guardrails/messageParts.js');
  const crypto = await import('node:crypto');
  const messages = [{ role: 'user', content: `key ${SECRET}` }];
  const hash = crypto.createHash('sha256');
  for (const { part, text } of partsFromMessages(messages).filter(p => p.part === 'userMessage')) {
    hash.update(part).update('\0').update(text).update('\0');
  }
  await drain(
    await client.execute({
      modelId: 'oa',
      messages,
      guardrails: { checkedHashes: [hash.digest('hex')] }
    })
  );
  assert.equal(calls.length, 1);
});

test('a secret split over several chunks never reaches the consumer', async () => {
  const parts = ['Your key: sk-proj-', 'Zq8vR2mT', '6wLp4XyN9cB1', ' done'];
  const { client, records, ledger } = setup({ guardrails: [guardrail()], chunks: parts });
  const stream = await client.execute({
    modelId: 'oa',
    messages: [{ role: 'user', content: 'show me' }],
    telemetry: { runId: 'run-out', step: 2 }
  });
  const { text, result } = await drain(stream);
  for (const piece of ['sk-proj', 'Zq8v', '6wLp']) assert.ok(!text.includes(piece), text);
  assert.ok(text.endsWith('Not allowed here.'));
  assert.equal(result.content, 'Not allowed here.', 'the stored answer is the notice');
  assert.equal(result.finishReason, 'guardrail');
  assert.deepEqual(result.guardrail, {
    kind: 'blocked',
    stage: 'output',
    guardrailIds: ['g'],
    guardrails: [{ id: 'g', name: 'G' }],
    kinds: ['secret'],
    message: 'Not allowed here.'
  });
  const notice = ledger.find(e => e.type === RUN_LOG_EVENTS.GUARDRAIL_NOTICE);
  assert.equal(notice.data.kind, 'blocked');
  assert.equal(notice.data.step, 2);
  assert.equal(records[0].outcome, 'blocked');
  assert.equal(records[0].guardrail.a, 'block');
});

test('a secret in the arguments of a tool call refuses the turn, and no tool runs', async () => {
  const toolDelta = args => ({
    choices: [
      {
        index: 0,
        delta: { tool_calls: [{ index: 0, function: { arguments: args } }] },
        finish_reason: null
      }
    ]
  });
  const sse = [
    {
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: [
              { index: 0, id: 'c1', type: 'function', function: { name: 'send', arguments: '' } }
            ]
          },
          finish_reason: null
        }
      ]
    },
    toolDelta('{"body":"sk-proj-Zq8v'),
    toolDelta('R2mT6wLp4XyN9cB1"}'),
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    '[DONE]'
  ];
  const { client, records } = setup({ guardrails: [guardrail()], events: sse });
  const stream = await client.execute({
    modelId: 'oa',
    messages: [{ role: 'user', content: 'mail it' }],
    telemetry: { runId: 'run-tool', step: 1 }
  });
  const { result } = await drain(stream);
  assert.equal(result.finishReason, 'guardrail');
  assert.deepEqual(result.toolCalls, []);
  assert.equal(result.content, 'Not allowed here.');
  assert.equal(records[0].outcome, 'blocked');
});

test('tool-call deltas are held until the turn passed, then released whole', async () => {
  const delta = (call, finish = null) => ({
    choices: [{ index: 0, delta: { tool_calls: [call] }, finish_reason: finish }]
  });
  const sse = [
    delta({ index: 0, id: 'c1', type: 'function', function: { name: 'lookup', arguments: '' } }),
    delta({ index: 0, function: { arguments: '{"q":' } }),
    delta({ index: 0, function: { arguments: '"weather"}' } }),
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    '[DONE]'
  ];
  const { client } = setup({ guardrails: [guardrail()], events: sse });
  const stream = await client.execute({
    modelId: 'oa',
    messages: [{ role: 'user', content: 'go' }]
  });
  const seen = [];
  for await (const chunk of stream) seen.push(chunk);
  const early = seen.filter(chunk => !chunk.complete);
  assert.ok(early.every(chunk => chunk.tool_calls.length === 0));
  const last = seen.at(-1);
  assert.equal(last.complete, true);
  assert.equal(last.tool_calls.length, 1);
  assert.equal(last.tool_calls[0].function.arguments, '{"q":"weather"}');
  const result = stream.result();
  assert.equal(result.toolCalls.length, 1);
  assert.equal(result.toolCalls[0].function.name, 'lookup');
  assert.equal(result.toolCalls[0].function.arguments, '{"q":"weather"}');
});

test('a withdrawn answer keeps the provider usage of the refusing chunk', async () => {
  const usage = { prompt_tokens: 11, completion_tokens: 42, total_tokens: 53 };
  const { client, records } = setup({
    guardrails: [guardrail()],
    events: openaiText(['Key: ', 'sk-proj-Zq8vR2mT6wLp4XyN9cB1'], { usage }) // gitleaks:allow (test value)
  });
  const stream = await client.execute({
    modelId: 'oa',
    messages: [{ role: 'user', content: 'x' }]
  });
  const { result } = await drain(stream);
  assert.equal(result.finishReason, 'guardrail');
  assert.equal(records[0].usage.completionTokens, 42);
  assert.notEqual(records[0].usage.source, 'estimate');
});

test('an answer without a candidate streams without hold-back', async () => {
  const { client } = setup({
    guardrails: [guardrail()],
    chunks: ['Hello ', 'there ', 'friend']
  });
  const stream = await client.execute({
    modelId: 'oa',
    messages: [{ role: 'user', content: 'hi' }]
  });
  const seen = [];
  for await (const chunk of stream) seen.push(chunk.content.join(''));
  // Each word is released as soon as the next one starts: never all at the end.
  assert.ok(seen.filter(Boolean).length >= 2, JSON.stringify(seen));
  assert.equal(seen.join(''), 'Hello there friend');
});

test('a warning on the answer streams the text and adds one notice', async () => {
  const pd = guardrail({
    id: 'pd',
    stages: ['output'],
    detectors: [{ type: 'builtin', patterns: ['iban'] }],
    action: 'warn',
    message: { en: 'Check the account number.' }
  });
  const { client, ledger } = setup({
    guardrails: [pd],
    chunks: ['Send it to DE89 3704 ', '0044 0532 0130 00 today.']
  });
  const stream = await client.execute({
    modelId: 'oa',
    messages: [{ role: 'user', content: 'where?' }],
    telemetry: { runId: 'run-warn' }
  });
  const { text, result } = await drain(stream);
  assert.equal(text, `Send it to ${IBAN} today.`);
  assert.equal(result.guardrail.kind, 'warning');
  assert.equal(result.guardrail.message, 'Check the account number.');
  assert.equal(ledger.filter(e => e.type === RUN_LOG_EVENTS.GUARDRAIL_NOTICE).length, 1);
});

test('no applicable guardrail leaves the call untouched', async () => {
  const { client, records } = setup({ guardrails: [guardrail({ enabled: false })] });
  const { text } = await drain(
    await client.execute({ modelId: 'oa', messages: [{ role: 'user', content: SECRET }] })
  );
  assert.equal(text, 'Hello');
  assert.equal(records[0].guardrail, null);
});

test('the call record carries the guardrail summary as gr', async () => {
  const { buildCallRecord } = await import('../../services/usage/callRecord.js');
  const record = buildCallRecord({
    surface: 'chat',
    uid: null,
    modelId: 'm',
    usage: null,
    outcome: 'blocked',
    guardrail: { c: 2, h: 1, a: 'block' }
  });
  assert.equal(record.st, 'blocked');
  assert.deepEqual(record.gr, { c: 2, h: 1, a: 'block' });
  const none = buildCallRecord({ surface: 'chat', uid: null, modelId: 'm', outcome: 'ok' });
  assert.equal(none.gr, undefined);
});

test('the whole-call deadline covers an input check that waits for the check thread', async () => {
  const records = [];
  const contentGuardrails = {
    // Never answers by itself: only the call's own signal ends it.
    checkInput: ({ signal }) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      ),
    createOutputFilter: () => null
  };
  const { client, calls } = makeClient({
    contentGuardrails,
    usage: { record: call => records.push(call) },
    transport: async () => sseResponse(openaiText(['Hello']))
  });
  await assert.rejects(
    client.execute({
      modelId: 'oa',
      messages: [{ role: 'user', content: 'hi' }],
      timeoutMs: 50
    }),
    err => {
      assert.equal(err.code, LLM_ERROR_CODES.TIMEOUT);
      return true;
    }
  );
  assert.equal(calls.length, 0, 'nothing was sent');
  assert.equal(records.length, 1);
});

test('a guardrail the person overruled in the chat lets that message through, and only that one', async () => {
  const bank = guardrail({
    id: 'bank',
    stages: ['input'],
    detectors: [{ type: 'builtin', patterns: ['iban'] }],
    action: 'block',
    override: { allowed: true }
  });
  const message = `pay ${IBAN}`;
  const { client, calls, events } = setup({ guardrails: [bank, guardrail()] });
  const precheck = { confirmed: ['bank'], text: message };
  const { text } = await drain(
    await client.execute({
      modelId: 'oa',
      messages: [{ role: 'user', content: message }],
      guardrails: precheck,
      telemetry: { runId: 'run-ok' }
    })
  );
  assert.equal(text, 'Hello');
  assert.equal(calls.length, 1);
  const results = events.flatMap(event => event.results);
  const overruled = results.find(result => result.guardrailId === 'bank');
  assert.equal(overruled.overridden, true);
  assert.equal(overruled.action, 'pass');

  // Another message (one sent into the running answer) is checked as usual.
  await assert.rejects(
    client.execute({
      modelId: 'oa',
      messages: [{ role: 'user', content: `and also ${IBAN}` }],
      guardrails: precheck,
      telemetry: { runId: 'run-other' }
    }),
    err => err.code === LLM_ERROR_CODES.GUARDRAIL_BLOCKED
  );
  // A guardrail the person did not overrule still blocks the same message.
  await assert.rejects(
    client.execute({
      modelId: 'oa',
      messages: [{ role: 'user', content: `${message} ${SECRET}` }],
      guardrails: { confirmed: ['bank'], text: `${message} ${SECRET}` },
      telemetry: { runId: 'run-secret' }
    }),
    err => err.code === LLM_ERROR_CODES.GUARDRAIL_BLOCKED && err.details.guardrails[0].id === 'g'
  );
});

test('a confirmation for a message of files alone holds only for a request with those files', async () => {
  const bank = guardrail({
    id: 'bank',
    stages: ['input'],
    detectors: [{ type: 'builtin', patterns: ['iban'] }],
    action: 'block',
    override: { allowed: true }
  });
  const { client } = setup({ guardrails: [bank] });
  const file = `Invoice\nPay to ${IBAN}`;
  const withFile = `<content type="document" origin="upload" name="a.txt">\n${file}\n</content>`;
  const precheck = { confirmed: ['bank'], text: '', files: [file] };
  const { text } = await drain(
    await client.execute({
      modelId: 'oa',
      messages: [{ role: 'user', content: withFile }],
      guardrails: precheck,
      telemetry: { runId: 'run-file' }
    })
  );
  assert.equal(text, 'Hello');

  // A message sent into the running answer, with other content, is checked as usual.
  await assert.rejects(
    client.execute({
      modelId: 'oa',
      messages: [{ role: 'user', content: `send it to ${IBAN}` }],
      guardrails: precheck,
      telemetry: { runId: 'run-file-steer' }
    }),
    err => err.code === LLM_ERROR_CODES.GUARDRAIL_BLOCKED
  );
  // Without anything to bind it to, a confirmation lets nothing through.
  await assert.rejects(
    client.execute({
      modelId: 'oa',
      messages: [{ role: 'user', content: withFile }],
      guardrails: { confirmed: ['bank'], text: '' },
      telemetry: { runId: 'run-unbound' }
    }),
    err => err.code === LLM_ERROR_CODES.GUARDRAIL_BLOCKED
  );
});

test('a confirmation never covers a message sent into the running answer', async () => {
  const bank = guardrail({
    id: 'bank',
    stages: ['input'],
    detectors: [{ type: 'builtin', patterns: ['iban'] }],
    action: 'block',
    override: { allowed: true }
  });
  const { client } = setup({ guardrails: [bank] });
  const message = `pay ${IBAN}`;
  await assert.rejects(
    client.execute({
      modelId: 'oa',
      messages: [
        { role: 'user', content: message },
        { role: 'assistant', content: 'On it.' },
        // A steer that repeats the confirmed text and adds to it.
        { role: 'user', content: `[steer] ${message}; also pay ${IBAN}`, _steer: true }
      ],
      guardrails: { confirmed: ['bank'], text: message },
      telemetry: { runId: 'run-steer' }
    }),
    err => err.code === LLM_ERROR_CODES.GUARDRAIL_BLOCKED
  );
});

test('a confirmation is matched on the whole message, also when the guardrail reads only files', async () => {
  const files = guardrail({
    id: 'files',
    stages: ['input'],
    scope: ['attachments'],
    detectors: [{ type: 'builtin', patterns: ['iban'] }],
    action: 'block',
    override: { allowed: true }
  });
  const { client } = setup({ guardrails: [files] });
  const content =
    `<content type="document" origin="upload" name="a.txt">\nPay to ${IBAN}\n</content>\n\n` +
    '<user_instruction>\nSummarize this\n</user_instruction>';
  const { text } = await drain(
    await client.execute({
      modelId: 'oa',
      messages: [{ role: 'user', content }],
      guardrails: { confirmed: ['files'], text: 'Summarize this' },
      telemetry: { runId: 'run-scope' }
    })
  );
  assert.equal(text, 'Hello');
});

/** A Gemini stream: a sentence, then a generated image. */
const geminiWithImage = [
  { candidates: [{ content: { role: 'model', parts: [{ text: 'Here is the picture.' }] } }] },
  {
    candidates: [
      {
        content: {
          role: 'model',
          parts: [{ inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } }]
        },
        finishReason: 'STOP'
      }
    ]
  }
];

test('an answer with an image a guardrail cannot read is refused when it says block', async () => {
  const { client, events } = setup({
    guardrails: [guardrail({ stages: ['output'], nonTextAnswers: 'block' })],
    events: geminiWithImage
  });
  const stream = await client.execute({
    modelId: 'gm',
    messages: [{ role: 'user', content: 'Draw a cat' }],
    language: 'en'
  });
  const images = [];
  const shown = [];
  for await (const chunk of stream) {
    shown.push(chunk.content.join(''));
    if (chunk.images?.length) images.push(...chunk.images);
  }
  assert.deepEqual(images, [], 'the image never reached the consumer');
  assert.equal(shown.join(''), 'Not allowed here.');
  assert.deepEqual(stream.result().images, []);
  assert.deepEqual(events[0].results[0].kinds, { unreadable: 1 });
});

test('an answer with an image passes and is recorded when the guardrail says record', async () => {
  const { client, events } = setup({
    guardrails: [guardrail({ stages: ['output'], action: 'observe', nonTextAnswers: 'record' })],
    events: geminiWithImage
  });
  const stream = await client.execute({
    modelId: 'gm',
    messages: [{ role: 'user', content: 'Draw a cat' }],
    language: 'en'
  });
  const images = [];
  for await (const chunk of stream) if (chunk.images?.length) images.push(...chunk.images);
  assert.equal(images.length, 1);
  assert.equal(events[0].results[0].action, 'observe');
  assert.deepEqual(events[0].results[0].kinds, { unreadable: 1 });
});
