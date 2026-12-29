// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { getAdminApiErrorMessage } from '../../../../api/adminApi';
import { saveInstallationProjectSettings } from '../../../../api/integrationsAdminApi';
import { deepEqual } from '../../hooks/useUnsavedChanges';
import { useSaveSection } from '../SaveSections';
import { projectSettingsPayload } from './jiraProjectSettings';

/**
 * The unsaved edits of the settings per Jira project, and their place in the
 * page's save bar. The page holds them: the Overview unmounts when another tab
 * is shown.
 *
 * @param {Object} params
 * @param {string} params.instanceId
 * @param {Object|null|undefined} params.settings - the stored `projectSettings`
 * @param {() => Promise<void>} params.onSaved - reloads the installation
 * @returns {{draft: Object|null, setDraft: (draft: Object) => void, saving: boolean,
 *   dirty: boolean}}
 */
export function useJiraProjectSettings({ instanceId, settings, onSaved }) {
  // null: no edits, the page shows what is stored.
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  // A failed save stays dirty even when the edit is taken back: the write may
  // have gone through and only its answer been lost.
  const dirty = draft !== null && (!deepEqual(draft, settings ?? {}) || Boolean(error));

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await saveInstallationProjectSettings(instanceId, projectSettingsPayload(draft));
      await onSaved();
      setDraft(null);
      return true;
    } catch (err) {
      setError(getAdminApiErrorMessage(err));
      return false;
    } finally {
      setSaving(false);
    }
  };
  useSaveSection('jiraProjects', {
    dirty,
    saving,
    save,
    discard: () => {
      setDraft(null);
      setError(null);
    },
    error
  });
  return { draft, setDraft, saving, dirty };
}
