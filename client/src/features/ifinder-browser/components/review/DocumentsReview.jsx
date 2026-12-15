// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useBrowserTranslation } from '../../wording';
import { REVIEW_SEARCH_CHOICE } from '../../config';
import { LINK_BUTTON_CLASS } from '../buttonClasses';
import { PRIMARY_NOTE_CLASS } from '../toneClasses';
import ReviewEntryList from './ReviewEntryList';
import { ReviewChecks, ReviewSubmit } from './ReviewChecks';

/**
 * The review of a selection that goes into a project as linked documents
 * (UX 4.9, mode "These documents"; mockup W3): the documents as the one card
 * the project keeps, the checks, the list grouped by profile, and "Add 12
 * documents".
 *
 * "Keep this search instead" (O2: a link in release 1, `REVIEW_SEARCH_CHOICE`)
 * is shown when the caller passes `onKeepSearchInstead`: the destination keeps
 * searches and a search is on screen. It opens the search review (S7).
 *
 * @param {Object} props
 * @param {import('../../hooks/useSelection').SelectionEntry[]} props.entries
 * @param {import('../../review/checks').ReviewChecks} props.checks
 * @param {boolean} props.busy
 * @param {(profileId: string|null) => string} props.profileNameOf
 * @param {(pending: number) => import('react').ReactNode} [props.renderUsage]
 * @param {(entries: Object[]) => void} props.onSubmit
 * @param {(documentId: string) => void} props.onRemove
 * @param {(documentIds: string[]) => void} props.onRemoveMany
 * @param {() => void} [props.onKeepSearchInstead] - Opens the search review (S7).
 * @param {import('react').RefObject<HTMLElement>} [props.fallbackFocusRef]
 * @returns {JSX.Element}
 */
export default function DocumentsReview({
  entries,
  checks,
  busy,
  profileNameOf,
  renderUsage,
  onSubmit,
  onRemove,
  onRemoveMany,
  onKeepSearchInstead,
  fallbackFocusRef
}) {
  const { t } = useBrowserTranslation();
  const count = checks.addable.length;
  const duplicateIds = new Set(checks.duplicates.map(entry => entry.documentId));
  return (
    <div className="space-y-4">
      <div className={`rounded-md border px-3 py-2 ${PRIMARY_NOTE_CLASS}`}>
        <p className="text-sm font-medium text-fg">
          {t('ifinderBrowser.review.documents', { count })}
        </p>
        <p className="text-sm text-fg-secondary">{t('ifinderBrowser.review.documentsHint')}</p>
      </div>
      {REVIEW_SEARCH_CHOICE === 'link' && onKeepSearchInstead && (
        <button type="button" onClick={onKeepSearchInstead} className={`px-1 ${LINK_BUTTON_CLASS}`}>
          {t('ifinderBrowser.review.searchLink')}
        </button>
      )}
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
        label={t('ifinderBrowser.review.submitDocuments', { count })}
        disabled={count === 0 || checks.over > 0}
        busy={busy}
        onClick={() => onSubmit(checks.addable)}
      />
    </div>
  );
}
