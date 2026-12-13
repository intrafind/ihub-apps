// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import IFinderFacetValues, { FacetCheckbox } from './IFinderFacetValues';
import IFinderTree from './IFinderTree';
import IFinderAddFilter from './IFinderAddFilter';
import { LINK_BUTTON_CLASS } from './buttonClasses';
import { ERROR_TEXT_CLASS, PRIMARY_TINT_CLASS } from './toneClasses';
import { CHIP_TEXT_CLASS, datePresetLabel } from './IFinderFilterChips';
import {
  ADDED_DATE_PRESETS,
  ADDED_FILTERS_MAX,
  FACET_VALUES_SHOWN,
  FILTER_VALUES_MAX
} from '../config';
import { folderNodeOf, isKnownDatePreset, termGroupFilterOf } from '../filters';

/**
 * One facet group: a heading button that folds it (`aria-expanded`), and its
 * body.
 *
 * @param {Object} props
 * @param {string} props.label
 * @param {boolean} props.initiallyOpen
 * @param {boolean} [props.open] - Controlled: the group's open state is the caller's (the
 *   folder facet keeps it for the browser's session); `initiallyOpen` is then unused.
 * @param {(open: boolean) => void} [props.onOpenChange] - With `open`: the heading was pressed.
 * @param {import('react').ReactNode} [props.actions] - Shown beside the heading (under it, from the
 *   start, when the row is too narrow, as in the rail), also while
 *   the group is folded (the "Include · Exclude" switch of a terms group, plan S13).
 * @param {import('react').ReactNode} [props.notice] - A message under the heading, shown also
 *   while the group is folded (the switch could not change the group, finding 2 of S13).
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
  actions = null,
  notice = null,
  groupRef,
  headingRef,
  children
}) {
  const [ownOpen, setOwnOpen] = useState(initiallyOpen);
  const controlled = controlledOpen !== undefined;
  const open = controlled ? controlledOpen : ownOpen;
  const bodyId = useId();
  return (
    <div ref={groupRef} className="border-b border-line py-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h4 className="min-w-0 grow basis-28">
          <button
            ref={headingRef}
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={() => (controlled ? onOpenChange(!open) : setOwnOpen(value => !value))}
            className="flex w-full items-center justify-between py-1 text-left text-xs font-semibold tracking-wide text-fg-secondary uppercase pointer-coarse:min-h-11"
          >
            {label}
            <Icon name={open ? 'chevron-up' : 'chevron-down'} size="sm" aria-hidden="true" />
          </button>
        </h4>
        {actions}
      </div>
      {notice}
      <div id={bodyId} hidden={!open}>
        {typeof children === 'function' ? children(open) : children}
      </div>
    </div>
  );
}

/**
 * The "Include · Exclude" switch of a terms group with ticked values (plan
 * S13, decision 2.4-16): two radios in one group, so it is one tab stop and
 * the arrow keys choose; its name says the group ("File type: keep or leave
 * out the ticked values"). The caller announces the change.
 *
 * @param {Object} props
 * @param {string} props.facetLabel
 * @param {boolean} props.exclude - The group leaves its ticked values out.
 * @param {(exclude: boolean) => void} props.onChange
 * @returns {JSX.Element}
 */
function ExcludeSwitch({ facetLabel, exclude, onChange }) {
  const { t } = useTranslation();
  const radioNameId = useId();
  const options = [
    { exclude: false, label: t('ifinderBrowser.facets.mode.include') },
    { exclude: true, label: t('ifinderBrowser.facets.mode.exclude') }
  ];
  return (
    <fieldset
      data-testid="ifinder-exclude-switch"
      className="flex shrink-0 rounded-md border border-line-control p-0.5 text-xs font-medium"
    >
      <legend className="sr-only">
        {t('ifinderBrowser.facets.mode.label', { facet: facetLabel })}
      </legend>
      {options.map(option => {
        const checked = option.exclude === exclude;
        return (
          <label
            key={String(option.exclude)}
            className={`inline-flex cursor-pointer items-center rounded px-2 py-0.5 has-focus-visible:ring-2 has-focus-visible:ring-focus pointer-coarse:min-h-11 ${
              checked
                ? `ring-1 ${PRIMARY_TINT_CLASS} ${CHIP_TEXT_CLASS}`
                : 'text-fg-secondary hover:bg-surface-muted dark:hover:bg-surface-muted/50'
            }`}
          >
            <input
              type="radio"
              name={radioNameId}
              checked={checked}
              onChange={() => onChange(option.exclude)}
              className="sr-only"
            />
            {option.label}
          </label>
        );
      })}
    </fieldset>
  );
}

/**
 * A terms facet: the values of page 1 (at most {@link FACET_VALUES_SHOWN}),
 * and "Show more" when the server holds more (`hasMore`), which opens the
 * full list (E4). "Show less" unmounts with its click and gives focus back to
 * "Show more". A ticked value page 1 does not list (iFinder counts page 1 with
 * every filter, so an excluded value is gone from it) stays on top, ticked,
 * without a count: the ticks stay when a group switches to Exclude (plan S13).
 * Unticking such a value takes its row off the list; the caller then moves
 * focus (`onUnlistedUntick`), so it does not fall to the page body.
 *
 * @param {Object} props
 * @param {Array<{value: string, label: string}>} props.chosen - The group's ticked values.
 * @param {(index: number) => void} props.onUnlistedUntick - A ticked value page 1 does not list
 *   was unticked; `index` is its row's place in the list, where the next row now is.
 */
function TermsFacet({
  facet,
  block,
  filters,
  chosen,
  isChecked,
  onToggle,
  onUnlistedUntick,
  valuesContext
}) {
  const { t } = useTranslation();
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
 * @param {(node: string[]) => void} props.onSelect
 * @param {boolean} props.open - The group is open.
 * @param {import('react').MutableRefObject<boolean>} props.focusLostRef - Set to `true` when
 *   the facet leaves the page while focus is inside it; the panel then moves focus.
 * @param {() => void} props.onFocusLost - The focused folder left and no folder took focus.
 * @returns {JSX.Element}
 */
function TreeFacet({ facet, tree, selectedNode, onSelect, open, focusLostRef, onFocusLost }) {
  const { t } = useTranslation();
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
        onSelect={onSelect}
        onFocusLost={onFocusLost}
      />
    </div>
  );
}

/**
 * A date facet: "Any time" and the profile's presets as radios (v1 has
 * presets without counts, plan decision 13). Presets the browser cannot turn
 * into a range are left out.
 */
function DateFacet({ facet, preset, onPreset }) {
  const { t } = useTranslation();
  const radioNameId = useId();
  const presets = (facet.presets ?? []).filter(isKnownDatePreset);
  const options = [{ id: null, label: t('ifinderBrowser.facets.date.any') }].concat(
    presets.map(id => ({ id, label: datePresetLabel(t, id) }))
  );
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
                checked={(preset ?? null) === option.id}
                onChange={() => onPreset(option.id)}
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
 * @param {(facetId: string, value: string, label: string) => void} props.onToggle
 * @param {(facetId: string, exclude: boolean) => boolean} [props.onExcludeChange] - The
 *   "Include · Exclude" switch of a terms group (plan S13); without it no switch is shown.
 *   Answers `false` when the group was left as it is (its filters hold too many values).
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
 * page 1), with the "Include · Exclude" switch once a value is ticked; a date
 * group offers {@link ADDED_DATE_PRESETS}. Its remove button ("Remove filter
 * Author") takes the group and its filters away and gives focus to "+ Add
 * filter" (else to the panel's heading). At most {@link ADDED_FILTERS_MAX}
 * groups are added; then a note takes the button's place.
 */
export default function IFinderFacetPanel({
  facets,
  blocks,
  filters,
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
  const { t } = useTranslation();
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
  /** The group whose "Include · Exclude" switch could not merge its filters (too many values). */
  const [refusedFacetId, setRefusedFacetId] = useState(null);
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
      exclude: filter?.exclude === true
    };
  };
  // The switch leaves a group as it is when its including and excluding filters together
  // hold more values than one filter may (`setFilterExclude` answers `false`): it says so.
  const changeExclude = (facet, exclude) => {
    if (onExcludeChange(facet.id, exclude) === false) {
      setRefusedFacetId(facet.id);
      announce(
        t('ifinderBrowser.facets.mode.tooMany', { facet: facet.label, max: FILTER_VALUES_MAX })
      );
      return;
    }
    setRefusedFacetId(null);
    announce(
      t(exclude ? 'ifinderBrowser.facets.mode.excluded' : 'ifinderBrowser.facets.mode.included', {
        facet: facet.label
      })
    );
  };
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
  const presetOf = facetId =>
    filters.find(filter => filter.facet === facetId && filter.range)?.preset ?? null;
  const chosenFolder = folder ? folderNodeOf(filters, folder.facet.id) : null;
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

  /** The "Include · Exclude" switch of a terms group with ticked values. */
  const excludeSwitchOf = (facet, chosen, exclude) =>
    onExcludeChange && chosen.length > 0 ? (
      <ExcludeSwitch
        facetLabel={facet.label}
        exclude={exclude}
        onChange={next => changeExclude(facet, next)}
      />
    ) : null;

  /** One group added through "+ Add filter": open, with its remove button. */
  const renderAddedGroup = facet => {
    const removeButton = (
      <button
        type="button"
        onClick={() => removeFacet(facet)}
        aria-label={t('ifinderBrowser.facets.add.remove', { facet: facet.label })}
        title={t('ifinderBrowser.facets.add.remove', { facet: facet.label })}
        className="inline-flex shrink-0 items-center justify-center rounded p-1 text-fg-muted hover:bg-surface-muted hover:text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none pointer-coarse:min-h-11 pointer-coarse:min-w-11 dark:hover:bg-surface-muted/50"
      >
        <Icon name="x-mark" size="sm" aria-hidden="true" />
      </button>
    );
    const groupProps = {
      label: facet.label,
      initiallyOpen: true,
      groupRef: nodeRef(groupNodesRef, facet.id),
      headingRef: nodeRef(headingNodesRef, facet.id)
    };
    if (facet.kind === 'date') {
      return (
        <FacetGroup key={facet.id} {...groupProps} actions={removeButton}>
          <DateFacet
            facet={{ ...facet, presets: ADDED_DATE_PRESETS }}
            preset={presetOf(facet.id)}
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
        actions={
          <div className="flex shrink-0 items-center gap-1">
            {excludeSwitchOf(facet, chosen, exclude)}
            {removeButton}
          </div>
        }
      >
        <IFinderFacetValues
          facet={facet}
          filters={filters}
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
        >
          {open => (
            <TreeFacet
              facet={folder.facet}
              tree={folder.tree}
              selectedNode={chosenFolder}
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
                preset={presetOf(facet.id)}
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
            actions={excludeSwitchOf(facet, chosen, exclude)}
          >
            <TermsFacet
              facet={facet}
              block={block}
              filters={filters}
              chosen={chosen}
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
