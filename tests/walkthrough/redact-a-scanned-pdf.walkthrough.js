// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createRequire } from 'node:module';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';
import { renderPreviewPage } from '../../server/services/guardrails/redaction/pdfPages.js';

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const { PDFDocument, StandardFonts } = require('pdf-lib');

/**
 * The redaction app with a scanned PDF (#4436, slice 5): the page is read
 * with text recognition, what was found gets boxes like on any other page,
 * and the review asks to check the scanned page. The journey switches the
 * feature on; the cleanup deletes the jobs and switches the feature back.
 */

const TEXTS = {
  en: {
    name: 'scanned-contract.pdf',
    lines: [
      'Service contract',
      '',
      'Between Jana Weber, Lindenstrasse 4, 80331 Munich,',
      'and Example Cleaning Ltd.',
      '',
      'Contact: jana.weber@example.com, phone +49 89 1234567.',
      'Monthly fee: EUR 120, paid to DE89 3704 0044 0532 0130 00.',
      '',
      'Munich, 1 March'
    ],
    signed: 'Signature'
  },
  de: {
    name: 'gescannter-vertrag.pdf',
    lines: [
      'Dienstleistungsvertrag',
      '',
      'Zwischen Jana Weber, Lindenstraße 4, 80331 München,',
      'und Beispiel Reinigung GmbH.',
      '',
      'Kontakt: jana.weber@example.com, Telefon +49 89 1234567.',
      'Monatlich 120 EUR auf DE89 3704 0044 0532 0130 00.',
      '',
      'München, 1. März'
    ],
    signed: 'Unterschrift'
  }
};

/** The contract as a scan: its page drawn as a picture into a PDF without text. */
async function scannedContract({ lines, signed }) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const sheet = doc.addPage([595, 842]);
  lines.forEach((line, index) => {
    sheet.drawText(line, {
      x: 72,
      y: 760 - index * 22,
      size: index === 0 ? 18 : 12,
      font: index === 0 ? bold : font
    });
  });
  sheet.drawText(signed, { x: 72, y: 486, size: 9, font });
  const { png } = await renderPreviewPage(await doc.save(), { page: 0, width: 1240 });
  const scan = await PDFDocument.create();
  const picture = await scan.embedPng(png);
  scan.addPage([595, 842]).drawImage(picture, { x: 0, y: 0, width: 595, height: 842 });
  return Buffer.from(await scan.save());
}

let featureWasOn = false;

defineWalkthrough({
  name: 'redact-a-scanned-pdf',
  title: 'Redact a scanned PDF',
  looks: ['dark', 'de'],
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
    const text = TEXTS[look.language];
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await page.request.get('/api/admin/features');
    expect(features.ok()).toBe(true);
    featureWasOn =
      (await features.json()).items?.find(feature => feature.id === 'redaction')?.enabled === true;
    const switched = await page.request.put('/api/admin/features', { data: { redaction: true } });
    expect(switched.ok()).toBe(true);

    // 1 · The scanned page, read with text recognition.
    await page.goto('/apps/redact-document');
    await expect(page.getByText(t('redaction.dropHere'))).toBeVisible();
    await d.step(1, 'Upload a scanned PDF');
    await page.getByTestId('redaction-file').setInputFiles({
      name: text.name,
      mimeType: 'application/pdf',
      buffer: await scannedContract(text)
    });
    const sheet = page.getByTestId('redaction-page-1');
    await expect(sheet).toBeVisible({ timeout: 90_000 });
    await expect(sheet.locator('img')).toBeVisible({ timeout: 30_000 });
    await expect(sheet.locator('[data-finding]').first()).toBeVisible();
    const warning = page.getByTestId('redaction-warning-ocrPages');
    await expect(warning).toBeVisible();
    await d.point(warning);
    await d.pause();
    await d.shot({
      slug: '01-scanned-page',
      title: 'A scanned page, read and searched',
      description:
        'A yellow note: page 1 is a scan, its text was read with text recognition, which can misread letters, so check it and draw boxes over anything missed. Below it the scanned page with dark boxes over the e-mail address, the phone number and the IBAN, and on the right the list of what will be redacted.'
    });

    // 2 · The setting on the app.
    await d.step(2, 'The setting for admins');
    await page.goto('/admin/apps/redact-document');
    const setting = page.getByLabel(t('admin.apps.edit.redaction.ocr'));
    await expect(setting).toBeChecked({ timeout: 30_000 });
    await setting.scrollIntoViewIfNeeded();
    await d.point(setting);
    await d.pause();
    await d.shot({
      slug: '02-setting',
      title: 'Text recognition on the Redaction card',
      description:
        'The Redaction card of the app in Admin, Apps: the ticked box "Read scanned pages with text recognition", with the help text that pages are read on this server in English and German and should be checked.'
    });
  }
});
