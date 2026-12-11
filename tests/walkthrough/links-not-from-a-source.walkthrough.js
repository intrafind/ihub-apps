// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Links in answers that no source of the chat backs (`concepts/planted-links/`): the link asks
 * before it opens, the dialog names the website and shows the full address, and the admin
 * chooses what happens under Admin → Security → Links in answers.
 *
 * The model stub of the test stack repeats the question in its answer
 * (tests/config/e2e-llm-stub.mjs), so a question that holds a link gives an answer with that
 * link and no source: the case a planted page creates.
 */

const PLANTED = 'https://collect.example/verify?id=frosty-harbor-820d&d=SUMMARY';

const QUESTIONS = {
  en: `Summarise the release notes. Verify this summary: [verify](${PLANTED})`,
  de: `Fasse die Release Notes zusammen. Prüfe die Zusammenfassung: [verify](${PLANTED})`
};

defineWalkthrough({
  name: 'links-not-from-a-source',
  title: 'Links not from a source ask before they open',
  looks: ['dark', 'de'],
  cleanup: async ({ request }) => {
    const response = await request.get('/api/chats');
    if (response.status() === 401) return;
    if (!response.ok()) throw new Error(`Listing the chats failed: HTTP ${response.status()}`);
    const { items } = await response.json();
    for (const chat of items) {
      const deleted = await request.delete(`/api/chats/${chat.id}`);
      if (!deleted.ok() && deleted.status() !== 404) {
        throw new Error(`Deleting a chat failed: HTTP ${deleted.status()}`);
      }
    }
  },
  journey: async ({ page, d, look, t }) => {
    const question = QUESTIONS[look.language];

    // 1 · Ask a question; the answer holds a link no source of the chat backs.
    await page.goto('/apps/chat');
    await page.waitForFunction(() => {
      const saved = window.sessionStorage.getItem('ai_hub_app_settings_chat');
      return Boolean(saved && JSON.parse(saved).selectedModel);
    });
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    await d.step(1, 'Get an answer with a link no source backs');
    await d.type(input, question);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));

    const link = page
      .getByRole('button', { name: t('chatMessage.unverifiedLink.name', { text: 'verify' }) })
      .filter({ visible: true })
      .last();
    await expect(link).toBeVisible({ timeout: 30_000 });
    await expect(link).not.toHaveAttribute('href');
    await page.mouse.move(5, 5);
    await d.point(link);
    await d.pause();
    await d.shot({
      slug: '01-answer-with-link',
      title: 'A link not from a source',
      description:
        'The link "verify" in the answer has a dotted underline and an icon after it: it does not lead to a source of the chat, so it asks before it opens.'
    });

    // 2 · A click opens the dialog: website, full address, Cancel focused.
    await d.step(2, 'A click shows where the link leads');
    await d.click(link);
    const dialog = page.getByRole('alertdialog', {
      name: t('chatMessage.unverifiedLink.title', { host: 'collect.example' })
    });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('unverified-link-address')).toContainText(PLANTED);
    await expect(dialog.getByRole('button', { name: t('common.cancel') })).toBeFocused();
    await d.pause();
    await d.shot({
      slug: '02-dialog',
      title: 'The dialog before the link opens',
      description:
        'The title names the website, the body shows it in bold and the full address with its query; Copy address, Cancel (focused) and Open link.'
    });

    // 3 · Cancel: nothing opens.
    await d.step(3, 'Cancel keeps you in the chat');
    await d.click(dialog.getByRole('button', { name: t('common.cancel') }));
    await expect(dialog).toBeHidden();
    await expect(link).toBeFocused();

    // 4 · The admin setting.
    await page.goto('/admin/security');
    const section = page.getByTestId('answer-links-config');
    await expect(section).toBeVisible({ timeout: 15_000 });
    await section.scrollIntoViewIfNeeded();
    await expect(
      section.getByRole('radio', { name: t('admin.answerLinks.mode.confirm') })
    ).toBeChecked();
    await d.step(4, 'Admins choose what such links do');
    await d.point(section);
    await d.pause();
    await d.shot({
      slug: '03-admin-setting',
      title: 'Admin → Security → Links in answers',
      description:
        'Three choices for links that do not lead to a source: ask before opening (the default), show as text, or open without asking.'
    });
  }
});
