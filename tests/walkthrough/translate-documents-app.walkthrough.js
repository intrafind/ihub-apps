// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The app "Translate documents": an admin publishes it, a person uploads a
 * PowerPoint file, translates it into German, checks the one place where a
 * number differs, and downloads the file. The model is the local stub of the
 * end-to-end stack (`tests/config/e2e-translations.mjs`), the job is the real one.
 *
 * The service that turns a presentation into PDF is a stub in this process. It
 * looks at the slides it gets and answers with what LibreOffice made of them.
 */

// A dependency of the server.
const JSZip = createRequire(new URL('../../server/package.json', import.meta.url))('jszip');
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fixture = name => readFileSync(path.join(FIXTURES, name));
const INSTALLED = '/api/admin/integrations/installed';
const HOST = '127.0.0.1';

const APP = 'translate-documents';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const DECK = 'City Library.pptx';
const WRONG_NUMBER = 'Loans grew by 12 % in one year';

let service = null;

async function pdfOf(deck) {
  const xml = await (await JSZip.loadAsync(deck)).file('ppt/slides/slide2.xml').async('string');
  if (xml.includes('13 %')) return fixture('city-library-translated.pdf');
  return fixture(`city-library-${xml.includes('gestiegen') ? 'corrected' : 'original'}.pdf`);
}

async function startService() {
  service = http.createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    try {
      const pdf = await pdfOf(Buffer.concat(body));
      res.writeHead(200, { 'Content-Type': 'application/pdf' }).end(pdf);
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise(resolve => service.listen(0, HOST, resolve));
  return `http://${HOST}:${service.address().port}/access-api`;
}

/** A loopback service needs its host on the list of allowed hosts. */
async function setAllowedHosts(request, change) {
  const read = await request.get('/api/admin/ssrf/config');
  if (!read.ok()) return;
  const { allowedHosts = [] } = await read.json();
  await request.put('/api/admin/ssrf/config', { data: { allowedHosts: change(allowedHosts) } });
}

async function connectPictures(request) {
  await request.delete(`${INSTALLED}/pdf-conversion`);
  await setAllowedHosts(request, hosts => [...new Set([...hosts, HOST])]);
  const installed = await request.post(INSTALLED, {
    data: {
      id: 'pdf-conversion',
      definition: 'com.intrafind/pdf-conversion',
      enabled: true,
      values: { serviceUrl: await startService() }
    }
  });
  expect(installed.ok(), 'install the PDF conversion').toBe(true);
}

/** Publish the app, or take it back; it is shipped unpublished. */
async function publish(request, enabled) {
  const read = await request.get(`/api/admin/apps/${APP}`);
  if (!read.ok()) return read;
  return request.put(`/api/admin/apps/${APP}`, { data: { ...(await read.json()), enabled } });
}

/** Remove what an earlier look translated. */
async function removeTranslations(request) {
  const list = await request.get('/api/services/documents/translations');
  if (!list.ok()) return;
  for (const { id } of (await list.json()).items) {
    await request.delete(`/api/services/documents/translations/${id}`);
  }
}

defineWalkthrough({
  name: 'translate-documents-app',
  title: 'Translate a presentation and check it',
  looks: ['de', 'phone', 'dark'],
  cleanup: async ({ request }) => {
    await removeTranslations(request);
    await publish(request, false);
    await request.delete(`${INSTALLED}/pdf-conversion`);
    await setAllowedHosts(request, hosts => hosts.filter(host => host !== HOST));
    service?.close();
    await request.put('/api/admin/features', { data: { documentTranslation: false } });
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const { request } = page;
    const on = await request.put('/api/admin/features', { data: { documentTranslation: true } });
    expect(on.ok(), 'switch on document translation').toBe(true);
    expect((await publish(request, true)).ok(), 'publish the app').toBe(true);
    await removeTranslations(request);
    await connectPictures(request);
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
      description: 'A person drops a PowerPoint file here or picks one. Earlier ones stand below.'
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
