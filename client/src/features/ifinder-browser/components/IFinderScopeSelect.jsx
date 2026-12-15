// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useBrowserTranslation } from '../wording';
import Icon from '../../../shared/components/Icon';
import useOverlayStack from '../../../shared/hooks/useOverlayStack';
import { PRIMARY_TINT_CLASS } from './toneClasses';

/**
 * The "Search in" part of the search box: the sunken fill of mockup 2b (`bg-sunken`), from
 * the box's top to its bottom, its outer corners following the box's border radius (the
 * box's `rounded-md` minus its 1 px border). The box stacks below 640 px (the scope on
 * top, the top corners rounded) and is one row from 640 px up (the left corners rounded);
 * the query field's border is the divider, full height. The text tokens of the part
 * (`text-fg-muted-strong`, `text-fg`) are made for the sunken fill (docs/design-tokens.md).
 */
const SCOPE_PART_CLASS =
  'flex w-full min-w-0 items-center gap-1.5 self-stretch bg-sunken px-3 py-2 text-sm rounded-t-[calc(var(--radius-md)-1px)] sm:w-auto sm:rounded-tr-none sm:rounded-l-[calc(var(--radius-md)-1px)] pointer-coarse:min-h-11';

/** The check mark of the chosen profile: primary-600, primary-300 in dark mode. */
const CHOSEN_CHECK_CLASS = 'text-indigo-600 dark:text-indigo-300'; // palette-ok: no token has primary-600/primary-300 (text-primary-fg is primary-600/primary-400)

/**
 * The profiles of the listing in the order the popup shows them: the user's
 * default first (group "Your default"), then the others (group "Profiles"),
 * each narrowed by the typed filter (case-insensitive, anywhere in the name).
 *
 * @param {import('../contract').IFinderProfileListing} listing
 * @param {string} filter
 * @returns {{defaults: Array<{id: string, name: string}>, others: Array<{id: string, name: string}>}}
 */
export function scopeGroupsOf(listing, filter = '') {
  const needle = filter.trim().toLocaleLowerCase();
  const matches = item => !needle || item.name.toLocaleLowerCase().includes(needle);
  const defaultId = listing.defaultProfile ?? listing.items.find(item => item.isDefault)?.id;
  return {
    defaults: listing.items.filter(item => item.id === defaultId && matches(item)),
    others: listing.items.filter(item => item.id !== defaultId && matches(item))
  };
}

/**
 * "Search in": where the query runs (frontend.md 1.2, C2; mockup 2b).
 *
 * - One profile: the profile as text, nothing to choose.
 * - `fixed`: the profile as text with a lock and "Set by your administrator".
 * - Two or more: a button that opens a popup with a filter field (a
 *   combobox) and a listbox, "Your default" first, then "Profiles". ↑/↓ move,
 *   Enter picks, Escape closes only the popup (overlay stack), focus returns
 *   to the button. With documents selected, the popup says that switching
 *   keeps them.
 *
 * The active option scrolls into view as ↑/↓ move it; a filter that matches
 * nothing says "No profiles match".
 *
 * Profile names are the server's and render as text.
 *
 * @param {Object} props
 * @param {import('../contract').IFinderProfileListing} props.listing
 * @param {string|null} props.value - The profile searched in.
 * @param {(profileId: string) => void} props.onChange
 * @param {number} props.selectionCount
 * @param {import('react').RefObject<HTMLButtonElement>} [props.buttonRef] - The button that
 *   opens the popup ("Switch back" returns focus to it).
 * @returns {JSX.Element|null}
 */
export default function IFinderScopeSelect({
  listing,
  value,
  onChange,
  selectionCount,
  buttonRef: givenButtonRef
}) {
  const { t } = useBrowserTranslation();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [active, setActive] = useState(0);
  const buttonRef = useRef(null);
  const inputRef = useRef(null);
  const popupRef = useRef(null);
  const labelId = useId();
  const listId = useId();
  const optionId = useId();
  const defaultsId = useId();
  const othersId = useId();

  const current = listing.items.find(item => item.id === value) ?? null;
  const groups = useMemo(() => scopeGroupsOf(listing, filter), [listing, filter]);
  const options = [...groups.defaults, ...groups.others];

  const close = (returnFocus = true) => {
    setOpen(false);
    setFilter('');
    if (returnFocus) buttonRef.current?.focus();
  };
  useOverlayStack(open, () => close());

  useEffect(() => {
    if (!open) return undefined;
    inputRef.current?.focus();
    const onPointerDown = event => {
      if (!popupRef.current?.contains(event.target) && !buttonRef.current?.contains(event.target)) {
        close(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  // Keep the active option in view while ↑/↓ move it through a long list.
  useEffect(() => {
    if (!open) return;
    const node = document.getElementById(`${optionId}-${active}`);
    node?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active, optionId]);

  if (listing.items.length === 0) return null;

  const label = (
    <span id={labelId} className="shrink-0 text-fg-muted-strong">
      {t('ifinderBrowser.scope.label')}
    </span>
  );

  if (listing.items.length === 1 || listing.fixed) {
    return (
      <div className={`shrink ${SCOPE_PART_CLASS}`}>
        {listing.fixed && (
          <Icon
            name="lock-closed"
            size="sm"
            className="shrink-0 text-fg-muted"
            aria-hidden="true"
          />
        )}
        {label}
        <span className="min-w-0 truncate font-medium text-fg">
          {current?.name ?? listing.items[0].name}
        </span>
        {listing.fixed && (
          // Below md the row has no room for the note; a screen reader still reads it.
          <span className="sr-only shrink-0 text-xs text-fg-tertiary md:not-sr-only">
            {t('ifinderBrowser.scope.fixed')}
          </span>
        )}
      </div>
    );
  }

  const choose = option => {
    if (option.id !== value) onChange(option.id);
    close();
  };

  const onInputKeyDown = event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive(index => (options.length ? (index + step + options.length) % options.length : 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (options[active]) choose(options[active]);
    } else if (event.key === 'Tab') {
      close(false);
    }
  };

  const renderOption = (option, index) => (
    // Clicked with the mouse; the keyboard picks through the filter field (combobox).
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events
    <li
      key={option.id}
      id={`${optionId}-${index}`}
      role="option"
      aria-selected={option.id === value}
      onClick={() => choose(option)}
      onMouseMove={() => setActive(index)}
      className={`flex cursor-pointer items-center justify-between gap-2 rounded px-3 py-2 text-sm pointer-coarse:min-h-11 ${
        index === active ? PRIMARY_TINT_CLASS : ''
      }`}
    >
      <span className="text-fg">{option.name}</span>
      {option.id === value && (
        <Icon name="check" size="sm" className={CHOSEN_CHECK_CLASS} aria-hidden="true" />
      )}
    </li>
  );

  return (
    <div className="relative flex shrink-0">
      <button
        ref={node => {
          buttonRef.current = node;
          if (givenButtonRef) givenButtonRef.current = node;
        }}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          setActive(0);
          if (open) close();
          else setOpen(true);
        }}
        className={`sm:max-w-[18rem] hover:bg-sunken-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none focus-visible:ring-inset ${SCOPE_PART_CLASS}`}
      >
        {label}
        <span className="truncate font-medium text-fg">{current?.name}</span>
        <Icon name="chevron-down" size="sm" className="text-fg-muted" aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={popupRef}
          className="absolute top-full left-0 z-20 mt-1 w-80 max-w-[90vw] rounded-md border border-subtle-strong bg-surface p-2 shadow-lg"
        >
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={options[active] ? `${optionId}-${active}` : undefined}
            aria-label={t('ifinderBrowser.scope.filter')}
            placeholder={t('ifinderBrowser.scope.filter')}
            value={filter}
            onChange={event => {
              setFilter(event.target.value);
              setActive(0);
            }}
            onKeyDown={onInputKeyDown}
            className="mb-2 w-full rounded-md border border-line-control bg-control px-2 py-1.5 text-sm text-fg pointer-coarse:min-h-11"
          />
          <ul
            id={listId}
            role="listbox"
            aria-labelledby={labelId}
            className="max-h-72 overflow-y-auto"
          >
            {groups.defaults.length > 0 && (
              <li role="presentation">
                <span
                  id={defaultsId}
                  className="block px-3 pt-1 pb-1 text-xs font-semibold text-fg-tertiary uppercase"
                >
                  {t('ifinderBrowser.scope.yourDefault')}
                </span>
                <ul role="group" aria-labelledby={defaultsId}>
                  {groups.defaults.map((option, index) => renderOption(option, index))}
                </ul>
              </li>
            )}
            {groups.others.length > 0 && (
              <li role="presentation">
                <span
                  id={othersId}
                  className="block px-3 pt-2 pb-1 text-xs font-semibold text-fg-tertiary uppercase"
                >
                  {t('ifinderBrowser.scope.profiles')}
                </span>
                <ul role="group" aria-labelledby={othersId}>
                  {groups.others.map((option, index) =>
                    renderOption(option, index + groups.defaults.length)
                  )}
                </ul>
              </li>
            )}
          </ul>
          {options.length === 0 && (
            <p className="px-3 py-2 text-sm text-fg-secondary">
              {t('ifinderBrowser.scope.noMatch')}
            </p>
          )}
          {selectionCount > 0 && (
            <p className="mt-2 border-t border-subtle-strong px-3 pt-2 text-xs text-fg-tertiary">
              {t('ifinderBrowser.scope.keepsSelection', { count: selectionCount })}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
