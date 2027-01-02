// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Sub-agents (#3196, #4664, #4665): where an admin decides whether and how
 * much chats hand to sub-agents.
 *
 * 1 the preview feature **Sub-agents** under Admin → Features; 2 and 3 the app
 * setting "Delegation to sub-agents" in the Tools card of the app editor (an
 * app that sets none is Off, the shipped Chat app is Normal); 4 the setting
 * **Sub-agents** of a model, which lowers the level for every chat on it; 5 the
 * switch for sub-agents that work on after the answer under Limits &
 * retention; 6 the limits a group lowers for its members; 7 the column and
 * filter Sub-agents under Admin → Apps; 8 the field Sub-agents in the agent
 * form.
 *
 * The cleanup switches agents off and sub-agents on, as a fresh install has them, removes the group's limit, sets the
 * shipped Chat app back to Normal and removes the model's setting, so every
 * look starts from a fresh install's state.
 */

const APP_ID = 'chat';
const MODEL_ID = 'e2e-stub-tools';
const GROUP = 'users';

/** Scroll an element to the middle of the viewport, so its label and help are on screen. */
const centre = locator => locator.evaluate(el => el.scrollIntoView({ block: 'center' }));

defineWalkthrough({
  name: 'sub-agents-setting',
  title: 'Sub-agents: the preview feature and the delegation setting of an app',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    const off = await request.put('/api/admin/features', {
      data: { subAgents: true, agents: false }
    });
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (off.status() === 401) return;
    if (!off.ok()) throw new Error(`Resetting the features failed: HTTP ${off.status()}`);
    const group = await request.put(`/api/admin/groups/${GROUP}`, { data: { runLimits: null } });
    if (!group.ok()) throw new Error(`Restoring the group failed: HTTP ${group.status()}`);
    const read = await request.get(`/api/admin/apps/${APP_ID}`);
    if (!read.ok()) throw new Error(`Reading the app failed: HTTP ${read.status()}`);
    const app = await read.json();
    // The shipped Chat app is Normal (#4665).
    if (app.delegation !== 'normal') {
      app.delegation = 'normal';
      const saved = await request.put(`/api/admin/apps/${APP_ID}`, { data: app });
      if (!saved.ok()) throw new Error(`Resetting the app failed: HTTP ${saved.status()}`);
    }
    const model = await request.get(`/api/admin/models/${MODEL_ID}`);
    if (!model.ok()) throw new Error(`Reading the model failed: HTTP ${model.status()}`);
    const stored = await model.json();
    if (!Object.hasOwn(stored, 'subAgents')) return;
    delete stored.subAgents;
    const saved = await request.put(`/api/admin/models/${MODEL_ID}`, { data: stored });
    if (!saved.ok()) throw new Error(`Resetting the model failed: HTTP ${saved.status()}`);
  },
  journey: async ({ page, d, t, look }) => {
    // An admin of a fresh install would be sent to the setup wizard first.
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const saveBar = page.getByRole('region', { name: t('admin.ui.saveBar.label') });

    // 1 · Admin → Features: Sub-agents is a preview feature, on in a new installation.
    // Other journeys on the same server switch it off when they end.
    const on = await page.request.put('/api/admin/features', { data: { subAgents: true } });
    if (!on.ok()) throw new Error(`Switching the feature on failed: HTTP ${on.status()}`);
    await page.goto('/admin/features');
    // The switch is named by the feature's name, which comes from the server in the UI language.
    const toggle = page.locator('[aria-labelledby="feature-name-subAgents"]');
    const name = page.locator('#feature-name-subAgents');
    await expect(name).toBeVisible();
    await expect(toggle).toBeChecked();
    await d.step(1, 'Find the preview feature Sub-agents');
    await centre(name);
    await d.point(name);
    await d.pause();
    await d.shot({
      slug: '01-feature',
      title: 'The preview feature Sub-agents',
      description:
        'Admin → Features lists Sub-agents under Preview, on in a new installation. Its text says what a sub-agent is and that its hidden chat goes with the chat it worked for.'
    });

    // 2 · The app editor: the setting in the Tools card. The shipped Chat app is Normal.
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
        'The Tools card has the setting. A new app is Off; the shipped Chat app is Normal: up to 3 sub-agents per answer with half the token budget each, never more than the sub-agent limits.'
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

    // 4 · A model lowers the level for every chat on it.
    await d.step(4, 'A model lowers the level for its chats');
    await page.goto(`/admin/models/${MODEL_ID}`);
    const perModel = page.getByLabel(t('admin.models.fields.subAgents'), { exact: true });
    await expect(perModel).toHaveValue('allowed');
    await perModel.selectOption('normal');
    await centre(perModel);
    await d.point(perModel);
    await d.pause();
    await d.shot({
      slug: '04-model',
      title: 'Sub-agents of a model: Up to Normal',
      description:
        'Admin → Models → a model: Sub-agents is Allowed, Up to Normal or Not allowed. The lower of the app and the model applies, so an Extensive app is Normal on this model.'
    });
    // Saving returns to the list of models.
    await d.click(saveBar.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    await expect(saveBar).toBeHidden();
    const model = await page.request.get(`/api/admin/models/${MODEL_ID}`);
    expect(model.ok(), 'read the model').toBe(true);
    expect((await model.json()).subAgents, 'the setting is stored').toBe('normal');

    // 5 · The switch for sub-agents that work on after the answer.
    await d.step(5, 'Limits & retention: sub-agents may work on after the answer');
    await page.goto('/admin/limits');
    await d.click(page.getByTestId('limits-edit-runs'));
    const runs = page.getByTestId('limits-drawer');
    await expect(runs).toBeVisible();
    const caps = runs.getByTestId('limit-runs-subAgents-maxConcurrent');
    await expect(caps).toBeVisible();
    await caps.evaluate(el => el.scrollIntoView({ block: 'start' }));
    await d.pause();
    await d.shot({
      slug: '05-all-sub-agents',
      title: 'Sub-agents of the installation and of one model',
      description:
        'The Runs editor has two limits for the installation: sub-agents working at once for all users, and with one model. Both are empty at first, which means no limit.'
    });
    const background = runs.getByTestId('limit-runs-subAgents-background');
    await expect(background).toBeVisible();
    await background.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(background);
    await d.pause();
    await d.shot({
      slug: '05-background-switch',
      title: 'Sub-agents may work on after the answer',
      description:
        'The Runs editor under Admin → Platform → Limits & retention has the sub-agent limits, with the tokens all sub-agents of one answer may use together, and the switch below them. It applies to the next answer.'
    });

    // 6 · A group lowers the limits for its members.
    await d.step(6, 'A group lowers the sub-agent limits for its members');
    await page.goto(`/admin/groups/${GROUP}`);
    const section = page.getByTestId('group-sub-agent-limits');
    await expect(section).toBeVisible();
    const perAnswer = section.getByTestId('group-sub-agents-maxPerRun').getByRole('spinbutton');
    await section.scrollIntoViewIfNeeded();
    await d.type(perAnswer, '1');
    await section.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '06-group-limits',
      title: 'Sub-agent limits of a group',
      description:
        'Admin → Groups → a group: the section Sub-agents. An empty field names the value of the installation; a number lowers the limit for the members.'
    });

    const fileChars = section.getByTestId('group-sub-agents-maxFileChars').getByRole('spinbutton');
    await centre(fileChars);
    await d.point(fileChars);
    await d.pause();
    await d.shot({
      slug: '06-group-file-limit',
      title: 'How much of a file a sub-agent gets',
      description:
        'The last limit of the group: the characters of a file of the chat that a sub-agent gets with its task, 80,000 unless changed.'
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

    // 7 · Admin → Apps: which apps hand work to sub-agents.
    await d.step(7, 'Admin → Apps lists the level of every app');
    await page.goto('/admin/apps');
    const level = page.getByTestId(`app-delegation-${APP_ID}`);
    const filter = page.getByLabel(t('admin.apps.delegationLabel'), { exact: true });
    await expect(filter).toBeVisible();
    await filter.selectOption('extensive');
    // The column is hidden on a phone; the filter is not.
    if (look.id !== 'phone')
      await expect(level).toHaveText(t('admin.apps.delegationLevel.extensive'));
    await d.point(filter);
    await d.pause();
    await d.shot({
      slug: '07-apps-list',
      title: 'The apps that hand work to sub-agents',
      description:
        'Admin → Apps has the column Sub-agents and a filter for the level while the feature is on. Filtered to Extensive, the list shows the Chat app set in step 3.'
    });

    // 8 · The agent form: an agent sets its own level.
    await d.step(8, 'An agent sets its own level');
    const agentsOn = await page.request.put('/api/admin/features', { data: { agents: true } });
    expect(agentsOn.ok(), 'switch agents on').toBe(true);
    await page.goto('/agents/new');
    const agentLevel = page.getByTestId('agent-delegation');
    await expect(agentLevel).toBeVisible();
    await expect(agentLevel.getByRole('combobox')).toHaveValue('normal');
    await centre(agentLevel);
    await d.point(agentLevel);
    await d.pause();
    await d.shot({
      slug: '08-agent-form',
      title: 'Sub-agents in the agent form',
      description:
        'The agent form has the field Sub-agents: None, Normal or Extensive. A new agent is Normal, and the level applies to every chat with the agent.'
    });
  }
});
