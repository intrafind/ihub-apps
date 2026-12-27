// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchIFinderProfiles } from '../../../../api/endpoints/ifinderBrowser';
import { fetchModels } from '../../../../api/endpoints/models';
import { fetchSkills } from '../../../../api/endpoints/skills';
import { fetchUserWorkflowActions } from '../../../../api/endpoints/userWorkflows';
import { fetchAdminToolCatalog } from '../../../../api/integrationsAdminApi';
import { useUsableProjects } from '../../../projects/hooks/useProjects';

/** Where the tools of an editor come from, by the value of `tools`. */
const TOOL_SOURCES = Object.freeze({
  admin: async language => ({
    tools: await fetchAdminToolCatalog(language, { withParameters: true }),
    webSearchEngines: null
  }),
  personal: async language => {
    const { items, webSearchEngines } = await fetchUserWorkflowActions(language);
    return { tools: items, webSearchEngines };
  }
});

/** No tools loaded. */
const NOTHING = Object.freeze({ tools: null, webSearchEngines: null });

/**
 * Loads what a workflow may use: the models, the skills, the tools or actions, the projects
 * and, once a step asks for them, the iFinder search profiles.
 *
 * @param {Object} [options]
 * @param {'admin'|'personal'|null} [options.tools=null] - `admin`: every tool; `personal`: the
 *   actions this person may use in a personal workflow.
 * @returns {{models: Object[]|null, skills: Object[]|null, tools: Object[]|null,
 *   webSearchEngines: Array<{id: string, name: string}>|null, projects: Object[]|null,
 *   profiles: Object[]|null, loadProfiles: () => void}} Each null while it loads or when
 *   loading failed. `webSearchEngines`: the engines a personal workflow may name; null for an
 *   admin workflow, which has one entry for web search.
 */
function useStepCatalog({ tools: toolSource = null } = {}) {
  const { i18n } = useTranslation();
  const language = i18n.language;
  const [models, setModels] = useState(null);
  const [skills, setSkills] = useState(null);
  const [loaded, setLoaded] = useState(NOTHING);
  useEffect(() => {
    let active = true;
    Promise.resolve()
      .then(() => fetchModels())
      .then(items => active && setModels(Array.isArray(items) ? items : null))
      .catch(() => {});
    Promise.resolve()
      .then(() => fetchSkills(language))
      .then(items => active && setSkills(Array.isArray(items) ? items : null))
      .catch(() => {});
    const fetchTools = TOOL_SOURCES[toolSource];
    if (fetchTools) {
      Promise.resolve()
        .then(() => fetchTools(language))
        .then(result => active && setLoaded(Array.isArray(result.tools) ? result : NOTHING))
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [toolSource, language]);

  const { projects: usable, loading: projectsLoading } = useUsableProjects();
  const projects = projectsLoading ? null : usable;

  // Asked of iFinder only when a step can use one, and once per editor.
  const [profiles, setProfiles] = useState(null);
  const askedRef = useRef(false);
  const loadProfiles = useCallback(() => {
    if (askedRef.current) return;
    askedRef.current = true;
    fetchIFinderProfiles({ lang: language })
      .then(listing => setProfiles(listing.items))
      .catch(() => {});
  }, [language]);

  return useMemo(
    () => ({ models, skills, ...loaded, projects, profiles, loadProfiles }),
    [models, skills, loaded, projects, profiles, loadProfiles]
  );
}

export default useStepCatalog;
