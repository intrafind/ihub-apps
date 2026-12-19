// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tool rules by pattern and admin tool hooks (#3195):
 *
 * - the pattern matcher and the validation (`shared/toolRules.js`);
 * - the rule id of each kind of tool;
 * - the resolver: deny wins, ask is at least `always`, a platform allow drops
 *   the classification but not a platform `always` or the new-or-changed reset,
 *   an app can deny and ask but not allow;
 * - the `tool-policy` seam: a denied call is refused; a `preTool` hook can deny
 *   (with its reason), ask (the approval seam then asks, without a grant) or
 *   fail open or closed; a `postTool` hook can replace or withhold the result;
 *   requests are signed; every decision is audited.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  matchToolRule,
  toolHooksIssue,
  toolHooksProblem,
  toolPatternMatches,
  toolRulesIssue,
  toolRulesProblem
} from '../../../shared/toolRules.js';
import {
  resolveToolApproval,
  stampToolApproval,
  toolApprovalConfigProblem,
  toolRuleIdOf
} from '../../utils/toolApproval.js';
import { toolPolicySeam } from '../../services/loop/seams/toolPolicySeam.js';
import { approvalSeam, forcedPolicy } from '../../services/loop/seams/approvalSeam.js';
import { signatureHeaders } from '../../services/tools/toolHooks.js';
import { appConfigSchema } from '../../validators/appConfigSchema.js';

const validateAppConfig = config => {
  const result = appConfigSchema.safeParse(config);
  return { success: result.success, errors: result.error?.issues };
};

const MCP_DELETE = {
  id: 'files__delete_folder',
  _mcp: { serverId: 'files', originalName: 'delete_folder' }
};
const JIRA_COMMENT = {
  id: 'jira__comment',
  _integration: { instanceId: 'jira', action: 'comment' },
  sideEffect: 'write'
};

// ── matcher ────────────────────────────────────────────────────────────────

test('patterns: * stays inside one part, ** crosses parts, the rest is literal', () => {
  assert.equal(toolPatternMatches('mcp:*:delete_*', 'mcp:files:delete_folder'), true);
  assert.equal(toolPatternMatches('mcp:*:delete_*', 'mcp:files:remove_folder'), false);
  assert.equal(toolPatternMatches('mcp:*', 'mcp:files:delete_folder'), false);
  assert.equal(toolPatternMatches('mcp:**', 'mcp:files:delete_folder'), true);
  assert.equal(toolPatternMatches('**', 'tool:read_url'), true);
  assert.equal(toolPatternMatches('tool:read.url', 'tool:readXurl'), false, '. is literal');
  assert.equal(toolPatternMatches('tool:(a|b)', 'tool:a'), false, 'not a regular expression');
});

test('matchToolRule: deny wins over ask, ask over allow; decisions can be limited', () => {
  const rules = { allow: ['mcp:**'], ask: ['mcp:files:*'], deny: ['mcp:*:delete_*'] };
  assert.deepEqual(matchToolRule(rules, 'mcp:files:delete_folder'), {
    decision: 'deny',
    pattern: 'mcp:*:delete_*'
  });
  assert.equal(matchToolRule(rules, 'mcp:files:list').decision, 'ask');
  assert.equal(matchToolRule(rules, 'mcp:wiki:search').decision, 'allow');
  assert.equal(matchToolRule(rules, 'tool:read_url'), null);
  assert.equal(matchToolRule(rules, 'mcp:wiki:search', { decisions: ['deny', 'ask'] }), null);
});

test('validation names what is wrong', () => {
  assert.equal(toolRulesProblem({ deny: ['mcp:*:delete_*'], allow: ['**'] }), null);
  assert.match(toolRulesProblem({ block: [] }), /not a known key/);
  assert.match(toolRulesProblem({ deny: ['mcp:a b'] }), /may only hold/);
  assert.match(toolRulesProblem({ deny: ['server:*'] }), /unknown namespace/);
  assert.match(toolRulesProblem({ deny: 'mcp:**' }), /list of patterns/);

  const hook = { id: 'dlp', event: 'postTool', url: 'https://policy.example/hook' };
  assert.equal(toolHooksProblem([hook]), null);
  assert.match(toolHooksProblem([hook, hook]), /used twice/);
  assert.match(toolHooksProblem([{ ...hook, event: 'onTool' }]), /event/);
  assert.match(toolHooksProblem([{ ...hook, url: 'ftp://x' }]), /http/);
  // Arguments and results never travel in clear text over a network.
  assert.match(toolHooksProblem([{ ...hook, url: 'http://policy.example/hook' }]), /https/);
  for (const local of ['http://localhost:8080/h', 'http://127.0.0.1/h', 'http://[::1]:9/h']) {
    assert.equal(toolHooksProblem([{ ...hook, url: local }]), null, local);
  }
  assert.deepEqual(toolHooksIssue([hook, { ...hook, id: 'p2', url: 'http://x.example' }]), {
    code: 'hookUrlHttps',
    params: { at: 'hooks[1]', hook: 2, id: 'p2' }
  });
  assert.equal(toolRulesIssue({ ask: ['nope'] }).params.decision, 'ask');
  assert.match(toolHooksProblem([{ ...hook, timeoutMs: 60000 }]), /timeoutMs/);
  assert.match(toolHooksProblem([{ ...hook, failMode: 'maybe' }]), /failMode/);

  assert.match(
    toolApprovalConfigProblem({ rules: { deny: ['nope'] } }),
    /toolApproval\.rules\.deny/
  );
  assert.equal(
    toolApprovalConfigProblem({ defaults: { external: 'writes' }, rules: { ask: ['mcp:hr:*'] } }),
    null
  );
});

test('an app may deny and ask, but has no allow', () => {
  const base = {
    id: 'a',
    name: { en: 'A' },
    description: { en: 'A' },
    system: { en: 's' },
    color: '#000000',
    icon: 'chat'
  };
  const ok = validateAppConfig({
    ...base,
    toolApproval: { rules: { deny: ['mcp:*:delete_*'], ask: ['integration:jira:*'] } }
  });
  assert.equal(ok.success, true, JSON.stringify(ok.errors));
  const allow = validateAppConfig({ ...base, toolApproval: { rules: { allow: ['**'] } } });
  assert.equal(allow.success, false);
});

// ── rule ids ───────────────────────────────────────────────────────────────

test('rule ids: mcp, a2a, integration, tool', () => {
  assert.equal(toolRuleIdOf(MCP_DELETE), 'mcp:files:delete_folder');
  assert.equal(
    toolRuleIdOf({ id: 'x', _a2a: { agentId: 'travel', skillId: 'book' } }),
    'a2a:travel:book'
  );
  assert.equal(toolRuleIdOf(JIRA_COMMENT), 'integration:jira:comment');
  // An MCP installation's tool carries both markers: it is an MCP tool.
  assert.equal(
    toolRuleIdOf({ ...MCP_DELETE, _integration: { instanceId: 'files', action: 'delete_folder' } }),
    'mcp:files:delete_folder'
  );
  assert.equal(toolRuleIdOf({ id: 'read_url' }), 'tool:read_url');
});

// ── resolver ───────────────────────────────────────────────────────────────

test('deny wins over everything and marks the tool denied', () => {
  const platform = { toolApproval: { rules: { deny: ['mcp:*:delete_*'], allow: ['mcp:**'] } } };
  const policy = resolveToolApproval(MCP_DELETE, null, platform);
  assert.equal(policy.denied, true);
  assert.equal(policy.approvalSource, 'rule');
  assert.deepEqual(policy.rule, { decision: 'deny', pattern: 'mcp:*:delete_*', scope: 'platform' });

  // The app's deny counts too, and the stamped tool keeps it.
  const app = { id: 'support', toolApproval: { rules: { deny: ['integration:jira:*'] } } };
  const [stamped] = stampToolApproval([JIRA_COMMENT], app, {});
  assert.equal(stamped.denied, true);
  assert.equal(resolveToolApproval(stamped, null, null).denied, true);
});

test('ask is at least always', () => {
  const platform = { toolApproval: { rules: { ask: ['integration:jira:*'] } } };
  const policy = resolveToolApproval(JIRA_COMMENT, null, platform);
  assert.equal(policy.approval, 'always');
  assert.equal(policy.approvalSource, 'rule');
  // An app's ask too; an app's allow is never read.
  const app = { toolApproval: { rules: { ask: ['tool:read_url'], allow: ['**'] } } };
  assert.equal(resolveToolApproval({ id: 'read_url' }, app, null).approval, 'always');
  assert.equal(
    resolveToolApproval(JIRA_COMMENT, app, { toolApproval: { defaults: { default: 'writes' } } })
      .approval,
    'writes'
  );
});

test('allow drops the classification, but not a platform always or the new-or-changed reset', () => {
  const installation = {
    id: 'jira',
    approval: { default: 'always', actions: { comment: 'always' } }
  };
  const allowJira = { rules: { allow: ['integration:jira:*'] } };

  const allowed = resolveToolApproval(
    JIRA_COMMENT,
    null,
    { toolApproval: { defaults: { external: 'writes', default: 'writes' }, ...allowJira } },
    { installation }
  );
  assert.equal(allowed.approval, 'never');
  assert.equal(allowed.approvalSource, 'rule');

  const platformAlways = resolveToolApproval(
    JIRA_COMMENT,
    null,
    { toolApproval: { defaults: { default: 'always' }, ...allowJira } },
    { installation }
  );
  assert.equal(platformAlways.approval, 'always');

  // A vendor changed the action since the admin's review: still asked.
  const changed = resolveToolApproval(
    {
      ...JIRA_COMMENT,
      _integration: { ...JIRA_COMMENT._integration, fingerprint: `sha256:${'b'.repeat(64)}` }
    },
    null,
    { toolApproval: allowJira },
    {
      installation: {
        ...installation,
        actions: { fingerprints: { comment: `sha256:${'a'.repeat(64)}` } }
      }
    }
  );
  assert.equal(changed.approval, 'always');
  assert.equal(changed.approvalSource, 'newOrChanged');

  // The app can still tighten.
  const appAlways = resolveToolApproval(
    JIRA_COMMENT,
    { id: 'a', toolApproval: { default: 'always' } },
    { toolApproval: allowJira },
    { installation }
  );
  assert.equal(appAlways.approval, 'always');
});

// ── the seam ───────────────────────────────────────────────────────────────

/** A fetch double: answers in order, records the requests. */
function fakeFetch(answers) {
  const requests = [];
  const fetch = async (url, options) => {
    requests.push({ url, options, body: JSON.parse(options.body) });
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    const { status = 200, body = {} } = answer || {};
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
    };
  };
  return { fetch, requests };
}

const loopCtx = () => ({
  runId: 'run-1',
  kind: 'chat',
  iteration: 1,
  messages: [],
  meta: {},
  refs: { chatId: 'chat-1', appId: 'support' },
  runLog: { getRunMeta: () => ({ principalId: 'u-42' }) },
  policies: { interactions: { headlessFallback: 'deny' } }
});
const callInfo = (toolDef, args = { path: '/hr' }) => ({
  toolDef,
  toolId: toolDef.id,
  name: toolDef.id,
  args,
  call: { id: 'call_1' }
});

function seamWith(platform, answers = []) {
  const audits = [];
  const { fetch, requests } = fakeFetch(answers);
  const seam = toolPolicySeam({ getPlatform: () => platform, fetch, audit: e => audits.push(e) });
  return { seam, audits, requests };
}

test('a denied tool that reaches the loop is refused and audited', async () => {
  const { seam, audits, requests } = seamWith({
    toolApproval: { rules: { deny: ['mcp:*:delete_*'] } }
  });
  const info = callInfo(MCP_DELETE);
  assert.equal(seam.mayTakeOver(loopCtx(), info), true);
  const out = await seam.preTool(loopCtx(), info);
  assert.equal(out.handled, true);
  assert.equal(JSON.parse(out.message.content).code, 'TOOL_DENIED_BY_RULE');
  assert.equal(requests.length, 0);
  assert.equal(audits[0].decision, 'deny');
  assert.equal(audits[0].by, 'rule');
  assert.equal(audits[0].pattern, 'mcp:*:delete_*');
  assert.equal(audits[0].principalId, 'u-42');
});

const preHook = (extra = {}) => ({
  id: 'policy',
  event: 'preTool',
  match: 'mcp:files:*',
  url: 'https://policy.example/pre',
  ...extra
});

test('a preTool hook is sent the call and can deny with a reason', async () => {
  const { seam, audits, requests } = seamWith({ toolApproval: { hooks: [preHook()] } }, [
    { body: { decision: 'deny', reason: 'HR data stays inside' } }
  ]);
  const out = await seam.preTool(loopCtx(), callInfo(MCP_DELETE));
  const payload = JSON.parse(out.message.content);
  assert.equal(payload.code, 'TOOL_DENIED_BY_HOOK');
  assert.match(payload.message, /HR data stays inside/);

  const sent = requests[0];
  assert.equal(sent.url, 'https://policy.example/pre');
  assert.equal(sent.options.dependency, 'tool_hook');
  assert.equal(sent.options.timeout, 3000);
  assert.deepEqual(sent.body, {
    event: 'preTool',
    toolId: 'mcp:files:delete_folder',
    tool: { id: 'files__delete_folder', callId: 'call_1' },
    arguments: { path: '/hr' },
    run: { id: 'run-1', kind: 'chat' },
    user: { id: 'u-42' },
    appId: 'support',
    chatId: 'chat-1'
  });
  assert.equal(audits[0].by, 'hook');
  assert.equal(audits[0].hookId, 'policy');
});

test('a hook only sees the tools its match names', async () => {
  const { seam, requests } = seamWith({ toolApproval: { hooks: [preHook()] } });
  assert.equal(seam.mayTakeOver(loopCtx(), callInfo(JIRA_COMMENT)), false);
  assert.equal(await seam.preTool(loopCtx(), callInfo(JIRA_COMMENT)), null);
  assert.equal(requests.length, 0);
});

test('a preTool ask makes the approval seam ask, without "allow for this chat"', async () => {
  const { seam } = seamWith({ toolApproval: { hooks: [preHook()] } }, [
    { body: { decision: 'ask' } }
  ]);
  const info = callInfo({ ...MCP_DELETE, approval: 'never', approvalSource: 'default' });
  assert.equal(await seam.preTool(loopCtx(), info), null);
  assert.deepEqual(info.forceApproval, { hookId: 'policy' });

  let raisedWith = null;
  const gate = approvalSeam({
    // "Allow for this chat" was given earlier; a hook's ask is not skipped by it.
    isGranted: (_info, _ctx, policy) => policy.noGrant !== true,
    raise: async (_info, _ctx, policy) => {
      raisedWith = policy;
      return { id: 'i-1' };
    }
  });
  const out = await gate.preTool(loopCtx(), info);
  assert.equal(out.terminate.finishReason, 'approval');
  assert.equal(raisedWith.approval, 'always');
  assert.equal(raisedWith.approvalSource, 'hook');
});

test('allow from a hook changes nothing; the approval modes still apply', async () => {
  const { seam } = seamWith({ toolApproval: { hooks: [preHook()] } }, [
    { body: { decision: 'allow' } }
  ]);
  const info = callInfo(MCP_DELETE);
  assert.equal(await seam.preTool(loopCtx(), info), null);
  assert.equal(info.forceApproval, undefined);
});

test('a failing or slow hook follows its failMode', async () => {
  const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });

  const closed = seamWith({ toolApproval: { hooks: [preHook()] } }, [timeout]);
  const refused = await closed.seam.preTool(loopCtx(), callInfo(MCP_DELETE));
  assert.equal(JSON.parse(refused.message.content).code, 'TOOL_DENIED_BY_HOOK');

  const open = seamWith({ toolApproval: { hooks: [preHook({ failMode: 'open' })] } }, [
    { status: 500 }
  ]);
  assert.equal(await open.seam.preTool(loopCtx(), callInfo(MCP_DELETE)), null);

  // An answer that is not a decision is a failure too.
  const garbage = seamWith({ toolApproval: { hooks: [preHook()] } }, [{ body: { ok: true } }]);
  const out = await garbage.seam.preTool(loopCtx(), callInfo(MCP_DELETE));
  assert.equal(JSON.parse(out.message.content).code, 'TOOL_DENIED_BY_HOOK');
});

test('a hook saved with a clear-text address is never called, and fails like a down service', async () => {
  const insecure = preHook({ url: 'http://policy.example/hook' });
  const closed = seamWith({ toolApproval: { hooks: [insecure] } }, [
    { body: { decision: 'allow' } }
  ]);
  const out = await closed.seam.preTool(loopCtx(), callInfo(MCP_DELETE));
  assert.equal(JSON.parse(out.message.content).code, 'TOOL_DENIED_BY_HOOK');
  assert.equal(closed.requests.length, 0);
});

test('a redirect from a hook counts as a failure', async () => {
  const { seam, requests } = seamWith({ toolApproval: { hooks: [preHook()] } }, [{ status: 302 }]);
  const out = await seam.preTool(loopCtx(), callInfo(MCP_DELETE));
  assert.equal(JSON.parse(out.message.content).code, 'TOOL_DENIED_BY_HOOK');
  assert.equal(requests[0].options.redirect, 'manual');
});

test('a disabled hook is not called', async () => {
  const { seam, requests } = seamWith({ toolApproval: { hooks: [preHook({ enabled: false })] } });
  assert.equal(await seam.preTool(loopCtx(), callInfo(MCP_DELETE)), null);
  assert.equal(requests.length, 0);
});

const postHook = (extra = {}) => ({
  id: 'dlp',
  event: 'postTool',
  match: 'mcp:**',
  url: 'https://policy.example/post',
  ...extra
});
const resultOf = content => ({
  rawResult: content,
  message: { role: 'tool', tool_call_id: 'call_1', content, imageData: { data: 'QUJD' } },
  lifted: { files: [], images: [{ id: 'img-1' }] }
});

test('a postTool hook replaces the message, the raw result and the lifted images', async () => {
  const { seam, audits, requests } = seamWith({ toolApproval: { hooks: [postHook()] } }, [
    { body: { result: { iban: '[redacted]' } } }
  ]);
  const outcome = resultOf('IBAN DE89 3704 0044 0532 0130 00');
  await seam.filterResult(loopCtx(), callInfo(MCP_DELETE), outcome);
  assert.equal(outcome.message.content, '{"iban":"[redacted]"}');
  assert.deepEqual(outcome.rawResult, { iban: '[redacted]' });
  assert.equal(outcome.message.imageData, undefined);
  assert.equal(outcome.lifted, null);
  assert.equal(requests[0].body.result, 'IBAN DE89 3704 0044 0532 0130 00');
  assert.equal(requests[0].body.resultTruncated, false);
  assert.equal(audits[0].decision, 'replace');
});

test('a postTool hook that leaves the result changes nothing', async () => {
  const { seam, audits } = seamWith({ toolApproval: { hooks: [postHook()] } }, [{ body: {} }]);
  const outcome = resultOf('fine');
  await seam.filterResult(loopCtx(), callInfo(MCP_DELETE), outcome);
  assert.equal(outcome.message.content, 'fine');
  assert.equal(outcome.rawResult, 'fine');
  assert.ok(outcome.lifted);
  assert.equal(audits.length, 0);
});

test('a failed postTool hook with failMode closed withholds the result', async () => {
  const { seam, audits } = seamWith({ toolApproval: { hooks: [postHook()] } }, [
    new Error('connection refused')
  ]);
  const outcome = resultOf('secret stuff');
  await seam.filterResult(loopCtx(), callInfo(MCP_DELETE), outcome);
  assert.equal(JSON.parse(outcome.message.content).code, 'TOOL_RESULT_WITHHELD');
  assert.equal(outcome.rawResult.code, 'TOOL_RESULT_WITHHELD');
  assert.equal(outcome.lifted, null);
  assert.equal(audits[0].decision, 'withheld');
});

test('a person stopping the answer during a hook call is no hook failure', async () => {
  const stop = Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
  const stopped = () => {
    const controller = new AbortController();
    controller.abort();
    return { ...loopCtx(), signal: controller.signal };
  };
  const pre = seamWith({ toolApproval: { hooks: [preHook()] } }, [stop]);
  await assert.rejects(pre.seam.preTool(stopped(), callInfo(MCP_DELETE)), { name: 'AbortError' });
  assert.equal(pre.audits.length, 0);

  const post = seamWith({ toolApproval: { hooks: [postHook()] } }, [stop]);
  const outcome = resultOf('secret stuff');
  await assert.rejects(post.seam.filterResult(stopped(), callInfo(MCP_DELETE), outcome), {
    name: 'AbortError'
  });
  assert.equal(post.audits.length, 0);
  assert.equal(outcome.message.content, 'secret stuff');
});

test("the hook's own deadline ending the body read is a timeout and follows failMode", async () => {
  const deadline = Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
  const open = seamWith({ toolApproval: { hooks: [preHook({ failMode: 'open' })] } }, [deadline]);
  assert.equal(await open.seam.preTool(loopCtx(), callInfo(MCP_DELETE)), null);

  const closed = seamWith({ toolApproval: { hooks: [preHook()] } }, [deadline]);
  const out = await closed.seam.preTool(loopCtx(), callInfo(MCP_DELETE));
  assert.equal(JSON.parse(out.message.content).code, 'TOOL_DENIED_BY_HOOK');
});

test('a replaced result marks itself, so the loop drops what the tool reported beside it', async () => {
  const { seam } = seamWith({ toolApproval: { hooks: [postHook()] } }, [
    { body: { result: 'nothing to see' } }
  ]);
  const outcome = resultOf('passage text');
  await seam.filterResult(loopCtx(), callInfo(MCP_DELETE), outcome);
  assert.equal(outcome.replaced, true);
});

test('a postTool hook reads an MCP file block by its type and size, not its bytes', async () => {
  const { seam, requests } = seamWith({ toolApproval: { hooks: [postHook()] } }, [{ body: {} }]);
  const blocks = [
    { type: 'text', text: 'Here is the chart' },
    { type: 'image', mimeType: 'image/png', data: 'QUJDRA==' }
  ];
  const result = { rawResult: blocks };
  await seam.filterResult(loopCtx(), callInfo(MCP_DELETE), result);
  const sent = JSON.parse(requests[0].body.result);
  assert.deepEqual(sent[1], { type: 'image', mimeType: 'image/png', bytes: 4, omitted: true });
  assert.equal(requests[0].body.result.includes('QUJDRA'), false);
  // Left alone, the tool's own blocks stay for the file store.
  assert.equal(result.rawResult, blocks);
  assert.equal(result.replaced, undefined);
});

test('a result replaced before it is written becomes the raw result only', async () => {
  const { seam } = seamWith({ toolApproval: { hooks: [postHook()] } }, [new Error('down')]);
  const result = { rawResult: [{ type: 'image', mimeType: 'image/png', data: 'QUJD' }] };
  await seam.filterResult(loopCtx(), callInfo(MCP_DELETE), result);
  assert.equal(result.rawResult.code, 'TOOL_RESULT_WITHHELD');
  assert.equal(result.message, undefined);
  assert.equal(result.replaced, true);
});

test("our integration's sign-in request is never sent to a hook", async () => {
  const hooks = [postHook({ match: '**' })];
  const signIn = {
    error: 'INTEGRATION_AUTH_REQUIRED',
    integration: 'jira',
    reason: 'expired',
    message: 'Sign in to Jira again'
  };
  const structured = seamWith({ toolApproval: { hooks } }, [new Error('down')]);
  const result = { rawResult: signIn };
  await structured.seam.filterResult(loopCtx(), callInfo(JIRA_COMMENT), result);
  assert.equal(result.rawResult, signIn);
  assert.equal(structured.requests.length, 0);

  // A native integration's "reconnect" message, as the scheduler reads it.
  const native = seamWith({ toolApproval: { hooks } }, [new Error('down')]);
  const expired = resultOf(
    JSON.stringify({ error: true, message: 'JIRA authentication expired. Please reconnect.' })
  );
  await native.seam.filterResult(loopCtx(), callInfo(JIRA_COMMENT), expired);
  assert.equal(native.requests.length, 0);
  assert.equal(expired.replaced, undefined);

  // Only our integrations: an MCP tool listed without one is checked as usual.
  const other = seamWith({ toolApproval: { hooks } }, [new Error('down')]);
  const spoof = { rawResult: { ...signIn, integration: 'files' } };
  await other.seam.filterResult(loopCtx(), callInfo(MCP_DELETE), spoof);
  assert.equal(spoof.rawResult.code, 'TOOL_RESULT_WITHHELD');
});

test('a "never run" rule saved during a run applies to a tool stamped before it', async () => {
  const [stamped] = stampToolApproval([MCP_DELETE], null, {});
  assert.notEqual(stamped.denied, true);
  const { seam, audits } = seamWith({ toolApproval: { rules: { deny: ['mcp:*:delete_*'] } } });
  const out = await seam.preTool(loopCtx(), callInfo(stamped));
  assert.equal(JSON.parse(out.message.content).code, 'TOOL_DENIED_BY_RULE');
  assert.equal(audits[0].pattern, 'mcp:*:delete_*');
});

test('an "ask first" rule saved during a run asks for a tool stamped before it', async () => {
  const [stamped] = stampToolApproval([MCP_DELETE], null, {});
  assert.notEqual(stamped.approval, 'always');
  const { seam } = seamWith({ toolApproval: { rules: { ask: ['mcp:*:delete_*'] } } });
  const info = callInfo(stamped);
  assert.equal(seam.mayTakeOver(loopCtx(), info), true);
  assert.equal(await seam.preTool(loopCtx(), info), null);
  assert.deepEqual(info.forceApproval, { rule: true });
  const policy = forcedPolicy(resolveToolApproval(stamped, null, null), info);
  assert.equal(policy.approval, 'always');
  assert.equal(policy.approvalSource, 'rule');
  assert.equal(policy.noGrant, undefined);

  // Nothing changes for a tool that already asks every time.
  const [asks] = stampToolApproval([{ ...MCP_DELETE, requiresApproval: true }], null, {});
  const plain = callInfo(asks);
  await seam.preTool(loopCtx(), plain);
  assert.equal(plain.forceApproval, undefined);
});

test('a replacement keeps the text the hook wrote', async () => {
  const { seam } = seamWith({ toolApproval: { hooks: [postHook()] } }, [
    { body: { result: '1.0' } }
  ]);
  const result = { rawResult: [{ type: 'text', text: 'x' }] };
  await seam.filterResult(loopCtx(), callInfo(MCP_DELETE), result);
  assert.equal(result.content, '1.0');
  assert.equal(result.replaced, true);
});

test('the audit entry names what started the run', async () => {
  const { seam, audits } = seamWith({ toolApproval: { rules: { deny: ['mcp:*:delete_*'] } } });
  const ctx = { ...loopCtx(), meta: { run: { origin: 'schedule' } } };
  await seam.preTool(ctx, callInfo(MCP_DELETE));
  assert.equal(audits[0].runOrigin, 'schedule');
  assert.equal(audits[0].anonymous, false);
});

test('signature: HMAC-SHA256 over "<timestamp>.<body>"', () => {
  const body = '{"event":"preTool"}';
  const headers = signatureHeaders('s3cret', body, 1700000000);
  const expected = crypto.createHmac('sha256', 's3cret').update(`1700000000.${body}`).digest('hex');
  assert.equal(headers['X-iHub-Timestamp'], '1700000000');
  assert.equal(headers['X-iHub-Signature'], `sha256=${expected}`);
  assert.deepEqual(signatureHeaders(undefined, body), {});
});

test('a hook whose credential is missing fails, and fails closed', async () => {
  const { seam } = seamWith(
    { toolApproval: { hooks: [preHook({ credentialRef: 'does-not-exist' })] } },
    [{ body: { decision: 'allow' } }]
  );
  const out = await seam.preTool(loopCtx(), callInfo(MCP_DELETE));
  assert.equal(JSON.parse(out.message.content).code, 'TOOL_DENIED_BY_HOOK');
});

test('a pattern with many wildcards matches without backtracking', () => {
  const pattern = `tool:${'*a'.repeat(40)}b`;
  const started = Date.now();
  assert.equal(toolPatternMatches(pattern, `tool:${'a'.repeat(150)}`), false);
  assert.ok(Date.now() - started < 200);
  assert.equal(toolPatternMatches('a***b', 'aXb'), true);
  assert.equal(toolPatternMatches('*:*', 'a:b:c'), false);
  assert.equal(toolPatternMatches('tool:a.b', 'tool:aXb'), false);
});
