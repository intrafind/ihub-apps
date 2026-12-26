// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';
import { APP, cleanUpTranslation, fixture, prepareTranslation } from './translationApp.js';

/**
 * An Excel file in the app "Translate documents": it is checked sheet by sheet
 * in two tables. Two words get the same translation, which would change what a
 * formula adds up; one of them stays until somebody finds another word.
 */

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

defineWalkthrough({
  name: 'translate-excel-document',
  title: 'Translate an Excel file and check it',
  looks: ['de', 'phone', 'dark'],
  cleanup: cleanUpTranslation,
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    await prepareTranslation(page.request);
    const text = (key, values) => t(`documentTranslation.${key}`, values);

    // 1 · An Excel file, read and translated.
    await d.step(1, 'Translate an Excel file');
    await page.goto(`/apps/${APP}`);
    await expect(page.getByTestId('translation-drop-zone')).toBeVisible();
    await page.locator('input[type=file]').setInputFiles({
      name: 'City Library costs.xlsx',
      mimeType: XLSX,
      buffer: fixture('city-library-costs.xlsx')
    });
    await expect(page.getByTestId('translation-holds')).toBeVisible();
    await page.getByLabel(text('options.to'), { exact: true }).selectOption('de');
    await d.click(page.getByRole('button', { name: text('options.start'), exact: true }));
    const result = page.getByTestId('translation-result');
    await expect(result).toBeVisible({ timeout: 30_000 });
    await expect(result).toContainText(text('result.formulas'));
    await d.pause();
    await d.shot({
      slug: '01-result',
      title: 'The translation is ready',
      description: 'Two places need a look, and iHub says that formulas compare texts.'
    });

    // 2 · The first open place, in the tables.
    await d.step(2, 'Check the open places in the tables');
    await d.click(result.getByRole('button', { name: text('result.check_other', { count: 2 }) }));
    await expect(page.locator('[data-mark="selected"]').first()).toBeInViewport();
    await d.pause();
    await d.shot({
      slug: '02-check',
      title: 'Check a cell',
      description:
        'Original and translation as tables with the row and column names of Excel. They scroll together.'
    });

    // 3 · Two words with the same translation.
    await d.step(3, 'Give a word its own translation');
    await d.click(page.getByRole('button', { name: text('review.next') }));
    const entry = page
      .getByTestId('translation-text')
      .filter({ hasText: text('findings.sameAsAnother') });
    await d.click(entry.getByRole('button', { name: t('common.edit') }));
    await entry.getByRole('textbox').fill('Geschlossen');
    await d.click(entry.getByRole('button', { name: t('common.save') }));
    await expect(page.locator('[data-mark="selected"]').last()).toHaveText('Geschlossen');
    await expect(page.getByText(text('review.left_one', { count: 1 }))).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-own-word',
      title: 'The word is in the file',
      description: 'It is changed in every cell, list and formula that uses it.'
    });
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      d.click(page.getByRole('button', { name: text('download') }))
    ]);
    expect(download.suggestedFilename()).toBe('City Library costs.de.xlsx');
  }
});
