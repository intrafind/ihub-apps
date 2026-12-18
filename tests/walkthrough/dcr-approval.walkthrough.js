// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin requires approval for MCP clients that register themselves. Claude
 * on the web (redirect host claude.ai) is let through by the host list; a
 * client that sends users back to localhost waits. The user who connects it
 * is told to ask an administrator, and the admin approves it on the OAuth
 * clients page.
 *
 * Setup and cleanup go through the API: OAuth and dynamic registration are
 * switched on before the journey and back off after it, and the clients the
 * journey registered are deleted.
 */

const CLAUDE = Object.freeze({
  client_name: 'Claude',
  redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
  token_endpoint_auth_method: 'none'
});
const LOCAL_CLIENT = Object.freeze({
  client_name: 'Desktop MCP Client',
  redirect_uris: ['http://localhost:33418/callback'],
  token_endpoint_auth_method: 'none'
});

let registered = [];

defineWalkthrough({
  name: 'dcr-approval',
  title: 'Admins approve MCP clients that register themselves',
  looks: ['de'],
  cleanup: async ({ request }) => {
    for (const clientId of registered) {
      const removed = await request.delete(`/api/admin/oauth/clients/${clientId}`);
      if (!removed.ok() && removed.status() !== 404) {
        throw new Error(`Deleting ${clientId} failed: HTTP ${removed.status()}`);
      }
    }
    registered = [];
    const off = await request.patch('/api/admin/configs/platform', {
      data: {
        oauth: {
          enabled: { authz: false, clients: false },
          dcr: { enabled: false, approvalMode: 'auto' }
        }
      }
    });
    if (!off.ok()) throw new Error(`Switching OAuth off failed: HTTP ${off.status()}`);
  },
  journey: async ({ page, d, t }) => {
    // An admin of a fresh install would be sent to the setup wizard first.
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const on = await page.request.patch('/api/admin/configs/platform', {
      data: {
        oauth: {
          enabled: { authz: true, clients: true },
          authorizationCodeEnabled: true,
          dcr: { enabled: true, approvalMode: 'auto', autoApproveRedirectHosts: ['claude.ai'] }
        }
      }
    });
    expect(on.ok(), 'switch OAuth and dynamic registration on').toBe(true);

    // 1 · MCP gateway: require approval for new registered clients.
    await page.goto('/admin/mcp/gateway');
    const mode = page.getByLabel(t('admin.mcp.gateway.dcrApprovalMode'));
    await expect(mode).toBeVisible();
    await mode.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.step(1, 'Require approval for new registered clients');
    await d.point(mode);
    await mode.selectOption('approval');
    const hosts = page.getByLabel(t('admin.mcp.gateway.dcrAutoApproveHosts'));
    await expect(hosts).toHaveValue('claude.ai');
    // Typed key by key, as an admin does: the comma has to survive.
    await hosts.click();
    await hosts.press('End');
    await hosts.pressSequentially(', *.example.com');
    await expect(hosts).toHaveValue('claude.ai, *.example.com');
    await d.pause();
    await d.shot({
      slug: '01-require-approval',
      title: 'Approval for registered clients',
      description:
        'New registered clients is set to Require approval. Clients whose redirect URIs are all on claude.ai or a subdomain of example.com are still approved automatically.'
    });
    // Register only once the server has stored the setting, not when a message shows.
    const stored = page.waitForResponse(
      r => r.url().includes('/api/admin/configs/platform') && r.request().method() !== 'GET'
    );
    await d.click(page.getByRole('button', { name: t('admin.ui.save') }));
    expect((await stored).ok(), 'save the gateway settings').toBe(true);
    await expect(page.getByText(t('admin.mcp.common.saved'), { exact: true })).toBeVisible();
    const saved = await (await page.request.get('/api/admin/configs/platform')).json();
    expect(saved?.oauth?.dcr?.approvalMode, 'approval mode stored').toBe('approval');

    // Two MCP clients register themselves, as they do when a user adds the connector.
    const ids = [];
    for (const body of [CLAUDE, LOCAL_CLIENT]) {
      const response = await page.request.post('/api/oauth/register', { data: body });
      expect(response.status(), `register ${body.client_name}`).toBe(201);
      ids.push((await response.json()).client_id);
    }
    registered = ids;
    const [, waitingId] = ids;

    // 2 · The user who connects the waiting client is told to ask an admin.
    const authorize = new URLSearchParams({
      response_type: 'code',
      client_id: waitingId,
      redirect_uri: LOCAL_CLIENT.redirect_uris[0],
      code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
      code_challenge_method: 'S256'
    });
    await page.goto(`/api/oauth/authorize?${authorize}`);
    const heading = page.getByRole('heading', { name: /needs to be approved/ });
    await expect(heading).toBeVisible();
    await d.step(2, 'A user connects the waiting client');
    await d.point(heading);
    await d.pause();
    await d.shot({
      slug: '02-user-asked-to-wait',
      title: 'The user is asked to contact an administrator',
      description:
        'No sign-in and no token: the page names the client and says where an administrator approves it.'
    });

    // 3 · The OAuth clients page lists the waiting client first.
    await page.goto('/admin/oauth/clients');
    const approve = page.getByRole('button', { name: t('admin.auth.oauth.cimd.approve') });
    await expect(approve).toBeVisible();
    await expect(page.getByText(t('admin.auth.oauth.cimd.pending')).first()).toBeVisible();
    await d.step(3, 'The admin finds the waiting client');
    await d.point(approve);
    await d.pause();
    await d.shot({
      slug: '03-waiting-client',
      title: 'A waiting client on the OAuth clients page',
      description:
        'The client with the localhost redirect URI is listed first as Waiting for approval, also with the Without dynamic filter. Claude was approved automatically and stays hidden by the filter.'
    });

    // 4 · Approve it.
    await d.step(4, 'Approve the client');
    await d.click(approve);
    await expect(
      page.getByText(
        t('admin.auth.oauth.cimd.approved').replace('{{name}}', LOCAL_CLIENT.client_name)
      )
    ).toBeVisible();
    await expect(approve).toHaveCount(0);
    // Approved, it is an ordinary dynamic client again: show all kinds to see it active.
    await page.getByLabel(t('admin.auth.oauth.kindFilter.label')).selectOption('all');
    await expect(page.getByRole('heading', { name: LOCAL_CLIENT.client_name })).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '04-approved',
      title: 'The client is approved',
      description:
        'The success message names the client, and with all kinds shown it is Active next to Claude. Users can now sign in and consent through it.'
    });
  }
});
