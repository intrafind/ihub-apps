// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin points the built-in draw.io integration at a draw.io MCP server in
 * their own network: Admin → Integrations → draw.io → Settings → Server URL,
 * and a token for the server under Sign-in → service account. Empty, the
 * Server URL means the public server mcp.draw.io.
 *
 * Saving does not call the server, so the address needs no answer. The cleanup
 * puts the shipped installation back (public server, no sign-in).
 */

const OWN_SERVER = 'https://drawio-mcp.example.internal/mcp';

/** The installation as it was before the play, for the cleanup. */
let original = null;

defineWalkthrough({
  name: 'drawio-own-server',
  title: 'Use your own draw.io server',
  cleanup: async ({ request }) => {
    if (!original) return;
    const response = await request.put('/api/admin/integrations/installed/drawio', {
      data: {
        definition: 'mcp/drawio',
        enabled: original.enabled,
        values: {},
        auth: { mode: 'none' },
        actions: original.actions
      }
    });
    if (!response.ok()) throw new Error(`Restoring draw.io failed: HTTP ${response.status()}`);
    original = null;
  },
  journey: async ({ page, d, t }) => {
    const before = await page.request.get('/api/admin/integrations/installed/drawio');
    expect(before.ok(), `read draw.io: HTTP ${before.status()}`).toBe(true);
    original = (await before.json()).instance;

    // 1 · The settings of the draw.io installation: Server URL, empty.
    await page.goto('/admin/integrations/drawio?tab=settings');
    const urlField = page.getByLabel('Server URL');
    // The admin pages load their code on demand; a cold start takes a while.
    await expect(urlField).toBeVisible({ timeout: 20_000 });
    await expect(urlField).toHaveValue('');
    await urlField.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.step(1, 'draw.io settings: the Server URL');
    await d.point(urlField);
    await d.shot({
      slug: '01-server-url',
      title: 'Server URL of the draw.io integration',
      description:
        'Admin → Integrations → draw.io → Settings has a Server URL field. Empty, the integration uses the public server mcp.draw.io.'
    });

    // 2 · Enter the own server and a token.
    await d.step(2, 'Enter your own server and its token');
    await d.type(urlField, OWN_SERVER);
    const serviceAccount = page.getByRole('radio', {
      name: t('admin.integrationCatalog.authModes.serviceAccount')
    });
    await serviceAccount.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.click(serviceAccount);
    const token = page.getByLabel('Token', { exact: true });
    await expect(token).toBeVisible();
    await d.type(token, 'e2e-drawio-token');
    await d.pause();
    await d.shot({
      slug: '02-sign-in',
      title: 'Service account with the server token',
      description:
        'Sign-in offers "Shared service account". The Token field takes the AUTH_TOKEN of the draw.io MCP server, sent as a bearer token.'
    });

    // 3 · Save: the installation keeps the address.
    await d.step(3, 'Save');
    await d.click(page.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    await expect
      .poll(async () => {
        const response = await page.request.get('/api/admin/integrations/installed/drawio');
        const body = await response.json();
        return `${body.instance?.values?.url} ${body.instance?.auth?.mode}`;
      })
      .toBe(`${OWN_SERVER} service-account`);
    await page.reload();
    await expect(page.getByLabel('Server URL')).toHaveValue(OWN_SERVER, { timeout: 20_000 });
    await page.getByLabel('Server URL').evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '03-saved',
      title: 'draw.io uses the own server',
      description:
        'After Save and a reload, the Server URL shows the own server and the service account is chosen.'
    });
  }
});
