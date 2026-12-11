// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useState } from 'react';
import { ArrowPathIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { isSyncedTheme } from '../../../../../shared/theme/ifinderThemeSync.js';
import { withoutImportedTheme } from '../utils/ifinderImport';
import { fetchThemeSyncState, syncThemeNow, withThemeSyncEnabled } from '../utils/ifinderSync';

/** English fallbacks of the reasons a sync failed (`…ifinderSync.reason.<code>`). */
const REASON_FALLBACKS = {
  not_configured: 'No iFinder integration is set up.',
  no_identity:
    'Nobody to sign in to iFinder as. Click "Sync now" once, so the daily sync signs in as you.',
  auth_unavailable:
    'iHub could not sign in to iFinder. Check the iFinder integration under Integrations.',
  unauthorized: 'iFinder did not accept the sign-in (401).',
  forbidden: 'iFinder refused access (403).',
  not_found: 'iFinder has no colour address. The sync needs iFinder 6.10 or later.',
  http_error: 'iFinder answered with an error.',
  timeout: 'iFinder did not answer in time.',
  tls: "iFinder's certificate was not accepted. Check the SSL settings.",
  unreachable: 'iFinder could not be reached.',
  too_large: 'iFinder sent more data than allowed.',
  not_json: 'iFinder sent something that is not colour values.',
  wrong_version: 'iFinder sent colour values in a version iHub does not know.',
  no_tokens: 'iFinder sent no colour value iHub can use.',
  too_many: 'iFinder sent more than 64 values. iHub takes none of them.',
  unknown: 'The sync failed.'
};

/** Shown date of an ISO time, or a dash. */
const formatDate = value => (value ? new Date(value).toLocaleString() : '–');

/**
 * "Sync from iFinder" in Admin → UI Customization → Theme & styles (#4233),
 * next to the iFinder theme import.
 *
 * The switch puts `theme.sync.enabled` into the draft; the page's Save stores
 * it and, while it is on, syncs right after the save. iHub also syncs once a
 * day. **Sync now** syncs at once. The box shows when iHub last synced, how the
 * last attempt went, and as whom the daily sync signs in to iFinder.
 *
 * Shown only while an iFinder integration is set up (the server says so in
 * `available`).
 *
 * @param {Object} props
 * @param {Object} props.config - The draft `ui.json`
 * @param {(config: Object) => void} props.onUpdate - Replaces the draft
 * @param {(server: { imported?: Object|null, sync?: Object|null }) => void} [props.onServerSync]
 *   - Puts what the server stored after a sync into the saved and the draft configuration
 * @param {boolean} [props.savedEnabled] - `theme.sync.enabled` of the saved configuration. The
 *   switch hint compares the draft with it, since the state read from the server is not read
 *   again after every save. Without it, the state's `enabled` is used.
 * @param {Function} props.t - i18n translate
 * @returns {JSX.Element|null}
 */
export default function IfinderThemeSync({ config, onUpdate, onServerSync, savedEnabled, t }) {
  const baseId = useId();
  const announce = useAnnounce();
  const prefix = 'admin.ui.styles.ifinderSync';
  const [state, setState] = useState(null);
  const [running, setRunning] = useState(false);
  const [actionError, setActionError] = useState(null);

  const loadState = useCallback(async () => {
    try {
      setState(await fetchThemeSyncState());
    } catch {
      // Switched off or not allowed: the section stays hidden.
      setState(null);
    }
  }, []);

  // Read on mount, and again when a save switched the sync on or off: a save
  // with the sync off forgets the admin the daily sync signs in as.
  useEffect(() => {
    loadState();
  }, [loadState, savedEnabled]);

  // A sync after the page's Save changes `theme.sync`: read the state again,
  // so the name of the admin the daily sync signs in as stays current.
  const lastAttemptAt = config.theme?.sync?.lastAttemptAt;
  useEffect(() => {
    if (lastAttemptAt) loadState();
  }, [lastAttemptAt, loadState]);

  if (!state?.available) return null;

  const sync = config.theme?.sync || {};
  const enabled = sync.enabled === true;
  const storedEnabled = typeof savedEnabled === 'boolean' ? savedEnabled : state.enabled === true;
  const synced = isSyncedTheme(config.theme) ? config.theme.imported : null;
  const syncedCount = Object.keys(synced?.tokens || {}).length;
  const failed = sync.lastStatus === 'failed' || sync.lastStatus === 'invalid';
  const reasonText = code =>
    t(`${prefix}.reason.${code}`, REASON_FALLBACKS[code] || REASON_FALLBACKS.unknown);

  const runNow = async () => {
    setRunning(true);
    setActionError(null);
    try {
      const result = await syncThemeNow();
      if (result.ok) {
        onServerSync?.(result.theme);
        setState(result.state);
        announce(
          result.outcome === 'synced'
            ? t(`${prefix}.announceSynced`, 'Synced {{count}} values from iFinder.', {
                count: result.accepted
              })
            : t(`${prefix}.announceUnchanged`, 'Your iFinder colours have not changed.')
        );
      } else {
        if (result.theme) onServerSync?.(result.theme);
        if (result.state) setState(result.state);
        const message = reasonText(result.reason);
        setActionError(message);
        announce(message);
      }
    } catch (error) {
      const code = error?.response?.data?.code;
      const message = code
        ? t(`apiErrors.${code}`, error.response.data.detail || REASON_FALLBACKS.unknown)
        : reasonText('unknown');
      setActionError(message);
      announce(message);
    } finally {
      setRunning(false);
    }
  };

  return (
    <section
      aria-labelledby={`${baseId}-title`}
      className="border-t border-admin-border dark:border-admin-border-dark pt-6"
      data-testid="ifinder-theme-sync"
    >
      <h4
        id={`${baseId}-title`}
        className="text-md font-medium text-admin-fg dark:text-admin-fg-dark mb-2"
      >
        {t(`${prefix}.title`, 'Sync from iFinder')}
      </h4>
      <p className="text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark mb-4">
        {t(
          `${prefix}.description`,
          'Take your colours from your iFinder, and keep them current. iHub fetches them when you save with the sync on, and once a day. They replace an imported theme file. Needs iFinder 6.10 or later.'
        )}
      </p>

      <div className="flex items-start gap-3 mb-4">
        <input
          id={`${baseId}-enabled`}
          type="checkbox"
          checked={enabled}
          onChange={event => onUpdate(withThemeSyncEnabled(config, event.target.checked))}
          className="mt-0.5 h-4 w-4 rounded border border-admin-control-border dark:border-admin-control-border-dark text-admin-accent focus:ring-focus"
          aria-describedby={`${baseId}-switch-hint`}
          data-testid="ifinder-sync-enabled"
        />
        <div>
          <label
            htmlFor={`${baseId}-enabled`}
            className="block text-sm font-medium text-admin-fg dark:text-admin-fg-dark cursor-pointer"
          >
            {t(`${prefix}.enable`, 'Sync colours from iFinder')}
          </label>
          <p
            id={`${baseId}-switch-hint`}
            className="text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark"
          >
            {enabled !== storedEnabled
              ? t(
                  `${prefix}.saveHint`,
                  'Save to apply. With the sync on, iHub syncs right after saving.'
                )
              : t(`${prefix}.enableHint`, 'iHub signs in to iFinder as the admin who last synced.')}
          </p>
        </div>
      </div>

      {(sync.lastStatus || syncedCount > 0) && (
        <div
          className="mb-4 space-y-2 rounded-md border border-admin-border dark:border-admin-border-dark bg-admin-inset dark:bg-admin-inset-dark p-3 text-sm text-admin-fg-body dark:text-admin-fg-body-dark"
          data-testid="ifinder-sync-status"
        >
          {sync.lastSyncedAt && (
            <p className="font-medium">
              {t(`${prefix}.syncedAt`, 'Synced from iFinder on {{date}}.', {
                date: formatDate(sync.lastSyncedAt)
              })}{' '}
              {syncedCount > 0 &&
                t(`${prefix}.syncedCount`, '{{count}} values in use.', { count: syncedCount })}
            </p>
          )}
          {failed && (
            <p className="flex items-start gap-2">
              <ExclamationTriangleIcon
                className="h-5 w-5 flex-none text-warning"
                aria-hidden="true"
              />
              <span>
                {t(`${prefix}.lastFailed`, 'The last sync on {{date}} did not work: {{reason}}', {
                  date: formatDate(sync.lastAttemptAt),
                  reason: reasonText(sync.lastReason || 'unknown')
                })}{' '}
                {syncedCount > 0 &&
                  t(`${prefix}.keptValues`, 'iHub keeps the colours of the last sync.')}
              </span>
            </p>
          )}
          {enabled && storedEnabled && state.enabled && state.runAsName && (
            <p className="text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
              {t(`${prefix}.runAs`, 'The daily sync signs in to iFinder as {{name}}.', {
                name: state.runAsName
              })}
            </p>
          )}
        </div>
      )}

      {actionError && (
        <p className="mb-3 text-sm text-danger" data-testid="ifinder-sync-error">
          {actionError}
        </p>
      )}

      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={runNow}
          disabled={running}
          className="inline-flex items-center gap-2 px-3 py-2 bg-admin-accent text-on-primary text-sm rounded-md hover:bg-admin-accent-hover focus:outline-hidden focus:ring-2 focus:ring-focus disabled:opacity-60"
          data-testid="ifinder-sync-now"
        >
          <ArrowPathIcon
            className={`h-4 w-4 ${running ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          {running ? t(`${prefix}.running`, 'Syncing…') : t(`${prefix}.now`, 'Sync now')}
        </button>
        {syncedCount > 0 && !enabled && (
          <button
            type="button"
            onClick={() => onUpdate(withoutImportedTheme(config))}
            data-testid="ifinder-sync-remove"
            className="px-3 py-2 border border-admin-control-border dark:border-admin-control-border-dark rounded-md text-sm text-admin-fg-body dark:text-admin-fg-body-dark hover:bg-admin-hover-strong dark:hover:bg-admin-hover-strong-dark"
          >
            {t(`${prefix}.remove`, 'Remove synced colours')}
          </button>
        )}
      </div>
    </section>
  );
}
