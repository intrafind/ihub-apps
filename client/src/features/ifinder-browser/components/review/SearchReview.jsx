// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useBrowserTranslation } from '../../wording';
import Icon from '../../../../shared/components/Icon';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import useOverlayStack from '../../../../shared/hooks/useOverlayStack';
import { searchIFinderDocuments } from '../../../../api/endpoints/ifinderBrowser';
import { browserErrorOf } from '../../contract';
import { chipsOf } from '../../filters';
import { displayTitleOf } from '../../format';
import {
  MAX_SEARCH_NAME_LENGTH,
  DEFAULT_MAX_RESULTS,
  defaultSearchNameOf,
  keepsOpenQuery,
  maxResultsChoicesOf,
  sampleRequestOf,
  savedSearchRefOf,
  searchLimitStateOf,
  usageOptionsOf,
  storedMaxResultsOf
} from '../../review/savedSearch';
import { LINK_BUTTON_CLASS } from '../buttonClasses';
import { PRIMARY_NOTE_CLASS } from '../toneClasses';
import { CHIP_TEXT_CLASS, chipLabelOf, chipValueOf } from '../IFinderFilterChips';
import { metaLineOf } from '../IFinderResultRow';
import { CheckLine, ReviewSubmit } from './ReviewChecks';

/** What is said when the best N moves the project into a limit state ("over" has a count). */
const LIMIT_STATE_KEYS = {
  fits: 'ifinderBrowser.review.limitFits',
  full: 'ifinderBrowser.review.limitFull'
};

/** The input class of the review's own fields (as the browser's selects). */
const FIELD_CLASS =
  'rounded-md border border-line-control bg-control px-2 py-1.5 text-sm text-fg pointer-coarse:min-h-11';

/**
 * The count and the top documents a search finds now (E7: E3 with
 * `limit: 5, facets: false`). It runs as the person keeping the search, is
 * never stored and never cached across people (security C41). `refresh()`
 * asks again; leaving the review cancels the request.
 *
 * @param {import('../../review/savedSearch').SearchDefinition} definition
 * @param {{projectId?: string|null, lang?: string, skip?: boolean}} options - `skip`: an
 *   open query has nothing to count.
 * @returns {{status: 'idle'|'loading'|'ready'|'error', total: number, hits: Object[],
 *   refresh: () => void}}
 */
function useSearchSample(definition, { projectId, lang, skip }) {
  const [round, setRound] = useState(0);
  const [state, setState] = useState({ status: skip ? 'idle' : 'loading', total: 0, hits: [] });
  useEffect(() => {
    if (skip) return undefined;
    const controller = new AbortController();
    searchIFinderDocuments({
      ...sampleRequestOf(definition, { projectId, lang }),
      signal: controller.signal
    }).then(
      page => {
        if (controller.signal.aborted) return;
        setState({ status: 'ready', total: page.total, hits: page.items });
      },
      error => {
        // A cancelled request (the review closed, a newer refresh) sets nothing.
        if (controller.signal.aborted || !browserErrorOf(error)) return;
        setState({ status: 'error', total: 0, hits: [] });
      }
    );
    return () => controller.abort();
  }, [definition, projectId, lang, skip, round]);
  const refresh = () => {
    setState(current => ({ ...current, status: 'loading' }));
    setRound(value => value + 1);
  };
  return { ...state, refresh };
}

/**
 * The search mode of the review (plan S7; UX 4.9 "This search, kept up to
 * date"; frontend.md F5): what the browser shows is kept as one saved search
 * (`ifinder-query`) that the project reads again each time it is asked.
 *
 * - **Definition**: the profile, the query (or "All documents"), each filter
 *   as its chip text, and the order; "Change search" goes back to the results.
 * - **Now**: "143 documents match now." and the top 5, from one E3 request
 *   (`useSearchSample`), with "Refresh count". A migrated search whose query
 *   is the chat's question shows a note instead: its documents depend on the
 *   question.
 * - **Best N**: "Documents the project uses each time" (1–100, 20 for a new
 *   search, the stored count when editing), and "Counts as 20 items of the
 *   project." (D-4: a search weighs its best N). The usage meter shows the
 *   search as pending; more than the room left disables the button and says
 *   why.
 * - **Name**: prefilled from the filter labels and the profile, never the
 *   query (K4); the stored name when editing.
 * - **Keep / Save**: `destination.saveSearch`. An edit that changes nothing
 *   sends nothing (`kind: 'unchanged'`).
 * - **A search that narrows** (`destination.searchUse: 'scope'`, a chat): the
 *   destination searches inside the search and gets no documents from it, so
 *   there is no best N, order or usage; one line says what attaching does.
 *
 * Focus goes to the heading when the step opens (as `IFinderReview`); Escape
 * and the back button leave it, except while the save runs. Everything said
 * goes through the page's one live region (`useAnnounce`, K15): the count
 * once it arrives, a failed save, and a best N that moves the project into
 * another limit state ({@link searchLimitStateOf}: fits, no room left after
 * it, over the limit), once per crossing.
 *
 * @param {Object} props
 * @param {import('../../destinations/projectDestination').ProjectDestination} props.destination
 * @param {import('../../review/savedSearch').SearchDefinition} props.definition - The search on
 *   screen when "Keep this search" was pressed; one object for the life of the step.
 * @param {string|null} props.profileName
 * @param {string|null} [props.defaultProfileId] - The profile the browser chose by itself.
 * @param {(facetId: string) => string} props.facetLabelOf
 * @param {string|null} props.sortLabel - The order's label in the profile.
 * @param {string} [props.lang]
 * @param {(pending: number, options?: {replaces?: number}) => import('react').ReactNode} [props.renderUsage] -
 *   The usage meter; `replaces` is the edited search's current weight.
 * @param {string} props.backLabel - "Back to search", "Back to these 12 documents".
 * @param {() => void} props.onBack
 * @param {() => void} props.onChangeSearch
 * @param {(saved: import('../../destinations/projectDestination').SearchSaved) => void} props.onSaved
 * @param {(busy: boolean) => void} [props.onBusyChange]
 * @returns {JSX.Element}
 */
export default function SearchReview({
  destination,
  definition,
  profileName,
  defaultProfileId = null,
  facetLabelOf,
  sortLabel,
  lang,
  renderUsage,
  backLabel,
  onBack,
  onChangeSearch,
  onSaved,
  onBusyChange
}) {
  const { t, i18n } = useBrowserTranslation();
  const announce = useAnnounce();
  const headingId = useId();
  const nameId = useId();
  const nameHintId = useId();
  const countId = useId();
  const countHintId = useId();
  const headingRef = useRef(null);
  const editing = destination.editing ?? null;
  const keep = editing?.ref ?? null;
  const open = keepsOpenQuery(definition, keep);
  const [maxResults, setMaxResults] = useState(() =>
    keep ? storedMaxResultsOf(keep) : DEFAULT_MAX_RESULTS
  );
  const [name, setName] = useState(() =>
    editing
      ? editing.name
      : defaultSearchNameOf(t, definition, {
          profileName,
          valueOf: chip => chipValueOf(t, chip)
        })
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const sample = useSearchSample(definition, {
    projectId: destination.projectId ?? null,
    lang,
    skip: open
  });
  useOverlayStack(true, saving ? null : onBack);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  // The count is said once it arrives (the first time and after "Refresh count").
  useEffect(() => {
    if (sample.status === 'ready') {
      announce(t('ifinderBrowser.review.matchesNow', { count: sample.total }));
    }
  }, [sample.status, sample.total, announce, t]);

  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  const chips = useMemo(() => chipsOf(definition.filters), [definition.filters]);
  const room = destination.searchRoom ?? Infinity;
  // The server refuses only a search that weighs more than the room allows;
  // an edited search that does not grow always fits (it frees its own weight).
  const over = maxResults > room && maxResults > (keep ? storedMaxResultsOf(keep) : 0);
  // The meter shows the project after the save: the search's best N pending,
  // and an edited search's current weight taken out, since saving replaces it.
  const usage = renderUsage?.(maxResults, usageOptionsOf(editing));
  const { state: limitState, excess } = searchLimitStateOf(maxResults, room);
  // A change of the best N that moves the project across a limit state is said
  // once; a change within the same state is not (the meter has no live region).
  const saidLimitStateRef = useRef(limitState);
  useEffect(() => {
    if (saidLimitStateRef.current === limitState) return;
    saidLimitStateRef.current = limitState;
    announce(
      limitState === 'over'
        ? t('ifinderBrowser.review.limitOver', { count: excess })
        : t(LIMIT_STATE_KEYS[limitState])
    );
  }, [limitState, excess, announce, t]);
  const sharingMembers = destination.sharing?.members ?? 0;
  // The destination searches inside the search: it takes no best N and no order.
  const narrows = destination.searchUse === 'scope';
  const query = definition.query.trim();

  const save = async () => {
    if (saving || over) return;
    const ref = savedSearchRefOf(definition, { maxResults, keep, defaultProfileId });
    const fallbackName = defaultSearchNameOf(t, definition, {
      profileName,
      valueOf: chip => chipValueOf(t, chip)
    });
    setSaving(true);
    setSaveError(null);
    onBusyChange?.(true);
    try {
      const saved = await destination.saveSearch({
        ref,
        name: name.trim().slice(0, MAX_SEARCH_NAME_LENGTH) || fallbackName
      });
      onBusyChange?.(false);
      onSaved(saved);
    } catch (error) {
      const message = destination.errorMessage?.(error) ?? t('ifinderBrowser.review.saveFailed');
      setSaveError(message);
      announce(message);
      setSaving(false);
      onBusyChange?.(false);
    }
  };

  return (
    <section
      aria-labelledby={headingId}
      className="flex min-h-0 flex-1 flex-col"
      data-testid="ifinder-search-review"
    >
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
        <button
          type="button"
          onClick={onBack}
          disabled={saving}
          className={`inline-flex items-center gap-1 px-2 py-1 ${LINK_BUTTON_CLASS}`}
        >
          <Icon name="arrow-left" size="sm" aria-hidden="true" />
          {backLabel}
        </button>
        <h3
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="text-base font-semibold text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          {editing ? t('ifinderBrowser.review.editHeading') : t('ifinderBrowser.review.search')}
        </h3>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">
        <div
          className={`rounded-md border px-3 py-2 ${PRIMARY_NOTE_CLASS}`}
          data-testid="ifinder-search-definition"
        >
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            {profileName && (
              <>
                <dt className="text-fg-secondary">
                  {t('ifinderBrowser.review.definitionProfile')}
                </dt>
                <dd className="text-fg [overflow-wrap:anywhere]">{profileName}</dd>
              </>
            )}
            <dt className="text-fg-secondary">{t('ifinderBrowser.review.definitionQuery')}</dt>
            <dd className="text-fg [overflow-wrap:anywhere]">
              {query ||
                (open
                  ? t('ifinderBrowser.review.definitionQuestion')
                  : t('ifinderBrowser.review.definitionAll'))}
            </dd>
            {chips.length > 0 && (
              <>
                <dt className="text-fg-secondary">
                  {t('ifinderBrowser.review.definitionFilters')}
                </dt>
                <dd>
                  <ul className="flex flex-wrap gap-1">
                    {chips.map(chip => {
                      const label = chipLabelOf(t, chip, facetLabelOf);
                      return (
                        <li
                          key={`${chip.facet}\u0000${label}`}
                          className={`rounded-full bg-surface px-2 py-0.5 ring-1 ${CHIP_TEXT_CLASS}`}
                        >
                          {label}
                        </li>
                      );
                    })}
                  </ul>
                </dd>
              </>
            )}
            {sortLabel && !narrows && (
              <>
                <dt className="text-fg-secondary">{t('ifinderBrowser.review.definitionSort')}</dt>
                <dd className="text-fg">{sortLabel}</dd>
              </>
            )}
          </dl>
          <button
            type="button"
            onClick={onChangeSearch}
            disabled={saving}
            className={`mt-2 px-1 ${LINK_BUTTON_CLASS}`}
          >
            {t('ifinderBrowser.review.changeSearch')}
          </button>
        </div>

        {open ? (
          <CheckLine tone="info" testId="ifinder-search-open-query">
            <span className="flex-1">{t('ifinderBrowser.review.openQuery')}</span>
          </CheckLine>
        ) : (
          <div className="space-y-2" data-testid="ifinder-search-now">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <p className="font-medium text-fg">
                {sample.status === 'ready' &&
                  t('ifinderBrowser.review.matchesNow', { count: sample.total })}
                {sample.status === 'loading' && t('ifinderBrowser.review.counting')}
                {sample.status === 'error' && t('ifinderBrowser.review.countFailed')}
              </p>
              {sample.status === 'ready' && (
                <span className="text-fg-tertiary">{t('ifinderBrowser.review.updatedNow')}</span>
              )}
              <button
                type="button"
                onClick={sample.refresh}
                disabled={sample.status === 'loading'}
                className={`inline-flex items-center gap-1 px-1 ${LINK_BUTTON_CLASS}`}
              >
                <Icon name="arrow-path" size="sm" aria-hidden="true" />
                {t('ifinderBrowser.review.refreshCount')}
              </button>
            </div>
            {sample.status === 'ready' && sample.hits.length > 0 && (
              <div>
                <h4 className="text-sm font-semibold text-fg">
                  {t('ifinderBrowser.review.topNow', { count: sample.hits.length })}
                </h4>
                <ol className="mt-1 space-y-1 text-sm">
                  {sample.hits.map(hit => (
                    <li key={hit.documentId} className="min-w-0">
                      <span className="block truncate text-fg">{displayTitleOf(hit, t)}</span>
                      <span className="block truncate text-xs text-fg-tertiary">
                        {metaLineOf(hit, i18n.language)}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        )}

        {narrows ? (
          <CheckLine tone="info" testId="ifinder-search-scope">
            <span className="flex-1">{t('ifinderBrowser.review.scopeHint')}</span>
          </CheckLine>
        ) : (
          <div className="space-y-1">
            <label htmlFor={countId} className="block text-sm font-medium text-fg">
              {t('ifinderBrowser.review.bestLabel')}
            </label>
            <select
              id={countId}
              value={maxResults}
              disabled={saving}
              aria-describedby={countHintId}
              onChange={event => setMaxResults(Number(event.target.value))}
              className={FIELD_CLASS}
            >
              {maxResultsChoicesOf(maxResults).map(choice => (
                <option key={choice} value={choice}>
                  {choice}
                </option>
              ))}
            </select>
            <p id={countHintId} className="text-sm text-fg-secondary">
              {t('ifinderBrowser.review.usesBest', { count: maxResults })}{' '}
              {t('ifinderBrowser.review.searchCounts', { count: maxResults })}
            </p>
          </div>
        )}

        <div className="space-y-2">
          {usage && !narrows && <div data-testid="ifinder-review-usage">{usage}</div>}
          {over && (
            <CheckLine tone="warning" testId="ifinder-search-over">
              <span className="flex-1">
                {t('ifinderBrowser.review.searchOver', { room: Math.max(0, room) })}
              </span>
            </CheckLine>
          )}
          {sharingMembers > 0 && (
            <CheckLine tone="info" testId="ifinder-review-sharing">
              <span>{t('ifinderBrowser.review.sharing', { count: sharingMembers })}</span>
            </CheckLine>
          )}
        </div>

        <div className="space-y-1">
          <label htmlFor={nameId} className="block text-sm font-medium text-fg">
            {t('ifinderBrowser.review.nameLabel')}
          </label>
          <input
            id={nameId}
            type="text"
            value={name}
            maxLength={MAX_SEARCH_NAME_LENGTH}
            disabled={saving}
            aria-describedby={nameHintId}
            onChange={event => setName(event.target.value)}
            className={`w-full ${FIELD_CLASS}`}
          />
          <p id={nameHintId} className="text-sm text-fg-secondary">
            {t('ifinderBrowser.review.nameHint')}
          </p>
        </div>

        {saveError && (
          <CheckLine tone="warning" testId="ifinder-search-save-error">
            <span className="flex-1">{saveError}</span>
          </CheckLine>
        )}

        <ReviewSubmit
          label={
            editing
              ? t('ifinderBrowser.review.saveSearch')
              : t('ifinderBrowser.review.submitSearch')
          }
          disabled={over}
          busy={saving}
          onClick={() => void save()}
        />
      </div>
    </section>
  );
}
