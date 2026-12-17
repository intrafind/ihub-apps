// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';
import { startMockModelDetector } from '../../server/tests/helpers/mockModelDetector.js';
import { DEMO_ADMIN } from '../config/demo-credentials.mjs';

/**
 * End-to-end: the EU AI Act overview page (#3329).
 *
 * Signs in as the default local admin (`admin`, password from tests/config/demo-credentials.mjs). iHub holds no
 * watermark key: the vLLM image does, and detects at `/watermark/v1/detect` next
 * to the model URL. That image is a tiny mock server started here (no live vLLM):
 * the page must show the detector red while it rejects the model's API key, and
 * green once it answers. The self-test needs a model that really applies the
 * watermark, so it is only checked for "runs and reports in words" here; the
 * diagnosis logic has server unit tests.
 *
 * The models are platform-wide state: never run these side by side.
 */

const ADMIN = DEMO_ADMIN;
const MODEL_ID = 'e2e-eu-ai-act-vllm';
const API_KEY = 'e2e-test-vllm-api-key';

test.describe('Admin EU AI Act page', () => {
  test.describe.configure({ mode: 'serial' });
  let mock;

  test.beforeAll(async () => {
    mock = await startMockModelDetector({ apiKey: API_KEY });
  });
  test.afterAll(async () => {
    await mock?.close();
  });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('ihub-disclaimer-acknowledged', 'true');
    });
    const login = await page.request.post('/api/auth/local/login', { data: ADMIN });
    expect(login.ok(), 'sign in as the default admin').toBeTruthy();
  });

  const status = async page => {
    const response = await page.request.get('/api/admin/eu-ai-act/status?refresh=true');
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  const check = (body, id) =>
    body.checks.find(c => c.id === id && (!c.modelId || c.modelId === MODEL_ID));

  test('the status API is for admins only and carries no secret', async ({
    page,
    playwright,
    baseURL
  }) => {
    const anonymous = await playwright.request.newContext({ baseURL });
    const denied = await anonymous.get('/api/admin/eu-ai-act/status');
    expect([401, 403]).toContain(denied.status());
    await anonymous.dispose();

    const body = await status(page);
    expect(['ok', 'warn', 'error']).toContain(body.summary.level);
    expect(Array.isArray(body.checks)).toBeTruthy();
    for (const item of body.checks) {
      expect(item.id).toBeTruthy();
      expect(item.messageKey).toMatch(/^admin\.euAiAct\.checks\./);
    }
    expect(body.acknowledgements).toHaveProperty('counts');
    expect(JSON.stringify(body)).not.toMatch(/"(key|token|secret)"/);
  });

  test('the page loads with the five cards, shows real checks and the honesty note', async ({
    page
  }) => {
    await page.goto('/admin/eu-ai-act');
    await expect(page.getByRole('heading', { level: 1, name: /EU AI Act/ })).toBeVisible();
    for (const name of [
      'Configuration check',
      'Acknowledgements',
      'Text watermark',
      'Provenance settings',
      'Check an output'
    ]) {
      await expect(page.getByRole('heading', { level: 2, name })).toBeVisible();
    }
    await expect(page.getByText(/not "legally compliant"/).first()).toBeVisible();
    await expect(page.locator('[data-check-id="guardrail.active"]')).toBeVisible();
    await page.getByRole('button', { name: 'Check again' }).click();
    await expect(page.getByText(/Last checked/)).toBeVisible();
  });

  test('a model marked "vLLM watermark" gets detector and self-test rows; a rejecting detector is red', async ({
    page
  }) => {
    // A rerun on a server that kept the state of an earlier run.
    await page.request.delete(`/api/admin/models/${MODEL_ID}`);
    const model = await page.request.post('/api/admin/models', {
      data: {
        id: MODEL_ID,
        name: { en: 'E2E vLLM' },
        description: { en: 'E2E vLLM' },
        provider: 'local',
        modelId: 'e2e-model',
        // The image's detection endpoint is derived from this URL and gets this key.
        url: mock.chatUrl,
        apiKey: API_KEY,
        tokenLimit: 4096,
        enabled: true,
        contentMarking: { text: { by: 'ihub', scheme: 'vllm-gumbel' } }
      }
    });
    expect(model.ok(), `create the model: ${model.status()} ${await model.text()}`).toBeTruthy();

    await page.goto('/admin/eu-ai-act#text-watermark');
    await expect(
      page.locator('[data-check-id="model.watermark.detector"]').filter({ hasText: 'E2E vLLM' })
    ).toBeVisible();
    // The detector row shows the derived route; there is nothing to manage about keys.
    const card = page.locator('#text-watermark');
    await expect(card.getByText(mock.detectUrl)).toBeVisible();
    await expect(card.getByText('Model image (holds the keys)')).toBeVisible();
    await expect(card.getByRole('button', { name: /Generate key|Reveal/ })).toHaveCount(0);

    // The image answers: the detector row is green, the self-test row asks to run it.
    let body = await status(page);
    expect(check(body, 'model.watermark.detector').level).toBe('ok');
    expect(check(body, 'model.watermark.selftest').level).toBe('warn');
    expect(body.models.find(m => m.modelId === MODEL_ID)).not.toHaveProperty('keyHolder');

    // A detector that rejects the model's API key is red.
    mock.setMode('401');
    await new Promise(resolve => setTimeout(resolve, 5100)); // the refresh floor per detector
    body = await status(page);
    expect(check(body, 'model.watermark.detector').level).toBe('error');
    mock.setMode('ok');
  });

  test('self-test runs and reports in words', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/admin/eu-ai-act#text-watermark');
    await page.getByRole('button', { name: `Run self-test ${MODEL_ID}` }).click();
    // The e2e model is not a real vLLM, so the test fails or errors: either way the page
    // answers with a level badge and a sentence, never silence.
    await expect(page.locator('[role="status"] [data-level]').first()).toBeVisible({
      timeout: 90_000
    });
  });

  test('acknowledgements: counts, export downloads a CSV, request again raises the version', async ({
    page
  }) => {
    // The e2e contents switch the feature off (tests/config/e2e-contents.mjs): turn it on
    // for this test and off again at the end, like ai-acknowledgement.spec.js.
    const setEnabled = async enabled => {
      const platform = await (await page.request.get('/api/admin/configs/platform')).json();
      platform.aiAcknowledgement = { ...platform.aiAcknowledgement, enabled, enforce: true };
      const saved = await page.request.post('/api/admin/configs/platform', { data: platform });
      expect(saved.ok(), 'save the platform config').toBeTruthy();
    };
    await setEnabled(true);
    try {
      await page.goto('/admin/eu-ai-act');
      const card = page.getByRole('region', { name: 'Acknowledgements' });
      await expect(card.getByText('Acknowledged', { exact: true })).toBeVisible();
      await expect(card.getByText('Pending', { exact: true })).toBeVisible();
      const before = await card.getByText(/Enforced, version \d+/).textContent();
      const version = Number(/version (\d+)/.exec(before)[1]);

      await card.getByRole('button', { name: 'AI acknowledgements' }).click();
      const download = page.waitForEvent('download');
      await page.getByRole('menuitem', { name: 'Export CSV' }).click();
      expect((await download).suggestedFilename()).toBe('ai-acknowledgements.csv');

      await card.getByRole('button', { name: 'AI acknowledgements' }).click();
      await page.getByRole('menuitem', { name: 'Request again' }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: 'Ask everyone again' })
        .click();
      await expect(card.getByText(new RegExp(`Enforced, version ${version + 1}`))).toBeVisible();
    } finally {
      await setEnabled(false);
    }
  });

  test('provenance settings: validation, a consequence note, save and persistence', async ({
    page
  }) => {
    const read = async () =>
      (await (await page.request.get('/api/admin/configs/platform')).json()).provenance;
    const original = await read();
    try {
      await page.goto('/admin/eu-ai-act#provenance-settings');
      // The watermark card has a form of its own; this test is about the provenance card.
      const card = page.locator('#provenance-settings');
      // The page saves through its bottom bar, not a button per card.
      const barSave = page
        .getByRole('region', { name: 'Save changes' })
        .getByRole('button', { name: 'Save Changes' });
      const retention = card.getByLabel(/Keep records for/);
      await expect(retention).toBeVisible();

      await retention.fill('-1');
      await barSave.click();
      await expect(retention).toHaveAttribute('aria-invalid', 'true');
      await expect(page.locator('#provenance-retentionDays-error')).toContainText('0 or more');

      // A lowered retention asks first; cancelling changes nothing.
      await retention.fill('1');
      await barSave.click();
      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toContainText('deleted at the next daily clean-up');
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      expect((await read()).retentionDays).toBe(original.retentionDays);

      await barSave.click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Save' }).click();
      await expect(page.getByText(/Settings saved/)).toBeVisible();
      const saved = await read();
      expect(saved.retentionDays).toBe(1);
      // What the form does not own is untouched.
      expect(saved.media).toEqual(original.media);
      expect(saved.verify).toEqual(original.verify);
    } finally {
      await page.request.post('/api/admin/configs/platform', {
        data: {
          ...(await (await page.request.get('/api/admin/configs/platform')).json()),
          provenance: { retentionDays: original.retentionDays }
        }
      });
    }
  });

  test('verification: paste a text, upload an image', async ({ page }) => {
    await page.goto('/admin/eu-ai-act#verification');
    await expect(page.getByRole('button', { name: 'Check', exact: true })).toBeDisabled();
    await page.getByLabel('Text to check').fill('A text that this installation never produced.');
    await page.getByRole('button', { name: 'Check', exact: true }).click();
    await expect(page.getByText('Not found').first()).toBeVisible();
    await expect(page.getByText(/not proof/).first()).toBeVisible();

    await page.getByLabel('Image or audio file').check();
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    await page
      .locator('#verify-file')
      .setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: png });
    await page.getByRole('button', { name: 'Check', exact: true }).click();
    await expect(page.getByText('Content credentials (C2PA)')).toBeVisible();
    await expect(page.getByText(/not proof|proves nothing/).first()).toBeVisible();
  });

  test('cleanup: remove the e2e model', async ({ page }) => {
    const res = await page.request.delete(`/api/admin/models/${MODEL_ID}`);
    // Gone now, or already gone when an earlier step failed before creating it.
    expect([200, 204, 404]).toContain(res.status());
  });
});
