// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which parts of `ui.json` the iFinder theme sync (#4233) owns, so a UI
 * Customization form and the sync never overwrite each other.
 *
 * The admin owns `theme.sync.enabled`. The server owns everything else the
 * sync writes:
 *
 * - `theme.sync.lastSyncedAt`, `lastAttemptAt`, `lastStatus`, `lastReason`;
 * - `theme.imported` while its `source` is `ifinder-sync`.
 *
 * Like the `pages` registry, these are left out of the configuration's
 * revision (`uiRevisionOf` in server/routes/admin/ui.js), so a sync — the
 * daily one included — does not make an open form's save fail with 412, and a
 * full save keeps what the server stored instead of what the form loaded.
 *
 * @module services/theme/themeSyncState
 */

import { isSyncedTheme } from '../../../shared/theme/ifinderThemeSync.js';

/** The fields of `theme.sync` only the server writes. */
export const SERVER_OWNED_SYNC_FIELDS = Object.freeze([
  'lastSyncedAt',
  'lastAttemptAt',
  'lastStatus',
  'lastReason'
]);

/**
 * `ui.json` without the parts the sync owns, for the revision.
 *
 * @param {Object} ui - A stored `ui.json` (a plain object)
 * @returns {Object} a shallow copy; `ui` is not changed
 * @example
 * withoutServerOwnedSync({ theme: { sync: { enabled: true, lastStatus: 'synced' } } });
 * // { theme: { sync: { enabled: true } } }
 */
export function withoutServerOwnedSync(ui) {
  const theme = ui?.theme;
  if (!theme || typeof theme !== 'object') return ui;
  const hasSync = theme.sync && typeof theme.sync === 'object';
  if (!hasSync && !isSyncedTheme(theme)) return ui;
  const nextTheme = { ...theme };
  if (hasSync) {
    const sync = { ...theme.sync };
    for (const field of SERVER_OWNED_SYNC_FIELDS) delete sync[field];
    nextTheme.sync = sync;
  }
  if (isSyncedTheme(theme)) delete nextTheme.imported;
  return { ...ui, theme: nextTheme };
}

/**
 * The configuration a full UI save stores, with the parts the sync owns taken
 * from the stored file:
 *
 * - `theme.sync`: `enabled` from the form, the status fields from the file;
 * - `theme.imported`:
 *   - `null` removes the stored import, synced or from a file ("Remove synced
 *     colours", "Remove import"); the key is not stored;
 *   - missing keeps a stored synced import. A form that loaded before a sync
 *     has none, and the synced import is not part of the revision, so reading
 *     "missing" as "removed" would let a stale form delete it unnoticed;
 *   - a synced import the form sends is replaced by the stored one (or dropped
 *     when the file has none);
 *   - a file import the form sends is taken as sent. A file import is part of
 *     the revision, so a stale form is refused with 412 before this runs.
 *
 * @param {Object} next - The configuration the form sent (already copied)
 * @param {Object|null} current - The stored `ui.json`
 * @returns {Object} `next`, changed in place
 */
export function keepServerOwnedSync(next, current) {
  const theme = next?.theme;
  if (!theme || typeof theme !== 'object') return next;
  const storedTheme = current?.theme && typeof current.theme === 'object' ? current.theme : {};

  if (theme.sync !== undefined || storedTheme.sync) {
    const stored = storedTheme.sync && typeof storedTheme.sync === 'object' ? storedTheme.sync : {};
    const sync = { enabled: theme.sync?.enabled === true };
    for (const field of SERVER_OWNED_SYNC_FIELDS) {
      if (stored[field] !== undefined) sync[field] = stored[field];
    }
    next.theme = { ...theme, sync };
  }

  const sentImported = next.theme.imported;
  if (sentImported === null) {
    const nextTheme = { ...next.theme };
    delete nextTheme.imported;
    next.theme = nextTheme;
  } else if (sentImported === undefined || isSyncedTheme(next.theme)) {
    const nextTheme = { ...next.theme };
    if (isSyncedTheme(storedTheme)) nextTheme.imported = storedTheme.imported;
    else delete nextTheme.imported;
    next.theme = nextTheme;
  }
  return next;
}
