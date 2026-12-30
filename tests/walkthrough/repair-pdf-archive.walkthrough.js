// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createRequire } from 'node:module';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';
import { fixture } from './translationApp.js';

/**
 * An archive with PDF files in the app "Repair PDFs for accessibility": what
 * came out of it, the page somebody has to look at, a correction of how it is
 * read, and a picture that gets its description. No service of veraPDF and no model for pictures is there.
 */

// Dependencies of the server.
const require = createRequire(new URL('../../server/package.json', import.meta.url));
const JSZip = require('jszip');
const { PNG } = require('pngjs');
const { PDFDocument } = require('pdf-lib');

const APP = 'repair-pdfs';
const ARCHIVE = 'City Library.zip';
const REPORT = 'City Library report.pdf';
const REPAIRS = '/api/services/documents/accessibility-repairs';

/** Two bars, the second one higher: loans last year and this year. */
function chart() {
  const png = new PNG({ width: 320, height: 200 });
  const bars = [
    { from: 50, to: 130, top: 70 },
    { from: 190, to: 270, top: 30 }
  ];
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const isBar = y < 180 && bars.some(({ from, to, top }) => x >= from && x < to && y >= top);
      const isLine = y >= 180 && y < 183;
      png.data.set(
        isBar ? [31, 78, 121, 255] : isLine ? [90, 90, 90, 255] : [255, 255, 255, 255],
        4 * (y * png.width + x)
      );
    }
  }
  return PNG.sync.write(png);
}

async function archive() {
  const report = await PDFDocument.load(fixture('city-library-report-original.pdf'));
  report.getPage(1).drawImage(await report.embedPng(chart()), {
    x: 72,
    y: 330,
    width: 240,
    height: 150
  });
  const zip = new JSZip();
  zip.file(`2027/${REPORT}`, await report.save());
  zip.file('2027/Office move.pdf', fixture('office-move.pdf'));
  zip.file('2027/Broken scan.pdf', fixture('city-library-original.pdf').subarray(0, 900));
  zip.file('Read me.txt', 'The files of the library.');
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function publish(request, enabled) {
  const read = await request.get(`/api/admin/apps/${APP}`);
  if (!read.ok()) return read;
  return request.put(`/api/admin/apps/${APP}`, { data: { ...(await read.json()), enabled } });
}

async function removeRepairs(request) {
  const list = await request.get(REPAIRS);
  if (!list.ok()) return;
  for (const { id } of (await list.json()).items) await request.delete(`${REPAIRS}/${id}`);
}

defineWalkthrough({
  name: 'repair-pdf-archive',
  title: 'Repair an archive of PDF files for screen readers',
  looks: ['de', 'phone', 'dark'],
  cleanup: async ({ request }) => {
    await removeRepairs(request);
    await publish(request, false);
    await request.put('/api/admin/features', { data: { pdfAccessibility: false } });
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const on = await page.request.put('/api/admin/features', { data: { pdfAccessibility: true } });
    expect(on.ok(), 'switch on the repair').toBe(true);
    expect((await publish(page.request, true)).ok(), 'publish the app').toBe(true);
    await removeRepairs(page.request);
    const text = (key, values) => t(`accessibilityRepair.${key}`, values);

    // 1 · The files.
    await d.step(1, 'Choose PDF files or a ZIP archive');
    await page.goto(`/apps/${APP}`);
    await expect(page.getByTestId('repair-drop-zone')).toBeVisible();
    await expect(page.getByText(text('list.empty'))).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '01-start',
      title: 'The app',
      description: 'A place for PDF files or an archive, with the language and the pictures.'
    });
    await page.locator('input[type=file]').setInputFiles({
      name: ARCHIVE,
      mimeType: 'application/zip',
      buffer: await archive()
    });

    // 2 · What came out.
    await d.step(2, 'See what came out');
    await expect(page.getByTestId('repair-result')).toBeVisible({ timeout: 60_000 });
    const files = page.getByTestId('repair-file');
    await expect(files).toHaveCount(4);
    await expect(files.filter({ hasText: 'Broken scan' })).toContainText(
      text('fileReasons.damaged')
    );
    const row = files.filter({ hasText: REPORT });
    await expect(row).toContainText(text('fileStatus.needsPerson'));
    await d.pause();
    await d.shot({
      slug: '02-result',
      title: 'The files of the archive',
      description: 'Which files are repaired, which have pages to look at, and why one is not.'
    });
    await d.click(row.getByRole('button', { name: text('table.open', { name: REPORT }) }));

    // 3 · The page to look at.
    await d.step(3, 'Look at the page');
    const reasons = page.getByTestId('repair-page-reasons');
    await expect(reasons).toContainText(text('reasons.picture-text'));
    await expect(page.getByTestId('repair-compare').locator('canvas')).toHaveCount(2);
    // Both pages are drawn.
    await expect(page.getByTestId('repair-spoken-list')).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-compare',
      title: 'Before and after',
      description: 'The original and the copy of the page, and why somebody has to look at it.'
    });
    await d.click(page.getByRole('button', { name: text('file.order'), exact: true }));
    await expect(page.locator('[data-mark="0"]')).toBeVisible();
    await expect(page.getByTestId('repair-spoken-list')).toContainText(
      text('speech.heading', { level: 2 })
    );
    await d.pause();
    await d.shot({
      slug: '04-order',
      title: 'The reading order',
      description: 'Numbers on the page, and beside it what a screen reader says.'
    });

    // 4 · How the page is read.
    await d.step(4, 'Correct how the page is read');
    const correct = name => text(`correct.${name}`);
    await d.click(page.getByRole('button', { name: correct('open') }));
    const blocks = page.getByTestId('repair-block');
    await expect(blocks.first()).toBeVisible({ timeout: 20_000 });
    const moved = await blocks.nth(2).locator('p').first().textContent();
    await d.click(page.getByRole('button', { name: text('correct.up', { place: 3 }) }));
    await expect(blocks.nth(1)).toContainText(moved);
    await expect(
      page.getByRole('button', { name: text('correct.up', { place: 2 }) })
    ).toBeFocused();
    await d.pause();
    await d.shot({
      slug: '05-correct',
      title: 'Correct the page',
      description: 'Each block can move, become something else, join the next one or fall silent.'
    });
    await d.click(page.getByRole('button', { name: correct('save') }));
    // The copy is written again in the new order.
    await expect(page.getByTestId('repair-spoken-list').locator('[data-spoken="1"]')).toContainText(
      moved,
      { timeout: 20_000 }
    );
    await d.pause();

    // 5 · The description of the picture.
    await d.step(5, 'Describe the picture');
    const picture = page.getByTestId('repair-picture');
    const words = 'Bar chart: loans were higher in 2027 than in the year before.';
    await picture.getByLabel(text('pictures.alt')).fill(words);
    await d.click(picture.getByRole('button', { name: text('pictures.save') }));
    await expect(page.getByTestId('repair-spoken-list')).toContainText(words);
    await expect(page.getByText(text('file.nothing'))).toBeVisible({ timeout: 20_000 });
    await d.pause();
    await d.shot({
      slug: '06-described',
      title: 'Described',
      description: 'The copy is written again with the description; no page is open.'
    });
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      d.click(page.getByRole('button', { name: text('download'), exact: true }))
    ]);
    expect(download.suggestedFilename()).toBe('City Library report.repaired.pdf');
  }
});
