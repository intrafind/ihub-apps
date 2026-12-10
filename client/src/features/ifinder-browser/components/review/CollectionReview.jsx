// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import ReviewEntryList from './ReviewEntryList';
import { ReviewChecks, ReviewSubmit } from './ReviewChecks';

/**
 * The review for a smart collection from iFinder (plan S6c; frontend.md
 * F3): the documents go into the collection in iFinder, and that is the only
 * way to add there, so there is no choice of mode and no saved search. The
 * room is the collection's cap (200 documents, `ifinder.maxDocuments`).
 *
 * @param {Object} props
 * @param {{name: string}} props.destination
 * @param {import('../../hooks/useSelection').SelectionEntry[]} props.entries
 * @param {import('../../review/checks').ReviewChecks} props.checks
 * @param {boolean} props.busy
 * @param {(profileId: string|null) => string} props.profileNameOf
 * @param {(pending: number) => import('react').ReactNode} [props.renderUsage]
 * @param {(entries: Object[]) => void} props.onSubmit
 * @param {(documentId: string) => void} props.onRemove
 * @param {(documentIds: string[]) => void} props.onRemoveMany
 * @param {import('react').RefObject<HTMLElement>} [props.fallbackFocusRef]
 * @returns {JSX.Element}
 */
export default function CollectionReview({
  destination,
  entries,
  checks,
  busy,
  profileNameOf,
  renderUsage,
  onSubmit,
  onRemove,
  onRemoveMany,
  fallbackFocusRef
}) {
  const { t } = useTranslation();
  const count = checks.addable.length;
  const duplicateIds = new Set(checks.duplicates.map(entry => entry.documentId));
  return (
    <div className="space-y-4">
      <div className="rounded-md border border-indigo-200 bg-indigo-50/60 px-3 py-2 dark:border-indigo-800 dark:bg-indigo-950/40">
        <p className="text-sm font-medium text-gray-900 dark:text-gray-100">
          {t('ifinderBrowser.review.collectionTitle')}
        </p>
        <p className="text-sm text-gray-700 dark:text-gray-300">
          {t('ifinderBrowser.review.collectionHint', { name: destination.name })}
        </p>
      </div>
      <ReviewChecks
        checks={checks}
        busy={busy}
        onRemoveMany={onRemoveMany}
        renderUsage={renderUsage}
      />
      <ReviewEntryList
        entries={entries}
        profileNameOf={profileNameOf}
        onRemove={busy ? undefined : onRemove}
        dimmedIds={duplicateIds}
        fallbackFocusRef={fallbackFocusRef}
      />
      <ReviewSubmit
        label={t('ifinderBrowser.review.submitCollection', { count })}
        disabled={count === 0 || checks.over > 0}
        busy={busy}
        onClick={() => onSubmit(checks.addable)}
      />
    </div>
  );
}
