// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Drafting answers to a parliamentary inquiry ships as a workflow: the
 * Workflows page lists it, and its start dialog takes the inquiry and the
 * iFinder search profile.
 *
 * The journey stops before the run: its steps need iFinder and a model that
 * writes drafts, which the stand-ins of the walkthroughs do not provide.
 * `server/tests/parliamentaryAnswers/workflow.test.js` runs it to its report.
 */

const NAME = {
  en: 'Parliamentary inquiry: draft answers',
  de: 'Parlamentarische Anfrage: Antwortentwurf'
};

const INQUIRY = [
  'Kleine Anfrage',
  'Kontrollen in der Musterbranche',
  'Wir fragen die Bundesregierung:',
  '1. Wie viele Betriebe der Musterbranche wurden in den Jahren 2022 bis 2024 kontrolliert?',
  '2. Wie hoch waren die festgesetzten Bußgelder?'
].join('\n');

defineWalkthrough({
  name: 'parliamentary-answers',
  title: 'Draft answers to a parliamentary inquiry',
  looks: ['de'],
  cleanup: async ({ request }) => {
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, look }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    expect(
      (await page.request.put('/api/admin/features', { data: { workflows: true } })).ok(),
      'switch on workflows'
    ).toBe(true);

    // 1 · The Workflows page lists the workflow.
    await page.goto('/workflows');
    const cardName = look.language === 'de' ? NAME.de : NAME.en;
    const card = page
      .getByTestId('workflows-group-provided')
      .getByTestId('workflow-card')
      .filter({ has: page.getByRole('button', { name: cardName, exact: true }) });
    await expect(card).toBeVisible({ timeout: 20_000 });
    await card.scrollIntoViewIfNeeded();
    await d.step(1, 'Find the workflow on the Workflows page');
    await d.point(card);
    await d.pause();
    await d.shot({
      slug: '01-workflow-card',
      title: 'The workflow for parliamentary inquiries',
      description: 'Workflows lists it and says that it needs iFinder.'
    });

    // 2 · The start dialog: the inquiry and where to search.
    await d.step(2, 'Add the inquiry and say where to search');
    await d.click(card.getByRole('button', { name: cardName, exact: true }));
    const dialog = page.getByRole('dialog').first();
    await expect(dialog).toBeVisible();
    await dialog
      .locator('input[type="file"]')
      .first()
      .setInputFiles({
        name: 'kleine-anfrage.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from(INQUIRY)
      });
    await expect(dialog).toContainText('kleine-anfrage.txt');
    await d.pause();
    await d.shot({
      slug: '02-start-dialog',
      title: 'The inquiry and the search profile',
      description: 'One inquiry, the iFinder search profile with the earlier answers, and filters.'
    });
  }
});
