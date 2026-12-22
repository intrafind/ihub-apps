// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin sets what a workflow step works with: the model, the tools of an
 * Agent step and the action of an Action step are picked from lists. Nothing
 * is saved.
 */

defineWalkthrough({
  name: 'workflow-step-pickers',
  title: 'Pick the model and the tools of a workflow step',
  looks: ['de', 'phone', 'dark'],
  cleanup: async ({ request }) => {
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    expect(
      (await page.request.put('/api/admin/features', { data: { workflows: true } })).ok(),
      'switch on workflows'
    ).toBe(true);
    const text = (key, values) => t(`workflows.stepEditor.${key}`, values);
    const addStep = async kind => {
      await d.click(page.getByRole('button', { name: text('addStep') }));
      await d.click(
        // A menu entry is named by the kind and its help text.
        page
          .getByRole('button', { name: t(`workflows.steps.kinds.${kind}`) })
          .filter({ hasText: text(`kindHelp.${kind}`) })
      );
    };

    // 1 · The model of an Agent step.
    await page.goto('/admin/workflows/new/edit');
    await expect(page.getByTestId('step-list')).toBeVisible();
    await d.step(1, 'Pick the model of an Agent step');
    await addStep('agentStep');
    const agent = page.locator('#step-form-agent_step');
    await d.click(agent.getByText(text('options'), { exact: true }));
    const model = agent.getByLabel(text('fields.model'), { exact: true });
    await expect(model.locator('option').nth(1)).toBeAttached();
    await d.point(model);
    await model.selectOption({ index: 1 });
    await d.pause();
    await model.scrollIntoViewIfNeeded();
    await d.shot({
      slug: '01-model',
      title: 'The model is a list',
      description:
        'The Options of an Agent step: Model lists the models by name, with the default model first. No tools are picked yet.'
    });

    // 2 · Its tools.
    await d.step(2, 'Tick the tools it may use');
    const tools = agent.getByTestId('step-tools');
    await d.click(tools.getByRole('button', { name: text('tools.choose') }));
    await d.click(tools.getByRole('checkbox', { name: text('tools.webSearch'), exact: true }));
    await d.click(tools.locator('button[aria-expanded="false"]').first());
    await d.click(tools.getByRole('listitem').getByRole('listitem').getByRole('checkbox').first());
    await expect(tools.getByText(t('workflows.stepEditor.tools.webSearch')).first()).toBeVisible();
    await tools.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '02-tools',
      title: 'The tools are ticked in a list',
      description:
        'The list holds web search and every installed integration, whole or by single action, with a search above it. What is picked shows as chips.'
    });

    // 3 · The action of an Action step.
    await d.step(3, 'Pick the action of an Action step');
    await addStep('action');
    const action = page
      .locator('#step-form-action')
      .getByLabel(new RegExp(`^${text('fields.action')}`));
    await d.point(action);
    await action.selectOption({ index: 2 });
    await d.pause();
    await d.shot({
      slug: '03-action',
      title: 'The action is a list',
      description: 'An Action step picks one action from the installed integrations.'
    });
  }
});
