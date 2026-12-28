// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The approval example rebuilt on the new steps: it researches a topic,
 * asks the person to approve, reject or have it revised, asks what to change
 * on a revision, researches again, and summarizes what was approved.
 *
 * The model is the e2e stub, which repeats what it was given, so the
 * research and the summary show the instructions the steps sent.
 */

const NAME = {
  en: 'Approval example: research, review, summarize',
  de: 'Genehmigungsbeispiel: recherchieren, prüfen, zusammenfassen'
};
const OPTION = {
  revise: { en: 'Request a revision', de: 'Überarbeitung anfordern' },
  approve: { en: 'Approve and summarize', de: 'Genehmigen und zusammenfassen' }
};
const TOPIC = 'Lake Constance';

defineWalkthrough({
  name: 'approval-example',
  title: 'Approve, or revise, the research of the approval example',
  looks: ['de'],
  cleanup: async ({ request }) => {
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t, look }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    expect(
      (await page.request.put('/api/admin/features', { data: { workflows: true } })).ok(),
      'switch on workflows'
    ).toBe(true);
    const lang = look.language === 'de' ? 'de' : 'en';

    // 1 · Start the approval example with a topic.
    await page.goto('/workflows');
    const card = page
      .getByTestId('workflows-group-provided')
      .getByTestId('workflow-card')
      .filter({ has: page.getByRole('button', { name: NAME[lang], exact: true }) });
    await expect(card).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await d.click(card.getByRole('button', { name: NAME[lang], exact: true }));
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await d.type(dialog.getByRole('textbox').first(), TOPIC);
    await d.step(1, 'Start the approval example with a topic');
    await d.pause();
    await d.shot({
      slug: '01-start',
      title: 'The topic to research',
      description: 'The approval example asks for one topic.'
    });

    // 2 · The research waits for a decision.
    await d.click(dialog.getByRole('button', { name: t('workflows.startModal.start') }));
    await expect(page).toHaveURL(/\/workflows\/runs\/[^/]+$/);
    const questionCard = page.getByTestId('checkpoint-card');
    await expect(questionCard.getByText(`Please review the research on "${TOPIC}"`)).toBeVisible({
      timeout: 20_000
    });
    await d.step(2, 'Review the research');
    await d.point(questionCard);
    await d.pause();
    await d.shot({
      slug: '02-review',
      title: 'Approve, reject or revise',
      description:
        'The run shows the research and waits: Approve and summarize, Reject, or Request a revision.'
    });

    // 3 · Ask for a revision and say what to change.
    await expect(async () => {
      await d.click(questionCard.getByRole('button', { name: OPTION.revise[lang], exact: true }));
      await expect(questionCard.getByTestId('checkpoint-held')).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 10_000 });
    const change = page
      .getByTestId('checkpoint-card')
      .getByText(`What should the revision of "${TOPIC}" change?`);
    await expect(change).toBeVisible({ timeout: 20_000 });
    await d.type(
      page.getByTestId('checkpoint-card').getByRole('textbox'),
      'Add the depth of the lake.'
    );
    await d.step(3, 'Say what the revision should change');
    await d.pause();
    await d.shot({
      slug: '03-revise',
      title: 'What to change',
      description:
        'A revision asks what to change. The next round of research reads the first one and this answer.'
    });
    await d.click(page.getByRole('button', { name: t('workflows.checkpoint.submit') }));

    // 4 · Approve the revised research; the summary is the result.
    const again = page.getByTestId('checkpoint-card');
    await expect(
      again.getByRole('button', { name: OPTION.approve[lang], exact: true })
    ).toBeVisible({
      timeout: 20_000
    });
    // A new question ignores clicks for its first moment, so a double click
    // never answers the next one: wait until the approval is held.
    await expect(async () => {
      await d.click(again.getByRole('button', { name: OPTION.approve[lang], exact: true }));
      await expect(again.getByTestId('checkpoint-held')).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 10_000 });
    await expect(
      page
        .getByTestId('run-state-badge')
        .filter({ hasText: t('runState.done') })
        .first()
    ).toBeVisible({ timeout: 30_000 });
    const result = page.getByTestId('run-result');
    await expect(result).toBeVisible();
    await expect(result).toContainText(TOPIC);
    await d.step(4, 'Approve: the summary is the result');
    await d.point(result);
    await d.pause();
    await d.shot({
      slug: '04-result',
      title: 'The summary',
      description: 'After the approval the run writes the summary, which opens as its result.'
    });
  }
});
