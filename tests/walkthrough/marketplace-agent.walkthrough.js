// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { readFileSync } from 'node:fs';
import http from 'node:http';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An agent from the marketplace: the admin finds it under Admin → Marketplace
 * and installs it; on the form for a new agent a person starts from it, with
 * the connected system already bound. The registry is a small server this
 * journey starts on 127.0.0.1. Outlook Mail is installed over the API; no call
 * goes to Microsoft.
 */

const AGENT = JSON.parse(
  readFileSync(new URL('./fixtures/mail-calendar-assistant.json', import.meta.url), 'utf8')
);
const REGISTRY = 'walkthrough-agents';
const MARKETPLACE = '/api/admin/marketplace';
const INSTALLED = '/api/admin/integrations/installed';
const CREDENTIALS = '/api/admin/credentials';
const MAIL = 'outlook-mail';
const SECRET = {
  id: 'outlook-mail-client-secret',
  name: 'Outlook Mail client secret',
  type: 'secret',
  value: 'e2e-not-a-real-secret'
};
const CATALOG = {
  name: 'Example registry',
  items: [
    {
      type: 'agent',
      name: AGENT.id,
      displayName: AGENT.name,
      description: AGENT.description,
      version: '1.0.0',
      author: 'IntraFind Software AG',
      category: 'productivity',
      tags: ['mail', 'calendar', 'outlook'],
      icon: 'mail',
      source: { type: 'relative', path: `agents/${AGENT.id}.json` }
    }
  ]
};

let server;
let agentsWereOn;

/** The registry: its catalog, and the one agent it lists. */
async function startRegistry() {
  server = http.createServer((req, res) => {
    const body = req.url.startsWith('/catalog.json') ? CATALOG : AGENT;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}/catalog.json`;
}

/** Deletes what may be there; a missing one is fine. */
async function remove(request, url) {
  const response = await request.delete(url);
  if (!response.ok() && ![401, 404].includes(response.status())) {
    throw new Error(`Cleaning up ${url} failed: HTTP ${response.status()}`);
  }
}

defineWalkthrough({
  name: 'marketplace-agent',
  title: 'Install an agent from the marketplace and start from it',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    try {
      await request.post(
        `${MARKETPLACE}/registries/${REGISTRY}/items/agent/${AGENT.id}/_uninstall`
      );
      await remove(request, `${MARKETPLACE}/registries/${REGISTRY}`);
      await remove(request, `${INSTALLED}/${MAIL}`);
      await remove(request, `${CREDENTIALS}/${SECRET.id}`);
      if (agentsWereOn === false) {
        await request.put('/api/admin/features', { data: { agents: false } });
      }
    } finally {
      await new Promise(resolve => (server ? server.close(resolve) : resolve()));
      server = null;
    }
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const ok = async (what, response) =>
      expect(response.ok(), `${what}: HTTP ${response.status()}`).toBe(true);
    const features = await (await page.request.get('/api/admin/features')).json();
    agentsWereOn = features.items.find(feature => feature.id === 'agents')?.enabled === true;
    await ok(
      'features',
      await page.request.put('/api/admin/features', { data: { agents: true, marketplace: true } })
    );
    await ok('credential', await page.request.post(CREDENTIALS, { data: SECRET }));
    await ok(
      'Outlook Mail',
      await page.request.post(INSTALLED, {
        data: {
          id: MAIL,
          definition: 'com.intrafind/outlook-mail',
          enabled: true,
          values: {
            tenantId: '00000000-1111-2222-3333-444444444444',
            clientId: '55555555-6666-7777-8888-999999999999',
            clientSecretRef: SECRET.id,
            sharedMailboxes: [],
            calendar: true
          },
          auth: { mode: 'oauth-user' }
        }
      })
    );
    await ok(
      'registry',
      await page.request.post(`${MARKETPLACE}/registries`, {
        data: {
          id: REGISTRY,
          name: 'Example registry',
          source: await startRegistry(),
          enabled: true
        }
      })
    );

    // 1 · The agent in the marketplace.
    await d.step(1, 'An agent in the marketplace');
    await page.goto('/admin/marketplace');
    await d.click(
      page.getByRole('button', { name: new RegExp(`^${t('admin.marketplace.types.agents')}`) })
    );
    const card = page.getByTestId('marketplace-item-card');
    await expect(card).toHaveCount(1, { timeout: 20_000 });
    await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(card);
    await d.shot({
      slug: '01-marketplace',
      title: 'An agent in the marketplace',
      description: 'Admin → Marketplace has a tab for agents.'
    });

    // 2 · Installed.
    await d.step(2, 'Install it');
    const installing = page.waitForResponse(response => response.url().endsWith('/_install'));
    await d.click(card.getByRole('button', { name: t('admin.marketplace.install'), exact: true }));
    expect((await installing).ok()).toBe(true);

    // 3 · The form for a new agent offers it.
    await d.step(3, 'Start from it');
    await page.goto('/agents/new');
    const offer = page
      .getByTestId('agent-templates')
      .getByRole('listitem')
      .filter({ hasText: new RegExp(`${AGENT.name.en}|${AGENT.name.de}`) });
    await expect(offer).toBeVisible();
    await offer.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(offer);
    await d.pause();
    await d.shot({
      slug: '02-template-offer',
      title: 'The agent on the form for a new agent',
      description: 'Everyone who may use agents can start from the installed agent.'
    });

    // 4 · The form is filled, with Outlook Mail bound.
    await d.step(4, 'The form is filled');
    await d.click(offer.getByRole('button', { name: t('agents.templates.use') }));
    const name = page.getByLabel(new RegExp(`^${t('agents.editor.name')}`));
    await expect(name).toHaveValue(new RegExp(`${AGENT.name.en}|${AGENT.name.de}`));
    await expect(page.getByTestId('agent-template-missing')).toHaveCount(0);
    await name.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '03-filled-form',
      title: 'The form is filled',
      description:
        'Goal, instructions and the Outlook Mail actions come from the marketplace. Nothing is saved until the person creates the agent.'
    });
    const system = page.getByText('Outlook Mail').last();
    await expect(system).toBeVisible({ timeout: 20_000 });
    await system.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(system);
    await d.shot({
      slug: '04-connected-system',
      title: 'Outlook Mail is already chosen',
      description:
        'The agent uses the installation this person may use, with the actions it offers.'
    });
  }
});
