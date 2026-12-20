// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The checks of the tool runner, one test per row of the table in
 * docs/agent-loop.md ("Tool runner") and in the pull request that added the
 * runner (#3772, S10).
 *
 * Every check ran before on some of the paths a tool call takes (the chat
 * turn, an app run as a tool, the passthrough seam, the MCP gateway, inbound
 * A2A, the legacy prompt node); the runner applies the union to every caller.
 * A row's id is the name its test carries.
 *
 * The rows from `runToolChecks` exercise the real `runTool` behind the runner:
 * those checks stayed in `services/tools/runTool.js` and the runner must reach
 * them on every path.
 *
 * Run: node --test server/tests/run/toolRunner.checks.test.js
 */
import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import configCache from '../../configCache.js';
import mcpClientManager from '../../services/mcp/McpClientManager.js';
import a2aClientManager from '../../services/a2a/A2aClientManager.js';
import {
  APPROVAL_DECIDERS,
  ToolCallRefusedError,
  ToolRunner,
  TOOL_REFUSAL_CODES,
  buildToolParams,
  workflowToolDef
} from '../../services/run/ToolRunner.js';
import { WORKFLOW_TOOL_ID_PREFIX } from '../../services/tools/catalog.js';
import { RESERVED_TOOL_CONTEXT_KEYS } from '../../utils/toolCallContext.js';
import { createPageReadGate, PAGE_READ_LIMIT_CODE } from '../../services/chat/pageReadLimit.js';
import { APPROVAL_ERROR_CODES } from '../../../shared/toolApproval.js';

/** A runner whose `runTool` records its calls. */
function spyRunner({ platform = {}, result = { ok: true } } = {}) {
  const calls = [];
  const runner = new ToolRunner({
    runTool: async (toolId, params, options) => {
      calls.push({ toolId, params, options });
      return result;
    },
    getPlatform: () => platform
  });
  return { runner, calls };
}

const USER = { id: 'alice', permissions: { apps: new Set(['*']) } };
const APP = { id: 'concierge' };
const lookup = {
  id: 'lookup',
  parameters: { type: 'object', properties: { q: { type: 'string' } } }
};

/** The context of a chat turn's call, as ChatService passes it. */
const chatContext = (extra = {}) => ({
  origin: 'chat',
  approval: 'seam',
  principal: USER,
  chatId: 'chat-1',
  appConfig: APP,
  language: 'de',
  integrationScopes: { search: 'profile-a' },
  turnSkills: { note() {} },
  ...extra
});

const refusal = code => err => {
  assert.ok(err instanceof ToolCallRefusedError, `expected a refusal, got ${err}`);
  assert.equal(err.code, code);
  return true;
};

describe('tool runner checks (S10)', () => {
  it('tool-id-valid: a call for an id that is not a safe id never reaches a tool', async () => {
    const { runner, calls } = spyRunner();
    for (const toolId of ['../etc/passwd', 'a b', '', undefined, 'app__../x']) {
      await assert.rejects(
        runner.execute(null, {
          toolId,
          toolDef: { id: toolId },
          args: {},
          toolContext: chatContext()
        }),
        refusal(TOOL_REFUSAL_CODES.INVALID_TOOL_ID)
      );
    }
    assert.equal(calls.length, 0);
  });

  it('resolved-tool: only a tool the caller resolved from what it offers runs', async () => {
    const { runner, calls } = spyRunner();
    // No definition: a name the caller never offered (a hallucinated or forged call).
    await assert.rejects(
      runner.execute(null, { toolId: 'lookup', args: {}, toolContext: chatContext() }),
      refusal(TOOL_REFUSAL_CODES.NOT_RESOLVED)
    );
    // A definition of another tool.
    await assert.rejects(
      runner.execute(null, {
        toolId: 'delete_all',
        toolDef: lookup,
        args: {},
        toolContext: chatContext()
      }),
      refusal(TOOL_REFUSAL_CODES.NOT_RESOLVED)
    );
    assert.equal(calls.length, 0);
    await runner.execute(null, {
      toolId: 'lookup',
      toolDef: lookup,
      args: {},
      toolContext: chatContext()
    });
    assert.equal(calls.length, 1);
  });

  it('approval-decided: a caller states who decides the approval of a call, or it is refused', async () => {
    const { runner, calls } = spyRunner();
    for (const approval of [undefined, 'none', 'auto']) {
      await assert.rejects(
        runner.execute(null, {
          toolId: 'lookup',
          toolDef: lookup,
          args: {},
          toolContext: chatContext({ approval })
        }),
        refusal(TOOL_REFUSAL_CODES.APPROVAL_UNDECIDED)
      );
    }
    assert.equal(calls.length, 0);
    assert.deepEqual([...APPROVAL_DECIDERS], ['seam', 'refuse', 'caller']);
  });

  it('approval-refused-nobody: a gated tool where nobody can approve is refused with APPROVAL_REQUIRED_NO_USER', async () => {
    const { runner, calls } = spyRunner();
    const gated = { id: 'jira_comment', approval: 'always' };
    const open = { id: 'lookup' };
    const gateway = { origin: 'mcp', approval: 'refuse', argsFrom: 'caller', principal: USER };
    await assert.rejects(
      runner.execute(null, { toolId: gated.id, toolDef: gated, args: {}, toolContext: gateway }),
      refusal(APPROVAL_ERROR_CODES.APPROVAL_REQUIRED_NO_USER)
    );
    // The platform default gates every tool: an open tool is refused too.
    await assert.rejects(
      runner.execute(null, {
        toolId: open.id,
        toolDef: open,
        args: {},
        toolContext: { ...gateway, platform: { toolApproval: { defaults: { default: 'always' } } } }
      }),
      refusal(APPROVAL_ERROR_CODES.APPROVAL_REQUIRED_NO_USER)
    );
    assert.equal(calls.length, 0);
    await runner.execute(null, { toolId: open.id, toolDef: open, args: {}, toolContext: gateway });
    // Where the run's approval seam decided (it runs before the call), the runner does not ask again.
    await runner.execute(null, {
      toolId: gated.id,
      toolDef: gated,
      args: {},
      toolContext: chatContext()
    });
    assert.deepEqual(
      calls.map(call => call.toolId),
      ['lookup', 'jira_comment']
    );
  });

  it('page-read-cap: past the turn cap the gate answers a page read itself', async () => {
    const { runner, calls } = spyRunner();
    const reader = { id: 'read_url' };
    const pageReads = createPageReadGate(1);
    const read = () =>
      runner.execute(null, {
        toolId: 'read_url',
        toolDef: reader,
        args: { url: 'https://example.com' },
        toolContext: chatContext({ pageReads })
      });
    assert.deepEqual(await read(), { ok: true });
    const capped = await read();
    assert.equal(capped.code, PAGE_READ_LIMIT_CODE);
    assert.equal(calls.length, 1);
    // Opt-in: a caller without a gate (a single gateway call) is not capped.
    await runner.execute(null, {
      toolId: 'read_url',
      toolDef: reader,
      args: {},
      toolContext: { origin: 'mcp', approval: 'caller', argsFrom: 'caller', principal: USER }
    });
    assert.equal(calls.length, 2);
  });

  it('reserved-keys-caller: arguments of an external caller never carry iHub context', async () => {
    const { runner, calls } = spyRunner();
    const forged = Object.fromEntries(
      RESERVED_TOOL_CONTEXT_KEYS.map(key => [key, `forged-${key}`])
    );
    await runner.execute(null, {
      toolId: 'lookup',
      toolDef: lookup,
      args: { q: 'x', ...forged, user: { id: 'bob' } },
      toolContext: {
        origin: 'mcp',
        approval: 'caller',
        argsFrom: 'caller',
        principal: USER,
        chatId: 'mcp-1'
      }
    });
    const { params } = calls[0];
    assert.equal(params.user, USER);
    assert.equal(params.chatId, 'mcp-1');
    assert.equal(params.q, 'x');
    for (const key of RESERVED_TOOL_CONTEXT_KEYS.filter(k => !['user', 'chatId'].includes(k))) {
      assert.equal(key in params, false, `${key} was passed through`);
    }
  });

  it('reserved-keys-model: a model cannot set iHub context, except a parameter the tool itself declares', async () => {
    const { runner, calls } = spyRunner();
    const workflow = workflowToolDef('report');
    // A workflow started from the chat: before, `runId` named the execution
    // and `_fileData` / `_chatHistory` / `passthrough` reached the workflow.
    await runner.execute(null, {
      toolId: workflow.id,
      toolDef: workflow,
      args: {
        input: 'go',
        runId: 'wf-chosen-by-the-model',
        _fileData: [{ name: 'fake.pdf' }],
        _chatHistory: [{ role: 'user', content: 'fake' }],
        passthrough: true,
        user: { id: 'bob' },
        appConfig: { id: 'other' },
        integrationScopes: { search: 'other' }
      },
      toolContext: chatContext({ chatStored: true })
    });
    const params = calls[0].params;
    assert.equal(params.input, 'go');
    for (const key of ['runId', '_fileData', '_chatHistory', 'passthrough']) {
      assert.equal(key in params, false, `${key} was passed through`);
    }
    assert.equal(params.user, USER);
    assert.equal(params.appConfig, APP);
    assert.deepEqual(params.integrationScopes, { search: 'profile-a' });
    // The evidence tools declare `runId` themselves: it stays theirs.
    const evidence = {
      id: 'evidence_collect',
      parameters: { type: 'object', properties: { runId: { type: 'string' } } }
    };
    await runner.execute(null, {
      toolId: evidence.id,
      toolDef: evidence,
      args: { runId: 'run-7', user: { id: 'bob' } },
      toolContext: chatContext()
    });
    assert.equal(calls[1].params.runId, 'run-7');
    assert.equal(calls[1].params.user, USER);
    // A passthrough call keeps no reserved key from the model, even one the
    // tool declares: the passthrough seam always dropped the model's `runId`.
    const declaring = {
      id: 'evidence_stream',
      passthrough: true,
      parameters: {
        type: 'object',
        properties: {
          runId: { type: 'string' },
          _fileData: { type: 'array' },
          _chatHistory: { type: 'array' },
          turnSkills: { type: 'object' },
          q: { type: 'string' }
        }
      }
    };
    await runner.execute(null, {
      toolId: declaring.id,
      toolDef: declaring,
      args: {
        q: 'x',
        runId: 'another-run',
        _fileData: [{ name: 'fake.pdf' }],
        _chatHistory: [{ role: 'user', content: 'fake' }],
        turnSkills: { forged: true }
      },
      toolContext: {
        origin: 'chat',
        approval: 'seam',
        principal: USER,
        chatId: 'chat-1',
        passthrough: true,
        appConfig: APP
      }
    });
    const passthrough = calls[2].params;
    assert.equal(passthrough.q, 'x');
    assert.equal(passthrough.passthrough, true);
    for (const key of ['runId', '_fileData', '_chatHistory', 'turnSkills']) {
      assert.equal(key in passthrough, false, `${key} was passed through`);
    }
  });

  it('trusted-context: the context of each caller is set after the arguments and always wins', () => {
    const turnSkills = { note() {} };
    const chat = buildToolParams({
      toolId: 'workflow_report',
      toolDef: { id: 'workflow_report' },
      args: { input: 'go' },
      toolContext: chatContext({ turnSkills, clientTimezone: 'Europe/Berlin', chatStored: false })
    });
    assert.deepEqual(Object.keys(chat), [
      'language',
      'input',
      'chatId',
      'user',
      'appConfig',
      'integrationScopes',
      'turnSkills',
      'clientTimezone',
      '_chatStored'
    ]);
    assert.equal(chat._chatStored, false);
    const passthrough = buildToolParams({
      toolId: 'workflow_report',
      toolDef: { id: 'workflow_report' },
      args: { input: 'go' },
      toolContext: {
        origin: 'chat',
        approval: 'seam',
        principal: USER,
        chatId: 'chat-1',
        passthrough: true,
        appConfig: APP,
        integrationScopes: {},
        fileData: [{ name: 'upload.pdf' }],
        chatStored: true
      }
    });
    assert.deepEqual(Object.keys(passthrough), [
      'input',
      'chatId',
      'user',
      'passthrough',
      'appConfig',
      'integrationScopes',
      '_fileData',
      '_chatStored'
    ]);
    // Workflow plumbing only goes to a workflow.
    const plain = buildToolParams({
      toolId: 'lookup',
      toolDef: lookup,
      args: {},
      toolContext: chatContext({ chatStored: true, fileData: [{}] })
    });
    assert.equal('_chatStored' in plain, false);
    assert.equal('_fileData' in plain, false);
    // Whether the chat is stored is iHub's to say, never the arguments': a
    // caller that vouches for no stored chat (MCP, A2A, an app MCP or A2A
    // runs) gets `false`, whatever a model or a client put in `_chatStored`,
    // so a workflow never links its execution to a chat that does not exist.
    for (const toolContext of [
      { origin: 'mcp', approval: 'caller', argsFrom: 'caller', principal: USER, chatId: 'mcp-1' },
      { origin: 'subagent', approval: 'seam', principal: USER, chatId: 'agent:x', appConfig: APP }
    ]) {
      const forged = buildToolParams({
        toolId: 'workflow_report',
        toolDef: { id: 'workflow_report' },
        args: { input: 'go', _chatStored: true },
        toolContext
      });
      assert.equal(forged._chatStored, false, toolContext.origin);
    }
    // An unknown timezone is not set: the model's own default may stand.
    assert.equal(
      buildToolParams({
        toolId: 'lookup',
        toolDef: lookup,
        args: { clientTimezone: 'UTC' },
        toolContext: chatContext()
      }).clientTimezone,
      'UTC'
    );
  });

  it('chat-tool-selection: the tools the user switched on for the chat reach the tool from the context, never from the arguments', () => {
    const selection = { tools: ['web_search'], webSearch: true };
    const chat = buildToolParams({
      toolId: 'schedule_task',
      toolDef: { id: 'schedule_task' },
      args: { chatToolSelection: { tools: ['forged'] } },
      toolContext: chatContext({ chatToolSelection: selection })
    });
    assert.equal(chat.chatToolSelection, selection);
    // A sub-agent's call vouches for no chat selection; the model cannot add one.
    const subagent = buildToolParams({
      toolId: 'schedule_task',
      toolDef: { id: 'schedule_task' },
      args: { chatToolSelection: { tools: ['forged'] } },
      toolContext: chatContext({ origin: 'subagent', chatToolSelection: null })
    });
    assert.equal(subagent.chatToolSelection, null);
    const mcp = buildToolParams({
      toolId: 'schedule_task',
      toolDef: { id: 'schedule_task' },
      args: { chatToolSelection: { tools: ['forged'] } },
      toolContext: { origin: 'mcp', approval: 'caller', argsFrom: 'caller', principal: USER }
    });
    assert.equal('chatToolSelection' in mcp, false);
  });

  it('language: a model may name the language of its call; the language an external caller vouches for wins', () => {
    const model = buildToolParams({
      toolId: 'lookup',
      toolDef: lookup,
      args: { language: 'fr' },
      toolContext: chatContext()
    });
    assert.equal(model.language, 'fr');
    assert.equal(
      buildToolParams({ toolId: 'lookup', toolDef: lookup, args: {}, toolContext: chatContext() })
        .language,
      'de'
    );
    const caller = buildToolParams({
      toolId: 'workflow_report',
      toolDef: { id: 'workflow_report' },
      args: { input: 'go', language: 'fr' },
      toolContext: { origin: 'a2a', approval: 'caller', argsFrom: 'caller', language: 'en' }
    });
    assert.equal(caller.language, 'en');
    // The MCP gateway vouches for no language: a client's `language` argument
    // reaches the tool as before the runner, and no default is added.
    const mcp = buildToolParams({
      toolId: 'jira_search',
      toolDef: { id: 'jira_search' },
      args: { q: 'x', language: 'fr' },
      toolContext: { origin: 'mcp', approval: 'refuse', argsFrom: 'caller', principal: USER }
    });
    assert.equal(mcp.language, 'fr');
    const mcpWithout = buildToolParams({
      toolId: 'jira_search',
      toolDef: { id: 'jira_search' },
      args: { q: 'x' },
      toolContext: { origin: 'mcp', approval: 'refuse', argsFrom: 'caller', principal: USER }
    });
    assert.equal('language' in mcpWithout, false);
  });

  it('argument-repair: a raw model call is repaired when the caller hands no parsed arguments', async () => {
    const { runner, calls } = spyRunner();
    await runner.execute(
      { id: 'c1', function: { name: 'lookup', arguments: 'Here: {"q": "claims"} ok' } },
      { toolId: 'lookup', toolDef: lookup, toolContext: chatContext() }
    );
    assert.equal(calls[0].params.q, 'claims');
    // A missing closing brace.
    await runner.execute(
      { id: 'c0', function: { name: 'lookup', arguments: '{"q": "files"' } },
      { toolId: 'lookup', toolDef: lookup, toolContext: chatContext() }
    );
    assert.equal(calls[1].params.q, 'files');
    calls.shift();
    // Parsed arguments win over the raw text.
    await runner.execute(
      { id: 'c2', function: { name: 'lookup', arguments: '{"q":"raw"}' } },
      { toolId: 'lookup', toolDef: lookup, args: { q: 'parsed' }, toolContext: chatContext() }
    );
    assert.equal(calls[1].params.q, 'parsed');
  });

  it('abort-signal: the caller abort signal and the MCP App sink reach the tool', async () => {
    const { runner, calls } = spyRunner();
    const controller = new AbortController();
    const onMcpAppResult = () => {};
    await runner.execute(null, {
      toolId: 'lookup',
      toolDef: lookup,
      args: {},
      signal: controller.signal,
      toolContext: chatContext({ onMcpAppResult })
    });
    assert.equal(calls[0].options.signal, controller.signal);
    assert.equal(calls[0].options.onMcpAppResult, onMcpAppResult);
    // A caller without either passes no options.
    await runner.execute(null, {
      toolId: 'lookup',
      toolDef: lookup,
      args: {},
      toolContext: { origin: 'mcp', approval: 'caller', argsFrom: 'caller', principal: USER }
    });
    assert.deepEqual(calls[1].options, {});
  });

  it('idempotency-key: the key of the loop reaches the tool, never its parameters', async () => {
    const { runner, calls } = spyRunner();
    await runner.execute(null, {
      toolId: 'lookup',
      toolDef: lookup,
      args: { idempotencyKey: 'from-the-model' },
      idempotencyKey: 'chat-1:call_1',
      toolContext: chatContext()
    });
    assert.equal(calls[0].options.idempotencyKey, 'chat-1:call_1');
    assert.equal(calls[0].params.idempotencyKey, 'from-the-model', 'an argument stays an argument');
    await runner.execute(null, {
      toolId: 'lookup',
      toolDef: lookup,
      args: {},
      idempotencyKey: '',
      toolContext: chatContext()
    });
    assert.equal('idempotencyKey' in calls[1].options, false);
  });

  it('display: a call is logged with the closed-set display fields, never its title or the clear user', async () => {
    const logger = (await import('../../utils/logger.js')).default;
    const seen = [];
    const original = logger.info;
    logger.info = (message, meta) => {
      if (message === 'Tool call') seen.push(meta);
    };
    try {
      const { runner } = spyRunner();
      const integrationTool = {
        id: 'jira_search',
        _integration: { instanceId: 'jira', action: 'search', actionTitle: 'Search issues' }
      };
      await runner.execute(null, {
        toolId: integrationTool.id,
        toolDef: integrationTool,
        args: {},
        toolContext: { origin: 'mcp', approval: 'caller', argsFrom: 'caller', principal: USER }
      });
      const { toolDisplayOf, startedDisplayOf } = await import('../../utils/toolDisplay.js');
      assert.equal(seen.length, 1);
      assert.equal(seen[0].origin, 'mcp');
      // The caller is named as telemetry.spans.userIdMode allows: by default
      // a pseudonym, never the login in clear.
      assert.equal(seen[0].userId, undefined);
      assert.equal(JSON.stringify(seen[0]).includes('alice'), false);
      const display = toolDisplayOf(integrationTool);
      for (const key of ['activityKind', 'activityOrigin']) {
        assert.deepEqual(seen[0][key], display[key], key);
      }
      // The title (and the integration label) are free text: on the run events, not in logs.
      assert.equal(startedDisplayOf(integrationTool).title, 'Search issues');
      assert.equal('title' in seen[0], false);
      assert.equal('integration' in seen[0], false);
      assert.equal(JSON.stringify(seen[0]).includes('Search issues'), false);
    } finally {
      logger.info = original;
    }
  });

  it('workflow-prefix: the runner knows a workflow tool by the catalog prefix', () => {
    assert.equal(workflowToolDef('x').id, `${WORKFLOW_TOOL_ID_PREFIX}x`);
  });
});

describe('tool runner checks that stay in runTool (S10)', () => {
  const WORKFLOW = {
    id: 'summarize-report',
    name: { en: 'Summarize report' },
    enabled: true,
    chatIntegration: { enabled: true },
    nodes: [],
    edges: []
  };
  const runner = new ToolRunner();
  const caller = user => ({
    origin: 'mcp',
    approval: 'caller',
    argsFrom: 'caller',
    principal: user
  });

  // A system skill that brings `create_pdf` (its SKILL.md ships in
  // server/systemSkills/pdf) and a regular skill: each check has a skill it
  // can grant or refuse.
  const SKILLS = [
    {
      name: 'pdf',
      isSystem: true,
      providedTools: ['create_pdf', 'preview_pdf'],
      enabled: true
    },
    { name: 'secret-skill', enabled: true }
  ];
  const withSkills = (id, skills) => ({ id, permissions: { skills: new Set(skills) } });

  before(() => {
    configCache.getPlatform = () => ({ defaultLanguage: 'en' });
    configCache.getSources = () => ({ data: [] });
    configCache.getSkills = () => ({ data: SKILLS, etag: 'e' });
    configCache.getFeatures = () => ({ skills: true });
    configCache.setCacheEntry('config/workflows.json', [WORKFLOW]);
    mcpClientManager.listAllTools = async () => [];
    a2aClientManager.listAllTools = async () => [];
  });

  it('tool-exists: a tool that is neither built in nor installed is not found', async () => {
    await assert.rejects(
      runner.execute(null, {
        toolId: 'no_such_tool',
        toolDef: { id: 'no_such_tool' },
        args: {},
        toolContext: caller(USER)
      }),
      /Tool no_such_tool not found/
    );
  });

  it('workflow-access: a workflow runs only for a principal whose groups grant it', async () => {
    const toolDef = workflowToolDef(WORKFLOW.id, WORKFLOW);
    const outsider = { id: 'user-3', permissions: { workflows: new Set(['other']) } };
    await assert.rejects(
      runner.execute(null, {
        toolId: toolDef.id,
        toolDef,
        args: { input: 'go' },
        toolContext: caller(outsider)
      }),
      /not found/
    );
  });

  it('system-skill-permission: a system skill tool runs only for a user with the skill', async () => {
    const createPdf = user =>
      runner.execute(null, {
        toolId: 'create_pdf',
        toolDef: { id: 'create_pdf' },
        // No content: an entitled call fails in the tool itself, before any rendering.
        args: { title: 't' },
        toolContext: caller(user)
      });
    for (const user of [
      withSkills('user-1', []),
      withSkills('user-2', ['secret-skill']),
      { id: 'user-3' }
    ]) {
      await assert.rejects(createPdf(user), /Tool create_pdf is not available/, user.id);
    }
    // The control: a user granted the skill gets past the check, into the tool.
    for (const user of [withSkills('user-4', ['pdf']), withSkills('user-5', ['*'])]) {
      const answer = await createPdf(user);
      assert.equal(answer?.success, false, user.id);
      assert.match(JSON.stringify(answer), /markdown/, user.id);
    }
  });

  it('skill-usable: a skill the app or the user may not use is answered like a missing one', async () => {
    const activate = (skillName, { user, skills }) =>
      runner.execute(null, {
        toolId: 'activate_skill',
        toolDef: { id: 'activate_skill' },
        args: { skill_name: skillName },
        toolContext: {
          origin: 'chat',
          approval: 'seam',
          principal: user,
          appConfig: { id: 'writer', skills, skillSettings: { enabled: true } }
        }
      });
    const missing = name => new RegExp(`Skill '${name}' not found or could not be loaded`);
    // The app does not list the skill: refused, whatever the user may use.
    assert.match(
      String(await activate('pdf', { user: withSkills('user-1', ['*']), skills: [] })),
      missing('pdf')
    );
    assert.match(
      String(
        await activate('secret-skill', {
          user: withSkills('user-1', ['*']),
          skills: ['pdf']
        })
      ),
      missing('secret-skill')
    );
    // The app lists it, the user may not use it: refused the same way.
    assert.match(
      String(
        await activate('pdf', { user: withSkills('user-2', ['secret-skill']), skills: ['pdf'] })
      ),
      missing('pdf')
    );
    // The control: the app lists it and the user may use it, so it loads.
    const loaded = String(
      await activate('pdf', { user: withSkills('user-3', ['pdf']), skills: ['pdf'] })
    );
    assert.doesNotMatch(loaded, missing('pdf'));
    assert.match(loaded, /create_pdf/);
  });
});

describe('the passthrough seam runs through the tool runner', () => {
  it('passthrough-context: a passthrough call carries the chat context and the upload of a workflow', async () => {
    const { chatPassthroughOptions } = await import('../../services/chat/chatSeams.js');
    const { runner, calls } = spyRunner({ result: 'streamed answer' });
    const options = chatPassthroughOptions({
      chatId: 'chat-1',
      chatStored: true,
      user: USER,
      app: APP,
      userFileData: [{ name: 'upload.pdf' }],
      streaming: false,
      buildLogData: () => ({}),
      logInteraction: async () => {},
      toolRunner: runner,
      language: 'de'
    });
    const controller = new AbortController();
    const toolDef = { id: 'workflow_report', passthrough: true };
    const response = await options.execute(
      {
        toolId: toolDef.id,
        toolDef,
        args: { input: 'go', runId: 'model-run', _chatHistory: [] },
        call: { id: 'c1' }
      },
      { signal: controller.signal }
    );
    assert.equal(response, 'streamed answer');
    const { params, options: runOptions } = calls[0];
    assert.equal(params.passthrough, true);
    assert.equal(params.user, USER);
    assert.equal(params.chatId, 'chat-1');
    assert.deepEqual(params._fileData, [{ name: 'upload.pdf' }]);
    assert.equal(params._chatStored, true);
    // The turn's language, as for the turn's other tools.
    assert.equal(params.language, 'de');
    assert.equal('runId' in params, false);
    assert.equal('_chatHistory' in params, false);
    assert.equal(runOptions.signal, controller.signal);
  });
});
