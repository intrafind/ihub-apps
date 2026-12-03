// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import useMediaQuery from '../../../shared/hooks/useMediaQuery';
import Icon from '../../../shared/components/Icon';
import IFinderQueryBar from './IFinderQueryBar';
import IFinderResultsHeader, { countTextOf } from './IFinderResultsHeader';
import IFinderFilterChips, { datePresetLabel } from './IFinderFilterChips';
import IFinderFacetPanel from './IFinderFacetPanel';
import IFinderResultList from './IFinderResultList';
import IFinderPreviewPane from './IFinderPreviewPane';
import IFinderSelectionBar from './IFinderSelectionBar';
import IFinderStateNotice from './IFinderStateNotice';
import { useIFinderProfiles, initialProfileOf } from '../hooks/useIFinderProfiles';
import { useIFinderProfileConfig } from '../hooks/useIFinderProfileConfig';
import { useIFinderSearch } from '../hooks/useIFinderSearch';
import { useSelection } from '../hooks/useSelection';
import { isQuerySyntaxError, listingNoticeKindOf, noticeKindOf } from '../errorStates';
import { chipsOf } from '../filters';

/** Delay before the preview follows the focused row (frontend.md 1.8). */
const PREVIEW_FOLLOW_MS = 250;

/**
 * @typedef {Object} BrowserDestination
 * @property {string} key - Storage namespace of the selection: `project:<id>`, `adminProject:<id>`.
 * @property {string|null} [projectId] - Sent as `projectId`: hits already in it are marked.
 * @property {{used: number, limit: number|null, remaining: number}|null} [room] - Free places.
 */

/**
 * The iFinder browser's select step (plan S6b core; frontend.md 1.1–1.13):
 * search in a profile, filter, page through the results, preview, and
 * collect a selection across pages and profiles. The review step, the add
 * itself and the folder tree come later (S6c, S8); S6c renders this inside
 * the add dialog's `ifinder` tab and passes the dialog's layout callbacks.
 *
 * It composes the hooks and keeps only what belongs to the screen: which hit
 * is previewed, whether the filters are folded out, the note after a profile
 * switch. It speaks through the page's one live region (`useAnnounce`, K15):
 * results, "Showing 21–40 of 143", ticks, a capped "Select page", a profile
 * switch that removed filters.
 *
 * @param {Object} props
 * @param {BrowserDestination} props.destination
 * @param {string} props.userId - The signed-in user's id (selection storage key).
 * @param {{profile?: string, query?: string, filters?: Array, sort?: string}} [props.start]
 * @param {(entries: import('../hooks/useSelection').SelectionEntry[]) => void} [props.onReview]
 *   "Review and add (n)" (S6c).
 * @param {(tabId: string) => void} [props.onRequestTab] - "Upload files instead" asks for `upload`.
 * @param {(dirty: boolean) => void} [props.onDirtyChange] - `true` while documents are selected.
 * @param {(compact: boolean) => void} [props.onCompactChange] - The dialog header collapses.
 * @param {(pending: number) => import('react').ReactNode} [props.renderUsage] - The usage meter.
 * @param {() => void} [props.onKeepSearch] - "Keep this search" (S6c/S7).
 * @returns {JSX.Element}
 */
export default function IFinderBrowser({
  destination,
  userId,
  start = {},
  onReview,
  onRequestTab,
  onDirtyChange,
  onCompactChange,
  renderUsage,
  onKeepSearch
}) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const lang = i18n.language;
  const headingId = useId();
  const queryRef = useRef(null);
  const listApiRef = useRef(null);
  const followTimerRef = useRef(null);
  const [previewIndex, setPreviewIndex] = useState(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [switchNote, setSwitchNote] = useState(null);
  const [profileGone, setProfileGone] = useState(null);
  const [cleared, setCleared] = useState(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreMessages, setRestoreMessages] = useState([]);

  const profiles = useIFinderProfiles({ lang });
  const listing = profiles.listing;
  const nameOf = useCallback(
    id => listing?.items.find(item => item.id === id)?.name ?? null,
    [listing]
  );

  const announceSettledRef = useRef(null);
  const search = useIFinderSearch({
    initialProfileId: start.profile ?? null,
    projectId: destination.projectId ?? null,
    lang,
    initial: start,
    onSettled: settled => announceSettledRef.current?.(settled)
  });
  const { initProfile } = search;
  const config = useIFinderProfileConfig(search.profileId, { lang });
  const facetLabelOf = useCallback(
    facetId => config.config?.facets.find(facet => facet.id === facetId)?.label ?? facetId,
    [config.config]
  );

  announceSettledRef.current = settled => {
    const profileName = nameOf(settled.profileId) ?? '';
    if (settled.kind === 'more') {
      if (settled.from > 0) {
        announce(
          t('ifinderBrowser.results.showing', {
            from: settled.from,
            to: settled.to,
            total: settled.total
          })
        );
      }
      return;
    }
    if (settled.total === 0) {
      announce(t('ifinderBrowser.states.noResults', { query: settled.q, profile: profileName }));
      return;
    }
    const text = settled.q
      ? t('ifinderBrowser.announce.results', {
          count: settled.total,
          query: settled.q,
          profile: profileName
        })
      : countTextOf(t, { q: '', total: settled.total, profileName });
    const filterLabels = chipsOf(settled.filters).map(
      chip =>
        `${facetLabelOf(chip.facet)}: ${chip.preset ? datePresetLabel(t, chip.preset) : chip.label}`
    );
    announce(
      filterLabels.length > 0
        ? `${text} ${t('ifinderBrowser.announce.filtered', { filters: filterLabels.join(', ') })}`
        : text
    );
  };

  const selection = useSelection({
    userId,
    destinationKey: destination.key,
    room: destination.room ?? null
  });

  // The listing arrived: search in the start profile when the user may, else the default.
  useEffect(() => {
    if (!listing) return;
    const usable = listing.items.some(item => item.id === start.profile);
    initProfile(usable ? start.profile : initialProfileOf(listing));
  }, [listing, start.profile, initProfile]);

  // A profile taken away while the dialog is open: read the listing again and
  // fall back to the default. Each refusal is handled once.
  const handledScopeErrorRef = useRef(null);
  const [scopeLost, setScopeLost] = useState(false);
  const { error: searchError, profileId: searchProfileId, setProfile } = search;
  const { reload: reloadProfiles } = profiles;
  useEffect(() => {
    if (searchError?.code !== 'INTEGRATION_SCOPE_NOT_ALLOWED') return;
    if (handledScopeErrorRef.current === searchError) return;
    handledScopeErrorRef.current = searchError;
    reloadProfiles().then(next => {
      const fallback = initialProfileOf(next);
      if (!fallback || fallback === searchProfileId) {
        setScopeLost(true);
        return;
      }
      const fallbackName = next.items.find(item => item.id === fallback)?.name ?? fallback;
      setProfileGone({
        profile: nameOf(searchProfileId) ?? searchProfileId ?? '',
        fallback: fallbackName
      });
      setProfile(fallback);
    });
  }, [searchError, searchProfileId, setProfile, reloadProfiles, nameOf]);

  const hasSearched = search.ran !== null || search.status !== 'idle';
  const lowScreen = useMediaQuery('(max-height: 819px)');
  useEffect(() => {
    onCompactChange?.(lowScreen || hasSearched);
  }, [lowScreen, hasSearched, onCompactChange]);

  useEffect(() => {
    onDirtyChange?.(selection.count > 0);
  }, [selection.count, onDirtyChange]);

  useEffect(() => () => clearTimeout(followTimerRef.current), []);

  // Hits by index for the stable callbacks below.
  const hitsRef = useRef(search.hits);
  hitsRef.current = search.hits;
  const profileRef = useRef(search.profileId);
  profileRef.current = search.profileId;
  const anchorRef = useRef(null);

  const disabledReasonOf = useCallback(
    hit => {
      if (hit.inProject) return 'inProject';
      if (!selection.has(hit.documentId) && selection.remaining <= 0) return 'noRoom';
      return null;
    },
    [selection]
  );
  const isSelected = useCallback(hit => selection.has(hit.documentId), [selection]);

  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  const announceToggle = useCallback(
    (outcome, count) => {
      if (outcome === 'refused') announce(t('ifinderBrowser.results.noRoom'));
      else if (outcome === 'added')
        announce(t('ifinderBrowser.selection.announceSelected', { count }));
      else announce(t('ifinderBrowser.selection.announceDeselected', { count }));
    },
    [announce, t]
  );

  const onToggle = useCallback(
    (index, { shift } = {}) => {
      const hits = hitsRef.current;
      const hit = hits[index];
      const current = selectionRef.current;
      if (!hit || hit.inProject) return;
      setCleared(null);
      if (shift && anchorRef.current !== null && anchorRef.current !== index) {
        const [from, to] = [Math.min(anchorRef.current, index), Math.max(anchorRef.current, index)];
        const range = hits.slice(from, to + 1).filter(entry => !entry.inProject);
        const { added, refusedForRoom } = current.addMany(range, profileRef.current);
        if (refusedForRoom > 0) {
          announce(
            t('ifinderBrowser.selection.pageCapped', { selected: added, total: range.length })
          );
        } else {
          announce(
            t('ifinderBrowser.selection.announceSelected', { count: current.count + added })
          );
        }
        anchorRef.current = index;
        return;
      }
      anchorRef.current = index;
      const outcome = current.toggle(hit, profileRef.current);
      const count = current.count + (outcome === 'added' ? 1 : outcome === 'removed' ? -1 : 0);
      announceToggle(outcome, count);
    },
    [announce, announceToggle, t]
  );

  const onExtend = useCallback(
    index => {
      const hit = hitsRef.current[index];
      const current = selectionRef.current;
      if (!hit || hit.inProject || current.has(hit.documentId)) return;
      const outcome = current.toggle(hit, profileRef.current);
      announceToggle(outcome, current.count + (outcome === 'added' ? 1 : 0));
    },
    [announceToggle]
  );

  const onSelectPage = useCallback(() => {
    const page = hitsRef.current.filter(hit => !hit.inProject);
    const current = selectionRef.current;
    const { added, refusedForRoom } = current.addMany(page, profileRef.current);
    const selectedOnPage = page.length - refusedForRoom;
    if (refusedForRoom > 0) {
      announce(
        t('ifinderBrowser.selection.pageCapped', { selected: selectedOnPage, total: page.length })
      );
    } else {
      announce(t('ifinderBrowser.selection.announceSelected', { count: current.count + added }));
    }
  }, [announce, t]);

  const onPreview = useCallback(index => setPreviewIndex(index), []);
  const closePreview = useCallback(() => {
    const index = previewIndex;
    setPreviewIndex(null);
    if (index !== null) listApiRef.current?.focusIndex(index);
  }, [previewIndex]);

  const previewOpen = previewIndex !== null;
  const onActiveChange = useCallback(
    index => {
      if (!previewOpen) return;
      clearTimeout(followTimerRef.current);
      followTimerRef.current = setTimeout(() => setPreviewIndex(index), PREVIEW_FOLLOW_MS);
    },
    [previewOpen]
  );

  // A new result list closes the preview of the old one.
  const [seenGeneration, setSeenGeneration] = useState(search.generation);
  if (seenGeneration !== search.generation) {
    setSeenGeneration(search.generation);
    setPreviewIndex(null);
  }

  const handleProfileChange = profileId => {
    const { removed, previousProfileId } = search.setProfile(profileId);
    setProfileGone(null);
    setScopeLost(false);
    if (removed.length > 0) {
      const count = chipsOf(removed).length;
      const note = { count, profileName: nameOf(profileId) ?? '', previousProfileId, removed };
      setSwitchNote(note);
      announce(t('ifinderBrowser.facets.removedOnSwitch', { count, profile: note.profileName }));
    } else {
      setSwitchNote(null);
    }
  };

  const switchBack = () => {
    if (!switchNote) return;
    search.restoreProfile({ profileId: switchNote.previousProfileId, filters: switchNote.removed });
    setSwitchNote(null);
  };

  const handleClear = () => setCleared(selection.clear());
  const handleUndoClear = () => {
    if (cleared) selection.undoClear(cleared);
    setCleared(null);
  };

  const handleRestore = async () => {
    setRestoring(true);
    const outcome = await selection.acceptRestore({
      listing,
      projectId: destination.projectId ?? null,
      lang
    });
    setRestoring(false);
    const messages = [];
    if (outcome.unavailable > 0) {
      messages.push(
        t('ifinderBrowser.selection.restoreUnavailable', { count: outcome.unavailable })
      );
    }
    if (outcome.droppedProfiles > 0) {
      messages.push(
        t('ifinderBrowser.selection.restoreDropped', { count: outcome.droppedProfiles })
      );
    }
    if (outcome.error) messages.push(t('ifinderBrowser.selection.restoreFailed'));
    setRestoreMessages(messages);
    if (messages.length > 0) announce(messages.join(' '));
  };

  // ── which state to show ──
  const listingKind =
    profiles.status === 'error' ? noticeKindOf(profiles.error) : listingNoticeKindOf(listing);
  const searchKind = noticeKindOf(search.error);
  const querySyntax = isQuerySyntaxError(search.error);
  const facetsFolded = previewOpen;
  const chips = chipsOf(search.filters);
  const previewHit = previewIndex !== null ? search.hits[previewIndex] : null;
  const profileName = nameOf(search.ran?.profileId ?? search.profileId);
  const countText = useMemo(
    () => (search.ran ? countTextOf(t, { q: search.ran.q, total: search.total, profileName }) : ''),
    [search.ran, search.total, profileName, t]
  );

  const facetPanel = (
    <IFinderFacetPanel
      facets={config.config?.facets ?? []}
      blocks={search.facetBlocks}
      filters={search.filters}
      onToggle={search.toggleFilter}
      onDatePreset={search.setDatePreset}
      onReset={search.clearFilters}
      source={config.config?.source ?? null}
      busy={search.status === 'loading'}
      valuesContext={{ profileId: search.profileId, q: search.ran?.q ?? '', lang }}
    />
  );

  const filtersButton = (
    <button
      type="button"
      aria-expanded={filtersOpen}
      onClick={() => setFiltersOpen(open => !open)}
      className={`inline-flex items-center gap-1 rounded-md border border-gray-500 px-3 py-1.5 text-sm font-medium text-gray-900 hover:bg-gray-50 pointer-coarse:min-h-11 dark:border-gray-400 dark:text-gray-100 dark:hover:bg-gray-700 ${facetsFolded ? '' : 'lg:hidden'}`}
    >
      <Icon name="funnel" size="sm" aria-hidden="true" />
      {t('ifinderBrowser.facets.open', { count: chips.length })}
    </button>
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-white text-gray-900 dark:bg-gray-800 dark:text-gray-100">
      {listingKind ? (
        <div className="p-4">
          <IFinderStateNotice
            kind={listingKind}
            error={profiles.error}
            selectionCount={selection.count}
            onRetry={profiles.reload}
            onUploadInstead={onRequestTab ? () => onRequestTab('upload') : undefined}
          />
        </div>
      ) : (
        <>
          <div className="border-b border-gray-200 p-3 dark:border-gray-700">
            {listing && (
              <IFinderQueryBar
                listing={listing}
                profileId={search.profileId}
                onProfileChange={handleProfileChange}
                query={search.query}
                onQueryChange={search.setQuery}
                onSubmit={search.submit}
                queryError={querySyntax ? t('ifinderBrowser.states.querySyntax') : null}
                selectionCount={selection.count}
                inputRef={queryRef}
              />
            )}
          </div>
          <div className="flex min-h-0 flex-1">
            {hasSearched && !facetsFolded && (
              <aside className="hidden min-h-0 w-62 shrink-0 overflow-y-auto border-r border-gray-200 p-3 lg:block dark:border-gray-700">
                {facetPanel}
              </aside>
            )}
            <div className="flex min-w-0 flex-1 flex-col">
              {profileGone && (
                <div className="px-3 pt-3">
                  <IFinderStateNotice kind="profileGone" params={profileGone} />
                </div>
              )}
              {search.ran && (
                <IFinderResultsHeader
                  headingId={headingId}
                  countText={countText}
                  sortOptions={config.config?.sortOptions ?? []}
                  sort={search.sort}
                  onSortChange={search.setSort}
                  onSelectPage={onSelectPage}
                  canSelectPage={search.hits.some(hit => !hit.inProject) && selection.remaining > 0}
                  onKeepSearch={onKeepSearch}
                  filtersButton={filtersButton}
                />
              )}
              <IFinderFilterChips
                chips={chips}
                facetLabelOf={facetLabelOf}
                onRemove={search.removeFilter}
                onClearAll={search.clearFilters}
                switchNote={switchNote}
                onSwitchBack={switchBack}
                onFocusQuery={() => queryRef.current?.focus()}
              />
              {filtersOpen && hasSearched && (
                <div
                  className={`border-y border-gray-200 p-3 dark:border-gray-700 ${facetsFolded ? '' : 'lg:hidden'}`}
                >
                  {facetPanel}
                </div>
              )}
              {search.slow && (
                <div className="mx-3 mb-2 flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
                  <span>{t('ifinderBrowser.states.slow')}</span>
                  <button
                    type="button"
                    onClick={search.cancel}
                    className="rounded px-2 py-1 font-medium text-indigo-700 hover:underline pointer-coarse:min-h-11 dark:text-indigo-300"
                  >
                    {t('ifinderBrowser.states.cancel')}
                  </button>
                </div>
              )}
              {scopeLost && searchKind === 'profileGone' && (
                <div className="px-3 pb-3">
                  <IFinderStateNotice kind="forbidden" error={search.error} />
                </div>
              )}
              {searchKind && !querySyntax && searchKind !== 'profileGone' && (
                <div className="px-3 pb-3">
                  <IFinderStateNotice
                    key={search.error?.code ?? search.error?.status ?? 'error'}
                    kind={searchKind}
                    error={search.error}
                    selectionCount={selection.count}
                    onRetry={search.retry}
                    onUploadInstead={onRequestTab ? () => onRequestTab('upload') : undefined}
                  />
                </div>
              )}
              {search.ran && search.status === 'ready' && search.total === 0 && (
                <p className="px-3 py-6 text-center font-medium text-gray-900 dark:text-gray-100">
                  {t('ifinderBrowser.states.noResults', {
                    query: search.ran.q,
                    profile: profileName ?? ''
                  })}
                </p>
              )}
              <IFinderResultList
                hits={search.hits}
                total={search.total}
                hasMore={search.hasMore}
                truncated={search.truncated}
                status={search.status}
                generation={search.generation}
                labelledBy={headingId}
                isSelected={isSelected}
                disabledReasonOf={disabledReasonOf}
                onToggle={onToggle}
                onExtend={onExtend}
                onSelectPage={onSelectPage}
                onPreview={onPreview}
                onLoadMore={search.loadMore}
                onActiveChange={onActiveChange}
                previewedIndex={previewIndex}
                apiRef={listApiRef}
              />
            </div>
            {previewHit && (
              <div className="flex w-full max-w-sm shrink-0 lg:w-96">
                <IFinderPreviewPane
                  hit={previewHit}
                  profileId={search.ran?.profileId ?? search.profileId}
                  profileName={profileName}
                  selected={selection.has(previewHit.documentId)}
                  disabledReason={disabledReasonOf(previewHit)}
                  onToggleSelect={() => onToggle(previewIndex)}
                  onClose={closePreview}
                />
              </div>
            )}
          </div>
        </>
      )}
      <IFinderSelectionBar
        entries={selection.entries}
        profileCount={selection.profiles.length}
        onRemove={selection.remove}
        onClear={handleClear}
        cleared={cleared !== null}
        onUndoClear={handleUndoClear}
        restoreOffer={listing && !listingKind ? selection.restoreOffer : null}
        onRestore={handleRestore}
        onDiscardRestore={selection.dismissRestore}
        restoring={restoring}
        restoreMessages={restoreMessages}
        usage={renderUsage?.(selection.count)}
        onReview={onReview ? () => onReview(selection.entries) : undefined}
      />
    </div>
  );
}
