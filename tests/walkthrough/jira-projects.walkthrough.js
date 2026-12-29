// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin decides what iHub may do in each Jira project: Admin → Integrations
 * → Atlassian Jira → Projects. The list of projects comes from Atlassian, which
 * the test server cannot reach, so the browser gets demo projects for that one
 * request. The installation and its settings are on the real server; the
 * cleanup removes both.
 */

const INSTALLED = '/api/admin/integrations/installed';
const INSTALLATION = `${INSTALLED}/jira`;
const CREDENTIALS = '/api/admin/credentials';
const SECRET = {
  id: 'jira-client-secret',
  name: 'Jira client secret',
  type: 'secret',
  value: 'e2e-not-a-real-secret'
};
const PROJECTS = [
  { id: '10001', key: 'DEMO', name: 'Demo product', type: 'software' },
  { id: '10002', key: 'HR', name: 'People and hiring', type: 'business' },
  { id: '10003', key: 'PORTAL', name: 'Customer portal', type: 'service_desk' }
];

defineWalkthrough({
  name: 'jira-projects',
  title: 'Decide what iHub may do in each Jira project',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    for (const url of [INSTALLATION, `${CREDENTIALS}/${SECRET.id}`]) {
      const response = await request.delete(url);
      if (!response.ok() && response.status() !== 404) {
        throw new Error(`Cleaning up ${url} failed: HTTP ${response.status()}`);
      }
    }
  },
  journey: async ({ page, d, t }) => {
    const text = key => t(`admin.integrations.jiraProjects.${key}`);
    const secret = await page.request.post(CREDENTIALS, { data: SECRET });
    expect(secret.ok(), `credential: HTTP ${secret.status()} ${await secret.text()}`).toBe(true);
    const created = await page.request.post(INSTALLED, {
      data: {
        id: 'jira',
        definition: 'com.intrafind/jira',
        enabled: true,
        values: {
          clientId: 'demo-client',
          clientSecretRef: SECRET.id,
          siteUrl: 'https://example.atlassian.net'
        },
        auth: { mode: 'oauth-user' }
      }
    });
    expect(created.ok(), `install: HTTP ${created.status()} ${await created.text()}`).toBe(true);

    // 1 · An admin without a Jira account of their own is asked to connect it.
    await page.goto('/admin/integrations/jira');
    const card = page.getByTestId('jira-projects-card');
    await expect(card.getByRole('link', { name: text('connect') })).toBeVisible({
      timeout: 20_000
    });
    await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.step(1, 'Connect your own Jira account');
    await d.shot({
      slug: '01-connect',
      title: 'Not connected yet',
      description:
        'Everybody signs in to Jira with their own account, so the admin connects theirs to see its projects.'
    });

    // 2 · The projects of that account, with access and trust per project.
    await page.route(`**${INSTALLATION}/projects`, route =>
      route.fulfill({ json: { items: PROJECTS, nextCursor: null, truncated: false } })
    );
    await page.reload();
    await expect(card.getByTestId('jira-project-HR')).toBeVisible({ timeout: 20_000 });
    await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.step(2, 'Decide per project');
    await card.getByTestId('jira-project-HR').locator('select').first().selectOption('none');
    await card.getByTestId('jira-project-PORTAL').locator('select').first().selectOption('read');
    await card.getByTestId('jira-project-PORTAL').locator('select').last().selectOption('outside');
    await d.pause();
    await d.shot({
      slug: '02-projects',
      title: 'Access and content per project',
      description:
        'People and hiring is not used, the customer portal is read only and counts as content from outside. Every other project follows the default.'
    });
    await d.click(page.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    await expect
      .poll(async () => {
        const body = await (await page.request.get(INSTALLATION)).json();
        return body.instance?.projectSettings?.projects;
      })
      .toEqual({
        HR: { id: '10002', name: 'People and hiring', access: 'none' },
        PORTAL: { id: '10003', name: 'Customer portal', access: 'read', content: 'outside' }
      });
  }
});
