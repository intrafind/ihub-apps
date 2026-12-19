// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { editableArgKind } from '../../../../../shared/toolApproval.js';

/** A text argument longer than this, or with a line break, is shown as a block. */
const LONG_TEXT_CHARS = 120;

const FIELD_CLASS =
  'mt-1 w-full rounded-md border border-line-control bg-control px-2 py-1 text-sm text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring';

/**
 * A readable label for an argument name: `issue_number` → "Issue number",
 * `issueKey` → "Issue key". The name itself stays available as the field's
 * title.
 *
 * @param {string} name
 * @returns {string}
 */
export function argumentLabel(name) {
  const words = String(name)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-.]+/g, ' ')
    .trim()
    .toLowerCase();
  if (!words) return String(name);
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function isLongText(value) {
  return typeof value === 'string' && (value.length > LONG_TEXT_CHARS || value.includes('\n'));
}

/**
 * The draft of one argument as the edit form holds it: text for every kind
 * but a switch, one line per entry for a list.
 *
 * @param {unknown} value
 * @returns {string|boolean}
 */
export function draftOf(value) {
  const kind = editableArgKind(value);
  if (kind === 'boolean') return value;
  if (kind === 'textList') return value.join('\n');
  if (kind === 'integer' || kind === 'number') return String(value);
  return typeof value === 'string' ? value : '';
}

/**
 * The arguments a draft stands for, or the names whose draft is not a value
 * of the argument's kind (a number field with letters in it). An argument
 * whose draft is unchanged keeps its original value.
 *
 * @param {Object} args - the arguments as the assistant wrote them
 * @param {Object} draft - name → draft ({@link draftOf})
 * @returns {{args: Object, invalid: string[], changed: boolean}}
 */
export function argsFromDraft(args, draft) {
  const out = { ...args };
  const invalid = [];
  for (const [name, value] of Object.entries(args || {})) {
    if (!Object.hasOwn(draft || {}, name)) continue;
    const kind = editableArgKind(value);
    const raw = draft[name];
    // A field the person did not change keeps the value exactly as written:
    // a list with a line break, spaces or an empty entry would not survive
    // the round trip through one-entry-per-line text.
    if (raw === draftOf(value)) continue;
    if (kind === 'text') out[name] = String(raw);
    else if (kind === 'boolean') out[name] = Boolean(raw);
    else if (kind === 'textList') {
      out[name] = String(raw)
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean);
    } else if (kind === 'integer' || kind === 'number') {
      const text = String(raw).trim();
      const number = Number(text);
      const ok =
        text !== '' && Number.isFinite(number) && (kind === 'number' || Number.isInteger(number));
      if (ok) out[name] = number;
      else invalid.push(name);
    }
  }
  const changed = JSON.stringify(out) !== JSON.stringify(args || {});
  return { args: out, invalid, changed };
}

function Value({ value }) {
  const { t } = useTranslation();
  const kind = editableArgKind(value);
  if (kind === 'text') {
    if (value === '') {
      return (
        <span className="italic text-fg-muted">{t('chat.toolApproval.emptyValue', '(empty)')}</span>
      );
    }
    if (isLongText(value)) {
      return (
        <div className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md border border-line bg-bg p-2">
          {value}
        </div>
      );
    }
    return <span className="whitespace-pre-wrap break-words">{value}</span>;
  }
  if (kind === 'boolean') {
    return <span>{value ? t('common.yes', 'Yes') : t('common.no', 'No')}</span>;
  }
  if (kind === 'integer' || kind === 'number') return <span>{String(value)}</span>;
  if (kind === 'textList') {
    if (!value.length) {
      return (
        <span className="italic text-fg-muted">{t('chat.toolApproval.noValues', '(none)')}</span>
      );
    }
    return (
      <ul className="flex flex-wrap gap-1">
        {value.map((item, i) => (
          <li
            key={`${i}-${item}`}
            className="rounded-sm border border-line bg-bg px-1.5 py-0.5 break-all"
          >
            {item}
          </li>
        ))}
      </ul>
    );
  }
  // A nested object or a mixed list: its exact JSON, as text.
  let json;
  try {
    json = JSON.stringify(value, null, 2);
  } catch {
    json = String(value);
  }
  return (
    <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md border border-line bg-bg p-2 font-mono text-xs">
      {json}
    </pre>
  );
}

function Field({ name, value, draft, invalid, onChange, inputId }) {
  const { t } = useTranslation();
  const kind = editableArgKind(value);
  if (!kind) return <Value value={value} />;
  if (kind === 'boolean') {
    return (
      <input
        id={inputId}
        type="checkbox"
        className="mt-1 h-4 w-4"
        checked={Boolean(draft)}
        onChange={e => onChange(name, e.target.checked)}
      />
    );
  }
  if (kind === 'textList' || (kind === 'text' && isLongText(value))) {
    const lines = String(draft).split('\n').length;
    return (
      <>
        <textarea
          id={inputId}
          className={FIELD_CLASS}
          rows={Math.min(12, Math.max(kind === 'textList' ? 2 : 4, lines + 1))}
          value={draft}
          onChange={e => onChange(name, e.target.value)}
          aria-describedby={kind === 'textList' ? `${inputId}-hint` : undefined}
        />
        {kind === 'textList' && (
          <span id={`${inputId}-hint`} className="text-xs text-fg-muted">
            {t('chat.toolApproval.onePerLine', 'One entry per line')}
          </span>
        )}
      </>
    );
  }
  return (
    <>
      <input
        id={inputId}
        type="text"
        inputMode={kind === 'integer' ? 'numeric' : kind === 'number' ? 'decimal' : undefined}
        className={FIELD_CLASS}
        value={draft}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${inputId}-error` : undefined}
        onChange={e => onChange(name, e.target.value)}
      />
      {invalid && (
        <span id={`${inputId}-error`} className="text-xs text-danger">
          {kind === 'integer'
            ? t('chat.toolApproval.needsWholeNumber', 'Enter a whole number.')
            : t('chat.toolApproval.needsNumber', 'Enter a number.')}
        </span>
      )}
    </>
  );
}

/**
 * The arguments of a call on the approval card: one row per argument with a
 * readable name and its value as text (never markup). In edit mode (`draft`
 * given) text, numbers, switches and lists of text become fields; nested
 * objects stay as they are. The exact JSON is `ApprovalArgumentsJson`, which
 * the card puts after its decision buttons.
 *
 * @param {Object} props
 * @param {Object} props.args - the arguments (as the assistant wrote them, or as edited)
 * @param {Object|null} [props.draft] - name → draft value while editing
 * @param {string[]} [props.invalid] - names whose draft is not a valid value
 * @param {(name: string, value: string|boolean) => void} [props.onChange]
 * @param {string} props.labelledBy - id of the heading that names the list
 * @returns {JSX.Element}
 */
function ApprovalArguments({ args, draft = null, invalid = [], onChange, labelledBy }) {
  const { t } = useTranslation();
  const baseId = useId();
  const entries = Object.entries(args && typeof args === 'object' ? args : {});

  return (
    <div className="mt-1">
      {entries.length === 0 ? (
        <p
          data-testid="tool-approval-args"
          aria-labelledby={labelledBy}
          className="italic text-fg-muted"
        >
          {t('chat.toolApproval.noArguments', 'No arguments')}
        </p>
      ) : (
        <dl
          data-testid="tool-approval-args"
          aria-labelledby={labelledBy}
          className="divide-y divide-line rounded-md border border-line bg-bg/60"
        >
          {entries.map(([name, value], i) => {
            const inputId = `${baseId}-arg-${i}`;
            const editing = draft && Object.hasOwn(draft, name) && editableArgKind(value);
            return (
              <div key={name} className="grid gap-1 px-2 py-1.5 sm:grid-cols-[10rem_1fr] sm:gap-3">
                <dt className="text-xs font-medium text-fg-muted sm:pt-0.5" title={name}>
                  {editing ? (
                    <label htmlFor={inputId}>{argumentLabel(name)}</label>
                  ) : (
                    argumentLabel(name)
                  )}
                </dt>
                <dd className="min-w-0 text-fg">
                  {editing ? (
                    <Field
                      name={name}
                      value={value}
                      draft={draft[name]}
                      invalid={invalid.includes(name)}
                      onChange={onChange}
                      inputId={inputId}
                    />
                  ) : (
                    <Value value={value} />
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
    </div>
  );
}

/**
 * "Show the exact arguments (JSON)": the call's arguments exactly as they run,
 * behind a toggle. The card renders it after its decision buttons, so the
 * first Tab from the focused card still reaches Approve.
 *
 * @param {Object} props
 * @param {Object} props.args - the arguments
 * @returns {JSX.Element|null}
 */
export function ApprovalArgumentsJson({ args }) {
  const { t } = useTranslation();
  const [showJson, setShowJson] = useState(false);
  const entries = Object.entries(args && typeof args === 'object' ? args : {});
  if (entries.length === 0) return null;
  let json;
  try {
    json = JSON.stringify(args ?? {}, null, 2);
  } catch {
    json = String(args);
  }
  return (
    <div className="mt-1">
      <button
        type="button"
        aria-expanded={showJson}
        onClick={() => setShowJson(v => !v)}
        className="text-xs text-fg-muted underline hover:text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring"
      >
        {showJson
          ? t('chat.toolApproval.hideJson', 'Hide the exact arguments')
          : t('chat.toolApproval.showJson', 'Show the exact arguments (JSON)')}
      </button>
      {showJson && (
        <pre
          data-testid="tool-approval-args-json"
          className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-line bg-bg p-2 font-mono text-xs text-fg"
        >
          {json}
        </pre>
      )}
    </div>
  );
}

export default ApprovalArguments;
