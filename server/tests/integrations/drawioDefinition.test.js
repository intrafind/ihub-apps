// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The built-in draw.io definition (`mcp/drawio`): the server URL is a setting
 * with the public server as its default, and a self-hosted server can take a
 * bearer token. An installation of 1.0.0 keeps exactly the connection it had.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateIntegrationDefinition } from '../../validators/integrationDefinitionSchema.js';
import { effectiveValues } from '../../services/integrations/definitions/installedValues.js';
import { serverConfigFor } from '../../services/integrations/protocols/mcp/serverConfig.js';
import { planMigration } from '../../services/integrations/definitions/migrationPlanner.js';

const definitionsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'defaults',
  'integration-definitions'
);

function drawioDefinition() {
  const file = path.join(definitionsDir, 'mcp__drawio', 'integration.json');
  const result = validateIntegrationDefinition(JSON.parse(fs.readFileSync(file, 'utf8')));
  assert.equal(result.success, true, JSON.stringify(result.errors));
  return result.data;
}

/** The installation `server/defaults/config/integrations.json` ships. */
function shippedInstallation() {
  const file = path.resolve(definitionsDir, '..', 'config', 'integrations.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  return config.installed.find(entry => entry.id === 'drawio');
}

function configOf(instance) {
  const definition = drawioDefinition();
  const result = serverConfigFor({
    definition,
    instance,
    values: effectiveValues(definition, instance)
  });
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  return result.config;
}

describe('mcp/drawio definition', () => {
  it('keeps the public server and no sign-in for an installation without values', () => {
    const config = configOf({ ...shippedInstallation(), enabled: true });
    assert.equal(config.transport.type, 'streamableHttp');
    assert.equal(config.transport.url, 'https://mcp.draw.io/mcp');
    assert.equal(config.transport.headers, undefined);
    assert.deepEqual(config.auth, { type: 'none' });
    assert.equal(config.timeoutMs, 60000);
    assert.equal(config.apps.enabled, true);
  });

  it('connects to a self-hosted server with a bearer token', () => {
    const config = configOf({
      id: 'drawio',
      definition: 'mcp/drawio',
      definitionVersion: '1.1.0',
      enabled: true,
      values: { url: 'https://drawio-mcp.example.internal/mcp' },
      auth: { mode: 'service-account', credentialRef: 'integration-drawio-secret' }
    });
    assert.equal(config.transport.url, 'https://drawio-mcp.example.internal/mcp');
    assert.deepEqual(config.auth, { type: 'bearer', tokenRef: 'integration-drawio-secret' });
  });

  it('uses the URL exactly as entered', () => {
    const config = configOf({
      id: 'drawio',
      definition: 'mcp/drawio',
      enabled: true,
      values: { url: 'http://drawio-mcp:3001/mcp/' },
      auth: { mode: 'none' }
    });
    assert.equal(config.transport.url, 'http://drawio-mcp:3001/mcp/');
  });

  it('moves an installation from 1.0.0 to 1.1.0 without changing it', () => {
    const definition = drawioDefinition();
    const instance = shippedInstallation();
    const plan = planMigration({ instance, definition, from: '1.0.0' });
    assert.equal(plan.ok, true, JSON.stringify(plan.collisions));
    assert.equal(plan.to, '1.1.0');
    assert.deepEqual(plan.steps, []);
    assert.deepEqual(plan.instance.values, instance.values);
  });
});
