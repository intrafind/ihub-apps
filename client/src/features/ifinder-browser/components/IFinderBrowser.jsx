// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BrowserWordingContext, useBrowserTranslation } from '../wording';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import useMediaQuery from '../../../shared/hooks/useMediaQuery';
import Icon from '../../../shared/components/Icon';
import IFinderQueryBar from './IFinderQueryBar';
import IFinderResultsHeader, { countTextOf } from './IFinderResultsHeader';
import IFinderFilterChips, { chipLabelOf } from './IFinderFilterChips';
import IFinderFacetPanel from './IFinderFacetPanel';
import IFinderResultList from './IFinderResultList';
import IFinderPreviewPane from './IFinderPreviewPane';
import IFinderSelectionBar from './IFinderSelectionBar';
import IFinderSearchEditBar from './IFinderSearchEditBar';
import IFinderStateNotice from './IFinderStateNotice';
import IFinderFilterSheet from './IFinderFilterSheet';
import IFinderReview from './review/IFinderReview';
import SearchReview from './review/SearchReview';
import { CONTROL_HEIGHT_CLASS, LINK_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from './buttonClasses';
import { useIFinderProfiles, initialProfileOf } from '../hooks/useIFinderProfiles';
import { useIFinderProfileConfig } from '../hooks/useIFinderProfileConfig';
import { useIFinderAddableFields } from '../hooks/useIFinderAddableFields';
import { useIFinderSearch } from '../hooks/useIFinderSearch';
import { useIFinderFolderTree } from '../hooks/useIFinderFolderTree';
import { canSelectHit, useSelection } from '../hooks/useSelection';
import { useDestinationAdd } from '../hooks/useDestinationAdd';
import { canAddWithoutReview } from '../review/checks';
import { ADDED_FILTERS_MAX, FAST_PATH_MAX } from '../config';
import {
  isQuerySyntaxError,
  listingNoticeKindOf,
  mismatchedFilterIndexOf,
  noticeKindOf,
  noticeTitleOf
} from '../errorStates';
import {
  addedFacetIdsOf,
  chipsOf,
  folderExcludedOf,
  folderNodeOf,
  reconcileAddedIds
} from '../filters';
import { effectiveSortOf, keepsOpenQuery, usageOptionsOf } from '../review/savedSearch';

/** No group added through "+ Add filter" (a stable empty list for the memos). */
const NO_ADDED_IDS = Object.freeze([]);

/** Delay before the preview follows the focused row (frontend.md 1.8). */
const PREVIEW_FOLLOW_MS = 250;

/**
 * Quiet time before a selection change is announced: ticking several rows in
 * a row says the last count once, not every step (trailing edge).
 */
const SELECTION_ANNOUNCE_MS = 400;

/**
 * Whether the project has no free place left for the selection: nothing more
 * can be chosen, and it is the project's room that ran out, not the
 * selection's own cap.
 *
 * @param {{remaining: number, count: number}} selection - From `useSelection`.
 * @param {{remaining: number}|null} room - The destination's free places (`Infinity` without a limit).
 * @returns {boolean}
 */
export function projectRoomUsedUp(selection, room) {
  return (
    selection.remaining === 0 &&
    Number.isFinite(room?.remaining) &&
    selection.count >= room.remaining
  );
}

/** Below this width the rail folds into "Filters (n)" and the preview covers the browser. */
const NARROW_QUERY = '(max-width: 1023px)';

/**
 * Below this width (the full-screen sheet) the filters open as a bottom sheet,
 * and the select step scrolls as one: the search, the results header, the
 * chips and the cards in one box, the footer pinned below it.
 */
const PHONE_QUERY = '(max-width: 639px)';

/**
 * The box around the search and the results. From 640 px up it is no box
 * (`display: contents`): the layout is the one without it, the list scrolls
 * by itself. On a phone it is the one scroll container of the select step;
 * it keeps a floor of 12rem, below which the browser scrolls as one page.
 */
const SELECT_SCROLL_CLASS = {
  own: 'contents',
  phone: 'flex min-h-48 flex-1 flex-col overflow-y-auto scroll-pb-24'
};

/** The refusal of a profile the user may no longer search in (E2, E3). */
const SCOPE_NOT_ALLOWED = 'INTEGRATION_SCOPE_NOT_ALLOWED';

/**
 * What is announced when a search was kept, by what the save did (`saved.kind`);
 * any other kind kept the search unchanged.
 */
const SEARCH_KEPT_MESSAGES = new Map([
  ['added', 'ifinderBrowser.outcome.searchKept'],
  ['updated', 'ifinderBrowser.outcome.searchSaved']
]);

/**
 * "No results for "x" in P", or "No documents in P" for a browse without a
 * query: the empty result, shown and announced.
 *
 * @param {(key: string, options?: Object) => string} t
 * @param {string} query - The query searched for; `''` for a browse.
 * @param {string} profile - The profile's name.
 * @returns {string}
 */
function noResultsTextOf(t, query, profile) {
  return query
    ? t('ifinderBrowser.states.noResults', { query, profile })
    : t('ifinderBrowser.states.noResultsBrowse', { profile });
}

/**
 * The selection count after a toggle, before the hook's count catches up on
 * the next render.
 *
 * @param {number} count - The count before the toggle.
 * @param {'added'|'removed'|'refused'} outcome
 * @returns {number}
 */
function countAfterToggle(count, outcome) {
  if (outcome === 'added') return count + 1;
  if (outcome === 'removed') return count - 1;
  return count;
}

/**
 * The notice that replaces the browser while the profile listing cannot be
 * searched in (it failed, or lists nothing); `null` when it can.
 *
 * @param {{status: string, error: Object|null}} profiles - `useIFinderProfiles`.
 * @param {import('../contract').IFinderProfileListing|null} listing
 * @returns {string|null}
 */
function listingKindOf(profiles, listing) {
  return profiles.status === 'error' ? noticeKindOf(profiles.error) : listingNoticeKindOf(listing);
}

/**
 * Where the preview and the filter rail go.
 *
 * - `previewLayer`: below lg the preview covers the browser; everything under
 *   it is inert.
 * - `railShown`: the rail beside the results, on wide screens, while no
 *   preview takes its place.
 *
 * @param {{narrow: boolean, previewShown: boolean, previewOpen: boolean}} state
 * @returns {{previewLayer: boolean, railShown: boolean}}
 */
function layoutOf({ narrow, previewShown, previewOpen }) {
  return { previewLayer: narrow && previewShown, railShown: !narrow && !previewOpen };
}

/**
 * @typedef {Object} BrowserDestination
 * @property {string} key - Storage namespace of the selection: `project:<id>`, `adminProject:<id>`.
 * @property {string|null} [projectId] - Sent as `projectId`: hits already in it are marked.
 * @property {{used: number, limit: number|null, remaining: number}|null} [room] - Free places.
 * @property {'project'|'collection'|'chat'} [kind] - Which review body the review step shows
 *   (`collection`: the collection review; any other: the documents review).
 * @property {string|null} [wording] - The texts of a destination that is not a project:
 *   `'chat'` reads `ifinderBrowser.chat.*` first (`wording.js`).
 * @property {string} [name] - The destination's name (the collection review names it).
 * @property {{members: number}|null} [sharing] - Set for a shared destination: the review
 *   shows the sharing notice.
 * @property {Set<string>} [existingDocumentIds] - Documents the destination holds already.
 * @property {(entries: Object[], options: {signal: AbortSignal}) => Promise<Object>} [add] -
 *   The batch add (S6c). With it the browser shows its own review step and adds; see
 *   `destinations/projectDestination.js`.
 * @property {string[]} [modes] - With `'search'` and `saveSearch`, "Keep this search" opens
 *   the search review (S7).
 * @property {(search: {ref: Object, name: string}) => Promise<Object>} [saveSearch] - Keeps
 *   the search on screen (S7).
 * @property {{itemId: string, name: string, ref: Object, weight?: number}|null} [editing] - The
 *   saved search being edited: the search review saves into it; `weight` is what it counts now.
 *   The browser is then browse only: no document can be ticked (see `IFinderBrowserForUser`).
 */

/**
 * The iFinder browser's select step (plan S6b core; frontend.md 1.1–1.13):
 * search in a profile, filter, page through the results, preview, and
 * collect a selection across pages and profiles, review and add it (S6c),
 * keep the search (S7), filter by folder (S8). S6c renders this inside the
 * add dialog's `ifinder` tab and passes the dialog's layout callbacks.
 *
 * **A user change starts over.** Everything the browser holds — the search
 * and its hits, the profile listing, the profile configs, the facet values,
 * the selection — belongs to the user who saw it. When `userId` changes the
 * browser mounts afresh for the new user (security L2). S6c renders it with
 * `key={userId}` as well; this keeps the browser safe when a caller does not.
 *
 * @param {Object} props
 * @param {BrowserDestination} props.destination
 * @param {string} props.userId - The signed-in user's id (selection storage key).
 * @param {{profile?: string, query?: string, filters?: Array, sort?: string, autoRun?: boolean}} [props.start] -
 *   What the browser opens with; `autoRun` searches it at once (editing a saved search, S7).
 * @param {(entries: import('../hooks/useSelection').SelectionEntry[]) => void} [props.onReview]
 *   "Review and add (n)" for a caller with a review step of its own. Ignored when the
 *   destination has `add`: the browser then shows its own review step.
 * @param {(outcome: import('../review/outcome').AddOutcome, details?: {leaving?: boolean}) => void} [props.onAdded] -
 *   The add is over: every document is in (or the user pressed "Done" after a partial add).
 *   The add dialog closes, and the project page shows the Undo banner for `outcome.items`.
 *   `leaving: true`: the review was left after a partial add without "Done" (or the browser
 *   closed): the page reloads and offers Undo, the dialog stays as it is.
 * @param {boolean} [props.announceAdded=true] - The browser says "12 documents added." itself.
 *   `false` when the caller announces the add (the project page's banner, K15: one announcement
 *   for one add).
 * @param {(busy: boolean) => void} [props.onBusyChange] - `true` while an add runs: the
 *   dialog does not close then.
 * @param {(tabId: string) => void} [props.onRequestTab] - "Upload files instead" asks for `upload`.
 * @param {(dirty: boolean, details?: {message?: string}) => void} [props.onDirtyChange] - `true`
 *   while documents are selected, with the discard question "Discard 12 selected documents?".
 * @param {(compact: boolean) => void} [props.onCompactChange] - The dialog header collapses.
 * @param {(pending: number, options?: {replaces?: number}) => import('react').ReactNode} [props.renderUsage] -
 *   The usage meter. While a saved search is edited, the footer counts that search as pending
 *   and passes its current weight as `replaces`: saving replaces it, so the meter shows the
 *   project after the save ("3 + 3 of 6 items"), not a full one.
 * @param {() => void} [props.onKeepSearch] - "Keep this search" for a caller with a step of
 *   its own. Ignored when the destination keeps searches (`modes` has `'search'`): the
 *   browser then shows its own search review (S7).
 * @param {(saved: import('../destinations/projectDestination').SearchSaved) => void} [props.onSearchKept] -
 *   The search was kept (or saved, or left unchanged): the add dialog closes.
 * @param {() => void} [props.onCancel] - Cancel in the footer: closes the dialog. The add
 *   dialog passes its `requestClose`, so the discard question (documents selected) and the
 *   busy rule (an add or a save runs) apply as for Escape. Without it there is no Cancel.
 * @returns {JSX.Element}
 *
 * @example
 * <IFinderBrowser
 *   key={user.id}
 *   userId={user.id}
 *   destination={buildProjectDestination({ project, config, addItems: addProjectItems })}
 *   onAdded={outcome => { onClose(); showBanner(outcome.items); }}
 * />
 */
export default function IFinderBrowser(props) {
  return (
    <BrowserWordingContext value={props.destination?.wording ?? null}>
      <IFinderBrowserForUser key={String(props.userId ?? '')} {...props} />
    </BrowserWordingContext>
  );
}

/**
 * The browser for one user; see {@link IFinderBrowser}.
 *
 * It composes the hooks and keeps only what belongs to the screen: which hit
 * is previewed, whether the filters are folded out, the note after a profile
 * switch. It speaks through the page's one live region (`useAnnounce`, K15):
 * results, "Showing 21–40 of 143", a failed search, a slow search, a profile
 * taken away, selection changes (after {@link SELECTION_ANNOUNCE_MS} of quiet),
 * a profile switch that removed filters, a restore.
 *
 * **Editing a saved search** (`destination.editing`, S7) is browse only: the
 * user changes the query, the filters and the order and saves the search;
 * single documents are not picked. The rows have no checkbox and no "The
 * project takes no more documents", there is no "Select all shown", no "Keep
 * this search" in the results header, no restore offer, no Ctrl/Cmd+Enter and
 * no selection footer. The footer (`IFinderSearchEditBar`) holds the usage
 * meter (it counts the edited search as replaced), Cancel and the primary
 * "Save search", which opens the search review (also for an unchanged search:
 * the review sets how many documents the project uses, and saving nothing
 * new sends nothing). Focus returns to it from the review's "Back to search".
 * Preview and the keyboard model of the list stay.
 *
 * **Phone** (below 640 px): the search, the results header and the chips
 * scroll together with the cards in one box (`data-testid="ifinder-select-scroll"`);
 * the footer stays pinned below it. The list's PageUp/PageDown measure that box.
 *
 * @param {Object} props - As {@link IFinderBrowser}.
 * @returns {JSX.Element}
 */
function IFinderBrowserForUser({
  destination,
  userId,
  start = {},
  onReview,
  onAdded,
  announceAdded = true,
  onBusyChange,
  onRequestTab,
  onDirtyChange,
  onCompactChange,
  renderUsage,
  onKeepSearch,
  onSearchKept,
  onCancel
}) {
  const { t, i18n } = useBrowserTranslation();
  const announce = useAnnounce();
  const lang = i18n.language;
  const headingId = useId();
  const filtersPanelId = useId();
  const queryRef = useRef(null);
  const scopeButtonRef = useRef(null);
  const listApiRef = useRef(null);
  const followTimerRef = useRef(null);
  const selectionAnnounceRef = useRef(null);
  const restoreControllerRef = useRef(null);
  const aliveRef = useRef(true);
  /** The row focus returns to once the closed preview is gone. */
  const returnFocusRef = useRef(null);
  const [previewIndex, setPreviewIndex] = useState(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [switchNote, setSwitchNote] = useState(null);
  /**
   * The note of a profile switch while its "Switch back" search runs. The note
   * goes when Switch back is pressed; if that search is cancelled and the
   * switched-to profile comes back, the note (and the filters it can restore)
   * comes back with it. Cleared when a first page arrives.
   */
  const switchBackRef = useRef(null);
  /** Counts Cancel presses; focus follows each one once the reset is committed. */
  const [cancelCount, setCancelCount] = useState(0);
  useLayoutEffect(() => {
    if (cancelCount > 0) queryRef.current?.focus();
  }, [cancelCount]);
  const [profileGone, setProfileGone] = useState(null);
  const [cleared, setCleared] = useState(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreMessages, setRestoreMessages] = useState([]);
  const narrow = useMediaQuery(NARROW_QUERY);
  const phone = useMediaQuery(PHONE_QUERY);
  /** The saved search being edited (S7), or `null` while documents are added. */
  const editing = destination.editing ?? null;
  /** "Edit search": the meter counts the edited search as replaced, not added on top (D-4). */
  const editingUsage = usageOptionsOf(editing);
  /** Documents can be ticked; not while a saved search is edited (browse only). */
  // A destination that takes a search only (`modes: ['search']`: a workflow's
  // search input) offers the search alone: no checkboxes, no selection bar.
  const searchOnly = Array.isArray(destination.modes) && destination.modes.join() === 'search';
  const selectable = !editing && !searchOnly;
  /** The one scroll box of the select step on a phone. */
  const selectScrollRef = useRef(null);
  /** `'select'` (search and pick) or `'review'` (check and add), frontend.md 1.1. */
  const [step, setStep] = useState('select');
  const reviewButtonRef = useRef(null);
  const filtersButtonRef = useRef(null);
  /** Set when the phone's filter sheet closes: "Filters" takes focus once the sheet is gone. */
  const returnToFiltersRef = useRef(false);
  /**
   * The search review (S7): the definition kept, and where "Back" returns to
   * (`'select'`, the results, or `'documents'`, the documents review).
   */
  const [searchReview, setSearchReview] = useState(null);
  const keepSearchButtonRef = useRef(null);
  /**
   * Counts returns from the search review to the results; focus goes to "Keep this search"
   * (results header), or to the footer's "Save search" while a saved search is edited: the
   * ref is on whichever of the two is shown.
   */
  const [searchBackCount, setSearchBackCount] = useState(0);
  useLayoutEffect(() => {
    if (searchBackCount > 0) keepSearchButtonRef.current?.focus();
  }, [searchBackCount]);
  /** Counts Change search presses; focus goes to the query field after each. */
  const [changeSearchCount, setChangeSearchCount] = useState(0);
  useLayoutEffect(() => {
    if (changeSearchCount > 0) queryRef.current?.focus();
  }, [changeSearchCount]);
  /** Counts returns from the review; focus goes to "Review and add" after each. */
  const [backCount, setBackCount] = useState(0);
  useLayoutEffect(() => {
    if (backCount > 0) reviewButtonRef.current?.focus();
  }, [backCount]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      clearTimeout(followTimerRef.current);
      clearTimeout(selectionAnnounceRef.current);
      restoreControllerRef.current?.abort();
    };
  }, []);

  const profiles = useIFinderProfiles({ lang });
  const listing = profiles.listing;
  const nameOf = useCallback(
    id => listing?.items.find(item => item.id === id)?.name ?? null,
    [listing]
  );

  const announceSettledRef = useRef(null);
  // No profile until the listing says which ones the user may search in: a
  // start profile that is not listed falls back to the default (below).
  const search = useIFinderSearch({
    initialProfileId: null,
    projectId: destination.projectId ?? null,
    lang,
    initial: start,
    onSettled: settled => announceSettledRef.current?.(settled)
  });
  const { initProfile } = search;
  const config = useIFinderProfileConfig(search.profileId, { lang });
  // "+ Add filter" (plan S14): the fields E8 offers beyond the profile's facets.
  const addable = useIFinderAddableFields(search.profileId, { lang });
  /**
   * The groups added through "+ Add filter", for the profile they were added in:
   * they live for the dialog's session and go with a profile switch (as its filters do).
   */
  const [addedState, setAddedState] = useState({ profileId: null, ids: [] });
  const addedIds = useMemo(
    () => (addedState.profileId === search.profileId ? addedState.ids : NO_ADDED_IDS),
    [addedState, search.profileId]
  );
  const { removeGroup } = search;
  // A filter on an added field also has its group: a saved search opened with "Edit search",
  // or the filters "Switch back" or Cancel restore. Its group is kept once its last value is
  // unticked. Groups that hold a filter come first: past the limit, empty groups make room
  // (`reconcileAddedIds`), so no group with a filter is hidden while its filter is sent.
  const activeAddedIds = addedFacetIdsOf(
    search.filters,
    (config.config?.facets ?? []).map(facet => facet.id),
    addable.items
  );
  // A profile switch drops the groups of the profile left, also the empty ones: coming back
  // shows only the groups the restored filters hold, never stale ids of an earlier visit.
  const profileChanged = addedState.profileId !== search.profileId;
  if (profileChanged || activeAddedIds.some(id => !addedIds.includes(id))) {
    const ids = reconcileAddedIds(addedIds, activeAddedIds, ADDED_FILTERS_MAX);
    // An empty group that made room takes its pending Exclude mode with it.
    for (const id of addedIds) if (!ids.includes(id)) removeGroup(id);
    setAddedState({ profileId: search.profileId, ids });
  }
  const addedFacets = useMemo(
    () => addedIds.map(id => addable.items.find(field => field.id === id)).filter(Boolean),
    [addedIds, addable.items]
  );
  const addableFields = useMemo(
    () => addable.items.filter(field => !addedIds.includes(field.id)),
    [addable.items, addedIds]
  );
  const facetLabelOf = useCallback(
    facetId =>
      config.config?.facets.find(facet => facet.id === facetId)?.label ??
      addable.items.find(field => field.id === facetId)?.label ??
      facetId,
    [config.config, addable.items]
  );
  /** "+ Add filter" chose a field: its group comes last. */
  const addFacet = useCallback(
    field =>
      setAddedState(current => {
        const ids = current.profileId === search.profileId ? current.ids : [];
        if (ids.includes(field.id)) return current;
        return { profileId: search.profileId, ids: [...ids, field.id] };
      }),
    [search.profileId]
  );
  /** An added group's remove button: the group, its filters and its exclude mode go. */
  const removeFacet = useCallback(
    facetId => {
      setAddedState(current => ({
        profileId: current.profileId,
        ids: current.ids.filter(id => id !== facetId)
      }));
      removeGroup(facetId);
    },
    [removeGroup]
  );
  // The folder facet (S8): the profile's first tree facet, unless E1 says the
  // installation cannot list folders (`capabilities.tree: false`). Its tree
  // lives here, not in the panel, so the loaded folders outlive the phone's
  // filter sheet and the rail folding away: each folder is asked once per search.
  const treeFacet =
    listing?.capabilities.tree === false
      ? null
      : (config.config?.facets.find(facet => facet.kind === 'tree') ?? null);
  const folderTree = useIFinderFolderTree({
    profileId: search.profileId,
    facetId: treeFacet?.id ?? null,
    q: search.submittedQuery.trim(),
    filters: search.filters,
    lang,
    searchRunning: search.status === 'loading'
  });
  /**
   * The label of the order a kept search reads in, from the profile's sort
   * options; none for an open query without one (the chat's question is read
   * by relevance) or an order the profile does not list.
   */
  const sortLabelOf = definition => {
    if (!definition.sort && keepsOpenQuery(definition, editing?.ref)) return null;
    const id = effectiveSortOf(definition);
    return config.config?.sortOptions?.find(option => option.id === id)?.label ?? null;
  };

  announceSettledRef.current = settled => {
    if (settled.kind === 'page') switchBackRef.current = null;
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
      announce(noResultsTextOf(t, settled.q, profileName));
      return;
    }
    const text = settled.q
      ? t('ifinderBrowser.announce.results', {
          count: settled.total,
          query: settled.q,
          profile: profileName
        })
      : `${countTextOf(t, {
          q: '',
          total: settled.total,
          profileName,
          folder: folderNodeOf(settled.filters),
          folderExcluded: folderExcludedOf(settled.filters)
        })}.`;
    const filterLabels = chipsOf(settled.filters).map(chip => chipLabelOf(t, chip, facetLabelOf));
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

  // Editing a saved search (S7): its search runs once a profile is chosen, so
  // the user edits from its results. Nothing else searches on open.
  const autoRanRef = useRef(false);
  const { submit: submitSearch } = search;
  useEffect(() => {
    if (!start.autoRun || autoRanRef.current || !search.profileId) return;
    autoRanRef.current = true;
    submitSearch();
  }, [start.autoRun, search.profileId, submitSearch]);

  // The query field takes focus once, when it first appears (frontend.md 1.9).
  const queryFocusedRef = useRef(false);
  useEffect(() => {
    if (!listing || queryFocusedRef.current) return;
    queryFocusedRef.current = true;
    queryRef.current?.focus();
  }, [listing]);

  // A profile taken away while the dialog is open, refused by a search (E3)
  // or by its config (E2): read the listing again and fall back to the
  // default. Each refusal is handled once. E2 and E3 refuse the same switch
  // as two errors, so a second reload can start while the first runs; it
  // aborts the first, which then resolves with `null`. Only the latest reload
  // decides (`scopeReloadRef`): a superseded one must not read as "no usable
  // profile".
  const handledScopeErrorRef = useRef(null);
  const scopeReloadRef = useRef(0);
  const [scopeLost, setScopeLost] = useState(false);
  const { error: searchError, profileId: searchProfileId, setProfile } = search;
  const { reload: reloadProfiles } = profiles;
  const scopeError =
    [searchError, config.error].find(error => error?.code === SCOPE_NOT_ALLOWED) ?? null;
  useEffect(() => {
    if (!scopeError || handledScopeErrorRef.current === scopeError) return;
    handledScopeErrorRef.current = scopeError;
    scopeReloadRef.current += 1;
    const reload = scopeReloadRef.current;
    reloadProfiles().then(next => {
      if (!aliveRef.current || reload !== scopeReloadRef.current) return;
      const fallback = initialProfileOf(next);
      if (!fallback || fallback === searchProfileId) {
        setScopeLost(true);
        announce(t('ifinderBrowser.states.forbiddenTitle'));
        return;
      }
      // A usable profile exists: a later refusal is a profile gone, not iFinder forbidden.
      setScopeLost(false);
      const gone = {
        profile: nameOf(searchProfileId) ?? searchProfileId ?? '',
        fallback: next.items.find(item => item.id === fallback)?.name ?? fallback
      };
      setProfileGone(gone);
      announce(t('ifinderBrowser.states.profileGone', gone));
      setProfile(fallback);
    });
  }, [scopeError, searchProfileId, setProfile, reloadProfiles, nameOf, announce, t]);

  // A failed search or "Load more" says so (frontend.md 1.9: focus stays, the
  // notice is announced). A profile taken away is announced above.
  useEffect(() => {
    const kind = noticeKindOf(searchError);
    if (!kind || kind === 'profileGone') return;
    announce(noticeTitleOf(kind, { seconds: searchError.retryAfter ?? 0 }, t));
  }, [searchError, announce, t]);

  // "iFinder is taking longer than usual…", once per slow search.
  useEffect(() => {
    if (search.slow) announce(t('ifinderBrowser.states.slow'));
  }, [search.slow, announce, t]);

  const hasSearched = search.ran !== null || search.status !== 'idle';
  const lowScreen = useMediaQuery('(max-height: 819px)');
  useEffect(() => {
    onCompactChange?.(lowScreen || hasSearched);
  }, [lowScreen, hasSearched, onCompactChange]);

  useEffect(() => {
    const dirty = selection.count > 0;
    onDirtyChange?.(
      dirty,
      dirty ? { message: t('ifinderBrowser.selection.discard', { count: selection.count }) } : {}
    );
  }, [selection.count, onDirtyChange, t]);

  // ── the add (S6c): the review step, the fast path and the outcome ──
  const canAdd = typeof destination.add === 'function';
  const handleAdded = useCallback(
    (outcome, details) => {
      const leaving = details?.leaving === true;
      // Leaving the review (or closing the browser) sets the step itself.
      if (!leaving) setStep('select');
      if (announceAdded && outcome.items.length > 0) {
        announce(t('ifinderBrowser.outcome.added', { count: outcome.items.length }));
      }
      if (leaving) onAdded?.(outcome, { leaving });
      else onAdded?.(outcome);
    },
    [announce, announceAdded, onAdded, t]
  );
  const adding = useDestinationAdd({
    destination,
    selection,
    onAdded: handleAdded,
    onBusyChange
  });

  const openReview = () => {
    adding.clear();
    setPreviewIndex(null);
    setFiltersOpen(false);
    setStep('review');
  };
  // What a partial add added is reported on the way out, "Done" or not.
  const backToSearch = () => {
    adding.leave();
    setStep('select');
    setBackCount(count => count + 1);
  };

  // ── keeping the search (S7): the search review and its way back ──
  const canKeepSearch =
    Boolean(destination.modes?.includes('search')) && typeof destination.saveSearch === 'function';
  /**
   * "Keep this search" (results header) and "Keep this search instead"
   * (documents review): the search review with the search on screen, the one
   * whose results the user sees, not a half-typed query or a filter change
   * still waiting.
   */
  const keepSearch = () => {
    const shown = search.shown;
    if (!shown) return;
    setSearchReview({
      definition: {
        profileId: shown.profileId ?? null,
        query: shown.query ?? '',
        filters: shown.filters ?? [],
        sort: shown.sort ?? null
      },
      from: step === 'review' ? 'documents' : 'select'
    });
    setPreviewIndex(null);
    setFiltersOpen(false);
    setStep('search');
  };
  const leaveSearchReview = () => {
    if (searchReview?.from === 'documents') {
      setStep('review');
      return;
    }
    setStep('select');
    setSearchBackCount(count => count + 1);
  };
  const changeSearch = () => {
    setStep('select');
    setChangeSearchCount(count => count + 1);
  };
  const handleSearchKept = saved => {
    setStep('select');
    setSearchReview(null);
    // Said here whoever opened the browser: the page shows no banner for a
    // kept search (its banner offers Undo for documents only).
    announce(t(SEARCH_KEPT_MESSAGES.get(saved.kind) ?? 'ifinderBrowser.outcome.searchUnchanged'));
    onSearchKept?.(saved);
  };

  /**
   * Ctrl/Cmd+Enter and "Add now" (frontend.md 1.8): one to three documents
   * and nothing the review would warn about are added at once; anything else
   * opens the review. An add that did not add everything opens the review
   * with its outcome, or with the failure and "Try again".
   */
  const addNow = async () => {
    const entries = selectionRef.current.entries;
    if (entries.length === 0 || adding.busy) return;
    if (!canAddWithoutReview(entries, destination)) {
      openReview();
      return;
    }
    const result = await adding.add(entries);
    if (result === 'partial' || result === 'error') {
      setPreviewIndex(null);
      setStep('review');
    }
  };

  const handleRootKeyDown = event => {
    if (!canAdd || !selectable || step !== 'select') return;
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.altKey) return;
    if (selectionRef.current.count === 0) return;
    event.preventDefault();
    event.stopPropagation();
    void addNow();
  };

  // Hits by index for the stable callbacks below. A tick records the profile
  // the hit was found in, which is not the chosen profile while a switch runs.
  const hitsRef = useRef(search.hits);
  hitsRef.current = search.hits;
  const hitsProfileRef = useRef(search.hitsProfileId);
  hitsProfileRef.current = search.hitsProfileId;
  const anchorRef = useRef(null);

  const disabledReasonOf = useCallback(
    hit => {
      if (hit.inProject) return 'inProject';
      // Browse only: nothing is picked, so nothing is refused (only "In project" is said).
      if (!selectable) return null;
      if (hit.selectable === false) return 'notSelectable';
      if (!selection.has(hit.documentId) && selection.remaining <= 0) return 'noRoom';
      return null;
    },
    [selection, selectable]
  );
  const isSelected = useCallback(hit => selection.has(hit.documentId), [selection]);

  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  const roomRef = useRef(destination.room ?? null);
  roomRef.current = destination.room ?? null;
  /** Whether the room was used up before the first change of the pending announcement; `null` between announcements. */
  const roomUsedUpBeforeRef = useRef(null);

  /**
   * Say a selection change once the user pauses ({@link SELECTION_ANNOUNCE_MS}).
   * When the changes since the last announcement took the project's last
   * free place, the same message ends with "No room left in the project."
   * (one message, not two; the usage meter has no live region of its own).
   *
   * @param {string} text
   * @param {{noteFull?: boolean}} [options] - `noteFull: false` for a message
   *   that already says the project is full ("Selected 3 of 5; the project is full.").
   */
  const announceSelection = useCallback(
    (text, { noteFull = true } = {}) => {
      clearTimeout(selectionAnnounceRef.current);
      if (roomUsedUpBeforeRef.current === null) {
        roomUsedUpBeforeRef.current = projectRoomUsedUp(selectionRef.current, roomRef.current);
      }
      selectionAnnounceRef.current = setTimeout(() => {
        const usedUpBefore = roomUsedUpBeforeRef.current;
        roomUsedUpBeforeRef.current = null;
        const usedUpNow = projectRoomUsedUp(selectionRef.current, roomRef.current);
        announce(
          noteFull && !usedUpBefore && usedUpNow
            ? `${text} ${t('ifinderBrowser.selection.announceFull')}`
            : text
        );
      }, SELECTION_ANNOUNCE_MS);
    },
    [announce, t]
  );

  /** A change of the selection: an earlier "Selection cleared." or restore note no longer holds. */
  const selectionChanged = useCallback(() => {
    setCleared(null);
    setRestoreMessages([]);
  }, []);

  const announceToggle = useCallback(
    (outcome, count) => {
      if (outcome === 'refused')
        announceSelection(t('ifinderBrowser.results.noRoom'), { noteFull: false });
      else if (outcome === 'added')
        announceSelection(t('ifinderBrowser.selection.announceSelected', { count }));
      else announceSelection(t('ifinderBrowser.selection.announceDeselected', { count }));
    },
    [announceSelection, t]
  );

  const onToggle = useCallback(
    (index, { shift } = {}) => {
      const hits = hitsRef.current;
      const hit = hits[index];
      const current = selectionRef.current;
      if (!hit) return;
      if (hit.inProject) {
        // Space on a row already in the project: say why nothing changed.
        announceSelection(t('ifinderBrowser.results.inProject'));
        return;
      }
      if (hit.selectable === false) {
        // Space or a click on a row that cannot be added: say why nothing changed.
        announceSelection(t('ifinderBrowser.results.notSelectable'));
        return;
      }
      selectionChanged();
      if (shift && anchorRef.current !== null && anchorRef.current !== index) {
        const [from, to] = [Math.min(anchorRef.current, index), Math.max(anchorRef.current, index)];
        const range = hits.slice(from, to + 1).filter(canSelectHit);
        const { added, refusedForRoom } = current.addMany(range, hitsProfileRef.current);
        if (refusedForRoom > 0) {
          announceSelection(
            t('ifinderBrowser.selection.pageCapped', { selected: added, total: range.length }),
            { noteFull: false }
          );
        } else {
          announceSelection(
            t('ifinderBrowser.selection.announceSelected', { count: current.count + added })
          );
        }
        anchorRef.current = index;
        return;
      }
      anchorRef.current = index;
      const outcome = current.toggle(hit, hitsProfileRef.current);
      announceToggle(outcome, countAfterToggle(current.count, outcome));
    },
    [announceSelection, announceToggle, selectionChanged, t]
  );

  const onExtend = useCallback(
    index => {
      const hit = hitsRef.current[index];
      const current = selectionRef.current;
      if (!canSelectHit(hit) || current.has(hit.documentId)) return;
      selectionChanged();
      const outcome = current.toggle(hit, hitsProfileRef.current);
      announceToggle(outcome, current.count + (outcome === 'added' ? 1 : 0));
    },
    [announceToggle, selectionChanged]
  );

  /**
   * "Select all shown" and Ctrl/Cmd+A: every hit loaded so far that may be
   * selected (not in the project, not `selectable: false`), as many as fit.
   */
  const onSelectPage = useCallback(() => {
    const shown = hitsRef.current.filter(canSelectHit);
    const current = selectionRef.current;
    selectionChanged();
    const { added, refusedForRoom } = current.addMany(shown, hitsProfileRef.current);
    const selectedOfShown = shown.length - refusedForRoom;
    if (refusedForRoom > 0) {
      announceSelection(
        t('ifinderBrowser.selection.pageCapped', {
          selected: selectedOfShown,
          total: shown.length
        }),
        { noteFull: false }
      );
    } else {
      announceSelection(
        t('ifinderBrowser.selection.announceSelected', { count: current.count + added })
      );
    }
  }, [announceSelection, selectionChanged, t]);

  const previewOpen = previewIndex !== null;
  const previewOpenRef = useRef(previewOpen);
  previewOpenRef.current = previewOpen;

  const onPreview = useCallback(index => setPreviewIndex(index), []);
  const closePreview = useCallback(() => {
    clearTimeout(followTimerRef.current);
    returnFocusRef.current = previewIndex;
    setPreviewIndex(null);
  }, [previewIndex]);

  // Focus goes back to the row once the preview is gone (and the list is no
  // longer inert under a full-screen preview).
  useEffect(() => {
    if (previewIndex !== null || returnFocusRef.current === null) return;
    const index = returnFocusRef.current;
    returnFocusRef.current = null;
    listApiRef.current?.focusIndex(index);
  }, [previewIndex]);

  const onActiveChange = useCallback(
    index => {
      if (!previewOpen) return;
      clearTimeout(followTimerRef.current);
      followTimerRef.current = setTimeout(() => {
        // The preview may have closed, or the list been replaced, meanwhile.
        if (previewOpenRef.current) setPreviewIndex(index);
      }, PREVIEW_FOLLOW_MS);
    },
    [previewOpen]
  );

  // A new result list closes the preview of the old one.
  const [seenGeneration, setSeenGeneration] = useState(search.generation);
  if (seenGeneration !== search.generation) {
    setSeenGeneration(search.generation);
    setPreviewIndex(null);
  }
  useEffect(() => {
    clearTimeout(followTimerRef.current);
  }, [search.generation]);

  const handleProfileChange = profileId => {
    const { removed, previousProfileId } = search.setProfile(profileId);
    switchBackRef.current = null;
    setProfileGone(null);
    setScopeLost(false);
    if (removed.length > 0) {
      const count = chipsOf(removed).length;
      const note = {
        count,
        profileId,
        profileName: nameOf(profileId) ?? '',
        previousProfileId,
        removed
      };
      setSwitchNote(note);
      announce(t('ifinderBrowser.facets.removedOnSwitch', { count, profile: note.profileName }));
    } else {
      setSwitchNote(null);
    }
  };

  const switchBack = () => {
    if (!switchNote) return;
    search.restoreProfile({ profileId: switchNote.previousProfileId, filters: switchNote.removed });
    // Only a search that runs can be cancelled (none runs before the first search).
    switchBackRef.current = hasSearched ? switchNote : null;
    setSwitchNote(null);
    // "Switch back" goes with the note; focus to where the profile is chosen.
    (scopeButtonRef.current ?? queryRef.current)?.focus();
  };

  /**
   * The remedy of a search the server refused for a filter or a sort the
   * profile does not offer (`NOTICES[kind].action`): the hook searches again
   * at once. The notice and its button go with the new search, so focus
   * moves to the query field rather than to the document body.
   *
   * @param {'removeFilter'|'resetSort'} action
   */
  const handleNoticeAction = action => {
    if (action === 'removeFilter') search.removeSentFilter(mismatchedFilterIndexOf(search.error));
    else if (action === 'resetSort') search.resetSort();
    queryRef.current?.focus();
  };

  /**
   * Cancel of the slow notice: the search stops and the controls go back to
   * the results on screen (`search.cancel()`), but never to a profile the
   * listing no longer offers.
   *
   * - A profile switch undone this way never took effect, so its "filters
   *   were removed" note goes; a cancelled "Switch back" brings its note back.
   * - Focus moves to the query field once the reset is committed (the layout
   *   effect on `cancelCount`), so a screen reader reads the restored query,
   *   not the cancelled one. The notice and its button disappear, so focus
   *   would otherwise fall to the page.
   * - A reset is announced once, politely; a cancel that changed no control
   *   (a "Load more", the same search again) announces nothing.
   */
  const cancelSlow = () => {
    const chosenProfileId = search.profileId;
    const pendingNote = switchBackRef.current;
    switchBackRef.current = null;
    const isUsableProfile = id => !listing || listing.items.some(item => item.id === id);
    const reset = search.cancel({ isUsableProfile });
    if (reset && reset.inputs.profileId !== chosenProfileId) {
      setSwitchNote(pendingNote?.profileId === reset.inputs.profileId ? pendingNote : null);
    }
    setCancelCount(count => count + 1);
    if (reset) {
      announce(
        reset.from === 'shown'
          ? t('ifinderBrowser.announce.cancelled')
          : t('ifinderBrowser.announce.cancelledBeforeResults')
      );
    }
  };

  const handleClear = () => {
    setRestoreMessages([]);
    // The count goes with the token: after Undo the hook's count is not new until the next render.
    setCleared({ token: selection.clear(), count: selection.count });
    announceSelection(t('ifinderBrowser.selection.cleared'));
  };
  const handleUndoClear = () => {
    if (cleared && selection.undoClear(cleared.token)) {
      announceSelection(t('ifinderBrowser.selection.announceUndone', { count: cleared.count }));
    }
    setCleared(null);
  };
  const handleRemove = documentId => {
    const current = selectionRef.current;
    if (!current.has(documentId)) return;
    selectionChanged();
    current.remove(documentId);
    announceSelection(
      t('ifinderBrowser.selection.announceDeselected', { count: current.count - 1 })
    );
  };

  /** Restore the stored selection; resolves to the outcome for the footer's focus. */
  const handleRestore = async () => {
    restoreControllerRef.current?.abort();
    const controller = new AbortController();
    restoreControllerRef.current = controller;
    setRestoring(true);
    const outcome = await selection.acceptRestore({
      listing,
      projectId: destination.projectId ?? null,
      lang,
      signal: controller.signal
    });
    if (!aliveRef.current) return outcome;
    setRestoring(false);
    if (outcome.cancelled) return outcome;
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
    if (outcome.refusedForRoom > 0) {
      messages.push(t('ifinderBrowser.selection.restoreNoRoom', { count: outcome.refusedForRoom }));
    }
    if (outcome.error) messages.push(t('ifinderBrowser.selection.restoreFailed'));
    setRestoreMessages(messages);
    const said =
      outcome.restored > 0
        ? [t('ifinderBrowser.selection.restored', { count: outcome.restored })]
        : [];
    if (said.length + messages.length > 0) announce([...said, ...messages].join(' '));
    return outcome;
  };

  const handleDiscardRestore = () => {
    setRestoreMessages([]);
    selection.dismissRestore();
  };

  /** ↓ in the query field: into the list at row 1, when there is one. */
  const enterList = () => {
    if (hitsRef.current.length === 0) return false;
    listApiRef.current?.focusIndex(0);
    return true;
  };

  // ── which state to show ──
  const listingKind = listingKindOf(profiles, listing);
  const searchKind = noticeKindOf(search.error);
  const querySyntax = isQuerySyntaxError(search.error);
  const queryError = querySyntax ? t('ifinderBrowser.states.querySyntax') : null;
  const chips = chipsOf(search.filters);
  const previewHit = previewIndex !== null ? search.hits[previewIndex] : null;
  const { previewLayer, railShown } = layoutOf({
    narrow,
    previewShown: Boolean(previewHit),
    previewOpen
  });
  /** "Upload files instead": offered only when the caller can switch tabs. */
  const openUploadTab = () => onRequestTab('upload');
  const requestUpload = onRequestTab ? openUploadTab : undefined;
  /**
   * "Review and add (n)": the browser's own review step when the destination
   * can add (S6c), else the caller's (when it passes `onReview`).
   */
  const reviewEntries = () => onReview(selection.entries);
  const callerReview = onReview ? reviewEntries : undefined;
  const reviewSelection = canAdd ? openReview : callerReview;
  /** "Add now", the visible twin of Ctrl/Cmd+Enter: offered for 1–3 selected documents. */
  const offerAddNow =
    canAdd && selectable && selection.count > 0 && selection.count <= FAST_PATH_MAX;
  const profileNameOf = id => nameOf(id) ?? id ?? '';
  /**
   * The usage meter of the footer. While a saved search is edited it counts that
   * search as pending, with its current weight replaced; nothing is ticked then.
   */
  const usage = renderUsage?.(selection.count + (editingUsage?.replaces ?? 0), editingUsage);
  /**
   * "Keep this search" of the results header; none while a saved search is edited: its
   * "Save search" is the footer's primary action there.
   */
  // Without a selection the bar at the bottom keeps the search; the header offers it once.
  const headerKeepSearch =
    editing || !selectable ? undefined : canKeepSearch ? keepSearch : onKeepSearch;
  const inReview = canAdd && step === 'review';
  const inSearchReview = canKeepSearch && step === 'search' && searchReview !== null;
  /** A review step covers the results: the documents review or the search review. */
  const inStep = inReview || inSearchReview;
  // The restore offer waits until the browser can be searched in.
  const restoreOffer = listing && !listingKind && selectable ? selection.restoreOffer : null;
  const profileName = nameOf(search.ran?.profileId ?? search.profileId);
  const shownFolder = folderNodeOf(search.shown?.filters ?? []);
  const shownFolderExcluded = folderExcludedOf(search.shown?.filters ?? []);
  const countText = useMemo(
    () =>
      search.ran
        ? countTextOf(t, {
            q: search.ran.q,
            total: search.total,
            profileName,
            folder: shownFolder,
            folderExcluded: shownFolderExcluded
          })
        : '',
    [search.ran, search.total, profileName, shownFolder, shownFolderExcluded, t]
  );

  // One facet panel, mounted once: in the rail, behind "Filters (n)", or in the
  // phone's bottom sheet.
  const filterSheet = phone && filtersOpen && !railShown;
  // Focus goes back to "Filters" once the sheet is gone: while it is open the
  // button's container is inert, and focus() on an inert element does nothing.
  useEffect(() => {
    if (filterSheet || !returnToFiltersRef.current) return;
    returnToFiltersRef.current = false;
    filtersButtonRef.current?.focus();
  }, [filterSheet]);
  /** The facet panel; in the phone sheet it is titled by the sheet's heading. */
  const renderFacetPanel = titleRef => (
    <IFinderFacetPanel
      titleRef={titleRef}
      facets={config.config?.facets ?? []}
      blocks={search.facetBlocks}
      filters={search.filters}
      excludeModes={search.excludeModes}
      onToggle={search.toggleFilter}
      onExcludeChange={search.setFilterExclude}
      onDatePreset={search.setDatePreset}
      onReset={search.clearFilters}
      source={config.config?.source ?? null}
      configStatus={config.status}
      busy={search.status === 'loading'}
      valuesContext={{
        profileId: search.profileId,
        q: search.submittedQuery.trim(),
        lang
      }}
      folder={
        treeFacet
          ? {
              facet: treeFacet,
              tree: folderTree,
              onSelect: node => search.setTreeNode(treeFacet.id, node)
            }
          : null
      }
      addedFacets={addedFacets}
      addableFields={addableFields}
      onAddFacet={addFacet}
      onRemoveFacet={removeFacet}
    />
  );
  const facetPanel = hasSearched && (railShown || filtersOpen) && renderFacetPanel();

  const closeFilterSheet = () => {
    returnToFiltersRef.current = true;
    setFiltersOpen(false);
  };

  const filtersButton = !railShown && (
    <button
      ref={filtersButtonRef}
      type="button"
      aria-expanded={filtersOpen}
      aria-haspopup={phone ? 'dialog' : undefined}
      aria-controls={filtersOpen && !phone ? filtersPanelId : undefined}
      onClick={() => setFiltersOpen(open => !open)}
      className={`inline-flex items-center gap-1 px-3 ${CONTROL_HEIGHT_CLASS.toolbar} ${SECONDARY_BUTTON_CLASS}`}
    >
      <Icon name="funnel" size="sm" aria-hidden="true" />
      {t('ifinderBrowser.facets.open', { count: chips.length })}
    </button>
  );

  const preview = previewHit && (
    <IFinderPreviewPane
      hit={previewHit}
      profileId={search.hitsProfileId ?? search.profileId}
      profileName={nameOf(search.hitsProfileId) ?? profileName}
      selected={selection.has(previewHit.documentId)}
      disabledReason={disabledReasonOf(previewHit)}
      onToggleSelect={() => onToggle(previewIndex)}
      selectable={selectable}
      onClose={closePreview}
    />
  );

  return (
    // Below a usable height (400 % zoom) the browser scrolls as one page; the
    // list keeps a floor of 12rem instead of shrinking to nothing.
    // Ctrl/Cmd+Enter anywhere in the browser adds now or opens the review
    // (frontend.md 1.8). Taken in the capture phase, so the result list does
    // not also open the preview for it.

    <div
      onKeyDownCapture={handleRootKeyDown}
      className="relative flex h-full min-h-0 flex-col overflow-y-auto bg-surface text-fg"
    >
      {inReview && (
        <IFinderReview
          destination={destination}
          entries={selection.entries}
          profileNameOf={profileNameOf}
          adding={adding}
          renderUsage={renderUsage}
          onBack={backToSearch}
          onSubmit={entries => void adding.add(entries)}
          onRetry={() => void adding.retry()}
          onRemove={handleRemove}
          onRemoveMany={ids => selection.removeMany(ids)}
          onRetryFailed={() => void adding.retryFailed()}
          onRemoveFailed={() => adding.finish({ dropFailed: true })}
          onDone={() => adding.finish()}
          onKeepSearchInstead={canKeepSearch && search.shown ? keepSearch : undefined}
        />
      )}
      {inSearchReview && (
        <SearchReview
          destination={destination}
          definition={searchReview.definition}
          profileName={nameOf(searchReview.definition.profileId)}
          defaultProfileId={listing ? initialProfileOf(listing) : null}
          facetLabelOf={facetLabelOf}
          sortLabel={sortLabelOf(searchReview.definition)}
          lang={lang}
          renderUsage={renderUsage}
          backLabel={
            searchReview.from === 'documents'
              ? t('ifinderBrowser.review.backToDocuments', { count: selection.count })
              : t('ifinderBrowser.review.backToSearch')
          }
          onBack={leaveSearchReview}
          onChangeSearch={changeSearch}
          onSaved={handleSearchKept}
          onBusyChange={onBusyChange}
        />
      )}
      <div
        inert={previewLayer || filterSheet || undefined}
        hidden={inStep || undefined}
        className="flex min-h-0 flex-1 flex-col"
      >
        {listingKind ? (
          <div className="p-4">
            <IFinderStateNotice
              kind={listingKind}
              error={profiles.error}
              selectionCount={selection.count}
              onRetry={profiles.reload}
              onUploadInstead={requestUpload}
            />
          </div>
        ) : (
          <div
            ref={selectScrollRef}
            data-testid="ifinder-select-scroll"
            className={phone ? SELECT_SCROLL_CLASS.phone : SELECT_SCROLL_CLASS.own}
          >
            <div
              className={phone ? 'shrink-0 border-b border-line p-3' : 'border-b border-line p-3'}
            >
              {listing && (
                <IFinderQueryBar
                  listing={listing}
                  profileId={search.profileId}
                  onProfileChange={handleProfileChange}
                  query={search.query}
                  onQueryChange={search.setQuery}
                  onSubmit={search.submit}
                  queryError={queryError}
                  selectionCount={selection.count}
                  inputRef={queryRef}
                  scopeButtonRef={scopeButtonRef}
                  onArrowDown={enterList}
                />
              )}
            </div>
            {/* On a phone the row grows to the box's end (the sunken list fills it) but
                never shrinks below its cards: the box scrolls instead. */}
            <div className={phone ? 'flex shrink-0 grow' : 'flex min-h-48 flex-1'}>
              {railShown && facetPanel && (
                <aside className="min-h-0 w-62 shrink-0 overflow-y-auto border-r border-line p-3">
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
                    browsing={search.ran.q === ''}
                    onSortChange={search.setSort}
                    onSelectPage={selectable ? onSelectPage : undefined}
                    canSelectPage={search.hits.some(canSelectHit) && selection.remaining > 0}
                    onKeepSearch={headerKeepSearch}
                    keepSearchButtonRef={keepSearchButtonRef}
                    filtersButton={filtersButton}
                  />
                )}
                {!railShown && filtersOpen && !phone && facetPanel && (
                  <div id={filtersPanelId} className="border-y border-line p-3">
                    {facetPanel}
                  </div>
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
                {search.slow && (
                  <div className="mx-3 mb-2 flex items-center gap-2 text-sm text-fg-secondary">
                    <span>{t('ifinderBrowser.states.slow')}</span>
                    <button
                      type="button"
                      onClick={cancelSlow}
                      className={`px-2 py-1 ${LINK_BUTTON_CLASS}`}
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
                      onUploadInstead={requestUpload}
                      onAction={handleNoticeAction}
                    />
                  </div>
                )}
                {search.ran && search.status === 'ready' && search.total === 0 && (
                  <p className="px-3 py-6 text-center font-medium text-fg">
                    {noResultsTextOf(t, search.ran.q, profileName ?? '')}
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
                  compact={phone}
                  selectable={selectable}
                  scrollContainerRef={phone ? selectScrollRef : undefined}
                />
              </div>
              {preview && !previewLayer && <div className="flex w-96 shrink-0">{preview}</div>}
            </div>
          </div>
        )}
        {selectable ? (
          <IFinderSelectionBar
            entries={selection.entries}
            profileCount={selection.profiles.length}
            onRemove={handleRemove}
            onClear={handleClear}
            cleared={cleared !== null}
            onUndoClear={handleUndoClear}
            restoreOffer={restoreOffer}
            onRestore={handleRestore}
            onDiscardRestore={handleDiscardRestore}
            restoring={restoring}
            restoreMessages={restoreMessages}
            usage={usage}
            onReview={reviewSelection}
            reviewButtonRef={reviewButtonRef}
            onAddNow={offerAddNow ? () => void addNow() : undefined}
            adding={adding.busy}
            onCancel={onCancel}
          />
        ) : (
          <IFinderSearchEditBar
            usage={usage}
            onSave={canKeepSearch ? keepSearch : undefined}
            onCancel={onCancel}
            saveButtonRef={keepSearchButtonRef}
          />
        )}
      </div>
      {previewLayer && !inStep && <div className="absolute inset-0 z-30 flex">{preview}</div>}
      {filterSheet && facetPanel && !inStep && (
        <IFinderFilterSheet total={search.total} onClose={closeFilterSheet}>
          {renderFacetPanel}
        </IFinderFilterSheet>
      )}
    </div>
  );
}
