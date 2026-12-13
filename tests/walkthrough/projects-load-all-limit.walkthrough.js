// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The load-all limit of projects (`platform.projects.loadAllMaxTokens`) has no
 * default any more: a request loads project text in full up to 40 % of the
 * model's context window. An admin can still set a limit under Admin →
 * Projects → Project settings, "Most tokens loaded in full per request"; an
 * empty field is no limit, and saving it empty removes the key.
 *
 * The journey sets the limit to 50000, saves, clears it and saves again. It
 * ends on the token estimate of an admin project with one typed note, whose
 * budget line names the default model of the test stack (the stub, a window
 * of 8,000 tokens: 3,200 tokens loaded in full). The note needs no outside
 * service.
 *
 * The cleanup removes the limit and the project, so every look starts from a
 * fresh install's state.
 */

/** The admin project the estimate step creates. */
const PROJECT_ID = 'walkthrough-load-all';

/**
 * Scroll an element to the middle of the viewport, so a screen shows its label
 * above and its help below (`scrollIntoViewIfNeeded` leaves it at an edge).
 */
const centre = locator => locator.evaluate(el => el.scrollIntoView({ block: 'center' }));

/** The limit the admin sets: the old default. */
const LIMIT = '50000';

defineWalkthrough({
  name: 'projects-load-all-limit',
  title: 'Projects: no fixed limit on the text loaded in full',
  looks: ['de'],
  cleanup: async ({ request }) => {
    const cleared = await request.put('/api/admin/projects/_settings', {
      data: { loadAllMaxTokens: null }
    });
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (cleared.status() === 401) return;
    if (!cleared.ok()) throw new Error(`Removing the limit failed: HTTP ${cleared.status()}`);
    const deleted = await request.delete(`/api/admin/projects/${PROJECT_ID}`);
    if (!deleted.ok() && deleted.status() !== 404) {
      throw new Error(`Deleting the project failed: HTTP ${deleted.status()}`);
    }
  },
  journey: async ({ page, d, t }) => {
    const saveBar = page.getByRole('region', { name: t('admin.ui.saveBar.label') });
    const saveButton = saveBar.getByRole('button', { name: t('admin.ui.save'), exact: true });

    // 1 · Admin → Projects → Project settings: the field is empty, no limit.
    await page.goto('/admin/projects');
    const settings = page.getByText(t('admin.projects.settings.title'), { exact: true });
    await expect(settings).toBeVisible();
    await d.step(1, 'Open the project settings');
    await d.click(settings);
    const field = page.getByLabel(t('admin.projects.loadAllCap.label'));
    await expect(field).toBeVisible();
    await expect(field).toHaveValue('');
    await expect(field).toHaveAttribute('placeholder', t('admin.projects.loadAllCap.none'));
    await centre(field);
    await d.point(field);
    await d.pause();
    await d.shot({
      slug: '01-no-limit',
      title: 'No limit by default',
      description:
        'The new field "Most tokens loaded in full per request" is empty ("No limit"); its help says that projects load up to 40 % of the context window.'
    });

    // 2 · Set the old default as a limit and save.
    await d.step(2, 'Set a limit of 50,000 tokens and save');
    await d.type(field, LIMIT);
    await expect(field).toHaveValue(LIMIT);
    await expect(saveBar).toBeVisible();
    await d.click(saveButton);
    const saved = page.getByText(t('admin.projects.sharing.saved'), { exact: true });
    await expect(saved).toBeVisible();
    await expect(field).toHaveValue(LIMIT);
    await centre(field);
    await d.pause();
    await d.shot({
      slug: '02-limit-saved',
      title: 'A limit of 50,000 tokens',
      description:
        'The admin entered 50000 and saved: every request loads at most 50,000 tokens of project text in full, the behaviour before this change.'
    });

    // 3 · Clear the field and save: the limit is gone.
    await d.step(3, 'Clear the field and save: no limit');
    await d.click(field);
    await field.fill('');
    await expect(saveBar).toBeVisible();
    await d.click(saveButton);
    await expect(saved).toBeVisible();
    await expect(field).toHaveValue('');
    const stored = await page.request.get('/api/admin/projects/_settings');
    expect(stored.ok(), 'read the project settings').toBe(true);
    expect((await stored.json()).loadAllMaxTokens, 'the limit is removed').toBeNull();
    await centre(field);
    await d.pause();
    await d.shot({
      slug: '03-limit-removed',
      title: 'The limit is removed',
      description:
        'Saved with an empty field: the key is removed from platform.json (not set to 0), and the field shows "No limit" again.'
    });

    // 4 · The token estimate of a project names what bounds its budget.
    const created = await page.request.post('/api/admin/projects', {
      data: { id: PROJECT_ID, name: { en: 'Load-all walkthrough', de: 'Load-all-Rundgang' } }
    });
    expect(created.ok(), 'create the project').toBe(true);
    const item = await page.request.post(`/api/admin/projects/${PROJECT_ID}/items`, {
      data: {
        kind: 'upload',
        ref: {},
        name: 'note.md',
        text: '# Rent\n\nThe rent of the office is due on the first working day of each month.'
      }
    });
    expect(item.ok(), 'add a typed note').toBe(true);
    await page.goto(`/admin/projects/${PROJECT_ID}`);
    const estimate = page.getByRole('button', { name: t('projects.estimate.button') });
    await expect(estimate).toBeVisible();
    await d.step(4, 'Estimate the tokens of a project');
    await d.click(estimate);
    const panel = page.getByTestId('project-estimate');
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await expect(panel).toContainText('3.2K');
    await panel.scrollIntoViewIfNeeded();
    await d.point(panel);
    await d.pause();
    await d.shot({
      slug: '04-estimate',
      title: 'The budget of the estimate',
      description:
        'The estimate measures the project against the default model of the test stack: 40 % of its 8,000-token window, 3.2K tokens, with no platform limit in between.'
    });
  }
});
