// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import test from 'node:test';
import assert from 'node:assert/strict';
import { rawServerConfigFor } from '../../services/integrations/protocols/mcp/serverConfig.js';
import { validateInstalledIntegration } from '../../validators/integrationsConfigSchema.js';
import { InstalledIntegrationService } from '../../services/integrations/InstalledIntegrationService.js';
import { appsEnabledFor, buildClientCapabilities } from '../../services/mcp/mcpApps.js';

/**
 * Whether an MCP server's interactive views (MCP Apps) render in the chat:
 * the admin's switch on the installation, else the definition, else the
 * generic definition's install field, else on.
 */

const definition = (protocol = {}) => ({
  id: 'mcp/github',
  name: 'GitHub',
  protocol: {
    type: 'mcp',
    transport: { type: 'streamableHttp', url: 'https://api.example.com/mcp/' },
    ...protocol
  },
  auth: { modes: ['none'] }
});
const instance = (extra = {}) => ({
  id: 'github',
  definition: 'mcp/github',
  auth: { mode: 'none' },
  ...extra
});

test('the installation switch wins over the definition, which wins over the install field', () => {
  const enabled = ({ protocol, inst, values = {} }) =>
    rawServerConfigFor({ definition: definition(protocol), instance: instance(inst), values }).apps
      .enabled;
  assert.equal(enabled({}), true);
  assert.equal(enabled({ protocol: { apps: { enabled: false } } }), false);
  assert.equal(enabled({ values: { appsEnabled: false } }), false);
  assert.equal(
    enabled({ protocol: { apps: { enabled: true } }, inst: { apps: { enabled: false } } }),
    false
  );
  assert.equal(
    enabled({ protocol: { apps: { enabled: false } }, inst: { apps: { enabled: true } } }),
    true
  );
});

test('switched off, iHub does not offer the views extension when it connects', () => {
  const config = rawServerConfigFor({
    definition: definition({ apps: { enabled: true } }),
    instance: instance({ apps: { enabled: false } }),
    values: {}
  });
  assert.equal(appsEnabledFor(config), false);
  assert.equal(buildClientCapabilities(appsEnabledFor(config)).extensions, undefined);
});

test('the installation accepts the switch and nothing else under it', () => {
  const base = { id: 'github', definition: 'mcp/github' };
  assert.equal(validateInstalledIntegration({ ...base, apps: { enabled: false } }).success, true);
  assert.equal(
    validateInstalledIntegration({ ...base, apps: { enabled: false, url: 'x' } }).success,
    false
  );
});

test('a save that does not name the switch keeps it; null returns to the default', async () => {
  const entry = { definition: { ...definition(), install: [], actions: [] } };
  const service = new InstalledIntegrationService({
    registry: { list: () => [entry], get: () => entry, ensureLoaded: async () => {} }
  });
  const existing = { ...instance(), apps: { enabled: false } };
  const base = { id: 'github', definition: 'mcp/github', enabled: true, values: {} };
  const kept = await service._prepare(base, { existing });
  assert.deepEqual(kept.instance.apps, { enabled: false });
  const changed = await service._prepare({ ...base, apps: { enabled: true } }, { existing });
  assert.deepEqual(changed.instance.apps, { enabled: true });
  const cleared = await service._prepare({ ...base, apps: null }, { existing });
  assert.equal(cleared.instance.apps, undefined);
});
