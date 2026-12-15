// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useBrowserTranslation } from '../wording';
import Icon from '../../../shared/components/Icon';
import useOverlayStack from '../../../shared/hooks/useOverlayStack';
import { LINK_BUTTON_CLASS } from './buttonClasses';
import { PRIMARY_TINT_CLASS } from './toneClasses';

/**
 * The fields that match what was typed into "+ Add filter": the typed text
 * anywhere in the label or the field id, ignoring case. An empty text matches
 * every field. The order of `fields` (E8's, by label) is kept.
 *
 * @param {import('../contract').IFinderAddableField[]} fields
 * @param {string} text
 * @returns {import('../contract').IFinderAddableField[]}
 *
 * @example
 * matchingFieldsOf([{ id: 'creators.keyword', label: 'Author', kind: 'terms' }], 'crea');
 * // [{ id: 'creators.keyword', label: 'Author', kind: 'terms' }]
 */
export function matchingFieldsOf(fields, text = '') {
  const needle = text.trim().toLocaleLowerCase();
  if (!needle) return fields;
  return fields.filter(
    field =>
      field.label.toLocaleLowerCase().includes(needle) ||
      field.id.toLocaleLowerCase().includes(needle)
  );
}

/**
 * "+ Add filter" below the last group of the filter panel (plan S14): a
 * button that opens a popup with a filter field (a combobox) and a listbox of
 * the fields E8 offers, each with its label and, as secondary text, its field
 * id. Typing narrows the list; ↑/↓ move the active option (it scrolls into
 * view), Enter or a click adds it, Escape closes only the popup (overlay
 * stack) and focus returns to the button, Tab closes it and moves on.
 *
 * With `limitReached` the button gives way to a note that says how many
 * filters can be added; nothing is shown when there is no field to add.
 *
 * Labels and field ids are the server's and render as text.
 *
 * @param {Object} props
 * @param {import('../contract').IFinderAddableField[]} props.fields - The fields not added yet.
 * @param {(field: import('../contract').IFinderAddableField) => void} props.onAdd - A field was
 *   chosen; the popup is closed and the caller moves focus (to the new group).
 * @param {boolean} props.limitReached - As many fields are added as one search may hold.
 * @param {number} props.max - That many.
 * @param {import('react').MutableRefObject<HTMLButtonElement|null>} [props.buttonRef] - The
 *   button, for the caller to give it focus (after an added group is removed).
 * @returns {JSX.Element|null}
 */
export default function IFinderAddFilter({ fields, onAdd, limitReached, max, buttonRef }) {
  const { t } = useBrowserTranslation();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const ownButtonRef = useRef(null);
  const inputRef = useRef(null);
  const popupRef = useRef(null);
  const listId = useId();
  const listLabelId = useId();
  const optionId = useId();

  const options = useMemo(() => matchingFieldsOf(fields, text), [fields, text]);

  const close = (returnFocus = true) => {
    setOpen(false);
    setText('');
    if (returnFocus) ownButtonRef.current?.focus();
  };
  useOverlayStack(open, () => close());

  useEffect(() => {
    if (!open) return undefined;
    inputRef.current?.focus();
    const onPointerDown = event => {
      if (
        !popupRef.current?.contains(event.target) &&
        !ownButtonRef.current?.contains(event.target)
      ) {
        close(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  // Keep the active option in view while ↑/↓ move it through a long list.
  useEffect(() => {
    if (!open) return;
    document.getElementById(`${optionId}-${active}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active, optionId]);

  if (limitReached) {
    return (
      <p data-testid="ifinder-add-filter-limit" className="mt-2 px-1 text-xs text-fg-tertiary">
        {t('ifinderBrowser.facets.add.limit', { count: max })}
      </p>
    );
  }
  if (fields.length === 0) return null;

  const choose = field => {
    setOpen(false);
    setText('');
    onAdd(field);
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

  return (
    <div className="relative mt-2">
      <button
        ref={node => {
          ownButtonRef.current = node;
          if (buttonRef) buttonRef.current = node;
        }}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          setActive(0);
          if (open) close();
          else setOpen(true);
        }}
        className={`inline-flex items-center gap-1 ${LINK_BUTTON_CLASS}`}
      >
        <Icon name="plus" size="sm" aria-hidden="true" />
        {t('ifinderBrowser.facets.add.button')}
      </button>
      {open && (
        // As wide as the filter column, never wider: a wider popup makes the
        // column scroll sideways and cuts off the group headings.
        <div
          ref={popupRef}
          data-testid="ifinder-add-filter-popup"
          className="absolute inset-x-0 top-full z-20 mt-1 rounded-md border border-subtle-strong bg-surface p-2 shadow-lg"
        >
          <span id={listLabelId} className="sr-only">
            {t('ifinderBrowser.facets.add.fields')}
          </span>
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={options[active] ? `${optionId}-${active}` : undefined}
            aria-label={t('ifinderBrowser.facets.add.filter')}
            placeholder={t('ifinderBrowser.facets.add.filter')}
            value={text}
            onChange={event => {
              setText(event.target.value);
              setActive(0);
            }}
            onKeyDown={onInputKeyDown}
            className="mb-2 w-full rounded-md border border-line-control bg-control px-2 py-1.5 text-sm text-fg pointer-coarse:min-h-11"
          />
          <ul
            id={listId}
            role="listbox"
            aria-labelledby={listLabelId}
            className="max-h-64 overflow-y-auto"
          >
            {options.map((field, index) => (
              // Clicked with the mouse; the keyboard picks through the filter field (combobox).
              // eslint-disable-next-line jsx-a11y/click-events-have-key-events
              <li
                key={field.id}
                id={`${optionId}-${index}`}
                role="option"
                aria-selected={index === active}
                onClick={() => choose(field)}
                onMouseMove={() => setActive(index)}
                className={`flex cursor-pointer flex-col rounded px-3 py-1.5 text-sm pointer-coarse:min-h-11 ${
                  index === active ? PRIMARY_TINT_CLASS : ''
                }`}
              >
                <span className="break-words text-fg">{field.label}</span>
                {field.label !== field.id && (
                  <span className="truncate text-xs text-fg-tertiary">{field.id}</span>
                )}
              </li>
            ))}
          </ul>
          {options.length === 0 && (
            <p className="px-3 py-2 text-sm text-fg-secondary">
              {t('ifinderBrowser.facets.add.noMatch')}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
