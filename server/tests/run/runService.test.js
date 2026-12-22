// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The run service (`services/run/RunService.js`) with its headless host, on
 * the real chat preparation, agent loop, tool runner, run ledger and audit log.
 * Only the model is scripted (`helpers/appRunEnv.js`).
 *
 * - the seams of a run: the approval seam first, the host's last;
 * - the run context is frozen: a seam that changes it throws;
 * - what the service refuses before the model is called, and audits;
 * - nobody can answer a headless run: a call that needs approval is denied, never pending;
 * - a tool the run may no longer use is refused by the tool runner and audited;
 * - the tools tool search loads and the web search fallback are in the grant;
 * - the web search fallback is resolved once, for the grant and the loop alike;
 * - a headless run of an app cannot write memory;
 * - a run of an app MCP or A2A starts works without a scope binding;
 * - the active-runs gauge names the model sent to the provider.
 *
 * Run: node --test server/tests/run/runService.test.js
 */
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
// The environment first: it isolates the contents directory before the server loads.
import { MODEL, startAppRunEnv, toolRuns, USAGE } from '../helpers/appRunEnv.js';
import { turn } from '../helpers/scriptedModel.js';
import {
  RUN_REFUSAL_CODES,
  RunService,
  activeRunCounts,
  appRunSpec
} from '../../services/run/RunService.js';
import { HeadlessHost } from '../../services/run/hosts/HeadlessHost.js';
import { build as buildSeams, INTERACTIONS } from '../../services/run/seamProfiles.js';
import { createRunContext, isRunContext } from '../../services/run/RunContext.js';
import { requestRunContext } from '../../services/run/principalResolver.js';
import { TOOL_REFUSAL_CODES } from '../../services/run/ToolRunner.js';
import {
  registerScopeProvider,
  unregisterScopeProvider
} from '../../services/integrations/scopes/index.js';
import { queryAuditLog } from '../../services/AuditLogService.js';
import {
  createToolSearch,
  SEARCH_TOOLS_TOOL_ID,
  toolSearchToolDefinition
} from '../../services/tools/toolSearch.js';
import {
  clearNativeWebSearchFallbackMemo,
  markNativeWebSearchUnavailable
} from '../../services/loop/nativeWebSearchFallback.js';
import { APPROVAL_ERROR_CODES } from '../../../shared/toolApproval.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { modelRoutingConfigSchema } from '../../validators/modelRoutingConfigSchema.js';

let env;
let service;
let user;

before(async () => {
  env = await startAppRunEnv();
  service = new RunService({ chatService: env.chatService });
  user = env.user('u1', ['users']);
});

after(async () => {
  await env?.stop();
});

beforeEach(() => env.reset());

const eventsOf = type => env.ledger.filter(event => event.type === type);

/** The context of an app an MCP client of `principal` calls. */
const callerContext = (principal = user) =>
  requestRunContext(principal, { parentRunId: 'mcp-of-the-caller' }).context;

const run = (overrides = {}, host = new HeadlessHost()) =>
  service.run(
    appRunSpec({
      context: callerContext(),
      appId: 'specialist',
      messages: [{ role: 'user', content: 'How do I file a claim?' }],
      language: 'en',
      ...overrides
    }),
    host
  );

/** The tool messages the model got in its request `index`. */
const toolMessages = (model, index) =>
  model.requests[index].body.messages.filter(message => message.role === 'tool');

/**
 * The refusals audited for the runs `runIds`, of one resource. Matched by run
 * id, not by time: an entry of an earlier test can share the millisecond.
 */
async function auditEntries(resource, runIds) {
  const ids = new Set([runIds].flat());
  // A missing run id would match every refusal written without one.
  assert.ok(ids.size > 0 && [...ids].every(Boolean), 'every refusal has a run id');
  const { entries } = await queryAuditLog({ resource, result: 'failure', limit: 50 });
  return entries.filter(entry => ids.has(entry.details?.runId));
}

describe('the seams of a run', () => {
  it('put the taint gate and the approval seam first and the host seams last', () => {
    const marker = { name: 'host-marker' };
    const seams = buildSeams({
      interactions: 'none',
      host: { seams: () => [marker] },
      bindings: {
        chatId: 'c',
        app: { id: 'specialist' },
        principal: user,
        run: callerContext(),
        buildLogData: () => ({}),
        logInteraction: async () => {},
        toolRunner: env.chatService.toolRunner
      }
    });
    assert.equal(seams[0].name, 'taint-gate');
    assert.equal(seams[1].name, 'approval');
    assert.equal(seams.at(-1), marker);
    assert.deepEqual(INTERACTIONS, ['none', 'person', 'owner', 'parent']);
  });

  it('put the projection seams of a chat host right after the approval seam', () => {
    const projection = { name: 'projection-marker' };
    const trailing = { name: 'trailing-marker' };
    const output = { name: 'output-contract' };
    const seams = buildSeams({
      interactions: 'person',
      structuredOutput: output,
      host: { projectionSeams: () => [projection], seams: () => [trailing] },
      bindings: {
        chatId: 'c',
        app: { id: 'specialist' },
        principal: user,
        run: callerContext(),
        buildLogData: () => ({}),
        logInteraction: async () => {},
        toolRunner: env.chatService.toolRunner
      }
    });
    assert.deepEqual(
      seams.map(seam => seam.name),
      [
        'taint-gate',
        'approval',
        'projection-marker',
        'question',
        'passthrough',
        'image-lift',
        'output-contract',
        'trailing-marker'
      ]
    );
  });

  it('take the approval seam of a run whose owner answers, and refuse one without it', () => {
    const gate = { name: 'owner-approval' };
    const bindings = {
      chatId: 'c',
      app: { id: 'specialist' },
      principal: user,
      run: callerContext(),
      buildLogData: () => ({}),
      logInteraction: async () => {},
      toolRunner: env.chatService.toolRunner
    };
    const seams = buildSeams({
      interactions: 'owner',
      host: {},
      bindings: { ...bindings, approvalGate: gate }
    });
    assert.equal(seams[0].name, 'taint-gate');
    assert.equal(seams[1], gate);
    assert.throws(
      () => buildSeams({ interactions: 'owner', host: {}, bindings }),
      /brings its approval seam/
    );
    assert.throws(() => buildSeams({ interactions: 'later', host: {}, bindings }), /Unknown/);
  });

  it('take both seams of a sub-agent whose parent chat answers, and refuse one without them', () => {
    const approvalGate = { name: 'approval' };
    const questionGate = { name: 'question' };
    const bindings = {
      chatId: 'c',
      app: { id: 'specialist' },
      principal: user,
      run: callerContext(),
      buildLogData: () => ({}),
      logInteraction: async () => {},
      toolRunner: env.chatService.toolRunner
    };
    const seams = buildSeams({
      interactions: 'parent',
      host: {},
      bindings: { ...bindings, approvalGate, questionGate }
    });
    assert.equal(seams[0].name, 'taint-gate');
    assert.equal(seams[1], approvalGate);
    assert.equal(seams[2], questionGate);
    assert.throws(
      () =>
        buildSeams({ interactions: 'parent', host: {}, bindings: { ...bindings, approvalGate } }),
      /brings its question seam/
    );
    assert.throws(
      () =>
        buildSeams({ interactions: 'parent', host: {}, bindings: { ...bindings, questionGate } }),
      /brings its approval seam/
    );
  });

  it('a headless run carries the taint gate and the approval seam first, then its own, then the host', async t => {
    env.script(t, [turn.text('ok', { usage: USAGE })]);
    const host = new HeadlessHost();
    const seen = [];
    const original = env.chatService.agentLoop.run.bind(env.chatService.agentLoop);
    mock.method(env.chatService.agentLoop, 'run', request => {
      seen.push(...request.seams.map(seam => seam.name));
      return original(request);
    });
    t.after(() => mock.restoreAll());
    await run({}, host);
    assert.deepEqual(seen, [
      'taint-gate',
      'approval',
      'question',
      'passthrough',
      'image-lift',
      'headless-tool-outputs',
      'app-invoke-collector'
    ]);
  });
});

describe('the run context is frozen', () => {
  it('a seam that changes it throws, and the run goes on as the principal it was', async t => {
    env.script(t, [turn.text('ok', { usage: USAGE })]);
    const attempts = [];
    const host = new HeadlessHost();
    const ownSeams = host.seams.bind(host);
    host.seams = bindings => [
      ...ownSeams(bindings),
      {
        name: 'meddler',
        preStep(ctx) {
          const context = ctx.meta.run;
          attempts.push(isRunContext(context));
          for (const change of [
            () => {
              context.principal.isAdmin = true;
            },
            () => {
              context.toolGrant.push('delete_all');
            },
            () => context.principal.permissions.apps.add('*'),
            () => {
              context.origin = 'schedule';
            }
          ]) {
            try {
              change();
              attempts.push('changed');
            } catch (error) {
              attempts.push(error.name);
            }
          }
        }
      }
    ];
    const result = await run({}, host);
    assert.equal(result.status, 'ok');
    assert.deepEqual(attempts, [true, 'TypeError', 'TypeError', 'TypeError', 'TypeError']);
  });
});

describe('what the service refuses before the model is called', () => {
  it('a spec without a run context the service built (and so any bare principal)', async t => {
    env.script(t, []);
    const bare = { id: 'bare', groups: ['users'] };
    const runIds = [];
    for (const context of [null, { principal: bare }, { ...callerContext() }]) {
      const result = await run({ context });
      assert.equal(result.status, 'error');
      assert.equal(result.error.code, RUN_REFUSAL_CODES.CONTEXT_INVALID);
      runIds.push(result.runId);
    }
    assert.equal(eventsOf(RUN_LOG_EVENTS.RUN_START).length, 0);
    const audited = await auditEntries('app', runIds);
    assert.equal(audited.length, 3);
    assert.equal(audited[0].details.code, RUN_REFUSAL_CODES.CONTEXT_INVALID);
  });

  it('an app the principal may not open, audited with the principal as the actor', async t => {
    env.script(t, []);
    const result = await run({ appId: 'restricted' });
    assert.deepEqual(result.error, {
      code: RUN_REFUSAL_CODES.APP_NOT_PERMITTED,
      message: 'You do not have permission to access app restricted'
    });
    assert.equal(eventsOf(RUN_LOG_EVENTS.RUN_START).length, 0);
    const [entry] = await auditEntries('app', result.runId);
    assert.equal(entry.resourceId, 'restricted');
    assert.equal(entry.actor.id, 'u1');
    assert.equal(entry.action, 'execute');
    assert.equal(entry.details.code, RUN_REFUSAL_CODES.APP_NOT_PERMITTED);
  });

  it('a host it cannot run on, and a spec without an app', async t => {
    env.script(t, []);
    assert.equal(
      (await run({}, { interactions: 'person', seams: () => [] })).error.code,
      RUN_REFUSAL_CODES.HOST_INVALID
    );
    // Only a sub-agent's run asks in its parent's chat.
    assert.equal(
      (await run({}, { interactions: 'parent', seams: () => [] })).error.code,
      RUN_REFUSAL_CODES.HOST_INVALID
    );
    assert.equal((await run({ appId: '' })).error.code, RUN_REFUSAL_CODES.SPEC_INVALID);
  });
});

describe('nobody can answer a headless run', () => {
  it('a call that needs approval is denied with APPROVAL_REQUIRED_NO_USER, never pending', async t => {
    const model = env.script(t, [
      turn.toolCalls([{ name: 'dangerous', args: { key: 'A-1' } }], { usage: USAGE }),
      turn.text('I could not do that.', { usage: USAGE })
    ]);
    const result = await run({ messages: [{ role: 'user', content: 'Close record A-1.' }] });
    assert.equal(result.status, 'ok');
    assert.equal(result.finalMessage.content, 'I could not do that.');
    assert.equal(toolRuns.dangerous.length, 0, 'the gated tool did not run');
    const [denied] = toolMessages(model, 1);
    assert.equal(JSON.parse(denied.content).code, APPROVAL_ERROR_CODES.APPROVAL_REQUIRED_NO_USER);
    assert.equal(eventsOf(RUN_LOG_EVENTS.INTERACTION_RAISED).length, 0, 'no pending approval');
    const [end] = eventsOf(RUN_LOG_EVENTS.RUN_END);
    assert.equal(end.data.status, 'completed');
  });

  it('a question to the user is refused and the run does not pause', async t => {
    const model = env.script(t, [
      turn.toolCalls([{ name: 'ask_user', args: { question: 'Which claim?' } }], {
        usage: USAGE
      }),
      turn.text('I assumed the latest claim.', { usage: USAGE })
    ]);
    const result = await run();
    assert.equal(result.status, 'ok');
    assert.match(toolMessages(model, 1)[0].content, /NO_USER_AVAILABLE/);
    assert.equal(eventsOf(RUN_LOG_EVENTS.INTERACTION_RAISED).length, 0);
  });
});

describe('the grant of a run', () => {
  /** A model turn that disables an installation before it answers with its tool call. */
  const disablingFirst = (instanceId, inner) => (request, ctx) => {
    env.disableInstallation(instanceId);
    return inner.respond(request, ctx);
  };

  it('a tool whose installation was disabled after it was offered is refused and audited', async t => {
    t.after(() => mock.restoreAll());
    const model = env.script(t, [
      disablingFirst(
        'lookup',
        turn.toolCalls([{ name: 'lookup', args: { key: 'A-1' } }], { usage: USAGE })
      ),
      turn.text('The lookup is not available.', { usage: USAGE })
    ]);
    const result = await run();
    assert.equal(result.status, 'ok');
    assert.equal(toolRuns.lookup.length, 0, 'the tool did not run');
    assert.match(toolMessages(model, 1)[0].content, /not permitted for this caller/);
    const [entry] = await auditEntries('tool', result.runId);
    assert.equal(entry.resourceId, 'lookup');
    assert.equal(entry.actor.id, 'u1');
    assert.equal(entry.source, 'web');
    assert.equal(entry.details.code, TOOL_REFUSAL_CODES.NOT_GRANTED);
    assert.equal(entry.details.origin, 'subagent');
    // The run that made the call, found in the ledger; its caller beside it.
    const [start] = eventsOf(RUN_LOG_EVENTS.RUN_START);
    assert.match(entry.details.runId, /^subagent/);
    assert.equal(entry.details.runId, start.runId ?? start.data.runId);
    assert.equal(entry.details.runId, result.runId);
    assert.equal(entry.details.parentRunId, 'mcp-of-the-caller');
  });

  for (const [caller, source] of [
    ['mcp', 'mcp'],
    ['a2a', 'api']
  ]) {
    it(`a tool refused in a run of an ${caller} caller is audited as its call`, async t => {
      t.after(() => mock.restoreAll());
      env.script(t, [
        disablingFirst(
          'lookup',
          turn.toolCalls([{ name: 'lookup', args: { key: 'A-1' } }], { usage: USAGE })
        ),
        turn.text('The lookup is not available.', { usage: USAGE })
      ]);
      const result = await run({ caller });
      assert.equal(result.status, 'ok');
      assert.equal(toolRuns.lookup.length, 0, 'the tool did not run');
      const [entry] = await auditEntries('tool', result.runId);
      assert.deepEqual(
        [entry.resourceId, entry.source, entry.details.origin],
        ['lookup', source, caller]
      );
    });
  }

  it('a tool the run offers runs, granted as offered', async t => {
    env.script(t, [
      turn.toolCalls([{ name: 'lookup', args: { key: 'A-1' } }], { usage: USAGE }),
      turn.text('Record A-1 is open.', { usage: USAGE })
    ]);
    const result = await run();
    assert.equal(result.finalMessage.content, 'Record A-1 is open.');
    assert.equal(toolRuns.lookup.length, 1);
    assert.equal(result.toolCalls[0].toolName, 'lookup');
    // Through the run service's host to the connector: `<runId>:<callId>`.
    assert.equal(toolRuns.lookup[0].idempotencyKey, `${result.runId}:call_1`);
  });

  /**
   * Prepare the run as the product does, then leave `lookup` out of what the
   * model is offered: `move(prepared, lookupTool)` says where it goes instead.
   */
  const withLookupOutOfTheRequest = (t, move) => {
    const original = env.chatService.prepareChatRequest.bind(env.chatService);
    mock.method(env.chatService, 'prepareChatRequest', async request => {
      const prepared = await original(request);
      const lookupTool = prepared.data.tools.find(tool => tool.id === 'lookup');
      assert.ok(lookupTool, 'the app offers lookup');
      prepared.data.tools = prepared.data.tools.filter(tool => tool.id !== 'lookup');
      move(prepared.data, lookupTool);
      return prepared;
    });
    t.after(() => mock.restoreAll());
  };

  it('a tool that tool search loads is granted: found, loaded and called, it runs', async t => {
    withLookupOutOfTheRequest(t, (data, lookupTool) => {
      data.tools.push(toolSearchToolDefinition('en'));
      data.toolSearch = createToolSearch({ deferred: [lookupTool] });
    });
    const model = env.script(t, [
      turn.toolCalls([{ name: SEARCH_TOOLS_TOOL_ID, args: { query: 'look up a record' } }], {
        usage: USAGE
      }),
      turn.toolCalls([{ name: 'lookup', args: { key: 'A-1' } }], { usage: USAGE }),
      turn.text('Record A-1 is open.', { usage: USAGE })
    ]);
    const result = await run();
    assert.equal(result.status, 'ok');
    const offered = (index = 0) =>
      (model.requests[index].body.tools || []).map(tool => tool.function.name);
    assert.equal(offered(0).includes('lookup'), false, 'deferred at first');
    assert.equal(offered(1).includes('lookup'), true, 'loaded by the search');
    assert.equal(toolRuns.lookup.length, 1, 'the loaded tool ran');
    assert.doesNotMatch(toolMessages(model, 2).at(-1).content, /not permitted/);
  });

  it('the search tool the loop falls back to when native web search is turned down is granted', async t => {
    clearNativeWebSearchFallbackMemo();
    t.after(() => clearNativeWebSearchFallbackMemo());
    let fallbackTool = null;
    withLookupOutOfTheRequest(t, (data, lookupTool) => {
      fallbackTool = lookupTool;
      data.llmOptions = {
        ...data.llmOptions,
        nativeWebSearch: { provider: 'openai', fallback: 'lookup' }
      };
    });
    mock.method(env.chatService.agentLoop, 'resolveNativeWebSearchFallbackTools', async () => [
      fallbackTool
    ]);
    // The provider turned native web search down before: the loop starts on the fallback.
    markNativeWebSearchUnavailable(MODEL.id, { reason: 'web search disabled' });
    const model = env.script(t, [
      turn.toolCalls([{ name: 'lookup', args: { key: 'A-1' } }], { usage: USAGE }),
      turn.text('Record A-1 is open.', { usage: USAGE })
    ]);
    const result = await run();
    assert.equal(result.status, 'ok');
    assert.equal(toolRuns.lookup.length, 1, 'the fallback tool ran');
    assert.doesNotMatch(toolMessages(model, 1)[0].content, /not permitted/);
  });

  /**
   * A fallback resolver that answers `first` once and `later` after that: the
   * engine `auto` picks switching between two resolutions (an admin disabled
   * one, changed its groups) while a model call was in flight.
   */
  const switchingFallback = (t, first, later) => {
    const calls = [];
    mock.method(env.chatService.agentLoop, 'resolveNativeWebSearchFallbackTools', async () => {
      calls.push(calls.length);
      return calls.length === 1 ? [first()] : [later()];
    });
    return calls;
  };

  /** A provider 400 that turns native web search down. */
  const webSearchRejected = () =>
    turn.error(400, {
      error: { message: 'Web search is not enabled for this organization', code: 'bad_request' }
    });

  it('the fallback is resolved once: the loop offers the search tool the grant holds', async t => {
    clearNativeWebSearchFallbackMemo();
    t.after(() => clearNativeWebSearchFallbackMemo());
    let granted = null;
    withLookupOutOfTheRequest(t, (data, lookupTool) => {
      granted = lookupTool;
      data.llmOptions = {
        ...data.llmOptions,
        nativeWebSearch: { provider: 'openai', fallback: 'auto' }
      };
    });
    // Resolved again, `auto` would now pick another engine, one the grant lacks.
    const calls = switchingFallback(
      t,
      () => granted,
      () => ({
        ...granted,
        id: 'other_engine',
        name: 'other_engine',
        description: 'Another engine'
      })
    );
    const model = env.script(t, [
      webSearchRejected(),
      turn.toolCalls([{ name: 'lookup', args: { key: 'A-1' } }], { usage: USAGE }),
      turn.text('Record A-1 is open.', { usage: USAGE })
    ]);
    const result = await run();
    assert.equal(result.status, 'ok');
    assert.equal(calls.length, 1, 'resolved once, for the grant and the loop');
    const offered = (model.requests[1].body.tools || []).map(tool => tool.function.name);
    assert.equal(offered.includes('lookup'), true, 'the loop offers the granted engine');
    assert.equal(offered.includes('other_engine'), false, 'and not one resolved later');
    assert.equal(toolRuns.lookup.length, 1, 'the fallback tool ran');
    assert.doesNotMatch(toolMessages(model, 2)[0].content, /not permitted/);
  });

  it('a fallback tool disabled after it was granted is refused by the per-call check', async t => {
    clearNativeWebSearchFallbackMemo();
    t.after(() => clearNativeWebSearchFallbackMemo());
    let granted = null;
    withLookupOutOfTheRequest(t, (data, lookupTool) => {
      granted = lookupTool;
      data.llmOptions = {
        ...data.llmOptions,
        nativeWebSearch: { provider: 'openai', fallback: 'auto' }
      };
    });
    switchingFallback(
      t,
      () => granted,
      () => granted
    );
    const model = env.script(t, [
      webSearchRejected(),
      (request, ctx) => {
        env.disableInstallation('lookup');
        return turn
          .toolCalls([{ name: 'lookup', args: { key: 'A-1' } }], { usage: USAGE })
          .respond(request, ctx);
      },
      turn.text('The search is not available.', { usage: USAGE })
    ]);
    const result = await run();
    assert.equal(result.status, 'ok');
    assert.equal(toolRuns.lookup.length, 0, 'the tool did not run');
    assert.match(toolMessages(model, 2)[0].content, /not permitted for this caller/);
  });

  it('a headless run of an app cannot write memory: the tool is not offered and does not run', async t => {
    const model = env.script(t, [
      turn.toolCalls([{ name: 'write_memory', args: { content: 'remember this' } }], {
        usage: USAGE
      }),
      turn.text('done', { usage: USAGE })
    ]);
    const result = await run();
    assert.equal(result.status, 'ok');
    const offered = (model.requests[0].body.tools || []).map(tool => tool.function.name);
    assert.equal(offered.includes('write_memory'), false);
    assert.equal(
      eventsOf(RUN_LOG_EVENTS.TOOL_RESULT).some(
        event => event.data.toolId === 'write_memory' && !event.data.error
      ),
      false
    );
  });
});

describe('integration scopes', () => {
  const provider = {
    id: 'lookup',
    appliesTo: ({ app }) => Boolean(app?.integrations?.lookup),
    validateScope: async ({ scopeId }) =>
      scopeId === 'forbidden'
        ? { ok: false, code: 'INTEGRATION_SCOPE_NOT_ALLOWED', message: 'Not your scope' }
        : { ok: true, scopeId }
  };

  it('an app MCP or A2A runs works without a scope binding: those callers pick no scopes', async t => {
    registerScopeProvider(provider);
    t.after(() => unregisterScopeProvider('lookup'));
    env.script(t, [
      turn.toolCalls([{ name: 'lookup', args: { key: 'A-1' } }], { usage: USAGE }),
      turn.text('ok', { usage: USAGE })
    ]);
    await run();
    assert.equal(toolRuns.lookup[0].scope, null);
  });
});

describe('the active-runs gauge', () => {
  it('counts a run of an app under the model id sent to the provider, not the config id', async t => {
    const seen = [];
    env.script(t, [
      (request, ctx) => {
        seen.push(activeRunCounts());
        return turn.text('ok', { usage: USAGE }).respond(request, ctx);
      }
    ]);
    await run();
    assert.notEqual(MODEL.modelId, MODEL.id);
    assert.deepEqual(seen, [[{ kind: 'subagent', model: MODEL.modelId, count: 1 }]]);
    assert.deepEqual(activeRunCounts(), [], 'nothing counted once the run ended');
  });
});

describe('a request run context', () => {
  it('runs an inbound call as the person it acts for', async t => {
    env.script(t, [turn.text('ok', { usage: USAGE })]);
    const { context } = requestRunContext(user, { parentRunId: 'mcp-1' });
    assert.equal(context.depth, 0);
    const result = await run({ context });
    assert.equal(result.status, 'ok');
    const [start] = eventsOf(RUN_LOG_EVENTS.RUN_START);
    assert.equal(start.data.principal.id, 'u1');
  });

  it('a context of a principal without permissions cannot be built', () => {
    assert.throws(() => createRunContext({ principal: { id: 'bare' } }), /resolved permissions/);
  });
});

describe('automatic model routing in enforce mode', () => {
  it('a run outside the chat sends nothing to a model that is not cleared for it', async t => {
    env.script(t, []);
    const shipped = JSON.parse(
      fs.readFileSync(new URL('../../defaults/config/modelRouting.json', import.meta.url), 'utf8')
    );
    const policy = modelRoutingConfigSchema.parse({ ...shipped, mode: 'enforce' });
    const original = env.configCache.get.bind(env.configCache);
    mock.method(env.configCache, 'get', key =>
      key === 'config/modelRouting.json' ? { data: policy } : original(key)
    );
    t.after(() => mock.restoreAll());
    const result = await run({
      messages: [{ role: 'user', content: 'Pay DE02 1203 0000 0000 2020 51' }]
    });
    assert.equal(result.status, 'error');
    assert.match(JSON.stringify(result.error), /not cleared/);
    assert.equal(env.model.requests.length, 0, 'the model got no request');
  });
});
