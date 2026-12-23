// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchAgentMemory, saveAgentMemory } from '../../../api';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { errorMessage, formatDateTime } from '../../tasks/utils/taskFormat';
import AgentNotesPanel from './AgentNotesPanel';

const MAX_MEMORY_CHARS = 20000;

/**
 * The memory of an agent: what every chat of the agent starts from. The
 * person reads and changes it here. A change made against an older memory is
 * refused, and the newer one shown. A memory shared by everyone who uses the
 * agent is read-only for all but its owner.
 *
 * @param {Object} props
 * @param {string} props.agentId
 * @param {Function} [props.load] - Reads the memory (a provided agent's under Admin → Agents).
 * @param {Function} [props.store] - Saves it.
 * @param {string} [props.hint] - The text under the label.
 * @param {boolean} [props.ownNotes] - The agent keeps notes of its own: they are shown below.
 * @param {Object} [props.notesApi] - The routes of the notes (a provided agent's under Admin → Agents).
 */
export default function AgentMemoryPanel({
  agentId,
  load: loadMemory = fetchAgentMemory,
  store: storeMemory = saveAgentMemory,
  hint = null,
  ownNotes = false,
  notesApi = undefined
}) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const id = useId();
  const [memory, setMemory] = useState(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  // The error is said through the page's one live region.
  useEffect(() => {
    if (error) announce(error);
  }, [error, announce]);

  const load = useCallback(async () => {
    try {
      const found = await loadMemory(agentId);
      setMemory(found);
      setDraft(found.body || '');
      setError(null);
    } catch (err) {
      setError(errorMessage(err, t('agents.memory.loadFailed')));
    }
  }, [agentId, t, loadMemory]);

  useEffect(() => {
    load();
  }, [load]);

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const saved = await storeMemory(agentId, draft, memory?.version || 0, memory?.scope);
      setMemory(saved);
      setDraft(saved.body || '');
      announce(t('agents.memory.saved'));
    } catch (err) {
      if (err?.code === 'VERSION_CONFLICT') {
        setError(t('agents.memory.conflict'));
        const found = await loadMemory(agentId).catch(() => null);
        if (found) setMemory(found);
      } else {
        setError(errorMessage(err, t('agents.memory.saveFailed')));
      }
    } finally {
      setSaving(false);
    }
  }

  if (!memory && !error) {
    return <p className="text-sm text-fg-muted">{t('agents.list.loading')}</p>;
  }

  const changed = draft !== (memory?.body || '');

  // The agent's own notes, while it keeps them or has any.
  const notesPanel =
    memory &&
    (ownNotes ||
      (memory.notes?.version || 0) > 0 ||
      (Array.isArray(memory.proposals) && memory.proposals.length > 0)) ? (
      <AgentNotesPanel
        key={agentId}
        agentId={agentId}
        memory={memory}
        onChange={setMemory}
        reload={() => loadMemory(agentId).catch(() => null)}
        {...(notesApi ? { api: notesApi } : {})}
      />
    ) : null;

  // A shared memory of someone else's agent: read, not changed.
  if (memory && memory.editable === false) {
    return (
      <div className="space-y-3" data-testid="agent-memory-shared">
        <h3 className="text-sm font-medium text-fg">{t('agents.memory.label')}</h3>
        <p className="text-sm text-fg-muted">{t('agents.memory.sharedReadOnly')}</p>
        {memory.body ? (
          <div className="whitespace-pre-wrap rounded-lg border border-line bg-surface-muted px-3 py-2 text-sm font-mono text-fg">
            {memory.body}
          </div>
        ) : null}
        {memory.updatedAt && (
          <p className="text-xs text-fg-tertiary">
            {t('agents.memory.updated', { when: formatDateTime(memory.updatedAt, i18n.language) })}
          </p>
        )}
        {error && (
          <div className="rounded-lg border border-danger/30 bg-danger-subtle px-4 py-3 text-sm text-danger-strong">
            {error}
          </div>
        )}
        {notesPanel}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <form onSubmit={save} className="space-y-3">
        <div>
          <label htmlFor={`${id}-memory`} className="block text-sm font-medium text-fg">
            {t('agents.memory.label')}
          </label>
          <p id={`${id}-hint`} className="mt-0.5 text-xs text-fg-tertiary">
            {hint || t('agents.memory.hint')}
            {!hint && memory?.scope === 'shared' && <> {t('agents.memory.sharedOwner')}</>}
          </p>
          <textarea
            id={`${id}-memory`}
            rows={12}
            value={draft}
            maxLength={MAX_MEMORY_CHARS}
            onChange={e => setDraft(e.target.value)}
            aria-describedby={`${id}-hint`}
            className="mt-2 block w-full rounded-lg border border-line-control bg-control text-fg px-3 py-2 text-sm font-mono focus:outline-hidden focus:border-focus focus:ring-2 focus:ring-focus"
          />
        </div>
        {memory?.updatedAt && (
          <p className="text-xs text-fg-tertiary">
            {t('agents.memory.updated', { when: formatDateTime(memory.updatedAt, i18n.language) })}
          </p>
        )}
        {error && (
          <div className="rounded-lg border border-danger/30 bg-danger-subtle px-4 py-3 text-sm text-danger-strong">
            {error}
          </div>
        )}
        <div className="flex flex-wrap gap-3">
          <button
            type="submit"
            disabled={saving || !changed}
            className="inline-flex items-center px-4 py-2 rounded-lg text-sm font-medium text-white bg-primary hover:bg-primary-hover disabled:opacity-60"
          >
            {saving ? t('common.saving') : t('agents.memory.save')}
          </button>
          {changed && (
            <button
              type="button"
              onClick={() => setDraft(memory?.body || '')}
              className="inline-flex items-center px-4 py-2 rounded-lg text-sm font-medium border border-button-secondary-border bg-button-secondary text-button-secondary-fg hover:bg-button-secondary-hover"
            >
              {t('agents.memory.discard')}
            </button>
          )}
        </div>
      </form>
      {notesPanel}
    </div>
  );
}
