// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Switch from '../../../shared/components/Switch';
import { MultiPickerField } from '../../../shared/components/PickerFields';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import ProjectPicker from '../../projects/components/ProjectPicker';
import { fetchUserIntegrations } from '../../../api/userIntegrationsApi';
import { fetchProjects } from '../../../api/endpoints/projects';
import { fetchSkills } from '../../../api/endpoints/skills';
import { pickerSkillScope } from '../../skills/utils/skillPicker';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { USER_APP_LIMITS } from '../../../../../shared/userAppContent.js';
import AgentSkillsField from './AgentSkillsField';
import AgentSystemsField from './AgentSystemsField';
import EditorCard from './EditorCard';
import LoadFailed from './LoadFailed';

/** Installations an agent never binds itself: web search has its own switch. */
const NOT_BOUND = new Set(['ihub']);

/**
 * The connected systems the person may use with an agent: the integrations
 * their groups allow (`GET /api/integrations`) that offer the model actions,
 * except the web search engines (the agent's web search switch covers them).
 * An agent runs as its owner, so what the owner may use decides alone.
 *
 * @param {Object[]} integrations
 * @returns {Array<{id: string, label: string, actions: Object[], unavailable: boolean}>}
 */
export function agentSystemsOf(integrations) {
  return (Array.isArray(integrations) ? integrations : [])
    .filter(
      entry =>
        typeof entry?.id === 'string' &&
        !NOT_BOUND.has(entry.id) &&
        entry.type !== 'web-search' &&
        // An unavailable system may list no actions; it stays known, so a binding can say why.
        (entry.connection?.status === 'unavailable' ||
          (Array.isArray(entry.actions) && entry.actions.length > 0))
    )
    .map(entry => ({
      id: entry.id,
      label: entry.name || entry.id,
      actions: Array.isArray(entry.actions) ? entry.actions : [],
      unavailable: entry.connection?.status === 'unavailable'
    }));
}

/** Loads a list once; `failures` says how often in a row it could not be loaded, `retry` loads it again. */
function useList(load, enabled = true) {
  const [state, setState] = useState({ items: [], loaded: false, failures: 0 });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    load()
      .then(
        list =>
          active && setState({ items: Array.isArray(list) ? list : [], loaded: true, failures: 0 })
      )
      .catch(
        () =>
          active && setState(prev => ({ items: [], loaded: false, failures: prev.failures + 1 }))
      );
    return () => {
      active = false;
    };
  }, [load, enabled, attempt]);
  return { ...state, retry: () => setAttempt(value => value + 1) };
}

/**
 * "What it can use": web search, files, skills, its earlier chats, projects and connected systems
 * with the actions the agent may call. Only what was picked shows; the lists of
 * everything there is open on demand and can be searched. A system or project
 * the agent is bound to and the person can no longer see stays listed under its
 * id, so it can be taken out.
 *
 * @param {Object} props
 * @param {{webSearch: boolean, upload: boolean, skills: boolean, chosenSkills: Array<{id: string}>,
 *   earlierChats: boolean,
 *   integrations: Array<{id: string, actions: string[]}>, projects: Array<{id: string}>}} props.form
 * @param {(key: string) => (value: unknown) => void} props.set - Sets one key of the form.
 * @param {boolean} [props.provided=false] - An agent for whole groups: skills only some people
 *   have (their own, or shared with them) are not offered.
 */
export default function AgentToolsSection({ form, set, provided = false }) {
  const { t, i18n } = useTranslation();
  const flags = useFeatureFlags();
  const skillsOn = flags.isEnabled('skills', false);
  const projectsOn = flags.isEnabled('projects', true);
  const integrations = useList(fetchUserIntegrations);
  const projects = useList(fetchProjects, projectsOn);
  // The connected systems bring skills of their own: the list follows the chosen systems.
  const boundIds = form.integrations.map(binding => binding.id).join(',');
  const loadSkills = useCallback(
    () =>
      fetchSkills(undefined, {
        skipCache: true,
        integrationIds: boundIds ? boundIds.split(',') : []
      }),
    [boundIds]
  );
  const skills = useList(loadSkills, skillsOn);
  const skillItems = useMemo(() => {
    // The list stays while it loads again: the skills of a system that was
    // taken out must not be offered in between.
    const bound = new Set(boundIds.split(','));
    return skills.items.filter(skill => {
      const scope = pickerSkillScope(skill);
      if (scope === 'server') return bound.has(skill.server?.id);
      return !provided || scope === 'global';
    });
  }, [skills.items, boundIds, provided]);
  const chosenSkillIds = useMemo(() => form.chosenSkills.map(link => link.id), [form.chosenSkills]);
  const setSystems = bindings => {
    set('integrations')(bindings);
    // The skills of a system that was taken out go with it.
    const gone = form.integrations
      .filter(binding => !bindings.some(entry => entry.id === binding.id))
      .map(binding => `${binding.id}:`);
    if (gone.length === 0) return;
    const kept = form.chosenSkills.filter(link => !gone.some(prefix => link.id.startsWith(prefix)));
    if (kept.length < form.chosenSkills.length) set('chosenSkills')(kept);
  };

  const systems = useMemo(() => agentSystemsOf(integrations.items), [integrations.items]);
  const linkedIds = useMemo(() => form.projects.map(link => link.id), [form.projects]);
  const projectOptions = useMemo(
    () =>
      projects.items.map(project => ({
        id: project.id,
        label: getLocalizedContent(project.name, i18n.language) || project.id
      })),
    [projects.items, i18n.language]
  );
  const projectsFull = linkedIds.length >= USER_APP_LIMITS.projects;
  const showProjects =
    projectsOn && (projects.items.length > 0 || projects.failures > 0 || linkedIds.length > 0);
  const showSystems =
    systems.some(system => !system.unavailable) ||
    integrations.failures > 0 ||
    form.integrations.length > 0;

  const switches = [
    { key: 'webSearch', label: t('agents.editor.webSearch') },
    { key: 'upload', label: t('agents.editor.upload') },
    { key: 'earlierChats', label: t('agents.editor.tools.earlierChats') }
  ];

  return (
    <EditorCard
      id="agent-tools-title"
      title={t('agents.editor.tools.title')}
      hint={t('agents.editor.tools.hint')}
    >
      <div className="space-y-4">
        {switches.map(({ key, label }) => (
          <Switch
            key={key}
            checked={form[key]}
            onChange={set(key)}
            label={label}
            description={t(`agents.editor.tools.${key}Hint`)}
            labelPosition="start"
          />
        ))}
      </div>

      {skillsOn && (
        <div className="space-y-4 border-t border-line pt-5">
          {!form.skills && (
            <div>
              <AgentSkillsField
                skills={skillItems}
                loaded={skills.loaded}
                selectedIds={chosenSkillIds}
                onChange={ids => set('chosenSkills')(ids.map(id => ({ id })))}
              />
              {skills.failures > 0 && (
                <LoadFailed
                  text={t('agents.editor.tools.skillsLoadFailed')}
                  failures={skills.failures}
                  onRetry={skills.retry}
                />
              )}
            </div>
          )}
          <Switch
            checked={form.skills}
            onChange={set('skills')}
            label={t('agents.editor.tools.allSkills')}
            description={t('agents.editor.tools.allSkillsHint')}
            labelPosition="start"
          />
        </div>
      )}

      {showProjects && (
        <div className="border-t border-line pt-5">
          <MultiPickerField
            testId="agent-projects"
            label={t('agents.editor.tools.projects')}
            hint={t('agents.editor.tools.projectsHint', { max: USER_APP_LIMITS.projects })}
            addLabel={t('agents.editor.tools.addProject')}
            icon="folder"
            options={projectOptions}
            selectedIds={linkedIds}
            onChange={ids => set('projects')(ids.map(id => ({ id })))}
            max={USER_APP_LIMITS.projects}
            fullText={t('agents.editor.tools.projectsFull', { max: USER_APP_LIMITS.projects })}
            renderPicker={picker => (
              <ProjectPicker
                {...picker}
                projects={projects.items}
                isDisabled={project => projectsFull && !linkedIds.includes(project.id)}
                describe={project => getLocalizedContent(project.description, i18n.language) || ''}
              />
            )}
          />
          {projects.failures > 0 && (
            <LoadFailed
              text={t('agents.editor.tools.projectsLoadFailed')}
              failures={projects.failures}
              onRetry={projects.retry}
            />
          )}
        </div>
      )}

      {showSystems && (
        <div className="border-t border-line pt-5">
          <AgentSystemsField
            systems={systems}
            loaded={integrations.loaded}
            bindings={form.integrations}
            onChange={setSystems}
            max={USER_APP_LIMITS.integrations}
            maxActions={USER_APP_LIMITS.integrationActions}
          />
          {integrations.failures > 0 && (
            <LoadFailed
              text={t('agents.editor.tools.integrationsLoadFailed')}
              failures={integrations.failures}
              onRetry={integrations.retry}
            />
          )}
        </div>
      )}
    </EditorCard>
  );
}
