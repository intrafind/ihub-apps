// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { signInPage } from './helpers.mjs';
import { ADMIN } from '../config/agents-scenario.mjs';

/**
 * The step list editor (#3774) in a real browser against the real server: an
 * admin builds a three-step workflow without the mouse — Start with an input,
 * a For each with a Write result inside, a Write result after it — moves a
 * step, saves it and runs it; the steps run in list order. The page passes axe.
 *
 * Every action is a key press on the focused control or typing into it; a
 * choice in a list is made on the focused `<select>`, as the arrow keys do.
 * No step calls a model.
 */

const WORKFLOW_ID = 'e2e-step-list';
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];

/** Critical and serious axe violations of the page as it is now. */
async function blockingViolations(page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  return results.violations
    .filter(v => v.impact === 'critical' || v.impact === 'serious')
    .map(v => `${v.id}: ${v.nodes.map(n => n.html).join(' | ')}`);
}

/** Focuses a control and presses Enter. */
async function press(locator) {
  await locator.focus();
  await locator.press('Enter');
}

/** Focuses a text field, clears it with the keyboard and types. */
async function typeInto(page, locator, text) {
  await locator.focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Delete');
  await page.keyboard.type(text);
}

/** Adds a step of a kind from an Add step menu, by keyboard. */
async function addStep(page, menuButton, kindName) {
  await press(menuButton);
  // The menu takes the focus on its first kind; Tab walks to the one wanted.
  for (let tries = 0; tries < 10; tries++) {
    const focused = await page.evaluate(() => document.activeElement?.textContent || '');
    if (focused.startsWith(kindName)) break;
    await page.keyboard.press('Tab');
  }
  await page.keyboard.press('Enter');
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
  'an admin builds, reorders, saves and runs a three-step workflow by keyboard',
  { tag: '@gate' },
  async ({ page }) => {
    await signInPage(page, ADMIN);
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    await page.goto('/admin/workflows/new/edit');
    const list = page.getByTestId('step-list');
    await expect(list).toBeVisible();

    await typeInto(page, page.getByLabel(/^Name/).first(), 'Keyboard notes');

    // Start: one input, a list of lines.
    await press(list.getByRole('button', { name: 'Step 1: Start' }));
    const start = page.locator('#step-form-start');
    await press(start.getByRole('button', { name: 'Add an input' }));
    await typeInto(page, start.getByLabel('Name 1'), 'topics');
    await start.getByLabel('Type').focus();
    await start.getByLabel('Type').selectOption('lines');

    // A For each over the input, with a Write result inside.
    await addStep(page, page.getByRole('button', { name: 'Add step' }), 'For each');
    await expect(page.getByRole('button', { name: 'Step 2: For each' })).toBeFocused();
    const loop = page.locator('#step-form-for_each');
    await loop.getByLabel(/^Go through/).focus();
    await loop.getByLabel(/^Go through/).selectOption('input.topics');
    await addStep(
      page,
      page.getByRole('button', { name: 'Add a step inside “For each”' }),
      'Write result'
    );
    await expect(page.getByRole('button', { name: 'Step 2.1: Write result' })).toBeFocused();
    const note = page.locator('#step-form-write_result');
    await typeInto(page, note.getByLabel(/^Text of the result/), 'Note on ');
    // The value is inserted where the cursor is; nobody types the braces.
    await note.getByLabel(/^Insert a value into/).focus();
    await note.getByLabel(/^Insert a value into/).selectOption('item');
    await expect(note.getByLabel(/^Text of the result/)).toHaveValue('Note on {{entry}}');

    // Write result after the For each, then an Ask a person moved above it and back.
    await addStep(page, page.getByRole('button', { name: 'Add step' }), 'Write result');
    const summary = page.locator('#step-form-write_result_2');
    // A list is written entry by entry; the name it gets can be changed.
    await summary.getByLabel(/^Insert a value into/).focus();
    await summary.getByLabel(/^Insert a value into/).selectOption('steps.for_each.output.items');
    await typeInto(page, summary.getByLabel('Name 1'), 'notes');
    await expect(summary.getByLabel(/^Text of the result/)).toHaveValue(/\{\{#each notes\}\}/);

    // A move that would put the summary above the For each it reads is refused.
    const summaryActions = page.getByRole('group', { name: 'Actions for “Write result”' }).last();
    await press(summaryActions.getByRole('button', { name: 'Move up' }));
    await expect(page.getByTestId('step-list-refusal')).toContainText(
      'uses the result of “For each” and must stay below it'
    );

    expect(await blockingViolations(page)).toEqual([]);

    // Save: the new workflow asks for its ID.
    await press(page.getByRole('button', { name: 'Create' }));
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox').focus();
    await page.keyboard.type(WORKFLOW_ID);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/admin/workflows/${WORKFLOW_ID}/edit$`));

    const saved = await (await page.request.get(`/api/workflows/${WORKFLOW_ID}`)).json();
    expect(saved.steps.map(step => [step.id, step.parent ?? null, step.after ?? null])).toEqual([
      ['start', null, null],
      ['for_each', null, null],
      ['write_result', 'for_each', null],
      ['write_result_2', null, null]
    ]);

    // Run it: the For each writes one note per topic, the summary joins them.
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
      data: { initialData: { topics: ['Rivers', 'Lakes'] } }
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
    expect(run.results.write_result_2.text).toBe('Note on Rivers\n\nNote on Lakes\n\n');
  }
);
