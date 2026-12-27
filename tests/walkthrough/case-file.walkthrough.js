// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Case files (docs/case-files.md): a person saves an answer of theirs as a file
 * for support, without and with its texts; an admin saves one from a rating.
 */

const QUESTIONS = {
  en: 'Please draft a reply to grace.hopper@example.com about order 4711.',
  de: 'Bitte entwirf eine Antwort an grace.hopper@example.com zur Bestellung 4711.'
};

let featureWasOn = false;

defineWalkthrough({
  name: 'case-file',
  title: 'Save an answer as a file for support',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const response = await request.get('/api/chats');
    if (response.status() === 401) return;
    if (!response.ok()) throw new Error(`Listing the chats failed: HTTP ${response.status()}`);
    for (const chat of (await response.json()).items) {
      const deleted = await request.delete(`/api/chats/${chat.id}`);
      if (!deleted.ok() && deleted.status() !== 404) {
        throw new Error(`Deleting a chat failed: HTTP ${deleted.status()}`);
      }
    }
    if (!featureWasOn) {
      const restored = await request.put('/api/admin/features', { data: { caseFiles: false } });
      if (!restored.ok()) throw new Error(`Restoring failed: HTTP ${restored.status()}`);
    }
  },
  journey: async ({ page, d, look, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await (await page.request.get('/api/admin/features')).json();
    featureWasOn = features.items?.find(feature => feature.id === 'caseFiles')?.enabled === true;
    const switched = await page.request.put('/api/admin/features', { data: { caseFiles: true } });
    expect(switched.ok()).toBe(true);

    // 1 · An answer that did not help.
    const question = QUESTIONS[look.language];
    await page.goto('/apps/chat');
    await page.waitForFunction(() => {
      const saved = window.sessionStorage.getItem('ai_hub_app_settings_chat');
      return Boolean(saved && JSON.parse(saved).selectedModel);
    });
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable();
    await d.step(1, 'An answer did not help');
    await d.type(input, question);
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    await expect(
      page.getByText(`E2E reply to: ${question} (turn 1)`).filter({ visible: true }).first()
    ).toBeVisible({ timeout: 30_000 });
    const toolbar = page
      .getByRole('toolbar', { name: t('chatMessage.toolbar.label') })
      .filter({ visible: true })
      .last();
    const down = toolbar.getByRole('button', { name: t('feedback.notHelpful'), exact: true });
    await d.click(down);
    const popover = page.getByRole('dialog', { name: t('feedback.whatWentWrong') });
    await d.click(popover.getByRole('button', { name: t('feedback.send') }));
    await expect(down).toHaveAttribute('data-recorded', 'true');

    // 2 · The menu entry.
    await d.step(2, 'Save it for support');
    await d.click(toolbar.getByTestId('answer-more'));
    const entry = page.getByRole('menuitem', { name: t('caseFile.action') });
    await expect(entry).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '01-menu',
      title: 'The menu of an answer',
      description: 'More actions of the answer, with "Save for support…".'
    });
    await d.click(entry);

    // 3 · Without texts.
    const dialog = page.getByRole('dialog', { name: t('caseFile.title') });
    const preview = dialog.getByTestId('case-file-preview');
    await expect(preview).toContainText('"content": "none"', { timeout: 20_000 });
    await expect(preview).not.toContainText('E2E reply');
    await d.step(3, 'The file holds no text by default');
    await d.point(preview);
    await d.pause();
    await d.shot({
      slug: '02-without-texts',
      title: 'Without texts',
      description: 'The default: the preview shows steps, times and the sizes of the texts only.'
    });

    // 4 · With texts: masked, and only after reading it.
    await d.step(4, 'With texts, personal data is replaced');
    await d.click(dialog.getByRole('radio', { name: t('caseFile.withTexts'), exact: true }));
    await expect(preview).toContainText('[EMAIL_1]', { timeout: 20_000 });
    await expect(preview).not.toContainText('grace.hopper');
    const save = dialog.getByRole('button', { name: t('caseFile.save') });
    await expect(save).toBeDisabled();
    await preview.evaluate(element => {
      const at = element.textContent.indexOf('[EMAIL_1]') / element.textContent.length;
      element.scrollTop = at * element.scrollHeight - element.clientHeight / 2;
    });
    await d.pause();
    await d.shot({
      slug: '03-with-texts',
      title: 'With texts',
      description:
        'The warning that names of other people are not found, the masked text in the preview, and the confirmation that unlocks "Save file".'
    });

    // 5 · Saved.
    await d.click(dialog.getByRole('checkbox'));
    const download = page.waitForEvent('download');
    await d.click(save);
    expect((await download).suggestedFilename()).toMatch(/^ihub-case-.+\.json$/);
    await expect(dialog).toBeHidden();

    // 6 · The admin's side: from the rating.
    await d.step(5, 'An admin saves one from a rating, without texts');
    await page.goto('/admin/feedback');
    await d.click(
      page
        .getByRole('navigation', { name: t('admin.feedback.tabsLabel') })
        .getByText(t('admin.feedback.tabs.review'), { exact: true })
    );
    const button = page.getByRole('button', { name: t('admin.caseFile.save') }).first();
    await expect(button).toBeVisible({ timeout: 20_000 });
    await button.scrollIntoViewIfNeeded();
    await d.point(button);
    await d.shot({
      slug: '04-admin-feedback',
      title: 'Admin → Feedback',
      description: 'Each new rating has "Save case file".'
    });
    const adminDownload = page.waitForEvent('download');
    await d.click(button);
    await adminDownload;
    await d.pause();
  }
});
