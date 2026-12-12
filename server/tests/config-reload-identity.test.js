// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { describe, it, expect, jest, beforeEach } from '@jest/globals';

/**
 * A worker sets the user id mode from platform.json early in startup and takes
 * the reload hooks' baseline from the config cache later. A telemetry save in
 * between must not leave the worker on the old mode: the baseline already holds
 * the new one, so no later announcement would apply it.
 */

const cache = { platform: {} };

jest.unstable_mockModule('../configSync.js', () => ({
  ALL_ENTRIES: '*',
  registerConfigChangeHook: () => {}
}));
jest.unstable_mockModule('../configCache.js', () => ({
  default: {
    getPlatform: () => cache.platform,
    getIntegrations: () => ({ data: null })
  }
}));

const { registerConfigReloadHooks, resetConfigReloadHooksForTests } =
  await import('../configReloadHooks.js');
const { configureIdentity, getUserIdMode } = await import('../telemetry/identity.js');

beforeEach(() => {
  resetConfigReloadHooksForTests();
  configureIdentity({ spans: { userIdMode: 'clear' } });
});

describe('registerConfigReloadHooks and the user id mode', () => {
  it('takes the mode a save made during startup set (clear → off)', () => {
    cache.platform = { telemetry: { spans: { userIdMode: 'off' } } };

    registerConfigReloadHooks();

    expect(getUserIdMode()).toBe('off');
  });

  it('uses the default mode when platform.json has no telemetry block', () => {
    cache.platform = {};

    registerConfigReloadHooks();

    expect(getUserIdMode()).toBe('pseudonymised');
  });

  it('keeps the mode when the cache holds no platform config', () => {
    cache.platform = null;

    registerConfigReloadHooks();

    expect(getUserIdMode()).toBe('clear');
  });
});
