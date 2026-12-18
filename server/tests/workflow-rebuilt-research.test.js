// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The research workflows that run without a person, rebuilt on the new steps
 * (#3774, slice F): `autonomous-research` (for `iterative-research-auto` and
 * its v2), `research-assistant-steps` and `topic-deep-dive-steps`, each shipped
 * next to the legacy workflow it rebuilds.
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
  'autonomous-research': ['iterative-research-auto', 'iterative-research-auto-v2'],
  'research-assistant-steps': ['research-assistant'],
  'topic-deep-dive-steps': ['topic-deep-dive']
};

/**
 * A run service that answers each call with `answer(spec)` and records it.
 * The second call of a step with tools and a schema restates the answer; it
 * is recorded in `shaped`.
 */
function scripted(answer) {
  const calls = [];
  const shaped = [];
  return {
    calls,
    shaped,
    async runSegment(runId, spec) {
      if (spec.segment?.endsWith(':shape')) {
        shaped.push(spec);
        return { status: 'ok', runId, text: spec.values.answer };
      }
      calls.push(spec);
      return { status: 'ok', runId, text: answer(spec, calls) };
    }
  };
}

const agentStep = service => ({ 'agent-step': createAgentStep({ runService: service }) });

describe('the rebuilt research workflows as shipped', () => {
  for (const [id, legacyIds] of Object.entries(REBUILT)) {
    it(`${id} is a version 2 workflow of the step kinds only, next to ${legacyIds.join(', ')}`, () => {
      const workflow = shipped(id);
      const parsed = workflowConfigSchema.safeParse(workflow);
      assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
      assert.equal(workflow.schemaVersion, 2);
      assert.equal(workflow.nodes, undefined);
      for (const step of workflow.steps) assert.ok(STEP_KINDS.includes(step.kind), step.kind);
      for (const legacyId of legacyIds) {
        const legacy = shipped(legacyId);
        assert.equal(legacy.schemaVersion, undefined);
        assert.ok(legacy.nodes.length > 0);
      }
    });
  }
});

describe('autonomous-research', () => {
  /** A model that adds one finding a round and calls it complete from `completeFrom` on. */
  const model = completeFrom =>
    scripted((spec, calls) => {
      if (spec.stepId === 'investigate') {
        const round = calls.filter(call => call.stepId === 'investigate').length;
        const findings = [
          ...(spec.values.findings || []),
          { topic: `Aspect ${round}`, summary: `Found ${round}.`, keyFacts: [], sources: [] }
        ];
        return JSON.stringify({ findings, complete: round >= completeFrom });
      }
      if (spec.stepId === 'write') {
        const { findings } = spec.values;
        return `Report on ${spec.values.task}: ${findings.map(f => f.topic).join(', ')}.`;
      }
      throw new Error(`No answer for ${spec.stepId}`);
    });

  it('researches at least three rounds, even when the first says it is complete', async () => {
    const service = model(1);
    const { state } = await runToEnd({
      workflow: shipped('autonomous-research'),
      startData: { task: 'Ada Lovelace' },
      executors: agentStep(service)
    });
    assert.equal(state.status, 'completed', JSON.stringify(state.error ?? state.steps));
    const rounds = service.calls.filter(call => call.stepId === 'investigate');
    assert.equal(rounds.length, 3);
    // Each round searches with no schema; the shape comes in a second call.
    for (const call of rounds) {
      assert.deepEqual(call.tools, ['web-search']);
      assert.equal(call.schema, null);
    }
    assert.equal(service.shaped.length, 3);
    assert.equal(rounds[0].values.round, 1);
    assert.equal(rounds[1].values.findings.length, 1);
    assert.equal(rounds[2].values.findings.length, 2);
    for (const call of rounds) assert.deepEqual(call.tools, ['web-search']);
    assert.equal(
      state.results.report.text,
      'Report on Ada Lovelace: Aspect 1, Aspect 2, Aspect 3.\n'
    );
  });

  it('stops after five rounds when the picture never gets complete', async () => {
    const service = model(Infinity);
    const { state } = await runToEnd({
      workflow: shipped('autonomous-research'),
      startData: { task: 'Ada Lovelace' },
      executors: agentStep(service)
    });
    assert.equal(state.status, 'completed', JSON.stringify(state.error ?? state.steps));
    assert.equal(service.calls.filter(call => call.stepId === 'investigate').length, 5);
    assert.match(state.results.report.text, /Aspect 5\.\n$/);
  });
});

describe('research-assistant-steps', () => {
  it('plans the searches, runs them on the web and answers from the results', async () => {
    const service = scripted(spec => {
      if (spec.stepId === 'plan') {
        return JSON.stringify({
          queries: ['heat pumps cost', 'heat pumps subsidy'],
          approach: 'Costs first.'
        });
      }
      if (spec.stepId === 'search') return `Results for ${spec.values.queries.join(' + ')}.`;
      if (spec.stepId === 'answer') return `Answer from: ${spec.values.results}`;
      throw new Error(`No answer for ${spec.stepId}`);
    });
    const { state } = await runToEnd({
      workflow: shipped('research-assistant-steps'),
      startData: { query: 'Are heat pumps worth it?' },
      executors: agentStep(service)
    });
    assert.equal(state.status, 'completed', JSON.stringify(state.error ?? state.steps));
    const search = service.calls.find(call => call.stepId === 'search');
    assert.deepEqual(search.tools, ['web-search']);
    assert.equal(search.values.approach, 'Costs first.');
    assert.equal(
      state.results.answer.text,
      'Answer from: Results for heat pumps cost + heat pumps subsidy.\n'
    );
  });
});

describe('topic-deep-dive-steps', () => {
  it('analyses every section of the outline and composes the report in their order', async () => {
    const service = scripted(spec => {
      if (spec.stepId === 'outline') {
        return JSON.stringify({ sections: ['Collection', 'Processing', 'Markets'] });
      }
      if (spec.stepId === 'analyze') {
        return `## ${spec.values.number}. ${spec.values.section} of ${spec.values.total}`;
      }
      if (spec.stepId === 'write') return spec.values.analyses.join('\n');
      throw new Error(`No answer for ${spec.stepId}`);
    });
    const { state } = await runToEnd({
      workflow: shipped('topic-deep-dive-steps'),
      startData: { topic: 'Battery recycling' },
      executors: agentStep(service)
    });
    assert.equal(state.status, 'completed', JSON.stringify(state.error ?? state.steps));
    assert.equal(
      state.results.report.text,
      '## 1. Collection of 3\n## 2. Processing of 3\n## 3. Markets of 3\n'
    );
  });
});
