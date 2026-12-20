// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The plan an agent in planned mode writes (`services/agents/planMode.js`):
 * the strict format a model may use, the tools of the agent as the only tools
 * a step may name, the version 2 workflow a plan becomes, the plan read back
 * from it, the approval before the first step and the estimate it shows.
 *
 * Run: node --test server/tests/agents/planMode.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  approvalStepOf,
  approvalTextOf,
  MAX_APPROVAL_CHARS,
  buildPlanDefinition,
  checkModelPlan,
  estimatePlan,
  expandStepTools,
  grantedStepTools,
  modelPlanOf,
  PLAN_APPROVAL_STEP_ID,
  PLAN_CHECK_STEP_ID,
  planApprovalStopOf,
  planContextOf,
  planToolGrantOf,
  renderPlan
} from '../../services/agents/planMode.js';
import { diffPlan, parsePlan } from '../../services/workflow/v2/planAmend.js';

const AGENT_ID = `agt_${'a'.repeat(32)}`;

function agentWith({ approval = null, tools = null } = {}) {
  return {
    id: AGENT_ID,
    content: {
      name: 'Scout',
      goal: 'Find suppliers',
      instructions: 'Keep it short.',
      mode: 'planned',
      ...(approval ? { planApproval: approval } : {}),
      tools: tools ?? {
        webSearch: true,
        integrations: [{ id: 'jira', actions: ['search', 'get'] }]
      }
    }
  };
}

const PLAN = Object.freeze({
  doneCriteria: ['Names three suppliers with a price each'],
  steps: [
    {
      id: 'research',
      title: 'Find suppliers',
      kind: 'agent',
      instructions: 'Search the web',
      tools: ['web-search', 'jira']
    },
    {
      id: 'region',
      title: 'Ask for the region',
      kind: 'ask',
      question: 'Which region? {{not a template}}',
      answer: 'choice',
      options: ['EU', 'US']
    },
    {
      id: 'write',
      title: 'Write the comparison',
      kind: 'agent',
      instructions: 'Write it',
      uses: ['region', 'research']
    }
  ]
});

const grant = planToolGrantOf(agentWith().content.tools);

describe('the tools a step may name', () => {
  it('are the web search and each bound action of the agent', () => {
    assert.deepEqual(grantedStepTools(grant), ['web-search', 'jira:search', 'jira:get']);
    assert.deepEqual(grantedStepTools(planToolGrantOf({})), []);
  });

  it('expand an installation to its bound actions and refuse anything else', () => {
    assert.deepEqual(expandStepTools(['jira'], grant).tools, ['jira:search', 'jira:get']);
    assert.deepEqual(expandStepTools(['jira:get', 'jira:get'], grant).tools, ['jira:get']);
    assert.equal(expandStepTools(['jira:delete'], grant).error.index, 0);
    assert.equal(expandStepTools(['slack'], grant).error.index, 0);
    assert.ok(expandStepTools(['web-search'], planToolGrantOf({})).error);
  });

  it('refuse a name an object inherits, as an unknown tool', () => {
    for (const name of ['constructor', 'toString', 'constructor:name', '__proto__']) {
      assert.equal(expandStepTools([name], planToolGrantOf({})).error.index, 0, name);
    }
  });

  it('keep an installation of many actions valid once expanded', () => {
    const actions = Array.from({ length: 30 }, (_, i) => `a${i}`);
    const wide = planToolGrantOf({ integrations: [{ id: 'crm', actions }] });
    const plan = {
      doneCriteria: ['Done'],
      steps: [{ id: 'one', title: 'One', kind: 'agent', instructions: 'x', tools: ['crm'] }]
    };
    const first = checkModelPlan(plan, { grant: wide });
    assert.equal(first.ok, true);
    const context = planContextOf({ agent: agentWith(), plan: first.plan, modelId: 'm' });
    const readBack = modelPlanOf(buildPlanDefinition(first.plan, { ...context, grant: wide }));
    assert.equal(readBack.steps[0].tools.length, 30);
    // What a step reads back passes again, as plan_close_step sends it.
    assert.equal(checkModelPlan(readBack, { grant: wide }).ok, true);
  });
});

describe('a plan a model writes', () => {
  it('passes when it keeps to the format and the agent’s tools', () => {
    const checked = checkModelPlan(PLAN, { grant });
    assert.equal(checked.ok, true);
    assert.equal(checked.plan.steps.length, 3);
  });

  it('names each problem with a pointer', () => {
    const checked = checkModelPlan(
      {
        doneCriteria: ['Done'],
        steps: [
          { id: 'a', title: 'A', kind: 'agent', instructions: 'x', tools: ['slack'] },
          { id: 'a', title: 'B', kind: 'agent', instructions: 'y', uses: ['later'] },
          { id: 'c', title: 'C', kind: 'ask', question: 'Which?', answer: 'choice' }
        ]
      },
      { grant }
    );
    assert.equal(checked.ok, false);
    const pointers = checked.errors.map(error => error.pointer);
    assert.ok(pointers.includes('/steps/0/tools/0'));
    assert.ok(pointers.includes('/steps/1/id'), 'an id used twice');
    assert.ok(pointers.includes('/steps/1/uses/0'), 'a step that is not earlier');
    assert.ok(pointers.includes('/steps/2/options'), 'a choice without options');
    assert.ok(pointers.includes('/steps/2'), 'the last step is not an agent step');
    assert.match(checked.errors[0].message, /A step can use: web-search, jira:search, jira:get/);
  });

  it('refuses the server’s ids, unknown keys, unknown kinds and missing criteria', () => {
    const step = { id: 'plan-x', title: 'T', kind: 'agent', instructions: 'x' };
    for (const input of [
      { doneCriteria: ['Done'], steps: [step] },
      { doneCriteria: ['Done'], steps: [{ ...step, id: 'start' }] },
      { doneCriteria: ['Done'], steps: [{ ...step, id: 'a', model: 'gpt' }] },
      { doneCriteria: ['Done'], steps: [{ ...step, id: 'a', kind: 'action' }] },
      { doneCriteria: [], steps: [{ ...step, id: 'a' }] },
      { doneCriteria: ['Done'], steps: [{ ...step, id: 'a' }], triggers: [] },
      // Names a workflow reference cannot use, and the value of the current plan.
      { doneCriteria: ['Done'], steps: [{ ...step, id: 'constructor' }] },
      { doneCriteria: ['Done'], steps: [{ ...step, id: 'prototype' }] },
      { doneCriteria: ['Done'], steps: [{ ...step, id: 'currentPlan' }] }
    ]) {
      assert.equal(checkModelPlan(input, { grant }).ok, false, JSON.stringify(input));
    }
  });

  it('has at most the steps the limits leave', () => {
    const steps = Array.from({ length: 4 }, (_, index) => ({
      id: `s${index}`,
      title: 'T',
      kind: 'agent',
      instructions: 'x'
    }));
    assert.equal(
      checkModelPlan({ doneCriteria: ['Done'], steps }, { grant, maxSteps: 3 }).ok,
      false
    );
    assert.equal(
      checkModelPlan({ doneCriteria: ['Done'], steps }, { grant, maxSteps: 4 }).ok,
      true
    );
  });
});

describe('the workflow a plan becomes', () => {
  const plan = checkModelPlan(PLAN, { grant }).plan;

  it('is a valid version 2 plan with the agent’s model, its prompt and a Check', () => {
    const context = planContextOf({ agent: agentWith(), plan, modelId: 'model-a' });
    const workflow = buildPlanDefinition(plan, context, { name: 'Scout' });
    const parsed = parsePlan({ steps: workflow.steps, results: workflow.results });
    assert.equal(parsed.errors, undefined, JSON.stringify(parsed.errors));
    assert.deepEqual(
      workflow.steps.map(step => [step.id, step.kind]),
      [
        ['start', 'start'],
        ['research', 'agent-step'],
        ['region', 'ask-person'],
        ['write', 'agent-step'],
        [PLAN_CHECK_STEP_ID, 'check']
      ]
    );
    const [, research, region, write, check] = workflow.steps;
    assert.deepEqual(research.tools, ['web-search', 'jira:search', 'jira:get']);
    assert.equal(research.model, 'model-a');
    assert.match(research.system, /You are "Scout"/);
    assert.match(research.system, /Keep it short\./);
    assert.equal(region.question, '{{question}}', 'the question is a value, never a template');
    assert.equal(region.variables.question, 'Which region? {{not a template}}');
    assert.deepEqual(region.after, ['research']);
    assert.deepEqual(write.variables, {
      region: { ref: 'steps.region.output.answer' },
      research: { ref: 'steps.research.output.text' }
    });
    assert.equal(check.target, 'steps.write.output.text');
    assert.deepEqual(check.criteria, PLAN.doneCriteria);
    assert.deepEqual(workflow.results, { answer: `steps.${PLAN_CHECK_STEP_ID}.output.value` });
  });

  it('starts with the approval when the agent asks for it, and every step comes after it', () => {
    const agent = agentWith({ approval: { required: true, coversLaterChanges: true } });
    const context = planContextOf({ agent, plan, language: 'de' });
    const workflow = buildPlanDefinition(plan, context);
    assert.equal(workflow.steps[1].id, PLAN_APPROVAL_STEP_ID);
    assert.deepEqual(workflow.steps[2].after, [PLAN_APPROVAL_STEP_ID]);
    const approval = workflow.steps[1];
    assert.deepEqual(
      approval.options.map(option => option.value),
      ['approve', 'changes', 'cancel']
    );
    assert.match(approval.variables.plan, /Erledigt, wenn/);
    assert.match(approval.variables.plan, /Modellaufrufe/);
  });

  it('reads back as the same plan, so a revision keeps the steps it does not change', () => {
    const agent = agentWith({ approval: { required: true, coversLaterChanges: true } });
    const context = planContextOf({ agent, plan });
    const workflow = buildPlanDefinition(plan, context);
    const back = checkModelPlan(modelPlanOf(workflow), { grant });
    assert.equal(back.ok, true, JSON.stringify(back.errors));
    const again = buildPlanDefinition(back.plan, context);
    const diff = diffPlan(workflow.steps, again.steps);
    assert.deepEqual(diff.changed, []);
    assert.deepEqual(diff.added, []);
    assert.deepEqual(diff.removed, []);
  });

  it('keeps the approval the run started with when a later plan differs', () => {
    const agent = agentWith({ approval: { required: true, coversLaterChanges: true } });
    const context = planContextOf({ agent, plan });
    const revised = checkModelPlan(
      { ...PLAN, steps: [...PLAN.steps.slice(0, 2), { ...PLAN.steps[2], title: 'Write it up' }] },
      { grant }
    ).plan;
    const before = buildPlanDefinition(plan, context);
    const after = buildPlanDefinition(revised, context);
    assert.deepEqual(after.steps[1], before.steps[1]);
    assert.deepEqual(diffPlan(before.steps, after.steps).changed, ['write']);
  });
});

describe('the approval before the first step', () => {
  const record = { source: { plan: { approvalStep: { id: PLAN_APPROVAL_STEP_ID } } } };
  const answered = answer => ({
    [PLAN_APPROVAL_STEP_ID]: { status: 'completed', output: { answer } }
  });

  it('lets the plan run once it is approved, and while it waits', () => {
    assert.equal(planApprovalStopOf(record, answered('approve')), null);
    assert.equal(
      planApprovalStopOf(record, { [PLAN_APPROVAL_STEP_ID]: { status: 'waiting' } }),
      null
    );
    assert.equal(planApprovalStopOf({ source: { plan: {} } }, answered('cancel')), null);
  });

  it('stops the run on Request changes, Cancel and an answer that is gone', () => {
    assert.equal(planApprovalStopOf(record, answered('changes')).code, 'PLAN_CHANGES_REQUESTED');
    assert.equal(planApprovalStopOf(record, answered('cancel')).code, 'PLAN_NOT_APPROVED');
    assert.equal(planApprovalStopOf(record, answered(null)).code, 'PLAN_NOT_APPROVED');
  });

  it('shows the plan with its criteria and estimate', () => {
    const plan = checkModelPlan(PLAN, { grant }).plan;
    const step = approvalStepOf(plan);
    assert.match(step.variables.plan, /^Plan \(3 steps\)/);
    assert.match(step.variables.plan, /2\. Ask for the region \(a question to you\)/);
    assert.match(step.variables.plan, /Done when:\n- Names three suppliers/);
    const estimate = estimatePlan(plan);
    assert.ok(estimate.modelCalls >= 4);
    assert.ok(estimate.tokens > 0);
    assert.match(renderPlan(plan, { statuses: { research: 'completed' } }), /\[completed\]/);
  });

  it('shows a long plan whole: its last step, every criterion and the estimate', () => {
    const steps = Array.from({ length: 27 }, (_, i) => ({
      id: `s${i}`,
      title: `${i} ${'t'.repeat(115)}`,
      kind: 'agent',
      instructions: 'x',
      tools: ['web-search', 'jira']
    }));
    const doneCriteria = Array.from({ length: 10 }, (_, i) => `${i} ${'c'.repeat(490)}`);
    const plan = checkModelPlan({ doneCriteria, steps }, { grant }).plan;
    const text = approvalTextOf(plan);
    assert.ok(text.length > 9000, 'longer than a tool result shows');
    assert.ok(!text.includes('…'));
    assert.match(text, /27\. 26 t+/);
    assert.match(text, /- 9 c+/);
    assert.match(text, /model calls/);
    assert.ok(text.length < MAX_APPROVAL_CHARS);
  });
});
