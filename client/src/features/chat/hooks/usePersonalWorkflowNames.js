// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchUserWorkflows } from '../../../api/endpoints/userWorkflows';
import { getLocalizedContent } from '../../../utils/localizeContent';

/** A mention of a personal workflow, as the @ list writes it into a message. */
const PERSONAL_MENTION = /@(uwf_[0-9a-f]+)\b/g;

/** The personal workflows the person can see, loaded once per page. */
let loading = null;

function personalWorkflows() {
  loading ??= fetchUserWorkflows('all')
    .then(result => result?.items ?? [])
    .catch(() => {
      loading = null;
      return [];
    });
  return loading;
}

/** Forget the loaded list (tests). */
export function resetPersonalWorkflowNames() {
  loading = null;
}

/**
 * Replace each mention of a personal workflow (`@uwf_…`) with the workflow's
 * name, for showing a message. A workflow the person cannot see keeps its id.
 *
 * @param {string} text
 * @param {Map<string, string>} names - Name by workflow id.
 * @returns {string}
 */
export function withWorkflowNames(text, names) {
  if (typeof text !== 'string' || !names?.size) return text;
  return text.replace(PERSONAL_MENTION, (mention, id) =>
    names.has(id) ? `@${names.get(id)}` : mention
  );
}

/**
 * Shows a message as the person reads it: mentions of personal workflows by
 * name. The list of workflows is loaded only when the message mentions one;
 * the text stays as it is until the list is there.
 *
 * @param {string|null} text - The message text; null for a message that is not the person's.
 * @returns {(shown: string) => string} Puts the names into a text shown for this message.
 */
export default function usePersonalWorkflowNames(text) {
  const { i18n } = useTranslation();
  const [names, setNames] = useState(null);
  const mentions = typeof text === 'string' && text.includes('@uwf_');
  useEffect(() => {
    if (!mentions) return undefined;
    let current = true;
    personalWorkflows().then(items => {
      if (!current) return;
      setNames(
        new Map(items.map(item => [item.id, getLocalizedContent(item.name, i18n.language)]))
      );
    });
    return () => {
      current = false;
    };
  }, [mentions, i18n.language]);
  return useCallback(
    shown => (mentions && names ? withWorkflowNames(shown, names) : shown),
    [mentions, names]
  );
}
