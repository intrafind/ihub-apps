// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the walkthrough and the e2e tests of the app "Repair PDFs for
 * accessibility" share: it ships switched off, so they switch it on and put it
 * back, and a report with a picture that has no description.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';

// Dependencies of the server.
const require = createRequire(new URL('../../server/package.json', import.meta.url));
const { PNG } = require('pngjs');
const { PDFDocument } = require('pdf-lib');

const FEATURE = 'pdfAccessibility';
const FEATURES = '/api/admin/features';
export const APP = 'repair-pdfs';
const APP_CONFIG = `/api/admin/apps/${APP}`;
export const REPAIRS = '/api/services/documents/accessibility-repairs';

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

/** A report of two pages with a chart on the second one. */
export async function reportWithPicture() {
  const file = new URL('fixtures/city-library-report-original.pdf', import.meta.url);
  const report = await PDFDocument.load(readFileSync(file));
  const picture = await report.embedPng(chart());
  report.getPage(1).drawImage(picture, { x: 72, y: 330, width: 240, height: 150 });
  return Buffer.from(await report.save());
}

/**
 * Switch the feature on and publish the app.
 *
 * @param {Object} request - Of Playwright.
 * @returns {Promise<(request: Object) => Promise<void>>} Puts both back as they were.
 */
export async function offerRepairs(request) {
  const { features = [] } = await (await request.get(FEATURES)).json();
  const wasOn = features.find(({ id }) => id === FEATURE)?.enabled === true;
  const on = await request.put(FEATURES, { data: { [FEATURE]: true } });
  expect(on.ok(), 'switch on the repair').toBe(true);
  const app = await (await request.get(APP_CONFIG)).json();
  const published = await request.put(APP_CONFIG, { data: { ...app, enabled: true } });
  expect(published.ok(), 'publish the app').toBe(true);
  return async later => {
    await later.put(APP_CONFIG, { data: { ...app, enabled: app.enabled === true } });
    await later.put(FEATURES, { data: { [FEATURE]: wasOn } });
  };
}

/** Runs `check` with the app switched on and one finished repair in it. */
export async function withRepair(page, check, { atStart = async () => {} } = {}) {
  const { request } = page;
  const takeBack = await offerRepairs(request);
  let id = null;
  try {
    await atStart();
    const created = await request.post(REPAIRS, {
      multipart: {
        appId: APP,
        files: {
          name: 'Report.pdf',
          mimeType: 'application/pdf',
          buffer: await reportWithPicture()
        }
      }
    });
    expect(created.status(), await created.text()).toBe(202);
    ({ id } = await created.json());
    await expect
      .poll(async () => (await (await request.get(`${REPAIRS}/${id}`)).json()).status, {
        timeout: 120_000
      })
      .toBe('done');
    const [file] = (await (await request.get(`${REPAIRS}/${id}/files`)).json()).items;
    const list = `/apps/${APP}?repair=${id}`;
    await check({ list, file: `${list}&file=${file.id}` });
  } finally {
    if (id) await request.delete(`${REPAIRS}/${id}`);
    await takeBack(request);
  }
}
