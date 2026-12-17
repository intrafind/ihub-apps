// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The MCP gateway and the A2A endpoint on the run service: nothing of the
 * gateway, the run service, the tool runner or the agent loop is replaced, only
 * the model is scripted (`helpers/appRunEnv.js`).
 *
 * - an app called through `tools/call` or `message/send` runs on the run
 *   service, as the caller, and answers;
 * - nobody can answer there: a call that needs approval is denied, never pending;
 * - a tool the caller may no longer use is refused by the tool runner and
 *   audited (the MCP grant re-check moved there): through `tools/call` of an
 *   integration, and inside an app an A2A task runs;
 * - a caller without resolved permissions, or one who may not open the app, is refused
 *   and audited, before the run service as well as in it;
 * - a client that cancels a `tools/call` aborts the app run it started;
 * - a run for an MCP or A2A client is that client's turn (`ihub.turns`, surface
 *   `api`); an app run as another app's tool records no turn of its own.
 *
 * Run: node --test server/tests/run/gatewayRuns.test.js
 */
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
// The environment first: it isolates the contents directory before the server loads.
import {
  FILE_TOOL,
  offerFileTool,
  PNG_B64,
  REPORT_PDF,
  startAppRunEnv,
  toolRuns,
  USAGE
} from '../helpers/appRunEnv.js';
import { turn } from '../helpers/scriptedModel.js';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { buildMcpServer } from '../../services/mcp/McpServerService.js';
import { dispatchA2A } from '../../services/mcp/a2aHandler.js';
import { getA2aTaskStore } from '../../services/mcp/a2aTaskStore.js';
import { invokeApp } from '../../services/mcp/appInvoker.js';
import { MCP_SCOPES } from '../../services/mcp/scopes.js';
import { toolRunner } from '../../services/run/ToolRunner.js';
import { appRunSpec, RUN_REFUSAL_CODES, runService } from '../../services/run/RunService.js';
import { HeadlessHost } from '../../services/run/hosts/HeadlessHost.js';
import { requestRunContext } from '../../services/run/principalResolver.js';
import { initializeMetrics } from '../../telemetry/metrics.js';
import { queryAuditLog } from '../../services/AuditLogService.js';
import { APPROVAL_ERROR_CODES } from '../../../shared/toolApproval.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';

let env;

before(async () => {
  env = await startAppRunEnv({
    platform: {
      mcpServer: {
        enabled: true,
        expose: { tools: true, apps: true, workflows: false, resources: false }
      }
    }
  });
});

after(async () => {
  await env?.stop();
});

beforeEach(() => env.reset());

const eventsOf = type => env.ledger.filter(event => event.type === type);

/** A signed-in caller of these groups whose token carries these scopes. */
const caller = (groups, scopes) => ({
  ...env.user('u-caller', groups),
  authMode: 'oauth_authorization_code',
  scopes
});

const ALL_SCOPES = [MCP_SCOPES.APPS_INVOKE, MCP_SCOPES.TOOLS_READ, MCP_SCOPES.TOOLS_CALL];

/** Connect an MCP client to the server iHub builds for the caller, run `fn`, close both ends. */
async function withMcpClient(user, fn, { elicitation = false } = {}) {
  const server = await buildMcpServer({ user, platform: env.configCache.getPlatform() });
  const client = new Client(
    { name: 'test-client', version: '1.0.0' },
    elicitation ? { capabilities: { elicitation: { form: {} } } } : {}
  );
  const asked = [];
  if (elicitation) {
    client.setRequestHandler('elicitation/create', async request => {
      asked.push(request.params);
      return { action: 'accept', content: { approve: true } };
    });
  }
  user.askedForApproval = asked;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    return await fn(client);
  } finally {
    await Promise.allSettled([client.close(), server.close()]);
  }
}

/** A model turn that disables an installation before it answers. */
const disablingFirst = (instanceId, inner) => (request, ctx) => {
  disable(instanceId);
  return inner.respond(request, ctx);
};

function disable(instanceId) {
  env.disableInstallation(instanceId);
}

async function auditEntries(resource, since) {
  const { entries } = await queryAuditLog({ resource, result: 'failure', limit: 50 });
  return entries.filter(entry => entry.ts >= since);
}

const byId = (a, b) => (a < b ? -1 : Number(a > b));

const textOf = result => result.content.find(part => part.type === 'text')?.text;

/** Keep what `ihub.security.events` counts from here on. */
function countSecurityEvents() {
  const events = [];
  const instrument = name => ({
    add: (value, labels) => {
      if (name === 'ihub.security.events') events.push(labels);
    },
    record: () => {}
  });
  initializeMetrics({
    getMeter: () => ({
      createHistogram: instrument,
      createCounter: instrument,
      createUpDownCounter: instrument,
      createObservableGauge: () => ({ addCallback: () => {} })
    })
  });
  return events;
}

describe('MCP tools/call of an app', () => {
  it('runs the app on the run service as the caller and returns its answer', async t => {
    env.script(t, [turn.text('Record A-1 is open.', { usage: USAGE })]);
    const result = await withMcpClient(caller(['everything'], ALL_SCOPES), client =>
      client.callTool({ name: 'app__specialist', arguments: { message: 'Look up A-1.' } })
    );
    assert.equal(result.isError, undefined);
    assert.equal(textOf(result), 'Record A-1 is open.');
    const [start] = eventsOf(RUN_LOG_EVENTS.RUN_START);
    assert.equal(start.data.kind, 'subagent');
    assert.equal(start.data.principal.id, 'u-caller');
    assert.equal(start.data.refs.appId, 'specialist');
  });

  it('a tool that needs approval inside the app is denied, never pending', async t => {
    const model = env.script(t, [
      turn.toolCalls([{ name: 'dangerous', args: { key: 'A-1' } }], { usage: USAGE }),
      turn.text('I could not close it.', { usage: USAGE })
    ]);
    const result = await withMcpClient(caller(['everything'], ALL_SCOPES), client =>
      client.callTool({ name: 'app__specialist', arguments: { message: 'Close A-1.' } })
    );
    assert.equal(textOf(result), 'I could not close it.');
    assert.equal(toolRuns.dangerous.length, 0);
    const denied = model.requests[1].body.messages.find(message => message.role === 'tool');
    assert.equal(JSON.parse(denied.content).code, APPROVAL_ERROR_CODES.APPROVAL_REQUIRED_NO_USER);
    assert.equal(eventsOf(RUN_LOG_EVENTS.INTERACTION_RAISED).length, 0);
  });
});

describe('MCP tools/call of an app with sub-agents on', () => {
  it('offers the app no delegate tool: the run has a chat id but no chat to report to', async t => {
    const features = env.configCache.getFeatures();
    const before = features.subAgents;
    features.subAgents = true;
    t.after(() => {
      features.subAgents = before;
    });
    const model = env.script(t, [turn.text('Record A-1 is open.', { usage: USAGE })]);
    const result = await withMcpClient(caller(['everything'], ALL_SCOPES), client =>
      client.callTool({ name: 'app__specialist', arguments: { message: 'Look up A-1.' } })
    );
    assert.equal(textOf(result), 'Record A-1 is open.');
    const offered = (model.requests[0].body.tools || []).map(tool => tool.function.name);
    assert.ok(offered.length > 0, 'the app is offered its own tools');
    assert.ok(!offered.includes('delegate'));
  });
});

describe('MCP tools/call of an app the client cancels', () => {
  it('cancelling the call aborts the app run it started (#3926)', async t => {
    const controller = new AbortController();
    env.script(t, [
      (request, ctx) => {
        controller.abort();
        return turn.hang().respond(request, ctx);
      }
    ]);
    const runs = [];
    const original = runService.run.bind(runService);
    mock.method(runService, 'run', (...args) => {
      const running = original(...args);
      runs.push(running);
      return running;
    });
    t.after(() => mock.restoreAll());
    await assert.rejects(
      withMcpClient(caller(['everything'], ALL_SCOPES), client =>
        client.callTool(
          { name: 'app__specialist', arguments: { message: 'Look up A-1.' } },
          { signal: controller.signal }
        )
      )
    );
    assert.equal(runs.length, 1);
    const result = await runs[0];
    assert.equal(result.status, 'error');
    assert.match(result.error.message, /aborted/i);
  });
});

describe('a refused app call over MCP is audited', () => {
  it('a caller who lost the app between listing and calling', async t => {
    env.script(t, []);
    const since = new Date().toISOString();
    const user = caller(['everything'], ALL_SCOPES);
    const result = await withMcpClient(user, async client => {
      const { tools } = await client.listTools();
      assert.ok(tools.some(tool => tool.name === 'app__specialist'));
      user.permissions = { ...user.permissions, apps: new Set() };
      return client.callTool({ name: 'app__specialist', arguments: { message: 'hi' } });
    });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), 'access_denied: app not permitted for this caller');
    const [entry] = await auditEntries('app', since);
    assert.deepEqual(
      [entry.resourceId, entry.source, entry.actor.id, entry.details.code],
      ['specialist', 'mcp', 'u-caller', RUN_REFUSAL_CODES.APP_NOT_PERMITTED]
    );
  });
});

describe('MCP tools/call of an integration', () => {
  it('runs a granted tool through the tool runner, with the call abort signal', async t => {
    env.script(t, []);
    const seen = [];
    const original = toolRunner.runTool;
    toolRunner.runTool = async (toolId, params, options) => {
      seen.push({ toolId, user: params.user?.id, signal: options.signal });
      return { found: params.key };
    };
    t.after(() => {
      toolRunner.runTool = original;
    });
    const result = await withMcpClient(caller(['everything'], ALL_SCOPES), client =>
      client.callTool({ name: 'lookup', arguments: { key: 'A-1' } })
    );
    assert.equal(result.isError, undefined);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].user, 'u-caller');
    // The request's own signal: a client that cancels the call cancels the tool (#3926).
    assert.ok(seen[0].signal instanceof AbortSignal);
  });

  it('a tool without parameters gets the call abort signal too, and no request fields as arguments', async t => {
    env.script(t, []);
    const seen = [];
    const original = toolRunner.runTool;
    toolRunner.runTool = async (toolId, params, options) => {
      seen.push({ toolId, params, signal: options.signal });
      return { ok: true };
    };
    t.after(() => {
      toolRunner.runTool = original;
    });
    const result = await withMcpClient(caller(['everything'], ALL_SCOPES), async client => {
      const { tools } = await client.listTools();
      // `secret` declares no parameters: it is still listed with an object schema.
      const schema = tools.find(tool => tool.name === 'secret')?.inputSchema;
      assert.deepEqual([schema?.type, schema?.properties], ['object', {}]);
      return client.callTool({ name: 'secret', arguments: {} });
    });
    assert.equal(result.isError, undefined);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].toolId, 'secret');
    assert.ok(seen[0].signal instanceof AbortSignal);
    // The handler got the arguments, not the SDK's request context.
    for (const key of ['requestId', 'sessionId', 'mcpReq', 'signal']) {
      assert.equal(key in seen[0].params, false, key);
    }
  });

  it('a tool whose installation was disabled after the listing is refused and audited', async t => {
    env.script(t, []);
    t.after(() => mock.restoreAll());
    const since = new Date().toISOString();
    const result = await withMcpClient(caller(['everything'], ALL_SCOPES), async client => {
      const { tools } = await client.listTools();
      assert.ok(tools.some(tool => tool.name === 'lookup'));
      disable('lookup');
      return client.callTool({ name: 'lookup', arguments: { key: 'A-1' } });
    });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), 'access_denied: tool not permitted for this caller');
    assert.equal(toolRuns.lookup.length, 0);
    const [entry] = await auditEntries('tool', since);
    assert.deepEqual(
      [entry.resourceId, entry.source, entry.actor.id, entry.details.origin],
      ['lookup', 'mcp', 'u-caller', 'mcp']
    );
  });

  for (const elicitation of [false, true]) {
    it(`a gated tool whose installation was disabled after the listing is refused before approval (client ${elicitation ? 'can' : 'cannot'} ask)`, async t => {
      env.script(t, []);
      t.after(() => mock.restoreAll());
      const since = new Date().toISOString();
      const events = countSecurityEvents();
      const user = caller(['everything'], ALL_SCOPES);
      const result = await withMcpClient(
        user,
        async client => {
          const { tools } = await client.listTools();
          assert.ok(tools.some(tool => tool.name === 'dangerous'));
          disable('dangerous');
          return client.callTool({ name: 'dangerous', arguments: { key: 'A-1' } });
        },
        { elicitation }
      );
      assert.equal(result.isError, true);
      assert.equal(textOf(result), 'access_denied: tool not permitted for this caller');
      // Nobody was asked to approve a call that may not run.
      assert.equal(result.resultType, undefined);
      assert.deepEqual(user.askedForApproval, []);
      assert.equal(toolRuns.dangerous.length, 0);
      const audited = await auditEntries('tool', since);
      assert.equal(audited.length, 1);
      assert.deepEqual(
        [audited[0].resourceId, audited[0].source, audited[0].details.code],
        ['dangerous', 'mcp', 'TOOL_NOT_GRANTED']
      );
      // Counted as a security event, with nothing of who or what on the label.
      assert.deepEqual(events, [{ 'security.event': 'access_refused' }]);
    });
  }

  it("a tool the caller's groups do not grant is not listed and cannot be called", async t => {
    env.script(t, []);
    const result = await withMcpClient(caller(['no-secret'], ALL_SCOPES), async client => {
      const { tools } = await client.listTools();
      assert.equal(
        tools.some(tool => tool.name === 'secret'),
        false
      );
      // MCP SDK v2 answers a call of a tool the server does not offer with a
      // protocol error; an error result is a refusal as well.
      return client.callTool({ name: 'secret', arguments: {} }).catch(error => ({ error }));
    });
    assert.ok(result.error ? /not found/.test(result.error.message) : result.isError === true);
    assert.equal(toolRuns.secret.length, 0);
  });
});

describe('A2A message/send to an app skill', () => {
  const send = (user, text) =>
    dispatchA2A(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'message/send',
        params: {
          message: {
            kind: 'message',
            role: 'user',
            messageId: 'm-1',
            parts: [{ kind: 'text', text }]
          },
          metadata: { skillId: 'app__specialist' }
        }
      },
      { user, platform: env.configCache.getPlatform(), baseUrl: 'https://ihub.example' }
    );

  it('runs the app on the run service; a tool it may no longer use is refused and audited', async t => {
    t.after(() => mock.restoreAll());
    const since = new Date().toISOString();
    env.script(t, [
      disablingFirst(
        'lookup',
        turn.toolCalls([{ name: 'lookup', args: { key: 'A-1' } }], { usage: USAGE })
      ),
      turn.text('The lookup is not available.', { usage: USAGE })
    ]);
    const response = await send(caller(['everything'], [MCP_SCOPES.APPS_INVOKE]), 'Look up A-1.');
    assert.equal(response.result.status.state, 'completed');
    assert.equal(toolRuns.lookup.length, 0);
    const [entry] = await auditEntries('tool', since);
    assert.deepEqual(
      [entry.resourceId, entry.actor.id, entry.source, entry.details.origin],
      ['lookup', 'u-caller', 'api', 'a2a']
    );
    const [start] = eventsOf(RUN_LOG_EVENTS.RUN_START);
    assert.equal(start.data.principal.id, 'u-caller');
  });

  it('a refused app task is audited as an A2A call', async t => {
    env.script(t, []);
    t.after(() => mock.restoreAll());
    const since = new Date().toISOString();
    const user = caller(['users'], [MCP_SCOPES.APPS_INVOKE]);
    // The caller loses the app after the task was accepted, before it runs.
    const store = getA2aTaskStore();
    const getContext = store.getContext.bind(store);
    mock.method(store, 'getContext', (...args) => {
      user.permissions = { ...user.permissions, apps: new Set() };
      return getContext(...args);
    });
    const callers = [];
    const run = runService.run.bind(runService);
    mock.method(runService, 'run', (spec, host) => {
      callers.push(spec.caller);
      return run(spec, host);
    });
    const response = await send(user, 'Look up A-1.');
    assert.equal(response.result.status.state, 'failed');
    assert.deepEqual(callers, ['a2a']);
    const [entry] = await auditEntries('app', since);
    assert.deepEqual(
      [entry.resourceId, entry.source, entry.details.origin, entry.details.code],
      ['specialist', 'api', 'a2a', RUN_REFUSAL_CODES.APP_NOT_PERMITTED]
    );
  });

  it("the files the app's tools produced come back as file artifacts", async t => {
    await offerFileTool(t);
    env.script(t, [
      turn.toolCalls([{ name: FILE_TOOL.id, args: {} }], { usage: USAGE }),
      turn.text('Here is the report.', { usage: USAGE })
    ]);
    const response = await send(caller(['everything'], [MCP_SCOPES.APPS_INVOKE]), 'Render it.');
    assert.equal(response.result.status.state, 'completed');
    const files = (response.result.artifacts || [])
      .flatMap(artifact => artifact.parts)
      .filter(part => part.kind === 'file')
      .map(part => part.file);
    const pdf = files.find(file => file.mimeType === 'application/pdf');
    const png = files.find(file => file.mimeType === 'image/png');
    assert.ok(pdf, 'the PDF is an artifact');
    assert.equal(pdf.bytes, REPORT_PDF.toString('base64'));
    assert.ok(png, 'the picture is an artifact');
    assert.equal(png.bytes, PNG_B64);
  });

  it('a tool that needs approval is denied, never pending', async t => {
    env.script(t, [
      turn.toolCalls([{ name: 'dangerous', args: { key: 'A-1' } }], { usage: USAGE }),
      turn.text('I could not do that.', { usage: USAGE })
    ]);
    const response = await send(caller(['everything'], [MCP_SCOPES.APPS_INVOKE]), 'Close A-1.');
    assert.equal(response.result.status.state, 'completed');
    assert.equal(toolRuns.dangerous.length, 0);
    assert.equal(eventsOf(RUN_LOG_EVENTS.INTERACTION_RAISED).length, 0);
  });
});

describe('a caller the run service refuses', () => {
  const invoke = user =>
    invokeApp({
      appId: 'specialist',
      messages: [{ role: 'user', content: 'hi' }],
      user,
      origin: 'mcp'
    });

  it('without resolved permissions: refused before anything runs, and audited', async t => {
    env.script(t, []);
    const since = new Date().toISOString();
    await assert.rejects(invoke({ id: 'bare', groups: ['everything'] }), error => {
      assert.equal(error.code, 'PRINCIPAL_UNRESOLVED');
      return true;
    });
    await assert.rejects(invoke(null), { code: 'PRINCIPAL_UNRESOLVED' });
    assert.equal(eventsOf(RUN_LOG_EVENTS.RUN_START).length, 0);
    const audited = await auditEntries('app', since);
    assert.equal(audited.length, 2);
    for (const entry of audited) {
      assert.equal(entry.details.code, 'PRINCIPAL_UNRESOLVED');
      assert.equal(entry.resourceId, 'specialist');
      assert.equal(entry.source, 'mcp');
    }
    assert.deepEqual(audited.map(entry => entry.actor.id).sort(byId), ['bare', 'unknown']);
  });

  it('who may not open the app: refused and audited', async t => {
    env.script(t, []);
    const since = new Date().toISOString();
    await assert.rejects(
      invokeApp({
        appId: 'restricted',
        messages: [{ role: 'user', content: 'hi' }],
        user: env.user('u-users', ['users']),
        origin: 'a2a'
      }),
      { code: RUN_REFUSAL_CODES.APP_NOT_PERMITTED }
    );
    const [entry] = await auditEntries('app', since);
    assert.deepEqual([entry.resourceId, entry.source], ['restricted', 'api']);
  });
});

describe('the turn metric of a run (#4008)', () => {
  /** Keep what `ihub.turns` counts from here on. */
  const countTurns = () => {
    const turns = [];
    const instrument = name => ({
      add: (value, labels) => {
        if (name === 'ihub.turns') turns.push(labels);
      },
      record: () => {}
    });
    initializeMetrics({
      getMeter: () => ({
        createHistogram: instrument,
        createCounter: instrument,
        createUpDownCounter: instrument,
        createObservableGauge: () => ({ addCallback: () => {} })
      })
    });
    return turns;
  };

  it("an app called by an MCP client is that client's turn, surface api", async t => {
    env.script(t, [turn.text('Done.', { usage: USAGE })]);
    const turns = countTurns();
    await invokeApp({
      appId: 'specialist',
      messages: [{ role: 'user', content: 'hi' }],
      user: caller(['everything'], ALL_SCOPES),
      origin: 'mcp'
    });
    assert.equal(turns.length, 1);
    assert.equal(turns[0]['ihub.surface'], 'api');
    assert.equal(turns[0]['ihub.turn.outcome'], 'ok');
    assert.equal(turns[0]['app.id'], 'specialist');
  });

  it("an app run as another app's tool records no turn of its own", async t => {
    env.script(t, [turn.text('Done.', { usage: USAGE })]);
    const turns = countTurns();
    const { context } = requestRunContext(env.user('u-caller', ['everything']), {});
    const result = await runService.run(
      appRunSpec({ context, appId: 'specialist', messages: [{ role: 'user', content: 'hi' }] }),
      new HeadlessHost()
    );
    assert.equal(result.status, 'ok');
    assert.deepEqual(turns, []);
  });
});
