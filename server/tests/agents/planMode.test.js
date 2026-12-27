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
  gateAnchorOf,
  gatesOf,
  grantedStepTools,
  modelPlanOf,
  narrowPlanGrant,
  PLAN_APPROVAL_STEP_ID,
  PLAN_CHECK_STEP_ID,
  PLAN_REAPPROVAL_PREFIX,
  planApprovalStopOf,
  planChangesOf,
  planContextOf,
  planStepCount,
  planToolGrantOf,
  reapprovalStepOf,
  renderPlan
} from '../../services/agents/planMode.js';
import { withoutStep } from '../../services/agents/planTools.js';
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

  it('say where the JSON breaks when the steps come as text', () => {
    // What Qwen3.6 on vLLM sent on k3s01: the steps as a string, the last ] left out.
    const steps = JSON.stringify([{ id: 'one', title: 'One', kind: 'agent', instructions: 'x' }]);
    const broken = checkModelPlan({ doneCriteria: ['Done'], steps: steps.slice(0, -1) });
    assert.equal(broken.ok, false);
    assert.equal(broken.errors[0].pointer, '/steps');
    assert.match(broken.errors[0].message, /came as text, and its JSON is broken: /);
    const quoted = checkModelPlan({ doneCriteria: ['Done'], steps });
    assert.match(quoted.errors[0].message, /valid JSON, but sent inside a string/);
    // Any other type problem keeps the schema's message.
    const number = checkModelPlan({ doneCriteria: ['Done'], steps: 3 });
    assert.doesNotMatch(number.errors[0].message, /came as text/);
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

describe('the tools a plan may use in a chat', () => {
  const grant = planToolGrantOf({
    webSearch: true,
    integrations: [
      { id: 'jira', actions: ['search', 'create'] },
      { id: 'mail', actions: ['send'] }
    ]
  });

  it('keeps only what the chat itself may use', () => {
    const app = {
      websearch: { enabled: false },
      integrations: { jira: { actions: ['search'] } }
    };
    assert.deepEqual(narrowPlanGrant(grant, app), {
      webSearch: false,
      actions: { jira: ['search'] }
    });
  });

  it('leaves the grant as it is without a chat app, and the context takes the narrowed one', () => {
    assert.deepEqual(narrowPlanGrant(grant, null), grant);
    const narrowed = narrowPlanGrant(grant, { websearch: { enabled: true }, integrations: {} });
    const context = planContextOf({
      agent: { id: 'agt_x', content: { tools: { webSearch: true } } },
      plan: { doneCriteria: [], steps: [] },
      grant: narrowed
    });
    assert.deepEqual(context.grant, { webSearch: true, actions: {} });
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

describe('loops, branches and actions in a plan (G5)', () => {
  const mailGrant = planToolGrantOf({
    webSearch: true,
    integrations: [{ id: 'mail', actions: ['send', 'contacts'] }]
  });
  const LOOPED = Object.freeze({
    doneCriteria: ['Every supplier was asked'],
    steps: [
      { id: 'list', title: 'List suppliers', kind: 'agent', instructions: 'List them' },
      {
        id: 'confirm',
        title: 'Ask to mail',
        kind: 'ask',
        question: 'Mail them all?',
        answer: 'confirm'
      },
      {
        id: 'gate',
        title: 'Only if yes',
        kind: 'branch',
        when: { step: 'confirm', equals: true },
        ifTrue: ['each']
      },
      {
        id: 'each',
        title: 'Ask each supplier',
        kind: 'loop',
        over: 'list',
        steps: [
          {
            id: 'draft',
            title: 'Draft the mail',
            kind: 'agent',
            instructions: 'Draft it',
            uses: ['item']
          },
          {
            id: 'send',
            title: 'Send it',
            kind: 'action',
            tool: 'mail:send',
            with: { to: { from: 'item' }, body: { from: 'draft' }, urgent: false }
          }
        ]
      },
      { id: 'report', title: 'Report', kind: 'agent', instructions: 'Report', uses: ['list'] }
    ]
  });

  it('passes and becomes a valid version 2 plan with a For each, a Branch and an Action', () => {
    const checked = checkModelPlan(LOOPED, { grant: mailGrant });
    assert.equal(checked.ok, true, JSON.stringify(checked.errors));
    const context = planContextOf({ agent: agentWith(), plan: checked.plan });
    context.grant = mailGrant;
    const workflow = buildPlanDefinition(checked.plan, context);
    const parsed = parsePlan({ steps: workflow.steps, results: workflow.results });
    assert.equal(parsed.errors, undefined, JSON.stringify(parsed.errors));
    const byId = new Map(workflow.steps.map(step => [step.id, step]));
    assert.deepEqual(byId.get('list').outputSchema.required, ['items'], 'the list a loop reads');
    assert.equal(byId.get('each').kind, 'for-each');
    assert.equal(byId.get('each').items, 'steps.list.output.data.items');
    assert.equal(byId.get('each').collect, 'steps.send.output.text');
    assert.equal(byId.get('draft').parent, 'each');
    assert.deepEqual(byId.get('draft').variables, { item: { ref: 'item' } });
    assert.deepEqual(byId.get('send').with, {
      to: { ref: 'item' },
      body: { ref: 'steps.draft.output.text' },
      urgent: false
    });
    assert.deepEqual(byId.get('send').after, ['draft']);
    // A yes/no answer is stored as "yes" or "no" by the cards, as a boolean by the API.
    assert.deepEqual(byId.get('gate').when, {
      or: [
        { equals: [{ ref: 'steps.confirm.output.answer' }, 'yes'] },
        { equals: [{ ref: 'steps.confirm.output.answer' }, true] }
      ]
    });
    assert.deepEqual(byId.get('gate').ifTrue, ['each']);
  });

  it('reads back as the same plan', () => {
    const checked = checkModelPlan(LOOPED, { grant: mailGrant });
    const context = {
      ...planContextOf({ agent: agentWith(), plan: checked.plan }),
      grant: mailGrant
    };
    const workflow = buildPlanDefinition(checked.plan, context);
    const back = checkModelPlan(modelPlanOf(workflow), { grant: mailGrant });
    assert.equal(back.ok, true, JSON.stringify(back.errors));
    const again = buildPlanDefinition(back.plan, context);
    const diff = diffPlan(workflow.steps, again.steps);
    assert.deepEqual([diff.added, diff.changed, diff.removed], [[], [], []]);
  });

  it('shows the steps of a loop under it, and what a branch decides on', () => {
    const plan = checkModelPlan(LOOPED, { grant: mailGrant }).plan;
    const text = renderPlan(plan, { estimate: estimatePlan(plan) });
    assert.match(text, /4\. Ask each supplier \(for each item "List suppliers" returns\)/);
    assert.match(text, /   4\.1\. Draft the mail\n   4\.2\. Send it \(action: mail:send\)/);
    assert.match(text, /3\. Only if yes \(if the answer to "Ask to mail" is yes: 4\)/);
    assert.match(text, /Each loop is counted with 5 items/);
  });

  it('refuses what a plan may not do, each with a pointer', () => {
    const cases = [
      [
        'an action the agent does not bind, or named without its action',
        { id: 'x', title: 'X', kind: 'action', tool: 'slack:post' },
        '/steps/0/tool'
      ],
      [
        'the item outside a loop',
        { id: 'x', title: 'X', kind: 'action', tool: 'mail:send', with: { to: { from: 'item' } } },
        '/steps/0/with/to/from'
      ]
    ];
    for (const [label, step, pointer] of cases) {
      const checked = checkModelPlan(
        {
          doneCriteria: ['Done'],
          steps: [step, { id: 'end', title: 'E', kind: 'agent', instructions: 'e' }]
        },
        { grant: mailGrant }
      );
      assert.equal(checked.ok, false, label);
      assert.ok(
        checked.errors.some(error => error.pointer === pointer),
        `${label}: ${JSON.stringify(checked.errors)}`
      );
    }
    const bare = checkModelPlan(
      {
        doneCriteria: ['Done'],
        steps: [
          { id: 'x', title: 'X', kind: 'action', tool: 'mail' },
          { id: 'end', title: 'E', kind: 'agent', instructions: 'e' }
        ]
      },
      { grant: mailGrant }
    );
    assert.match(bare.errors[0].message, /An action step can call: mail:send, mail:contacts/);
  });

  it('refuses a loop over anything but an agent step before it, nesting, and reading into a loop', () => {
    const plan = structuredClone(LOOPED);
    plan.steps[3].over = 'confirm';
    plan.steps[3].steps[0].uses = ['each'];
    plan.steps[4].uses = ['draft'];
    const checked = checkModelPlan(plan, { grant: mailGrant });
    const pointers = checked.errors.map(error => error.pointer);
    assert.ok(pointers.includes('/steps/3/over'), JSON.stringify(checked.errors));
    assert.ok(pointers.includes('/steps/3/steps/0/uses/0'), 'a step reads its own loop');
    assert.ok(pointers.includes('/steps/4/uses/0'), 'a step reads into a loop');
    const nested = structuredClone(LOOPED);
    nested.steps[3].steps.push({ id: 'inner', title: 'I', kind: 'loop', over: 'list', steps: [] });
    assert.equal(checkModelPlan(nested, { grant: mailGrant }).ok, false);
  });

  it('refuses a branch on a free answer, an option the question lacks, an arm before it and the last step in an arm', () => {
    const free = structuredClone(LOOPED);
    delete free.steps[1].answer;
    assert.ok(
      checkModelPlan(free, { grant: mailGrant }).errors.some(
        error => error.pointer === '/steps/2/when/step'
      )
    );
    const wrong = structuredClone(LOOPED);
    wrong.steps[2].when.equals = 'maybe';
    assert.ok(
      checkModelPlan(wrong, { grant: mailGrant }).errors.some(
        error => error.pointer === '/steps/2/when/equals'
      )
    );
    const before = structuredClone(LOOPED);
    before.steps[2].ifTrue = ['list'];
    assert.ok(
      checkModelPlan(before, { grant: mailGrant }).errors.some(
        error => error.pointer === '/steps/2/ifTrue/0'
      )
    );
    const last = structuredClone(LOOPED);
    last.steps[2].ifTrue = ['report'];
    assert.ok(
      checkModelPlan(last, { grant: mailGrant }).errors.some(error => error.pointer === '/steps/4')
    );
    const outside = structuredClone(LOOPED);
    outside.steps[4].uses = ['each'];
    assert.ok(
      checkModelPlan(outside, { grant: mailGrant }).errors.some(
        error => error.pointer === '/steps/4/uses/0' && /arm of a branch/.test(error.message)
      )
    );
  });

  it('counts the steps of loops against the limit', () => {
    assert.equal(planStepCount(checkModelPlan(LOOPED, { grant: mailGrant }).plan), 7);
    assert.equal(checkModelPlan(LOOPED, { grant: mailGrant, maxSteps: 6 }).ok, false);
  });
});

describe('a revision that needs the owner’s approval (G5)', () => {
  const plan = checkModelPlan(PLAN, { grant }).plan;
  const agent = agentWith({ approval: { required: true, coversLaterChanges: false } });
  const context = planContextOf({ agent, plan });

  it('goes right after the last step that has started, after approvals already there', () => {
    const states = { research: { status: 'completed' }, region: { status: 'running' } };
    assert.equal(gateAnchorOf(plan, states, context), 'region');
    assert.equal(gateAnchorOf(plan, {}, context), PLAN_APPROVAL_STEP_ID);
    const first = reapprovalStepOf(plan, {
      number: 1,
      changes: { added: ['Mail'], changed: [], removed: [] }
    });
    const gates = [{ after: 'region', step: first }];
    assert.equal(gateAnchorOf(plan, states, context, gates), `${PLAN_REAPPROVAL_PREFIX}1`);
  });

  it('holds what changed and the plan, and keeps its place in later revisions', () => {
    const gate = reapprovalStepOf(plan, {
      number: 1,
      changes: { added: ['Mail'], changed: ['Write the comparison'], removed: ['Old'] },
      statuses: { research: 'completed' },
      language: 'de'
    });
    assert.equal(gate.id, `${PLAN_REAPPROVAL_PREFIX}1`);
    assert.match(
      gate.variables.plan,
      /Neu: Mail\nGeändert: Write the comparison\nHerausgenommen: Old/
    );
    assert.match(gate.variables.plan, /\[completed\]/);
    const workflow = buildPlanDefinition(plan, context, {
      gates: [{ after: 'research', step: gate }]
    });
    const ids = workflow.steps.map(step => step.id);
    assert.deepEqual(ids.slice(0, 5), [
      'start',
      PLAN_APPROVAL_STEP_ID,
      'research',
      gate.id,
      'region'
    ]);
    assert.deepEqual(workflow.steps[4].after, [gate.id]);
    assert.equal(parsePlan({ steps: workflow.steps, results: workflow.results }).errors, undefined);
    // Read back, the gate keeps its place; the plan has none of it.
    assert.deepEqual(
      gatesOf(workflow).map(entry => entry.after),
      ['research']
    );
    assert.equal(modelPlanOf(workflow).steps.length, 3);
  });

  it('stops the run when it is not approved, saying that what is done stays', () => {
    const record = {
      source: { plan: context },
      definition: { steps: [{ id: `${PLAN_REAPPROVAL_PREFIX}1` }] }
    };
    const steps = {
      [PLAN_APPROVAL_STEP_ID]: { status: 'completed', output: { answer: 'approve' } },
      [`${PLAN_REAPPROVAL_PREFIX}1`]: { status: 'completed', output: { answer: 'cancel' } }
    };
    const stop = planApprovalStopOf(record, steps);
    assert.equal(stop.code, 'PLAN_NOT_APPROVED');
    assert.match(stop.message, /What was done stays/);
    steps[`${PLAN_REAPPROVAL_PREFIX}1`].output.answer = 'approve';
    assert.equal(planApprovalStopOf(record, steps), null);
  });

  it('names what a revision adds, changes and takes out, and the actions it adds', () => {
    const revised = {
      ...plan,
      steps: [
        plan.steps[0],
        { ...plan.steps[2], title: 'Write it up' },
        { id: 'mail', title: 'Mail', kind: 'action', tool: 'mail:send' }
      ]
    };
    const changes = planChangesOf(plan, revised);
    assert.deepEqual(changes.added, ['Mail']);
    assert.deepEqual(changes.changed, ['Write it up']);
    assert.deepEqual(changes.removed, ['Ask for the region']);
    assert.deepEqual(changes.addedActions, ['mail']);
  });
});

describe('closing a step (G5)', () => {
  const plan = {
    doneCriteria: ['Done'],
    steps: [
      { id: 'list', title: 'L', kind: 'agent', instructions: 'l' },
      {
        id: 'each',
        title: 'E',
        kind: 'loop',
        over: 'list',
        steps: [
          { id: 'a', title: 'A', kind: 'agent', instructions: 'a' },
          { id: 'b', title: 'B', kind: 'agent', instructions: 'b', uses: ['a'] }
        ]
      },
      { id: 'end', title: 'End', kind: 'agent', instructions: 'e' }
    ]
  };

  it('takes a step out of its loop, refuses one another step reads, and takes a loop with its steps', () => {
    assert.match(withoutStep(plan, 'a').error, /Step "b" uses "a"/);
    assert.deepEqual(
      withoutStep(plan, 'b').plan.steps[1].steps.map(step => step.id),
      ['a']
    );
    assert.match(withoutStep(plan, 'list').error, /Step "each" uses "list"/);
    assert.deepEqual(
      withoutStep(plan, 'each').plan.steps.map(step => step.id),
      ['list', 'end']
    );
    assert.match(withoutStep(plan, 'nope').error, /no step "nope"/);
  });

  it('refuses to close a branch, which would run both its arms', () => {
    const branched = {
      doneCriteria: ['Done'],
      steps: [
        { id: 'tone', title: 'T', kind: 'ask', question: 'Formal?', answer: 'confirm' },
        {
          id: 'which',
          title: 'W',
          kind: 'branch',
          when: { step: 'tone', equals: true },
          ifTrue: ['formal'],
          ifFalse: ['friendly']
        },
        { id: 'formal', title: 'F', kind: 'agent', instructions: 'f' },
        { id: 'friendly', title: 'G', kind: 'agent', instructions: 'g' },
        { id: 'end', title: 'End', kind: 'agent', instructions: 'e' }
      ]
    };
    assert.match(withoutStep(branched, 'which').error, /would run both arms/);
  });
});
