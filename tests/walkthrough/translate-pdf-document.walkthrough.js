// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';
import { APP, cleanUpTranslation, fixture, prepareTranslation } from './translationApp.js';

/**
 * A PDF file in the app "Translate documents": it is translated on its own
 * pages, and checked page by page. No service that converts files is installed.
 */

const PDF = 'application/pdf';
const REPORT = 'City Library report.pdf';
const WRONG_NUMBER = 'Loans grew by 12 % in one year';

defineWalkthrough({
  name: 'translate-pdf-document',
  title: 'Translate a PDF file and check it',
  looks: ['de', 'phone', 'dark'],
  cleanup: cleanUpTranslation,
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    await prepareTranslation(page.request, null, { documentTranslationPdf: true });
    const text = (key, values) => t(`documentTranslation.${key}`, values);

    // 1 · What a PDF can be, before it is translated.
    await d.step(1, 'Choose a PDF file');
    await page.goto(`/apps/${APP}`);
    await expect(page.getByTestId('translation-drop-zone')).toContainText('PDF (.pdf)');
    await page.locator('input[type=file]').setInputFiles({
      name: REPORT,
      mimeType: PDF,
      buffer: fixture('city-library-report-original.pdf')
    });
    await expect(page.getByTestId('translation-holds')).toBeVisible();
    await expect(page.getByText(text('options.pdf'))).toBeVisible();
    await page.getByLabel(text('options.to'), { exact: true }).selectOption('de');
    await d.pause();
    await d.shot({
      slug: '01-options',
      title: 'What to expect of a PDF',
      description: 'The app says that the result looks similar, not the same.'
    });
    await d.click(page.getByRole('button', { name: text('options.start'), exact: true }));
    const result = page.getByTestId('translation-result');
    await expect(result).toBeVisible({ timeout: 30_000 });

    // 2 · The open place, on the page itself.
    await d.step(2, 'Check the open place');
    await d.click(result.getByRole('button', { name: text('result.check_one', { count: 1 }) }));
    const entry = page.getByTestId('translation-text').filter({ hasText: WRONG_NUMBER });
    await expect(entry).toContainText(text('findings.numbersDiffer'));
    await expect(page.locator('[data-mark="open"]')).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-check',
      title: 'Check a page',
      description: 'Original and translation of the same page, with a frame around the open place.'
    });

    // 3 · Corrected: the page is written again.
    await d.step(3, 'Correct the text');
    await d.click(entry.getByRole('button', { name: t('common.edit') }));
    const field = entry.getByRole('textbox');
    await field.fill((await field.inputValue()).replace('13 %', '12 %'));
    await d.click(entry.getByRole('button', { name: t('common.save') }));
    await expect(page.getByText(text('review.none'))).toBeVisible();
    await expect(page.getByText(text('pictures.old'))).toBeHidden({ timeout: 15_000 });
    await d.pause();
    await d.shot({
      slug: '03-corrected',
      title: 'Corrected',
      description: 'The page shows the new text; nothing is left to check.'
    });
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      d.click(page.getByRole('button', { name: text('download') }))
    ]);
    expect(download.suggestedFilename()).toBe('City Library report.de.pdf');
  }
});
