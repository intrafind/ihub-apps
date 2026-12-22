// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from './Icon';
import SearchPicker, { flatSections } from './SearchPicker';

/**
 * A form field that holds one of many options: it shows the chosen one and
 * opens a searchable list. For a long list, where a native select would fill
 * the screen.
 *
 * @param {Object} props
 * @param {string} [props.id] - Id of the button, to move the focus to it.
 * @param {string} props.label
 * @param {import('./SearchPicker').PickerOption[]} props.options
 * @param {string} props.value - The id of the chosen option.
 * @param {(id: string) => void} props.onChange
 * @param {string} [props.placeholder] - Shown while nothing is chosen.
 * @param {{search?: string, noMatches?: string, empty?: string}} [props.texts]
 * @param {string} [props.error]
 * @param {string} [props.testId]
 * @returns {JSX.Element}
 */
export function SelectPickerField({
  id,
  label,
  options,
  value,
  onChange,
  placeholder,
  texts,
  error,
  testId
}) {
  const generatedId = useId();
  const buttonId = id || generatedId;
  const sectionsOf = useMemo(() => flatSections(options), [options]);
  const chosen = options.find(option => option.id === value) || null;
  return (
    <div data-testid={testId}>
      <span id={`${buttonId}-label`} className="block text-sm font-medium text-fg">
        {label}
      </span>
      <SearchPicker
        sectionsOf={sectionsOf}
        selectedIds={chosen ? [chosen.id] : []}
        // Picking what is already chosen changes nothing.
        onPick={picked => picked !== value && onChange(picked)}
        label={label}
        texts={texts}
        renderTrigger={({ triggerProps }) => (
          <button
            {...triggerProps}
            id={buttonId}
            aria-labelledby={`${buttonId}-label ${buttonId}-value`}
            aria-describedby={error ? `${buttonId}-error` : undefined}
            className={`mt-1 flex w-full items-center gap-2 rounded-lg border bg-control px-3 py-2 text-left text-sm text-fg hover:bg-control-hover focus:outline-hidden focus:border-focus focus:ring-2 focus:ring-focus ${
              error ? 'border-danger' : 'border-line-control'
            }`}
          >
            <span
              id={`${buttonId}-value`}
              className={`min-w-0 flex-1 truncate ${chosen ? '' : 'text-fg-tertiary'}`}
            >
              {chosen ? chosen.label : placeholder}
            </span>
            <Icon name="chevron-down" size="sm" className="shrink-0 text-fg-tertiary" />
          </button>
        )}
      />
      {error && (
        <p id={`${buttonId}-error`} className="mt-1 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** The heading of a field that holds several entries, with how many are chosen of how many. */
export function PickedHeading({ label, hint, hintId, count, max }) {
  return (
    <>
      <legend className="block w-full text-sm font-medium text-fg">
        {label}
        {Number.isFinite(max) && count > 0 && (
          <span className="ms-2 text-xs font-normal text-fg-tertiary">
            {count}/{max}
          </span>
        )}
      </legend>
      {hint && (
        <p id={hintId} className="mt-0.5 text-xs text-fg-tertiary">
          {hint}
        </p>
      )}
    </>
  );
}

/** The button under the chosen entries that opens the list of all of them. */
export function AddButton({ children, ...props }) {
  return (
    <button
      {...props}
      className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-line-control px-3 py-1.5 text-sm font-medium text-fg-secondary hover:border-primary-fg hover:text-primary-fg focus:outline-hidden focus:ring-2 focus:ring-focus disabled:cursor-not-allowed disabled:opacity-60"
    >
      <Icon name="plus" size="sm" />
      {children}
    </button>
  );
}

/** The button that takes one chosen entry out. */
export function RemoveButton({ name, onClick }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={t('searchPicker.remove', { name, defaultValue: 'Remove {{name}}' })}
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-fg-tertiary hover:bg-control-hover hover:text-fg focus:outline-hidden focus:ring-2 focus:ring-focus"
    >
      <Icon name="x" size="xs" />
    </button>
  );
}

/**
 * A form field that holds several of many options: only the chosen ones show,
 * each with a button to take it out, and a button opens a searchable list to
 * tick more.
 *
 * @param {Object} props
 * @param {string} props.label
 * @param {string} [props.hint]
 * @param {string} props.addLabel - The button that opens the list.
 * @param {import('./SearchPicker').PickerOption[]} props.options
 * @param {string[]} props.selectedIds - One that is not among the options shows its id.
 * @param {(ids: string[]) => void} props.onChange
 * @param {string} [props.icon] - An icon before each chosen entry.
 * @param {number} [props.max] - The most entries that can be chosen.
 * @param {string} [props.fullText] - Said in the list when `max` is reached.
 * @param {{search?: string, noMatches?: string, empty?: string}} [props.texts]
 * @param {string} [props.error]
 * @param {(picker: Object) => JSX.Element} [props.renderPicker] - Another picker than the flat
 *   one, given the props all pickers share.
 * @param {string} [props.testId]
 * @returns {JSX.Element}
 */
export function MultiPickerField({
  label,
  hint,
  addLabel,
  options,
  selectedIds,
  onChange,
  icon,
  max = Infinity,
  fullText,
  texts,
  error,
  renderPicker,
  testId
}) {
  const baseId = useId();
  const fieldRef = useRef(null);
  const full = selectedIds.length >= max;
  const sectionsOf = useMemo(
    () =>
      flatSections(
        options.map(option => ({
          ...option,
          disabled: option.disabled || (full && !selectedIds.includes(option.id))
        }))
      ),
    [options, full, selectedIds]
  );
  const toggle = id => {
    if (selectedIds.includes(id)) onChange(selectedIds.filter(entry => entry !== id));
    else if (!full) onChange([...selectedIds, id]);
  };
  // The button that took the entry out goes away with it: the focus moves on.
  const remove = id => {
    toggle(id);
    fieldRef.current?.querySelector('[aria-haspopup="listbox"]')?.focus();
  };
  const picker = {
    multiple: true,
    selectedIds,
    onPick: toggle,
    label,
    footer: full ? fullText : undefined,
    renderTrigger: ({ triggerProps }) => <AddButton {...triggerProps}>{addLabel}</AddButton>
  };
  const describedBy =
    [hint ? `${baseId}-hint` : null, error ? `${baseId}-error` : null].filter(Boolean).join(' ') ||
    undefined;
  return (
    <fieldset
      ref={fieldRef}
      aria-describedby={describedBy}
      data-testid={testId}
      className="min-w-0"
    >
      <PickedHeading
        label={label}
        hint={hint}
        hintId={`${baseId}-hint`}
        count={selectedIds.length}
        max={max}
      />
      {selectedIds.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-2">
          {selectedIds.map(id => {
            const name = options.find(option => option.id === id)?.label || id;
            return (
              <li
                key={id}
                className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-line bg-surface-muted py-1 ps-2.5 pe-1 text-sm text-fg"
              >
                {icon && <Icon name={icon} size="sm" className="shrink-0 text-fg-tertiary" />}
                <span className="min-w-0 truncate" title={name}>
                  {name}
                </span>
                <RemoveButton name={name} onClick={() => remove(id)} />
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-2">
        {renderPicker ? (
          renderPicker(picker)
        ) : (
          <SearchPicker {...picker} sectionsOf={sectionsOf} texts={texts} />
        )}
      </div>
      {error && (
        <p id={`${baseId}-error`} className="mt-1 text-xs text-danger">
          {error}
        </p>
      )}
    </fieldset>
  );
}
