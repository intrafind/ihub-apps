// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';
import { APP, cleanUpTranslation, fixture, prepareTranslation } from './translationApp.js';

/**
 * The app "Translate documents": an admin publishes it, a person uploads a
 * PowerPoint file, translates it into German, checks the one place where a
 * number differs, and downloads the file. The model is the local stub of the
 * end-to-end stack (`tests/config/e2e-translations.mjs`), the job is the real one.
 */

const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const DECK = 'City Library.pptx';
const WRONG_NUMBER = 'Loans grew by 12 % in one year';

defineWalkthrough({
  name: 'translate-documents-app',
  title: 'Translate a presentation and check it',
  looks: ['de', 'phone', 'dark'],
  cleanup: cleanUpTranslation,
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    await prepareTranslation(page.request, { name: 'city-library', part: 'ppt/slides/slide2.xml' });
    const text = (key, values) => t(`documentTranslation.${key}`, values);

    // 1 · What the app offers is set in its editor.
    await d.step(1, 'Set the languages and the model');
    await page.goto(`/admin/apps/${APP}`);
    const languages = page.getByRole('group', { name: t('admin.apps.edit.translation.languages') });
    await expect(languages).toBeVisible();
    await languages.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '01-admin',
      title: 'The settings of the app',
      description:
        'An admin picks the languages, the model that gets the texts, the wording and the limits.'
    });

    // 2 · A place for a file.
    await d.step(2, 'Add a presentation');
    await page.goto(`/apps/${APP}`);
    await expect(page.getByTestId('translation-drop-zone')).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-start',
      title: 'Add a file',
      description:
        'A person drops a PowerPoint or Word file here or picks one. Earlier ones stand below.'
    });
    await page.locator('input[type=file]').setInputFiles({
      name: DECK,
      mimeType: PPTX,
      buffer: fixture('city-library.pptx')
    });

    // 3 · The language.
    await d.step(3, 'Choose the language');
    await expect(page.getByTestId('translation-holds')).toBeVisible();
    await page.getByLabel(text('options.to'), { exact: true }).selectOption('de');
    await d.pause();
    await d.shot({
      slug: '03-language',
      title: 'Choose the language',
      description:
        'The page says what the file holds, which model gets the text and when the files are deleted.'
    });
    await d.click(page.getByRole('button', { name: text('options.start'), exact: true }));

    // 4 · What came out.
    await d.step(4, 'See what came out');
    const result = page.getByTestId('translation-result');
    await expect(result).toBeVisible({ timeout: 30_000 });
    await d.pause();
    await d.shot({
      slug: '04-result',
      title: 'The translation is ready',
      description:
        'The file can be downloaded at once. iHub found one place that somebody should look at.'
    });

    // 5 · The open place.
    await d.step(5, 'Check the open place');
    await d.click(result.getByRole('button', { name: text('result.check_one', { count: 1 }) }));
    const entry = page.getByTestId('translation-text').filter({ hasText: WRONG_NUMBER });
    await expect(entry).toContainText(text('findings.numbersDiffer'));
    const pictures = page.getByRole('img', { name: text('review.translation') });
    await expect(pictures).toBeVisible();
    await expect(page.locator('[data-mark="open"]')).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '05-check',
      title: 'Check a place',
      description:
        'The slide before and after, and what is wrong: the original says 12 %, the translation 13 %.'
    });

    // 6 · Corrected.
    await d.step(6, 'Correct the text');
    await d.click(entry.getByRole('button', { name: t('common.edit') }));
    const field = entry.getByRole('textbox');
    await expect(field).toBeFocused();
    await field.fill('Die Ausleihen sind in einem Jahr um 12 % gestiegen');
    await d.click(entry.getByRole('button', { name: t('common.save') }));
    await expect(entry).toContainText(text('review.edited'));
    await expect(entry).not.toContainText(text('findings.numbersDiffer'));
    await expect(page.getByText(text('review.none'))).toBeVisible();
    await expect(page.getByText(text('pictures.old'))).toBeVisible();
    await expect(page.getByText(text('pictures.old'))).toBeHidden({ timeout: 15_000 });
    await d.pause();
    await d.shot({
      slug: '06-corrected',
      title: 'Corrected',
      description:
        'The picture shows the new text, nothing is left to check, and the download holds the change.'
    });
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      d.click(page.getByRole('button', { name: text('download') }))
    ]);
    expect(download.suggestedFilename()).toBe('City Library.de.pptx');
  }
});
