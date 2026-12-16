// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Sub-agents, slice C of the agents epic (#3196): the preview feature
 * **Sub-agents** under Admin → Features, and the app setting it brings,
 * "Delegation to sub-agents" in the Tools card of the app editor (group
 * "Knowledge and tools"). An app that sets none is Normal; Off and Extensive
 * are stored as `delegation` in the app file, Normal by leaving it out.
 *
 * Nothing delegates yet: the sub-agents themselves come with the next pull
 * request. The journey shows where an admin switches the feature on and sets
 * the level.
 *
 * The cleanup switches the feature off and removes the setting from the
 * shipped Chat app, so every look starts from a fresh install's state.
 */

const APP_ID = 'chat';

/** Scroll an element to the middle of the viewport, so its label and help are on screen. */
const centre = locator => locator.evaluate(el => el.scrollIntoView({ block: 'center' }));

defineWalkthrough({
  name: 'sub-agents-setting',
  title: 'Sub-agents: the preview feature and the delegation setting of an app',
  looks: ['de'],
  cleanup: async ({ request }) => {
    const off = await request.put('/api/admin/features', { data: { subAgents: false } });
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (off.status() === 401) return;
    if (!off.ok()) throw new Error(`Switching the feature off failed: HTTP ${off.status()}`);
    const read = await request.get(`/api/admin/apps/${APP_ID}`);
    if (!read.ok()) throw new Error(`Reading the app failed: HTTP ${read.status()}`);
    const app = await read.json();
    if (!Object.hasOwn(app, 'delegation')) return;
    delete app.delegation;
    const saved = await request.put(`/api/admin/apps/${APP_ID}`, { data: app });
    if (!saved.ok()) throw new Error(`Resetting the app failed: HTTP ${saved.status()}`);
  },
  journey: async ({ page, d, t }) => {
    // An admin of a fresh install would be sent to the setup wizard first.
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const saveBar = page.getByRole('region', { name: t('admin.ui.saveBar.label') });

    // 1 · Admin → Features: Sub-agents is a preview feature, off.
    await page.goto('/admin/features');
    // The switch is named by the feature's name, which comes from the server in the UI language.
    const toggle = page.locator('[aria-labelledby="feature-name-subAgents"]');
    const name = page.locator('#feature-name-subAgents');
    await expect(name).toBeVisible();
    await d.step(1, 'Switch on the preview feature Sub-agents');
    await centre(name);
    await d.point(name);
    await d.pause();
    await d.shot({
      slug: '01-feature',
      title: 'The preview feature Sub-agents',
      description:
        'Admin → Features lists Sub-agents under Preview, off by default. Its text says what a sub-agent is and that its hidden chat goes with the chat it worked for.'
    });
    await d.click(toggle);
    await d.click(saveBar.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    await expect(saveBar).toBeHidden();

    // 2 · The app editor: the setting in the Tools card, Normal by default.
    await page.goto(`/admin/apps/${APP_ID}`);
    // The group's own header (the group navigation has a button of the same name).
    const groupButton = page.locator('#app-group-knowledge-header');
    await expect(groupButton).toBeVisible();
    await d.step(2, 'Open "Knowledge and tools" in the app editor');
    if ((await groupButton.getAttribute('aria-expanded')) !== 'true') await d.click(groupButton);
    const select = page.getByLabel(t('admin.apps.edit.delegation'));
    await expect(select).toHaveValue('normal');
    await centre(select);
    await d.point(select);
    await d.pause();
    await d.shot({
      slug: '02-normal',
      title: 'Delegation to sub-agents: Normal',
      description:
        'The Tools card has the new setting. An app that sets none is Normal: up to 3 sub-agents per answer with half the token budget each, never more than the sub-agent limits.'
    });

    // 3 · Extensive, saved.
    await d.step(3, 'Choose Extensive and save');
    await select.selectOption('extensive');
    await d.click(saveBar.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    await expect(saveBar).toBeHidden();
    const stored = await page.request.get(`/api/admin/apps/${APP_ID}`);
    expect(stored.ok(), 'read the app').toBe(true);
    expect((await stored.json()).delegation, 'the level is stored').toBe('extensive');
    await centre(select);
    await d.pause();
    await d.shot({
      slug: '03-extensive',
      title: 'Delegation to sub-agents: Extensive',
      description:
        'Saved as "delegation": "extensive" in the app file: the app may start as many sub-agents as the sub-agent limits under Run limits allow.'
    });
  }
});
