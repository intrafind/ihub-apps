// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { signInPage } from './helpers.mjs';
import { ADMIN } from '../config/agents-scenario.mjs';

/**
 * The flow editor (#3774, #3784) in a real browser against the real server:
 * an admin builds a three-step workflow on the canvas without the mouse —
 * Start with an input and two Write result steps — turns their order around
 * through "Runs after", switches to the list, which shows the new order,
 * saves it and runs it; the steps run in that order. The page passes axe.
 *
 * Every action is a key press on the focused control or typing into it. No
 * step calls a model.
 */

const WORKFLOW_ID = 'e2e-flow-editor';
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];

/** Critical and serious axe violations of the page as it is now. */
async function blockingViolations(page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  return results.violations
    .filter(v => v.impact === 'critical' || v.impact === 'serious')
    .map(v => `${v.id}: ${v.nodes.map(n => n.html).join(' | ')}`);
}

/** Focuses a control and presses a key. */
async function press(locator, key = 'Enter') {
  await locator.focus();
  await locator.press(key);
}

/** Focuses a text field, clears it with the keyboard and types. */
async function typeInto(page, locator, text) {
  await locator.focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Delete');
  await page.keyboard.type(text);
}

/** Adds a step of a kind from the Add step menu, by keyboard. */
async function addStep(page, kindName) {
  await press(page.getByRole('button', { name: /^Add (step|a step inside)/ }));
  for (let tries = 0; tries < 10; tries++) {
    const focused = await page.evaluate(() => document.activeElement?.textContent || '');
    if (focused.startsWith(kindName)) break;
    await page.keyboard.press('Tab');
  }
  await page.keyboard.press('Enter');
}

/** Selects a step on the canvas by keyboard: focus its node, press Enter. */
async function selectNode(page, name) {
  const node = page.locator(`.react-flow__node[aria-label="${name}"]`);
  await press(node);
  await expect(page.getByTestId('flow-panel').getByRole('heading', { level: 3 })).toHaveText(name);
}

let featuresBefore;

test.beforeAll(async ({ request }) => {
  await request.post('/api/auth/local/login', {
    data: { username: ADMIN.username, password: ADMIN.password }
  });
  featuresBefore = await (await request.get('/api/admin/features')).json().catch(() => null);
  await request.put('/api/admin/features', { data: { workflows: true } });
  await request.delete(`/api/workflows/${WORKFLOW_ID}`);
});

test.afterAll(async ({ request }) => {
  await request.delete(`/api/workflows/${WORKFLOW_ID}`);
  if (featuresBefore && featuresBefore.workflows === false) {
    await request.put('/api/admin/features', { data: { workflows: false } });
  }
});

test(
  'an admin builds a workflow on the canvas by keyboard, and the list and the run follow it',
  { tag: '@gate' },
  async ({ page }) => {
    await signInPage(page, ADMIN);
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    await page.goto('/admin/workflows/new/edit');
    await expect(page.getByTestId('step-list')).toBeVisible();
    await typeInto(page, page.getByLabel(/^Name/).first(), 'Flow notes');

    await press(page.getByRole('button', { name: 'Flow', exact: true }));
    await expect(page.getByTestId('flow-editor')).toBeVisible();

    // Start: one text input.
    await selectNode(page, 'Start');
    const panel = page.getByTestId('flow-panel');
    await press(panel.getByRole('button', { name: 'Add an input' }));
    await typeInto(page, panel.getByLabel('Name 1'), 'topic');

    // Two Write result steps; the second runs after the first, as added.
    await addStep(page, 'Write result');
    await typeInto(page, panel.getByLabel(/^Title/), 'First');
    await typeInto(page, panel.getByLabel(/^Text of the result/), 'one');
    await addStep(page, 'Write result');
    await typeInto(page, panel.getByLabel(/^Title/), 'Second');
    await typeInto(page, panel.getByLabel(/^Text of the result/), 'two {{topic}}');
    await press(panel.getByRole('button', { name: 'Add a value' }));
    await typeInto(page, panel.getByLabel('Name 1'), 'topic');
    await panel.getByLabel('Value 1').focus();
    await panel.getByLabel('Value 1').selectOption('input.topic');
    const runsAfter = panel.getByTestId('flow-runs-after');
    await expect(runsAfter.getByRole('checkbox', { name: 'First' })).toBeChecked();

    // Turn the order around: Second no longer waits for First; First waits for Second.
    await press(runsAfter.getByRole('checkbox', { name: 'First' }), 'Space');
    await expect(runsAfter.getByRole('checkbox', { name: 'First' })).not.toBeChecked();
    await selectNode(page, 'First');
    await press(
      page.getByTestId('flow-runs-after').getByRole('checkbox', { name: 'Second' }),
      'Space'
    );
    await expect(
      page.locator('.react-flow__edge[aria-label="“First” runs after “Second”"]')
    ).toHaveCount(1);

    // A connection that would close a circle is not offered.
    await selectNode(page, 'Second');
    await expect(
      page.getByTestId('flow-runs-after').getByRole('checkbox', { name: 'First' })
    ).toHaveCount(0);

    // The arrow keys move the selected step; the place is kept in the layout.
    const second = page.locator('.react-flow__node[aria-label="Second"]');
    const before = await second.boundingBox();
    await second.focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await second.boundingBox()).x).toBeGreaterThan(before.x);

    expect(await blockingViolations(page)).toEqual([]);

    // The list shows the new order.
    await press(page.getByRole('button', { name: 'List', exact: true }));
    await expect(page.getByRole('button', { name: 'Step 2: Second' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Step 3: First' })).toBeVisible();

    // Save: the new workflow asks for its ID.
    await press(page.getByRole('button', { name: 'Create' }));
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox').focus();
    await page.keyboard.type(WORKFLOW_ID);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/admin/workflows/${WORKFLOW_ID}/edit$`));

    const saved = await (await page.request.get(`/api/workflows/${WORKFLOW_ID}`)).json();
    expect(saved.steps.map(step => [step.id, step.after ?? null])).toEqual([
      ['start', null],
      ['write_result_2', null],
      ['write_result', ['write_result_2']]
    ]);
    expect(Object.keys(saved.layout || {}).sort()).toEqual(
      ['start', 'write_result', 'write_result_2'].sort()
    );

    // Run it: Second runs before First.
    const acknowledgement = await page.request.get('/api/eu-ai-act/acknowledgements/me');
    if (acknowledgement.ok()) {
      const { enabled, acknowledged, requiredVersion, textHash } = await acknowledgement.json();
      if (enabled && !acknowledged) {
        await page.request.post('/api/eu-ai-act/acknowledgements/me', {
          data: { version: requiredVersion, textHash }
        });
      }
    }
    const started = await page.request.post(`/api/workflows/${WORKFLOW_ID}/execute`, {
      data: { initialData: { topic: 'Rivers' } }
    });
    expect(started.ok(), 'start the run').toBe(true);
    const { executionId } = await started.json();
    await expect
      .poll(
        async () =>
          (await (await page.request.get(`/api/workflows/executions/${executionId}`)).json())
            .status,
        { timeout: 15_000 }
      )
      .toBe('completed');
    const run = await (await page.request.get(`/api/workflows/executions/${executionId}`)).json();
    expect(run.completedNodes).toEqual(['start', 'write_result_2', 'write_result']);
    expect(run.results.write_result_2.text).toBe('two Rivers');
  }
);
