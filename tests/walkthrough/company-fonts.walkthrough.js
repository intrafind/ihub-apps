// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import path from 'node:path';
import { createRequire } from 'node:module';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Admin → Customization → Document templates: an administrator uploads the
 * fonts of the company, so translated PDF files keep them. A free font of the
 * server's dependencies stands in for the company's font.
 */

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const FOLDER = path.dirname(require.resolve('@expo-google-fonts/gelasio/package.json'));
const FILES = ['400Regular', '700Bold'].map(face => path.join(FOLDER, face, `Gelasio_${face}.ttf`));

const switchOn = (request, isOn) =>
  request.put('/api/admin/features', {
    data: { documentTranslation: isOn, documentTranslationPdf: isOn }
  });

async function removeFonts(request) {
  const list = await request.get('/api/admin/fonts');
  if (!list.ok()) return;
  for (const { id } of (await list.json()).items) await request.delete(`/api/admin/fonts/${id}`);
}

defineWalkthrough({
  name: 'company-fonts',
  title: 'Upload the fonts of the company for translated PDF files',
  looks: ['de', 'phone', 'dark'],
  cleanup: async ({ request }) => {
    await removeFonts(request);
    await switchOn(request, false);
  },
  journey: async ({ page, d, t }) => {
    expect((await switchOn(page.request, true)).ok(), 'switch on PDF translation').toBe(true);
    await removeFonts(page.request);
    const text = (key, values) => t(`admin.fonts.${key}`, values);

    // 1 · The section below the templates.
    await d.step(1, 'Find the company fonts');
    await page.goto('/admin/document-templates');
    const fonts = page.getByTestId('company-fonts');
    await expect(fonts.getByText(text('empty'))).toBeVisible();
    await fonts.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '01-empty',
      title: 'No fonts yet',
      description: 'The section below the templates says what an uploaded font is for.'
    });

    // 2 · Two styles at once; the list names the two that are not there.
    await d.step(2, 'Upload two styles');
    await fonts.locator('input[type=file]').setInputFiles(FILES);
    await expect(fonts.getByText('Gelasio-Bold')).toBeVisible();
    await expect(fonts.getByText(text('styles.boldItalic'))).toBeVisible();
    await fonts.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '02-uploaded',
      title: 'Uploaded fonts',
      description: 'The styles of a font together, and which of the usual four are not there.'
    });

    // 3 · A file that is no font.
    await d.step(3, 'A file that is refused');
    await fonts
      .locator('input[type=file]')
      .setInputFiles({ name: 'logo.ttf', mimeType: 'font/ttf', buffer: Buffer.from('no font') });
    await expect(fonts.getByText(/logo\.ttf/)).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-refused',
      title: 'A refused file',
      description: 'The reason stands with the name of the file.'
    });
  }
});
