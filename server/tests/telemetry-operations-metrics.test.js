// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The operations and product metrics of #4008 (P2): every label comes from a
 * closed set and is in the allow-list, a value outside the set becomes the
 * neutral one, and the signals are recorded where the work happens.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import http from 'node:http';
import { context } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  initializeMetrics,
  METRIC_LABEL_KEYS,
  recordAuthEvent,
  recordClusterBusTimeout,
  recordOutboundRequest,
  recordSecurityEvent,
  recordToolDuration,
  recordTurn,
  recordSiteCrawl,
  recordUserCleanup,
  recordRunJobEvent,
  recordRunJobSweep,
  recordChatEvent,
  recordNotification,
  recordNotificationSourceError,
  recordRunQueued,
  runsStuckForTests,
  setRunsStuck,
  setUnattendedPaused,
  recordWorkflowExecution,
  recordWorkflowNode,
  resetDependencyStatesForTests,
  SECURITY_EVENTS
} from '../telemetry/metrics.js';
import { clientChannelOf } from '../telemetry/channel.js';
import { securityEventOfAudit } from '../telemetry/securityEvents.js';
import { networkErrorClass } from '../telemetry/networkErrors.js';
import { volumesByMount } from '../telemetry/filesystemSampler.js';
import {
  endToolSpan,
  endTurnSpan,
  startToolSpan,
  startTurnSpan,
  turnOutcomeOf
} from '../telemetry/traces.js';
import { GenAIInstrumentation } from '../telemetry/GenAIInstrumentation.js';
import { httpFetch } from '../utils/httpConfig.js';

/** A fake meter that keeps every recording, by instrument name. */
function fakeMeter() {
  const recorded = {};
  const gauges = {};
  const instrument = name => {
    recorded[name] = [];
    const push = (value, labels) => recorded[name].push([value, labels || {}]);
    return { add: push, record: push };
  };
  const meter = {
    createHistogram: instrument,
    createCounter: instrument,
    createUpDownCounter: instrument,
    createObservableGauge: name => ({
      addCallback: cb => {
        gauges[name] = cb;
      }
    })
  };
  initializeMetrics({ getMeter: () => meter });
  return { recorded, gauges };
}

let fake;
beforeAll(() => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
});
afterAll(() => context.disable());
beforeEach(() => {
  fake = fakeMeter();
  resetDependencyStatesForTests();
});

const labelsOf = name => fake.recorded[name].map(([, labels]) => labels);
const allowed = new Set(METRIC_LABEL_KEYS);

describe('closed label sets', () => {
  test('a turn is recorded by surface, channel, outcome and app; strays become neutral', () => {
    recordTurn({ seconds: 2, outcome: 'ok', surface: 'chat', channel: 'office', appId: 'chat' });
    recordTurn({ seconds: 1, outcome: 'weird', surface: 'nope', channel: 'X-Header-Value' });
    expect(labelsOf('ihub.turns')).toEqual([
      {
        'ihub.surface': 'chat',
        'ihub.client.channel': 'office',
        'ihub.turn.outcome': 'ok',
        'app.id': 'chat'
      },
      { 'ihub.surface': 'system', 'ihub.client.channel': 'system', 'ihub.turn.outcome': 'error' }
    ]);
    expect(fake.recorded['ihub.turn.duration'].map(([value]) => value)).toEqual([2, 1]);
  });

  test('tool, workflow, auth, outbound and cluster-bus labels stay in their sets', () => {
    recordToolDuration({ seconds: 0.5, toolName: 'read_url', origin: 'web', outcome: 'results' });
    recordToolDuration({ seconds: 0.5, toolName: 'mcp', origin: 'somewhere', outcome: 'meh' });
    recordWorkflowExecution('completed', 10);
    recordWorkflowExecution('exploded', 1);
    recordWorkflowExecution('failed', 1, { startedBy: 'ada@example.com' });
    recordWorkflowNode('agent-step', 1, 'exploded');
    recordAuthEvent('saml-custom', 'something');
    recordOutboundRequest({ kind: 'ifinder', seconds: 0.2, status: 200 });
    recordOutboundRequest({ kind: 'nope', seconds: 0.2, errorType: 'tls', tls: true });
    recordClusterBusTimeout('gather');
    expect(labelsOf('ihub.tool.duration')).toEqual([
      { 'tool.name': 'read_url', 'tool.origin': 'web', 'tool.outcome': 'results' },
      { 'tool.name': 'mcp', 'tool.origin': 'none', 'tool.outcome': 'unknown' }
    ]);
    expect(labelsOf('ihub.workflow.executions')).toEqual([
      { 'ihub.workflow.outcome': 'completed' },
      { 'ihub.workflow.outcome': 'other' },
      { 'ihub.workflow.outcome': 'failed', 'ihub.workflow.started_by': 'other' }
    ]);
    expect(labelsOf('ihub.workflow.node.duration')).toEqual([
      { 'ihub.workflow.node.type': 'agent-step', 'ihub.workflow.outcome': 'error' }
    ]);
    expect(labelsOf('ihub.auth.events')).toEqual([
      { 'auth.provider': 'other', 'auth.event': 'other' }
    ]);
    expect(labelsOf('ihub.outbound.request.duration')).toEqual([
      { 'ihub.dependency.kind': 'ifinder' },
      { 'ihub.dependency.kind': 'other', 'error.type': 'tls' }
    ]);
    expect(labelsOf('ihub.outbound.tls.errors')).toEqual([
      { 'ihub.dependency.kind': 'other', 'error.type': 'tls' }
    ]);
    expect(labelsOf('ihub.clusterbus.timeouts')).toEqual([{ 'clusterbus.operation': 'gather' }]);
  });

  test('a user cleanup is recorded by outcome and trigger only, never by user or step', () => {
    recordUserCleanup({ outcome: 'completed', trigger: 'delete', seconds: 3 });
    recordUserCleanup({ outcome: 'failed', trigger: 'retry', seconds: 1 });
    recordUserCleanup({ outcome: 'skipped', trigger: 'retry' });
    recordUserCleanup({ outcome: 'alice', trigger: 'chats' });
    expect(labelsOf('ihub.user_cleanup.runs')).toEqual([
      { 'ihub.user_cleanup.outcome': 'completed', 'ihub.user_cleanup.trigger': 'delete' },
      { 'ihub.user_cleanup.outcome': 'failed', 'ihub.user_cleanup.trigger': 'retry' },
      { 'ihub.user_cleanup.outcome': 'skipped', 'ihub.user_cleanup.trigger': 'retry' },
      { 'ihub.user_cleanup.outcome': 'other', 'ihub.user_cleanup.trigger': 'other' }
    ]);
    expect(fake.recorded['ihub.user_cleanup.duration'].map(([value]) => value)).toEqual([3, 1]);
    for (const labels of labelsOf('ihub.user_cleanup.runs')) {
      for (const key of Object.keys(labels)) expect(allowed).toContain(key);
    }
  });

  test('a website search is counted by outcome and whether it continued one, never by its address', () => {
    recordSiteCrawl('complete');
    recordSiteCrawl('stopped_early', { continued: true });
    recordSiteCrawl('https://example.com/');
    expect(labelsOf('ihub.projects.site_crawls')).toEqual([
      { 'crawl.outcome': 'complete', 'crawl.continued': 'false' },
      { 'crawl.outcome': 'stopped_early', 'crawl.continued': 'true' },
      { 'crawl.outcome': 'error', 'crawl.continued': 'false' }
    ]);
    for (const labels of labelsOf('ihub.projects.site_crawls')) {
      for (const key of Object.keys(labels)) expect(allowed).toContain(key);
    }
  });

  test('the run executor records events by a closed set and the kind of run, never a run or user', () => {
    recordRunJobEvent('admitted', 'scheduled');
    recordRunJobEvent('interrupted', 'scheduled');
    recordRunJobEvent('done', 'chat');
    recordRunJobEvent('claimed', 'workflow');
    recordRunJobEvent('st-1.r2', 'ada');
    recordRunJobSweep('ok', 0.2);
    recordRunJobSweep('alice', 0.1);
    expect(labelsOf('ihub.run_job.events')).toEqual([
      { 'ihub.run_job.event': 'admitted', 'run.kind': 'scheduled' },
      { 'ihub.run_job.event': 'interrupted', 'run.kind': 'scheduled' },
      { 'ihub.run_job.event': 'done', 'run.kind': 'chat' },
      { 'ihub.run_job.event': 'claimed', 'run.kind': 'workflow' },
      { 'ihub.run_job.event': 'other', 'run.kind': 'other' }
    ]);
    expect(labelsOf('ihub.run_job.sweep.duration')).toEqual([
      { 'ihub.run_job.sweep.outcome': 'ok' },
      { 'ihub.run_job.sweep.outcome': 'other' }
    ]);
    for (const name of ['ihub.run_job.events', 'ihub.run_job.sweep.duration']) {
      for (const labels of labelsOf(name)) {
        for (const key of Object.keys(labels)) expect(allowed).toContain(key);
      }
    }
  });

  test('the events of a chat are counted by type and outcome from closed sets, never a chat or user', () => {
    recordChatEvent('steer', 'created');
    recordChatEvent('steer', 'apply');
    recordChatEvent('delegate.report', 'lost');
    recordChatEvent(null, 'integrity');
    recordChatEvent('chat-123', 'ada');
    expect(labelsOf('ihub.chat_events')).toEqual([
      { 'ihub.chat_event.type': 'steer', 'ihub.chat_event.outcome': 'created' },
      { 'ihub.chat_event.type': 'steer', 'ihub.chat_event.outcome': 'apply' },
      { 'ihub.chat_event.type': 'delegate.report', 'ihub.chat_event.outcome': 'lost' },
      { 'ihub.chat_event.type': 'other', 'ihub.chat_event.outcome': 'integrity' },
      { 'ihub.chat_event.type': 'other', 'ihub.chat_event.outcome': 'other' }
    ]);
    for (const labels of labelsOf('ihub.chat_events')) {
      for (const key of Object.keys(labels)) expect(allowed).toContain(key);
    }
  });

  test('notifications are counted by kind and outcome from closed sets, never a person or a title', () => {
    recordNotification('run.finished', 'created');
    recordNotification('run.failed', 'duplicate');
    recordNotification('chat.answered', 'muted');
    recordNotification('Kündigung Müller', 'ada');
    expect(labelsOf('ihub.notifications')).toEqual([
      { 'ihub.notification.kind': 'run.finished', 'ihub.notification.outcome': 'created' },
      { 'ihub.notification.kind': 'run.failed', 'ihub.notification.outcome': 'duplicate' },
      { 'ihub.notification.kind': 'chat.answered', 'ihub.notification.outcome': 'muted' },
      { 'ihub.notification.kind': 'other', 'ihub.notification.outcome': 'other' }
    ]);
    for (const labels of labelsOf('ihub.notifications')) {
      for (const key of Object.keys(labels)) expect(allowed).toContain(key);
    }
  });

  test('failed reads of another system are counted by source and reason, never a host or a person', () => {
    recordNotificationSourceError('ifinder', 'timeout');
    recordNotificationSourceError('ifinder', 'unauthorized');
    recordNotificationSourceError('https://if.example.com', 'ada@example.com');
    expect(labelsOf('ihub.notifications.source.errors')).toEqual([
      { 'ihub.notification.source': 'ifinder', 'ihub.notification.reason': 'timeout' },
      { 'ihub.notification.source': 'ifinder', 'ihub.notification.reason': 'unauthorized' },
      { 'ihub.notification.source': 'other', 'ihub.notification.reason': 'other' }
    ]);
    for (const labels of labelsOf('ihub.notifications.source.errors')) {
      for (const key of Object.keys(labels)) expect(allowed).toContain(key);
    }
  });

  test('the pause of unattended runs: the parked event and the paused gauge', () => {
    recordRunJobEvent('parked', 'scheduled');
    expect(labelsOf('ihub.run_job.events')).toEqual([
      { 'ihub.run_job.event': 'parked', 'run.kind': 'scheduled' }
    ]);
    const observed = [];
    const read = () =>
      fake.gauges['ihub.run_job.unattended_paused']({
        observe: (value, labels) => observed.push([value, labels])
      });
    setUnattendedPaused(true);
    read();
    setUnattendedPaused('yes');
    read();
    setUnattendedPaused(false);
    read();
    expect(observed).toEqual([
      [1, undefined],
      [0, undefined],
      [0, undefined]
    ]);
  });

  test('takeover signals: lease_lost, taken_over and stale_call events, the queue wait, the stuck gauge', () => {
    recordRunJobEvent('taken_over', 'chat');
    recordRunJobEvent('lease_lost', 'chat');
    recordRunJobEvent('stale_call', 'scheduled');
    recordRunQueued('chat', 1.5);
    recordRunQueued('st-1.r2', 2);
    recordRunQueued('chat', -1);
    recordRunQueued('chat', Number.NaN);
    expect(labelsOf('ihub.run_job.events')).toEqual([
      { 'ihub.run_job.event': 'taken_over', 'run.kind': 'chat' },
      { 'ihub.run_job.event': 'lease_lost', 'run.kind': 'chat' },
      { 'ihub.run_job.event': 'stale_call', 'run.kind': 'scheduled' }
    ]);
    // Seconds, by the kind of run only; a negative or missing wait is not recorded.
    expect(fake.recorded['ihub.run_job.queued.duration']).toEqual([
      [1.5, { 'run.kind': 'chat' }],
      [2, { 'run.kind': 'other' }]
    ]);
    for (const labels of labelsOf('ihub.run_job.queued.duration')) {
      for (const key of Object.keys(labels)) expect(allowed).toContain(key);
    }
    const observed = [];
    setRunsStuck(3);
    fake.gauges['ihub.run_job.stuck']({
      observe: (value, labels) => observed.push([value, labels])
    });
    setRunsStuck(-2);
    fake.gauges['ihub.run_job.stuck']({
      observe: (value, labels) => observed.push([value, labels])
    });
    expect(observed).toEqual([
      [3, undefined],
      [0, undefined]
    ]);
    expect(runsStuckForTests()).toBe(0);
  });

  test('every label key any of these instruments uses is in the allow-list', () => {
    recordTurn({ seconds: 1, outcome: 'ok', surface: 'api', channel: 'mcp', appId: 'x' });
    recordToolDuration({ seconds: 1, toolName: 'x', origin: 'web', outcome: 'empty' });
    recordWorkflowExecution('paused', 1);
    recordOutboundRequest({ kind: 'llm', seconds: 1, status: 503 });
    recordSecurityEvent('login_failure');
    for (const recordings of Object.values(fake.recorded)) {
      for (const [, labels] of recordings) {
        for (const key of Object.keys(labels)) expect(allowed).toContain(key);
      }
    }
  });

  test('a security event outside the set is not counted', () => {
    recordSecurityEvent('login_failure');
    recordSecurityEvent('anything else');
    expect(labelsOf('ihub.security.events')).toEqual([{ 'security.event': 'login_failure' }]);
  });

  test('ihub.dependency.up reports the last outcome per dependency kind', () => {
    recordOutboundRequest({ kind: 'llm', seconds: 1, status: 200 });
    recordOutboundRequest({ kind: 'idp', seconds: 1, status: 503 });
    const observed = [];
    fake.gauges['ihub.dependency.up']({
      observe: (value, labels) => observed.push([value, labels])
    });
    expect(observed).toEqual([
      [1, { 'ihub.dependency.kind': 'llm' }],
      [0, { 'ihub.dependency.kind': 'idp' }]
    ]);
  });
});

describe('turn outcome', () => {
  test.each([
    [{ status: 'completed', content: 'Hello' }, 'ok'],
    [{ status: 'completed', content: '  ' }, 'empty'],
    [{ status: 'paused', pendingInteraction: {} }, 'ok'],
    [{ status: 'aborted' }, 'aborted'],
    [{ status: 'error', errorInfo: { code: 'QUOTA_EXCEEDED' } }, 'quota'],
    [{ status: 'error', errorInfo: { code: 'RATE_LIMITED' } }, 'rate_limited'],
    [{ status: 'error', errorInfo: { code: 'NETWORK' } }, 'error']
  ])('%j → %s', (result, outcome) => {
    expect(turnOutcomeOf(result)).toBe(outcome);
  });

  test('a turn that answered after a failed tool call is tool_degraded', async () => {
    const turn = startTurnSpan({ appId: 'chat', surface: 'chat', channel: 'web' });
    await turn.run(async () => {
      const tool = startToolSpan({ toolDef: { id: 'read_url' }, toolId: 'read_url' });
      endToolSpan(tool, { outcome: 'error', failed: true });
      tool.end();
    });
    endTurnSpan(turn, { status: 'completed', content: 'Answer anyway' });
    turn.end();
    expect(labelsOf('ihub.turns')[0]['ihub.turn.outcome']).toBe('tool_degraded');
    expect(labelsOf('ihub.tool.duration')[0]).toMatchObject({
      'tool.name': 'read_url',
      'tool.outcome': 'error'
    });
  });
});

describe('sub-agent turns', () => {
  test('a sub-agent run without a surface records no turn; an MCP/A2A call is an api turn', () => {
    const subagent = startTurnSpan({ appId: 'helper', kind: 'subagent', metrics: false });
    endTurnSpan(subagent, { status: 'completed', content: 'x' });
    subagent.end();
    expect(labelsOf('ihub.turns')).toEqual([]);
    const mcp = startTurnSpan({
      appId: 'helper',
      kind: 'subagent',
      surface: 'api',
      channel: 'mcp'
    });
    endTurnSpan(mcp, { status: 'aborted' });
    mcp.end();
    expect(labelsOf('ihub.turns')).toEqual([
      expect.objectContaining({
        'ihub.surface': 'api',
        'ihub.client.channel': 'mcp',
        'ihub.turn.outcome': 'aborted'
      })
    ]);
  });
});

describe('client channel', () => {
  const platform = {
    officeIntegration: { oauthClientId: 'office-client' },
    browserExtension: { oauthClientId: 'ext-client' },
    nextcloudEmbed: { oauthClientId: 'nc-client' }
  };
  test.each([
    [{ path: '/api/inference/v1/chat/completions' }, 'openai_proxy'],
    [{ path: '/ihub/mcp' }, 'mcp'],
    [{ path: '/a2a' }, 'a2a'],
    [{ path: '/api/apps/x/chat/1', oauthClientId: 'office-client', platform }, 'office'],
    [{ path: '/api/apps/x/chat/1', oauthClientId: 'ext-client', platform }, 'browser_extension'],
    [{ path: '/api/apps/x/chat/1', oauthClientId: 'nc-client', platform }, 'nextcloud'],
    [{ path: '/api/apps/x/chat/1', authMode: 'teams' }, 'teams'],
    [{ path: '/api/apps/x/chat/1', oauthClientId: 'someone-else', platform }, 'web']
  ])('%j → %s', (input, channel) => {
    expect(clientChannelOf(input)).toBe(channel);
  });
});

describe('security events from audit entries', () => {
  test.each([
    [{ action: 'login', resource: 'auth', result: 'failure' }, 'login_failure'],
    [{ action: 'update', resource: 'platform', result: 'success' }, 'admin_config_change'],
    [{ action: 'update', resource: 'telemetryContentCapture' }, 'content_capture_change'],
    [{ action: 'update', resource: 'group' }, 'permission_change'],
    [{ action: 'update', resource: 'agentConsent' }, 'permission_change'],
    [{ action: 'delete', resource: 'agentConsent' }, 'permission_change'],
    [{ action: 'create', resource: 'personalApiKey' }, 'api_key_change'],
    [{ action: 'create', resource: 'oauthConnection' }, 'oauth_grant'],
    [{ action: 'create', resource: 'oauthToken' }, 'api_key_change'],
    [{ action: 'delete', resource: 'oauthConnection' }, 'oauth_revoke'],
    [{ action: 'export', resource: 'chat' }, 'bulk_export'],
    [{ action: 'create', resource: 'chatShare' }, 'share_created'],
    [{ action: 'verify', resource: 'runJob', result: 'failure' }, 'job_integrity'],
    [{ action: 'verify', resource: 'guardrail', result: 'failure' }, 'guardrail_secret_hit'],
    [{ action: 'override', resource: 'guardrail' }, 'guardrail_overridden'],
    [{ action: 'read', resource: 'chat', result: 'success' }, 'admin_content_read'],
    [{ action: 'read', resource: 'run', result: 'success' }, 'admin_content_read'],
    [{ action: 'read', resource: 'chatLessonCheck', result: 'success' }, 'admin_content_read'],
    [{ action: 'read', resource: 'projectItem', result: 'success' }, null],
    [{ action: 'update', resource: 'app' }, null],
    [{ action: 'login', resource: 'auth', result: 'success' }, null]
  ])('%j → %s', (entry, event) => {
    expect(securityEventOfAudit(entry)).toBe(event);
    if (event) expect(SECURITY_EVENTS).toContain(event);
  });
});

describe('outbound requests through httpFetch', () => {
  let server;
  let port;
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/hang') return; // answers never: only a deadline ends the request
      res.statusCode = req.url === '/down' ? 503 : 200;
      res.end('ok');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });
  afterAll(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });

  test('records duration by dependency kind, with error.type for an error status', async () => {
    await httpFetch(`http://127.0.0.1:${port}/ok?token=secret`, { dependency: 'ifinder' });
    await httpFetch(`http://127.0.0.1:${port}/down`, { dependency: 'llm' });
    await httpFetch(`http://127.0.0.1:${port}/ok`);
    expect(labelsOf('ihub.outbound.request.duration')).toEqual([
      { 'ihub.dependency.kind': 'ifinder' },
      { 'ihub.dependency.kind': 'llm', 'error.type': 'http_503' },
      { 'ihub.dependency.kind': 'other' }
    ]);
  });

  test('a refused connection is classified, never by its message', async () => {
    await expect(httpFetch('http://127.0.0.1:1/', { dependency: 'idp' })).rejects.toThrow();
    expect(labelsOf('ihub.outbound.request.duration')).toEqual([
      { 'ihub.dependency.kind': 'idp', 'error.type': 'connection_refused' }
    ]);
  });

  test('a deadline is a timeout of the dependency; the caller stopping is not recorded', async () => {
    await expect(
      httpFetch(`http://127.0.0.1:${port}/hang`, {
        dependency: 'ifinder',
        signal: AbortSignal.timeout(50)
      })
    ).rejects.toThrow();
    const stop = new AbortController();
    const stopped = httpFetch(`http://127.0.0.1:${port}/hang`, {
      dependency: 'llm',
      signal: stop.signal
    });
    setTimeout(() => stop.abort(), 20);
    await expect(stopped).rejects.toThrow();
    expect(labelsOf('ihub.outbound.request.duration')).toEqual([
      { 'ihub.dependency.kind': 'ifinder', 'error.type': 'timeout' }
    ]);
  });

  test('TLS failures are their own class', () => {
    expect(networkErrorClass({ cause: { code: 'SELF_SIGNED_CERT_IN_CHAIN' } })).toEqual({
      type: 'tls',
      tls: true
    });
    expect(networkErrorClass({ code: 'ENOTFOUND' }).type).toBe('dns');
  });
});

describe('LLM call metrics', () => {
  test('in flight while it runs, time to first chunk once, surface and server on the labels', () => {
    const call = new GenAIInstrumentation({ enabled: true }).startCall({
      operation: 'chat',
      model: { modelId: 'm', url: 'https://vllm-2.internal:8000/v1/chat/completions' },
      provider: 'openai',
      surface: 'workflow'
    });
    call.firstChunk();
    call.firstChunk();
    call.succeed({});
    expect(fake.recorded['ihub.llm.requests.inflight'].map(([delta]) => delta)).toEqual([1, -1]);
    expect(labelsOf('gen_ai.client.inference.time_to_first_chunk')).toEqual([
      {
        'gen_ai.operation.name': 'chat',
        'gen_ai.provider.name': 'openai',
        'gen_ai.request.model': 'm',
        'ihub.surface': 'workflow',
        'server.address': 'vllm-2.internal'
      }
    ]);
  });

  test('cache and reasoning tokens have their own usage counters', () => {
    const call = new GenAIInstrumentation({ enabled: true }).startCall({
      operation: 'chat',
      model: { modelId: 'm' },
      provider: 'anthropic'
    });
    call.succeed({
      usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 80, reasoningTokens: 4 }
    });
    const usage = name => fake.recorded[`gen_ai.client.inference.usage.${name}`].map(([v]) => v);
    expect(usage('input_tokens')).toEqual([100]);
    expect(usage('output_tokens')).toEqual([10]);
    expect(usage('cache_read.input_tokens')).toEqual([80]);
    expect(usage('cache_write.input_tokens')).toEqual([]);
    expect(usage('reasoning.output_tokens')).toEqual([4]);
  });
});

describe('filesystem gauges', () => {
  test('a volume holding several locations is reported for each', () => {
    expect(
      volumesByMount({
        volumes: [
          { paths: [{ key: 'contents' }, { key: 'data' }], used: 5, total: 10 },
          { paths: [{ key: 'temp' }], used: 1, total: 2 }
        ]
      })
    ).toEqual([
      { mount: 'contents', used: 5, total: 10 },
      { mount: 'data', used: 5, total: 10 },
      { mount: 'temp', used: 1, total: 2 }
    ]);
  });
});
