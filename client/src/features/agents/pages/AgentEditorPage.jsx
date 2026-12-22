// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import Switch from '../../../shared/components/Switch';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import {
  createAgent,
  createProvidedAgent,
  fetchAgent,
  fetchModels,
  fetchProvidedAgent,
  fetchProvidedAgentGroups,
  fetchProvidedAgentMemory,
  saveProvidedAgentMemory,
  fetchIdentityGroups,
  updateAgent,
  updateProvidedAgent
} from '../../../api';
import { fetchUserWorkflows } from '../../../api/endpoints/userWorkflows';
import { getLocalizedContent } from '../../../utils/localizeContent';
import NotFound from '../../../pages/error/NotFound';
import AgentLoadError from '../components/AgentLoadError';
import AgentToolsSection from '../components/AgentToolsSection';
import AgentIdentitySection, {
  identityBodyOf,
  identityErrorsOf,
  identityFormOf
} from '../components/AgentIdentitySection';
import UnattendedConsentCard from '../components/UnattendedConsentCard';
import AgentLessonsPanel from '../components/AgentLessonsPanel';
import AgentMemoryPanel from '../components/AgentMemoryPanel';
import { AGENT_LEARNING_FEATURE } from '../../../../../shared/agentLearning.js';
import { useAuth } from '../../../shared/contexts/AuthContext';
import { errorMessage } from '../../tasks/utils/taskFormat';
import { AGENTS_PATH, PROVIDED_AGENTS_PATH, agentPath } from '../utils/agentRoutes';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import {
  AGENT_LIMITS,
  DEFAULT_PLAN_APPROVAL,
  isAgentId
} from '../../../../../shared/agentDefinition.js';

import { TEMPLATE_PARAM, formOfTemplate, offeredTemplates } from '../utils/agentTemplates';

/** The feature that offers planned mode. */
const PLANNED_MODE_FEATURE = 'agentPlannedMode';

const EMPTY = {
  name: '',
  goal: '',
  description: '',
  instructions: '',
  model: '',
  webSearch: false,
  upload: false,
  skills: false,
  integrations: [],
  projects: [],
  mode: 'free',
  procedure: null,
  planApproval: { ...DEFAULT_PLAN_APPROVAL },
  memoryScope: 'personal',
  groups: [],
  userSettableFields: [],
  ...identityFormOf(null)
};

const INPUT_CLASS =
  'mt-1 block w-full rounded-lg border border-line-control bg-control text-fg px-3 py-2 text-sm focus:outline-hidden focus:border-focus focus:ring-2 focus:ring-focus';

/** The form state of a stored agent. */
/**
 * The editor after an approved lesson changed the agent's instructions on the
 * server: the form takes the new instructions and version, unless it holds
 * instructions of its own not yet saved; then it keeps both, and saving them
 * meets the version conflict instead of removing the lesson silently.
 *
 * @param {Object} form - The form as it is.
 * @param {Object} agent - The agent the form was loaded from.
 * @param {Object} fresh - The agent as stored now.
 * @returns {{form: Object, agent: Object}}
 */
export function afterLessonApplied(form, agent, fresh) {
  if (form.instructions !== formOf(agent).instructions) return { form, agent };
  return { form: { ...form, instructions: formOf(fresh).instructions }, agent: fresh };
}

function formOf(agent) {
  return {
    name: agent.name || '',
    goal: agent.goal || '',
    description: agent.description || '',
    instructions: agent.instructions || '',
    model: agent.model || '',
    webSearch: agent.tools?.webSearch === true,
    upload: agent.tools?.upload === true,
    skills: agent.skills === true,
    integrations: Array.isArray(agent.tools?.integrations) ? agent.tools.integrations : [],
    projects: Array.isArray(agent.tools?.projects) ? agent.tools.projects : [],
    mode: ['fixed', 'planned'].includes(agent.mode) ? agent.mode : 'free',
    procedure: agent.procedure || null,
    planApproval: { ...DEFAULT_PLAN_APPROVAL, ...agent.planApproval },
    memoryScope: agent.memoryScope === 'shared' ? 'shared' : 'personal',
    groups: Array.isArray(agent.access?.groups) ? agent.access.groups.map(group => group.id) : [],
    userSettableFields: Array.isArray(agent.userSettableFields) ? agent.userSettableFields : [],
    ...identityFormOf(agent)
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
    tools: {
      ...agent?.tools,
      webSearch: form.webSearch,
      upload: form.upload,
      integrations: form.integrations,
      projects: form.projects
    },
    skills: form.skills,
    mode: form.mode,
    // A fixed agent follows one workflow at the version chosen here.
    procedure: form.mode === 'fixed' ? form.procedure : null,
    // A planned agent keeps how its plans are approved.
    planApproval: form.mode === 'planned' ? form.planApproval : null,
    memoryScope: form.memoryScope === 'shared' ? 'shared' : 'personal'
  };
}

/**
 * Whose memory a chat with the agent starts from: each person's own, or one
 * memory everyone reads and only the owner (for a provided agent, its
 * publishers) changes.
 */
function MemoryScopeChoice({ form, setForm, baseId, provided }) {
  const { t } = useTranslation();
  const name = `${baseId}-memory-scope`;
  return (
    <fieldset className="space-y-2" data-testid="agent-memory-scope">
      <legend className="block text-sm font-medium text-fg">
        {t('agents.editor.memoryScope.label')}
      </legend>
      {['personal', 'shared'].map(scope => {
        const radioId = `${name}-${scope}`;
        const hintKey = scope === 'shared' && provided ? 'sharedHintProvided' : `${scope}Hint`;
        return (
          <div key={scope} className="flex items-start gap-2 text-sm text-fg">
            <input
              id={radioId}
              type="radio"
              name={name}
              value={scope}
              checked={form.memoryScope === scope}
              onChange={() => setForm(prev => ({ ...prev, memoryScope: scope }))}
              aria-describedby={`${radioId}-hint`}
              className="mt-1"
            />
            <div>
              <label htmlFor={radioId} className="font-medium">
                {t(`agents.editor.memoryScope.${scope}`)}
              </label>
              <p id={`${radioId}-hint`} className="text-fg-muted">
                {t(`agents.editor.memoryScope.${hintKey}`)}
              </p>
            </div>
          </div>
        );
      })}
    </fieldset>
  );
}

/**
 * What the consent to act without asking covers, from the form
 * (`server/services/agents/consent.js`): compared with the stored agent, it
 * says whether a change to that scope is not saved yet.
 */
function consentScopeOf(form, agent) {
  const content = contentOf(form, agent);
  return JSON.stringify({
    tools: content.tools,
    skills: content.skills,
    mode: content.mode,
    procedure: content.procedure,
    identity: identityBodyOf(form, agent)
  });
}

/**
 * How the plans of an agent in planned mode are approved: before they run,
 * and whether that approval covers the changes the agent makes while a plan
 * runs.
 */
function PlanApprovalChoice({ form, setForm }) {
  const { t } = useTranslation();
  const approval = form.planApproval || DEFAULT_PLAN_APPROVAL;
  const set = key => value =>
    setForm(prev => ({
      ...prev,
      planApproval: { ...(prev.planApproval || DEFAULT_PLAN_APPROVAL), [key]: value }
    }));
  return (
    <div className="mt-2 space-y-2" data-testid="agent-plan-approval">
      <Switch
        checked={approval.required}
        onChange={set('required')}
        label={t('agents.editor.mode.approvalRequired')}
      />
      {approval.required && (
        <>
          <Switch
            checked={approval.coversLaterChanges}
            onChange={set('coversLaterChanges')}
            label={t('agents.editor.mode.approvalCoversChanges')}
          />
          <p className="text-xs text-fg-tertiary">
            {approval.coversLaterChanges
              ? t('agents.editor.mode.approvalCoversChangesHint')
              : t('agents.editor.mode.approvalFixedHint')}
          </p>
          <p className="text-xs text-warning" data-testid="agent-plan-approval-warning">
            {t('agents.editor.mode.approvalScheduledWarning')}
          </p>
        </>
      )}
    </div>
  );
}

/**
 * How the agent works: it decides its steps itself, it writes a plan first
 * (feature `agentPlannedMode`), or it follows one of the person's workflows at
 * a fixed version. Choosing a workflow pins its current version; a newer one
 * is offered, never taken by itself.
 */
function ModeChoice({ form, setForm, workflows, error, baseId, savedMode, allowFixed = true }) {
  const { t, i18n } = useTranslation();
  const plannedOffered = useFeatureFlags().isEnabled(PLANNED_MODE_FEATURE, false);
  // An agent that was saved in planned mode keeps the choice when the feature
  // is off, also after its owner picks another mode in this edit.
  const modes = (
    plannedOffered || savedMode === 'planned' ? ['free', 'planned', 'fixed'] : ['free', 'fixed']
  ).filter(mode => allowFixed || mode !== 'fixed');
  const chosen = workflows.find(workflow => workflow.id === form.procedure?.workflowId) || null;
  const latest = chosen?.revision ?? null;
  const pinned = form.procedure?.revision ?? null;
  const pick = mode => setForm(prev => ({ ...prev, mode }));
  const choose = workflowId => {
    const workflow = workflows.find(entry => entry.id === workflowId);
    setForm(prev => ({
      ...prev,
      procedure: workflow ? { workflowId: workflow.id, revision: workflow.revision } : null
    }));
  };
  const selectId = `${baseId}-procedure`;
  return (
    <fieldset className="space-y-2">
      {/* The section's heading says it; the group keeps its name for screen readers. */}
      <legend className="sr-only">{t('agents.editor.mode.label')}</legend>
      {modes.map(mode => {
        const radioId = `${baseId}-mode-${mode}`;
        return (
          <div key={mode} className="flex items-start gap-2 text-sm text-fg">
            <input
              id={radioId}
              type="radio"
              name={`${baseId}-mode`}
              value={mode}
              checked={form.mode === mode}
              onChange={() => pick(mode)}
              aria-describedby={`${radioId}-hint`}
              className="mt-1"
            />
            <div>
              <label htmlFor={radioId} className="font-medium">
                {t(`agents.editor.mode.${mode}`)}
              </label>
              <p id={`${radioId}-hint`} className="text-fg-muted">
                {t(`agents.editor.mode.${mode}Hint`)}
              </p>
              {mode === 'planned' && form.mode === 'planned' && (
                <PlanApprovalChoice form={form} setForm={setForm} />
              )}
            </div>
          </div>
        );
      })}
      {form.mode === 'fixed' && (
        <div className="ms-6 space-y-1" data-testid="agent-procedure">
          <label htmlFor={selectId} className="block text-sm font-medium text-fg">
            {t('agents.editor.mode.workflow')}
          </label>
          {workflows.length === 0 && !form.procedure ? (
            <p className="text-sm text-fg-muted">{t('agents.editor.mode.noWorkflows')}</p>
          ) : (
            <select
              id={selectId}
              value={form.procedure?.workflowId || ''}
              onChange={e => choose(e.target.value)}
              aria-invalid={error ? 'true' : undefined}
              aria-describedby={error ? `${selectId}-error` : undefined}
              className={INPUT_CLASS}
            >
              <option value="">{t('agents.editor.mode.chooseWorkflow')}</option>
              {workflows.map(workflow => (
                <option key={workflow.id} value={workflow.id}>
                  {getLocalizedContent(workflow.name, i18n.language) || workflow.id}
                </option>
              ))}
              {form.procedure && !chosen && (
                <option value={form.procedure.workflowId}>{form.procedure.workflowId}</option>
              )}
            </select>
          )}
          {pinned && (
            <p className="text-sm text-fg-secondary">
              {t('agents.editor.mode.pinned', { revision: pinned })}
            </p>
          )}
          {pinned && latest && latest > pinned && (
            <p className="flex flex-wrap items-center gap-2 text-sm text-fg-secondary">
              {t('agents.editor.mode.newer', { revision: latest })}
              <button
                type="button"
                onClick={() => choose(chosen.id)}
                className="rounded-md px-2 py-0.5 text-sm font-medium text-primary-fg hover:bg-control-hover"
              >
                {t('agents.editor.mode.useNewer', { revision: latest })}
              </button>
            </p>
          )}
          {error && (
            <p id={`${selectId}-error`} className="text-sm text-danger">
              {error}
            </p>
          )}
        </div>
      )}
    </fieldset>
  );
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

/** The fields a publisher may leave open to the people who use a provided agent. */
const USER_SETTABLE_FIELDS = ['model', 'skills'];

/**
 * Who can use a provided agent, and what they may change for themselves.
 */
function PublishingSection({ form, setForm, groups, baseId, error }) {
  const { t } = useTranslation();
  const toggle = (key, value) =>
    setForm(prev => {
      const list = prev[key] || [];
      return {
        ...prev,
        [key]: list.includes(value) ? list.filter(entry => entry !== value) : [...list, value]
      };
    });
  return (
    <section aria-labelledby={`${baseId}-publishing`} className="space-y-5">
      <h2 id={`${baseId}-publishing`} className="text-base font-semibold text-fg">
        {t('admin.agentEditor.publishing')}
      </h2>
      <fieldset aria-describedby={`${baseId}-groups-hint`} data-testid="provided-agent-groups">
        <legend className="block text-sm font-medium text-fg">
          {t('admin.agentEditor.groups')}
        </legend>
        <p id={`${baseId}-groups-hint`} className="mt-0.5 text-xs text-fg-tertiary">
          {t('admin.agentEditor.groupsHint')}
        </p>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {groups.map(group => (
            <label key={group.id} className="flex items-center gap-2 text-sm text-fg">
              <input
                type="checkbox"
                checked={form.groups.includes(group.id)}
                onChange={() => toggle('groups', group.id)}
              />
              {group.name}
            </label>
          ))}
        </div>
        {error && <p className="mt-1 text-xs text-danger">{error}</p>}
      </fieldset>
      <fieldset aria-describedby={`${baseId}-open-hint`} data-testid="provided-agent-open-fields">
        <legend className="block text-sm font-medium text-fg">
          {t('admin.agentEditor.openFields')}
        </legend>
        <p id={`${baseId}-open-hint`} className="mt-0.5 text-xs text-fg-tertiary">
          {t('admin.agentEditor.openFieldsHint')}
        </p>
        <div className="mt-2 space-y-2">
          {USER_SETTABLE_FIELDS.map(field => (
            <Switch
              key={field}
              checked={form.userSettableFields.includes(field)}
              onChange={() => toggle('userSettableFields', field)}
              label={t(`admin.agentEditor.open.${field}`)}
            />
          ))}
        </div>
      </fieldset>
    </section>
  );
}

/**
 * The templates a new agent can start from. Using one fills the form; nothing
 * is saved until the person creates the agent.
 */
function TemplateOffer({ templates, onUse }) {
  const { t } = useTranslation();
  return (
    <section
      aria-labelledby="agent-templates-title"
      className="mt-6 rounded-xl border border-line bg-surface/60 p-4"
      data-testid="agent-templates"
    >
      <h2 id="agent-templates-title" className="text-sm font-semibold text-fg">
        {t('agents.templates.title')}
      </h2>
      <ul className="mt-3 space-y-3">
        {templates.map(template => (
          <li key={template.id} className="flex flex-col gap-3 sm:flex-row sm:items-start">
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <Icon name={template.icon} size="md" className="mt-0.5 shrink-0 text-primary-fg" />
              <div className="min-w-0">
                <p className="text-sm font-medium text-fg">
                  {t(`agents.templates.${template.id}.name`)}
                </p>
                <p className="text-sm text-fg-tertiary">
                  {t(`agents.templates.${template.id}.description`)}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onUse(template)}
              className="self-start shrink-0 px-3 py-1.5 rounded-lg text-sm font-medium border border-line-control text-fg hover:border-primary-fg/60 focus:outline-hidden focus:ring-2 focus:ring-focus"
            >
              {t('agents.templates.use')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * `/agents/new` and `/agents/:agentId/edit` — what an agent is for and what it
 * works with (feature `agents`). Name and goal are required. A change is a new
 * version of the agent; a change made against an old version is refused.
 *
 * With `provided`, the same form makes a provided agent under Admin → Agents
 * (`/admin/agents/new`, `/admin/agents/:agentId/edit`): it adds who can use it
 * and what they may change, and offers no fixed workflow.
 *
 * @param {{provided?: boolean}} props
 */
export default function AgentEditorPage({ provided = false }) {
  const { agentId } = useParams();
  const editing = Boolean(agentId);
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const baseId = useId();
  const [searchParams] = useSearchParams();
  const features = useFeatureFlags();
  const templates = editing ? [] : offeredTemplates(id => features.isEnabled(id, false));
  const [agent, setAgent] = useState(null);
  // `/agents/new?template=<id>` starts from that template's form.
  const [form, setForm] = useState(() => {
    const asked = editing ? null : searchParams.get(TEMPLATE_PARAM);
    const template = templates.find(entry => entry.id === asked);
    return template ? formOfTemplate(template, EMPTY, t) : EMPTY;
  });
  const [templateUsed, setTemplateUsed] = useState(
    () =>
      (!editing && templates.some(entry => entry.id === searchParams.get(TEMPLATE_PARAM))) || false
  );
  const [models, setModels] = useState([]);
  const [workflows, setWorkflows] = useState([]);
  const [groups, setGroups] = useState([]);
  const [identity, setIdentity] = useState({ groups: [], usageLimitDefaults: {} });
  const { user } = useAuth();
  // Only an admin gives a provided agent its own identity.
  const mayGiveIdentity =
    provided && (user?.isAdmin === true || user?.permissions?.adminAccess === true);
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
    (provided ? fetchProvidedAgent(agentId) : fetchAgent(agentId))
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
  }, [agentId, editing, validId, attempt, provided]);

  useEffect(() => {
    let cancelled = false;
    fetchModels()
      .then(list => !cancelled && setModels(Array.isArray(list) ? list : []))
      .catch(() => !cancelled && setModels([]));
    return () => {
      cancelled = true;
    };
  }, []);

  // The workflows a fixed agent can follow: the person's own and those shared
  // with them to use. None when personal workflows are off.
  useEffect(() => {
    if (!provided) return undefined;
    let cancelled = false;
    fetchProvidedAgentGroups()
      .then(list => !cancelled && setGroups(list))
      .catch(() => !cancelled && setGroups([]));
    return () => {
      cancelled = true;
    };
  }, [provided]);

  useEffect(() => {
    if (!mayGiveIdentity) return undefined;
    let cancelled = false;
    fetchIdentityGroups()
      .then(found => !cancelled && setIdentity(found))
      .catch(() => !cancelled && setIdentity({ groups: [], usageLimitDefaults: {} }));
    return () => {
      cancelled = true;
    };
  }, [mayGiveIdentity]);

  useEffect(() => {
    // A provided agent follows no personal workflow.
    if (provided) return undefined;
    let cancelled = false;
    fetchUserWorkflows('all')
      .then(list => {
        if (cancelled) return;
        const items = Array.isArray(list?.items) ? list.items : [];
        setWorkflows(items.filter(item => item.permissions?.canRun !== false));
      })
      .catch(() => !cancelled && setWorkflows([]));
    return () => {
      cancelled = true;
    };
  }, [provided]);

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
    if (form.mode === 'fixed' && !form.procedure) {
      found.procedure = t('agents.editor.mode.workflowRequired');
    }
    if (mayGiveIdentity) Object.assign(found, identityErrorsOf(form, t));
    setErrors(found);
    const first = ['name', 'goal', 'procedure'].find(key => found[key]);
    if (first) document.getElementById(fieldId(first))?.focus();
    return Object.keys(found).length === 0;
  }

  async function submit(event) {
    event.preventDefault();
    setSaveError(null);
    if (!validate()) return;
    setSaving(true);
    try {
      const content = contentOf(form, agent);
      if (provided) {
        const body = {
          ...content,
          access: { groups: form.groups },
          userSettableFields: form.userSettableFields,
          ...(mayGiveIdentity ? identityBodyOf(form, agent) : {})
        };
        if (editing) await updateProvidedAgent(agent.id, body, agent.version);
        else await createProvidedAgent(body);
        navigate(PROVIDED_AGENTS_PATH);
        return;
      }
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

  const backTo = provided ? PROVIDED_AGENTS_PATH : editing ? agentPath(agentId) : AGENTS_PATH;

  return (
    <div className="min-h-full px-4 sm:px-6 py-8">
      <div className="max-w-3xl mx-auto">
        <Link
          to={backTo}
          className="inline-flex items-center gap-1 text-sm text-fg-tertiary hover:text-primary-fg"
        >
          <Icon name="chevron-left" size="sm" />
          {provided
            ? t('admin.agentEditor.backToList')
            : editing
              ? t('agents.editor.backToAgent')
              : t('agents.editor.backToList')}
        </Link>
        <h1 className="mt-3 text-2xl font-semibold text-fg">
          {provided
            ? editing
              ? t('admin.agentEditor.editTitle')
              : t('admin.agentEditor.newTitle')
            : editing
              ? t('agents.editor.editTitle')
              : t('agents.editor.newTitle')}
        </h1>
        <p className="mt-2 inline-flex items-center gap-2 text-sm text-fg-secondary">
          <Icon name="user" size="sm" />
          {provided ? t('admin.agentEditor.runsAs') : t('agents.editor.runsAs')}
        </p>

        {/* Offered only on an untouched form, so a template never replaces what was typed. */}
        {!loading && !templateUsed && form === EMPTY && templates.length > 0 && (
          <TemplateOffer
            templates={templates}
            onUse={template => {
              setForm(formOfTemplate(template, EMPTY, t));
              setErrors({});
              setTemplateUsed(true);
              // The offer and its focused button go away: move focus to the filled form.
              requestAnimationFrame(() => document.getElementById(fieldId('name'))?.focus());
              announce(
                t('agents.templates.filled', {
                  name: t(`agents.templates.${template.id}.name`)
                })
              );
            }}
          />
        )}

        {loading ? (
          <p className="mt-8 text-sm text-fg-muted">{t('agents.list.loading')}</p>
        ) : (
          <form onSubmit={submit} noValidate className="page-form mt-6 space-y-8">
            <section aria-labelledby={`${baseId}-about`} className="space-y-5">
              <h2 id={`${baseId}-about`} className="text-base font-semibold text-fg">
                {t('agents.editor.sections.about')}
              </h2>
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
            </section>
            <section aria-labelledby={`${baseId}-how`} className="space-y-5">
              <h2 id={`${baseId}-how`} className="text-base font-semibold text-fg">
                {t('agents.editor.mode.label')}
              </h2>
              <ModeChoice
                form={form}
                setForm={setForm}
                workflows={workflows}
                error={errors.procedure}
                baseId={baseId}
                savedMode={agent?.mode ?? null}
                allowFixed={!provided}
              />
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
              <MemoryScopeChoice
                form={form}
                setForm={setForm}
                baseId={baseId}
                provided={provided}
              />
            </section>
            <AgentToolsSection form={form} set={set} />
            {provided && (
              <PublishingSection form={form} setForm={setForm} groups={groups} baseId={baseId} />
            )}
            {mayGiveIdentity && (
              <AgentIdentitySection
                form={form}
                setForm={setForm}
                identityGroups={identity.groups}
                groups={groups}
                defaults={identity.usageLimitDefaults}
                errors={errors}
                baseId={baseId}
              />
            )}
            {mayGiveIdentity && agent && (
              <UnattendedConsentCard
                agentId={agent.id}
                consent={agent.unattendedConsent || null}
                updatedAt={agent.updatedAt || null}
                scopeUnsaved={consentScopeOf(form, agent) !== consentScopeOf(formOf(agent), agent)}
                onChange={consent => setAgent(prev => ({ ...prev, unattendedConsent: consent }))}
              />
            )}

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
        {/* The memory everyone reads when a provided agent's memory is shared. */}
        {provided && agent && !loading && agent.memoryScope === 'shared' && (
          <section
            className="mt-8 space-y-2"
            aria-labelledby={`${baseId}-shared-memory`}
            data-testid="provided-agent-memory"
          >
            <h2 id={`${baseId}-shared-memory`} className="text-base font-semibold text-fg">
              {t('admin.agentEditor.memory.title')}
            </h2>
            <AgentMemoryPanel
              agentId={agent.id}
              load={fetchProvidedAgentMemory}
              store={saveProvidedAgentMemory}
              hint={t('admin.agentEditor.memory.hint')}
            />
          </section>
        )}
        {/* A provided agent's lessons, decided by its publishers (feature `agentLearning`). */}
        {provided && agent && !loading && features.isEnabled(AGENT_LEARNING_FEATURE, false) && (
          <div className="mt-8" data-testid="provided-agent-lessons">
            <AgentLessonsPanel
              agent={agent}
              provided
              onAgentChange={saved => setAgent(prev => ({ ...prev, ...saved }))}
              onApplied={() =>
                fetchProvidedAgent(agent.id)
                  .then(fresh => {
                    const next = afterLessonApplied(form, agent, fresh);
                    if (next.agent !== fresh) return;
                    setAgent(fresh);
                    setForm(prev => ({ ...prev, instructions: next.form.instructions }));
                  })
                  .catch(() => {})
              }
            />
          </div>
        )}
      </div>
    </div>
  );
}
