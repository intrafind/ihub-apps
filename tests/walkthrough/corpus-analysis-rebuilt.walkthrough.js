// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The corpus analysis rebuilt on the new steps ships as one workflow that
 * replaces the four legacy "Corpus Completeness Analysis" workflows: the
 * Workflows page lists it with what it needs to start, and its start dialog
 * takes a question, the topics to cover and where to search in iFinder.
 *
 * The journey stops before the run: its steps need iFinder and a model that
 * answers in the schema of a record, which the stand-ins of the walkthroughs
 * do not provide. `server/tests/workflow-corpus-analysis.test.js` runs it to
 * its report.
 */

const NAME = {
  en: 'Corpus analysis: answer a question across iFinder',
  de: 'Korpusanalyse: eine Frage über iFinder beantworten'
};

const QUESTION = {
  en: 'How do the associations judge the limit on the benefit period?',
  de: 'Wie bewerten die Verbände die Begrenzung der Bezugsdauer?'
};

defineWalkthrough({
  name: 'corpus-analysis-rebuilt',
  title: 'Answer a question across iFinder with the rebuilt corpus analysis',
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

    // 1 · The Workflows page lists the rebuilt workflow.
    await page.goto('/workflows');
    const de = look.language === 'de';
    const cardName = de ? NAME.de : NAME.en;
    const card = page
      .getByTestId('workflows-group-provided')
      .getByTestId('workflow-card')
      .filter({ has: page.getByRole('button', { name: cardName, exact: true }) });
    await expect(card).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await expect(card).toContainText(t('workflows.card.needs', { inputs: '' }).trim());
    await d.step(1, 'Find the corpus analysis on the Workflows page');
    await d.point(card);
    await d.pause();
    await d.shot({
      slug: '01-workflow-card',
      title: 'The rebuilt corpus analysis',
      description:
        'Workflows lists the corpus analysis built from steps. One workflow replaces the four legacy variants.'
    });

    // 2 · The start dialog takes the question, the topics and the search profile.
    await d.step(2, 'Ask the question and name the topics to cover');
    await d.click(card.getByRole('button', { name: cardName, exact: true }));
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // The question first, then the topics: the first two text fields of the dialog.
    const fields = dialog.getByRole('textbox');
    await d.type(fields.nth(0), QUESTION[look.language] ?? QUESTION.en);
    await d.type(fields.nth(1), 'Bezugsdauer § 12 MLNG\nMeldefrist § 14 MLNG');
    await d.pause();
    await d.shot({
      slug: '02-start-dialog',
      title: 'Question, topics and where to search',
      description:
        'The question is the first search. Each topic is searched as written, and a model adds searches for what the documents found do not cover.'
    });
  }
});
