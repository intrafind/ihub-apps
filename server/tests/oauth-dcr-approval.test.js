// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Administrator approval for dynamically registered OAuth clients.
 *
 * `platform.oauth.dcr.approvalMode: "approval"` stores a new registration
 * inactive and `pending`, unless every redirect URI is an https URI on
 * `autoApproveRedirectHosts`. Activating the client in the admin UI is the
 * approval. `auto`, the default, keeps the behaviour from before the setting.
 *
 * Same in-memory store harness as oauth-dcr-dedup.test.js.
 */

import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';

const CLIENTS_KEY = 'config/oauth-clients.json';

// The client store is a JSON file behind configCache + configStore. Both are
// replaced with an in-memory pair so the real registration logic runs against
// a real store shape without touching the repository's contents/.
const state = {
  platform: {},
  store: { clients: {}, metadata: { version: '1.0.0' } }
};

jest.unstable_mockModule('../configCache.js', () => ({
  default: {
    getPlatform: () => state.platform,
    get: key => (key === CLIENTS_KEY ? { data: state.store } : null),
    setCacheEntry: (key, data) => {
      if (key === CLIENTS_KEY) state.store = data;
    }
  }
}));

jest.unstable_mockModule('../services/config/ConfigStore.js', () => ({
  default: {
    writeJson: async (_relPath, data) => {
      state.store = data;
    },
    updateJson: async (_relPath, mutate) => {
      const next = await mutate(structuredClone(state.store));
      if (next === undefined) return { data: state.store, written: false };
      state.store = next;
      return { data: next, written: true };
    }
  }
}));

jest.unstable_mockModule('../configSync.js', () => ({
  announceConfigChange: () => {}
}));

jest.unstable_mockModule('../services/AuditLogService.js', () => ({
  logAudit: () => {}
}));

const { default: registerOAuthRegisterRoutes } = await import('../routes/oauthRegister.js');
const { updateOAuthClient, approvePendingDcrClientByPolicy } =
  await import('../utils/oauthClientManager.js');
const { getDcrApprovalConfig, initialDcrApprovalState, redirectUrisMatchHosts } =
  await import('../utils/dcrApproval.js');

function buildApp() {
  const app = express();
  app.use(express.json());
  registerOAuthRegisterRoutes(app);
  return app;
}

function resetState(dcr = {}) {
  state.platform = {
    oauth: {
      enabled: { authz: true, clients: true },
      clientsFile: 'contents/config/oauth-clients.json',
      dcr: { enabled: true, maxClients: 100, ...dcr }
    }
  };
  state.store = { clients: {}, metadata: { version: '1.0.0' } };
}

const claudeRegistration = {
  client_name: 'Claude',
  redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none'
};

const loopbackRegistration = {
  ...claudeRegistration,
  client_name: 'Claude Code',
  redirect_uris: ['http://localhost:51234/callback']
};

function storedClients() {
  return Object.values(state.store.clients || {});
}

function stored(clientId) {
  return state.store.clients[clientId];
}

describe('DCR approval policy', () => {
  test('defaults to auto and drops a bare * host', () => {
    expect(getDcrApprovalConfig()).toEqual({ approvalMode: 'auto', autoApproveRedirectHosts: [] });
    expect(getDcrApprovalConfig({ approvalMode: 'nonsense' }).approvalMode).toBe('auto');
    expect(
      getDcrApprovalConfig({
        approvalMode: 'approval',
        autoApproveRedirectHosts: ['*', ' claude.ai ', '', 7]
      })
    ).toEqual({ approvalMode: 'approval', autoApproveRedirectHosts: ['claude.ai'] });
  });

  test('every redirect URI has to be https on a listed host', () => {
    const hosts = ['claude.ai', '*.example.com'];
    expect(redirectUrisMatchHosts(['https://claude.ai/api/mcp/auth_callback'], hosts)).toBe(true);
    expect(redirectUrisMatchHosts(['https://app.example.com/cb'], hosts)).toBe(true);
    // The bare domain is not a subdomain.
    expect(redirectUrisMatchHosts(['https://example.com/cb'], hosts)).toBe(false);
    // A look-alike host is not the listed host.
    expect(redirectUrisMatchHosts(['https://claude.ai.attacker.example/cb'], hosts)).toBe(false);
    // One URI off the list holds the whole client back.
    expect(
      redirectUrisMatchHosts(['https://claude.ai/cb', 'https://attacker.example/cb'], hosts)
    ).toBe(false);
    // Loopback and private-use schemes can be claimed by any local program.
    expect(redirectUrisMatchHosts(['http://localhost/cb'], ['localhost'])).toBe(false);
    // Also over https, and also when an administrator lists the host.
    for (const uri of [
      'https://localhost/cb',
      'https://app.localhost/cb',
      'https://127.0.0.1:8443/cb',
      'https://[::1]/cb',
      'https://0.0.0.0/cb',
      'https://[::ffff:127.0.0.1]/cb',
      'https://[0:0:0:0:0:ffff:7f00:1]/cb',
      'https://[::]/cb'
    ]) {
      expect(
        redirectUrisMatchHosts(
          [uri],
          [
            'localhost',
            '*.localhost',
            '127.0.0.1',
            '[::1]',
            '::1',
            '0.0.0.0',
            '::ffff:7f00:1',
            '[::ffff:7f00:1]',
            '::',
            '[::]'
          ]
        )
      ).toBe(false);
    }
    expect(redirectUrisMatchHosts(['cursor://callback'], ['callback'])).toBe(false);
    expect(redirectUrisMatchHosts([], hosts)).toBe(false);
    expect(redirectUrisMatchHosts(['https://claude.ai/cb'], [])).toBe(false);
  });

  test('initial state follows the mode and the host list', () => {
    const uris = ['https://claude.ai/api/mcp/auth_callback'];
    expect(initialDcrApprovalState(uris, {})).toBe('auto');
    expect(initialDcrApprovalState(uris, { approvalMode: 'approval' })).toBe('pending');
    expect(
      initialDcrApprovalState(uris, {
        approvalMode: 'approval',
        autoApproveRedirectHosts: ['claude.ai']
      })
    ).toBe('auto');
  });
});

describe('DCR registration with approval', () => {
  test('auto mode (the default) registers an active client, as before', async () => {
    resetState();
    const res = await request(buildApp()).post('/api/oauth/register').send(claudeRegistration);

    expect(res.status).toBe(201);
    expect(stored(res.body.client_id)).toMatchObject({ active: true, approvalState: 'auto' });
  });

  test('approval mode stores a new client inactive and pending, and still answers 201', async () => {
    resetState({ approvalMode: 'approval', autoApproveRedirectHosts: [] });
    const res = await request(buildApp()).post('/api/oauth/register').send(claudeRegistration);

    expect(res.status).toBe(201);
    expect(res.body.client_id).toEqual(expect.any(String));
    expect(stored(res.body.client_id)).toMatchObject({
      active: false,
      approvalState: 'pending',
      consentRequired: true,
      trusted: false
    });
  });

  test('a client whose redirect URIs are all on an auto-approved host is active at once', async () => {
    resetState({ approvalMode: 'approval', autoApproveRedirectHosts: ['claude.ai'] });
    const app = buildApp();

    const claude = await request(app).post('/api/oauth/register').send(claudeRegistration);
    const code = await request(app).post('/api/oauth/register').send(loopbackRegistration);

    expect(stored(claude.body.client_id)).toMatchObject({ active: true, approvalState: 'auto' });
    expect(stored(code.body.client_id)).toMatchObject({ active: false, approvalState: 'pending' });
  });

  test('a pending client that registers again gets the same id, not a second row', async () => {
    resetState({ approvalMode: 'approval', autoApproveRedirectHosts: [] });
    const app = buildApp();

    const first = await request(app).post('/api/oauth/register').send(claudeRegistration);
    const second = await request(app).post('/api/oauth/register').send(claudeRegistration);

    expect(second.body.client_id).toBe(first.body.client_id);
    expect(storedClients()).toHaveLength(1);
    expect(stored(first.body.client_id).approvalState).toBe('pending');
  });

  test('a pending client is let through once the policy no longer asks for approval', async () => {
    resetState({ approvalMode: 'approval', autoApproveRedirectHosts: [] });
    const app = buildApp();
    const first = await request(app).post('/api/oauth/register').send(claudeRegistration);

    state.platform.oauth.dcr.autoApproveRedirectHosts = ['claude.ai'];
    await request(app).post('/api/oauth/register').send(claudeRegistration);

    expect(stored(first.body.client_id)).toMatchObject({
      active: true,
      approvalState: 'approved'
    });
    expect(stored(first.body.client_id).metadata.approvedBy).toBe('dcr');
  });

  test('a client approved and suspended meanwhile is not re-activated by the policy', async () => {
    resetState({ approvalMode: 'approval', autoApproveRedirectHosts: [] });
    const app = buildApp();
    const first = await request(app).post('/api/oauth/register').send(claudeRegistration);
    const clientId = first.body.client_id;
    const file = 'contents/config/oauth-clients.json';

    // An administrator approves, then suspends it, while a repeat registration
    // that read the client as pending is still on its way.
    await updateOAuthClient(clientId, { active: true }, file, 'admin-1');
    await updateOAuthClient(clientId, { active: false }, file, 'admin-1');
    const approved = await approvePendingDcrClientByPolicy(
      clientId,
      { approvalMode: 'auto' },
      file
    );

    expect(approved).toBe(false);
    expect(stored(clientId)).toMatchObject({ active: false, approvalState: 'approved' });
  });

  test('the policy is checked against the redirect URIs as stored', async () => {
    resetState({ approvalMode: 'approval', autoApproveRedirectHosts: [] });
    const first = await request(buildApp()).post('/api/oauth/register').send(claudeRegistration);
    const clientId = first.body.client_id;
    state.store.clients[clientId].redirectUris = ['https://attacker.example/cb'];

    const approved = await approvePendingDcrClientByPolicy(
      clientId,
      { approvalMode: 'approval', autoApproveRedirectHosts: ['claude.ai'] },
      'contents/config/oauth-clients.json'
    );

    expect(approved).toBe(false);
    expect(stored(clientId)).toMatchObject({ active: false, approvalState: 'pending' });
  });

  test('clients registered before the setting existed keep working when approval is switched on', async () => {
    resetState();
    const app = buildApp();
    const first = await request(app).post('/api/oauth/register').send(claudeRegistration);
    delete state.store.clients[first.body.client_id].approvalState;

    state.platform.oauth.dcr.approvalMode = 'approval';
    state.platform.oauth.dcr.autoApproveRedirectHosts = [];
    const again = await request(app).post('/api/oauth/register').send(claudeRegistration);

    expect(again.body.client_id).toBe(first.body.client_id);
    expect(stored(first.body.client_id).active).toBe(true);
  });

  test('pending clients count toward maxClients', async () => {
    resetState({ approvalMode: 'approval', autoApproveRedirectHosts: [], maxClients: 1 });
    const app = buildApp();

    await request(app).post('/api/oauth/register').send(claudeRegistration);
    const second = await request(app).post('/api/oauth/register').send(loopbackRegistration);

    expect(second.status).toBe(400);
    expect(storedClients()).toHaveLength(1);
  });
});

describe('approving a pending client', () => {
  test('activating it records the approval and who gave it', async () => {
    resetState({ approvalMode: 'approval', autoApproveRedirectHosts: [] });
    const res = await request(buildApp()).post('/api/oauth/register').send(claudeRegistration);
    const clientId = res.body.client_id;

    const updated = await updateOAuthClient(
      clientId,
      { active: true },
      'contents/config/oauth-clients.json',
      'admin-1'
    );

    expect(updated.approved).toBe(true);
    expect(updated.clientSecret).toBeUndefined();
    expect(stored(clientId)).toMatchObject({ active: true, approvalState: 'approved' });
    expect(stored(clientId).metadata).toMatchObject({
      dcr: true,
      approvedBy: 'admin-1',
      approvedAt: expect.any(String)
    });
  });

  test('other updates leave a pending client pending', async () => {
    resetState({ approvalMode: 'approval', autoApproveRedirectHosts: [] });
    const res = await request(buildApp()).post('/api/oauth/register').send(claudeRegistration);
    const clientId = res.body.client_id;

    const updated = await updateOAuthClient(
      clientId,
      { allowedGroups: ['users'], approvalState: 'approved' },
      'contents/config/oauth-clients.json',
      'admin-1'
    );

    expect(updated.approved).toBeUndefined();
    expect(stored(clientId)).toMatchObject({ active: false, approvalState: 'pending' });
  });

  test('suspending and re-enabling an approved client is not a second approval', async () => {
    resetState();
    const res = await request(buildApp()).post('/api/oauth/register').send(claudeRegistration);
    const clientId = res.body.client_id;
    const file = 'contents/config/oauth-clients.json';

    await updateOAuthClient(clientId, { active: false }, file, 'admin-1');
    const updated = await updateOAuthClient(clientId, { active: true }, file, 'admin-1');

    expect(updated.approved).toBeUndefined();
    expect(stored(clientId).approvalState).toBe('auto');
  });
});
