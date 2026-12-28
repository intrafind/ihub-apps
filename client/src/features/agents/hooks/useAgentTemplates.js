// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchAgentTemplates } from '../../../api';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import { installedTemplate, offeredTemplates } from '../utils/agentTemplates';

/**
 * The templates a new agent can start from: the built-in ones, then those an
 * administrator installed from the marketplace. A failed load leaves the
 * built-in ones; the form works without a template.
 *
 * @param {boolean} [enabled=true] - off for a form that offers none
 * @returns {Array<Object>}
 */
export default function useAgentTemplates(enabled = true) {
  const { i18n } = useTranslation();
  const language = i18n.language;
  const features = useFeatureFlags();
  const [installed, setInstalled] = useState([]);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    fetchAgentTemplates(language)
      .then(items => !cancelled && setInstalled(items.map(installedTemplate)))
      .catch(() => !cancelled && setInstalled([]));
    return () => {
      cancelled = true;
    };
  }, [enabled, language]);

  return useMemo(() => {
    if (!enabled) return [];
    const builtIn = offeredTemplates(id => features.isEnabled(id, false));
    const taken = new Set(builtIn.map(template => template.id));
    return [...builtIn, ...installed.filter(template => !taken.has(template.id))];
  }, [enabled, features, installed]);
}
