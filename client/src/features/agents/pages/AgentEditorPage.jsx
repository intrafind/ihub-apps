// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import Switch from '../../../shared/components/Switch';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { createAgent, fetchAgent, fetchModels, updateAgent } from '../../../api';
import { getLocalizedContent } from '../../../utils/localizeContent';
import NotFound from '../../../pages/error/NotFound';
import AgentLoadError from '../components/AgentLoadError';
import { errorMessage } from '../../tasks/utils/taskFormat';
import { AGENTS_PATH, agentPath } from '../utils/agentRoutes';
import { AGENT_LIMITS, isAgentId } from '../../../../../shared/agentDefinition.js';

const EMPTY = {
  name: '',
  goal: '',
  description: '',
  instructions: '',
  model: '',
  webSearch: false,
  upload: false
};

const INPUT_CLASS =
  'mt-1 block w-full rounded-lg border border-line-control bg-control text-fg px-3 py-2 text-sm focus:outline-hidden focus:border-focus focus:ring-2 focus:ring-focus';

/** The form state of a stored agent. */
function formOf(agent) {
  return {
    name: agent.name || '',
    goal: agent.goal || '',
    description: agent.description || '',
    instructions: agent.instructions || '',
    model: agent.model || '',
    webSearch: agent.tools?.webSearch === true,
    upload: agent.tools?.upload === true
  };
}

/** The content the API takes, from the form; the agent's other tools stay. */
function contentOf(form, agent) {
  return {
    name: form.name.trim(),
    goal: form.goal.trim(),
    description: form.description.trim(),
    instructions: form.instructions,
    model: form.model || null,
    tools: { ...(agent?.tools || {}), webSearch: form.webSearch, upload: form.upload }
  };
}

/** A labelled text field with its error and an optional hint. */
function Field({ id, label, hint, error, required, children }) {
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-fg">
        {label}
        {required && (
          <span className="text-danger" aria-hidden="true">
            {' '}
            *
          </span>
        )}
      </label>
      {hint && (
        <p id={`${id}-hint`} className="mt-0.5 text-xs text-fg-tertiary">
          {hint}
        </p>
      )}
      {children}
      {error && (
        <p id={`${id}-error`} className="mt-1 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * `/agents/new` and `/agents/:agentId/edit` — what an agent is for and what it
 * works with (feature `agents`). Name and goal are required. A change is a new
 * version of the agent; a change made against an old version is refused.
 */
export default function AgentEditorPage() {
  const { agentId } = useParams();
  const editing = Boolean(agentId);
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const baseId = useId();
  const [agent, setAgent] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [models, setModels] = useState([]);
  const validId = !editing || isAgentId(agentId);
  const [loading, setLoading] = useState(editing && validId);
  const [missing, setMissing] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [errors, setErrors] = useState({});
  const [saveError, setSaveError] = useState(null);
  const [saving, setSaving] = useState(false);
  const announce = useAnnounce();

  // A failed save is said through the page's one live region.
  useEffect(() => {
    if (saveError) announce(saveError);
  }, [saveError, announce]);

  useEffect(() => {
    if (!editing || !validId) return undefined;
    let cancelled = false;
    fetchAgent(agentId)
      .then(found => {
        if (cancelled) return;
        setAgent(found);
        setForm(formOf(found));
      })
      .catch(err => {
        if (cancelled) return;
        // Only a 404 is a missing agent; anything else can be tried again.
        if (err?.status === 404) setMissing(true);
        else setLoadFailed(true);
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [agentId, editing, validId, attempt]);

  useEffect(() => {
    let cancelled = false;
    fetchModels()
      .then(list => !cancelled && setModels(Array.isArray(list) ? list : []))
      .catch(() => !cancelled && setModels([]));
    return () => {
      cancelled = true;
    };
  }, []);

  if (missing || !validId) return <NotFound />;
  if (loadFailed) {
    return (
      <AgentLoadError
        onRetry={() => {
          setLoadFailed(false);
          setLoading(true);
          setAttempt(value => value + 1);
        }}
      />
    );
  }

  const set = key => value => setForm(prev => ({ ...prev, [key]: value }));
  const fieldId = key => `${baseId}-${key}`;
  const describedBy = (key, hint) =>
    [hint ? `${fieldId(key)}-hint` : null, errors[key] ? `${fieldId(key)}-error` : null]
      .filter(Boolean)
      .join(' ') || undefined;

  function validate() {
    const found = {};
    if (!form.name.trim()) found.name = t('agents.editor.nameRequired');
    if (!form.goal.trim()) found.goal = t('agents.editor.goalRequired');
    setErrors(found);
    const first = ['name', 'goal'].find(key => found[key]);
    if (first) document.getElementById(fieldId(first))?.focus();
    return !first;
  }

  async function submit(event) {
    event.preventDefault();
    setSaveError(null);
    if (!validate()) return;
    setSaving(true);
    try {
      const content = contentOf(form, agent);
      const saved = editing
        ? await updateAgent(agent.id, content, agent.version)
        : await createAgent(content);
      navigate(agentPath(saved.id));
    } catch (err) {
      setSaveError(
        err?.code === 'VERSION_CONFLICT'
          ? t('agents.editor.conflict')
          : err?.code === 'AGENT_LIMIT_REACHED'
            ? t('agents.editor.limitReached')
            : errorMessage(err, t('agents.editor.saveFailed'))
      );
      setSaving(false);
    }
  }

  const backTo = editing ? agentPath(agentId) : AGENTS_PATH;

  return (
    <div className="min-h-full px-4 sm:px-6 py-8">
      <div className="max-w-3xl mx-auto">
        <Link
          to={backTo}
          className="inline-flex items-center gap-1 text-sm text-fg-tertiary hover:text-primary-fg"
        >
          <Icon name="chevron-left" size="sm" />
          {editing ? t('agents.editor.backToAgent') : t('agents.editor.backToList')}
        </Link>
        <h1 className="mt-3 text-2xl font-semibold text-fg">
          {editing ? t('agents.editor.editTitle') : t('agents.editor.newTitle')}
        </h1>
        <p className="mt-2 inline-flex items-center gap-2 text-sm text-fg-secondary">
          <Icon name="user" size="sm" />
          {t('agents.editor.runsAs')}
        </p>

        {loading ? (
          <p className="mt-8 text-sm text-fg-muted">{t('agents.list.loading')}</p>
        ) : (
          <form onSubmit={submit} noValidate className="mt-6 space-y-5">
            <Field
              id={fieldId('name')}
              label={t('agents.editor.name')}
              error={errors.name}
              required
            >
              <input
                id={fieldId('name')}
                type="text"
                value={form.name}
                maxLength={AGENT_LIMITS.name}
                onChange={e => set('name')(e.target.value)}
                aria-required="true"
                aria-invalid={errors.name ? 'true' : undefined}
                aria-describedby={describedBy('name')}
                className={INPUT_CLASS}
              />
            </Field>
            <Field
              id={fieldId('goal')}
              label={t('agents.editor.goal')}
              hint={t('agents.editor.goalHint')}
              error={errors.goal}
              required
            >
              <textarea
                id={fieldId('goal')}
                rows={3}
                value={form.goal}
                maxLength={AGENT_LIMITS.goal}
                onChange={e => set('goal')(e.target.value)}
                aria-required="true"
                aria-invalid={errors.goal ? 'true' : undefined}
                aria-describedby={describedBy('goal', true)}
                className={INPUT_CLASS}
              />
            </Field>
            <Field
              id={fieldId('description')}
              label={t('agents.editor.description')}
              hint={t('agents.editor.descriptionHint')}
            >
              <input
                id={fieldId('description')}
                type="text"
                value={form.description}
                maxLength={AGENT_LIMITS.description}
                onChange={e => set('description')(e.target.value)}
                aria-describedby={describedBy('description', true)}
                className={INPUT_CLASS}
              />
            </Field>
            <Field
              id={fieldId('instructions')}
              label={t('agents.editor.instructions')}
              hint={t('agents.editor.instructionsHint')}
            >
              <textarea
                id={fieldId('instructions')}
                rows={8}
                value={form.instructions}
                maxLength={AGENT_LIMITS.instructions}
                onChange={e => set('instructions')(e.target.value)}
                aria-describedby={describedBy('instructions', true)}
                className={INPUT_CLASS}
              />
            </Field>
            <Field id={fieldId('model')} label={t('agents.editor.model')}>
              <select
                id={fieldId('model')}
                value={form.model}
                onChange={e => set('model')(e.target.value)}
                className={INPUT_CLASS}
              >
                <option value="">{t('agents.editor.defaultModel')}</option>
                {models.map(model => (
                  <option key={model.id} value={model.id}>
                    {getLocalizedContent(model.name, i18n.language) || model.id}
                  </option>
                ))}
                {form.model && !models.some(model => model.id === form.model) && (
                  <option value={form.model}>{form.model}</option>
                )}
              </select>
            </Field>
            <fieldset className="space-y-3">
              <legend className="text-sm font-medium text-fg">
                {t('agents.editor.worksWith')}
              </legend>
              <Switch
                checked={form.webSearch}
                onChange={set('webSearch')}
                label={t('agents.editor.webSearch')}
              />
              <Switch
                checked={form.upload}
                onChange={set('upload')}
                label={t('agents.editor.upload')}
              />
            </fieldset>

            {saveError && (
              <div className="rounded-lg border border-danger/30 bg-danger-subtle px-4 py-3 text-sm text-danger-strong">
                {saveError}
              </div>
            )}

            <div className="flex flex-wrap gap-3 pt-2">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium text-white bg-primary hover:bg-primary-hover disabled:opacity-60"
              >
                {saving
                  ? t('common.saving')
                  : editing
                    ? t('agents.editor.save')
                    : t('agents.editor.create')}
              </button>
              <Link
                to={backTo}
                className="inline-flex items-center px-4 py-2 rounded-lg text-sm font-medium border border-button-secondary-border bg-button-secondary text-button-secondary-fg hover:bg-button-secondary-hover"
              >
                {t('common.cancel')}
              </Link>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
