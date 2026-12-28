// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The law consultation rebuilt on the new steps ships as a workflow of its
 * own: the Workflows page lists it next to the workflow it rebuilds, with what
 * it needs to start, and its start dialog takes statements as files and a focus.
 *
 * The journey stops before the run: its Extract data step needs a model that
 * answers in the schema of a statement, which the stand-in model of the
 * walkthroughs does not. `server/tests/workflow-law-consultation.test.js`
 * runs both variants to their report.
 */

const NAME = {
  en: 'Law consultation: uploaded statements',
  de: 'Verbändeanhörung: hochgeladene Stellungnahmen'
};

const STATEMENT = [
  'Stellungnahme des Verbands der Musterkassen zum Entwurf des MLNG',
  '',
  'Zu § 12 Absatz 2 MLNG: Die Bezugsdauer darf nicht auf 52 Wochen begrenzt werden.',
  'Wir fordern, § 12 Absatz 2 zu streichen und die geltende Regelung beizubehalten.'
].join('\n');

defineWalkthrough({
  name: 'law-consultation-rebuilt',
  title: 'Review statements on a draft law with the rebuilt workflow',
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

    // 1 · The Workflows page lists the rebuilt workflow with its three steps.
    await page.goto('/workflows');
    const de = look.language === 'de';
    const cardName = de ? NAME.de : NAME.en;
    // The card in All workflows: its name is the button that starts it.
    const card = page
      .getByTestId('workflows-group-provided')
      .getByTestId('workflow-card')
      .filter({ has: page.getByRole('button', { name: cardName, exact: true }) });
    await expect(card).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    // The card says what the workflow needs to start.
    await expect(card).toContainText(t('workflows.card.needs', { inputs: '' }).trim());
    await d.step(1, 'Find the law consultation on the Workflows page');
    await d.point(card);
    await d.pause();
    await d.shot({
      slug: '01-workflow-card',
      title: 'The rebuilt law consultation',
      description:
        'Workflows lists the law consultation built from steps. The card says what it does and what it needs to start.'
    });

    // 2 · The start dialog takes the statements and the focus.
    await d.step(2, 'Upload the statements and name the focus');
    await d.click(card.getByRole('button', { name: cardName, exact: true }));
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog
      .locator('input[type="file"]')
      .first()
      .setInputFiles({
        name: 'stellungnahme-musterkassen.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from(STATEMENT, 'utf8')
      });
    await expect(dialog.getByText('stellungnahme-musterkassen.txt')).toBeVisible();
    await d.type(dialog.getByLabel(de ? 'Fokus' : 'Focus'), 'Bezugsdauer, § 12 MLNG');
    await d.pause();
    await d.shot({
      slug: '02-start-dialog',
      title: 'Statements and focus',
      description:
        'The start dialog takes the statements as PDF, DOCX or TXT files and a focus: the law, paragraphs or topics to look for.'
    });
  }
});
