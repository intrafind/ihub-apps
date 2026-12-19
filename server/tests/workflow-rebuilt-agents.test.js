// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The two `claude-style-agent` workflows rebuilt on the new steps (#3784):
 * `checked-task` (for `claude-style-agent`) and `planned-research` (for
 * `claude-style-agent-phased`). The legacy files read their task from an
 * Agent Factory inbox; the rebuilds take it as a Start input.
 *
 * Each runs to its result on the new engine with a scripted model.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { workflowConfigSchema } from '../validators/workflowConfigSchema.js';
import { STEP_KINDS } from '../services/workflow/v2/steps/index.js';
import { createAgentStep } from '../services/workflow/v2/steps/AgentStep.js';
import { runToEnd, shipped } from './helpers/shippedStepsRun.js';

const REBUILT = {
  'checked-task': 'claude-style-agent',
  'planned-research': 'claude-style-agent-phased'
};

/**
 * A run service that answers each call with `answer(spec)` and records it.
 * The second call of a step with tools and a schema restates the answer.
 */
function scripted(answer) {
  const calls = [];
  return {
    calls,
    async runSegment(runId, spec) {
      if (spec.segment?.endsWith(':shape'))
        return { status: 'ok', runId, text: spec.values.answer };
      calls.push(spec);
      return { status: 'ok', runId, text: answer(spec, calls) };
    }
  };
}

const agentStep = service => ({ 'agent-step': createAgentStep({ runService: service }) });
const callsOf = (service, stepId) => service.calls.filter(call => call.stepId === stepId);

describe('the rebuilt agent workflows as shipped', () => {
  for (const [id, legacyId] of Object.entries(REBUILT)) {
    it(`${id} is a version 2 workflow of the step kinds only, next to ${legacyId}`, () => {
      const workflow = shipped(id);
      const parsed = workflowConfigSchema.safeParse(workflow);
      assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
      assert.equal(workflow.schemaVersion, 2);
      assert.equal(workflow.nodes, undefined);
      for (const step of workflow.steps) assert.ok(STEP_KINDS.includes(step.kind), step.kind);
      assert.equal(workflow.steps.find(step => step.kind === 'start').inputs.task.required, true);
      // Nothing of the Agent Factory inbox is left in what the model reads.
      assert.doesNotMatch(JSON.stringify(workflow.steps), /inbox|set_plan|update_task/i);
      const legacy = shipped(legacyId);
      assert.equal(legacy.schemaVersion, undefined);
      assert.ok(legacy.nodes.length > 0);
    });
  }
});

describe('checked-task', () => {
  /** A reviewer that finds a gap until round `passFrom`. */
  const model = passFrom =>
    scripted((spec, calls) => {
      if (spec.stepId === 'work') {
        const round = calls.filter(call => call.stepId === 'work').length;
        return `Draft ${round} on ${spec.values.task}.`;
      }
      if (spec.stepId === 'review') {
        const round = calls.filter(call => call.stepId === 'review').length;
        return round >= passFrom
          ? JSON.stringify({ verdict: 'pass', gaps: [] })
          : JSON.stringify({ verdict: 'fail', gaps: [`Gap ${round}`] });
      }
      throw new Error(`No answer for ${spec.stepId}`);
    });

  it('revises its own draft with the gaps of the review until the review passes', async () => {
    const service = model(3);
    const { state } = await runToEnd({
      workflow: shipped('checked-task'),
      startData: { task: 'Compare heat pumps' },
      executors: agentStep(service)
    });
    assert.equal(state.status, 'completed', JSON.stringify(state.error ?? state.steps));
    const work = callsOf(service, 'work');
    assert.equal(work.length, 3);
    for (const call of [...work, ...callsOf(service, 'review')]) {
      assert.deepEqual(call.tools, ['web-search']);
    }
    assert.equal(work[0].values.draft, undefined);
    assert.equal(work[1].values.draft, 'Draft 1 on Compare heat pumps.');
    assert.deepEqual(work[1].values.gaps, ['Gap 1']);
    assert.deepEqual(work[2].values.gaps, ['Gap 2']);
    assert.equal(callsOf(service, 'review')[2].values.draft, 'Draft 3 on Compare heat pumps.');
    assert.equal(state.results.answer.text, 'Draft 3 on Compare heat pumps.\n');
  });

  it('stops after six rounds with the last draft when the review never passes', async () => {
    const service = model(Infinity);
    const { state } = await runToEnd({
      workflow: shipped('checked-task'),
      startData: { task: 'Compare heat pumps' },
      executors: agentStep(service)
    });
    assert.equal(state.status, 'completed', JSON.stringify(state.error ?? state.steps));
    assert.equal(callsOf(service, 'work').length, 6);
    assert.equal(state.results.answer.text, 'Draft 6 on Compare heat pumps.\n');
  });
});

describe('planned-research', () => {
  const model = passFrom =>
    scripted((spec, calls) => {
      if (spec.stepId === 'plan') {
        return JSON.stringify({
          tasks: [
            { title: 'Background', description: 'Who she was.' },
            { title: 'Publications', description: 'What she wrote.' },
            { title: 'Quotes', description: 'What she said.' }
          ]
        });
      }
      if (spec.stepId === 'research') {
        return JSON.stringify({
          task: spec.values.title,
          findings: `${spec.values.number}/${spec.values.total}: ${spec.values.description}`,
          sources: [`https://example.org/${spec.values.number}`]
        });
      }
      if (spec.stepId === 'close-gaps') {
        const earlier = spec.values.earlier || [];
        const gaps = spec.values.gaps || [];
        return JSON.stringify({
          findings: [...earlier, ...gaps.map(gap => ({ gap, found: `Closed ${gap}`, sources: [] }))]
        });
      }
      if (spec.stepId === 'synthesize') {
        const round = calls.filter(call => call.stepId === 'synthesize').length;
        const tasks = spec.values.results.map(result => result.task).join(', ');
        const closed = (spec.values.gapFindings || []).map(entry => entry.found).join(', ');
        return `Report ${round}: ${tasks}${closed ? ` + ${closed}` : ''}`;
      }
      if (spec.stepId === 'review') {
        const round = calls.filter(call => call.stepId === 'review').length;
        return round >= passFrom
          ? JSON.stringify({ verdict: 'pass', gaps: [] })
          : JSON.stringify({ verdict: 'fail', gaps: [`gap ${round}`] });
      }
      throw new Error(`No answer for ${spec.stepId}`);
    });

  it('researches every planned task, then researches the gaps of the review and revises', async () => {
    const service = model(3);
    const { state } = await runToEnd({
      workflow: shipped('planned-research'),
      startData: { task: 'Ada Lovelace' },
      executors: agentStep(service)
    });
    assert.equal(state.status, 'completed', JSON.stringify(state.error ?? state.steps));
    const research = callsOf(service, 'research');
    assert.equal(research.length, 3);
    for (const call of research) {
      assert.deepEqual(call.tools, ['web-search']);
      assert.equal(call.values.request, 'Ada Lovelace');
    }
    const synthesize = callsOf(service, 'synthesize');
    assert.equal(synthesize.length, 3);
    assert.equal(synthesize[0].tools?.length ?? 0, 0);
    assert.equal(synthesize[1].values.draft, 'Report 1: Background, Publications, Quotes');
    assert.deepEqual(synthesize[1].values.gaps, ['gap 1']);
    // The gap research of every round is carried into the later ones.
    assert.equal(callsOf(service, 'close-gaps')[2].values.earlier.length, 1);
    assert.equal(
      state.results.report.text,
      'Report 3: Background, Publications, Quotes + Closed gap 1, Closed gap 2\n'
    );
  });

  it('stops after four rounds with the last report when the review never passes', async () => {
    const service = model(Infinity);
    const { state } = await runToEnd({
      workflow: shipped('planned-research'),
      startData: { task: 'Ada Lovelace' },
      executors: agentStep(service)
    });
    assert.equal(state.status, 'completed', JSON.stringify(state.error ?? state.steps));
    assert.equal(callsOf(service, 'synthesize').length, 4);
    assert.match(state.results.report.text, /^Report 4: /);
  });
});
