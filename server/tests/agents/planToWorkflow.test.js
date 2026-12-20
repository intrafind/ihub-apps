// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A finished plan as a personal workflow (`workflowOfPlan`): the steps in
 * their order, the done criteria as the Check, no approvals, no agent prompt,
 * and the platform's web search as the installation's engine.
 *
 * Run: node --test server/tests/agents/planToWorkflow.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PLAN_APPROVAL_STEP_ID,
  PLAN_CHECK_STEP_ID,
  PLAN_REAPPROVAL_PREFIX,
  PLAN_START_STEP_ID,
  buildPlanDefinition,
  checkModelPlan,
  planContextOf,
  planToolGrantOf,
  reapprovalStepOf
} from '../../services/agents/planMode.js';
import { workflowOfPlan, webSearchEngineOf } from '../../services/agents/planToWorkflow.js';

const AGENT = Object.freeze({
  id: `agt_${'a'.repeat(32)}`,
  content: {
    name: 'Scout',
    goal: 'Compare suppliers',
    instructions: 'You are a careful buyer.',
    mode: 'planned',
    planApproval: { required: true, coversLaterChanges: false },
    tools: { webSearch: true, integrations: [{ id: 'jira', actions: ['search'] }] }
  }
});

const PLAN = Object.freeze({
  doneCriteria: ['Names three suppliers'],
  steps: [
    {
      id: 'find',
      title: 'Find suppliers',
      kind: 'agent',
      instructions: 'Search',
      tools: ['web-search', 'jira']
    },
    { id: 'write', title: 'Write it up', kind: 'agent', instructions: 'Write', uses: ['find'] }
  ]
});

const BRAVE = { id: 'brave', definition: 'com.intrafind/brave-search', enabled: true };

function definitionWithGates() {
  const grant = planToolGrantOf(AGENT.content.tools);
  const checked = checkModelPlan(PLAN, { grant });
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  const context = planContextOf({ agent: AGENT, plan: checked.plan, modelId: 'house-model' });
  // A revision approved after the first step.
  const gate = {
    after: 'find',
    step: reapprovalStepOf(checked.plan, {
      number: 1,
      changes: { added: ['Write it up'], changed: [], removed: [] }
    })
  };
  return buildPlanDefinition(checked.plan, context, { name: 'Scout', gates: [gate] });
}

describe('a finished plan as a personal workflow', () => {
  it('keeps the steps in their order and the Check, without approvals or the agent prompt', () => {
    const definition = definitionWithGates();
    const ids = definition.steps.map(step => step.id);
    assert.ok(ids.includes(PLAN_APPROVAL_STEP_ID), 'the run had its approval');
    assert.ok(ids.includes(`${PLAN_REAPPROVAL_PREFIX}1`), 'and the approval of a revision');

    const { workflow, error } = workflowOfPlan(definition, { catalog: { installations: [BRAVE] } });
    assert.equal(error, undefined);
    assert.deepEqual(
      workflow.steps.map(step => step.id),
      [PLAN_START_STEP_ID, 'find', 'write', PLAN_CHECK_STEP_ID]
    );
    const byId = Object.fromEntries(workflow.steps.map(step => [step.id, step]));
    assert.deepEqual(byId.find.after, [PLAN_START_STEP_ID], 'rewired past the approval');
    assert.deepEqual(byId.write.after, ['find'], 'rewired past the approval of the revision');
    assert.equal(byId.find.system, undefined, "the agent's prompt stays with the agent");
    assert.deepEqual(byId.find.tools, ['brave', 'jira:search']);
    assert.deepEqual(byId[PLAN_CHECK_STEP_ID].criteria, ['Names three suppliers']);
    assert.equal(byId.find.model, 'house-model');
    assert.deepEqual(workflow.name, { en: 'Plan: Scout' });
    assert.deepEqual(workflow.results, definition.results);
  });

  it('takes the name the person gives, trimmed and bounded', () => {
    const { workflow } = workflowOfPlan(definitionWithGates(), {
      name: `  ${'n'.repeat(200)} `,
      catalog: { installations: [BRAVE] }
    });
    assert.equal(workflow.name.en, 'n'.repeat(120));
  });

  it('says so when a step searches the web and the installation has no engine', () => {
    const result = workflowOfPlan(definitionWithGates(), {
      catalog: { installations: [{ id: 'jira', definition: 'jira', enabled: true }] }
    });
    assert.match(result.error, /Step "find" searches the web/);
  });

  it('names the first enabled web search engine', () => {
    assert.equal(
      webSearchEngineOf({
        installations: [
          { ...BRAVE, id: 'off', enabled: false },
          { id: 'jira', definition: 'jira' },
          BRAVE
        ]
      }),
      'brave'
    );
    assert.equal(webSearchEngineOf(null), null);
  });

  it('names the first engine the person may use, in the order auto takes them', () => {
    const STAAN = { id: 'staan', definition: 'com.intrafind/staan-search', enabled: true };
    const catalog = { installations: [STAAN, BRAVE] };
    const mayUse = ids => ({ id: 'ada', permissions: { integrations: new Set(ids) } });
    assert.equal(webSearchEngineOf(catalog, mayUse(['*'])), 'brave');
    assert.equal(webSearchEngineOf(catalog, mayUse(['staan'])), 'staan');
    assert.equal(webSearchEngineOf(catalog, mayUse([])), null);
    const refused = workflowOfPlan(definitionWithGates(), { catalog, user: mayUse([]) });
    assert.match(refused.error, /no web search engine of this installation is available to you/);
  });
});
