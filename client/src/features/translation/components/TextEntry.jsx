// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { isOpenFinding } from '../../../../../shared/documentTranslation/translation.js';
import { plainText } from '../../../../../shared/documentTranslation/markers.js';
import Badge from '../../../shared/components/Badge';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import { hasMarks, keepsMarks } from '../utils/marks';
import { isOpen, languageProps, sortedFindings } from '../utils/texts';

/** What was found in a text, in words, with a sign that is not only a colour. */
function Findings({ text }) {
  const { t } = useTranslation();
  const findings = sortedFindings(text);
  if (!findings.length) return null;
  return (
    <ul className="mt-2 space-y-1">
      {findings.map(({ code, ...details }) => (
        <li
          key={`${code}:${details.cell ?? ''}`}
          className="flex items-start gap-2 text-sm text-fg"
        >
          <Icon
            name={isOpenFinding(code) ? 'exclamation-triangle' : 'information-circle'}
            size="sm"
            className={`mt-0.5 shrink-0 ${isOpenFinding(code) ? 'text-warning' : 'text-fg-muted'}`}
          />
          <span>{t(`documentTranslation.findings.${code}`, details)}</span>
        </li>
      ))}
    </ul>
  );
}

/** The field of a text that is edited. Ctrl or Cmd with Enter saves, Escape cancels. */
function TextField({ text, language, draft, repeats, state, onDraft, onSave, onCancel }) {
  const { t } = useTranslation();
  const id = useId();
  const fieldRef = useRef(null);
  const isWhole = keepsMarks(text.source, draft.value);
  const canSave = isWhole && draft.value.trim() !== '';

  useEffect(() => {
    // Opened by the person with Edit, who wants to type now.
    if (draft.isNew) fieldRef.current?.focus();
  }, [draft.isNew]);

  const onKeyDown = event => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onCancel();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (canSave) onSave();
    }
  };

  return (
    <div className="mt-2">
      <label htmlFor={id} className="sr-only">
        {t('documentTranslation.review.translation')}
      </label>
      <textarea
        ref={fieldRef}
        id={id}
        rows={Math.min(8, Math.max(2, Math.ceil(draft.value.length / 60)))}
        value={draft.value}
        onChange={event => onDraft({ ...draft, value: event.target.value })}
        onKeyDown={onKeyDown}
        aria-invalid={!isWhole}
        aria-describedby={`${id}-help`}
        className="w-full rounded-control border border-line-control bg-surface px-3 py-2 text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
        {...languageProps(language)}
      />
      <div id={`${id}-help`} className="text-sm">
        {hasMarks(text.source) && (
          <p className={isWhole ? 'text-fg-muted' : 'text-danger'}>
            {t(`documentTranslation.review.${isWhole ? 'marks' : 'marksMissing'}`)}
          </p>
        )}
        {state?.error && <p className="text-danger">{state.error}</p>}
      </div>
      {text.cells > 1 && (
        <p className="mt-2 text-sm text-fg-muted">
          {t('documentTranslation.review.allCells', { count: text.cells })}
        </p>
      )}
      {repeats > 0 && (
        <label className="mt-2 flex items-start gap-2 text-sm text-fg">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={draft.applyToAll}
            onChange={event => onDraft({ ...draft, applyToAll: event.target.checked })}
          />
          {t('documentTranslation.review.applyToAll', { count: repeats })}
        </label>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" loading={state?.busy} disabled={!canSave} onClick={onSave}>
          {t('common.save')}
        </Button>
        <Button size="sm" variant="secondary" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </div>
  );
}

/** What does not stand in the text itself, so a person has to know where to look. */
const NAMED_KINDS = new Set([
  'notes',
  'header',
  'footer',
  'footnote',
  'altText',
  'chart',
  'diagram',
  'columnTitle',
  'list',
  'formula',
  'shape',
  'hint'
]);

function Actions({ text, state, canUndo, onEdit, onChecked, onUndo }) {
  const { t } = useTranslation();
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      <Button size="sm" variant="secondary" onClick={onEdit}>
        <Icon name="pencil" size="sm" />
        {t('common.edit')}
      </Button>
      {isOpen(text) && (
        <Button size="sm" variant="secondary" loading={state?.busy} onClick={() => onChecked(true)}>
          <Icon name="check" size="sm" />
          {t('documentTranslation.review.fine')}
        </Button>
      )}
      {text.checked && (
        <Button size="sm" variant="ghost" loading={state?.busy} onClick={() => onChecked(false)}>
          {t('documentTranslation.review.reopen')}
        </Button>
      )}
      {canUndo && (
        <Button size="sm" variant="ghost" loading={state?.busy} onClick={onUndo}>
          {t('documentTranslation.review.undo')}
        </Button>
      )}
    </div>
  );
}

/**
 * One text: the original, its translation, what was found, and what a person
 * can do about it.
 *
 * @param {Object} props
 * @param {Object} props.text - As `GET …/segments` returns it.
 * @param {Object} props.record - The translation: its languages.
 * @param {{ value: string, applyToAll: boolean, isNew?: boolean }} [props.draft] - While it is edited.
 * @param {number} props.repeats - Other places with the same original.
 * @param {{ busy?: boolean, error?: string }} [props.state] - Of the last change.
 * @param {boolean} props.isSelected - Framed in the pictures beside the list.
 * @param {string} [props.sheetName] - Of the cell, when another sheet is shown.
 * @param {boolean} props.isTarget - *Next place* went here: it takes the focus.
 */
function TextEntry({
  text,
  record,
  draft,
  repeats,
  state,
  canUndo,
  isSelected,
  isTarget,
  sheetName,
  ...on
}) {
  const { t } = useTranslation();
  const cell = sheetName ? `${sheetName}, ${text.cell}` : text.cell;
  const entryRef = useRef(null);

  useEffect(() => {
    if (!isTarget) return;
    entryRef.current?.focus({ preventScroll: true });
    entryRef.current?.scrollIntoView?.({ block: 'center' });
  }, [isTarget]);

  return (
    <li
      ref={entryRef}
      // A click on it gives it the focus as well.
      tabIndex={-1}
      data-testid="translation-text"
      onFocus={on.onSelect}
      className={`rounded-control border px-4 py-3 focus:outline-hidden focus:ring-2 focus:ring-focus ${
        isOpen(text) ? 'border-line-control bg-subtle' : 'border-line'
      } ${isSelected ? 'border-focus ring-1 ring-focus' : ''}`}
    >
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        {text.cell && (
          <Badge>
            {text.cells > 1
              ? t('documentTranslation.review.cells', { cell, count: text.cells - 1 })
              : t('documentTranslation.review.cell', { cell })}
          </Badge>
        )}
        {NAMED_KINDS.has(text.kind) && (
          <Badge>{t(`documentTranslation.review.kinds.${text.kind}`)}</Badge>
        )}
        {text.edited && <Badge tone="info">{t('documentTranslation.review.edited')}</Badge>}
        {text.checked && (
          <Badge tone="success" icon={<Icon name="check" size="xs" />}>
            {t('documentTranslation.review.checked')}
          </Badge>
        )}
      </div>
      <p
        className="mt-1 break-words text-sm text-fg-muted"
        {...languageProps(record.sourceLanguage)}
      >
        <span className="sr-only">{t('documentTranslation.review.original')}: </span>
        {plainText(text.source)}
      </p>
      {draft ? (
        <TextField
          text={text}
          language={record.targetLanguage}
          draft={draft}
          repeats={repeats}
          state={state}
          onDraft={on.onDraft}
          onSave={on.onSave}
          onCancel={on.onCancel}
        />
      ) : (
        <p className="mt-1 break-words text-fg" {...languageProps(record.targetLanguage)}>
          <span className="sr-only">{t('documentTranslation.review.translation')}: </span>
          {plainText(text.text)}
        </p>
      )}
      <Findings text={text} />
      {!draft && state?.error && <p className="mt-2 text-sm text-danger">{state.error}</p>}
      {!draft && (
        <Actions
          text={text}
          state={state}
          canUndo={canUndo}
          onEdit={on.onEdit}
          onChecked={on.onChecked}
          onUndo={on.onUndo}
        />
      )}
    </li>
  );
}

export default TextEntry;
