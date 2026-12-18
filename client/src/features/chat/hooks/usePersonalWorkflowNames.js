// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchUserWorkflows } from '../../../api/endpoints/userWorkflows';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { useFeatureFlags } from '../../../shared/hooks/useFeatureFlags';

/** A mention of a personal workflow, as the @ list writes it into a message. */
const PERSONAL_MENTION = /@(uwf_[0-9a-f]+)\b/g;

/** The personal workflows the person can see, loaded once per page. */
let loading = null;
/** The ids a reload was already made for: a workflow made later is loaded once more. */
const reloadedFor = new Set();

/** A refusal that stays: personal workflows are off or not for this person. */
const isFinal = error => [403, 404].includes(error?.status ?? error?.response?.status);

function load() {
  loading = fetchUserWorkflows('all')
    .then(result => result?.items ?? [])
    .catch(error => {
      if (!isFinal(error)) loading = null;
      return [];
    });
  return loading;
}

/**
 * The personal workflows the person can see. When a mentioned id is not in
 * the loaded list (a workflow made or shared since), the list is loaded once
 * more for that id.
 *
 * @param {string[]} ids - The ids the message mentions.
 */
async function personalWorkflows(ids) {
  const items = await (loading ?? load());
  const missing = ids.filter(id => !reloadedFor.has(id) && !items.some(item => item.id === id));
  if (missing.length === 0) return items;
  for (const id of missing) reloadedFor.add(id);
  return load();
}

/** Forget the loaded list (tests). */
export function resetPersonalWorkflowNames() {
  loading = null;
  reloadedFor.clear();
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
 * name. The list of workflows is loaded only when personal workflows are on
 * and the message mentions one;
 * the text stays as it is until the list is there.
 *
 * @param {string|null} text - The message text; null for a message that is not the person's.
 * @returns {(shown: string) => string} Puts the names into a text shown for this message.
 */
export default function usePersonalWorkflowNames(text) {
  const { i18n } = useTranslation();
  const featureFlags = useFeatureFlags();
  const [names, setNames] = useState(null);
  const enabled = featureFlags.isEnabled('userWorkflows', false);
  const ids = useMemo(
    () =>
      enabled && typeof text === 'string'
        ? [...new Set([...text.matchAll(PERSONAL_MENTION)].map(match => match[1]))]
        : [],
    [enabled, text]
  );
  const mentions = ids.length > 0;
  const key = ids.join(' ');
  useEffect(() => {
    if (!key) return undefined;
    let current = true;
    personalWorkflows(key.split(' '))
      .then(items => {
        if (!current) return;
        setNames(
          new Map(items.map(item => [item.id, getLocalizedContent(item.name, i18n.language)]))
        );
      })
      .catch(() => {
        // The mentions keep their ids when the list cannot be read.
      });
    return () => {
      current = false;
    };
  }, [key, i18n.language]);
  return useCallback(
    shown => (mentions && names ? withWorkflowNames(shown, names) : shown),
    [mentions, names]
  );
}
