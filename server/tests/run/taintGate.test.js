// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The taint gate (#3785, `services/run/seams/taintGate.js`).
 *
 * - One case per cell of the table of #3785 (approval mode × kind of call),
 *   each with and without a standing grant: in a tainted run woken by a
 *   follow-up, an external write and any destructive call are parked before
 *   the grant is consulted; every other call is decided by the approval mode
 *   as before.
 * - The gate holds only gated runs: not an attended run, not a clean one, not
 *   a scheduled task's run.
 * - A legacy workflow tool counts as an external call of unknown effect.
 * - Only the one call a person approved passes, once; the tool runner then
 *   checks the run's rights again, so rights removed while it waited refuse it.
 * - Where nobody can be asked, a parked call is refused and never runs.
 * - The seam profile puts the gate before the approval seam.
 * - A chat turn of a tainted run says so on its result (the chat records it).
 * - A follow-up scheduled in a tainted run asks a person first, attended or not,
 *   whatever a grant says; in a clean run it is decided as before.
 *
 * Run: node --test server/tests/run/taintGate.test.js
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
// First: the audit log of the parked calls writes below a scratch contents directory.
import '../helpers/scratchContents.js';
import { approvalSeam } from '../../services/loop/seams/approvalSeam.js';
import {
  GATED_ORIGINS,
  PARKED_WRITE,
  TAINTED_WAKE,
  TOOL_PARKED,
  _resetParkedApprovals,
  forcedApproval,
  isGatedRun,
  isLegacyWorkflowTool,
  isTaintedWake,
  parkingDecision,
  taintGate,
  trustOfTool
} from '../../services/run/seams/taintGate.js';
import configCache from '../../configCache.js';
import { sourceIsOutside } from '../../services/workflow/v2/outsideContent.js';
import { adminNeverAsks } from '../../utils/toolApproval.js';
import { auditParkedCall } from '../../services/run/runAudit.js';
import { createRunContext, markRunTainted, withToolGrant } from '../../services/run/RunContext.js';
import { TOOL_REFUSAL_CODES, ToolRunner } from '../../services/run/ToolRunner.js';
import { build } from '../../services/run/seamProfiles.js';
import { completedTurnResult } from '../../services/run/hosts/ChatHost.js';

afterEach(() => _resetParkedApprovals());

const principal = { id: 'u1', groups: ['users'], permissions: { tools: ['*'] } };

/** A run context of the given origin, tainted unless said otherwise. */
function runOf({ origin = 'followup', tainted = true, grant = ['tool'] } = {}) {
  const run = withToolGrant(createRunContext({ principal, origin }), grant, {
    runId: `chat-gate-${origin}`
  });
  if (tainted) markRunTainted(run);
  return run;
}

/** The kinds of call, the columns of the table. */
const KINDS = {
  'read, internal': { sideEffect: 'read', dataFlow: 'internal' },
  'read, external': { sideEffect: 'read', dataFlow: 'external' },
  'write, internal': { sideEffect: 'write', dataFlow: 'internal' },
  'write, external': { sideEffect: 'write', dataFlow: 'external' },
  'unknown, external': { sideEffect: 'unknown', dataFlow: 'external' },
  'destructive, internal': { sideEffect: 'destructive', dataFlow: 'internal' },
  'destructive, external': { sideEffect: 'destructive', dataFlow: 'external' }
};

/**
 * What becomes of a call in each cell: `runs`, `asked` (the approval seam
 * asks, as configured) or `parked` (the gate). A grant turns `asked` into
 * `runs` and leaves `parked` as it is.
 */
const TABLE = {
  never: {
    'read, internal': 'runs',
    'read, external': 'runs',
    'write, internal': 'runs',
    'write, external': 'parked',
    'unknown, external': 'parked',
    'destructive, internal': 'parked',
    'destructive, external': 'parked'
  },
  writes: {
    'read, internal': 'runs',
    'read, external': 'runs',
    'write, internal': 'asked',
    'write, external': 'parked',
    'unknown, external': 'parked',
    'destructive, internal': 'parked',
    'destructive, external': 'parked'
  },
  always: {
    'read, internal': 'asked',
    'read, external': 'asked',
    'write, internal': 'asked',
    'write, external': 'parked',
    'unknown, external': 'parked',
    'destructive, internal': 'parked',
    'destructive, external': 'parked'
  }
};

/** The gate and the approval seam of a run, in the order the profile builds them. */
function seamsOf({
  run,
  mode,
  kind,
  granted,
  approvedCall = null,
  approvedAction = null,
  hasConsent
}) {
  const raised = [];
  const gate = taintGate({
    run,
    approvedCall,
    approvedAction,
    ...(hasConsent ? { hasConsent } : {}),
    resolveTrust: async () => KINDS[kind],
    raise: async (info, ctx, policy) => {
      raised.push({ by: 'gate', policy });
      return { id: `i-${raised.length}` };
    }
  });
  const approval = approvalSeam({
    resolvePolicy: () => ({ approval: mode, ...KINDS[kind], sideEffectSource: 'declared' }),
    isGranted: () => granted,
    raise: async () => {
      raised.push({ by: 'approval' });
      return { id: `i-${raised.length}` };
    }
  });
  return { seams: [gate, approval], raised };
}

/** Run the seams' preTool in order, as the loop does, until one handles the call. */
async function decide(seams, info, ctx = {}) {
  for (const seam of seams) {
    const out = await seam.preTool?.(ctx, info);
    if (out?.handled) return out;
  }
  return null;
}

const infoOf = (args = { to: 'a@example.com' }) => ({
  toolId: 'tool',
  name: 'tool',
  toolDef: { id: 'tool' },
  call: { id: 'call-1' },
  args
});

describe('the table of #3785, in a tainted run woken by a follow-up', () => {
  for (const [mode, row] of Object.entries(TABLE)) {
    for (const [kind, expected] of Object.entries(row)) {
      for (const granted of [false, true]) {
        const outcome = expected === 'asked' && granted ? 'runs' : expected;
        it(`mode ${mode}, ${kind}, ${granted ? 'with' : 'without'} a grant: ${outcome}`, async () => {
          const { seams, raised } = seamsOf({ run: runOf(), mode, kind, granted });
          const out = await decide(seams, infoOf());
          if (outcome === 'runs') {
            assert.equal(out, null);
            assert.deepEqual(raised, []);
            return;
          }
          assert.equal(out.terminate.finishReason, 'approval');
          assert.equal(raised.length, 1);
          if (outcome === 'parked') {
            assert.equal(raised[0].by, 'gate');
            assert.equal(raised[0].policy.parked, true);
            assert.equal(JSON.parse(out.message.content).reason, PARKED_WRITE);
          } else {
            assert.equal(raised[0].by, 'approval');
          }
        });
      }
    }
  }
});

describe('which runs the gate holds', () => {
  const EXTERNAL_WRITE = 'write, external';

  it('every gated origin, once tainted', async () => {
    assert.deepEqual([...GATED_ORIGINS], ['followup', 'child_report', 'handoff', 'webhook']);
    for (const origin of GATED_ORIGINS) {
      const { seams, raised } = seamsOf({
        run: runOf({ origin }),
        mode: 'never',
        kind: EXTERNAL_WRITE,
        granted: true
      });
      await decide(seams, infoOf());
      assert.equal(raised[0]?.by, 'gate', origin);
    }
  });

  it('not a clean run, not an attended one, not a scheduled task', async () => {
    const clean = runOf({ tainted: false });
    const attended = runOf({ origin: 'person' });
    const scheduledRun = withToolGrant(
      createRunContext({ principal, origin: 'schedule', schedule: { taskId: 't', runId: 'r' } }),
      ['tool'],
      { runId: 'chat-gate-schedule' }
    );
    markRunTainted(scheduledRun);
    for (const run of [clean, attended, scheduledRun]) {
      assert.equal(isGatedRun(run), false);
      const { seams } = seamsOf({ run, mode: 'never', kind: EXTERNAL_WRITE, granted: false });
      assert.equal(await decide(seams, infoOf()), null);
    }
  });

  it('a step of a workflow on a schedule, once it read content from outside', () => {
    const step = createRunContext({ principal, origin: 'schedule', workflowStep: true });
    const run = withToolGrant(step, ['tool'], { runId: 'wf-exec-gate' });
    assert.equal(isGatedRun(run), false, 'clean');
    markRunTainted(run);
    assert.equal(isGatedRun(run), true);
    const byHand = createRunContext({ principal, workflowStep: true, taint: true });
    assert.equal(isGatedRun(byHand), false, 'a person started it');
  });

  /** A tainted scheduled run, of an agent or of a plain task. */
  const scheduledOf = agentId => {
    const run = withToolGrant(
      createRunContext({
        principal,
        origin: 'schedule',
        schedule: { taskId: 't', runId: 'r' },
        agentId
      }),
      ['tool'],
      { runId: `chat-gate-schedule-${agentId || 'plain'}` }
    );
    markRunTainted(run);
    return run;
  };

  it("a scheduled run of an agent: parked, unless the agent's consent covers it", async () => {
    const run = scheduledOf('agt_reporter');
    assert.equal(isGatedRun(run), true);
    const asked = [];
    const parked = seamsOf({
      run,
      mode: 'never',
      kind: EXTERNAL_WRITE,
      granted: true,
      hasConsent: async r => {
        asked.push(r.agentId);
        return false;
      }
    });
    await decide(parked.seams, infoOf());
    assert.equal(parked.raised[0]?.by, 'gate', "a task's always-allow does not pass it");
    assert.deepEqual(asked, ['agt_reporter'], 'the consent is read at the call');

    const consented = seamsOf({
      run,
      mode: 'never',
      kind: EXTERNAL_WRITE,
      granted: true,
      hasConsent: async () => true
    });
    assert.equal(await decide(consented.seams, infoOf()), null);
    assert.deepEqual(consented.raised, []);
    // The tool runner lets exactly that call through, once.
    const trust = KINDS[EXTERNAL_WRITE];
    assert.equal(parkingDecision({ run, tool: trust, toolDef: { id: 'tool' } }), 'park');
  });

  it('the consent never lowers the approval an admin configured', async () => {
    const run = scheduledOf('agt_reporter');
    const { seams, raised } = seamsOf({
      run,
      mode: 'always',
      kind: EXTERNAL_WRITE,
      granted: false,
      hasConsent: async () => true
    });
    const out = await decide(seams, infoOf());
    assert.equal(out.terminate.finishReason, 'approval');
    assert.equal(raised[0].by, 'approval');
  });

  it('a run tainted mid-run is held from then on', async () => {
    const run = runOf({ tainted: false });
    const { seams, raised } = seamsOf({ run, mode: 'never', kind: EXTERNAL_WRITE, granted: true });
    assert.equal(await decide(seams, infoOf()), null);
    markRunTainted(run);
    await decide(seams, infoOf());
    assert.equal(raised[0]?.by, 'gate');
  });

  it('reads the run from the loop context when none is bound', async () => {
    const run = runOf();
    const gate = taintGate({
      resolveTrust: async () => KINDS[EXTERNAL_WRITE],
      raise: async () => ({ id: 'i-1' })
    });
    const out = await gate.preTool({ meta: { run } }, infoOf());
    assert.equal(out.terminate.finishReason, 'approval');
  });
});

describe('a legacy workflow tool', () => {
  it('counts as an external call of unknown effect, and is parked', async () => {
    assert.equal(isLegacyWorkflowTool({ id: 'workflow_onboarding', isWorkflowTool: true }), true);
    assert.equal(isLegacyWorkflowTool({ id: 'mail_send' }), false);
    const run = runOf();
    const gate = taintGate({ run, raise: async () => ({ id: 'i-1' }) });
    const out = await gate.preTool(
      {},
      {
        toolId: 'workflow_onboarding',
        name: 'workflow_onboarding',
        toolDef: { id: 'workflow_onboarding', isWorkflowTool: true, passthrough: true },
        call: { id: 'w-1' },
        args: {}
      }
    );
    assert.equal(out.terminate.finishReason, 'approval');
  });

  it('runs as before in a clean scheduled run', async () => {
    const run = withToolGrant(
      createRunContext({ principal, origin: 'schedule', schedule: { taskId: 't', runId: 'r' } }),
      ['workflow_onboarding'],
      { runId: 'chat-gate-wf' }
    );
    const gate = taintGate({ run, raise: async () => ({ id: 'i-1' }) });
    const out = await gate.preTool(
      {},
      {
        toolId: 'workflow_onboarding',
        name: 'workflow_onboarding',
        toolDef: { id: 'workflow_onboarding', isWorkflowTool: true },
        call: { id: 'w-1' },
        args: {}
      }
    );
    assert.equal(out, null);
  });
});

describe('what a tool is taken for', () => {
  it('takes a legacy workflow tool as untrusted input of unknown external effect', async () => {
    assert.deepEqual(await trustOfTool({ id: 'workflow_onboarding', isWorkflowTool: true }), {
      untrustedInput: true,
      sideEffect: 'unknown',
      dataFlow: 'external'
    });
  });

  it('takes a read only an MCP hint claims as an unknown effect, and parks it', async () => {
    const toolDef = {
      id: 'mcp_lookup',
      _mcp: { serverId: 's1', annotations: { readOnlyHint: true } }
    };
    const trust = await trustOfTool(toolDef);
    assert.equal(trust.sideEffect, 'unknown');
    assert.equal(trust.dataFlow, 'external');
    assert.equal(forcedApproval(trust), true);
  });

  it('keeps a destructive or write hint as it is', async () => {
    const destructive = await trustOfTool({
      id: 'mcp_drop',
      _mcp: { serverId: 's1', annotations: { destructiveHint: true } }
    });
    assert.equal(destructive.sideEffect, 'destructive');
    const write = await trustOfTool({
      id: 'mcp_put',
      _mcp: { serverId: 's1', annotations: { readOnlyHint: false } }
    });
    assert.equal(write.sideEffect, 'write');
  });

  it("keeps a read iHub's own tool declares", async () => {
    const trust = await trustOfTool({ id: 'lookup', sideEffect: 'read' });
    assert.equal(trust.sideEffect, 'read');
  });
});

describe('the approved call', () => {
  const kind = 'write, external';
  const mail = { id: 'tool', sideEffect: 'write', dataFlow: 'external' };
  const runnerWith = () => {
    const calls = [];
    const runner = new ToolRunner({
      runTool: async toolId => {
        calls.push(toolId);
        return 'sent';
      }
    });
    return { runner, calls };
  };
  const execute = (runner, run, toolDef = mail) =>
    runner.execute(
      { id: 'call-1' },
      { toolId: toolDef.id, toolDef, args: {}, toolContext: { approval: 'seam', run } }
    );

  it('passes once, with exactly the approved arguments, and the runner runs it once', async () => {
    const run = runOf();
    const approvedCall = { callId: 'call-1', args: { to: 'a@example.com' } };
    const { seams } = seamsOf({ run, mode: 'never', kind, granted: false, approvedCall });
    assert.equal(await decide(seams, infoOf()), null, 'the approved call passes');
    const { runner, calls } = runnerWith();
    assert.equal(await execute(runner, run), 'sent');
    assert.deepEqual(calls, ['tool']);
    // Not twice.
    await assert.rejects(execute(runner, run), { code: TOOL_REFUSAL_CODES.PARKED });
    const again = await decide(seams, infoOf());
    assert.equal(again.terminate.finishReason, 'approval');
  });

  it('other arguments than the approved ones are parked again', async () => {
    const run = runOf();
    const approvedCall = { callId: 'call-1', args: { to: 'a@example.com' } };
    const { seams, raised } = seamsOf({ run, mode: 'never', kind, granted: false, approvedCall });
    await decide(seams, infoOf({ to: 'b@example.com' }));
    assert.equal(raised[0]?.by, 'gate');
  });

  it('rights removed while it waited refuse it: nothing is sent', async () => {
    const approvedCall = { callId: 'call-1', args: { to: 'a@example.com' } };
    // The run that continues after the approval no longer holds the tool.
    const run = runOf({ grant: [] });
    const { seams } = seamsOf({ run, mode: 'never', kind, granted: false, approvedCall });
    assert.equal(await decide(seams, infoOf()), null);
    const { runner, calls } = runnerWith();
    await assert.rejects(execute(runner, run), { code: TOOL_REFUSAL_CODES.NOT_GRANTED });
    assert.deepEqual(calls, []);
  });

  it('a call that never passed the gate is held by the runner', async () => {
    const run = runOf();
    const { runner, calls } = runnerWith();
    await assert.rejects(execute(runner, run), { code: TOOL_REFUSAL_CODES.PARKED });
    assert.deepEqual(calls, []);
  });
});

describe('the approved action of a run that continues with a new turn (a scheduled run)', () => {
  const kind = 'write, external';
  const approvedAction = { toolId: 'tool', args: { to: 'a@example.com' } };
  const callOf = (id, args = { to: 'a@example.com' }) => ({ ...infoOf(args), call: { id } });

  it('passes a new call to the same tool with exactly the approved arguments, once', async () => {
    const run = runOf({ origin: 'webhook' });
    const { seams, raised } = seamsOf({ run, mode: 'never', kind, granted: false, approvedAction });
    assert.equal(await decide(seams, callOf('call-new')), null, 'the approved action passes');
    const { runner, calls } = (() => {
      const ran = [];
      return {
        runner: new ToolRunner({
          runTool: async toolId => {
            ran.push(toolId);
            return 'sent';
          }
        }),
        calls: ran
      };
    })();
    const toolDef = { id: 'tool', sideEffect: 'write', dataFlow: 'external' };
    assert.equal(
      await runner.execute(
        { id: 'call-new' },
        { toolId: 'tool', toolDef, args: {}, toolContext: { approval: 'seam', run } }
      ),
      'sent'
    );
    assert.deepEqual(calls, ['tool']);
    const again = await decide(seams, callOf('call-again'));
    assert.equal(again.terminate.finishReason, 'approval', 'not a second time');
    assert.equal(raised[0]?.by, 'gate');
  });

  it('parks other arguments, and a call to another tool', async () => {
    const run = runOf({ origin: 'webhook' });
    const other = seamsOf({ run, mode: 'never', kind, granted: false, approvedAction });
    await decide(other.seams, callOf('call-x', { to: 'everyone@example.com' }));
    assert.equal(other.raised[0]?.by, 'gate');
    const elsewhere = seamsOf({
      run,
      mode: 'never',
      kind,
      granted: false,
      approvedAction: { toolId: 'mailer', args: approvedAction.args }
    });
    await decide(elsewhere.seams, callOf('call-y'));
    assert.equal(elsewhere.raised[0]?.by, 'gate');
  });
});

describe('nobody can be asked', () => {
  it('a parked call is refused with TOOL_PARKED and never runs', async () => {
    const run = runOf();
    const denied = [];
    const gate = taintGate({
      run,
      resolveTrust: async () => KINDS['write, external'],
      onDenied: (info, ctx, payload) => denied.push(payload)
    });
    const out = await gate.preTool({}, infoOf());
    assert.equal(out.handled, true);
    assert.equal(out.terminate, undefined, 'the run goes on without the call');
    const payload = JSON.parse(out.message.content);
    assert.equal(payload.code, TOOL_PARKED);
    assert.equal(payload.reason, PARKED_WRITE);
    assert.equal(denied.length, 1);
  });
});

describe('forcedApproval', () => {
  it('forces any destructive call and an external call that writes or whose effect is unknown', () => {
    assert.equal(forcedApproval({ sideEffect: 'destructive', dataFlow: 'internal' }), true);
    assert.equal(forcedApproval({ sideEffect: 'write', dataFlow: 'external' }), true);
    assert.equal(forcedApproval({ sideEffect: 'unknown', dataFlow: 'external' }), true);
    assert.equal(forcedApproval({ sideEffect: 'unknown', dataFlow: 'internal' }), false);
    assert.equal(forcedApproval({ sideEffect: 'read', dataFlow: 'external' }), false);
    const neverAsk = true;
    assert.equal(
      forcedApproval({ sideEffect: 'write', dataFlow: 'external', neverAsk }),
      false,
      'an admin chose Never ask'
    );
    assert.equal(
      forcedApproval({ sideEffect: 'destructive', dataFlow: 'external', neverAsk }),
      true,
      'a deletion waits all the same'
    );
    assert.equal(forcedApproval({}), false, 'an unknown internal effect is the mode’s to decide');
  });
});

describe('the seam profile', () => {
  const bindings = run => ({
    chatId: 'c1',
    app: { id: 'a1' },
    principal,
    run,
    buildLogData: () => ({}),
    logInteraction: async () => {},
    toolRunner: new ToolRunner({ runTool: async () => null })
  });

  it('puts the taint gate first, before the approval seam', () => {
    const seams = build({ interactions: 'none', host: {}, bindings: bindings(runOf()) });
    assert.deepEqual(
      seams.slice(0, 2).map(seam => seam.name),
      ['taint-gate', 'approval']
    );
  });

  it('in a run whose owner answers, the gate asks the way the run brings, and lets the approved action pass', async () => {
    const raised = [];
    const owner = (extra = {}) =>
      build({
        interactions: 'owner',
        host: {},
        bindings: {
          ...bindings(runOf({ origin: 'webhook' })),
          approvalGate: approvalSeam({ resolvePolicy: () => ({ approval: 'never' }) }),
          taintRaise: async (info, ctx, policy) => {
            raised.push(policy);
            return { id: 'i-owner' };
          },
          ...extra
        }
      });
    const wipe = {
      toolId: 'wipe',
      name: 'wipe',
      toolDef: { id: 'wipe', sideEffect: 'destructive' },
      call: { id: 'c-1' },
      args: { all: true }
    };
    const out = await owner()[0].preTool({}, wipe);
    assert.equal(out.terminate.finishReason, 'approval');
    assert.equal(raised[0].parked, true);
    assert.equal(raised[0].reasonCode, PARKED_WRITE);
    const approved = owner({ taintApproved: { toolId: 'wipe', args: { all: true } } });
    assert.equal(await approved[0].preTool({}, { ...wipe, call: { id: 'c-2' } }), null);
  });

  it('where nobody can be asked, the gate refuses a parked call', async () => {
    const seams = build({ interactions: 'none', host: {}, bindings: bindings(runOf()) });
    const out = await seams[0].preTool(
      {},
      {
        toolId: 'wipe',
        name: 'wipe',
        toolDef: { id: 'wipe', sideEffect: 'destructive' },
        call: { id: 'c-1' },
        args: {}
      }
    );
    assert.equal(JSON.parse(out.message.content).code, TOOL_PARKED);
  });
});

describe('a chat turn of a tainted run', () => {
  it('says so on its result, which the chat stores as taintedAt', () => {
    const result = { status: 'completed', content: 'done' };
    const tainted = runOf({ origin: 'person' });
    assert.deepEqual(completedTurnResult({ result, run: tainted }), { ...result, tainted: true });
    const clean = runOf({ origin: 'person', tainted: false });
    assert.equal(completedTurnResult({ result, run: clean }), result);
  });
});

describe('the approval card of a parked call', () => {
  it('says why it was parked and offers no grant', async () => {
    const { chatApprovalOptions } = await import('../../services/chat/chatSeams.js');
    const raised = [];
    const options = chatApprovalOptions({
      chatId: 'c1',
      headless: false,
      grants: ['tool'],
      buildLogData: () => ({}),
      logInteraction: async () => {},
      interactionService: { raise: async interaction => (raised.push(interaction), interaction) },
      runLog: null
    });
    const info = infoOf();
    info.toolDef = { id: 'tool', name: 'Send mail' };
    await options.raise(
      info,
      { runId: 'r1', iteration: 1, messages: [] },
      {
        approval: 'always',
        sideEffect: 'write',
        dataFlow: 'external',
        approvalSource: 'taint',
        parked: true
      }
    );
    const { prompt } = raised[0];
    assert.deepEqual(prompt.displayData.grants, []);
    assert.equal(prompt.displayData.reason.code, PARKED_WRITE);
    assert.equal(prompt.displayData.reason.labelKey, 'activity.reasons.parkedWrite');
    assert.match(prompt.message, /read content from outside and nobody was present/);
    // An ordinary approval is unchanged.
    await options.raise(
      info,
      { runId: 'r1', iteration: 1, messages: [] },
      {
        approval: 'always',
        sideEffect: 'write',
        dataFlow: 'external'
      }
    );
    assert.equal(raised[1].prompt.displayData.reason, undefined);
    assert.equal(raised[1].prompt.displayData.grants, undefined);
  });
});

describe('a parked call is recorded', () => {
  it('tells onParked whether a person was asked', async () => {
    const parked = [];
    const run = runOf();
    const asking = taintGate({
      run,
      resolveTrust: async () => KINDS['write, external'],
      raise: async () => ({ id: 'i-1' }),
      onParked: entry => parked.push(entry)
    });
    const refusing = taintGate({
      run,
      resolveTrust: async () => KINDS['write, external'],
      onParked: entry => parked.push(entry)
    });
    await asking.preTool({}, infoOf());
    await refusing.preTool({}, infoOf());
    assert.deepEqual(
      parked.map(entry => [entry.toolId, entry.asked, entry.run === run]),
      [
        ['tool', true, true],
        ['tool', false, true]
      ]
    );
  });

  it('audits the call with the source of what woke the run', () => {
    const sourceOf = runOrigin =>
      auditParkedCall({ principal, toolId: 'tool', asked: true, runId: 'r1', runOrigin })?.source;
    assert.equal(sourceOf('webhook'), 'api');
    assert.equal(sourceOf('followup'), 'schedule');
    assert.equal(sourceOf('child_report'), 'web');
    assert.equal(sourceOf('handoff'), 'web');
  });

  it('counts tool_parked as a security event', async () => {
    const { SECURITY_EVENTS } = await import('../../telemetry/metrics.js');
    assert.ok(SECURITY_EVENTS.includes('tool_parked'));
  });
});

describe('a follow-up scheduled in a tainted run', () => {
  const followUp = Object.freeze({
    id: 'schedule_followup',
    sideEffect: 'write',
    dataFlow: 'internal',
    wakesChat: true,
    _shipped: true
  });
  const info = () => ({
    toolId: followUp.id,
    name: followUp.id,
    toolDef: followUp,
    call: { id: 'call-fu' },
    args: { at: '+1h', prompt: 'look again' }
  });
  const gateOf = (run, extra = {}) => {
    const raised = [];
    const gate = taintGate({
      run,
      resolveTrust: async () => ({ sideEffect: 'write', dataFlow: 'internal' }),
      raise: async (i, ctx, policy) => {
        raised.push(policy);
        return { id: 'i-fu' };
      },
      onParked: () => {},
      ...extra
    });
    return { gate, raised };
  };

  it('asks a person first in an attended chat, with its own reason', async () => {
    const run = runOf({ origin: 'person', grant: [followUp.id] });
    assert.equal(isGatedRun(run), false, 'an attended run is not gated otherwise');
    assert.equal(isTaintedWake(run, followUp), true);
    const { gate, raised } = gateOf(run);
    assert.equal(gate.mayTakeOver({}, info()), true);
    const out = await gate.preTool({}, info());
    assert.equal(out.terminate.finishReason, 'approval');
    assert.equal(raised[0].reasonCode, TAINTED_WAKE);
    assert.equal(raised[0].parked, true);
    assert.equal(JSON.parse(out.message.content).reason, TAINTED_WAKE);
  });

  it('is parked in a gated run too, and refused where nobody can be asked', async () => {
    const run = runOf({ origin: 'followup', grant: [followUp.id] });
    const { gate } = gateOf(run, { raise: null });
    const out = await gate.preTool({}, info());
    assert.equal(JSON.parse(out.message.content).code, TOOL_PARKED);
  });

  it('runs as before in a clean run', async () => {
    const run = runOf({ origin: 'person', tainted: false, grant: [followUp.id] });
    const { gate, raised } = gateOf(run);
    assert.equal(await gate.preTool({}, info()), null);
    assert.equal(raised.length, 0);
    assert.equal(parkingDecision({ run, tool: {}, toolDef: followUp }), 'run');
  });

  it('a tool an admin named the same is not a follow-up', () => {
    const run = runOf({ origin: 'person' });
    const named = { ...followUp, _shipped: undefined };
    assert.equal(isTaintedWake(run, named), false);
  });

  it('the runner holds it until the gate let the approved call through', async () => {
    const run = runOf({ origin: 'person', grant: [followUp.id] });
    assert.equal(
      parkingDecision({
        run,
        tool: { sideEffect: 'write', dataFlow: 'internal' },
        toolDef: followUp
      }),
      'park'
    );
    const calls = [];
    const runner = new ToolRunner({
      runTool: async toolId => {
        calls.push(toolId);
        return { id: 'fu-1' };
      }
    });
    const execute = () =>
      runner.execute(
        { id: 'call-fu' },
        { toolId: followUp.id, toolDef: followUp, args: {}, toolContext: { approval: 'seam', run } }
      );
    await assert.rejects(execute(), { code: TOOL_REFUSAL_CODES.PARKED });
    const { gate } = gateOf(run, {
      approvedCall: { callId: 'call-fu', args: { at: '+1h', prompt: 'look again' } }
    });
    assert.equal(await gate.preTool({}, info()), null, 'the approved call passes the gate');
    assert.deepEqual(await execute(), { id: 'fu-1' });
    assert.deepEqual(calls, [followUp.id]);
  });

  it('its approval card says why and offers no grant', async () => {
    const { chatApprovalOptions } = await import('../../services/chat/chatSeams.js');
    const raised = [];
    const options = chatApprovalOptions({
      chatId: 'c1',
      headless: false,
      grants: [followUp.id],
      buildLogData: () => ({}),
      logInteraction: async () => {},
      interactionService: { raise: async interaction => (raised.push(interaction), interaction) },
      runLog: null
    });
    await options.raise(
      { ...info(), toolDef: { ...followUp, name: 'Schedule follow-up' } },
      { runId: 'r1', iteration: 1, messages: [] },
      {
        approval: 'always',
        sideEffect: 'write',
        dataFlow: 'internal',
        approvalSource: 'taint',
        parked: true,
        reasonCode: TAINTED_WAKE
      }
    );
    const { prompt } = raised[0];
    assert.deepEqual(prompt.displayData.grants, []);
    assert.equal(prompt.displayData.reason.code, TAINTED_WAKE);
    assert.equal(prompt.displayData.reason.labelKey, 'activity.reasons.taintedWake');
    assert.match(prompt.message, /follow-up runs later without you/);
  });
});

describe('an admin’s Never ask', () => {
  const tool = (extra = {}) => ({
    id: 'jira__create',
    sideEffect: 'write',
    dataFlow: 'external',
    _integration: { instanceId: 'jira', action: 'create' },
    ...extra
  });
  const jira = approval => ({ id: 'jira', ...(approval ? { approval } : {}) });

  it('counts only where somebody chose it', () => {
    assert.equal(adminNeverAsks(tool(), jira()), false, 'no mode set is no choice');
    assert.equal(adminNeverAsks(tool(), jira({ content: 'company' })), false);
    assert.equal(adminNeverAsks(tool(), jira({ default: 'never' })), true);
    assert.equal(adminNeverAsks(tool(), jira({ actions: { create: 'never' } })), true);
    assert.equal(adminNeverAsks(tool(), jira({ actions: { other: 'never' } })), false);
    const allow = {
      toolApproval: { rules: { allow: ['integration:jira:**'] } }
    };
    assert.equal(adminNeverAsks(tool(), jira(), allow), false, 'a rule is no choice for this tool');
  });

  it('does not count where a stricter layer asks, nor for a deletion or an unreviewed action', () => {
    const never = jira({ default: 'never' });
    assert.equal(
      adminNeverAsks(tool(), jira({ default: 'writes', actions: { create: 'never' } })),
      false
    );
    assert.equal(
      adminNeverAsks(tool(), never, { toolApproval: { defaults: { external: 'writes' } } }),
      false
    );
    assert.equal(adminNeverAsks(tool({ sideEffect: 'destructive' }), never), false);
    const changed = tool({
      approval: 'never',
      approvalSource: 'newOrChanged',
      pendingReview: true
    });
    assert.equal(adminNeverAsks(changed, never), false);
  });

  it('reaches the gate from the stored installation, and so does whose documents iFinder holds', async t => {
    let installed = [];
    t.mock.method(configCache, 'getIntegrations', () => ({ data: { installed } }));
    assert.equal(forcedApproval(await trustOfTool(tool())), true);
    assert.equal(sourceIsOutside('ifinder'), false);
    assert.equal(sourceIsOutside('project'), false);
    installed = [jira({ default: 'never' }), { id: 'ifinder', approval: { content: 'outside' } }];
    assert.equal(forcedApproval(await trustOfTool(tool())), false);
    assert.equal(sourceIsOutside('ifinder'), true);
  });
});
