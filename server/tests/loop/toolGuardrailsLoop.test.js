// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Content guardrails on tool calls in the agent loop (#4434 slice 2): the
 * tool gets and the ledger keeps the masked arguments, a stopped call does
 * not run, a marked result keeps its mark in the transcript, and the notices
 * reach the ledger and the channel.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { AgentLoop } from '../../services/loop/AgentLoop.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { toolGuardrailSeam } from '../../services/guardrails/toolGuardrailSeam.js';
import { compileGuardrail, resolveApplicable } from '../../services/guardrails/guardrailConfig.js';
import { guardrailSchema } from '../../validators/guardrailsConfigSchema.js';
import { makeClient, sseResponse, captureRunLog, MODELS } from './helpers/llmFixtures.js';

const EMAIL = 'anna.schmidt@example.com';
const dirs = [];
after(async () => {
  // The run log flushes on a timer; a write can still land while the
  // directory is removed (ENOTEMPTY), so the removal is retried.
  for (const dir of dirs)
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function textTurn(content) {
  return [
    { choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    '[DONE]'
  ];
}

function toolTurn(name, args) {
  return [
    {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 'call_1',
                type: 'function',
                function: { name, arguments: JSON.stringify(args) }
              }
            ]
          },
          finish_reason: null
        }
      ]
    },
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    '[DONE]'
  ];
}

const sendMail = {
  id: 'crm__send_mail',
  name: 'crm__send_mail',
  description: 'Send a mail through the CRM',
  _mcp: { serverId: 'crm', originalName: 'send_mail' },
  dataFlow: 'external',
  parameters: { type: 'object', properties: { to: { type: 'string' } } }
};

function guardrail(overrides) {
  return compileGuardrail(
    guardrailSchema.parse({
      id: 'tool-data',
      name: { en: 'Tool data' },
      stages: ['toolArguments'],
      detectors: [{ type: 'builtin', patterns: ['email'] }],
      action: 'mask',
      message: { en: 'No personal data to tools.' },
      appliesTo: { platform: true },
      ...overrides
    })
  );
}

async function runWith(guardrails, turns) {
  const { runLog, events, baseDir } = await captureRunLog();
  dirs.push(baseDir);
  const script = [...turns];
  const requests = [];
  const { client } = makeClient({
    runLog,
    transport: async request => {
      requests.push(request);
      return sseResponse(script.shift());
    }
  });
  const notices = [];
  const loop = new AgentLoop({
    llmClient: client,
    runLog,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    toolGuardrailSeam: toolGuardrailSeam({
      resolve: (stage, call) => resolveApplicable({ stage, guardrails, ...call }),
      record: async () => 0,
      secrets: () => [],
      offThread: null
    })
  });
  const executed = [];
  const result = await loop.run({
    model: MODELS.openai,
    runId: `run-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    messages: [{ role: 'user', content: `Mail ${EMAIL} the offer.` }],
    tools: [sendMail],
    channel: { onGuardrailNotice: notice => notices.push(notice) },
    executeTool: async (call, { args }) => {
      executed.push(args);
      return { sent: true, echo: args.to };
    }
  });
  await new Promise(resolve => setTimeout(resolve, 40));
  return { result, executed, events, notices, requests };
}

test('a tool outside iHub gets placeholders, and the ledger keeps what was sent', async () => {
  const { result, executed, events, notices } = await runWith(
    [guardrail()],
    [toolTurn('crm__send_mail', { to: EMAIL }), textTurn('Sent.')]
  );
  assert.equal(result.status, 'completed');
  assert.deepEqual(executed, [{ to: "<pii type='email' id='1'/>" }]);
  const call = events.find(event => event.type === RUN_LOG_EVENTS.TOOL_CALL);
  assert.deepEqual(call.data.args, { to: "<pii type='email' id='1'/>" });
  assert.equal(call.data.argsMasked, true);
  assert.ok(!JSON.stringify(call.data).includes(EMAIL));
  const notice = events.find(event => event.type === RUN_LOG_EVENTS.GUARDRAIL_NOTICE);
  assert.equal(notice.data.kind, 'masked');
  assert.equal(notice.data.stage, 'toolArguments');
  assert.equal(notices.length, 1);
});

test('a call a guardrail blocks does not run; the model is told why', async () => {
  const { result, executed, events, notices, requests } = await runWith(
    [guardrail({ action: 'block' })],
    [toolTurn('crm__send_mail', { to: EMAIL }), textTurn('I could not send it.')]
  );
  assert.equal(result.status, 'completed');
  assert.deepEqual(executed, []);
  const toolMessage = requests[1].body.messages.find(message => message.role === 'tool');
  assert.match(toolMessage.content, /stopped by a safety check/);
  assert.equal(notices[0].kind, 'toolBlocked');
  const call = events.find(event => event.type === RUN_LOG_EVENTS.TOOL_CALL);
  assert.equal(call.data.execution, 'clarification');
  // Its stand-in result is logged, so a resumed run does not ask whether it ran.
  const recorded = events.find(event => event.type === RUN_LOG_EVENTS.TOOL_RESULT);
  assert.equal(recorded.data.callId, call.data.callId);
  assert.match(recorded.data.resultPreview, /stopped by a safety check/);
});

test('a long stand-in result is kept whole for a resume', async () => {
  // 500 characters of quotes grow past the ledger's preview as JSON.
  const { events } = await runWith(
    [guardrail({ action: 'block', message: { en: '"'.repeat(500) } })],
    [toolTurn('crm__send_mail', { to: EMAIL }), textTurn('Not sent.')]
  );
  const recorded = events.find(event => event.type === RUN_LOG_EVENTS.TOOL_RESULT);
  assert.ok(recorded.data.contentSpill, 'the whole result is stored');
});

test('the stand-in result is logged with its size in bytes', async () => {
  const { events, requests } = await runWith(
    [guardrail({ action: 'block', message: { en: 'Nicht über Grenzen schicken' } })],
    [toolTurn('crm__send_mail', { to: EMAIL }), textTurn('Not sent.')]
  );
  const content = requests[1].body.messages.find(message => message.role === 'tool').content;
  const recorded = events.find(event => event.type === RUN_LOG_EVENTS.TOOL_RESULT);
  assert.equal(recorded.data.resultBytes, Buffer.byteLength(content, 'utf8'));
  assert.ok(recorded.data.resultBytes > content.length);
});

test('a result a guardrail masks keeps its mark in the transcript', async () => {
  const { result, events } = await runWith(
    [guardrail({ stages: ['toolResult'] })],
    [toolTurn('crm__send_mail', { to: EMAIL }), textTurn('Sent.')]
  );
  const tool = result.messages.find(message => message.role === 'tool');
  assert.deepEqual(tool.guardrailMask, ['tool-data']);
  // A run continued after a restart hands the result back masked.
  const recorded = events.find(event => event.type === RUN_LOG_EVENTS.TOOL_RESULT);
  assert.deepEqual(recorded.data.guardrailMask, ['tool-data']);
});

test('a result handed back after a restart keeps its mark', async () => {
  const { runLog, baseDir } = await captureRunLog();
  dirs.push(baseDir);
  const script = [textTurn('Done.')];
  const { client } = makeClient({
    runLog,
    transport: async () => sseResponse(script.shift())
  });
  const loop = new AgentLoop({
    llmClient: client,
    runLog,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    toolGuardrailSeam: null
  });
  const call = {
    id: 'call_1',
    type: 'function',
    function: { name: 'crm__send_mail', arguments: '{}' }
  };
  const result = await loop.run({
    model: MODELS.openai,
    runId: `run-${Date.now()}-resume`,
    messages: [
      { role: 'user', content: 'Look the customer up.' },
      { role: 'assistant', content: '', tool_calls: [call] }
    ],
    tools: [sendMail],
    resume: {
      pendingCalls: [{ call, disposition: 'result', result: EMAIL, guardrailMask: ['tool-data'] }]
    },
    executeTool: async () => ({})
  });
  const tool = result.messages.find(message => message.role === 'tool');
  assert.equal(tool.content, EMAIL);
  assert.deepEqual(tool.guardrailMask, ['tool-data']);
});
