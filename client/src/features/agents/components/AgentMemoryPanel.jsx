// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchAgentMemory, saveAgentMemory } from '../../../api';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { errorMessage, formatDateTime } from '../../tasks/utils/taskFormat';

const MAX_MEMORY_CHARS = 20000;

/**
 * The memory of an agent: what every chat of the agent starts from. The
 * person reads and changes it here; the agent changes it in its chats. A
 * change made against an older memory is refused, and the newer one shown.
 *
 * @param {Object} props
 * @param {string} props.agentId
 */
export default function AgentMemoryPanel({ agentId }) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const id = useId();
  const [memory, setMemory] = useState(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const found = await fetchAgentMemory(agentId);
      setMemory(found);
      setDraft(found.body || '');
      setError(null);
    } catch (err) {
      setError(errorMessage(err, t('agents.memory.loadFailed')));
    }
  }, [agentId, t]);

  useEffect(() => {
    load();
  }, [load]);

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const saved = await saveAgentMemory(agentId, draft, memory?.version || 0);
      setMemory(saved);
      setDraft(saved.body || '');
      announce(t('agents.memory.saved'));
    } catch (err) {
      if (err?.code === 'VERSION_CONFLICT') {
        setError(t('agents.memory.conflict'));
        const found = await fetchAgentMemory(agentId).catch(() => null);
        if (found) setMemory(found);
      } else {
        setError(errorMessage(err, t('agents.memory.saveFailed')));
      }
    } finally {
      setSaving(false);
    }
  }

  if (!memory && !error) {
    return (
      <p className="text-sm text-gray-500" role="status">
        {t('agents.list.loading')}
      </p>
    );
  }

  const changed = draft !== (memory?.body || '');

  return (
    <form onSubmit={save} className="space-y-3">
      <div>
        <label
          htmlFor={`${id}-memory`}
          className="block text-sm font-medium text-gray-900 dark:text-gray-100"
        >
          {t('agents.memory.label')}
        </label>
        <p id={`${id}-hint`} className="mt-0.5 text-xs text-gray-600 dark:text-gray-400">
          {t('agents.memory.hint')}
        </p>
        <textarea
          id={`${id}-memory`}
          rows={12}
          value={draft}
          maxLength={MAX_MEMORY_CHARS}
          onChange={e => setDraft(e.target.value)}
          aria-describedby={`${id}-hint`}
          className="mt-2 block w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 px-3 py-2 text-sm font-mono focus:outline-hidden focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500"
        />
      </div>
      {memory?.updatedAt && (
        <p className="text-xs text-gray-600 dark:text-gray-400">
          {t('agents.memory.updated', { when: formatDateTime(memory.updatedAt, i18n.language) })}
        </p>
      )}
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 dark:bg-red-900/20 dark:border-red-800 px-4 py-3 text-sm text-red-700 dark:text-red-300"
        >
          {error}
        </div>
      )}
      <div className="flex flex-wrap gap-3">
        <button
          type="submit"
          disabled={saving || !changed}
          className="inline-flex items-center px-4 py-2 rounded-lg text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60"
        >
          {saving ? t('common.saving') : t('agents.memory.save')}
        </button>
        {changed && (
          <button
            type="button"
            onClick={() => setDraft(memory?.body || '')}
            className="inline-flex items-center px-4 py-2 rounded-lg text-sm font-medium border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800"
          >
            {t('agents.memory.discard')}
          </button>
        )}
      </div>
    </form>
  );
}
