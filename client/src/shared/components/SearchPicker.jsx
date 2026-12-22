// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from './Icon';

/**
 * One entry of a picker.
 *
 * @typedef {Object} PickerOption
 * @property {string} id
 * @property {string} label
 * @property {string} [detail] - A second, quieter line.
 * @property {boolean} [disabled] - It cannot be picked now.
 */

/**
 * The `sectionsOf` of a flat list: one section without a heading, narrowed to
 * the options whose label or detail contains the search text.
 *
 * @param {PickerOption[]} options
 * @returns {(search: string) => Array<{id: string, options: PickerOption[]}>}
 */
export function flatSections(options) {
  return search => {
    const query = search.trim().toLowerCase();
    const found = query
      ? options.filter(option =>
          `${option.label} ${option.detail || ''}`.toLowerCase().includes(query)
        )
      : options;
    return found.length > 0 ? [{ id: 'all', options: found }] : [];
  };
}

/**
 * A picker's panel: a search field over a list of options, in sections. However
 * many options there are, it stays one height; the search narrows the list. One
 * option is picked (`multiple: false`) or several are ticked
 * (`multiple: true`). Shown inline (in a dialog) or in {@link SearchPicker}'s
 * popover.
 *
 * The search field is a combobox: the arrow keys move through the list,
 * Enter picks, Escape calls `onEscape`.
 *
 * @param {Object} props
 * @param {(search: string) => Array<{id: string, label?: string, options: PickerOption[]}>}
 *   props.sectionsOf - The sections that match a search text, without empty ones. Keep its
 *   identity between renders. {@link flatSections} makes one from a flat list.
 * @param {string[]} props.selectedIds - The picked (or ticked) ones.
 * @param {(id: string) => void} props.onPick - An option was picked or its tick flipped.
 * @param {boolean} [props.multiple=false] - Tick several instead of picking one.
 * @param {string} props.label - What is picked, for the search field and the list.
 * @param {{search?: string, noMatches?: string, empty?: string}} [props.texts] - The
 *   placeholder of the search field, and what the empty list says.
 * @param {string} [props.icon] - An icon before each option (not with ticks).
 * @param {string} [props.hint] - A line above the search field.
 * @param {string} [props.footer] - A line below the list (e.g. a limit reached).
 * @param {() => void} [props.onEscape] - Escape was pressed in the search field.
 * @param {(event: KeyboardEvent) => void} [props.onTab] - Tab was pressed in the search field.
 * @param {boolean} [props.focusOnMount=false] - Focus the search field on mount.
 * @param {boolean} [props.disabled=false]
 * @param {string} [props.testId='search-picker']
 * @param {string} [props.className] - The panel's frame.
 * @returns {JSX.Element}
 */
export function SearchPickerPanel({
  sectionsOf,
  selectedIds,
  onPick,
  multiple = false,
  label,
  texts = {},
  icon,
  hint,
  footer,
  onEscape,
  onTab,
  focusOnMount = false,
  disabled = false,
  testId = 'search-picker',
  className = 'rounded-xl border border-line bg-surface'
}) {
  const { t } = useTranslation();
  const baseId = useId();
  const listId = `${baseId}-list`;
  const optionId = id => `${baseId}-option-${id}`;
  const [search, setSearch] = useState('');
  // Start on the picked option, so Enter keeps it.
  const [activeId, setActiveId] = useState(() => (multiple ? null : (selectedIds[0] ?? null)));
  const searchRef = useRef(null);
  const listRef = useRef(null);

  const sections = useMemo(() => sectionsOf(search), [sectionsOf, search]);
  // The options in the order shown, for the arrow keys.
  const shown = useMemo(() => sections.flatMap(section => section.options), [sections]);
  const active = shown.find(option => option.id === activeId) || null;

  useEffect(() => {
    if (focusOnMount) searchRef.current?.focus();
  }, [focusOnMount]);

  // Keep the active option in view while the arrow keys move it.
  useEffect(() => {
    if (activeId === null) return;
    const node = [...(listRef.current?.querySelectorAll('[data-option-id]') || [])].find(
      option => option.dataset.optionId === activeId
    );
    node?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId]);

  const pick = option => {
    if (!disabled && !option.disabled) onPick(option.id);
  };

  const move = step => {
    if (shown.length === 0) return;
    const index = shown.findIndex(option => option.id === activeId);
    const next =
      index === -1
        ? step > 0
          ? 0
          : shown.length - 1
        : (index + step + shown.length) % shown.length;
    setActiveId(shown[next].id);
  };

  const handleKeyDown = event => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      move(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      move(-1);
    } else if (event.key === 'Enter') {
      // Never submit the form around the picker.
      event.preventDefault();
      if (active) pick(active);
    } else if (event.key === 'Escape' && onEscape) {
      // Close the picker, not the dialog or the menu it sits in.
      event.preventDefault();
      event.stopPropagation();
      onEscape();
    } else if (event.key === 'Tab') {
      onTab?.(event);
    }
  };

  return (
    <div className={className} data-testid={testId}>
      {hint && <p className="px-3 pt-3 text-xs text-fg-tertiary">{hint}</p>}
      {/* The search keeps the focus while the arrow keys move through the
          list, so the ring around it is the focus indicator. */}
      <div
        data-focus-frame
        className="flex items-center gap-2 px-3 py-2 border-b border-line rounded-t-xl focus-within:ring-2 focus-within:ring-inset focus-within:ring-focus"
      >
        <Icon name="search" size="sm" className="flex-none text-fg-tertiary" />
        <input
          ref={searchRef}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active ? optionId(active.id) : undefined}
          aria-label={label}
          value={search}
          onChange={event => {
            setSearch(event.target.value);
            setActiveId(null);
          }}
          onKeyDown={handleKeyDown}
          placeholder={texts.search || t('searchPicker.search', 'Search')}
          className="w-full bg-transparent border-0 p-1 text-sm text-fg placeholder-fg-subtle focus:outline-hidden focus:ring-0"
        />
      </div>
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label={label}
        aria-multiselectable={multiple || undefined}
        className="max-h-64 overflow-y-auto py-1"
      >
        {shown.length === 0 ? (
          <p className="px-3 py-2 text-sm text-fg-tertiary">
            {search.trim()
              ? texts.noMatches || t('searchPicker.noMatches', 'Nothing matches.')
              : texts.empty || t('searchPicker.empty', 'There is nothing to choose.')}
          </p>
        ) : (
          sections.map(section => (
            <div
              key={section.id}
              role={section.label ? 'group' : 'presentation'}
              aria-labelledby={section.label ? `${baseId}-section-${section.id}` : undefined}
            >
              {section.label && (
                <div
                  id={`${baseId}-section-${section.id}`}
                  className="px-3 pt-2 pb-1 text-xs font-medium text-fg-tertiary"
                >
                  {section.label}
                </div>
              )}
              {section.options.map(option => {
                const selected = selectedIds.includes(option.id);
                const unavailable = disabled || option.disabled === true;
                return (
                  // The options take no focus: the search field keeps it and
                  // points at the active one (`aria-activedescendant`), and
                  // its keys pick.
                  // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus
                  <div
                    key={option.id}
                    id={optionId(option.id)}
                    data-option-id={option.id}
                    role="option"
                    aria-selected={selected}
                    aria-disabled={unavailable || undefined}
                    // The search keeps the focus: a click picks without moving it.
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => pick(option)}
                    onMouseEnter={() => setActiveId(option.id)}
                    className={`mx-1 flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${
                      option.id === activeId ? 'bg-subtle' : ''
                    } ${unavailable ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
                  >
                    {multiple ? (
                      <span
                        aria-hidden="true"
                        className={`flex h-4 w-4 flex-none items-center justify-center rounded-sm border ${
                          selected ? 'border-primary bg-primary text-white' : 'border-line-control'
                        }`}
                      >
                        {selected && <Icon name="check" size="xs" className="text-white" />}
                      </span>
                    ) : (
                      icon && <Icon name={icon} size="sm" className="flex-none text-fg-tertiary" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-fg" title={option.label}>
                        {option.label}
                      </span>
                      {option.detail && (
                        <span className="block truncate text-xs text-fg-tertiary">
                          {option.detail}
                        </span>
                      )}
                    </span>
                    {!multiple && selected && (
                      <Icon name="check" size="sm" className="flex-none text-primary-fg" />
                    )}
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>
      {footer && (
        <p className="px-3 py-2 border-t border-line text-xs text-fg-tertiary">{footer}</p>
      )}
    </div>
  );
}

/**
 * A picker in a popover: {@link SearchPickerPanel}, opened from a trigger
 * button. Picking one option closes it (`multiple: false`); ticking several
 * keeps it open. Escape and a click outside close it.
 *
 * @param {Object} props - Those of {@link SearchPickerPanel}, and:
 * @param {(state: {open: boolean, triggerProps: Object}) => JSX.Element} props.renderTrigger -
 *   The button that opens the panel; spread `triggerProps` on it.
 * @param {'below'|'above'} [props.placement='below'] - Where the panel opens.
 * @param {string} [props.panelClassName] - Width and alignment of the panel.
 * @returns {JSX.Element}
 */
function SearchPicker({
  renderTrigger,
  placement = 'below',
  panelClassName = 'left-0 w-full min-w-[16rem]',
  onPick,
  multiple = false,
  disabled = false,
  ...panelProps
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const popoverRef = useRef(null);

  const close = useCallback(({ focusTrigger = true } = {}) => {
    setOpen(false);
    if (focusTrigger) triggerRef.current?.focus();
  }, []);

  // A click outside closes the panel and leaves the focus where it went.
  useEffect(() => {
    if (!open) return undefined;
    const handle = event => {
      if (rootRef.current && !rootRef.current.contains(event.target)) {
        close({ focusTrigger: false });
      }
    };
    document.addEventListener('mousedown', handle);
    return () => document.removeEventListener('mousedown', handle);
  }, [open, close]);

  // A panel opened near the edge of the page is scrolled into view whole.
  useEffect(() => {
    if (open) popoverRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [open]);

  return (
    <div className="relative" ref={rootRef}>
      {renderTrigger({
        open,
        triggerProps: {
          ref: triggerRef,
          type: 'button',
          onClick: () => (open ? close() : !disabled && setOpen(true)),
          disabled,
          'aria-haspopup': 'listbox',
          'aria-expanded': open
        }
      })}
      {open && (
        <div
          ref={popoverRef}
          className={`absolute z-50 ${
            placement === 'above' ? 'bottom-full mb-2' : 'top-full mt-1'
          } ${panelClassName}`}
        >
          <SearchPickerPanel
            {...panelProps}
            multiple={multiple}
            disabled={disabled}
            focusOnMount
            className="rounded-xl border border-line bg-surface-raised shadow-lg"
            onPick={id => {
              onPick(id);
              if (!multiple) close();
            }}
            onEscape={() => close()}
            onTab={() => close({ focusTrigger: false })}
          />
        </div>
      )}
    </div>
  );
}

export default SearchPicker;
