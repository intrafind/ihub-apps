// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Where the sections of a searched project go (`platform.projects.excerpts`):
 * the admin moves them from the system prompt next to the question and saves.
 * The cleanup restores the defaults.
 */
const DEFAULTS = { placement: 'system', unit: 'section', maxSections: 12, minRelativeScore: 0.2 };

const centre = locator => locator.evaluate(el => el.scrollIntoView({ block: 'center' }));

defineWalkthrough({
  name: 'projects-excerpts',
  title: 'Projects: the sections of a question stand next to it',
  looks: ['de'],
  cleanup: async ({ request }) => {
    const reset = await request.put('/api/admin/projects/_settings', {
      data: { excerpts: DEFAULTS }
    });
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (reset.status() !== 401 && !reset.ok()) {
      throw new Error(`Restoring the excerpt settings failed: HTTP ${reset.status()}`);
    }
  },
  journey: async ({ page, d, t }) => {
    const saveBar = page.getByRole('region', { name: t('admin.ui.saveBar.label') });

    await page.goto('/admin/projects');
    const settings = page.getByText(t('admin.projects.settings.title'), { exact: true });
    await expect(settings).toBeVisible();
    await d.step(1, 'Open the project settings');
    await d.click(settings);
    const place = page.getByLabel(t('admin.projects.excerpts.placement.label'));
    await expect(place).toHaveValue('system');
    await centre(place);
    await d.point(place);
    await d.pause();
    await d.shot({
      slug: '01-default',
      title: 'The default: in the system prompt',
      description:
        'The new group "Sections of searched projects in the prompt" with its defaults: system prompt, 12 sections, a minimum match of 20 %.'
    });

    await d.step(2, 'Put the sections next to the question and save');
    await place.selectOption('message');
    await expect(saveBar).toBeVisible();
    await d.click(saveBar.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    await expect(page.getByText(t('admin.projects.sharing.saved'), { exact: true })).toBeVisible();
    const stored = await page.request.get('/api/admin/projects/_settings');
    expect((await stored.json()).excerpts).toEqual({ ...DEFAULTS, placement: 'message' });
    await centre(place);
    await d.pause();
    await d.shot({
      slug: '02-next-to-the-question',
      title: 'Next to the question',
      description:
        'Saved: the start of the prompt now stays the same from turn to turn, so a model server with a prompt cache reads only what is new.'
    });
  }
});
