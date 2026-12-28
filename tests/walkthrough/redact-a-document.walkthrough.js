// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The redaction app (#4436, preview feature `redaction`): upload a text file,
 * review what was found, go from the list to the text and back, mark a project
 * name and redact all its places, and download the checked copy with labels. The journey switches the feature on; the cleanup
 * deletes the jobs and switches the feature back.
 *
 * The test stack installs no entity model, so the review says the name search
 * is not available and only the patterns find something.
 */

const FILES = {
  en: {
    name: 'letter-to-customer.txt',
    text: [
      'Dear Ms Weber,',
      '',
      'thank you for your call about Project Bluebird.',
      'Please send the signed form to jana.weber@example.com or call +49 89 1234567.',
      'We will refund the amount to DE89 3704 0044 0532 0130 00.',
      '',
      'Project Bluebird starts on 1 March.',
      'Kind regards, Customer Service'
    ].join('\n')
  },
  de: {
    name: 'brief-an-kundin.txt',
    text: [
      'Sehr geehrte Frau Weber,',
      '',
      'vielen Dank für Ihren Anruf zum Projekt Bluebird.',
      'Bitte senden Sie das Formular an jana.weber@example.com oder rufen Sie +49 89 1234567 an.',
      'Wir erstatten den Betrag auf DE89 3704 0044 0532 0130 00.',
      '',
      'Das Projekt Bluebird beginnt am 1. März.',
      'Mit freundlichen Grüßen, Ihr Kundenservice'
    ].join('\n')
  }
};

let featureWasOn = false;

defineWalkthrough({
  name: 'redact-a-document',
  title: 'Redact a document',
  looks: ['dark', 'de', 'phone'],
  cleanup: async ({ request }) => {
    const listed = await request.get('/api/redaction-jobs');
    if (listed.ok()) {
      for (const job of (await listed.json()).items) {
        const deleted = await request.delete(`/api/redaction-jobs/${job.id}`);
        if (!deleted.ok() && deleted.status() !== 404) {
          throw new Error(`Deleting a redaction job failed: HTTP ${deleted.status()}`);
        }
      }
    }
    if (!featureWasOn) {
      const restored = await request.put('/api/admin/features', { data: { redaction: false } });
      if (!restored.ok() && restored.status() !== 401) {
        throw new Error(`Restoring the feature failed: HTTP ${restored.status()}`);
      }
    }
  },
  journey: async ({ page, d, look, t }) => {
    const file = FILES[look.language];
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await page.request.get('/api/admin/features');
    expect(features.ok()).toBe(true);
    featureWasOn =
      (await features.json()).items?.find(feature => feature.id === 'redaction')?.enabled === true;
    const switched = await page.request.put('/api/admin/features', { data: { redaction: true } });
    expect(switched.ok()).toBe(true);

    // 1 · The app asks for a file.
    await page.goto('/apps/redact-document');
    await expect(page.getByText(t('redaction.dropHere'))).toBeVisible();
    await d.step(1, 'Open "Redact a document" and choose a file');
    await d.pause();
    await d.shot({
      slug: '01-upload',
      title: 'Choose a file',
      description:
        "The app's name and description, a large drop area for a text file with the allowed types and size, and a note that the file is stored encrypted, only for you, and deleted after 24 hours at the latest."
    });

    // 2 · What was found, marked in the document and listed.
    await page.getByTestId('redaction-file').setInputFiles({
      name: file.name,
      mimeType: 'text/plain',
      buffer: Buffer.from(file.text, 'utf8')
    });
    const review = page.getByTestId('redaction-review');
    await expect(review).toBeVisible({ timeout: 30_000 });
    const findings = page.getByTestId('redaction-findings');
    await expect(findings.getByText('jana.weber@example.com')).toBeVisible();
    await d.step(2, 'iHub marks what it found');
    await d.point(findings);
    await d.pause();
    await d.shot({
      slug: '02-review',
      title: 'Review what was found',
      description:
        'The document with line numbers; the e-mail address, phone number and IBAN are highlighted. On the right the list "What will be redacted", each with a tick, its kind and line. A yellow note says the name search is not available here, so the list may miss some data.'
    });

    // 3 · From the list to the text, and from the text to the list.
    await d.step(3, 'Click an entry to see it in the text, or a mark to see its entry');
    const shown = page.getByTestId('redaction-document');
    await d.click(findings.getByRole('button', { name: /^jana\.weber/ }));
    await expect(shown.locator('mark', { hasText: 'jana.weber@example.com' })).toHaveClass(
      /ring-2/
    );
    await d.click(shown.locator('mark', { hasText: 'DE89' }));
    await expect(findings.getByRole('checkbox', { name: /DE89/ })).toBeFocused();
    await d.pause();
    await d.shot({
      slug: '03-linked',
      title: 'A place and its entry',
      description:
        'The IBAN was clicked in the text: its mark has a ring, its line and its entry in the list are tinted, and its tick has the focus.'
    });

    // 4 · Mark the project name: how often it appears, then all places at once.
    await d.step(4, 'Mark what was missed: redact this place or all');
    // A double click marks the word, as a person does it.
    const line = shown.locator('[data-unit="l3"] [data-from]').first();
    await line.scrollIntoViewIfNeeded();
    const word = await line.evaluate(element => {
      const at = element.textContent.indexOf('Bluebird');
      const range = document.createRange();
      range.setStart(element.firstChild, at);
      range.setEnd(element.firstChild, at + 'Bluebird'.length);
      const box = range.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    });
    await page.mouse.dblclick(word.x, word.y);
    const marked = page.getByTestId('redaction-selection');
    await expect(marked).toContainText('Bluebird');
    await marked.getByLabel(t('redaction.kindLabel')).selectOption('custom');
    const all = marked.getByRole('button', {
      name: t('redaction.redactAllPlaces').replace('{{count}}', '2')
    });
    await d.point(marked);
    await d.pause();
    await d.shot({
      slug: '04-marked',
      title: 'Marked text and how often it appears',
      description:
        'Below the document: "Bluebird" is in the document 2 times, a field for the kind, and the buttons "Redact only this one" and "Redact all 2".'
    });
    await d.click(all);
    await expect(findings.getByText('Bluebird')).toHaveCount(2);
    await d.pause();
    await d.shot({
      slug: '05-added',
      title: 'A project name redacted everywhere',
      description:
        'Both places of "Bluebird" are now highlighted in the document and listed as "Own term · added by you". The button at the bottom counts all places.'
    });

    // 5 · Labels, then the checked result.
    await d.step(5, 'Choose labels and redact');
    await d.click(page.getByRole('radio', { name: t('redaction.outputs.labels') }));
    await d.click(page.getByTestId('redaction-apply'));
    const ready = page.getByTestId('redaction-ready');
    await expect(ready).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('redaction-download-mapping')).toBeVisible();
    await d.point(ready);
    await d.pause();
    await d.shot({
      slug: '06-ready',
      title: 'The checked result',
      description:
        'A green tick and "The redacted document is ready": how many places were redacted and that the result was checked. Buttons to download the redacted file and, once, the label table; when the files are deleted; "Redact another document" and "Delete now".'
    });
  }
});
