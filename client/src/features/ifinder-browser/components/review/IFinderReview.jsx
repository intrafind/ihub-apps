// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../../shared/components/Icon';
import useOverlayStack from '../../../../shared/hooks/useOverlayStack';
import IFinderStateNotice from '../IFinderStateNotice';
import { LINK_BUTTON_CLASS } from '../buttonClasses';
import { noticeKindOf } from '../../errorStates';
import { reviewChecksOf } from '../../review/checks';
import AddOutcome from './AddOutcome';
import CollectionReview from './CollectionReview';
import DocumentsReview from './DocumentsReview';

/**
 * The review step of the iFinder browser (plan S6c; UX 4.9–4.11; frontend.md
 * 1.14): what is selected, grouped by profile, the checks (room, documents
 * the destination holds already, the sharing notice) and the add. A smart
 * collection gets `CollectionReview` ("Add to this collection" only); every
 * other destination `DocumentsReview`, with "Keep this search instead" when the
 * destination keeps searches (`onKeepSearchInstead`): the browser then shows
 * the search review (`SearchReview`, S7) in this step's place.
 *
 * After an add that added only some documents the step shows `AddOutcome`
 * instead; after one that failed as a whole, the failure with "Try again"
 * above the list, or above the outcome when it was "Retry failed" that failed
 * (its "Try again" sends the same documents once more and merges the answer).
 *
 * Focus: the heading when the step opens (frontend.md 1.9), or the outcome's
 * heading when it opens with one (a fast add that only partly succeeded); Escape and "Back
 * to search" return to the results (the caller then focuses "Review and add").
 * While an add runs, Escape does nothing: the overlay stack holds it, so the
 * dialog below does not close either.
 *
 * @param {Object} props
 * @param {Object} props.destination - See `destinations/projectDestination.js`.
 * @param {import('../../hooks/useSelection').SelectionEntry[]} props.entries
 * @param {(profileId: string|null) => string} props.profileNameOf
 * @param {{busy: boolean, outcome: Object|null, error: Object|null}} props.adding - From
 *   `useDestinationAdd`.
 * @param {(pending: number) => import('react').ReactNode} [props.renderUsage]
 * @param {() => void} props.onBack
 * @param {(entries: Object[]) => void} props.onSubmit - Adds the entries that fit (the
 *   documents the destination holds already have left the selection by then, `onRemoveMany`).
 * @param {() => void} props.onRetry - "Try again" after a whole-batch failure.
 * @param {(documentId: string) => void} props.onRemove
 * @param {(documentIds: string[]) => void} props.onRemoveMany
 * @param {() => void} props.onRetryFailed
 * @param {() => void} props.onRemoveFailed
 * @param {() => void} props.onDone
 * @param {() => void} [props.onKeepSearchInstead] - "Keep this search instead" (S7).
 * @returns {JSX.Element}
 */
export default function IFinderReview({
  destination,
  entries,
  profileNameOf,
  adding,
  renderUsage,
  onBack,
  onSubmit,
  onRetry,
  onRemove,
  onRemoveMany,
  onRetryFailed,
  onRemoveFailed,
  onDone,
  onKeepSearchInstead
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const headingRef = useRef(null);
  const { busy, outcome, error } = adding;
  useOverlayStack(true, busy ? null : onBack);

  // A fast add that only partly succeeded opens the step with the outcome,
  // whose own heading takes focus (it mounts first); the step's heading must
  // not take it back.
  const openedWithOutcomeRef = useRef(Boolean(outcome));
  useEffect(() => {
    if (!openedWithOutcomeRef.current) headingRef.current?.focus();
  }, []);

  const checks = reviewChecksOf(entries, destination);
  const collection = destination.kind === 'collection';
  const profiles = [...new Set(entries.map(entry => entry.profile ?? null))];
  const errorKind = noticeKindOf(error);

  // The documents the destination holds already are not sent, and they leave
  // the selection with the add: after a partial add and "Done" they would
  // otherwise stay selected, dimmed, for nothing.
  const submit = toAdd => {
    if (checks.duplicates.length > 0) {
      onRemoveMany(checks.duplicates.map(entry => entry.documentId));
    }
    onSubmit(toAdd);
  };

  const body = collection ? (
    <CollectionReview
      destination={destination}
      entries={entries}
      checks={checks}
      busy={busy}
      profileNameOf={profileNameOf}
      renderUsage={renderUsage}
      onSubmit={submit}
      onRemove={onRemove}
      onRemoveMany={onRemoveMany}
      fallbackFocusRef={headingRef}
    />
  ) : (
    <DocumentsReview
      entries={entries}
      checks={checks}
      busy={busy}
      profileNameOf={profileNameOf}
      renderUsage={renderUsage}
      onSubmit={submit}
      onRemove={onRemove}
      onRemoveMany={onRemoveMany}
      onKeepSearchInstead={busy ? undefined : onKeepSearchInstead}
      fallbackFocusRef={headingRef}
    />
  );

  return (
    <section
      aria-labelledby={headingId}
      className="flex min-h-0 flex-1 flex-col"
      data-testid="ifinder-review"
    >
      <div className="flex flex-wrap items-center gap-3 border-b border-gray-200 px-4 py-3 dark:border-gray-700">
        <button
          type="button"
          onClick={onBack}
          disabled={busy}
          className={`inline-flex items-center gap-1 px-2 py-1 ${LINK_BUTTON_CLASS}`}
        >
          <Icon name="arrow-left" size="sm" aria-hidden="true" />
          {t('ifinderBrowser.review.backToSearch')}
        </button>
        <div className="min-w-0">
          <h3
            id={headingId}
            ref={headingRef}
            tabIndex={-1}
            className="text-base font-semibold text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-gray-100"
          >
            {t('ifinderBrowser.review.heading', { count: entries.length })}
          </h3>
          {profiles.length > 1 && (
            <p className="text-sm text-gray-600 dark:text-gray-400">
              {t('ifinderBrowser.review.fromProfiles', {
                count: profiles.length,
                list: profiles.map(profileNameOf).join(', ')
              })}
            </p>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {errorKind && (
          <div className="mb-3">
            <IFinderStateNotice
              key={error?.code ?? error?.status ?? 'error'}
              kind={errorKind}
              error={error}
              selectionCount={entries.length}
              onRetry={onRetry}
            />
          </div>
        )}
        {outcome ? (
          <AddOutcome
            outcome={outcome}
            entries={entries}
            busy={busy}
            onRetryFailed={onRetryFailed}
            onRemoveFailed={onRemoveFailed}
            onDone={onDone}
          />
        ) : (
          body
        )}
      </div>
    </section>
  );
}
