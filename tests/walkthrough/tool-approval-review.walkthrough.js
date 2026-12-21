// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin switches on Review before asking (#4485): a model looks at a tool
 * call before a person is asked, and lets it run when it is plainly what the
 * person asked for. Cleanup removes the review block through the API.
 */

defineWalkthrough({
  name: 'tool-approval-review',
  title: 'Admins let a review model decide which tool calls need a person',
  looks: ['de', 'dark'],
  video: false,
  cleanup: async ({ request }) => {
    const off = await request.patch('/api/admin/configs/platform', {
      data: { toolApproval: { review: null } }
    });
    if (!off.ok()) throw new Error(`Removing the review failed: HTTP ${off.status()}`);
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));

    await page.goto('/admin/security#toolApproval');
    const card = page.getByTestId('tool-approval-config');
    await expect(card).toBeVisible();
    await d.step(1, 'Switch on Review before asking and choose the review model');
    await d.click(card.getByLabel(t('admin.toolApproval.review.title')));
    const model = card.getByLabel(t('admin.toolApproval.review.model'));
    await expect(model.locator('option[value="e2e-stub"]')).toHaveCount(1);
    await model.selectOption('e2e-stub');
    await card.evaluate(el => el.scrollIntoView({ block: 'start' }));
    await d.pause();
    await d.shot({
      slug: '01-review',
      title: 'Review before asking',
      description:
        'The tool approval card with Review before asking switched on and the stub model chosen as review model.'
    });

    const bar = page.getByRole('region', { name: t('admin.ui.saveBar.label') });
    await d.click(bar.getByRole('button').last());
    await expect(bar).toBeHidden();
    const saved = await (await page.request.get('/api/admin/configs/platform')).json();
    expect(saved.toolApproval.review).toMatchObject({ enabled: true, modelId: 'e2e-stub' });
  }
});
