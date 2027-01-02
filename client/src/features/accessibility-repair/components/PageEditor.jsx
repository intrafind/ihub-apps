// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import AnnouncedError from '../../../shared/components/AnnouncedError';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import Loading from './Loading';
import {
  canJoin,
  canSilence,
  correctionOf,
  isText,
  joined,
  moved,
  revealed,
  rolesOf,
  silenced,
  withChange
} from '../utils/pageDraft';
import { columnsOf, kindOf, wordsOf } from '../utils/speech';

const SELECT =
  'min-h-9 max-w-full rounded-control border border-line-control bg-surface px-2 text-sm text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus';
const MOST_HEAD_ROWS = 5;
const MOST_HEAD_COLUMNS = 3;
/** The bar at the end stays in view and must not cover the control that has the focus. */
const CLEAR = 'scroll-mb-24 scroll-mt-4';

/** Steps closer together than this are one message: where the block is now, not each place on the way. */
const SETTLED_MS = 400;

/** Says only the last of several quick messages. */
function useSettledAnnounce() {
  const announce = useAnnounce();
  const timerRef = useRef(null);
  useEffect(() => () => clearTimeout(timerRef.current), []);
  return message => {
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => announce(message), SETTLED_MS);
  };
}

/** How a table is read: as one, or its cells as texts. */
function TableChoice({ item, name, onChange }) {
  const { t } = useTranslation();
  const { headRows, headColumns, asText, entry, parts } = item;
  const countOf = (label, field, most, other) => (
    <label className="flex items-center gap-2 text-sm text-fg">
      {t(`accessibilityRepair.correct.${label}`)}
      <select
        value={item[field]}
        data-control={`${item.key}:${field}`}
        aria-describedby={name}
        onChange={event => onChange({ [field]: Number(event.target.value) }, field)}
        className={`${SELECT} ${CLEAR}`}
      >
        {Array.from({ length: Math.max(most, item[field]) + 1 }, (_, count) => count)
          // A table without any heads says nothing to somebody who only hears it.
          .filter(count => count > 0 || other > 0)
          .map(count => (
            <option key={count} value={count}>
              {count}
            </option>
          ))}
      </select>
    </label>
  );
  return (
    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
      <select
        aria-label={t('accessibilityRepair.correct.tableIs')}
        aria-describedby={name}
        data-control={`${item.key}:asText`}
        value={asText || 'table'}
        disabled={parts.length > 1}
        onChange={({ target: { value } }) =>
          onChange({ asText: value === 'table' ? null : value }, 'asText')
        }
        className={`${SELECT} ${CLEAR}`}
      >
        {['table', 'rows', 'columns'].map(value => (
          <option key={value} value={value}>
            {t(`accessibilityRepair.correct.as.${value}`)}
          </option>
        ))}
      </select>
      {!asText && (
        <>
          {countOf(
            'headRows',
            'headRows',
            Math.min(MOST_HEAD_ROWS, entry.rows.length - 1),
            headColumns
          )}
          {countOf(
            'headColumns',
            'headColumns',
            Math.min(MOST_HEAD_COLUMNS, columnsOf(entry.rows) - 1),
            headRows
          )}
        </>
      )}
    </div>
  );
}

/** What a block says, so that it can be found on the page. */
function Words({ item, id, language }) {
  const { t } = useTranslation();
  const { entry, role, texts } = item;
  if (entry.rows) {
    return (
      <p id={id} lang={language} className="line-clamp-3 break-words text-sm text-fg">
        {entry.rows.map(row => row.map(({ text }) => text || '–').join(' | ')).join(' / ')}
      </p>
    );
  }
  const text = texts.filter(Boolean).join(' ');
  const isWordless = role === 'Figure' && !entry.alt && !text;
  return (
    <p
      id={id}
      {...(isWordless ? {} : { lang: language })}
      className="line-clamp-4 break-words text-sm text-fg"
    >
      {role === 'Figure' && text ? text : wordsOf(t, { ...entry, role, text })}
    </p>
  );
}

function Block({ item, index, read, language, isSelected, onSelect, steps }) {
  const { t } = useTranslation();
  const id = useId();
  const place = index + 1;
  const { key, role, entry } = item;
  const roles = rolesOf(item);
  const words = `${id}-words`;
  const isLast = place === read.length;
  const arrow = (step, name, icon, isEnd) => (
    <Button
      variant="ghost"
      size="icon"
      className={CLEAR}
      data-control={`${key}:${name}`}
      aria-label={t(`accessibilityRepair.correct.${name}`, { place })}
      aria-describedby={words}
      aria-disabled={isEnd}
      onClick={() => !isEnd && steps.move(key, step, name)}
    >
      <Icon name={icon} size="sm" />
    </Button>
  );
  return (
    <li
      data-spoken={index}
      data-testid="repair-block"
      onMouseEnter={() => onSelect(index)}
      onMouseLeave={() => onSelect(null)}
      onFocus={() => onSelect(index)}
      className={`rounded-control border px-3 py-2 ${
        isSelected
          ? 'border-focus bg-subtle forced-colors:border-2 forced-colors:border-[color:Highlight]'
          : 'border-line'
      }`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span aria-hidden="true" className="min-w-5 text-sm font-semibold text-fg">
          {place}
        </span>
        {roles.length > 1 ? (
          <select
            aria-label={t('accessibilityRepair.correct.kind', { place })}
            aria-describedby={words}
            data-control={`${key}:role`}
            value={role}
            onChange={event => steps.set(key, { role: event.target.value }, 'role')}
            className={`${SELECT} ${CLEAR}`}
          >
            {roles.map(value => (
              <option key={value} value={value}>
                {kindOf(t, { role: value })}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-sm text-fg-muted">{kindOf(t, entry)}</span>
        )}
        <span className="ms-auto flex">
          {arrow(-1, 'up', 'chevron-up', index === 0)}
          {arrow(1, 'down', 'chevron-down', isLast)}
        </span>
      </div>
      <div className="mt-1">
        <Words item={item} id={words} language={language} />
      </div>
      {entry.role === 'Table' && (
        <TableChoice
          item={item}
          name={words}
          onChange={(change, name) => steps.set(key, change, name)}
        />
      )}
      {(canJoin(read, key) || canSilence(item)) && (
        <div className="-ms-3 mt-1 flex flex-wrap gap-2">
          {canJoin(read, key) && (
            <Button
              variant="ghost"
              size="sm"
              className={CLEAR}
              data-control={`${key}:join`}
              aria-describedby={words}
              onClick={() => steps.join(key)}
            >
              {t('accessibilityRepair.correct.join')}
            </Button>
          )}
          {canSilence(item) && (
            <Button
              variant="ghost"
              size="sm"
              className={CLEAR}
              data-control={`${key}:silence`}
              aria-describedby={words}
              onClick={() => steps.silence(key)}
            >
              {t('accessibilityRepair.correct.silence')}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

function SilentBlock({ item, language, onRead }) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <li
      data-testid="repair-silent-block"
      className="flex flex-wrap items-start justify-between gap-2 rounded-control border border-dashed border-line-control px-3 py-2"
    >
      <div className="min-w-0 flex-1 basis-40">
        <p className="text-xs text-fg-muted">
          {t(`accessibilityRepair.speech.${isText(item) ? 'paragraph' : 'picture'}`)}
        </p>
        <Words item={item} id={id} language={language} />
      </div>
      <Button
        variant="secondary"
        size="sm"
        className={CLEAR}
        data-control={`${item.key}:read`}
        aria-describedby={id}
        onClick={() => onRead(item.key)}
      >
        {t('accessibilityRepair.correct.read')}
      </Button>
    </li>
  );
}

/**
 * Correct how a page is read: put blocks into another order, say what they
 * are, join them, or leave them out. Nothing is saved before the person says so.
 *
 * @param {Object} props
 * @param {Object} props.correction - From `usePageCorrection`.
 * @param {string} props.language - Of the file.
 * @param {number|null} props.selected - The block that is marked on the page.
 * @param {(index: number|null) => void} props.onSelect
 * @param {(correction: Object, version: string) => Promise<void>} props.onSave
 * @param {() => void} props.onCancel
 */
function PageEditor({ correction, language, selected, onSelect, onSave, onCancel }) {
  const { t } = useTranslation();
  const announce = useSettledAnnounce();
  const { page, version, draft, error, isChanged, canUndo, change, undo } = correction;
  const rootRef = useRef(null);
  const headingRef = useRef(null);
  /** Where the focus goes once the new draft is there: the block or its neighbour. */
  const focusRef = useRef(null);
  const [state, setState] = useState({});
  useEffect(() => headingRef.current?.focus(), []);
  useEffect(() => {
    if (!focusRef.current) return;
    const wanted = focusRef.current
      .map(name => rootRef.current?.querySelector(`[data-control="${name}"]`))
      .find(Boolean);
    (wanted || headingRef.current)?.focus();
    focusRef.current = null;
  }, [draft]);

  const step = (next, focus, said) => {
    focusRef.current = focus;
    setState({});
    change(next);
    if (said) announce(said);
  };
  const text = (name, values) => t(`accessibilityRepair.correct.${name}`, values);
  const steps = {
    move(key, by, name) {
      const next = moved(draft, key, by);
      const place = next.read.findIndex(item => item.key === key) + 1;
      step(next, [`${key}:${name}`], text('placed', { place, total: next.read.length }));
    },
    set: (key, what, name) => step(withChange(draft, key, what), [`${key}:${name}`]),
    join: key =>
      step(joined(draft, key), [`${key}:join`, `${key}:role`, `${key}:up`], text('joined')),
    silence(key) {
      const at = draft.read.findIndex(item => item.key === key);
      const near = [draft.read[at + 1], draft.read[at - 1]].filter(Boolean);
      step(
        silenced(draft, key),
        near.flatMap(item => [`${item.key}:silence`, `${item.key}:up`]),
        text('silenced')
      );
    },
    read(key) {
      const next = revealed(draft, key);
      const place = next.read.findIndex(item => item.key === key) + 1;
      step(next, [`${key}:role`, `${key}:up`], text('placed', { place, total: next.read.length }));
    }
  };

  const save = async () => {
    setState({ busy: true });
    try {
      await onSave(correctionOf(page, draft), version);
    } catch (failure) {
      setState({ error: apiErrorMessage(failure, t, t('accessibilityRepair.failed')) });
    }
  };

  return (
    <div ref={rootRef} data-testid="repair-editor">
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="text-base font-semibold text-fg focus:outline-hidden"
      >
        {text('open')}
      </h2>
      <p className="mt-1 text-sm text-fg-muted">{text('hint')}</p>
      {error && (
        <div className="mt-3">
          <AnnouncedError message={apiErrorMessage(error, t, t('accessibilityRepair.failed'))} />
        </div>
      )}
      {!error && !draft && <Loading />}
      {draft && (
        <>
          {page.hasTextBefore && <p className="mt-3 text-sm text-fg">{text('goesOn')}</p>}
          {draft.read.length > 0 ? (
            <ol className="mt-3 space-y-2" aria-label={text('order')}>
              {draft.read.map((item, index) => (
                <Block
                  key={item.key}
                  item={item}
                  index={index}
                  read={draft.read}
                  language={language}
                  isSelected={selected === index}
                  onSelect={onSelect}
                  steps={steps}
                />
              ))}
            </ol>
          ) : (
            <p className="mt-3 text-sm text-fg-muted">{t('accessibilityRepair.speech.empty')}</p>
          )}
          {draft.notRead.length > 0 && (
            <>
              <h3 className="mb-2 mt-6 text-sm font-semibold text-fg">{text('notRead')}</h3>
              <ul className="space-y-2">
                {draft.notRead.map(item => (
                  <SilentBlock key={item.key} item={item} language={language} onRead={steps.read} />
                ))}
              </ul>
            </>
          )}
        </>
      )}
      <div // On a low or much enlarged screen it would hide the blocks.
        className="bottom-0 mt-4 border-t border-line bg-surface py-3 [@media(min-height:32rem)]:sticky"
      >
        {state.error && <AnnouncedError message={state.error} />}
        <div className="flex flex-wrap gap-2">
          {draft && (
            <>
              <Button
                size="sm"
                loading={state.busy}
                aria-disabled={!isChanged}
                onClick={() => isChanged && save()}
              >
                {text('save')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                aria-disabled={!canUndo || state.busy}
                onClick={() => {
                  if (!canUndo || state.busy) return;
                  undo();
                  announce(text('undone'));
                }}
              >
                {text('undo')}
              </Button>
            </>
          )}
          <Button size="sm" variant="ghost" disabled={state.busy} onClick={onCancel}>
            {t('common.cancel')}
          </Button>
        </div>
      </div>
    </div>
  );
}

export default PageEditor;
