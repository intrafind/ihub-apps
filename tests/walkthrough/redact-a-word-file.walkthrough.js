// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createRequire } from 'node:module';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const {
  Document,
  Header,
  ImageRun,
  Packer,
  Paragraph,
  TextRun,
  DeletedTextRun,
  InsertedTextRun
} = require('docx');

/**
 * The redaction app with a Word file (#4436, slice 3): the text with what was
 * found, a photo listed as a picture finding, the note on tracked changes,
 * and the checked result. The journey switches the feature on; the cleanup
 * deletes the jobs and switches the feature back.
 */

const TEXTS = {
  en: {
    name: 'tenancy-agreement.docx',
    header: 'Tenancy agreement · tenant number DE89 3704 0044 0532 0130 00',
    lines: [
      'Tenancy agreement',
      'Between Jana Weber, Lindenstrasse 4, 80331 Munich, and Example Homes Ltd.',
      'Contact: jana.weber@example.com, phone +49 89 1234567.'
    ],
    changed: ['Rent: EUR ', '900', '950', ' a month.'],
    photo: 'Photo of the tenant'
  },
  de: {
    name: 'mietvertrag.docx',
    header: 'Mietvertrag · Mieternummer DE89 3704 0044 0532 0130 00',
    lines: [
      'Mietvertrag',
      'Zwischen Jana Weber, Lindenstraße 4, 80331 München, und Beispiel Wohnen GmbH.',
      'Kontakt: jana.weber@example.com, Telefon +49 89 1234567.'
    ],
    changed: ['Miete: ', '900', '950', ' EUR im Monat.'],
    photo: 'Foto der Mieterin'
  }
};

/** A 4×4 PNG in a soft blue, standing in for a photo. */
const PHOTO = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEUlEQVR4nGPo2/EUjhiI4wAAgNEisSn2YTQAAAAASUVORK5CYII=',
  'base64'
);

/** A short contract: an IBAN in the header, a photo, and a tracked change of the rent. */
function contract({ header, lines, changed, photo }) {
  const tracked = { author: 'Jana Weber', date: '2026-03-01T10:00:00Z' };
  const doc = new Document({
    creator: 'Jana Weber',
    sections: [
      {
        headers: { default: new Header({ children: [new Paragraph(header)] }) },
        children: [
          new Paragraph({ children: [new TextRun({ text: lines[0], bold: true, size: 32 })] }),
          ...lines.slice(1).map(line => new Paragraph(line)),
          new Paragraph({
            children: [
              new TextRun(changed[0]),
              new DeletedTextRun({ text: changed[1], id: 1, ...tracked }),
              new InsertedTextRun({ text: changed[2], id: 2, ...tracked }),
              new TextRun(changed[3])
            ]
          }),
          new Paragraph({
            children: [
              new ImageRun({
                type: 'png',
                data: PHOTO,
                transformation: { width: 90, height: 110 },
                altText: { name: photo, description: photo, title: photo }
              })
            ]
          })
        ]
      }
    ]
  });
  return Packer.toBuffer(doc);
}

let featureWasOn = false;

defineWalkthrough({
  name: 'redact-a-word-file',
  title: 'Redact a Word file',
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

    // 1 · The text with what was found, and the photo as a finding.
    await page.goto('/apps/redact-document');
    await expect(page.getByText(t('redaction.dropHere'))).toBeVisible();
    await d.step(1, 'Upload a Word file');
    await page.getByTestId('redaction-file').setInputFiles({
      name: text.name,
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: await contract(text)
    });
    const findings = page.getByTestId('redaction-findings');
    await expect(findings).toBeVisible({ timeout: 60_000 });
    const photo = findings.getByRole('checkbox', { name: new RegExp(text.photo) });
    await expect(photo).toBeChecked();
    await expect(page.getByTestId('redaction-warning-trackedChangesAccepted')).toBeVisible();
    await d.point(photo);
    await d.pause();
    await d.shot({
      slug: '01-review',
      title: 'The Word file with what was found',
      description:
        'A note says the tracked changes were accepted. The document shows its text line by line, the header with the IBAN last, the e-mail address, the phone number and the IBAN highlighted. In the list "What will be redacted" the photo of the tenant is ticked as a "Picture", with a hint below that ticked pictures become grey boxes.'
    });

    // 2 · The checked result.
    await d.step(2, 'Redact and download');
    await d.click(page.getByTestId('redaction-apply'));
    const ready = page.getByTestId('redaction-ready');
    await expect(ready).toBeVisible({ timeout: 60_000 });
    await d.point(ready);
    await d.pause();
    await d.shot({
      slug: '02-ready',
      title: 'The checked Word file',
      description:
        'A green tick and "The redacted document is ready": the places and the photo were redacted and the result was checked. A button to download the redacted Word file.'
    });
  }
});
