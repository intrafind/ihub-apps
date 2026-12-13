// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Worker-local runtime state that has to follow a configuration change.
 *
 * ## Why this is separate from the cache
 *
 * `server/configSync.js` gets every worker's `configCache` back in step, but a
 * few subsystems keep derived state that a cache reload does not touch: the
 * logger's transports and level, the telemetry exporters, the MCP client
 * connections. The admin route that wrote the
 * file fixes those up inline — but only in the process that served the request.
 * On every other worker the JSON now says one thing and the live object still
 * does another, and unlike stale cache data that never converges on its own.
 *
 * Each watcher below re-applies one such subsystem from the freshly reloaded
 * config. They run only on workers that *received* an announcement; the
 * originating worker already did the equivalent work in its route handler. A
 * route that does so calls `markConfigApplied` afterwards so this worker's
 * baseline follows along (the A2A agents route does).
 *
 * ## Only on real changes
 *
 * A watcher declares the config slice it depends on, and re-applies only when
 * that slice's serialisation actually differs from what this worker last
 * applied. Without that, every `platform.json` save — a log level tweak, a UI
 * flag — would tear down and rebuild telemetry exporters on every worker. The
 * baseline is seeded at registration from the already-loaded config, so the
 * first announcement after startup does not spuriously re-apply everything.
 *
 * Watchers must not write config files. They run inside the handler for an
 * announcement, so a write would announce again and the cluster would loop.
 */

import configCache from './configCache.js';
import { registerConfigChangeHook, ALL_ENTRIES } from './configSync.js';
import logger from './utils/logger.js';
import { configureIdentity } from './telemetry/identity.js';

/** @type {Array<{name: string, entries: string[], select: () => *, apply: (value: *) => Promise<void>|void, signature: string}>} */
const watchers = [];

let registered = false;

/**
 * Declare a subsystem that follows a config slice.
 *
 * @param {object} watcher
 * @param {string} watcher.name - For logging.
 * @param {string[]} watcher.entries - Cache keys this subsystem depends on.
 * @param {() => *} watcher.select - The slice to compare, read from configCache.
 * @param {(value: *) => Promise<void>|void} watcher.apply - Re-apply the slice.
 */
function watch({ name, entries, select, apply }) {
  watchers.push({ name, entries, select, apply, signature: signatureOf(select) });
}

function signatureOf(select) {
  try {
    return JSON.stringify(select() ?? null);
  } catch {
    // An unreadable slice compares unequal to everything, so the watcher errs
    // towards re-applying rather than silently going stale.
    return '\u0000unreadable';
  }
}

/**
 * Register the config-change hooks for this worker. Call once, after
 * `configCache.initialize()` — the baselines are read from the loaded config.
 */
export function registerConfigReloadHooks() {
  if (registered) return;
  registered = true;

  const platform = () => configCache.getPlatform() || {};

  watch({
    name: 'logger',
    entries: ['config/platform.json'],
    select: () => platform().logging,
    apply: () => logger.reconfigureLogger()
  });

  watch({
    name: 'telemetry',
    entries: ['config/platform.json'],
    select: () => platform().telemetry,
    apply: async telemetry => {
      const { reloadTelemetryConfig } = await import('./telemetry.js');
      const { default: activityTracker } = await import('./telemetry/ActivityTracker.js');
      reloadTelemetryConfig(telemetry || {});
      activityTracker.configure(telemetry?.activitySummary || {});
    }
  });

  watch({
    name: 'installedIntegrations',
    entries: ['config/integrations.json'],
    select: () => configCache.getIntegrations().data,
    apply: async () => {
      const { invalidate } =
        await import('./services/integrations/protocols/openapi/OpenApiAdapter.js');
      const { invalidate: invalidateNative } =
        await import('./services/integrations/protocols/native/NativeAdapter.js');
      const { syncIntegrationScopeProviders } =
        await import('./services/integrations/integrationTools.js');
      invalidate();
      invalidateNative();
      // Installed MCP and A2A integrations are the MCP and A2A client
      // managers' servers and agents.
      const { initializeMcpFromInstallations } =
        await import('./services/integrations/protocols/mcp/manager.js');
      await initializeMcpFromInstallations();
      const { initializeA2aFromInstallations } =
        await import('./services/integrations/protocols/a2a/manager.js');
      await initializeA2aFromInstallations();
      // The built-in iFinder and iAssistant installations live here too:
      // their services cache the connection, cached search profiles and
      // iAssistants were read under the old base URL, and exchanged tokens
      // were issued for the old audience, scopes or provider.
      const { default: iAssistantService } =
        await import('./services/integrations/iAssistantService.js');
      const { default: iFinderService } = await import('./services/integrations/iFinderService.js');
      const { default: iAssistantProfileResolver } =
        await import('./services/integrations/iAssistantProfileResolver.js');
      const { clearExchangedTokenCache } =
        await import('./services/integrations/iFinderTokenProvider.js');
      iAssistantService.resetConfig();
      iFinderService.resetConfig();
      iAssistantProfileResolver.reset();
      clearExchangedTokenCache();
      await syncIntegrationScopeProviders();
    }
  });

  // initTelemetry set the user id mode from platform.json as read at the start
  // of startup. A telemetry save before this point moved the cache, and so the
  // baseline above, but not the mode, and the watcher only acts on a later
  // change. Set the mode from the baseline, or a switch to `off` made while
  // this worker started would not reach its logs and spans. Without a loaded
  // platform config (the cache failed to start) the mode stays as it was.
  const loadedPlatform = configCache.getPlatform();
  if (loadedPlatform) configureIdentity(loadedPlatform.telemetry || {});

  registerConfigChangeHook(applyConfigReloadHooks);
}

/**
 * Re-apply the runtime state of every watcher whose slice of `entries`
 * changed. Runs on workers that received an announcement, and on the worker
 * that wrote the file when its own write path does not re-initialise the
 * subsystem inline (the installed integrations: `InstalledIntegrationService`
 * calls this after it writes `config/integrations.json`). Without that call
 * the writing worker kept the MCP client manager from before the write, so
 * one request in N (N workers) saw an MCP installation that did not exist yet.
 *
 * @param {{entries: string[]}} change
 * @returns {Promise<void>}
 */
export async function applyConfigReloadHooks({ entries }) {
  const all = entries.includes(ALL_ENTRIES);
  const changed = new Set(entries);

  for (const watcher of watchers) {
    if (!all && !watcher.entries.some(entry => changed.has(entry))) continue;

    const signature = signatureOf(watcher.select);
    if (signature === watcher.signature) continue;
    watcher.signature = signature;

    try {
      await watcher.apply(watcher.select());
      logger.info('Re-applied config-derived runtime state', {
        component: 'ConfigReloadHooks',
        watcher: watcher.name,
        pid: process.pid
      });
    } catch (error) {
      logger.error('Failed to re-apply config-derived runtime state', {
        component: 'ConfigReloadHooks',
        watcher: watcher.name,
        error: error?.message || String(error)
      });
    }
  }
}

/**
 * Record that this worker has already applied the current content of a config
 * entry itself — the admin route that wrote the file re-initialised the
 * subsystem inline. Without this the watcher's baseline stays at the content
 * from before the write, and a later announcement that restores exactly that
 * content (A→B here, B→A on another worker) compares equal and is skipped,
 * leaving this worker on B.
 *
 * Call it after the inline re-apply, with the cache already refreshed.
 *
 * @param {string} entry - Cache key, e.g. `config/a2aAgents.json`
 */
export function markConfigApplied(entry) {
  for (const watcher of watchers) {
    if (watcher.entries.includes(entry)) watcher.signature = signatureOf(watcher.select);
  }
}

/** Test seam: forget watchers and the registration guard. */
export function resetConfigReloadHooksForTests() {
  watchers.length = 0;
  registered = false;
}
