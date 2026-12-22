// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';
import {
  INCH,
  render,
  shape,
  templateWith
} from '../../server/tests/helpers/pptxTemplateFixtures.js';

/**
 * Admin → Customization → Document templates: an administrator uploads a
 * PowerPoint template with its own layouts ("Agenda", "Picture right") and
 * sample slides, sees the layouts the model can choose with an example from
 * the file, says what one is for and hides another.
 *
 * The template is built here from iHub's built-in one, so the journey needs no
 * fixture file.
 */

const TEMPLATE_ID = 'walkthrough-slide-layouts';

/** iHub's template with two more layouts, and three sample slides on them. */
async function slideTemplate() {
  const { buffer } = await templateWith(
    ['Title and Content', 'Agenda', ''],
    [
      'Title Only',
      'Picture right',
      shape(10, 'Text Placeholder 3', 'type="body" idx="11"', [
        0.5 * INCH,
        1.5 * INCH,
        5 * INCH,
        4.5 * INCH
      ]) +
        shape(11, 'Picture Placeholder 4', 'type="pic" idx="12"', [
          6.5 * INCH,
          1.5 * INCH,
          6 * INCH,
          4.5 * INCH
        ])
    ]
  );
  const { zip } = await render(
    [
      { layout: 'Agenda', title: 'Agenda', text: '1. Where we stand\n2. What comes next' },
      { layout: 'Picture right', title: 'Our new office', text: 'Opened in May in Munich' },
      { title: 'Results', bullets: ['Revenue up 12 %', 'Two new markets'] }
    ],
    buffer
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function putTemplate(request) {
  await request.delete(`/api/admin/document-templates/${TEMPLATE_ID}`);
  const response = await request.post('/api/admin/document-templates', {
    data: {
      id: TEMPLATE_ID,
      name: { en: 'ACME slides', de: 'ACME Folien' },
      brand: { companyName: 'ACME GmbH', primaryColor: '#E30613' }
    }
  });
  if (!response.ok()) throw new Error(`Creating the template failed: HTTP ${response.status()}`);
}

defineWalkthrough({
  name: 'pptx-template-layouts',
  title: 'Document templates: tell the model which slide layouts to use and what for',
  looks: ['de'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/admin/document-templates/${TEMPLATE_ID}`);
    if (!removed.ok() && removed.status() !== 404) {
      throw new Error(`Deleting the template failed: HTTP ${removed.status()}`);
    }
  },
  journey: async ({ page, d, t }) => {
    await putTemplate(page.request);
    await page.goto(`/admin/document-templates/${TEMPLATE_ID}`);

    // 1 · Upload a slide template with its own layouts and sample slides.
    await d.step(1, 'Upload a PowerPoint template');
    await page
      .getByLabel(t('admin.documentTemplates.files.powerpointTemplate'), { exact: true })
      .setInputFiles({
        name: 'ACME slides.pptx',
        mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        buffer: await slideTemplate()
      });
    const summary = page.locator('summary', {
      hasText: t('admin.documentTemplates.pptx.layoutsTitle', { count: 0 }).split('(')[0].trim()
    });
    await expect(summary).toBeVisible({ timeout: 30_000 });
    await summary.scrollIntoViewIfNeeded();
    await d.point(summary);
    await d.pause();
    await d.shot({
      slug: '01-layouts-found',
      title: 'The layouts of the template',
      description:
        'After the upload, the PowerPoint section lists the layouts the model can choose, with their number.'
    });

    // 2 · Open the list: each layout with its kind and an example from the file.
    await d.step(2, 'Open the layouts');
    await d.click(summary);
    const agenda = page.locator('li', { hasText: /^Agenda/ }).first();
    await expect(agenda).toBeVisible();
    await agenda.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '02-layout-list',
      title: 'Each layout with an example from the file',
      description:
        'Every layout shows its kind and how a sample slide in the file fills it, as the model sees it.'
    });

    // 3 · Say what "Agenda" is for and hide "Picture right".
    await d.step(3, 'Say what a layout is for');
    const purpose = agenda.getByRole('textbox').first();
    await d.type(purpose, 'The agenda at the start of the deck');
    const pictureRight = page.locator('li', { hasText: /^Picture right/ }).first();
    await d.click(
      pictureRight.getByRole('checkbox', { name: t('admin.documentTemplates.pptx.layoutHidden') })
    );
    await d.click(page.getByRole('button', { name: t('admin.ui.save') }));
    await expect(page.getByText(t('admin.documentTemplates.edit.saved'))).toBeVisible();
    await agenda.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '03-purpose-saved',
      title: 'A purpose for "Agenda", "Picture right" hidden',
      description:
        'The model is told to use "Agenda" for the agenda at the start, and no longer offered "Picture right".'
    });
  }
});
