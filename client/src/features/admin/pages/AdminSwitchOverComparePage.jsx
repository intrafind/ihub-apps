// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { fetchModels } from '../../../api/endpoints/models';
import { getLocalizedContent } from '../../../utils/localizeContent';
import AdminBreadcrumb from '../components/AdminBreadcrumb';
import AdminLoadError from '../components/AdminLoadError';
import AdminPageSkeleton from '../components/AdminPageSkeleton';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import {
  CALLOUT_CLASS,
  CHECKBOX_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  PRIMARY_BUTTON_CLASS,
  RADIO_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../components/formStyles';
import { isImported } from '../components/switch-over/AssistantList';
import {
  SWITCH_OVER_PATH,
  SwitchOverGate,
  assistantName,
  comparisonHref,
  switchOverError,
  switchOverHref
} from '../components/switch-over/switchOverUi';
import {
  fetchSwitchOver,
  fetchSwitchOverAssistant,
  startComparison
} from '../../../api/switchOversAdminApi';

/** What the server takes (`server/services/switchOver/limits.js`). */
const MAX_QUESTIONS = 100;
const QUESTION_CHARS = 8000;
const ANSWER_CHARS = 40_000;

let nextId = 0;
const emptyQuestion = () => ({ id: ++nextId, question: '', oldAnswer: '', variables: {} });

/** Nothing typed in yet: the baseline of the check before leaving. */
const NOTHING_TYPED = [];

const withoutEmpty = values =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim()));

/** Questions typed in, each with the answer the old assistant gave. */
function OwnQuestions({ questions, onChange, variables, language }) {
  const { t } = useTranslation();
  const id = useId();
  const change = (at, fields) =>
    onChange(questions.map(entry => (entry.id === at ? { ...entry, ...fields } : entry)));
  return (
    <div className="space-y-4">
      {questions.map((entry, index) => {
        const field = name => `${id}-${entry.id}-${name}`;
        return (
          <fieldset key={entry.id} className="space-y-3 rounded-md border border-line p-3">
            <legend className="px-1 text-sm font-medium text-fg">
              {t('admin.switchOver.start.questionNumber', { n: index + 1 })}
            </legend>
            <div>
              <label htmlFor={field('question')} className={LABEL_CLASS}>
                {t('admin.switchOver.start.question')}
              </label>
              <textarea
                id={field('question')}
                rows={2}
                maxLength={QUESTION_CHARS}
                className={INPUT_CLASS}
                value={entry.question}
                onChange={event => change(entry.id, { question: event.target.value })}
              />
            </div>
            {variables.map(variable => (
              <div key={variable.name}>
                <label htmlFor={field(variable.name)} className={LABEL_CLASS}>
                  {getLocalizedContent(variable.label, language) || variable.name}
                </label>
                <input
                  id={field(variable.name)}
                  type="text"
                  maxLength={4000}
                  className={INPUT_CLASS}
                  value={entry.variables[variable.name] || ''}
                  onChange={event =>
                    change(entry.id, {
                      variables: { ...entry.variables, [variable.name]: event.target.value }
                    })
                  }
                />
              </div>
            ))}
            <div>
              <label htmlFor={field('answer')} className={LABEL_CLASS}>
                {t('admin.switchOver.start.oldAnswer')}
              </label>
              <textarea
                id={field('answer')}
                rows={3}
                maxLength={ANSWER_CHARS}
                className={INPUT_CLASS}
                value={entry.oldAnswer}
                onChange={event => change(entry.id, { oldAnswer: event.target.value })}
              />
            </div>
            {questions.length > 1 && (
              <button
                type="button"
                className={SECONDARY_BUTTON_CLASS}
                aria-label={t('admin.switchOver.start.removeQuestion', { n: index + 1 })}
                onClick={() => onChange(questions.filter(other => other !== entry))}
              >
                {t('admin.switchOver.start.remove')}
              </button>
            )}
          </fieldset>
        );
      })}
      <button
        type="button"
        className={SECONDARY_BUTTON_CLASS}
        disabled={questions.length >= MAX_QUESTIONS}
        onClick={() => onChange([...questions, emptyQuestion()])}
      >
        <Icon name="plus" size="sm" />
        {t('admin.switchOver.start.addQuestion')}
      </button>
    </div>
  );
}

function ModelSelect({ id, label, hint, none, models, value, onChange }) {
  const { i18n } = useTranslation();
  return (
    <div>
      <label htmlFor={id} className={LABEL_CLASS}>
        {label}
      </label>
      <select
        id={id}
        className={INPUT_CLASS}
        value={value}
        aria-describedby={`${id}-hint`}
        onChange={event => onChange(event.target.value)}
      >
        <option value="">{none}</option>
        {models.map(model => (
          <option key={model.id} value={model.id}>
            {getLocalizedContent(model.name, i18n.language) || model.id}
          </option>
        ))}
      </select>
      <p id={`${id}-hint`} className="mt-1 text-sm text-fg-muted">
        {hint}
      </p>
    </div>
  );
}

/** The questions and models of a comparison with one assistant. */
function CompareForm({ run, assistant, models }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const announce = useAnnounce();
  const id = useId();
  const past = Math.min(assistant.pastAnswers.length, MAX_QUESTIONS);
  const [source, setSource] = useState(past > 0 ? 'export' : 'own');
  const [questions, setQuestions] = useState(() => [emptyQuestion()]);
  const [skipCompared, setSkipCompared] = useState(false);
  const [modelId, setModelId] = useState('');
  const [judgeModelId, setJudgeModelId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const own = questions.filter(({ question }) => question.trim());
  const typed = questions.filter(({ question, oldAnswer }) => question.trim() || oldAnswer.trim());
  const { blocker, markSaved } = useUnsavedChanges(NOTHING_TYPED, typed);

  const start = async event => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const comparison = await startComparison(run.id, {
        assistant: assistant.key,
        ...(source === 'own' && {
          questions: own.map(({ question, oldAnswer, variables }) => ({
            question,
            oldAnswer,
            variables: withoutEmpty(variables)
          }))
        }),
        ...(source === 'export' && skipCompared && { skipCompared }),
        ...(modelId && { modelId }),
        ...(judgeModelId && { judgeModelId })
      });
      markSaved();
      navigate(comparisonHref(run.id, comparison.id));
    } catch (failure) {
      const text = switchOverError(failure, t, i18n.language);
      setError(text);
      announce(text);
      setBusy(false);
    }
  };

  return (
    <form onSubmit={start} className="space-y-6" data-testid="switch-over-compare-form">
      <fieldset className="space-y-3">
        <legend className="text-base font-semibold text-fg-strong">
          {t('admin.switchOver.start.questions')}
        </legend>
        {past > 0 && (
          <div className="space-y-2">
            {['export', 'own'].map(option => (
              <label key={option} className="flex items-start gap-2 text-sm text-fg">
                <input
                  type="radio"
                  name={`${id}-source`}
                  className={`${RADIO_CLASS} mt-0.5`}
                  checked={source === option}
                  onChange={() => setSource(option)}
                />
                {option === 'export'
                  ? t('admin.switchOver.start.fromExport', { count: past })
                  : t('admin.switchOver.start.own')}
              </label>
            ))}
          </div>
        )}
        {source === 'export' && assistant.pastAnswers.length > MAX_QUESTIONS && (
          <p className="text-sm text-fg-muted">
            {t('admin.switchOver.start.onlyFirst', {
              max: MAX_QUESTIONS,
              total: assistant.pastAnswers.length
            })}
          </p>
        )}
        {source === 'export' && (
          <label className="flex items-start gap-2 text-sm text-fg">
            <input
              type="checkbox"
              className={`${CHECKBOX_CLASS} mt-0.5`}
              checked={skipCompared}
              onChange={event => setSkipCompared(event.target.checked)}
            />
            {t('admin.switchOver.start.skipCompared')}
          </label>
        )}
        {source === 'own' && (
          <OwnQuestions
            questions={questions}
            onChange={setQuestions}
            variables={assistant.app.variables || []}
            language={i18n.language}
          />
        )}
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <ModelSelect
          id={`${id}-model`}
          label={t('admin.switchOver.start.model')}
          hint={t('admin.switchOver.start.modelHint')}
          none={t('admin.switchOver.start.appModel')}
          models={models}
          value={modelId}
          onChange={setModelId}
        />
        <ModelSelect
          id={`${id}-judge`}
          label={t('admin.switchOver.start.judge')}
          hint={t('admin.switchOver.start.judgeHint')}
          none={t('admin.switchOver.start.noJudge')}
          models={models}
          value={judgeModelId}
          onChange={setJudgeModelId}
        />
      </div>
      <div className={CALLOUT_CLASS.info}>{t('admin.switchOver.start.note')}</div>
      {error && <div className={CALLOUT_CLASS.danger}>{error}</div>}
      <button
        type="submit"
        className={PRIMARY_BUTTON_CLASS}
        disabled={busy || (source === 'own' && own.length === 0)}
      >
        {t('admin.switchOver.start.submit')}
      </button>
      <UnsavedChangesDialog blocker={blocker} />
    </form>
  );
}

function Compare() {
  const { switchOverId } = useParams();
  const [params, setParams] = useSearchParams();
  const key = params.get('assistant');
  const { t, i18n } = useTranslation();
  const id = useId();
  const [run, setRun] = useState(null);
  const [assistant, setAssistant] = useState(null);
  const [models, setModels] = useState([]);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setRun(await fetchSwitchOver(switchOverId));
    } catch (failure) {
      setError(failure);
    }
  }, [switchOverId]);
  useEffect(() => {
    void load();
    // Without the list the app's own model answers.
    fetchModels()
      .then(setModels)
      .catch(() => {});
  }, [load]);

  const imported = (run?.assistants || []).filter(isImported);
  const current = imported.find(candidate => candidate.key === key) || imported[0];
  const currentKey = current?.key;
  useEffect(() => {
    if (!currentKey) return undefined;
    let wanted = true;
    setAssistant(null);
    fetchSwitchOverAssistant(switchOverId, currentKey)
      .then(data => wanted && setAssistant(data))
      .catch(failure => wanted && setError(failure));
    return () => {
      wanted = false;
    };
  }, [switchOverId, currentKey]);

  if (error) {
    return (
      <AdminLoadError
        title={t('admin.switchOver.run.loadError')}
        message={switchOverError(error, t, i18n.language)}
        onRetry={load}
      />
    );
  }
  if (!run) return <AdminPageSkeleton rows={3} />;
  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <header>
        <AdminBreadcrumb
          crumbs={[
            { label: t('admin.switchOver.title'), href: SWITCH_OVER_PATH },
            { label: run.productName, href: switchOverHref(run.id) },
            { label: t('admin.switchOver.start.crumb') }
          ]}
        />
        <h1 className="text-2xl font-bold text-fg-strong">{t('admin.switchOver.start.title')}</h1>
        <p className="mt-1 text-sm text-fg-muted">{t('admin.switchOver.start.intro')}</p>
      </header>
      {!current && (
        <div className={CALLOUT_CLASS.info}>{t('admin.switchOver.errors.notImported')}</div>
      )}
      {current && (
        <div className="max-w-md">
          <label htmlFor={`${id}-assistant`} className={LABEL_CLASS}>
            {t('admin.switchOver.start.assistant')}
          </label>
          <select
            id={`${id}-assistant`}
            className={INPUT_CLASS}
            value={current.key}
            onChange={event => setParams({ assistant: event.target.value }, { replace: true })}
          >
            {imported.map(candidate => (
              <option key={candidate.key} value={candidate.key}>
                {assistantName(candidate, t)}
              </option>
            ))}
          </select>
        </div>
      )}
      {current && !assistant && <AdminPageSkeleton rows={2} hasHeader={false} />}
      {assistant && (
        <CompareForm key={assistant.key} run={run} assistant={assistant} models={models} />
      )}
    </div>
  );
}

/** Start a comparison (`/admin/switch-over/:switchOverId/compare?assistant=…`). */
export default function AdminSwitchOverComparePage() {
  return (
    <SwitchOverGate>
      <Compare />
    </SwitchOverGate>
  );
}
