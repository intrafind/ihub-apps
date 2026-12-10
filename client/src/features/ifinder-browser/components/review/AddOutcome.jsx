// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../../shared/components/Icon';
import FileTypeTile from '../FileTypeTile';
import { LINK_BUTTON_CLASS, PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from '../buttonClasses';
import { displayTitleOf } from '../../format';
import { REASON_KEYS } from '../../review/outcome';

/**
 * A bulk add that added only some documents (UX 4.11, mockup W5): "9 of 12
 * added. 3 could not be added." in an alert box, each failed document with
 * its reason in plain words, and the actions "Retry failed (3)", "Remove
 * failed from selection" and "Done".
 *
 * The summary heading takes focus when the outcome appears or changes
 * (frontend.md 1.9), so a screen reader reads it at once and the user starts
 * there. It is not a live region of its own: frontend.md 1.10 proposed a local
 * `role="alert"`, but the repository has one live region (K15, guarded by
 * `live-region-ratchet.test.jsx` and the feature's security scan), and moving
 * focus to the summary already makes it heard, once.
 *
 * @param {Object} props
 * @param {import('../../review/outcome').AddOutcome} props.outcome
 * @param {import('../../hooks/useSelection').SelectionEntry[]} props.entries - The selection
 *   now (the failed documents are still in it); names the failed rows.
 * @param {boolean} props.busy - A retry runs.
 * @param {() => void} props.onRetryFailed
 * @param {() => void} props.onRemoveFailed
 * @param {() => void} props.onDone
 * @returns {JSX.Element}
 */
export default function AddOutcome({
  outcome,
  entries,
  busy,
  onRetryFailed,
  onRemoveFailed,
  onDone
}) {
  const { t } = useTranslation();
  const headingRef = useRef(null);
  const byId = new Map(entries.map(entry => [entry.documentId, entry]));
  const failedCount = outcome.failed.length;

  useEffect(() => {
    headingRef.current?.focus();
  }, [outcome]);

  return (
    <div className="space-y-3" data-testid="ifinder-add-outcome">
      <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 dark:border-amber-800 dark:bg-amber-900/20">
        <Icon
          name="exclamation-triangle"
          size="sm"
          className="mt-0.5 shrink-0 text-amber-700 dark:text-amber-300"
          aria-hidden="true"
        />
        <h3
          ref={headingRef}
          tabIndex={-1}
          className="text-sm font-semibold text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-gray-100"
        >
          {t('ifinderBrowser.outcome.partial', {
            added: outcome.succeeded.length,
            total: outcome.total,
            failed: failedCount
          })}
        </h3>
      </div>
      <ul className="divide-y divide-gray-200 rounded-md border border-gray-200 dark:divide-gray-700 dark:border-gray-700">
        {outcome.failed.map(({ documentId, reason }) => {
          const entry = byId.get(documentId);
          return (
            <li key={documentId} className="flex items-start gap-2 px-3 py-2">
              <Icon
                name="x-circle"
                size="sm"
                className="mt-0.5 shrink-0 text-red-700 dark:text-red-300"
                aria-hidden="true"
              />
              <FileTypeTile fileType={entry?.fileType ?? 'other'} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-gray-900 dark:text-gray-100">
                  {displayTitleOf(entry, t)}
                </p>
                <p className="text-xs text-red-700 dark:text-red-300">
                  {t(REASON_KEYS[reason] ?? REASON_KEYS.other)}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onRetryFailed}
          disabled={busy || failedCount === 0}
          className={`inline-flex items-center gap-1 px-4 py-2 ${PRIMARY_BUTTON_CLASS}`}
        >
          {busy && <Icon name="arrow-path" size="sm" className="animate-spin" aria-hidden="true" />}
          {t('ifinderBrowser.outcome.retry', { count: failedCount })}
        </button>
        <button
          type="button"
          onClick={onRemoveFailed}
          disabled={busy}
          className={`px-3 py-2 ${SECONDARY_BUTTON_CLASS}`}
        >
          {t('ifinderBrowser.outcome.removeFailed')}
        </button>
        <button
          type="button"
          onClick={onDone}
          disabled={busy}
          className={`px-2 py-2 ${LINK_BUTTON_CLASS}`}
        >
          {t('ifinderBrowser.outcome.done')}
        </button>
      </div>
    </div>
  );
}
