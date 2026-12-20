// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Switch from '../../../shared/components/Switch';
import ConnectedSystemsField, {
  CheckboxSwitch
} from '../../../shared/components/ConnectedSystemsField';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import { fetchUserIntegrations } from '../../../api/userIntegrationsApi';
import { fetchProjects } from '../../../api/endpoints/projects';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { USER_APP_LIMITS } from '../../../../../shared/userAppContent.js';

/** Installations an agent never binds itself: web search has its own switch. */
const NOT_BOUND = new Set(['ihub']);

/**
 * The connected systems the person may use with an agent: the integrations
 * their groups allow (`GET /api/integrations`) that offer the model actions,
 * except the web search engines (the agent's web search switch covers them).
 * An agent runs as its owner, so what the owner may use decides alone.
 *
 * @param {Object[]} integrations
 * @returns {Array<{id: string, label: string, actions: Object[]}>}
 */
export function agentSystemsOf(integrations) {
  return (Array.isArray(integrations) ? integrations : [])
    .filter(
      entry =>
        typeof entry?.id === 'string' &&
        !NOT_BOUND.has(entry.id) &&
        entry.type !== 'web-search' &&
        entry.connection?.status !== 'unavailable' &&
        Array.isArray(entry.actions) &&
        entry.actions.length > 0
    )
    .map(entry => ({ id: entry.id, label: entry.name || entry.id, actions: entry.actions }));
}

/**
 * "What it can use": web search, files, projects, skills and connected
 * systems with the actions the agent may call. A system or project the agent
 * is bound to and the person can no longer see stays listed under its id, so
 * it can be switched off.
 *
 * @param {Object} props
 * @param {{webSearch: boolean, upload: boolean, skills: boolean,
 *   integrations: Array<{id: string, actions: string[]}>, projects: Array<{id: string}>}} props.form
 * @param {(key: string) => (value: unknown) => void} props.set - Sets one key of the form.
 */
export default function AgentToolsSection({ form, set }) {
  const { t, i18n } = useTranslation();
  const flags = useFeatureFlags();
  const skillsOn = flags.isEnabled('skills', false);
  const projectsOn = flags.isEnabled('projects', true);
  const [integrations, setIntegrations] = useState([]);
  const [projects, setProjects] = useState([]);

  useEffect(() => {
    let active = true;
    fetchUserIntegrations()
      .then(list => active && setIntegrations(list))
      .catch(() => active && setIntegrations([]));
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!projectsOn) return undefined;
    let active = true;
    fetchProjects()
      .then(list => active && setProjects(Array.isArray(list) ? list : []))
      .catch(() => active && setProjects([]));
    return () => {
      active = false;
    };
  }, [projectsOn]);

  const available = agentSystemsOf(integrations);
  const systems = [
    ...available,
    ...form.integrations
      .filter(binding => !available.some(system => system.id === binding.id))
      .map(binding => ({ id: binding.id, label: binding.id, actions: binding.actions }))
  ];
  const linkedIds = form.projects.map(link => link.id);
  const listedProjects = [
    ...projects,
    ...linkedIds
      .filter(id => !projects.some(project => project.id === id))
      .map(id => ({ id, name: id }))
  ];
  const toggleProject = (id, checked) => {
    const ids = checked
      ? [...linkedIds.filter(other => other !== id), id].slice(0, USER_APP_LIMITS.projects)
      : linkedIds.filter(other => other !== id);
    set('projects')(ids.map(entry => ({ id: entry })));
  };

  return (
    <section aria-labelledby="agent-tools-title" className="space-y-4">
      <div>
        <h2 id="agent-tools-title" className="text-base font-semibold text-fg">
          {t('agents.editor.tools.title')}
        </h2>
        <p className="mt-0.5 text-xs text-fg-tertiary">{t('agents.editor.tools.hint')}</p>
      </div>
      <div className="space-y-3">
        <Switch
          checked={form.webSearch}
          onChange={set('webSearch')}
          label={t('agents.editor.webSearch')}
        />
        <Switch checked={form.upload} onChange={set('upload')} label={t('agents.editor.upload')} />
        {skillsOn && (
          <Switch
            checked={form.skills}
            onChange={set('skills')}
            label={t('agents.editor.tools.skills')}
          />
        )}
      </div>

      {projectsOn && listedProjects.length > 0 && (
        <fieldset className="space-y-2" data-testid="agent-projects">
          <legend className="text-sm font-medium text-fg">
            {t('agents.editor.tools.projects')}
          </legend>
          <p className="text-xs text-fg-tertiary">
            {t('agents.editor.tools.projectsHint', { max: USER_APP_LIMITS.projects })}
          </p>
          {listedProjects.map(project => (
            <CheckboxSwitch
              key={project.id}
              checked={linkedIds.includes(project.id)}
              onChange={checked => toggleProject(project.id, checked)}
              label={getLocalizedContent(project.name, i18n.language) || project.id}
              disabled={
                !linkedIds.includes(project.id) && linkedIds.length >= USER_APP_LIMITS.projects
              }
            />
          ))}
        </fieldset>
      )}

      <ConnectedSystemsField
        systems={systems}
        bindings={form.integrations}
        onChange={set('integrations')}
        legend={t('agents.editor.tools.integrations')}
        help={t('agents.editor.tools.integrationsHint', {
          max: USER_APP_LIMITS.integrations,
          maxActions: USER_APP_LIMITS.integrationActions
        })}
        testIdPrefix="agent-system"
        max={USER_APP_LIMITS.integrations}
        maxActions={USER_APP_LIMITS.integrationActions}
      />
    </section>
  );
}
