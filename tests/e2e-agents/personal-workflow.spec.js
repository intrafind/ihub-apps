// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { signInPage, signedIn } from './helpers.mjs';
import { ADMIN, OTHER, USER } from '../config/agents-scenario.mjs';

/**
 * Personal workflows in a real browser against the real server: e2e-user
 * owns a two-step workflow and shares it with e2e-other for use. e2e-other
 * finds it under "Shared with me", can look at its steps but not save them,
 * runs it from the card and gets the result; the server refuses e2e-other's
 * save. The My workflows tab passes axe. No step calls a model.
 */

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];
const NAME = 'E2E shared notes';

const WORKFLOW = {
  name: { en: NAME },
  description: { en: 'Writes one line for a topic.' },
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: { topic: { type: 'text', required: true, label: { en: 'Topic' } } }
    },
    {
      id: 'note',
      kind: 'write-result',
      name: 'note.md',
      template: 'Note on {{topic}}',
      variables: { topic: 'input.topic' }
    }
  ]
};

let featuresBefore;
let owner;
let workflowId;

test.beforeAll(async () => {
  const admin = await signedIn(ADMIN);
  featuresBefore = await (await admin.get('/api/admin/features')).json().catch(() => null);
  await admin.put('/api/admin/features', { data: { workflows: true, userWorkflows: true } });
  await admin.dispose();

  owner = await signedIn(USER);
  const created = await owner.post('/api/user-workflows', { data: { workflow: WORKFLOW } });
  expect(created.status(), await created.text()).toBe(201);
  workflowId = (await created.json()).id;
  const shared = await owner.put(`/api/user-workflows/${workflowId}/shares`, {
    data: { shares: [{ type: 'user', id: OTHER.id, permission: 'use' }] }
  });
  expect(shared.status(), await shared.text()).toBe(200);
});

test.afterAll(async () => {
  if (workflowId) await owner?.delete(`/api/user-workflows/${workflowId}`);
  await owner?.dispose();
  const admin = await signedIn(ADMIN);
  await admin.put('/api/admin/features', {
    data: {
      workflows: featuresBefore?.workflows ?? true,
      userWorkflows: featuresBefore?.userWorkflows ?? false
    }
  });
  await admin.dispose();
});

test(
  'a workflow shared for use: the recipient sees, runs, and cannot change it',
  { tag: '@gate' },
  async ({ page }) => {
    await signInPage(page, OTHER);
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));

    await page.goto('/workflows');
    await page.getByRole('link', { name: 'My workflows', exact: true }).click();
    await page.getByRole('button', { name: 'Shared with me' }).click();
    const card = page.getByTestId('user-workflow-card').filter({ hasText: NAME });
    await expect(card).toBeVisible();
    await expect(card.getByText(`Shared by ${USER.name}`)).toBeVisible();
    await expect(card.getByRole('button', { name: `Edit ${NAME}` })).toHaveCount(0);
    expect(await blockingViolations(page)).toEqual([]);

    // The steps can be looked at as an outline, with nothing to change and no Save.
    await card.getByRole('button', { name: `View steps of ${NAME}` }).click();
    await expect(page).toHaveURL(new RegExp(`/workflows/mine/${workflowId}$`));
    await expect(page.getByTestId('user-workflow-outline')).toBeVisible();
    await expect(page.getByTestId('step-list')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Save changes' })).toHaveCount(0);

    // The server refuses a save from someone it is shared with for use.
    const refused = await page.request.put(`/api/user-workflows/${workflowId}`, {
      data: { workflow: WORKFLOW }
    });
    expect(refused.status()).toBe(403);

    // Run it from the card.
    await page.goto('/workflows');
    await page.getByRole('link', { name: 'My workflows', exact: true }).click();
    await card.getByRole('button', { name: `Run ${NAME}` }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel(/^Topic/).fill('Rivers');
    await dialog.getByRole('button', { name: 'Start' }).click();
    await expect(page).toHaveURL(/\/workflows\/runs\/[^/]+$/);
    const executionId = page.url().split('/').pop();
    await expect
      .poll(
        async () =>
          (await (await page.request.get(`/api/workflows/executions/${executionId}`)).json())
            .status,
        { timeout: 15_000 }
      )
      .toBe('completed');
    const run = await (await page.request.get(`/api/workflows/executions/${executionId}`)).json();
    expect(run.steps.note.output.artifact.text).toBe('Note on Rivers');
  }
);

test(
  'a new workflow built in a conversation keeps the edits made between messages and saves',
  { tag: '@gate' },
  async ({ page }) => {
    await signInPage(page, USER);
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    await page.goto('/workflows/mine/new');
    const conversation = page.getByTestId('workflow-conversation');
    await expect(conversation).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);

    // A message too short to build from gets a question back, and no steps.
    const box = conversation.getByRole('textbox');
    await box.fill('Contracts please');
    await box.press('Enter');
    await expect(
      conversation.getByText('Which documents should the workflow look at?')
    ).toBeVisible();
    await expect(page.getByTestId('conversation-step')).toHaveCount(0);

    // The example of the plan: three steps, by keyboard alone.
    await box.fill(
      'Find all documents about our supplier contracts, summarise each one and write me a report of the risks'
    );
    await box.press('Enter');
    await expect(conversation.getByText('I built the steps.')).toBeVisible();
    const list = page.getByTestId('step-list');
    await expect(page.getByTestId('conversation-step')).toHaveCount(4);
    await expect(list.getByRole('button', { name: /Find the documents$/ })).toBeVisible();
    await expect(list.getByRole('button', { name: /Write the report$/ })).toBeVisible();

    // The person renames the summary step by hand; the next message keeps it.
    await list.getByRole('button', { name: /Summarise it$/ }).click();
    const summary = page.locator('#step-form-agent_step');
    await summary.getByLabel(/^Title/).fill('Short summary');
    await list.getByRole('button', { name: /Short summary$/ }).click();
    await expect(page.getByTestId('conversation-step')).toHaveCount(0);

    await box.fill('also list the contract end dates');
    await box.press('Enter');
    await expect(conversation.getByText('I added a step for each document.')).toBeVisible();
    await expect(list.getByRole('button', { name: /Short summary$/ })).toBeVisible();
    await expect(page.getByTestId('conversation-step')).toHaveCount(1);
    await expect(list.getByRole('button', { name: /Also do this$/ })).toBeVisible();

    // Nothing is stored until Create workflow.
    await page.getByRole('button', { name: 'Create workflow' }).click();
    await expect(page).toHaveURL(/\/workflows\/mine\/uwf_[0-9a-f]+$/);
    const createdId = page.url().split('/').pop();
    try {
      const saved = await (await page.request.get(`/api/user-workflows/${createdId}`)).json();
      const steps = saved.workflow.steps;
      expect(steps.map(step => step.kind)).toEqual([
        'start',
        'find-documents',
        'for-each',
        'agent-step',
        'agent-step',
        'agent-step'
      ]);
      // Titles are kept in the language of the browser.
      expect(Object.values(steps.find(step => step.id === 'agent_step').title)).toEqual([
        'Short summary'
      ]);
      expect(steps.find(step => step.id === 'find_documents').queries).toEqual([
        'our supplier contracts'
      ]);
      expect(Object.values(saved.workflow.results)).toContain('steps.agent_step_2.output.text');
      // A saved workflow opens with its steps and a conversation that asks what should change.
      await expect(page.getByTestId('step-list')).toBeVisible();
      await expect(conversation.getByText('What should change?')).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
      await box.fill('then check the names');
      await box.press('Enter');
      await expect(conversation.getByText('I added a step for each document.')).toBeVisible();
      await expect(page.getByTestId('conversation-step')).toHaveCount(1);
      // Unsaved: the stored workflow keeps its steps until Save.
      const stored = await (await page.request.get(`/api/user-workflows/${createdId}`)).json();
      expect(stored.workflow.steps).toHaveLength(6);
      await conversation.getByRole('button', { name: 'Undo last change' }).click();
      await expect(list.getByRole('button', { name: /Also do this$/ })).toHaveCount(1);
    } finally {
      await page.request.delete(`/api/user-workflows/${createdId}`);
    }
  }
);

/** Critical and serious axe violations of the page as it is now. */
async function blockingViolations(page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  return results.violations
    .filter(v => v.impact === 'critical' || v.impact === 'serious')
    .map(v => `${v.id}: ${v.nodes.map(n => n.html).join(' | ')}`);
}
