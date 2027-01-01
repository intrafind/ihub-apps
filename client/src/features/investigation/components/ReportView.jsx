// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowUturnLeftIcon,
  CheckIcon,
  PencilIcon,
  PlusIcon,
  XMarkIcon
} from '@heroicons/react/24/outline';
import Button from '../../../shared/components/Button';
import { INVESTIGATION_REVIEW_LIMITS } from '../../../../../shared/investigationReview.js';
import { removedLine, reviewProgress, sectionLines, sentenceState, shortName } from '../logic';
import { FIELD_CLASS, FOCUS_RING, LengthNote, SourceMarkers } from './parts';
import Spoken from './Spoken';

const newId = () => 'H' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/**
 * The draft report. A person keeps, changes or removes each sentence and adds their own; the source
 * pane follows the sentence that has the focus. The single-key shortcuts work only while the focus
 * is on a sentence (WCAG 2.1.4).
 */
function ReportView({
  caseInfo,
  result,
  review,
  act,
  docById,
  focus,
  showSources,
  goTo,
  readOnly,
  removed,
  setRemoved
}) {
  const { t } = useTranslation();
  const undoRef = useRef(null);
  const rootRef = useRef(null);
  const hintId = useId();
  const [current, setCurrent] = useState(null);
  const [editing, setEditing] = useState(null);
  const [adding, setAdding] = useState(null);
  const [message, setMessage] = useState('');
  const pendingRef = useRef(null);

  const sections = useMemo(
    () => (result?.report?.sections || []).map(s => ({ ...s, lines: sectionLines(s, review) })),
    [result, review]
  );
  const lines = sections.flatMap(s => s.lines);
  const { done, total } = reviewProgress(result, review);
  const active = lines.some(l => l.id === current) ? current : lines[0]?.id;

  const focusLine = id =>
    rootRef.current?.querySelector(`[data-line="${CSS.escape(id)}"]`)?.focus();
  // Focus moves once the changed list is on the page, for example when an editor has closed.
  useEffect(() => {
    if (!pendingRef.current) return;
    const moveFocus = pendingRef.current;
    pendingRef.current = null;
    moveFocus();
  });

  const move = (id, step) => {
    const next = lines[lines.findIndex(l => l.id === id) + step];
    if (next) focusLine(next.id);
  };
  const removedText = line =>
    t('investigation.report.removedOwn', {
      text: shortName(line.text, 60),
      interpolation: { escapeValue: false },
      defaultValue: 'Removed: {{text}}'
    });
  const decide = (line, state, { advance = false } = {}) => {
    if (readOnly) return;
    if (line.human) {
      if (state !== 'removed') return;
      const i = lines.findIndex(l => l.id === line.id);
      const neighbour = lines[i + 1] || lines[i - 1];
      pendingRef.current = () => (neighbour ? focusLine(neighbour.id) : undoRef.current?.focus());
      setRemoved([...removed, removedLine(review, line.id)]);
      act({ type: 'removeAdded', id: line.id });
      return setMessage(
        `${removedText(line)} ${t('investigation.report.undoKey', 'Press u to undo.')}`
      );
    }
    const was = sentenceState(line, review);
    act({ type: 'sentence', id: line.id, state });
    setMessage(
      (state
        ? t(`investigation.report.${state}`, state)
        : t('investigation.report.unchecked', 'not checked')) +
        '. ' +
        t('investigation.report.progress', {
          done: done + (state && !was ? 1 : !state && was ? -1 : 0),
          total,
          defaultValue: '{{done}} of {{total}} sentences checked'
        })
    );
    if (advance) move(line.id, 1);
  };
  const lastRemoved = removed.at(-1);
  const undo = () => {
    const { line } = lastRemoved;
    act({ type: 'restoreAdded', removed: lastRemoved });
    setRemoved(removed.slice(0, -1));
    pendingRef.current = () => focusLine(line.id);
    setMessage(
      t('investigation.report.restored', {
        text: shortName(line.text, 60),
        interpolation: { escapeValue: false },
        defaultValue: 'Restored: {{text}}'
      })
    );
  };
  const onLineKey = (event, line) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const does = {
      j: () => move(line.id, 1),
      ArrowDown: () => move(line.id, 1),
      k: () => move(line.id, -1),
      ArrowUp: () => move(line.id, -1),
      Enter: () => (line.human ? move(line.id, 1) : keep(line)),
      e: () => !readOnly && setEditing(line.id),
      Backspace: () => decide(line, 'removed', { advance: true }),
      u: !readOnly && lastRemoved && undo
    }[event.key];
    if (!does) return;
    event.preventDefault();
    does();
  };
  // Enter on a changed sentence confirms the change; it must not bring back the first wording.
  const keep = line =>
    review.sentences[line.id]?.state === 'edited'
      ? move(line.id, 1)
      : decide(line, 'kept', { advance: true });

  const finishEdit = (line, text) => {
    if (text !== null) {
      if (line.human) act({ type: 'editAdded', id: line.id, text });
      else if (text.trim() !== line.text)
        act({ type: 'sentence', id: line.id, state: 'edited', text });
      // Back to the first wording by hand: the person stands by it.
      else if (['edited', 'removed'].includes(sentenceState(line, review)))
        act({ type: 'sentence', id: line.id, state: 'kept' });
    }
    pendingRef.current = () => focusLine(line.id);
    setEditing(null);
  };
  const finishAdd = text => {
    if (text?.trim()) {
      const id = newId();
      act({ type: 'add', id, ...adding, text });
      pendingRef.current = () => focusLine(id);
      setCurrent(id);
    } else if (adding.afterId) pendingRef.current = () => focusLine(adding.afterId);
    setAdding(null);
  };

  const addForm = (
    <SentenceEditor
      label={t('investigation.report.ownSentence', 'Your sentence')}
      initial=""
      onDone={finishAdd}
    />
  );
  const key =
    'rounded-xs border border-line bg-subtle px-1 font-mono text-xs text-fg-secondary-strong';

  return (
    <div ref={rootRef} className="pb-10">
      <div className="sticky top-0 z-10 border-b border-line-subtle bg-bg px-4 py-2">
        <div className="flex items-center gap-3 text-xs text-fg-tertiary">
          {/* The number beside it says the same to a screen reader. */}
          <div
            aria-hidden="true"
            className="h-1.5 w-28 shrink-0 overflow-hidden rounded-full bg-track"
          >
            <div
              className="h-full bg-primary"
              style={{ width: `${total ? (done / total) * 100 : 0}%` }}
            />
          </div>
          <span className="tabular-nums">
            {t('investigation.report.progress', {
              done,
              total,
              defaultValue: '{{done}} of {{total}} sentences checked'
            })}
          </span>
          {!readOnly && (
            <p id={hintId} className="ml-auto hidden items-center gap-x-2.5 @xl/view:flex">
              <span>
                <kbd className={key}>j</kbd> <kbd className={key}>k</kbd>{' '}
                {t('investigation.report.keyMove', 'move')}
              </span>
              <span>
                <kbd className={key}>Enter</kbd> {t('investigation.report.keep', 'Keep')}
              </span>
              <span>
                <kbd className={key}>e</kbd> {t('investigation.report.edit', 'Edit')}
              </span>
              <span>
                <kbd className={key}>⌫</kbd> {t('investigation.report.remove', 'Remove')}
              </span>
            </p>
          )}
        </div>
        {!readOnly && lastRemoved && (
          <div className="mt-1.5 flex items-center gap-3 text-sm text-fg">
            <span className="min-w-0 flex-1 truncate">{removedText(lastRemoved.line)}</span>
            <Button
              ref={undoRef}
              size="sm"
              variant="secondary"
              aria-keyshortcuts="u"
              onClick={undo}
            >
              <ArrowUturnLeftIcon className="h-4 w-4" aria-hidden="true" />
              {t('investigation.report.undo', 'Undo')}
              <kbd className={key} aria-hidden="true">
                u
              </kbd>
            </Button>
          </div>
        )}
      </div>
      <Spoken className="sr-only">{message}</Spoken>
      <div lang={caseInfo.language} className="mx-auto max-w-3xl px-2">
        {sections.map(section => (
          <section key={section.id} aria-labelledby={`${hintId}-${section.id}`} className="pt-6">
            <h2
              id={`${hintId}-${section.id}`}
              className="mb-1.5 px-2 text-base font-semibold text-fg-strong"
            >
              {section.title}
            </h2>
            {section.human && (
              <Conclusion {...{ review, act, readOnly }} titleId={`${hintId}-${section.id}`} />
            )}
            <ul>
              {section.lines.map(line => (
                <li key={line.id}>
                  {editing === line.id ? (
                    <SentenceEditor
                      label={t('investigation.report.editLabel', 'Edit sentence')}
                      initial={review.sentences[line.id]?.text ?? line.text}
                      onDone={text => finishEdit(line, text)}
                    />
                  ) : (
                    <Line
                      {...{ line, review, docById, focus, showSources, readOnly, goTo }}
                      state={line.human ? null : sentenceState(line, review)}
                      active={active === line.id}
                      hintId={hintId}
                      onFocus={() => {
                        setCurrent(line.id);
                        if (focus?.key !== line.id) showSources(line.id, line.sources);
                      }}
                      onKeyDown={event => onLineKey(event, line)}
                      onDecide={state => decide(line, state)}
                      onKeep={() => keep(line)}
                      onEdit={() => setEditing(line.id)}
                      onAdd={() => setAdding({ sectionId: section.id, afterId: line.id })}
                    />
                  )}
                  {adding?.afterId === line.id && addForm}
                </li>
              ))}
            </ul>
            {!section.human && !section.lines.length && (
              <p className="px-2 text-sm text-fg-tertiary">
                {t(
                  'investigation.report.emptySection',
                  'The file holds no sentences for this section.'
                )}
              </p>
            )}
            {adding && adding.sectionId === section.id && !adding.afterId && addForm}
            {!readOnly && !section.human && (
              <Button
                variant="ghost"
                size="sm"
                className="mt-1 -ml-1"
                onClick={() => setAdding({ sectionId: section.id, afterId: null })}
              >
                <PlusIcon className="h-4 w-4" aria-hidden="true" />
                {t('investigation.report.add', 'Add your own sentence')}
              </Button>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

function Line({
  line,
  state,
  review,
  active,
  docById,
  focus,
  showSources,
  readOnly,
  goTo,
  hintId,
  onFocus,
  onKeyDown,
  onDecide,
  onKeep,
  onEdit,
  onAdd
}) {
  const { t } = useTranslation();
  const selected = focus?.key === line.id;
  const tabIndex = active ? 0 : -1;
  const text = state === 'edited' ? review.sentences[line.id].text : line.text;
  const label = line.human
    ? t('investigation.report.byPerson', 'written by a person')
    : state === 'edited'
      ? t('investigation.report.editedByPerson', 'changed by a person')
      : null;
  const conflict = line.conflict && review.conflicts[line.conflict];
  const bar = line.human ? 'border-secondary' : state ? 'border-line' : 'border-primary-fg';

  return (
    <div
      className={`group/line relative flex items-start gap-1 rounded-r-control border-l-2 py-1.5 pl-2.5 pr-1 ${bar} ${
        selected || (active && line.human) ? 'bg-primary-subtle' : 'hover:bg-sunken-hover'
      } mb-0.5`}
    >
      <div className="min-w-0 flex-1">
        <button
          type="button"
          data-line={line.id}
          tabIndex={tabIndex}
          aria-current={selected ? 'true' : undefined}
          aria-describedby={readOnly ? undefined : hintId}
          onFocus={onFocus}
          onKeyDown={onKeyDown}
          onClick={() => showSources(line.id, line.sources)}
          className={`-mx-1 block w-[calc(100%+0.5rem)] select-text rounded-xs px-1 text-left text-[15px] leading-relaxed ${FOCUS_RING} ${
            state === 'removed' ? 'text-fg-tertiary line-through' : 'text-fg'
          }`}
        >
          {!line.human && (
            <span className="sr-only">
              {state
                ? t(`investigation.report.${state}`, state)
                : t('investigation.report.unchecked', 'not checked')}
              :{' '}
            </span>
          )}
          {text}
        </button>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-tertiary">
          {line.sources?.length > 0 && (
            <SourceMarkers
              {...{ docById, focus, showSources, tabIndex }}
              sources={line.sources}
              focusKey={line.id}
            />
          )}
          {label && <span>{label}</span>}
          {line.conflict && (
            <button
              type="button"
              tabIndex={tabIndex}
              onClick={() => goTo('conflicts', line.conflict)}
              className={`min-h-6 rounded-xs text-link underline underline-offset-2 ${FOCUS_RING}`}
            >
              {t('investigation.report.toConflict', 'Compare passages')}
              {conflict?.state &&
                `: ${t(`investigation.conflicts.${conflict.state}`, conflict.state)}`}
            </button>
          )}
        </div>
      </div>
      {!readOnly && (
        <div className="flex shrink-0 flex-wrap justify-end gap-0.5 @max-md/view:w-16">
          {!line.human && (
            <Action
              icon={CheckIcon}
              label={t('investigation.report.keep', 'Keep')}
              pressed={state === 'kept'}
              tabIndex={tabIndex}
              onClick={() =>
                state === 'edited' ? onKeep() : onDecide(state === 'kept' ? null : 'kept')
              }
            />
          )}
          <Action
            icon={PencilIcon}
            label={t('investigation.report.edit', 'Edit')}
            pressed={line.human ? undefined : state === 'edited'}
            tabIndex={tabIndex}
            onClick={onEdit}
          />
          {state === 'removed' || state === 'edited' ? (
            <Action
              icon={ArrowUturnLeftIcon}
              label={t('investigation.report.restore', 'Restore the first wording')}
              tabIndex={tabIndex}
              onClick={() => onDecide(line.conflict && !review.sentences[line.id] ? 'kept' : null)}
            />
          ) : (
            <Action
              icon={XMarkIcon}
              label={t('investigation.report.remove', 'Remove')}
              tabIndex={tabIndex}
              onClick={() => onDecide('removed')}
            />
          )}
          <Action
            icon={PlusIcon}
            label={t('investigation.report.addAfter', 'Add your own sentence after this one')}
            tabIndex={tabIndex}
            onClick={onAdd}
          />
        </div>
      )}
    </div>
  );
}

function Action({ icon: Icon, label, pressed, tabIndex, onClick }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      tabIndex={tabIndex}
      onClick={onClick}
      className={`inline-flex h-7 w-7 items-center justify-center rounded-control ${FOCUS_RING} ${
        pressed
          ? 'bg-primary text-on-primary'
          : 'text-fg-tertiary hover:bg-subtle-strong hover:text-fg'
      }`}
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
    </button>
  );
}

/** Ctrl+Enter saves, Escape leaves the text as it was. `onDone(null)` means cancelled. */
function SentenceEditor({ label, initial, onDone }) {
  const { t } = useTranslation();
  const [text, setText] = useState(initial);
  const ref = useRef(null);
  useEffect(() => {
    const field = ref.current;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, []);
  const onKeyDown = event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onDone(null);
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (text.trim()) onDone(text);
    }
  };
  return (
    <div className="my-1.5 rounded-control bg-primary-subtle p-2">
      <textarea
        ref={ref}
        rows={Math.min(8, Math.max(2, Math.ceil(text.length / 70)))}
        maxLength={INVESTIGATION_REVIEW_LIMITS.sentence}
        value={text}
        onChange={e => setText(e.target.value)}
        onKeyDown={onKeyDown}
        aria-label={label}
        placeholder={label}
        className={`${FIELD_CLASS} block w-full text-[15px] leading-relaxed`}
      />
      <LengthNote text={text} max={INVESTIGATION_REVIEW_LIMITS.sentence} />
      <div className="mt-2 flex gap-2">
        <Button size="sm" disabled={!text.trim()} onClick={() => onDone(text)}>
          {t('investigation.report.save', 'Save')}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => onDone(null)}>
          {t('investigation.report.cancel', 'Cancel')}
        </Button>
      </div>
    </div>
  );
}

/** Empty until a person writes here. */
function Conclusion({ review, act, readOnly, titleId }) {
  const { t } = useTranslation();
  const noteId = useId();
  const { text, decision } = review.conclusion;
  const set = value => act({ type: 'conclusion', value });
  return (
    <div className="px-2">
      <p id={noteId} className="mb-2 text-sm text-fg-tertiary">
        {t('investigation.report.conclusionNote', 'The system writes nothing here.')}
      </p>
      <textarea
        rows={5}
        maxLength={INVESTIGATION_REVIEW_LIMITS.conclusion}
        value={text}
        readOnly={readOnly}
        onChange={e => set({ text: e.target.value })}
        aria-labelledby={titleId}
        aria-describedby={noteId}
        className={`${FIELD_CLASS} block w-full text-[15px] leading-relaxed`}
      />
      <LengthNote text={text} max={INVESTIGATION_REVIEW_LIMITS.conclusion} />
      <fieldset
        disabled={readOnly}
        className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm"
      >
        <legend className="float-left mr-4 text-fg-secondary">
          {t('investigation.report.decision', 'Your finding (optional)')}
        </legend>
        {['yes', 'no', ''].map(value => (
          <label key={value} className="inline-flex min-h-6 items-center gap-1.5">
            <input
              type="radio"
              name={noteId}
              checked={(decision || '') === value}
              onChange={() => set({ decision: value })}
              className="accent-primary"
            />
            {t(`investigation.report.decision_${value || 'none'}`, value || 'none')}
          </label>
        ))}
      </fieldset>
    </div>
  );
}

export default ReportView;
