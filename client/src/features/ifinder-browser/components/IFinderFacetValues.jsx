// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import { useBrowserTranslation } from '../wording';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { LINK_BUTTON_CLASS } from './buttonClasses';
import { ERROR_TEXT_CLASS } from './toneClasses';
import { useIFinderFacetValues } from '../hooks/useIFinderFacetValues';
import { noticeKindOf, noticeTitleOf } from '../errorStates';

/** No ticked value (a stable default, so the list is not rebuilt on every render). */
const NO_CHOSEN = Object.freeze([]);

/**
 * One facet value as a checkbox: the label as text, the count in tabular
 * numerals in the reader's number format; the accessible name says both
 * ("PDF, 64 documents"). A ticked value iFinder did not count on this page
 * (an excluded one, plan S13) has `count: null` and shows its label only.
 * A ticked value of an excluding group is struck through and keeps its tick;
 * its name says it too ("not PDF"), since a strike-through is not read out.
 *
 * @param {Object} props
 * @param {{value: string, label: string, count: number|null}} props.value
 * @param {boolean} props.checked
 * @param {boolean} [props.excluded=false] - The value's group leaves its ticked values out.
 * @param {() => void} props.onChange
 * @returns {JSX.Element}
 */
export function FacetCheckbox({ value, checked, excluded = false, onChange }) {
  const { t, i18n } = useBrowserTranslation();
  const counted = typeof value.count === 'number';
  const struck = excluded && checked;
  const name = struck
    ? t('ifinderBrowser.facets.excludedValue', { label: value.label })
    : value.label;
  return (
    <li>
      <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-surface-muted pointer-coarse:min-h-11 dark:hover:bg-surface-muted/50">
        <input
          type="checkbox"
          checked={checked}
          onChange={onChange}
          aria-label={
            counted ? t('ifinderBrowser.facets.value', { label: name, count: value.count }) : name
          }
          className="h-4 w-4 rounded border-line-control text-primary focus:ring-focus dark:bg-control"
        />
        <span
          data-excluded={struck || undefined}
          className={`min-w-0 flex-1 truncate text-fg ${struck ? 'line-through' : ''}`}
        >
          {value.label}
        </span>
        {counted && (
          <span aria-hidden="true" className="text-xs text-fg-tertiary tabular-nums">
            {new Intl.NumberFormat(i18n.language).format(value.count)}
          </span>
        )}
      </label>
    </li>
  );
}

/**
 * The text under the value list when E4 failed: the rate limit with its wait,
 * anything else "The values of this filter could not be loaded."
 *
 * @param {import('../contract').IFinderBrowserError} error
 * @param {(key: string, options?: Object) => string} t
 * @returns {string}
 */
function valuesErrorTextOf(error, t) {
  return noticeKindOf(error) === 'rateLimited'
    ? noticeTitleOf('rateLimited', { seconds: error.retryAfter ?? 0 }, t)
    : t('ifinderBrowser.facets.valuesFailed');
}

/**
 * Every value of one terms facet (E4), behind "Show more": a field narrows
 * them by their beginning, the list scrolls, "Show less" folds it again
 * (frontend.md 1.6). Loaded once on mount; counts are taken without the
 * facet's own filter.
 *
 * "Show more" unmounts with its click, so the value filter field takes focus
 * when this opens. A group added through "+ Add filter" (plan S14) shows this
 * list from the start, without "Show less", and leaves focus where the panel
 * puts it (`focusOnMount: false`). A failure is shown under the field and
 * announced through the page's one live region (`useAnnounce`, K15).
 *
 * A ticked value E4 does not list (a value of a saved search, one E4 cut off,
 * one the typed beginning leaves out) stays on top, ticked, without a count,
 * so it can be seen and unticked; in an excluding group it is struck through.
 * Unticking it takes its row off the list, and focus moves to the row now in
 * its place, else to the value filter field.
 *
 * @param {Object} props
 * @param {{id: string, label: string}} props.facet
 * @param {string|null} props.profileId
 * @param {string} props.q - The submitted query.
 * @param {import('../filters').BrowserFilter[]} props.filters
 * @param {string} [props.lang]
 * @param {Array<{value: string, label: string}>} [props.chosen=[]] - The group's ticked
 *   values; those E4 does not list are shown on top.
 * @param {boolean} [props.excluded=false] - The group leaves its ticked values out (they are
 *   struck through).
 * @param {(value: string) => boolean} props.isChecked
 * @param {(value: string, label: string) => void} props.onToggle
 * @param {() => void} [props.onShowLess] - "Show less"; without it the button is not shown.
 * @param {boolean} [props.focusOnMount=true] - The value filter field takes focus on mount.
 * @returns {JSX.Element}
 */
export default function IFinderFacetValues({
  facet,
  profileId,
  q,
  filters,
  lang,
  chosen = NO_CHOSEN,
  excluded = false,
  isChecked,
  onToggle,
  onShowLess,
  focusOnMount = true
}) {
  const { t } = useBrowserTranslation();
  const announce = useAnnounce();
  const inputId = useId();
  const inputRef = useRef(null);
  const values = useIFinderFacetValues({ profileId, facetId: facet.id, q, filters, lang });
  const { load, error } = values;
  const listRef = useRef(null);
  /** The place of an unticked unlisted row: focus goes to the row there once it is gone. */
  const pendingFocusRef = useRef(null);
  const unlisted = chosen
    .filter(entry => !values.items.some(item => item.value === entry.value))
    .map(entry => ({ ...entry, count: null }));
  const rows = [...unlisted, ...values.items];

  useLayoutEffect(() => {
    const index = pendingFocusRef.current;
    if (index === null) return;
    pendingFocusRef.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const boxes = listRef.current?.querySelectorAll('input[type="checkbox"]') ?? [];
    (boxes[index] ?? inputRef.current)?.focus();
  });

  useEffect(() => {
    load();
  }, [load]);

  // On mount: the field takes focus once, when "Show more" opens the list.
  useEffect(() => {
    if (focusOnMount) inputRef.current?.focus();
  }, [focusOnMount]);

  const errorText = error ? valuesErrorTextOf(error, t) : null;
  useEffect(() => {
    if (errorText) announce(errorText);
  }, [error, errorText, announce]);

  return (
    <div className="space-y-2">
      <input
        ref={inputRef}
        id={inputId}
        type="search"
        value={values.prefix}
        onChange={event => values.setPrefix(event.target.value)}
        aria-label={t('ifinderBrowser.facets.filterValues', { facet: facet.label })}
        placeholder={t('ifinderBrowser.facets.filterValues', { facet: facet.label })}
        className="w-full rounded-md border border-line-control bg-control px-2 py-1 text-sm text-fg pointer-coarse:min-h-11"
      />
      {values.status === 'loading' && values.items.length === 0 && (
        <p className="text-sm text-fg-tertiary">{t('ifinderBrowser.states.searching')}</p>
      )}
      {errorText && <p className={`text-sm ${ERROR_TEXT_CLASS}`}>{errorText}</p>}
      <ul
        ref={listRef}
        aria-busy={values.status === 'loading'}
        className={`max-h-64 overflow-y-auto ${values.status === 'loading' ? 'opacity-60' : ''}`}
      >
        {rows.map((value, index) => (
          <FacetCheckbox
            key={value.value}
            value={value}
            checked={isChecked(value.value)}
            excluded={excluded}
            onChange={() => {
              if (index < unlisted.length && isChecked(value.value)) {
                pendingFocusRef.current = index;
              }
              onToggle(value.value, value.label);
            }}
          />
        ))}
      </ul>
      {onShowLess && (
        <button type="button" onClick={onShowLess} className={LINK_BUTTON_CLASS}>
          {t('ifinderBrowser.facets.showLess')}
        </button>
      )}
    </div>
  );
}
