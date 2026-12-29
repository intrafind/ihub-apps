// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import Switch from '../../../shared/components/Switch';
import { SelectPickerField } from '../../../shared/components/PickerFields';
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
  saveProvidedAgentNotes,
  approveProvidedAgentNotes,
  rejectProvidedAgentNotes,
  fetchIdentityGroups,
  updateAgent,
  updateProvidedAgent
} from '../../../api';
import { fetchUserWorkflows } from '../../../api/endpoints/userWorkflows';
import { modelSupportsTools } from '../../../../../shared/modelCapabilities.js';
import { getLocalizedContent } from '../../../utils/localizeContent';
import NotFound from '../../../pages/error/NotFound';
import AgentLoadError from '../components/AgentLoadError';
import AgentAvatar from '../components/AgentAvatar';
import EditorCard from '../components/EditorCard';
import LoadFailed from '../components/LoadFailed';
import GroupsField from '../components/GroupsField';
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
  AGENT_DELEGATION_LEVELS,
  AGENT_LIMITS,
  DEFAULT_PLAN_APPROVAL,
  isAgentId
} from '../../../../../shared/agentDefinition.js';

import useAgentTemplates from '../hooks/useAgentTemplates';
import { TEMPLATE_PARAM, formOfTemplate, templateText } from '../utils/agentTemplates';

/** The feature that offers planned mode. */
const PLANNED_MODE_FEATURE = 'agentPlannedMode';

/** The notes routes of a provided agent's shared memory, under Admin → Agents. */
const PROVIDED_NOTES_API = Object.freeze({
  save: saveProvidedAgentNotes,
  approve: approveProvidedAgentNotes,
  reject: rejectProvidedAgentNotes
});

const EMPTY = {
  name: '',
  goal: '',
  description: '',
  instructions: '',
  model: '',
  webSearch: false,
  upload: false,
  skills: false,
  chosenSkills: [],
  earlierChats: true,
  integrations: [],
  projects: [],
  mode: 'free',
  procedure: null,
  planApproval: { ...DEFAULT_PLAN_APPROVAL },
  memoryScope: 'personal',
  delegation: 'normal',
  ownNotes: false,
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
    chosenSkills: Array.isArray(agent.tools?.skills) ? agent.tools.skills : [],
    // On unless it was switched off, also for an agent saved before the setting existed.
    earlierChats: agent.tools?.earlierChats !== false,
    integrations: Array.isArray(agent.tools?.integrations) ? agent.tools.integrations : [],
    projects: Array.isArray(agent.tools?.projects) ? agent.tools.projects : [],
    mode: ['fixed', 'planned'].includes(agent.mode) ? agent.mode : 'free',
    procedure: agent.procedure || null,
    planApproval: { ...DEFAULT_PLAN_APPROVAL, ...agent.planApproval },
    memoryScope: agent.memoryScope === 'shared' ? 'shared' : 'personal',
    delegation: AGENT_DELEGATION_LEVELS.includes(agent.delegation) ? agent.delegation : 'normal',
    ownNotes: agent.ownNotes === true,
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
      projects: form.projects,
      skills: form.chosenSkills,
      // Only "off" is stored, as on the server.
      earlierChats: form.earlierChats ? undefined : false
    },
    skills: form.skills,
    mode: form.mode,
    // A fixed agent follows one workflow at the version chosen here.
    procedure: form.mode === 'fixed' ? form.procedure : null,
    // A planned agent keeps how its plans are approved.
    planApproval: form.mode === 'planned' ? form.planApproval : null,
    memoryScope: form.memoryScope === 'shared' ? 'shared' : 'personal',
    delegation: form.delegation,
    ownNotes: form.ownNotes === true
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
 * How much a chat with the agent hands to sub-agents (the `subAgents`
 * feature): shown only while the feature is on; the level stays as stored
 * otherwise.
 */
function DelegationChoice({ form, setForm, baseId }) {
  const { t } = useTranslation();
  const id = `${baseId}-delegation`;
  return (
    <div data-testid="agent-delegation">
      <label htmlFor={id} className="block text-sm font-medium text-fg">
        {t('agents.editor.delegation.label')}
      </label>
      <select
        id={id}
        value={form.delegation}
        onChange={event => setForm(prev => ({ ...prev, delegation: event.target.value }))}
        aria-describedby={`${id}-hint`}
        className={`${INPUT_CLASS} mt-1 max-w-xs`}
      >
        {AGENT_DELEGATION_LEVELS.map(level => (
          <option key={level} value={level}>
            {t(`agents.editor.delegation.${level}`)}
          </option>
        ))}
      </select>
      <p id={`${id}-hint`} className="mt-1 text-sm text-fg-muted">
        {t('agents.editor.delegation.hint')}
      </p>
    </div>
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
    <div className="space-y-3 rounded-lg bg-surface-muted p-3" data-testid="agent-plan-approval">
      <Switch
        checked={approval.required}
        onChange={set('required')}
        label={t('agents.editor.mode.approvalRequired')}
      />
      {approval.required && (
        <>
          <p className="text-xs text-fg-tertiary">{t('agents.editor.mode.approvalRequiredHint')}</p>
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
  const options = [
    ...workflows.map(workflow => ({
      id: workflow.id,
      label: getLocalizedContent(workflow.name, i18n.language) || workflow.id,
      detail: getLocalizedContent(workflow.description, i18n.language) || ''
    })),
    // A pinned workflow the person can no longer see stays shown.
    ...(form.procedure && !chosen
      ? [{ id: form.procedure.workflowId, label: form.procedure.workflowId }]
      : [])
  ];
  return (
    <fieldset className="min-w-0 space-y-3">
      {/* The section's heading says it; the group keeps its name for screen readers. */}
      <legend className="sr-only">{t('agents.editor.mode.label')}</legend>
      <div className="space-y-2">
        {modes.map(mode => {
          const radioId = `${baseId}-mode-${mode}`;
          const picked = form.mode === mode;
          return (
            <div
              key={mode}
              className={`relative flex items-start gap-3 rounded-lg border p-3 text-sm ${
                picked
                  ? 'border-primary-fg bg-primary-subtle'
                  : 'border-line hover:border-line-control'
              }`}
            >
              <input
                id={radioId}
                type="radio"
                name={`${baseId}-mode`}
                value={mode}
                checked={picked}
                onChange={() => pick(mode)}
                aria-describedby={`${radioId}-hint`}
                className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
              />
              <div className="min-w-0">
                {/* The label covers the card, so a click anywhere on it chooses the mode. */}
                <label
                  htmlFor={radioId}
                  className="cursor-pointer font-medium text-fg after:absolute after:inset-0 after:rounded-lg"
                >
                  {t(`agents.editor.mode.${mode}`)}
                </label>
                <p id={`${radioId}-hint`} className="mt-0.5 text-xs text-fg-secondary">
                  {t(`agents.editor.mode.${mode}Hint`)}
                </p>
              </div>
            </div>
          );
        })}
      </div>
      {form.mode === 'planned' && <PlanApprovalChoice form={form} setForm={setForm} />}
      {form.mode === 'fixed' && (
        <div className="space-y-2" data-testid="agent-procedure">
          {options.length === 0 ? (
            <p id={selectId} tabIndex={-1} className="text-sm text-fg-tertiary">
              {t('agents.editor.mode.noWorkflows')}
            </p>
          ) : (
            <SelectPickerField
              id={selectId}
              label={t('agents.editor.mode.workflow')}
              options={options}
              value={form.procedure?.workflowId || ''}
              onChange={choose}
              placeholder={t('agents.editor.mode.chooseWorkflow')}
              texts={{ search: t('agents.editor.mode.searchWorkflows') }}
              error={error}
            />
          )}
          {pinned && (
            <p className="text-xs text-fg-secondary">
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
          {error && options.length === 0 && <p className="text-xs text-danger">{error}</p>}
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
function PublishingSection({ form, setForm, groups, baseId }) {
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
    <EditorCard id={`${baseId}-publishing`} title={t('admin.agentEditor.publishing')}>
      <GroupsField
        testId="provided-agent-groups"
        label={t('admin.agentEditor.groups')}
        hint={t('admin.agentEditor.groupsHint')}
        groups={groups}
        selectedIds={form.groups}
        onChange={ids => setForm(prev => ({ ...prev, groups: ids }))}
      />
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
    </EditorCard>
  );
}

/** The connected systems a template is made for that the person cannot use. */
function MissingSystems({ names = [] }) {
  const { t } = useTranslation();
  if (names.length === 0) return null;
  return (
    <p className="mt-1 text-sm text-warning" data-testid="agent-template-missing">
      {t('agents.templates.missing', { systems: names.join(', ') })}
    </p>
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
                <p className="text-sm font-medium text-fg">{templateText(template, 'name', t)}</p>
                <p className="text-sm text-fg-tertiary">
                  {templateText(template, 'description', t)}
                </p>
                <MissingSystems names={template.missing} />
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
  const templates = useAgentTemplates(!editing);
  const [agent, setAgent] = useState(null);
  // `/agents/new?template=<id>` starts from that template's form.
  const [form, setForm] = useState(() => {
    const asked = editing ? null : searchParams.get(TEMPLATE_PARAM);
    const template = templates.find(entry => entry.id === asked);
    return template ? formOfTemplate(template, EMPTY, t) : EMPTY;
  });
  // The template the form was filled from, or null.
  const [templateUsed, setTemplateUsed] = useState(
    () =>
      (!editing && templates.find(entry => entry.id === searchParams.get(TEMPLATE_PARAM))) || null
  );
  const [models, setModels] = useState([]);
  const [modelsFailures, setModelsFailures] = useState(0);
  const [modelsAttempt, setModelsAttempt] = useState(0);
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
  // The agent's one memory, as stored: shared with everyone who uses it, or kept
  // by the agent's own identity for its scheduled runs.
  const sharedMemory = agent?.memoryScope === 'shared';
  const identityMemory = agent?.runsAs === 'agent';

  // A template from the marketplace arrives after the first render; it fills
  // the form only while nothing was typed.
  useEffect(() => {
    if (editing || templateUsed || form !== EMPTY) return;
    const asked = searchParams.get(TEMPLATE_PARAM);
    const template = asked && templates.find(entry => entry.id === asked);
    if (!template) return;
    setForm(formOfTemplate(template, EMPTY, t));
    setTemplateUsed(template);
  }, [editing, templateUsed, form, searchParams, templates, t]);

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
      .then(list => {
        if (cancelled) return;
        setModels(Array.isArray(list) ? list : []);
        setModelsFailures(0);
      })
      .catch(() => !cancelled && setModelsFailures(count => count + 1));
    return () => {
      cancelled = true;
    };
  }, [modelsAttempt]);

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

  const modelOptions = useMemo(
    () => [
      {
        id: '',
        label: t('agents.editor.defaultModel'),
        detail: t('agents.editor.defaultModelHint')
      },
      ...models.map(model => ({
        id: model.id,
        label: getLocalizedContent(model.name, i18n.language) || model.id,
        detail: getLocalizedContent(model.description, i18n.language) || ''
      })),
      // A model the person can no longer use stays shown until another is chosen.
      ...(form.model && !models.some(model => model.id === form.model)
        ? [{ id: form.model, label: form.model }]
        : [])
    ],
    [models, form.model, i18n.language, t]
  );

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

  // Web search and connected systems need a model that calls tools: with another
  // one, the chat answers with a model that does (`filterModelsForApp`).
  const chosenModel = models.find(model => model.id === form.model);
  const modelReplaced =
    Boolean(chosenModel) &&
    !modelSupportsTools(chosenModel) &&
    (form.webSearch || form.integrations.length > 0);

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
    <div className="min-h-full px-4 sm:px-6 pt-8">
      <div className="@container max-w-6xl mx-auto">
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
        <div className="mt-3 flex items-center gap-4">
          <AgentAvatar agent={agent} size="lg" />
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold text-fg">
              {provided
                ? editing
                  ? t('admin.agentEditor.editTitle')
                  : t('admin.agentEditor.newTitle')
                : editing
                  ? t('agents.editor.editTitle')
                  : t('agents.editor.newTitle')}
            </h1>
            <p className="mt-1 inline-flex items-center gap-2 text-sm text-fg-secondary">
              <Icon name="user" size="sm" />
              {provided ? t('admin.agentEditor.runsAs') : t('agents.editor.runsAs')}
            </p>
            {!provided && (
              <p className="mt-1 max-w-3xl text-sm text-fg-tertiary" data-testid="agent-admins-see">
                {t('agents.editor.adminsSee')}
              </p>
            )}
          </div>
        </div>

        {/* Offered only on an untouched form, so a template never replaces what was typed. */}
        {!loading && !templateUsed && form === EMPTY && templates.length > 0 && (
          <TemplateOffer
            templates={templates}
            onUse={template => {
              setForm(formOfTemplate(template, EMPTY, t));
              setErrors({});
              setTemplateUsed(template);
              // The offer and its focused button go away: move focus to the filled form.
              requestAnimationFrame(() => document.getElementById(fieldId('name'))?.focus());
              announce(
                t('agents.templates.filled', {
                  name: templateText(template, 'name', t)
                })
              );
            }}
          />
        )}
        <MissingSystems names={templateUsed?.missing} />

        {loading ? (
          <p className="mt-8 text-sm text-fg-muted">{t('agents.list.loading')}</p>
        ) : (
          <form onSubmit={submit} noValidate className="page-form mt-6">
            {/* What the agent is on one side, its settings on the other; one column when narrow. */}
            <div className="grid items-start gap-5 @4xl:grid-cols-[minmax(0,1fr)_25rem]">
              <div className="min-w-0 space-y-5">
                <EditorCard id={`${baseId}-about`} title={t('agents.editor.sections.about')}>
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
                      rows={14}
                      value={form.instructions}
                      maxLength={AGENT_LIMITS.instructions}
                      onChange={e => set('instructions')(e.target.value)}
                      aria-describedby={describedBy('instructions', true)}
                      className={INPUT_CLASS}
                    />
                  </Field>
                </EditorCard>
                {provided && (
                  <PublishingSection
                    form={form}
                    setForm={setForm}
                    groups={groups}
                    baseId={baseId}
                  />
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
                    scopeUnsaved={
                      consentScopeOf(form, agent) !== consentScopeOf(formOf(agent), agent)
                    }
                    onChange={consent =>
                      setAgent(prev => ({ ...prev, unattendedConsent: consent }))
                    }
                  />
                )}
              </div>
              <div className="min-w-0 space-y-5">
                <EditorCard id={`${baseId}-how`} title={t('agents.editor.mode.label')}>
                  <ModeChoice
                    form={form}
                    setForm={setForm}
                    workflows={workflows}
                    error={errors.procedure}
                    baseId={baseId}
                    savedMode={agent?.mode ?? null}
                    allowFixed={!provided}
                  />
                  <SelectPickerField
                    id={fieldId('model')}
                    label={t('agents.editor.model')}
                    options={modelOptions}
                    value={form.model}
                    onChange={set('model')}
                    texts={{ search: t('agents.editor.searchModels') }}
                  />
                  {modelReplaced && (
                    <p className="text-sm text-warning" data-testid="agent-model-warning">
                      {t('agents.editor.modelWithoutTools')}
                    </p>
                  )}
                  {modelsFailures > 0 && (
                    <LoadFailed
                      text={t('agents.editor.modelsLoadFailed')}
                      failures={modelsFailures}
                      onRetry={() => setModelsAttempt(value => value + 1)}
                    />
                  )}
                  <MemoryScopeChoice
                    form={form}
                    setForm={setForm}
                    baseId={baseId}
                    provided={provided}
                  />
                  {features.isEnabled('subAgents', false) && (
                    <DelegationChoice form={form} setForm={setForm} baseId={baseId} />
                  )}
                  <Switch
                    checked={form.ownNotes}
                    onChange={set('ownNotes')}
                    label={t('agents.editor.ownNotes.label')}
                    description={t('agents.editor.ownNotes.hint')}
                    labelPosition="start"
                  />
                </EditorCard>
                <AgentToolsSection form={form} set={set} provided={provided} />
              </div>
            </div>

            {/* Always in reach, however long the form is. */}
            <div className="sticky bottom-0 z-20 -mx-4 mt-6 space-y-3 border-t border-line bg-bg px-4 py-3 sm:-mx-6 sm:px-6">
              {saveError && (
                <div className="rounded-lg border border-danger/30 bg-danger-subtle px-4 py-3 text-sm text-danger-strong">
                  {saveError}
                </div>
              )}
              <div className="flex flex-wrap gap-3">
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
            </div>
          </form>
        )}
        {/* The agent's one memory: everyone reads it when it is shared; the agent's own
            identity reads and writes it in its scheduled runs. */}
        {provided && agent && !loading && (sharedMemory || identityMemory) && (
          <section
            className="mt-8 space-y-2"
            aria-labelledby={`${baseId}-shared-memory`}
            data-testid="provided-agent-memory"
          >
            <h2 id={`${baseId}-shared-memory`} className="text-base font-semibold text-fg">
              {t(
                sharedMemory
                  ? 'admin.agentEditor.memory.title'
                  : 'admin.agentEditor.memory.identityTitle'
              )}
            </h2>
            <AgentMemoryPanel
              key={agent.id}
              agentId={agent.id}
              load={fetchProvidedAgentMemory}
              store={saveProvidedAgentMemory}
              hint={t(
                sharedMemory
                  ? 'admin.agentEditor.memory.hint'
                  : 'admin.agentEditor.memory.identityHint'
              )}
              ownNotes={agent.ownNotes === true}
              notesApi={PROVIDED_NOTES_API}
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
