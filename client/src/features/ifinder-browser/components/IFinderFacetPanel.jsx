// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useBrowserTranslation } from '../wording';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import IFinderFacetValues, { FacetCheckbox } from './IFinderFacetValues';
import IFinderTree from './IFinderTree';
import IFinderAddFilter from './IFinderAddFilter';
import {
  HEADER_ICON_BUTTON_CLASS,
  HEADER_ICON_BUTTON_IDLE_CLASS,
  HEADER_ICON_BUTTON_PRESSED_CLASS,
  LINK_BUTTON_CLASS
} from './buttonClasses';
import { ERROR_TEXT_CLASS } from './toneClasses';
import { datePresetLabel, rangeLabelOf } from './IFinderFilterChips';
import {
  ADDED_DATE_PRESETS,
  ADDED_FILTERS_MAX,
  FACET_VALUES_SHOWN,
  FILTER_VALUES_MAX
} from '../config';
import {
  folderNodeOf,
  groupExcludesOf,
  hasGroupFilter,
  isKnownDatePreset,
  termGroupFilterOf
} from '../filters';

/**
 * What the exclude toggle announces (plan S13, decision 2.4-16), by the kind
 * of group, whether something is ticked in it, and its new mode. Exported so
 * the i18n test checks every key in both languages.
 */
export const EXCLUDE_ANNOUNCEMENT_KEYS = Object.freeze({
  terms: Object.freeze({
    ticked: Object.freeze({
      exclude: 'ifinderBrowser.facets.mode.excluded',
      include: 'ifinderBrowser.facets.mode.included'
    }),
    next: Object.freeze({
      exclude: 'ifinderBrowser.facets.mode.excludeNext',
      include: 'ifinderBrowser.facets.mode.includeNext'
    })
  }),
  folder: Object.freeze({
    ticked: Object.freeze({
      exclude: 'ifinderBrowser.facets.mode.folderExcluded',
      include: 'ifinderBrowser.facets.mode.folderIncluded'
    }),
    next: Object.freeze({
      exclude: 'ifinderBrowser.facets.mode.folderExcludeNext',
      include: 'ifinderBrowser.facets.mode.folderIncludeNext'
    })
  })
});

/**
 * The exclude toggle of a group's header (plan S13, decision 2.4-16; iFinder's
 * searchbar has the same funnel with a slash): a toggle button
 * (`aria-pressed`), named "Exclude ticked values" ("Exclude chosen folder" in
 * the Folder group) and described by the group's label, with the tooltip
 * "Exclude (is not)". Pressed, it takes the danger tint.
 *
 * @param {Object} props
 * @param {boolean} props.pressed - The group leaves out what is ticked in it.
 * @param {string} props.label - The accessible name.
 * @param {string} props.describedBy - The id of the group's label.
 * @param {(exclude: boolean) => void} props.onToggle - Called with the new mode.
 * @returns {JSX.Element}
 */
function ExcludeToggle({ pressed, label, describedBy, onToggle }) {
  const { t } = useBrowserTranslation();
  return (
    <button
      type="button"
      data-testid="ifinder-exclude-toggle"
      aria-pressed={pressed}
      aria-label={label}
      aria-describedby={describedBy}
      title={t('ifinderBrowser.facets.mode.tooltip')}
      onClick={() => onToggle(!pressed)}
      className={`${HEADER_ICON_BUTTON_CLASS} ${
        pressed ? HEADER_ICON_BUTTON_PRESSED_CLASS : HEADER_ICON_BUTTON_IDLE_CLASS
      }`}
    >
      <Icon name="funnel-slash" size="sm" aria-hidden="true" />
    </button>
  );
}

/**
 * The "not" badge beside the label of an excluding group: what the pressed
 * toggle means, in words, so colour is not the only sign. Screen readers hear
 * "(excluded)" as part of the heading's name instead of the bare "not".
 *
 * @returns {JSX.Element}
 */
function ExcludedBadge() {
  const { t } = useBrowserTranslation();
  return (
    <span
      data-testid="ifinder-excluded-badge"
      className="shrink-0 rounded bg-danger-subtle px-1.5 text-xs font-semibold tracking-normal text-danger-strong normal-case"
    >
      <span aria-hidden="true">{t('ifinderBrowser.facets.mode.badge')}</span>
      <span className="sr-only">{t('ifinderBrowser.facets.mode.badgeLabel')}</span>
    </span>
  );
}

/**
 * One facet group: its header row, and its body. The header row holds the
 * heading button that folds the group (`aria-expanded`; the label, the "not"
 * badge of an excluding group and the chevron), then, right-aligned and also
 * while the group is folded, the exclude toggle (plan S13) and an added
 * group's remove button (plan S14), in that order.
 *
 * @param {Object} props
 * @param {string} props.label
 * @param {boolean} props.initiallyOpen
 * @param {boolean} [props.open] - Controlled: the group's open state is the caller's (the
 *   folder facet keeps it for the browser's session); `initiallyOpen` is then unused.
 * @param {(open: boolean) => void} [props.onOpenChange] - With `open`: the heading was pressed.
 * @param {{pressed: boolean, label: string, onToggle: (exclude: boolean) => void}|null}
 *   [props.excludeToggle] - The exclude toggle; `null` shows none (a date group). Pressed,
 *   the heading shows the "not" badge.
 * @param {{label: string, onRemove: () => void}|null} [props.removeButton] - An added group's
 *   remove button; `null` shows none.
 * @param {import('react').ReactNode} [props.notice] - A message under the heading, shown also
 *   while the group is folded (the toggle could not change the group, finding 2 of S13).
 * @param {import('react').Ref<HTMLDivElement>} [props.groupRef] - The group's element.
 * @param {import('react').Ref<HTMLButtonElement>} [props.headingRef] - The heading button.
 * @param {import('react').ReactNode|((open: boolean) => import('react').ReactNode)} props.children -
 *   The body, or a function of whether the group is open (the folder tree loads only once
 *   its group is opened).
 * @returns {JSX.Element}
 */
function FacetGroup({
  label,
  initiallyOpen,
  open: controlledOpen,
  onOpenChange,
  excludeToggle = null,
  removeButton = null,
  notice = null,
  groupRef,
  headingRef,
  children
}) {
  const [ownOpen, setOwnOpen] = useState(initiallyOpen);
  const controlled = controlledOpen !== undefined;
  const open = controlled ? controlledOpen : ownOpen;
  const bodyId = useId();
  const labelId = useId();
  return (
    <div ref={groupRef} className="border-b border-line py-2">
      <div className="flex items-center gap-1">
        <h4 className="min-w-0 flex-1">
          <button
            ref={headingRef}
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={() => (controlled ? onOpenChange(!open) : setOwnOpen(value => !value))}
            className="flex w-full items-center justify-between gap-2 py-1 text-left text-xs font-semibold tracking-wide text-fg-secondary uppercase pointer-coarse:min-h-11"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <span id={labelId} className="min-w-0 break-words">
                {label}
              </span>
              {excludeToggle?.pressed && (
                <>
                  {' '}
                  <ExcludedBadge />
                </>
              )}
            </span>
            <Icon
              name={open ? 'chevron-up' : 'chevron-down'}
              size="sm"
              aria-hidden="true"
              className="shrink-0"
            />
          </button>
        </h4>
        {excludeToggle && <ExcludeToggle {...excludeToggle} describedBy={labelId} />}
        {removeButton && (
          <button
            type="button"
            onClick={removeButton.onRemove}
            aria-label={removeButton.label}
            title={removeButton.label}
            className={`${HEADER_ICON_BUTTON_CLASS} ${HEADER_ICON_BUTTON_IDLE_CLASS}`}
          >
            <Icon name="x-mark" size="sm" aria-hidden="true" />
          </button>
        )}
      </div>
      {notice}
      <div id={bodyId} hidden={!open}>
        {typeof children === 'function' ? children(open) : children}
      </div>
    </div>
  );
}

/**
 * A terms facet: the values of page 1 (at most {@link FACET_VALUES_SHOWN}),
 * and "Show more" when the server holds more (`hasMore`), which opens the
 * full list (E4). "Show less" unmounts with its click and gives focus back to
 * "Show more". A ticked value page 1 does not list (iFinder counts page 1 with
 * every filter, so an excluded value is gone from it) stays on top, ticked,
 * without a count: the ticks stay when a group is set to exclude (plan S13).
 * In an excluding group (`excluded`) the ticked values are struck through.
 * Unticking such a value takes its row off the list; the caller then moves
 * focus (`onUnlistedUntick`), so it does not fall to the page body.
 *
 * @param {Object} props
 * @param {Array<{value: string, label: string}>} props.chosen - The group's ticked values.
 * @param {boolean} props.excluded - The group leaves its ticked values out.
 * @param {(index: number) => void} props.onUnlistedUntick - A ticked value page 1 does not list
 *   was unticked; `index` is its row's place in the list, where the next row now is.
 */
function TermsFacet({
  facet,
  block,
  filters,
  chosen,
  excluded,
  isChecked,
  onToggle,
  onUnlistedUntick,
  valuesContext
}) {
  const { t } = useBrowserTranslation();
  const [expanded, setExpanded] = useState(false);
  const showMoreRef = useRef(null);
  const focusShowMoreRef = useRef(false);

  useEffect(() => {
    if (expanded || !focusShowMoreRef.current) return;
    focusShowMoreRef.current = false;
    showMoreRef.current?.focus();
  }, [expanded]);

  if (expanded) {
    return (
      <IFinderFacetValues
        facet={facet}
        filters={filters}
        chosen={chosen}
        excluded={excluded}
        isChecked={isChecked}
        onToggle={onToggle}
        onShowLess={() => {
          focusShowMoreRef.current = true;
          setExpanded(false);
        }}
        {...valuesContext}
      />
    );
  }
  const values = block?.values ?? [];
  const shown = values.slice(0, FACET_VALUES_SHOWN);
  const unlisted = chosen
    .filter(entry => !shown.some(value => value.value === entry.value))
    .map(entry => ({ ...entry, count: null }));
  return (
    <>
      <ul>
        {[...unlisted, ...shown].map((value, index) => (
          <FacetCheckbox
            key={value.value}
            value={value}
            checked={isChecked(value.value)}
            excluded={excluded}
            onChange={() => {
              if (index < unlisted.length && isChecked(value.value)) onUnlistedUntick(index);
              onToggle(value.value, value.label);
            }}
          />
        ))}
      </ul>
      {(block?.hasMore || values.length > shown.length) && (
        <button
          ref={showMoreRef}
          type="button"
          onClick={() => setExpanded(true)}
          className={`mt-1 ${LINK_BUTTON_CLASS}`}
        >
          {t('ifinderBrowser.facets.more')}
        </button>
      )}
    </>
  );
}

/**
 * The folder facet (plan S8): the caption "Counts include subfolders", and the
 * tree. The tree is on screen (`tree.activate()`) while the group is open
 * (the profile's `expanded`, a chosen folder, or a click on its heading) and
 * this panel is mounted; it asks nothing while the group is folded or the
 * phone's filter sheet is closed (`tree.deactivate()`). While the top level
 * loads the group says "Loading folders…". Whether the group is open is kept
 * with the tree (`groupOpen`), so it outlives the phone's filter sheet.
 *
 * @param {Object} props
 * @param {import('../contract').IFinderFacetConfig} props.facet
 * @param {ReturnType<typeof import('../hooks/useIFinderFolderTree').useIFinderFolderTree>} props.tree
 * @param {string[]|null} props.selectedNode
 * @param {boolean} props.excluded - The group leaves the chosen folder out (it is struck through).
 * @param {(node: string[]) => void} props.onSelect
 * @param {boolean} props.open - The group is open.
 * @param {import('react').MutableRefObject<boolean>} props.focusLostRef - Set to `true` when
 *   the facet leaves the page while focus is inside it; the panel then moves focus.
 * @param {() => void} props.onFocusLost - The focused folder left and no folder took focus.
 * @returns {JSX.Element}
 */
function TreeFacet({
  facet,
  tree,
  selectedNode,
  excluded,
  onSelect,
  open,
  focusLostRef,
  onFocusLost
}) {
  const { t } = useBrowserTranslation();
  const captionId = useId();
  const bodyRef = useRef(null);
  const { activate, deactivate } = tree;
  useEffect(() => {
    if (!open) return undefined;
    activate();
    return deactivate;
  }, [open, activate, deactivate]);
  // A layout cleanup runs while the facet is still on the page: whether focus
  // was in it is known only now (once it is gone, focus is on the page body).
  useLayoutEffect(() => {
    const body = bodyRef.current;
    return () => {
      if (body?.contains(document.activeElement)) focusLostRef.current = true;
    };
  }, [focusLostRef]);
  const root = tree.levelOf([]);
  return (
    <div ref={bodyRef}>
      <p id={captionId} className="px-1 text-xs text-fg-tertiary">
        {t('ifinderBrowser.tree.subfolderCounts')}
      </p>
      {root.items.length === 0 && root.status === 'loading' && (
        <p className="px-1 py-1 text-sm text-fg-tertiary">{t('ifinderBrowser.tree.loading')}</p>
      )}
      <IFinderTree
        label={facet.label}
        describedBy={captionId}
        tree={tree}
        selectedNode={selectedNode}
        excluded={excluded}
        onSelect={onSelect}
        onFocusLost={onFocusLost}
      />
    </div>
  );
}

/** The radio of a range no preset of the group stands for (a saved search's range). */
const CUSTOM_RANGE = 'custom';

/**
 * A date facet: "Any time" and the profile's presets as radios (v1 has
 * presets without counts, plan decision 13). Presets the browser cannot turn
 * into a range are left out.
 *
 * A range that none of the offered presets stands for (a saved search stores
 * the range only, so "Edit search" opens it without a preset) is one more
 * radio, checked: "Custom: since 2025-01-01". "Any time" is checked only
 * while the group has no range; choosing it or a preset replaces the range,
 * and the custom radio goes.
 *
 * @param {Object} props
 * @param {import('../contract').IFinderFacetConfig} props.facet
 * @param {{range: {from?: string, to?: string}, preset?: string}|null} props.filter - The
 *   group's date filter, or `null`.
 * @param {(preset: string|null) => void} props.onPreset
 * @returns {JSX.Element}
 */
function DateFacet({ facet, filter, onPreset }) {
  const { t } = useBrowserTranslation();
  const radioNameId = useId();
  const presets = (facet.presets ?? []).filter(isKnownDatePreset);
  const preset = filter?.preset ?? null;
  const custom = filter !== null && !presets.includes(preset);
  const options = [{ id: null, label: t('ifinderBrowser.facets.date.any') }].concat(
    presets.map(id => ({ id, label: datePresetLabel(t, id) })),
    custom
      ? [
          {
            id: CUSTOM_RANGE,
            custom: true,
            label: t('ifinderBrowser.facets.date.custom', {
              range: preset ? datePresetLabel(t, preset) : rangeLabelOf(t, filter.range)
            })
          }
        ]
      : []
  );
  let checkedId = null;
  if (custom) checkedId = CUSTOM_RANGE;
  else if (filter) checkedId = preset;
  return (
    <fieldset>
      <legend className="sr-only">{facet.label}</legend>
      <ul>
        {options.map(option => (
          <li key={option.id ?? 'any'}>
            <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-surface-muted pointer-coarse:min-h-11 dark:hover:bg-surface-muted/50">
              <input
                type="radio"
                name={radioNameId}
                checked={checkedId === option.id}
                onChange={() => {
                  // The custom range is shown, never chosen: it has no preset to set.
                  if (!option.custom) onPreset(option.id);
                }}
                className="h-4 w-4 border-line-control text-primary focus:ring-focus dark:bg-control"
              />
              <span className="text-fg">{option.label}</span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

/**
 * The filter rail (frontend.md 1.2, 1.11; mockup s2 ③): one group per facet
 * of the profile, in the profile's order. Terms facets list page 1's counts;
 * a date facet offers presets. The folder facet (kind `tree`, plan S8) comes
 * first as an `IFinderTree`, when the caller passes `folder`: not while
 * `capabilities.tree` is `false`, when the profile has no tree facet, or
 * after the folder call failed (`folder.tree.hidden`); a top level without
 * folders shows no group either, unless a folder is chosen.
 *
 * While the profile's config loads the panel lists nothing (it does not say
 * "no filters" yet); when it failed, it says the filters could not be loaded;
 * with `source: 'fallback'` it says the standard filters are shown. While a
 * search runs, the old counts stay, dimmed. "Reset" unmounts with its click
 * and gives focus to the panel's heading. So does the Folder group when it
 * goes while focus is in it (its folder call failed: then "The folders could
 * not be loaded." is announced too).
 *
 * @param {Object} props
 * @param {import('../contract').IFinderFacetConfig[]} props.facets
 * @param {import('../contract').IFinderFacetBlock[]|null} props.blocks - Page 1's counts.
 * @param {import('../filters').BrowserFilter[]} props.filters
 * @param {import('../filters').GroupModes} [props.excludeModes] - Each group's mode before
 *   anything is ticked in it (the search hook's `excludeModes`).
 * @param {(facetId: string, value: string, label: string) => void} props.onToggle
 * @param {(facetId: string, exclude: boolean) => boolean} [props.onExcludeChange] - The
 *   exclude toggle of a terms or folder group (plan S13, decision 2.4-16); without it no
 *   toggle is shown. Answers `false` when the group was left as it is (its filters hold too
 *   many values together).
 * @param {(facetId: string, preset: string|null) => void} props.onDatePreset
 * @param {() => void} props.onReset
 * @param {'ifinder'|'fallback'|null} props.source
 * @param {'idle'|'loading'|'ready'|'error'} [props.configStatus='ready'] - Of the profile config (E2).
 * @param {boolean} props.busy
 * @param {{profileId: string|null, q: string, lang?: string}} props.valuesContext - For E4.
 * @param {{facet: import('../contract').IFinderFacetConfig,
 *   tree: ReturnType<typeof import('../hooks/useIFinderFolderTree').useIFinderFolderTree>,
 *   onSelect: (node: string[]) => void}|null} [props.folder] - The folder facet; `null` hides it.
 * @param {import('react').RefObject<HTMLElement>} [props.titleRef] - The heading of the
 *   container that names the panel already (the phone filter sheet). The panel then shows
 *   no heading of its own, so "Filters" is not said twice, and "Reset" focuses that one.
 * @param {import('../contract').IFinderAddableField[]} [props.addedFacets] - The groups added
 *   through "+ Add filter" (plan S14), in the order they were added; shown after the profile's.
 * @param {import('../contract').IFinderAddableField[]} [props.addableFields] - The fields
 *   "+ Add filter" offers (E8's, less those added). Empty: no "+ Add filter".
 * @param {(field: import('../contract').IFinderAddableField) => void} [props.onAddFacet] - A field
 *   was chosen; without it the panel offers no "+ Add filter".
 * @param {(facetId: string) => void} [props.onRemoveFacet] - An added group's remove button.
 * @returns {JSX.Element}
 *
 * **Added groups (plan S14).** "+ Add filter" comes after the last group. A
 * chosen field becomes an open group at the end, and focus moves to its
 * heading; a terms group lists its values through E4 at once (no counts of
 * page 1), with the exclude toggle; a date group offers
 * {@link ADDED_DATE_PRESETS}. Its remove button ("Remove filter Author"), last
 * in its header row, takes the group, its filters and its mode away and gives
 * focus to "+ Add filter" (else to the panel's heading).
 *
 * **Include or exclude (plan S13, decision 2.4-16).** Every terms group and
 * the Folder group have an exclude toggle in their header row; a date group
 * has none. Pressed, the group leaves out what is ticked in it: its heading
 * shows "not", its ticked values (its chosen folder) are struck through, and
 * the chips read "not PDF" ("Not in: A › B"). Pressed while nothing is ticked,
 * it sets the mode for the next tick. Each press is announced; a terms group
 * whose filters hold more than {@link FILTER_VALUES_MAX} values together is
 * left as it is, and says so under its heading. At most {@link ADDED_FILTERS_MAX}
 * groups are added; then a note takes the button's place.
 */
export default function IFinderFacetPanel({
  facets,
  blocks,
  filters,
  excludeModes = {},
  onToggle,
  onExcludeChange,
  onDatePreset,
  onReset,
  source,
  configStatus = 'ready',
  busy,
  valuesContext,
  folder = null,
  titleRef,
  addedFacets = [],
  addableFields = [],
  onAddFacet,
  onRemoveFacet
}) {
  const { t } = useBrowserTranslation();
  const announce = useAnnounce();
  const headingId = useId();
  const ownHeadingRef = useRef(null);
  const headingRef = titleRef ?? ownHeadingRef;
  const focusHeading = () => headingRef.current?.focus();
  /** The Folder group left the page while focus was in it (set by `TreeFacet`). */
  const treeFocusLostRef = useRef(false);
  /** Each group's element and heading button, by facet id (focus targets). */
  const groupNodesRef = useRef(new Map());
  const headingNodesRef = useRef(new Map());
  const addButtonRef = useRef(null);
  /**
   * Where focus goes once the panel has rendered the change that caused it:
   * the heading of a group just added, "+ Add filter" after a group was
   * removed, or the row after an unticked value that left its group's list.
   *
   * @type {import('react').MutableRefObject<
   *   {to: 'heading', facetId: string}|{to: 'add'}|{to: 'row', facetId: string, index: number}|null>}
   */
  const pendingFocusRef = useRef(null);
  /**
   * The group whose exclude toggle could not merge its filters (too many values), with
   * those filters as they were then (`key`): the notice stands only while they are
   * unchanged, so Reset, a removed chip or an untick elsewhere takes it away.
   */
  const [refused, setRefused] = useState(null);
  const groupFiltersKeyOf = facetId =>
    JSON.stringify(filters.filter(filter => filter.facet === facetId));
  if (refused && refused.key !== groupFiltersKeyOf(refused.facetId)) setRefused(null);
  const refusedFacetId =
    refused && refused.key === groupFiltersKeyOf(refused.facetId) ? refused.facetId : null;
  const setRefusedFacetId = facetId =>
    setRefused(facetId ? { facetId, key: groupFiltersKeyOf(facetId) } : null);
  const nodeRef = (nodes, facetId) => node => {
    if (node) nodes.current.set(facetId, node);
    else nodes.current.delete(facetId);
  };
  const shown = facets.filter(facet => facet.kind === 'terms' || facet.kind === 'date');
  const blockOf = id => blocks?.find(block => block.id === id) ?? null;
  // The group's ticked values and whether it leaves them out (plan S13). A facet that holds
  // both an including and an excluding filter (a saved search stored through the API) shows
  // the including one; the excluding one is a chip.
  const groupOf = facetId => {
    const filter = termGroupFilterOf(filters, facetId);
    return {
      chosen: (filter?.values ?? []).map(value => ({
        value,
        label: filter.labels?.[value] ?? value
      })),
      exclude: groupExcludesOf(filters, facetId, excludeModes)
    };
  };
  // The toggle leaves a group as it is when its including and excluding filters together
  // hold more values than one filter may (`setFilterExclude` answers `false`): it says so.
  const changeExclude = (facet, exclude, kind) => {
    const ticked = hasGroupFilter(filters, facet.id);
    if (onExcludeChange(facet.id, exclude) === false) {
      setRefusedFacetId(facet.id);
      announce(
        t('ifinderBrowser.facets.mode.tooMany', { facet: facet.label, max: FILTER_VALUES_MAX })
      );
      return;
    }
    setRefusedFacetId(null);
    const keys = EXCLUDE_ANNOUNCEMENT_KEYS[kind][ticked ? 'ticked' : 'next'];
    announce(t(exclude ? keys.exclude : keys.include, { facet: facet.label }));
  };
  /** The exclude toggle of a group's header, or `null` without `onExcludeChange`. */
  const excludeToggleOf = (facet, exclude, kind = 'terms') =>
    onExcludeChange
      ? {
          pressed: exclude,
          label: t(
            kind === 'folder'
              ? 'ifinderBrowser.facets.mode.toggleFolder'
              : 'ifinderBrowser.facets.mode.toggle'
          ),
          onToggle: next => changeExclude(facet, next, kind)
        }
      : null;
  const toggleValue = (facet, value, label) => {
    if (refusedFacetId === facet.id) setRefusedFacetId(null);
    onToggle(facet.id, value, label);
  };
  const addFacet = field => {
    pendingFocusRef.current = { to: 'heading', facetId: field.id };
    onAddFacet(field);
    announce(t('ifinderBrowser.facets.add.added', { facet: field.label }));
  };
  const removeFacet = facet => {
    pendingFocusRef.current = { to: 'add' };
    if (refusedFacetId === facet.id) setRefusedFacetId(null);
    onRemoveFacet(facet.id);
    announce(t('ifinderBrowser.facets.add.removed', { facet: facet.label }));
  };
  const dateFilterOf = facetId =>
    filters.find(filter => filter.facet === facetId && filter.range) ?? null;
  const chosenFolder = folder ? folderNodeOf(filters, folder.facet.id) : null;
  const folderExcluded = folder ? groupExcludesOf(filters, folder.facet.id, excludeModes) : false;
  const folderRoot = folder && !folder.tree.hidden ? folder.tree.levelOf([]) : null;
  // Open as the user left it, else as the profile says, and always with a folder chosen.
  const folderOpen =
    folder?.tree.groupOpen ?? ((folder?.facet.expanded ?? true) || chosenFolder !== null);
  const folderShown =
    folderRoot !== null &&
    (folderRoot.status !== 'ready' || folderRoot.items.length > 0 || chosenFolder !== null);
  const folderHidden = folder?.tree.hidden ?? false;

  // Focus a change asked for, once the change is on the page: the heading of a
  // group just added, "+ Add filter" after a group was removed (else the panel's
  // heading), or, after an unticked value left its group's list, the row now in
  // its place (else the group's heading, else the panel's).
  useLayoutEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    if (pending.to === 'heading') {
      const heading = headingNodesRef.current.get(pending.facetId);
      if (!heading) return;
      pendingFocusRef.current = null;
      heading.focus();
      return;
    }
    pendingFocusRef.current = null;
    if (pending.to === 'add') {
      (addButtonRef.current ?? headingRef.current)?.focus();
      return;
    }
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const group = groupNodesRef.current.get(pending.facetId);
    const rows = group ? group.querySelectorAll('input[type="checkbox"]') : [];
    (
      rows[pending.index] ??
      headingNodesRef.current.get(pending.facetId) ??
      headingRef.current
    )?.focus();
  });

  const refusedNotice = facet =>
    refusedFacetId === facet.id ? (
      <p className={`mt-1 px-1 text-xs ${ERROR_TEXT_CLASS}`}>
        {t('ifinderBrowser.facets.mode.tooMany', { facet: facet.label, max: FILTER_VALUES_MAX })}
      </p>
    ) : null;

  /** One group added through "+ Add filter": open, with its remove button in its header row. */
  const renderAddedGroup = facet => {
    const groupProps = {
      label: facet.label,
      initiallyOpen: true,
      groupRef: nodeRef(groupNodesRef, facet.id),
      headingRef: nodeRef(headingNodesRef, facet.id),
      removeButton: {
        label: t('ifinderBrowser.facets.add.remove', { facet: facet.label }),
        onRemove: () => removeFacet(facet)
      }
    };
    if (facet.kind === 'date') {
      return (
        <FacetGroup key={facet.id} {...groupProps}>
          <DateFacet
            facet={{ ...facet, presets: ADDED_DATE_PRESETS }}
            filter={dateFilterOf(facet.id)}
            onPreset={preset => onDatePreset(facet.id, preset)}
          />
        </FacetGroup>
      );
    }
    const { chosen, exclude } = groupOf(facet.id);
    return (
      <FacetGroup
        key={facet.id}
        {...groupProps}
        notice={refusedNotice(facet)}
        excludeToggle={excludeToggleOf(facet, exclude)}
      >
        <IFinderFacetValues
          facet={facet}
          filters={filters}
          chosen={chosen}
          excluded={exclude}
          isChecked={value => chosen.some(entry => entry.value === value)}
          onToggle={(value, label) => toggleValue(facet, value, label)}
          focusOnMount={false}
          {...valuesContext}
        />
      </FacetGroup>
    );
  };

  // The Folder group went with focus in it: focus goes to the panel's heading
  // (not to the page body), and a failure is said.
  useLayoutEffect(() => {
    if (!treeFocusLostRef.current) return;
    treeFocusLostRef.current = false;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    headingRef.current?.focus();
    if (folderHidden) announce(t('ifinderBrowser.tree.failed'));
  });

  return (
    <section
      aria-labelledby={titleRef ? undefined : headingId}
      aria-busy={busy}
      className={busy ? 'opacity-70' : ''}
    >
      <div className={`flex items-center ${titleRef ? 'justify-end' : 'justify-between'}`}>
        {!titleRef && (
          <h3
            id={headingId}
            ref={ownHeadingRef}
            tabIndex={-1}
            className="text-sm font-semibold text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            {t('ifinderBrowser.facets.title')}
          </h3>
        )}
        {filters.length > 0 && (
          <button
            type="button"
            onClick={() => {
              onReset();
              focusHeading();
            }}
            className={LINK_BUTTON_CLASS}
          >
            {t('ifinderBrowser.facets.reset')}
          </button>
        )}
      </div>
      {source === 'fallback' && (
        <p className="mt-2 text-xs text-fg-tertiary">{t('ifinderBrowser.facets.fallback')}</p>
      )}
      {configStatus === 'error' && (
        <p className="mt-2 text-sm text-fg-secondary">{t('ifinderBrowser.facets.failed')}</p>
      )}
      {configStatus === 'ready' && shown.length === 0 && !folderShown && (
        <p className="mt-2 text-sm text-fg-tertiary">{t('ifinderBrowser.facets.none')}</p>
      )}
      {folderShown && (
        <FacetGroup
          key={folder.facet.id}
          label={folder.facet.label}
          initiallyOpen={folderOpen}
          open={folderOpen}
          onOpenChange={folder.tree.setGroupOpen}
          excludeToggle={excludeToggleOf(folder.facet, folderExcluded, 'folder')}
        >
          {open => (
            <TreeFacet
              facet={folder.facet}
              tree={folder.tree}
              selectedNode={chosenFolder}
              excluded={folderExcluded}
              onSelect={folder.onSelect}
              open={open}
              focusLostRef={treeFocusLostRef}
              onFocusLost={focusHeading}
            />
          )}
        </FacetGroup>
      )}
      {shown.map(facet => {
        if (facet.kind === 'date') {
          return (
            <FacetGroup key={facet.id} label={facet.label} initiallyOpen={facet.expanded ?? true}>
              <DateFacet
                facet={facet}
                filter={dateFilterOf(facet.id)}
                onPreset={preset => onDatePreset(facet.id, preset)}
              />
            </FacetGroup>
          );
        }
        const block = blockOf(facet.id);
        const { chosen, exclude } = groupOf(facet.id);
        if (!block?.values.length && chosen.length === 0) return null;
        return (
          <FacetGroup
            key={facet.id}
            label={facet.label}
            initiallyOpen={(facet.expanded ?? true) || chosen.length > 0}
            groupRef={nodeRef(groupNodesRef, facet.id)}
            headingRef={nodeRef(headingNodesRef, facet.id)}
            notice={refusedNotice(facet)}
            excludeToggle={excludeToggleOf(facet, exclude)}
          >
            <TermsFacet
              facet={facet}
              block={block}
              filters={filters}
              chosen={chosen}
              excluded={exclude}
              isChecked={value => chosen.some(entry => entry.value === value)}
              onToggle={(value, label) => toggleValue(facet, value, label)}
              onUnlistedUntick={index => {
                pendingFocusRef.current = { to: 'row', facetId: facet.id, index };
              }}
              valuesContext={valuesContext}
            />
          </FacetGroup>
        );
      })}
      {addedFacets.map(renderAddedGroup)}
      {onAddFacet && (
        <IFinderAddFilter
          fields={addableFields}
          onAdd={addFacet}
          limitReached={addedFacets.length >= ADDED_FILTERS_MAX}
          max={ADDED_FILTERS_MAX}
          buttonRef={addButtonRef}
        />
      )}
    </section>
  );
}
