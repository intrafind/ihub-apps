// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createRequire } from 'node:module';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const { PDFDocument, StandardFonts } = require('pdf-lib');

/**
 * The redaction app with a PDF (#4436, slice 2): the pages with a box over
 * each find, a box drawn over a signature, and the checked result. The
 * journey switches the feature on; the cleanup deletes the jobs and switches
 * the feature back.
 */

const TEXTS = {
  en: {
    name: 'service-contract.pdf',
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
    name: 'dienstleistungsvertrag.pdf',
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

/** A one-page contract with a hand-written signature drawn as strokes. */
async function contract({ lines, signed }) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([595, 842]);
  lines.forEach((line, index) => {
    page.drawText(line, {
      x: 72,
      y: 760 - index * 22,
      size: index === 0 ? 18 : 12,
      font: index === 0 ? bold : font
    });
  });
  page.drawSvgPath('M 0 0 C 20 -30 40 30 60 0 S 100 -20 120 10 S 150 0 170 -10', {
    x: 80,
    y: 520,
    borderWidth: 2
  });
  page.drawLine({ start: { x: 72, y: 500 }, end: { x: 272, y: 500 }, thickness: 0.5 });
  page.drawText(signed, { x: 72, y: 486, size: 9, font });
  return Buffer.from(await doc.save());
}

let featureWasOn = false;

defineWalkthrough({
  name: 'redact-a-pdf',
  title: 'Redact a PDF',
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
    const text = TEXTS[look.language];
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await page.request.get('/api/admin/features');
    expect(features.ok()).toBe(true);
    featureWasOn =
      (await features.json()).items?.find(feature => feature.id === 'redaction')?.enabled === true;
    const switched = await page.request.put('/api/admin/features', { data: { redaction: true } });
    expect(switched.ok()).toBe(true);

    // 1 · The pages, with a box over each find.
    await page.goto('/apps/redact-document');
    await expect(page.getByText(t('redaction.dropHere'))).toBeVisible();
    await d.step(1, 'Upload a PDF');
    await page.getByTestId('redaction-file').setInputFiles({
      name: text.name,
      mimeType: 'application/pdf',
      buffer: await contract(text)
    });
    const sheet = page.getByTestId('redaction-page-1');
    await expect(sheet).toBeVisible({ timeout: 60_000 });
    await expect(sheet.locator('img')).toBeVisible({ timeout: 30_000 });
    await expect(sheet.locator('[data-finding]')).toHaveCount(3);
    await d.point(sheet);
    await d.pause();
    await d.shot({
      slug: '01-pages',
      title: 'The page with what was found',
      description:
        'The contract page as a picture, with dark boxes over the e-mail address, the phone number and the IBAN. Above it a hint: drag across a page to black out an area, click a box to untick it. On the right the list "What will be redacted", each with its kind and page.'
    });

    // 2 · A box over the signature.
    await d.step(2, 'Draw a box over the signature');
    const area = await sheet.boundingBox();
    const at = (x, y) => [area.x + area.width * x, area.y + area.height * y];
    await page.mouse.move(...at(0.12, 0.33));
    await page.mouse.down();
    await page.mouse.move(...at(0.3, 0.37), { steps: 8 });
    await page.mouse.move(...at(0.45, 0.41), { steps: 8 });
    await page.mouse.up();
    const findings = page.getByTestId('redaction-findings');
    await expect(findings.getByText(t('redaction.area'))).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-drawn',
      title: 'A signature blacked out by hand',
      description:
        'A fourth dark box now covers the signature. The list has a new entry "Box you drew", added by you, on page 1.'
    });

    // 3 · The checked result.
    await d.step(3, 'Redact and download');
    await d.click(page.getByTestId('redaction-apply'));
    const ready = page.getByTestId('redaction-ready');
    await expect(ready).toBeVisible({ timeout: 60_000 });
    await d.point(ready);
    await d.pause();
    await d.shot({
      slug: '03-ready',
      title: 'The checked PDF',
      description:
        'A green tick and "The redacted document is ready": four places were redacted and the result was checked. A button to download the redacted PDF.'
    });
  }
});
