// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the walkthroughs of the app "Translate documents" share: the app is
 * published for the journey, and a stub in this process stands in for the
 * service that turns Office files into PDF. It looks at a text of the file it
 * gets and answers with what LibreOffice made of it.
 */
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';

// A dependency of the server.
const JSZip = createRequire(new URL('../../server/package.json', import.meta.url))('jszip');
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const INSTALLED = '/api/admin/integrations/installed';
const HOST = '127.0.0.1';

export const APP = 'translate-documents';
export const fixture = name => readFileSync(path.join(FIXTURES, name));

let service = null;

/** The pages of a sample as it is now: original, translated with the wrong number, or corrected. */
async function pdfOf(file, { name, part }) {
  const xml = await (await JSZip.loadAsync(file)).file(part).async('string');
  if (xml.includes('13 %')) return fixture(`${name}-translated.pdf`);
  return fixture(`${name}-${xml.includes('gestiegen') ? 'corrected' : 'original'}.pdf`);
}

async function startService(sample) {
  service = http.createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    try {
      const pdf = await pdfOf(Buffer.concat(body), sample);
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

async function connectPictures(request, sample) {
  await request.delete(`${INSTALLED}/pdf-conversion`);
  await setAllowedHosts(request, hosts => [...new Set([...hosts, HOST])]);
  const installed = await request.post(INSTALLED, {
    data: {
      id: 'pdf-conversion',
      definition: 'com.intrafind/pdf-conversion',
      enabled: true,
      values: { serviceUrl: await startService(sample) }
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

/**
 * Switch the feature on, publish the app and connect the pictures.
 *
 * @param {Object} request - Of Playwright.
 * @param {{ name: string, part: string }} [sample] - `name` of the fixtures, and the part of the
 *   file that holds the text with the number. Without one, no pictures are connected.
 * @param {Object} [features] - More features to switch on.
 */
export async function prepareTranslation(request, sample, features = {}) {
  const on = await request.put('/api/admin/features', {
    data: { documentTranslation: true, ...features }
  });
  expect(on.ok(), 'switch on document translation').toBe(true);
  expect((await publish(request, true)).ok(), 'publish the app').toBe(true);
  await removeTranslations(request);
  if (sample) await connectPictures(request, sample);
}

/** Put everything back. */
export async function cleanUpTranslation({ request }) {
  await removeTranslations(request);
  await publish(request, false);
  await request.delete(`${INSTALLED}/pdf-conversion`);
  await setAllowedHosts(request, hosts => hosts.filter(host => host !== HOST));
  service?.close();
  await request.put('/api/admin/features', {
    data: { documentTranslation: false, documentTranslationPdf: false }
  });
}
