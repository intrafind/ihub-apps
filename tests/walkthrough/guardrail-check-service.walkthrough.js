// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import http from 'node:http';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A guardrail asks your own check service (#4434, slice 3): on its edit page
 * the admin adds a check service (a DLP system, say) with its address, how
 * iHub signs in and signs the request, and how long to wait. Try it sends a
 * sample to the service and marks the passage it flagged.
 *
 * The check service is a small server this journey starts on 127.0.0.1 (plain
 * http is allowed for this machine): it flags customer numbers such as K-4711
 * and answers with their place in code points, as the contract asks.
 */

const GUARDRAIL_ID = 'walkthrough-check-service';
const CUSTOMER_NUMBER = /K-\d{4}/gu;

const SAMPLES = {
  en: 'Please send the contract of customer K-4711 to legal.',
  de: 'Bitte schick den Vertrag von Kunde K-4711 an die Rechtsabteilung.'
};

/** The stub check service: `flag` with the customer numbers it finds, else `allow`. */
async function startCheckService() {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => (raw += chunk));
    req.on('end', () => {
      const { texts = [] } = JSON.parse(raw || '{}');
      const spans = [];
      for (const text of texts) {
        for (const match of text.text.matchAll(CUSTOMER_NUMBER)) {
          // Code points: the samples hold no characters outside the BMP before the match.
          const start = [...text.text.slice(0, match.index)].length;
          spans.push({
            textId: text.id,
            start,
            end: start + [...match[0]].length,
            category: 'customer_number'
          });
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(spans.length ? { verdict: 'flag', spans } : { verdict: 'allow' }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}/check` };
}

const guardrailFor = url => ({
  id: GUARDRAIL_ID,
  name: { en: 'Company DLP', de: 'Firmen-DLP' },
  enabled: true,
  stages: ['input', 'toolArguments'],
  scope: ['userMessage', 'attachments'],
  detectors: [{ type: 'webhook', url, timeoutMs: 2000 }],
  action: 'block',
  onError: 'closed',
  message: {
    en: 'Our DLP service flagged customer data in this message.',
    de: 'Unser DLP-Dienst hat Kundendaten in dieser Nachricht gemeldet.'
  },
  appliesTo: { platform: true }
});

async function putGuardrail(request, guardrail) {
  const existing = await request.get(`/api/admin/guardrails/${GUARDRAIL_ID}`);
  const response = existing.ok()
    ? await request.put(`/api/admin/guardrails/${GUARDRAIL_ID}`, { data: guardrail })
    : await request.post('/api/admin/guardrails', { data: guardrail });
  if (!response.ok()) throw new Error(`Saving the guardrail failed: HTTP ${response.status()}`);
}

defineWalkthrough({
  name: 'guardrail-check-service',
  title: 'A guardrail asks your own check service',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/admin/guardrails/${GUARDRAIL_ID}`);
    if (!removed.ok() && removed.status() !== 404) {
      throw new Error(`Deleting the guardrail failed: HTTP ${removed.status()}`);
    }
  },
  journey: async ({ page, d, look, t }) => {
    const service = await startCheckService();
    try {
      await putGuardrail(page.request, guardrailFor(service.url));

      // 1 · The check service among the detectors.
      await page.goto(`/admin/guardrails/${GUARDRAIL_ID}`);
      const detector = page.getByTestId('guardrail-webhook-detector');
      await expect(detector).toBeVisible();
      await detector.scrollIntoViewIfNeeded();
      await d.step(1, 'Add your check service');
      await d.point(detector);
      await d.shot({
        slug: '01-check-service',
        title: 'A check service',
        description:
          'Under How to detect, the guardrail asks the company DLP service. The admin sets its address, the credential iHub signs in with, an optional signing secret, how long to wait, and whether the user id goes along (off).'
      });

      // 2 · Try it: the service flags the customer number.
      const tryIt = page.getByTestId('guardrail-try-it');
      await tryIt.scrollIntoViewIfNeeded();
      await d.step(2, 'Try a sample: the service flags it');
      await d.type(
        tryIt.getByRole('textbox', { name: t('admin.guardrails.tryIt.sample') }),
        SAMPLES[look.language] || SAMPLES.en
      );
      await d.click(tryIt.getByRole('button', { name: t('admin.guardrails.tryIt.run') }));
      const marked = page.getByTestId('guardrail-try-it-text');
      await expect(marked).toBeVisible();
      await expect(marked.locator('mark')).toContainText('K-4711');
      await marked.evaluate(element => element.scrollIntoView({ block: 'center' }));
      await d.point(marked);
      await d.shot({
        slug: '02-try-it',
        title: 'Try it with the check service',
        description:
          'The sample goes to the check service, which flags the customer number. Try it marks the passage with the category the service named. The guardrail blocks, so a message like this never reaches a model.'
      });
    } finally {
      await new Promise(resolve => service.server.close(resolve));
    }
  }
});
