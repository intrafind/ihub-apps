// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import http from 'node:http';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Admin → OpenSearch: an administrator connects iHub to iFinder's OpenSearch,
 * tests the connection, and chooses to keep notifications in iFinder's
 * notification center. The iFinder API option is shown as not available yet.
 *
 * The cluster is a small stand-in started by this file on 127.0.0.1: it answers
 * like OpenSearch 3.10 with iFinder's two notification indexes, and only to the
 * user and password typed in the journey. iHub's server connects to it for
 * real; nothing in the browser is intercepted. The cleanup puts the storage
 * back to "In iHub", removes the connection and switches the preview off.
 */

const USER = 'ihub';
const PASSWORD = 'walkthrough-secret';

/** The stand-in cluster, started once per worker. */
let cluster = null;

async function startCluster() {
  if (cluster) return cluster;
  const expected = `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`;
  const server = http.createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== expected) {
      send(401, { error: { type: 'security_exception' }, status: 401 });
    } else if (req.url === '/') {
      send(200, {
        cluster_name: 'ifinder-search',
        version: { number: '3.10.1', distribution: 'opensearch' }
      });
    } else if (req.url === '/index-notifications/_mapping') {
      send(200, {
        'index-notifications-000001': { mappings: { _meta: { data_model_version: 2 } } }
      });
    } else if (req.url === '/index-notification-states/_mapping') {
      send(200, {
        'index-notification-states-000001': { mappings: { _meta: { data_model_version: 1 } } }
      });
    } else {
      send(404, { error: { type: 'index_not_found_exception' }, status: 404 });
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  cluster = { url: `http://127.0.0.1:${server.address().port}` };
  return cluster;
}

defineWalkthrough({
  name: 'opensearch-admin',
  title: 'Admin: connect OpenSearch and keep notifications in iFinder',
  looks: ['dark', 'de'],
  cleanup: async ({ request }) => {
    const reset = await request.put('/api/admin/opensearch/config', {
      data: {
        url: '',
        username: '',
        password: null,
        apiKey: null,
        notifications: { storage: 'local' }
      }
    });
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (reset.status() === 401) return;
    if (!reset.ok()) throw new Error(`Resetting OpenSearch failed: HTTP ${reset.status()}`);
    const off = await request.put('/api/admin/features', { data: { notifications: false } });
    if (!off.ok()) throw new Error(`Switching the feature off failed: HTTP ${off.status()}`);
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const on = await page.request.put('/api/admin/features', { data: { notifications: true } });
    expect(on.ok()).toBe(true);
    const { url } = await startCluster();

    // 1 · The connection, tested before it is saved.
    await page.goto('/admin/opensearch');
    await expect(
      page.getByRole('heading', { name: t('admin.opensearch.title'), level: 1 })
    ).toBeVisible();
    await d.step(1, 'Enter the connection and test it');
    await d.type(page.getByLabel(t('admin.opensearch.url'), { exact: true }), url);
    await d.click(page.getByRole('radio', { name: t('admin.opensearch.auth.basic') }));
    await d.type(page.getByLabel(t('admin.opensearch.username'), { exact: true }), USER);
    await d.type(page.getByLabel(t('admin.opensearch.password'), { exact: true }), PASSWORD);
    await d.click(page.getByTestId('opensearch-test'));
    const result = page.getByTestId('opensearch-test-result');
    await expect(result).toContainText('ifinder-search');
    await expect(result.getByTestId('opensearch-index-states')).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '01-connection-tested',
      title: 'Admin → OpenSearch: the connection, tested',
      description:
        "URL, sign-in and Test connection. The test reaches the cluster, names its version and checks iFinder's two notification indexes before anything is saved."
    });

    // 2 · Notifications in iFinder's notification center, saved without a restart.
    await d.step(2, "Keep notifications in iFinder's notification center");
    const option = page.getByTestId('opensearch-storage-opensearch');
    await option.scrollIntoViewIfNeeded();
    await d.click(option.getByRole('radio'));
    await expect(page.getByTestId('opensearch-storage-ifinder').getByRole('radio')).toBeDisabled();
    await d.pause();
    await d.shot({
      slug: '02-storage-choice',
      title: 'Where notifications are kept',
      description:
        "In iHub (default), in iFinder's notification center through OpenSearch (Preview), or through the iFinder API, which is not available yet."
    });
    await d.click(page.getByRole('button', { name: t('admin.ui.save') }));
    await expect(page.getByTestId('opensearch-message')).toBeVisible();
    await expect(page.getByLabel(t('admin.opensearch.password'), { exact: true })).toHaveAttribute(
      'placeholder',
      t('admin.opensearch.secretSaved')
    );
    await d.pause();
    await d.shot({
      slug: '03-saved',
      title: 'Saved, without a restart',
      description:
        'The change applies right away. The password is stored encrypted and never shown again; the field says that one is saved.'
    });
  }
});
