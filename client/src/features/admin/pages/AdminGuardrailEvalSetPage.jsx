// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import AdminLoadError from '../components/AdminLoadError';
import AdminPageSkeleton from '../components/AdminPageSkeleton';
import AdminSaveBar from '../components/AdminSaveBar';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import ImplicitSubmit from '../../../shared/components/ImplicitSubmit';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import {
  CALLOUT_CLASS,
  DANGER_BUTTON_CLASS,
  HELP_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../components/formStyles';
import {
  createEvalSet,
  duplicateEvalSet,
  fetchEvalSet,
  fetchEvalSetEntries,
  saveEvalSet
} from '../../../api/guardrailEvalAdminApi';
import { getAdminApiErrorMessage } from '../../../api/adminApi';
import {
  ImportProblems,
  SET_LANGUAGES,
  isOwnSet,
  kindLabel,
  languageLabel,
  setName as nameOfSet
} from '../components/guardrails/evalUi';
import { ENTITY_KINDS, BUILTIN_KINDS } from '../../../../../shared/guardrails/kinds.js';

/** The kinds the editor offers, people's data first. */
const MARK_KINDS = [...ENTITY_KINDS, ...BUILTIN_KINDS, 'secret', 'word'];
const OWN_LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const MAX_TEXTS = 2000;
const MAX_CHARS = 20000;

let nextKey = 1;
const newKey = () => `entry-${nextKey++}`;

/** An editor entry from a stored one: marks keep their value, so they follow edits. */
function toDraft(entry) {
  return {
    key: newKey(),
    id: entry.id,
    text: entry.text || '',
    tags: entry.tags,
    marks: (entry.expect || []).map(span => ({
      key: newKey(),
      start: span.start,
      end: span.end,
      kind: span.kind,
      value: (entry.text || '').slice(span.start, span.end)
    }))
  };
}

/**
 * Where a mark is after its text changed: where it was if the passage is
 * still there, else the nearest place the passage occurs, else nowhere.
 */
function relocate(mark, text) {
  if (text.slice(mark.start, mark.end) === mark.value) return mark;
  let best = -1;
  for (let at = text.indexOf(mark.value); at >= 0; at = text.indexOf(mark.value, at + 1)) {
    if (best < 0 || Math.abs(at - mark.start) < Math.abs(best - mark.start)) best = at;
  }
  return best < 0 ? null : { ...mark, start: best, end: best + mark.value.length };
}

/**
 * Where a mark is after one edit: before the changed part it stays, after it
 * it moves by the length change, and only a mark the edit touched is looked
 * for by its passage. So of two equal marked passages, each keeps its own.
 */
function follow(mark, before, after) {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail++;
  }
  if (mark.end <= head) return mark;
  if (mark.start >= before.length - tail) {
    const shift = after.length - before.length;
    return { ...mark, start: mark.start + shift, end: mark.end + shift };
  }
  return relocate(mark, after);
}

/** What the server stores: offsets, kinds and the passage it checks them by. */
function toEntry(draft) {
  return {
    ...(draft.id ? { id: draft.id } : {}),
    text: draft.text,
    expect: draft.marks
      .slice()
      .sort((a, b) => a.start - b.start)
      .map(({ start, end, kind, value }) => ({ start, end, kind, value })),
    ...(draft.tags?.length ? { tags: draft.tags } : {})
  };
}

/** The value the unsaved-changes guard compares: what a save would send. */
function snapshotOf(name, language, drafts) {
  return { name, language, entries: drafts.map(toEntry) };
}

/** The UI language when the set editor offers it, else English. */
function defaultLanguage(lang) {
  const code = lang?.slice(0, 2);
  return SET_LANGUAGES.includes(code) ? code : 'en';
}

/** One text: paste it, select a passage, say what it is. */
function EntryEditor({ draft, index, onChange, onRemove, canRemove }) {
  const { t } = useTranslation();
  const areaRef = useRef(null);
  const [selection, setSelection] = useState(null);
  const [kind, setKind] = useState('name');
  const [ownLabel, setOwnLabel] = useState('');
  const textId = `eval-text-${draft.key}`;
  const kindId = `eval-kind-${draft.key}`;

  const readSelection = () => {
    const area = areaRef.current;
    if (!area) return;
    const { selectionStart: start, selectionEnd: end } = area;
    // A selection that starts or ends in spaces marks the words, not the spaces.
    let from = start;
    let to = end;
    while (from < to && /\s/.test(draft.text[from])) from++;
    while (to > from && /\s/.test(draft.text[to - 1])) to--;
    setSelection(to > from ? { start: from, end: to } : null);
  };

  // React's onSelect misses a selection made without mouse or keys (Select
  // all from the context menu, assistive technology): listen natively too.
  const readRef = useRef(readSelection);
  readRef.current = readSelection;
  useEffect(() => {
    const area = areaRef.current;
    if (!area) return undefined;
    const listener = () => readRef.current();
    area.addEventListener('select', listener);
    return () => area.removeEventListener('select', listener);
  }, []);

  const ownKind = kind === 'custom' ? `custom:${ownLabel.trim()}` : kind;
  const ownLabelValid = kind !== 'custom' || OWN_LABEL.test(ownLabel.trim());

  const mark = () => {
    if (!selection || !ownLabelValid) return;
    const value = draft.text.slice(selection.start, selection.end);
    const exists = draft.marks.some(
      m => m.start === selection.start && m.end === selection.end && m.kind === ownKind
    );
    if (!exists) {
      onChange({
        ...draft,
        marks: [...draft.marks, { key: newKey(), ...selection, kind: ownKind, value }]
      });
    }
    setSelection(null);
    // Back to the text with the cursor after the passage, ready for the next one.
    const area = areaRef.current;
    if (area) {
      area.focus();
      area.setSelectionRange(selection.end, selection.end);
    }
  };

  const changeText = text => {
    const marks = [];
    for (const moved of draft.marks.map(m => follow(m, draft.text, text))) {
      // Two marks that end on the same passage as the same kind are one:
      // a duplicate would always count once as missed.
      const twin =
        moved &&
        marks.some(m => m.start === moved.start && m.end === moved.end && m.kind === moved.kind);
      if (moved && !twin) marks.push(moved);
    }
    onChange({ ...draft, text, marks });
    setSelection(null);
  };

  const dropped = draft.droppedMarks || 0;
  const announce = useAnnounce();
  useEffect(() => {
    if (dropped > 0) {
      announce(
        t('admin.guardrails.evaluation.editor.marksDropped', {
          count: dropped,
          defaultValue: '{{count}} marked passages are no longer in the text and were removed.'
        })
      );
    }
  }, [dropped, announce, t]);

  return (
    <li className="rounded-lg border border-line bg-surface p-4" data-testid="eval-set-entry">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={textId} className="font-medium text-fg-strong">
          {t('admin.guardrails.evaluation.editor.textLabel', 'Text {{number}}', {
            number: index + 1
          })}
        </label>
        {canRemove && (
          <button
            type="button"
            onClick={onRemove}
            className="text-sm text-fg-muted underline hover:text-fg-strong"
          >
            {t('admin.guardrails.evaluation.editor.removeText', 'Remove text')}
          </button>
        )}
      </div>
      <textarea
        id={textId}
        ref={areaRef}
        value={draft.text}
        rows={4}
        maxLength={MAX_CHARS}
        onChange={event => changeText(event.target.value)}
        onSelect={readSelection}
        onKeyUp={readSelection}
        onMouseUp={readSelection}
        aria-describedby={`${textId}-hint`}
        className={`${INPUT_CLASS} mt-2`}
      />
      <p id={`${textId}-hint`} className={HELP_CLASS}>
        {t(
          'admin.guardrails.evaluation.editor.markHint',
          'Select a passage in the text, choose what it is and press Mark.'
        )}
      </p>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <div>
          <label htmlFor={kindId} className="sr-only">
            {t('admin.guardrails.evaluation.editor.kindLabel', 'What the passage is')}
          </label>
          <select
            id={kindId}
            value={kind}
            onChange={event => setKind(event.target.value)}
            className={INPUT_CLASS}
          >
            {MARK_KINDS.map(code => (
              <option key={code} value={code}>
                {kindLabel(code, t)}
              </option>
            ))}
            <option value="custom">
              {t('admin.guardrails.evaluation.editor.ownLabel', 'Own label…')}
            </option>
          </select>
        </div>
        {kind === 'custom' && (
          <div>
            <label htmlFor={`${kindId}-own`} className="sr-only">
              {t('admin.guardrails.evaluation.editor.ownLabelName', 'Own label')}
            </label>
            <input
              id={`${kindId}-own`}
              type="text"
              value={ownLabel}
              maxLength={40}
              placeholder={t(
                'admin.guardrails.evaluation.editor.ownLabelPlaceholder',
                'e.g. project-code'
              )}
              onChange={event => setOwnLabel(event.target.value.toLowerCase())}
              aria-invalid={ownLabel && !ownLabelValid ? 'true' : undefined}
              className={INPUT_CLASS}
            />
          </div>
        )}
        <button
          type="button"
          onClick={mark}
          disabled={!selection || !ownLabelValid}
          className={SECONDARY_BUTTON_CLASS}
        >
          {selection
            ? t('admin.guardrails.evaluation.editor.markSelection', 'Mark "{{passage}}"', {
                passage:
                  draft.text.slice(selection.start, selection.end).slice(0, 40) +
                  (selection.end - selection.start > 40 ? '…' : '')
              })
            : t('admin.guardrails.evaluation.editor.mark', 'Mark')}
        </button>
      </div>
      {dropped > 0 && (
        <p className="mt-2 text-sm text-fg-muted">
          {t('admin.guardrails.evaluation.editor.marksDropped', {
            count: dropped,
            defaultValue: '{{count}} marked passages are no longer in the text and were removed.'
          })}
        </p>
      )}
      <h3 className="sr-only">
        {t('admin.guardrails.evaluation.editor.marksTitle', 'Marked passages')}
      </h3>
      {draft.marks.length === 0 ? (
        <p className="mt-2 text-sm text-fg-muted">
          {t(
            'admin.guardrails.evaluation.editor.noMarks',
            'Nothing marked: a guardrail should find nothing in this text.'
          )}
        </p>
      ) : (
        <ul className="mt-2 flex flex-wrap gap-2" data-testid="eval-set-marks">
          {draft.marks
            .slice()
            .sort((a, b) => a.start - b.start)
            .map(m => (
              <li
                key={m.key}
                className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-muted px-2 py-0.5 text-sm"
              >
                <span className="font-medium">{kindLabel(m.kind, t)}:</span>
                <span className="max-w-[16rem] truncate">{m.value}</span>
                <button
                  type="button"
                  onClick={() => onChange({ ...draft, marks: draft.marks.filter(x => x !== m) })}
                  aria-label={t(
                    'admin.guardrails.evaluation.editor.removeMark',
                    'Remove the mark on "{{passage}}"',
                    {
                      passage: m.value
                    }
                  )}
                  className="ml-1 rounded-full p-0.5 text-fg-muted hover:text-fg-strong"
                >
                  <Icon name="x" size="xs" />
                </button>
              </li>
            ))}
        </ul>
      )}
    </li>
  );
}

/**
 * Admin → Guardrails → Evaluation → own sample texts
 * (`/admin/guardrails/evaluation/sets/:setId`, `new` for a new set; #4433
 * slice 4). Paste a text, select a passage and say what it is; the marks
 * list is the control, so nothing depends on colour. A shipped set opens
 * read-only with a button to copy it.
 */
export default function AdminGuardrailEvalSetPage() {
  const { t, i18n } = useTranslation();
  const { setId } = useParams();
  const navigate = useNavigate();
  const announce = useAnnounce();
  const isNew = setId === 'new';
  const [meta, setMeta] = useState(null);
  const [name, setName] = useState('');
  const [language, setLanguage] = useState(() => defaultLanguage(i18n.language));
  const [drafts, setDrafts] = useState(() => (isNew ? [toDraft({ text: '' })] : null));
  const [loadError, setLoadError] = useState(null);
  const [saveError, setSaveError] = useState(null);
  const [saving, setSaving] = useState(false);
  // What was loaded or last saved; the page is dirty while the edited value differs.
  const [savedValue, setSavedValue] = useState(() =>
    isNew ? snapshotOf('', defaultLanguage(i18n.language), [toDraft({ text: '' })]) : null
  );

  // The UI language only names shipped sets; switching it must not reload
  // (and so throw away) what is being edited.
  const languageRef = useRef(i18n.language);
  languageRef.current = i18n.language;

  const load = useCallback(async () => {
    if (isNew) return;
    try {
      const set = await fetchEvalSet(setId);
      // Shipped texts are not shown here: reading them is an audit entry for nothing.
      const entries = isOwnSet(set) ? await fetchEvalSetEntries(setId) : [];
      setMeta(set);
      setName(nameOfSet(set, languageRef.current));
      setLanguage(set.language);
      const loaded = entries.map(toDraft);
      setDrafts(loaded);
      setSavedValue(snapshotOf(nameOfSet(set, languageRef.current), set.language, loaded));
      setSaveError(null);
      setLoadError(null);
    } catch (error) {
      setLoadError(getAdminApiErrorMessage(error));
    }
  }, [isNew, setId]);

  useEffect(() => {
    void load();
  }, [load]);

  const readOnly = !isNew && meta && !isOwnSet(meta);
  const currentValue = useMemo(
    () => (drafts ? snapshotOf(name, language, drafts) : null),
    [name, language, drafts]
  );
  const {
    isDirty: dirty,
    blocker,
    markSaved
  } = useUnsavedChanges(readOnly ? null : savedValue, currentValue);

  useEffect(() => {
    if (saveError) announce(getAdminApiErrorMessage(saveError));
  }, [saveError, announce]);

  const discard = () => {
    if (isNew) {
      setName('');
      setLanguage(defaultLanguage(i18n.language));
      setDrafts([toDraft({ text: '' })]);
    } else void load();
  };

  const update = (key, next) => {
    setDrafts(current =>
      current.map(draft => {
        if (draft.key !== key) return draft;
        const lost = draft.marks.length - next.marks.length;
        const textChanged = draft.text !== next.text;
        return {
          ...next,
          droppedMarks: textChanged && lost > 0 ? lost : textChanged ? 0 : next.droppedMarks
        };
      })
    );
  };

  const save = async event => {
    event?.preventDefault();
    if (!canSaveNow()) return;
    // Empty texts are left out, and out of the editor too, so a problem's
    // number ("Text 3") is the number the admin sees.
    const kept = drafts.filter(draft => draft.text.trim());
    if (kept.length !== drafts.length) setDrafts(kept);
    const body = { name: name.trim(), language, entries: kept.map(toEntry) };
    setSaving(true);
    setSaveError(null);
    try {
      if (isNew) {
        const created = await createEvalSet(body);
        markSaved();
        announce(t('admin.guardrails.evaluation.editor.saved', 'Sample texts saved.'));
        navigate(`/admin/guardrails/evaluation/sets/${encodeURIComponent(created.id)}`, {
          replace: true
        });
      } else {
        const saved = await saveEvalSet(setId, body, meta?.revision);
        setMeta(saved);
        setSavedValue(snapshotOf(name, language, kept));
        announce(t('admin.guardrails.evaluation.editor.saved', 'Sample texts saved.'));
      }
    } catch (error) {
      setSaveError(error);
    } finally {
      setSaving(false);
    }
  };

  function canSaveNow() {
    return Boolean(!readOnly && name.trim() && drafts.some(draft => draft.text.trim()));
  }

  const copy = async () => {
    try {
      const created = await duplicateEvalSet(setId);
      navigate(`/admin/guardrails/evaluation/sets/${encodeURIComponent(created.id)}`);
    } catch (error) {
      setSaveError(error);
    }
  };

  if (loadError) {
    return (
      <div className="p-6">
        <AdminLoadError
          framed={false}
          title={t(
            'admin.guardrails.evaluation.editor.loadError',
            'The sample texts could not be loaded'
          )}
          message={loadError}
          action={{ label: t('common.retry', 'Retry'), onClick: load }}
        />
      </div>
    );
  }
  if (!drafts) return <AdminPageSkeleton />;

  const texts = drafts.filter(draft => draft.text.trim()).length;
  const canSave = Boolean(!readOnly && name.trim() && texts > 0 && !saving);

  return (
    <div
      className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8"
      data-testid="admin-guardrail-eval-set"
    >
      <nav aria-label={t('admin.docs.breadcrumb', 'Breadcrumb')} className="mb-2 text-sm">
        <Link to="/admin/guardrails" className="text-fg-muted hover:underline">
          {t('admin.nav.guardrails', 'Guardrails')}
        </Link>
        <span className="mx-1 text-fg-muted" aria-hidden="true">
          /
        </span>
        <Link to="/admin/guardrails/evaluation" className="text-fg-muted hover:underline">
          {t('admin.guardrails.evaluation.title', 'Evaluation')}
        </Link>
      </nav>
      <h1 className="text-2xl font-bold text-fg-strong">
        {isNew
          ? t('admin.guardrails.evaluation.editor.newTitle', 'New sample texts')
          : readOnly
            ? nameOfSet(meta, i18n.language)
            : t('admin.guardrails.evaluation.editor.editTitle', 'Edit sample texts')}
      </h1>
      <p className="mt-1 max-w-3xl text-sm text-fg-muted">
        {t(
          'admin.guardrails.evaluation.editor.intro',
          'Write or paste texts like the ones your users send, and mark every passage a guardrail should find. An evaluation then shows how much of it the guardrail finds. The texts are stored encrypted.'
        )}
      </p>

      {readOnly ? (
        <div className={`${CALLOUT_CLASS.info} mt-4 flex flex-wrap items-center gap-3`}>
          <span>
            {t(
              'admin.guardrails.evaluation.editor.shippedHint',
              'Shipped sample texts cannot be changed. Make a copy to change them.'
            )}
          </span>
          <button type="button" onClick={copy} className={SECONDARY_BUTTON_CLASS}>
            {t('admin.guardrails.evaluation.copySet', 'Make a copy')}
          </button>
        </div>
      ) : null}
      {readOnly && saveError && (
        <div className={`${CALLOUT_CLASS.danger} mt-4`}>
          <p>{getAdminApiErrorMessage(saveError)}</p>
        </div>
      )}
      {readOnly ? null : (
        <form onSubmit={save} noValidate className="mt-6 space-y-6">
          <ImplicitSubmit disabled={!canSave} />
          <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
            <div>
              <label htmlFor="eval-set-name" className={LABEL_CLASS}>
                {t('admin.guardrails.evaluation.setNameLabel', 'Name')}
              </label>
              <input
                id="eval-set-name"
                type="text"
                value={name}
                maxLength={100}
                onChange={event => setName(event.target.value)}
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label htmlFor="eval-set-language" className={LABEL_CLASS}>
                {t('admin.guardrails.evaluation.setLanguageLabel', 'Language of the texts')}
              </label>
              <select
                id="eval-set-language"
                value={language}
                onChange={event => setLanguage(event.target.value)}
                className={INPUT_CLASS}
              >
                {SET_LANGUAGES.map(code => (
                  <option key={code} value={code}>
                    {languageLabel(code, t)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <ol className="space-y-4">
            {drafts.map((draft, index) => (
              <EntryEditor
                key={draft.key}
                draft={draft}
                index={index}
                canRemove={drafts.length > 1}
                onChange={next => update(draft.key, next)}
                onRemove={() => setDrafts(current => current.filter(d => d.key !== draft.key))}
              />
            ))}
          </ol>
          <button
            type="button"
            disabled={drafts.length >= MAX_TEXTS}
            onClick={() => setDrafts(current => [...current, toDraft({ text: '' })])}
            className={SECONDARY_BUTTON_CLASS}
          >
            <Icon name="plus" size="sm" />
            {t('admin.guardrails.evaluation.editor.addText', 'Add a text')}
          </button>

          {saveError && (
            <div className={CALLOUT_CLASS.danger}>
              <p>{getAdminApiErrorMessage(saveError)}</p>
              <ImportProblems error={saveError} unit="text" />
              {saveError?.response?.status === 412 && (
                <button type="button" onClick={load} className={`${DANGER_BUTTON_CLASS} mt-2`}>
                  {t('admin.guardrails.evaluation.editor.reload', 'Load the current version')}
                </button>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
            {!isNew && !dirty && (
              <Link
                to={`/admin/guardrails/evaluation?setId=${encodeURIComponent(setId)}`}
                className={SECONDARY_BUTTON_CLASS}
              >
                {t('admin.guardrails.evaluation.editor.evaluate', 'Evaluate with these texts')}
              </Link>
            )}
            <span className="text-sm text-fg-muted">
              {!dirty &&
                t('admin.guardrails.evaluation.setFacts', {
                  count: texts,
                  defaultValue: '{{count}} texts'
                })}
            </span>
          </div>
        </form>
      )}
      {!readOnly && (
        <AdminSaveBar
          dirty={dirty}
          saving={saving}
          onSave={() => void save()}
          onDiscard={discard}
          saveDisabled={!canSave}
          saveLabel={
            isNew
              ? t('admin.guardrails.evaluation.editor.create', 'Create')
              : t('admin.guardrails.evaluation.editor.save', 'Save')
          }
        />
      )}
      <UnsavedChangesDialog blocker={blocker} />
    </div>
  );
}
