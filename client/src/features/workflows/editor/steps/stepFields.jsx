// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * The small fields the step forms are built from: each a visible label tied to
 * its control, semantic colours only, and a hint read with the control.
 *
 * @module features/workflows/editor/steps/stepFields
 */

export const FIELD_LABEL_CLASS = 'block text-xs font-medium text-fg-secondary mb-1';
export const FIELD_INPUT_CLASS =
  'w-full text-sm rounded-control border border-line-control bg-control text-fg px-2 py-1.5 ' +
  'focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus';
export const SMALL_BUTTON_CLASS =
  'text-xs px-2 py-1 rounded-control border border-button-secondary-border bg-button-secondary ' +
  'text-button-secondary-fg hover:bg-button-secondary-hover focus:outline-hidden ' +
  'focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50 disabled:cursor-not-allowed';

/** The label, the control and the hint of one field; `action` stands beside the label. */
export function Field({ label, hint, required, action, children }) {
  const id = useId();
  const hintId = useId();
  return (
    <div>
      <div className={action ? 'flex flex-wrap items-end justify-between gap-2' : undefined}>
        <label htmlFor={id} className={FIELD_LABEL_CLASS}>
          {label}
          {required && <span aria-hidden="true"> *</span>}
        </label>
        {action}
      </div>
      {children({ id, describedBy: hint ? hintId : undefined })}
      {hint && (
        <p id={hintId} className="mt-0.5 text-xs text-fg-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

/** A one-line or a multi-line text. */
export function TextField({
  label,
  value,
  onChange,
  onBlur,
  hint,
  required,
  rows,
  placeholder,
  mono,
  invalid,
  inputRef,
  action
}) {
  return (
    <Field label={label} hint={hint} required={required} action={action}>
      {({ id, describedBy }) =>
        rows ? (
          <textarea
            id={id}
            ref={inputRef}
            rows={rows}
            value={value ?? ''}
            placeholder={placeholder}
            aria-describedby={describedBy}
            aria-required={required || undefined}
            aria-invalid={invalid || undefined}
            onChange={event => onChange(event.target.value)}
            onBlur={onBlur}
            className={`${FIELD_INPUT_CLASS} ${mono ? 'font-mono' : ''}`}
          />
        ) : (
          <input
            id={id}
            type="text"
            value={value ?? ''}
            placeholder={placeholder}
            aria-describedby={describedBy}
            aria-required={required || undefined}
            aria-invalid={invalid || undefined}
            onChange={event => onChange(event.target.value)}
            onBlur={onBlur}
            className={FIELD_INPUT_CLASS}
          />
        )
      }
    </Field>
  );
}

/** A number, whole unless `step` says otherwise; empty clears the field. */
export function NumberField({ label, value, onChange, hint, min, max, step, required }) {
  return (
    <Field label={label} hint={hint} required={required}>
      {({ id, describedBy }) => (
        <input
          id={id}
          type="number"
          min={min}
          max={max}
          step={step}
          value={value ?? ''}
          aria-describedby={describedBy}
          aria-required={required || undefined}
          onChange={event =>
            onChange(event.target.value === '' ? undefined : Number(event.target.value))
          }
          className={`${FIELD_INPUT_CLASS} max-w-32`}
        />
      )}
    </Field>
  );
}

const sameEntries = (a, b) => a.length === b.length && a.every((entry, at) => entry === b[at]);

/**
 * A list typed one entry per line. Blank lines, and with `numeric` lines that
 * are no number, stay in the box while the person types and are not written.
 *
 * @param {Object} props
 * @param {Array|undefined} props.value
 * @param {(entries: Array) => void} props.onChange
 * @param {boolean} [props.numeric]
 */
export function LinesField({ value, onChange, numeric = false, rows = 3, ...props }) {
  const entries = Array.isArray(value) ? value : [value].filter(Boolean);
  const [draft, setDraft] = useState(() => entries.join('\n'));
  const read = text => {
    const lines = text.split('\n').filter(line => line.trim());
    return numeric
      ? lines.map(line => Number(line)).filter(entry => Number.isFinite(entry))
      : lines;
  };
  // The draft counts as long as it says what is stored; else the value changed elsewhere.
  const shown = sameEntries(read(draft), entries) ? draft : entries.join('\n');
  return (
    <TextField
      {...props}
      rows={rows}
      value={shown}
      invalid={numeric && shown.split('\n').some(line => !Number.isFinite(Number(line)))}
      onChange={text => {
        setDraft(text);
        onChange(read(text));
      }}
    />
  );
}

/** One of a few values; `groups` (`[{ label, options }]`) follow the plain options. */
export function SelectField({ label, value, onChange, options, groups = [], hint, required }) {
  const optionOf = ([optionValue, optionLabel]) => (
    <option key={optionValue} value={optionValue}>
      {optionLabel}
    </option>
  );
  return (
    <Field label={label} hint={hint} required={required}>
      {({ id, describedBy }) => (
        <select
          id={id}
          value={value ?? ''}
          aria-describedby={describedBy}
          aria-required={required || undefined}
          onChange={event => onChange(event.target.value || undefined)}
          className={FIELD_INPUT_CLASS}
        >
          {options.map(optionOf)}
          {groups.map(group => (
            <optgroup key={group.id} label={group.label}>
              {group.options.map(optionOf)}
            </optgroup>
          ))}
        </select>
      )}
    </Field>
  );
}

/** On or off. */
export function CheckboxField({ label, value, onChange, hint, disabled }) {
  const hintId = useId();
  return (
    <div>
      <label className="flex items-center gap-2 text-sm text-fg">
        <input
          type="checkbox"
          checked={!!value}
          disabled={disabled}
          aria-describedby={hint ? hintId : undefined}
          onChange={event => onChange(event.target.checked)}
        />
        {label}
      </label>
      {hint && (
        <p id={hintId} className="mt-0.5 ml-6 text-xs text-fg-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

/**
 * A JSON object, such as the schema of Extract data. The text being typed is
 * kept until it parses; only a parsed object is written back.
 */
export function JsonObjectField({ label, value, onChange, hint, required, anyValue = false }) {
  const { t } = useTranslation();
  const serialize = entry =>
    entry === undefined || entry === null ? '' : JSON.stringify(entry, null, 2);
  const [text, setText] = useState(() => serialize(value));
  const [invalid, setInvalid] = useState(false);
  const emittedRef = useRef(serialize(value));
  useEffect(() => {
    const incoming = serialize(value);
    if (incoming !== emittedRef.current) {
      emittedRef.current = incoming;
      setText(incoming);
      setInvalid(false);
    }
  }, [value]);
  const handle = next => {
    setText(next);
    if (!next.trim()) {
      emittedRef.current = '';
      setInvalid(false);
      onChange(undefined);
      return;
    }
    try {
      const parsed = JSON.parse(next);
      const isObject = Boolean(parsed) && typeof parsed === 'object' && !Array.isArray(parsed);
      if (!isObject && !anyValue) throw new Error('object');
      emittedRef.current = serialize(parsed);
      setInvalid(false);
      onChange(parsed);
    } catch {
      setInvalid(true);
    }
  };
  return (
    <Field
      label={label}
      required={required}
      hint={
        invalid
          ? anyValue
            ? t(
                'workflows.stepEditor.jsonValueInvalid',
                'Not valid JSON yet. The last valid value is kept. A text needs quotes.'
              )
            : t(
                'workflows.stepEditor.jsonInvalid',
                'Not a JSON object yet. The last valid value is kept.'
              )
          : hint
      }
    >
      {({ id, describedBy }) => (
        <textarea
          id={id}
          rows={8}
          value={text}
          spellCheck={false}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          onChange={event => handle(event.target.value)}
          className={`${FIELD_INPUT_CLASS} font-mono ${invalid ? 'border-danger' : ''}`}
        />
      )}
    </Field>
  );
}

/**
 * A list of rows with Add and Remove, such as the criteria of a Check. Each
 * row is rendered by `renderRow(entry, change, index)`. Without `addLabel` rows
 * can only be removed.
 */
export function ListField({ label, items, onChange, renderRow, newItem, addLabel, hint }) {
  const { t } = useTranslation();
  const list = Array.isArray(items) ? items : [];
  // A row keeps its key when a row above it is removed, so its inputs keep
  // their focus and text; the entries carry no id of their own.
  const keysRef = useRef({ keys: [], next: 0 });
  const rowKeys = keysRef.current;
  while (rowKeys.keys.length < list.length) rowKeys.keys.push(`row-${rowKeys.next++}`);
  rowKeys.keys.length = list.length;
  const removeRow = index => {
    rowKeys.keys.splice(index, 1);
    onChange(list.filter((_, at) => at !== index));
  };
  return (
    <fieldset className="space-y-2">
      <legend className={FIELD_LABEL_CLASS}>{label}</legend>
      {hint && <p className="text-xs text-fg-muted">{hint}</p>}
      {list.map((entry, index) => (
        <div key={rowKeys.keys[index]} className="flex items-start gap-2">
          <div className="flex-1 min-w-0">
            {renderRow(
              entry,
              next => onChange(list.map((old, at) => (at === index ? next : old))),
              index
            )}
          </div>
          <button
            type="button"
            className={SMALL_BUTTON_CLASS}
            onClick={() => removeRow(index)}
            aria-label={t('workflows.stepEditor.removeRow', 'Remove row {{number}}', {
              number: index + 1
            })}
          >
            {t('workflows.stepEditor.remove', 'Remove')}
          </button>
        </div>
      ))}
      {addLabel && (
        <button
          type="button"
          className={SMALL_BUTTON_CLASS}
          onClick={() => onChange([...list, newItem()])}
        >
          {addLabel}
        </button>
      )}
    </fieldset>
  );
}
