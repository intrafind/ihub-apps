// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchModels } from '../../../../api/endpoints/models';
import { fetchAdminToolCatalog } from '../../../../api/integrationsAdminApi';

/**
 * Loads the models and, for an admin workflow, the tools.
 *
 * @param {Object} [options]
 * @param {boolean} [options.withTools=false] - Load the tool catalog too (admins only).
 * @returns {{models: Object[]|null, tools: Object[]|null}} Each null while it loads or when
 *   loading failed.
 */
function useStepCatalog({ withTools = false } = {}) {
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
    if (withTools) {
      Promise.resolve()
        .then(() => fetchAdminToolCatalog(language))
        .then(items => active && setTools(Array.isArray(items) ? items : null))
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [withTools, language]);
  return useMemo(() => ({ models, tools }), [models, tools]);
}

export default useStepCatalog;
