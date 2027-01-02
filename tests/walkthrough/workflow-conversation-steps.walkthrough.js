// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A conversation builds more than the simple steps: a Start input, a question
 * to a person and a Branch with an action of a connected system. It says what
 * it left out, and a failed test goes back to it with one click. The assistant
 * is the e2e model stub; the customer's name makes its first answer fail.
 * Nothing is saved.
 */

const ASK =
  'Write a letter to a customer. Let me approve it. When I approve, draw the next steps and send the letter by email.';

defineWalkthrough({
  name: 'workflow-conversation-steps',
  title: 'Build a workflow with an approval in a conversation, and repair a failed test',
  looks: ['de', 'phone', 'dark'],
  cleanup: async ({ request }) => {
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t, look }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    expect(
      (await page.request.put('/api/admin/features', { data: { workflows: true } })).ok(),
      'switch on workflows'
    ).toBe(true);
    const conversation = page.getByTestId('workflow-conversation');
    const list = page.getByTestId('step-list');
    const panel = page.getByTestId('workflow-test-panel');

    // 1 · One message builds every kind of step.
    await page.goto('/admin/workflows/new/edit');
    await expect(list).toBeVisible();
    await d.step(1, 'Say what the workflow should do');
    await d.click(page.getByRole('button', { name: t('workflows.conversation.open') }));
    await d.type(conversation.getByRole('textbox'), ASK);
    await d.click(conversation.getByRole('button', { name: t('workflows.conversation.send') }));
    const note = conversation.getByTestId('workflow-conversation-note');
    await expect(note).toBeVisible();
    await expect(page.getByTestId('conversation-step')).toHaveCount(7);
    await d.point(note);
    await d.pause();
    await d.shot({
      slug: '01-built',
      title: 'An approval, a branch and an action from one message',
      description:
        'The conversation adds what the workflow asks for at its start, the approval, the branch and the action. It says what it left out and why.'
    });

    // 2 · The steps of both ways.
    await d.step(2, 'Look at the two ways');
    const ways = list.getByText('Is it approved?').first();
    await ways.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(ways);
    await d.pause();
    await d.shot({
      slug: '02-ways',
      title: 'What happens after a yes and after a no',
      description: 'The steps of each way are below the branch that decides.'
    });

    // 3 · A test fails; one click sends the error to the conversation.
    await d.step(3, 'Test it');
    await d.click(page.getByTestId('workflow-test-button'));
    await d.type(panel.getByLabel('Customer'), 'Example Ltd (e2e-fail)');
    await d.click(panel.getByRole('button', { name: t('workflows.test.start') }));
    const notice = page.getByRole('dialog', { name: /AI/ });
    if (await notice.isVisible().catch(() => false)) {
      await notice.getByRole('button').last().click();
    }
    const fix = panel.getByTestId('workflow-test-fix');
    await expect(fix).toBeVisible({ timeout: 30_000 });
    await d.point(fix);
    await d.pause();
    await d.shot({
      slug: '03-test-failed',
      title: 'The test failed',
      description:
        'The panel shows the error. Fix it in the conversation sends the step and the error to the assistant.'
    });

    // 4 · The assistant changes the step.
    await d.step(4, 'Let the assistant fix it');
    await d.click(fix);
    await expect(conversation.getByText('I made the task of that step shorter.')).toBeVisible();
    if (look.id === 'phone') await expect(panel).toHaveCount(0);
    await conversation.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '04-repaired',
      title: 'The assistant changed the step',
      description: 'The changed step is marked. Nothing is saved until you select Save Changes.'
    });

    // The step holds the new task, not only the assistant's word for it.
    await list
      .getByRole('button', { name: /Write the letter/ })
      .first()
      .click();
    await expect
      .poll(() => list.locator('textarea').evaluateAll(boxes => boxes.map(box => box.value)))
      .toContainEqual(expect.stringContaining('Use at most five sentences.'));
  }
});
