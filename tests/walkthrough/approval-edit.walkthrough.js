// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The approval card lists a tool call's arguments in plain words and lets the
 * person change them before approving: the model stub (`e2e-script:approval-edit`)
 * asks to schedule a task, the Chat app asks before every call that writes, the
 * card shows each value on its own row, Edit turns them into fields, and
 * "Approve with my changes" runs the call with the edited name.
 *
 * The journey lets the shipped Chat app schedule tasks and ask before writes;
 * the cleanup takes both back and deletes the chat.
 */

const APP_ID = 'chat';
const NEW_NAME = { en: 'Monday ticket digest', de: 'Ticket-Übersicht am Montag' };

/** The visible copy of a locator: the chat also holds hidden ones for the other width. */
const visible = locator => locator.filter({ visible: true }).first();

/** The Chat app as shipped, for the cleanup. */
let original = null;

defineWalkthrough({
  name: 'approval-edit',
  title: 'Change a tool call before you approve it',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    if (original) {
      const saved = await request.put(`/api/admin/apps/${APP_ID}`, { data: original });
      if (!saved.ok()) throw new Error(`Resetting the app failed: HTTP ${saved.status()}`);
      original = null;
    }
    const chats = await request.get('/api/chats');
    if (chats.status() === 401) return;
    if (!chats.ok()) throw new Error(`Listing the chats failed: HTTP ${chats.status()}`);
    for (const chat of (await chats.json()).items || []) {
      const deleted = await request.delete(`/api/chats/${chat.id}`);
      if (!deleted.ok() && deleted.status() !== 404) {
        throw new Error(`Deleting a chat failed: HTTP ${deleted.status()}`);
      }
    }
  },
  journey: async ({ page, d, look, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const on = await page.request.put('/api/admin/features', { data: { scheduledTasks: true } });
    expect(on.ok()).toBe(true);
    original = await (await page.request.get(`/api/admin/apps/${APP_ID}`)).json();
    const saved = await page.request.put(`/api/admin/apps/${APP_ID}`, {
      data: {
        ...original,
        integrations: {
          ...(original.integrations || {}),
          ihub: { actions: ['schedule_task'] }
        },
        toolApproval: { default: 'writes' }
      }
    });
    expect(saved.ok()).toBe(true);

    // 1 · The assistant asks to schedule a task; the card lists what it sends.
    await page.goto(`/apps/${APP_ID}`);
    await page.waitForFunction(id => {
      const stored = window.sessionStorage.getItem(`ai_hub_app_settings_${id}`);
      return Boolean(stored && JSON.parse(stored).selectedModel);
    }, APP_ID);
    const input = visible(page.getByRole('textbox', { name: t('chat.inputLabel') }));
    await expect(input).toBeEditable();
    await d.step(1, 'The assistant asks before it schedules a task');
    await d.type(input, 'e2e-script:approval-edit');
    await d.click(visible(page.getByRole('button', { name: t('common.send'), exact: true })));
    const card = visible(page.getByTestId('tool-approval-card'));
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId('tool-approval-args')).toContainText('Weekly ticket digest');
    await card.evaluate(el => el.scrollIntoView({ block: 'start' }));
    await d.point(card.getByTestId('tool-approval-args'));
    await d.pause();
    await d.shot({
      slug: '01-arguments',
      title: 'The arguments in plain words',
      description:
        'The approval card lists each value the assistant wants to send on its own row: Name, Instructions as a text block, Schedule as JSON and Memory as Yes. Edit sits beside the Arguments heading; the link below shows the exact JSON.'
    });

    // 2 · Edit: the values become fields.
    await d.step(2, 'Edit the values');
    await d.click(card.getByRole('button', { name: t('chat.toolApproval.edit') }));
    const nameField = card.getByLabel('Name', { exact: true });
    await expect(nameField).toBeVisible();
    await nameField.fill('');
    await d.type(nameField, NEW_NAME[look.language]);
    await d.pause(800);
    await d.shot({
      slug: '02-edit',
      title: 'Change a value before approving',
      description: `The name, the instructions and Memory are fields now; the schedule stays as JSON. The name reads "${NEW_NAME[look.language]}", and the button reads Approve with my changes.`
    });

    // 3 · Approve with the change: the call runs with the edited name.
    await d.step(3, 'Approve with your changes');
    await d.click(card.getByRole('button', { name: t('chat.toolApproval.approveEdited') }));
    const decided = visible(page.getByTestId('tool-approval-edited'));
    await expect(decided).toBeVisible({ timeout: 30_000 });
    await expect(visible(page.getByTestId('tool-approval-args'))).toContainText(
      NEW_NAME[look.language]
    );
    const ran = visible(page.getByTestId('tool-approval-args'));
    await ran.evaluate(el => el.scrollIntoView({ block: 'start' }));
    await d.point(ran);
    await d.pause();
    await d.shot({
      slug: '03-approved',
      title: 'The call runs with your values',
      description:
        'The card shows the values that ran, with the new name, and says you changed them before approving. The assistant goes on from there.'
    });
  }
});
