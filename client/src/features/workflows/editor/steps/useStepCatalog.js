// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchModels } from '../../../../api/endpoints/models';
import { fetchUserWorkflowActions } from '../../../../api/endpoints/userWorkflows';
import { fetchAdminToolCatalog } from '../../../../api/integrationsAdminApi';

/** Where the tools of an editor come from, by the value of `tools`. */
const TOOL_SOURCES = Object.freeze({
  admin: language => fetchAdminToolCatalog(language, { withParameters: true }),
  personal: fetchUserWorkflowActions
});

/**
 * Loads the models and the tools or actions a workflow may use.
 *
 * @param {Object} [options]
 * @param {'admin'|'personal'|null} [options.tools=null] - `admin`: every tool; `personal`: the
 *   actions this person may use in a personal workflow.
 * @returns {{models: Object[]|null, tools: Object[]|null}} Each null while it loads or when
 *   loading failed.
 */
function useStepCatalog({ tools: toolSource = null } = {}) {
  const { i18n } = useTranslation();
  const language = i18n.language;
  const [models, setModels] = useState(null);
  const [tools, setTools] = useState(null);
  useEffect(() => {
    let active = true;
    Promise.resolve()
      .then(() => fetchModels())
      .then(items => active && setModels(Array.isArray(items) ? items : null))
      .catch(() => {});
    const fetchTools = TOOL_SOURCES[toolSource];
    if (fetchTools) {
      Promise.resolve()
        .then(() => fetchTools(language))
        .then(items => active && setTools(Array.isArray(items) ? items : null))
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [toolSource, language]);
  return useMemo(() => ({ models, tools }), [models, tools]);
}

export default useStepCatalog;
