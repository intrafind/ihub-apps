// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../../shared/components/Icon';
import { LINK_BUTTON_CLASS, PRIMARY_BUTTON_CLASS } from '../buttonClasses';

/**
 * One check of the review as a line with an icon and words: status is never
 * colour alone (WCAG 1.4.1).
 *
 * @param {{tone: 'warning'|'info', children: import('react').ReactNode, testId?: string}} props
 * @returns {JSX.Element}
 */
export function CheckLine({ tone, children, testId }) {
  const box =
    tone === 'warning'
      ? 'border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-100'
      : 'border-gray-200 bg-gray-50 text-gray-800 dark:border-gray-600 dark:bg-gray-700/40 dark:text-gray-200';
  return (
    <div
      className={`flex flex-wrap items-start gap-2 rounded-md border px-3 py-2 text-sm ${box}`}
      data-testid={testId}
    >
      <Icon
        name={tone === 'warning' ? 'exclamation-triangle' : 'information-circle'}
        size="sm"
        className="mt-0.5 shrink-0"
        aria-hidden="true"
      />
      {children}
    </div>
  );
}

/**
 * The checks of the review before the add (UX 4.9): too many for the room
 * left (with "Remove last N"), documents the destination holds already (left
 * out), and the sharing notice of a shared project. The room itself is the
 * usage meter of the destination ("14 + 12 of 50").
 *
 * @param {Object} props
 * @param {import('../../review/checks').ReviewChecks} props.checks
 * @param {boolean} props.busy
 * @param {(documentIds: string[]) => void} props.onRemoveMany
 * @param {(pending: number) => import('react').ReactNode} [props.renderUsage]
 * @returns {JSX.Element}
 */
export function ReviewChecks({ checks, busy, onRemoveMany, renderUsage }) {
  const { t } = useTranslation();
  const { addable, duplicates, roomLeft, over, sharingMembers } = checks;
  const usage = renderUsage?.(addable.length);
  return (
    <div className="space-y-2">
      {usage && <div data-testid="ifinder-review-usage">{usage}</div>}
      {over > 0 && (
        <CheckLine tone="warning" testId="ifinder-review-over">
          <span className="flex-1">
            {t('ifinderBrowser.review.over', { room: roomLeft, count: addable.length })}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => onRemoveMany(addable.slice(-over).map(entry => entry.documentId))}
            className={`px-2 py-0.5 ${LINK_BUTTON_CLASS}`}
          >
            {t('ifinderBrowser.review.removeLast', { count: over })}
          </button>
        </CheckLine>
      )}
      {duplicates.length > 0 && (
        <CheckLine tone="info" testId="ifinder-review-duplicates">
          <span>{t('ifinderBrowser.review.duplicates', { count: duplicates.length })}</span>
        </CheckLine>
      )}
      {sharingMembers > 0 && (
        <CheckLine tone="info" testId="ifinder-review-sharing">
          <span>{t('ifinderBrowser.review.sharing', { count: sharingMembers })}</span>
        </CheckLine>
      )}
    </div>
  );
}

/**
 * The review's primary button, in a footer that stays at the bottom of the
 * scrolling step. Disabled while it cannot add: nothing fits, too many for
 * the room (the reason is the visible "Only N more fit" line), or an add runs.
 *
 * @param {Object} props
 * @param {string} props.label - "Add 12 documents", "Add to this collection (12)".
 * @param {boolean} props.disabled
 * @param {boolean} props.busy
 * @param {() => void} props.onClick
 * @returns {JSX.Element}
 */
export function ReviewSubmit({ label, disabled, busy, onClick }) {
  return (
    <div className="sticky bottom-0 -mx-4 mt-4 flex justify-end border-t border-gray-200 bg-white px-4 py-3 dark:border-gray-700 dark:bg-gray-800">
      <button
        type="button"
        onClick={onClick}
        disabled={disabled || busy}
        aria-busy={busy || undefined}
        className={`inline-flex items-center gap-2 px-4 py-2 ${PRIMARY_BUTTON_CLASS}`}
      >
        {busy && <Icon name="arrow-path" size="sm" className="animate-spin" aria-hidden="true" />}
        {label}
      </button>
    </div>
  );
}
