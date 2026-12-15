// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A skill made available in all apps: the switch on the Configuration tab of
 * Admin → Skills → <skill>, stored as `availableInAllApps` in
 * `config/skills.json`, and the shipped Chat app (skills on, lists only
 * `skill-builder`) offering the skill in its `/` picker.
 *
 * The journey switches the skills feature on first (off on a fresh install).
 * The cleanup takes the skill out of all apps and switches the feature off, so
 * every look starts from a fresh install's state.
 */

const SKILL = 'interview-to-blog';

/** Scroll an element to the middle of the viewport, so its label and help are on screen. */
const centre = locator => locator.evaluate(el => el.scrollIntoView({ block: 'center' }));

defineWalkthrough({
  name: 'skill-in-all-apps',
  title: 'Make a skill available in all apps',
  looks: ['de'],
  cleanup: async ({ request }) => {
    const reset = await request.put(`/api/admin/skills/${SKILL}`, {
      data: { availableInAllApps: false }
    });
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (reset.status() === 401) return;
    const off = await request.put('/api/admin/features', { data: { skills: false } });
    if (!off.ok()) throw new Error(`Switching skills off failed: HTTP ${off.status()}`);
  },
  journey: async ({ page, d, t }) => {
    // An admin of a fresh install would be sent to the setup wizard first.
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const on = await page.request.put('/api/admin/features', { data: { skills: true } });
    expect(on.ok(), 'switch the skills feature on').toBe(true);
    const saveBar = page.getByRole('region', { name: t('admin.ui.saveBar.label') });

    // 1 · The skill's Configuration tab: the new switch, off.
    await page.goto(`/admin/skills/${SKILL}`);
    const configTab = page.getByRole('button', { name: t('admin.skills.tabs.configuration') });
    await expect(configTab).toBeVisible();
    await d.step(1, 'Open the skill and its Configuration tab');
    await d.click(configTab);
    const checkbox = page.getByLabel(t('admin.skills.field.availableInAllApps'));
    await expect(checkbox).not.toBeChecked();
    await centre(checkbox);
    await d.point(checkbox);
    await d.pause();
    await d.shot({
      slug: '01-switch',
      title: 'Available in all apps',
      description:
        'The Configuration tab of a skill has the new switch, off by default. Its help says that every app with skills turned on offers the skill, and that group access still decides who can use it.'
    });

    // 2 · Checked and saved.
    await d.step(2, 'Check "Available in all apps" and save');
    await d.click(checkbox);
    await d.click(saveBar.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    await expect(saveBar).toBeHidden();
    const stored = await page.request.get(`/api/admin/skills/${SKILL}`);
    expect(stored.ok(), 'read the skill').toBe(true);
    expect((await stored.json()).availableInAllApps, 'the setting is stored').toBe(true);
    await expect(checkbox).toBeChecked();
    await centre(checkbox);
    await d.pause();
    await d.shot({
      slug: '02-saved',
      title: 'Saved',
      description:
        'Saved as "availableInAllApps": true for the skill in config/skills.json. No app file changes.'
    });

    // 3 · The Chat app, which lists only skill-builder, offers the skill.
    await page.goto('/apps/chat');
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeVisible();
    await d.step(3, 'Type / in the Chat app');
    await d.click(input);
    // The command menu opens on the key "/" itself.
    await page.keyboard.press('/');
    const menu = page.getByTestId('command-menu');
    await expect(menu).toBeVisible();
    await page.keyboard.type('interview');
    await expect(menu.getByText(SKILL).first()).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-picker',
      title: 'The skill in an app that does not list it',
      description:
        'The Chat app turns skills on but lists only the Skill Builder. Its / picker now also offers interview-to-blog.'
    });
  }
});
