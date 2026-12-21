// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createRequire } from 'node:module';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Admin → Customization → Document templates: an administrator uploads a
 * one-page PDF template (logo band and footer line), sees the page it was
 * made for, and checks a sample PDF printed on it.
 *
 * The template is created through the admin API; the PDF is drawn here with
 * pdf-lib, so the journey needs no fixture file.
 */

// pdf-lib is a dependency of the server.
const require = createRequire(new URL('../../server/package.json', import.meta.url));
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

const TEMPLATE_ID = 'walkthrough-stationery';

/** A one-page A4 PDF: a red band with the company name at the top, a footer line at the bottom. */
async function stationery() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  page.drawRectangle({ x: 0, y: 781.89, width: 595.28, height: 60, color: rgb(0.89, 0.02, 0.07) });
  page.drawText('ACME', { x: 50, y: 802, size: 26, font: bold, color: rgb(1, 1, 1) });
  page.drawRectangle({ x: 50, y: 52, width: 495.28, height: 0.8, color: rgb(0.89, 0.02, 0.07) });
  page.drawText('ACME GmbH · Musterstraße 1 · 80331 München · www.acme.example', {
    x: 50,
    y: 38,
    size: 8,
    font: regular,
    color: rgb(0.35, 0.35, 0.35)
  });
  return Buffer.from(await doc.save());
}

async function putTemplate(request) {
  await request.delete(`/api/admin/document-templates/${TEMPLATE_ID}`);
  const response = await request.post('/api/admin/document-templates', {
    data: {
      id: TEMPLATE_ID,
      name: { en: 'ACME stationery', de: 'ACME Briefpapier' },
      brand: { companyName: 'ACME GmbH', primaryColor: '#E30613' },
      pdf: { margins: [56, 100, 56, 80] }
    }
  });
  if (!response.ok()) throw new Error(`Creating the template failed: HTTP ${response.status()}`);
}

defineWalkthrough({
  name: 'pdf-template',
  title: 'Document templates: print a one-page PDF template under every PDF page',
  looks: ['de'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/admin/document-templates/${TEMPLATE_ID}`);
    if (!removed.ok() && removed.status() !== 404) {
      throw new Error(`Deleting the template failed: HTTP ${removed.status()}`);
    }
  },
  journey: async ({ page, d, t }) => {
    await putTemplate(page.request);

    // 1 · The editor has a PDF template slot next to the Word and PowerPoint ones.
    await page.goto(`/admin/document-templates/${TEMPLATE_ID}`);
    const heading = page.getByRole('heading', {
      name: t('admin.documentTemplates.edit.pdfTemplate'),
      exact: true
    });
    await expect(heading).toBeVisible();
    await d.step(1, 'Find the PDF template');
    await heading.scrollIntoViewIfNeeded();
    await d.point(heading);
    await d.pause();
    await d.shot({
      slug: '01-pdf-template-slot',
      title: 'The PDF template slot',
      description:
        'Below the PowerPoint template, the editor takes a one-page PDF that is printed under every page of PDFs.'
    });

    // 2 · Upload a one-page PDF: the editor shows the page it was made for.
    await d.step(2, 'Upload a one-page PDF');
    await page
      .getByLabel(t('admin.documentTemplates.files.pdfTemplate'), { exact: true })
      .setInputFiles({
        name: 'ACME stationery.pdf',
        mimeType: 'application/pdf',
        buffer: await stationery()
      });
    await expect(page.getByText('pdf-template.pdf')).toBeVisible();
    const pageInfo = page.getByText(/A4/).first();
    await expect(pageInfo).toBeVisible();
    await d.point(pageInfo);
    await d.pause();
    await d.shot({
      slug: '02-uploaded',
      title: 'The PDF template is uploaded',
      description:
        'The slot names the stored file and the page it was made for (A4 portrait), which PDFs now take.'
    });

    // 3 · The sample PDF page is printed on it.
    await d.step(3, 'Show a sample PDF page');
    const show = page.getByRole('button', { name: t('admin.documentTemplates.preview.show') });
    await show.scrollIntoViewIfNeeded();
    await d.click(show);
    const preview = page.getByRole('img', { name: t('admin.documentTemplates.preview.alt') });
    await expect(preview).toBeVisible({ timeout: 30_000 });
    await preview.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '03-sample-page',
      title: 'A sample PDF on the template',
      description:
        'The red band and the footer line come from the PDF template; the text sits on top within the PDF margins.'
    });
  }
});
