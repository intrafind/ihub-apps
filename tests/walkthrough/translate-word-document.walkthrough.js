// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';
import { APP, cleanUpTranslation, fixture, prepareTranslation } from './translationApp.js';

/**
 * A Word file in the app "Translate documents": it is checked section by
 * section, with the page of the original beside the page of the translation
 * that holds the same text.
 */

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const REPORT = 'City Library report.docx';
const WRONG_NUMBER = 'Loans grew by 12 % in one year';

defineWalkthrough({
  name: 'translate-word-document',
  title: 'Translate a Word file and check it',
  looks: ['de', 'phone', 'dark'],
  cleanup: cleanUpTranslation,
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    await prepareTranslation(page.request, {
      name: 'city-library-report',
      part: 'word/document.xml'
    });
    const text = (key, values) => t(`documentTranslation.${key}`, values);

    // 1 · A Word file, read and translated.
    await d.step(1, 'Translate a Word file');
    await page.goto(`/apps/${APP}`);
    await expect(page.getByTestId('translation-drop-zone')).toBeVisible();
    await page.locator('input[type=file]').setInputFiles({
      name: REPORT,
      mimeType: DOCX,
      buffer: fixture('city-library-report.docx')
    });
    await expect(page.getByTestId('translation-holds')).toBeVisible();
    await page.getByLabel(text('options.to'), { exact: true }).selectOption('de');
    await d.click(page.getByRole('button', { name: text('options.start'), exact: true }));
    const result = page.getByTestId('translation-result');
    await expect(result).toBeVisible({ timeout: 30_000 });
    await d.pause();
    await d.shot({
      slug: '01-result',
      title: 'The translation is ready',
      description:
        'One place needs a look, and Word will ask to update the page numbers of the contents.'
    });

    // 2 · The open place, with the pages.
    await d.step(2, 'Check the open place');
    await d.click(result.getByRole('button', { name: text('result.check_one', { count: 1 }) }));
    const entry = page.getByTestId('translation-text').filter({ hasText: WRONG_NUMBER });
    await expect(entry).toContainText(text('findings.numbersDiffer'));
    await expect(page.locator('[data-mark="open"]')).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-check',
      title: 'Check a place',
      description:
        'The sections carry the translated headings. Original and translation show the page with the same text.'
    });

    // 3 · Corrected, then on to the next page.
    await d.step(3, 'Correct the text and turn the page');
    await d.click(entry.getByRole('button', { name: t('common.edit') }));
    const field = entry.getByRole('textbox');
    await field.fill((await field.inputValue()).replace('13 %', '12 %'));
    await d.click(entry.getByRole('button', { name: t('common.save') }));
    await expect(page.getByText(text('review.none'))).toBeVisible();
    await expect(page.getByText(text('pictures.old'))).toBeHidden({ timeout: 15_000 });
    await d.click(page.getByRole('button', { name: text('pictures.nextPage') }));
    await expect(
      page.getByText(text('pictures.pageOf', { number: 2, total: 2 }), { exact: true })
    ).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-next-page',
      title: 'The next page',
      description: 'The list goes along: it shows the section that starts on this page.'
    });
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      d.click(page.getByRole('button', { name: text('download') }))
    ]);
    expect(download.suggestedFilename()).toBe('City Library report.de.docx');
  }
});
