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
 * Steps 4 and 5 (#4664) show the switch for sub-agents that work on after the
 * answer under Limits & retention, and the limits a group lowers for its
 * members.
 *
 * The cleanup switches the feature off, removes the group's limit and removes
 * the setting from the shipped Chat app, so every look starts from a fresh install's state.
 */

const APP_ID = 'chat';
const GROUP = 'users';

/** Scroll an element to the middle of the viewport, so its label and help are on screen. */
const centre = locator => locator.evaluate(el => el.scrollIntoView({ block: 'center' }));

defineWalkthrough({
  name: 'sub-agents-setting',
  title: 'Sub-agents: the preview feature and the delegation setting of an app',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    const off = await request.put('/api/admin/features', { data: { subAgents: false } });
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (off.status() === 401) return;
    if (!off.ok()) throw new Error(`Switching the feature off failed: HTTP ${off.status()}`);
    const group = await request.put(`/api/admin/groups/${GROUP}`, { data: { runLimits: null } });
    if (!group.ok()) throw new Error(`Restoring the group failed: HTTP ${group.status()}`);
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
    await expect(page.getByTestId('app-delegation-numbers')).toBeVisible();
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
        'Saved as "delegation": "extensive" in the app file. The line under the help text names what the level means with the limits in force: sub-agents per answer, tokens for each, and the most tokens all of them can use.'
    });

    // 4 · The switch for sub-agents that work on after the answer.
    await d.step(4, 'Limits & retention: sub-agents may work on after the answer');
    await page.goto('/admin/limits');
    await d.click(page.getByTestId('limits-edit-runs'));
    const runs = page.getByTestId('limits-drawer');
    await expect(runs).toBeVisible();
    const background = runs.getByTestId('limit-runs-subAgents-background');
    await expect(background).toBeVisible();
    await background.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(background);
    await d.pause();
    await d.shot({
      slug: '04-background-switch',
      title: 'Sub-agents may work on after the answer',
      description:
        'The Runs editor under Admin → Platform → Limits & retention has the switch below the sub-agent limits. It applies to the next answer.'
    });

    // 5 · A group lowers the limits for its members.
    await d.step(5, 'A group lowers the sub-agent limits for its members');
    await page.goto(`/admin/groups/${GROUP}`);
    const section = page.getByTestId('group-sub-agent-limits');
    await expect(section).toBeVisible();
    const perAnswer = section.getByTestId('group-sub-agents-maxPerRun').getByRole('spinbutton');
    await section.scrollIntoViewIfNeeded();
    await d.type(perAnswer, '1');
    await section.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '05-group-limits',
      title: 'Sub-agent limits of a group',
      description:
        'Admin → Groups → a group: the section Sub-agents. An empty field names the value of the installation; a number lowers the limit for the members.'
    });

    // Saving returns to the list of groups.
    await d.click(saveBar.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    await expect(saveBar).toBeHidden();
    const groups = await page.request.get('/api/admin/groups');
    expect(groups.ok(), 'read the groups').toBe(true);
    expect(
      (await groups.json()).groups?.[GROUP]?.runLimits?.subAgents,
      'the limit is stored'
    ).toEqual({ maxPerRun: 1 });
  }
});
