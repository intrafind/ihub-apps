// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder theme sync of Admin → UI Customization → Theme & styles (#4233),
 * as helpers for the `IfinderThemeSync` component and the page's save: the
 * calls to the server, and how their results go into the draft `ui.json`.
 *
 * The server owns what a sync writes (`theme.imported` with source
 * `ifinder-sync`, and the status fields of `theme.sync`); the admin owns
 * `theme.sync.enabled`. A result is therefore put into both the saved and the
 * draft configuration, so it does not count as an unsaved change.
 *
 * @module features/admin/utils/ifinderSync
 */

import { makeAdminApiCall } from '../../../api/adminApi';
import { isSyncedTheme } from '../../../../../shared/theme/ifinderThemeSync.js';

/** The fields of `theme.sync` the server writes (services/theme/themeSyncState.js). */
const SERVER_SYNC_FIELDS = ['lastSyncedAt', 'lastAttemptAt', 'lastStatus', 'lastReason'];

/**
 * Reads the sync state: whether an iFinder integration is set up, whether the
 * sync is on, how the last attempt went, and as whom the daily run signs in.
 *
 * @returns {Promise<{ available: boolean, enabled: boolean, lastSyncedAt: string|null,
 *   lastAttemptAt: string|null, lastStatus: string|null, lastReason: string|null,
 *   nextSyncAt: string|null, runAsName: string|null }>}
 */
export async function fetchThemeSyncState() {
  return (await makeAdminApiCall('/admin/ui/theme/ifinder-sync')).data;
}

/**
 * The `theme.sync` the server stored, from the sync state.
 * @param {Object} state - From {@link fetchThemeSyncState}
 * @returns {Object}
 */
function syncOfState(state) {
  const sync = { enabled: state.enabled === true };
  for (const field of SERVER_SYNC_FIELDS) sync[field] = state[field];
  return sync;
}

/**
 * Syncs the theme from iFinder now.
 *
 * A failed sync is a result, not an exception: iFinder could not be asked or
 * sent nothing usable, and the server recorded that in `theme.sync`. Any other
 * error (no integration, no access) is thrown.
 *
 * @returns {Promise<{ ok: true, outcome: string, theme: { imported: Object|null, sync: Object|null },
 *   state: Object, accepted: number, rejected: number }
 *   | { ok: false, status: string, reason: string, state: Object|null,
 *       theme: { sync: Object }|null }>} `theme` is what the server stored, for {@link withServerSync}
 */
export async function syncThemeNow() {
  try {
    const { data } = await makeAdminApiCall('/admin/ui/theme/_sync-from-ifinder', {
      method: 'POST'
    });
    return { ok: true, ...data };
  } catch (error) {
    const problem = error?.response?.data;
    if (problem?.code !== 'THEME_SYNC_FAILED') throw error;
    let state = null;
    try {
      state = await fetchThemeSyncState();
    } catch {
      // The failure is still shown, from the error alone.
    }
    return {
      ok: false,
      status: problem.details?.status || 'failed',
      reason: problem.details?.reason || 'unknown',
      state,
      theme: state ? { sync: syncOfState(state) } : null
    };
  }
}

/**
 * A configuration with what the server stored after a sync: the status fields
 * of `theme.sync`, and a synced `theme.imported`. The configuration's own
 * `theme.sync.enabled` stays, so a draft keeps the admin's unsaved switch.
 *
 * @param {Object|null} config - The saved or the draft `ui.json`
 * @param {{ imported?: Object|null, sync?: Object|null }} server - From the sync or the state
 * @returns {Object|null} a new configuration; `config` is not changed
 * @example
 * withServerSync(draft, { sync: { enabled: true, lastStatus: 'synced', lastSyncedAt: '…' } });
 */
export function withServerSync(config, server) {
  if (!config) return config;
  const theme = { ...(config.theme || {}) };
  if (server?.sync) {
    const sync = { enabled: theme.sync?.enabled ?? server.sync.enabled === true };
    for (const field of SERVER_SYNC_FIELDS) {
      if (server.sync[field] !== undefined && server.sync[field] !== null) {
        sync[field] = server.sync[field];
      }
    }
    theme.sync = sync;
  }
  if (isSyncedTheme({ imported: server?.imported })) theme.imported = server.imported;
  return { ...config, theme };
}

/**
 * The draft configuration with the sync switched on or off.
 *
 * @param {Object} config - The draft `ui.json`
 * @param {boolean} enabled
 * @returns {Object} a new configuration
 */
export function withThemeSyncEnabled(config, enabled) {
  const theme = { ...(config?.theme || {}) };
  theme.sync = { ...(theme.sync || {}), enabled: enabled === true };
  return { ...config, theme };
}

/**
 * Whether a saved configuration asks for a sync on save: the sync is on.
 *
 * @param {Object|null|undefined} config - The saved `ui.json`
 * @returns {boolean}
 */
export function syncsOnSave(config) {
  return config?.theme?.sync?.enabled === true;
}
