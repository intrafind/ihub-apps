// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { approveAgentNotes, rejectAgentNotes, saveAgentNotes } from '../../../api';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { errorMessage, formatDateTime } from '../../tasks/utils/taskFormat';

const MAX_NOTES_CHARS = 8000;

const secondaryButton =
  'inline-flex items-center px-3 py-1.5 rounded-lg text-sm font-medium border border-button-secondary-border bg-button-secondary text-button-secondary-fg hover:bg-button-secondary-hover disabled:opacity-60';
const primaryButton =
  'inline-flex items-center px-3 py-1.5 rounded-lg text-sm font-medium text-white bg-primary hover:bg-primary-hover disabled:opacity-60';
const textareaClass =
  'mt-2 block w-full rounded-lg border border-line-control bg-control text-fg px-3 py-2 text-sm font-mono focus:outline-hidden focus:border-focus focus:ring-2 focus:ring-focus';

/** One proposal: what the agent wanted its notes to be, for the person to approve, edit or reject. */
function Proposal({ proposal, busy, onApprove, onReject }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [draft, setDraft] = useState(proposal.body);
  const why =
    proposal.reason === 'untrusted'
      ? t('agents.notes.reasonUntrusted')
      : t('agents.notes.reasonShared', { name: proposal.by?.name || proposal.by?.id || '' });
  return (
    <li className="space-y-2 rounded-lg border border-line p-3" data-testid="agent-notes-proposal">
      <p id={`${id}-why`} className="text-sm text-fg">
        {why}{' '}
        <span className="text-fg-tertiary">
          {formatDateTime(proposal.proposedAt, i18n.language)}
        </span>
      </p>
      {proposal.summary && <p className="text-sm text-fg-muted">{proposal.summary}</p>}
      <label htmlFor={`${id}-body`} className="sr-only">
        {t('agents.notes.proposedText')}
      </label>
      <textarea
        id={`${id}-body`}
        rows={6}
        value={draft}
        maxLength={MAX_NOTES_CHARS}
        onChange={e => setDraft(e.target.value)}
        aria-describedby={`${id}-why`}
        className={textareaClass}
      />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => onApprove(proposal, draft)}
          className={primaryButton}
        >
          {t('agents.notes.approve')}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onReject(proposal)}
          className={secondaryButton}
        >
          {t('agents.notes.reject')}
        </button>
      </div>
    </li>
  );
}

/**
 * The notes an agent keeps itself, beside the owner's memory: the person who
 * manages the memory corrects or clears them, and approves, edits or rejects
 * the notes a run only proposed. Others read them.
 *
 * @param {Object} props
 * @param {string} props.agentId
 * @param {Object} props.memory - The memory as the server returns it (`notes`, `proposals`, `editable`).
 * @param {(memory: Object) => void} props.onChange - Takes the memory after a change.
 * @param {() => Promise<Object|null>} [props.reload] - Reads the memory again, after a conflict.
 * @param {{save?: Function, approve?: Function, reject?: Function}} [props.api] - A provided
 *   agent's routes under Admin → Agents.
 *
 * A new version of the notes, from a save, an approval or a reload, starts a new draft.
 */
export default function AgentNotesPanel({ agentId, memory, onChange, reload, api = {} }) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const id = useId();
  const save = api.save || saveAgentNotes;
  const approve = api.approve || approveAgentNotes;
  const reject = api.reject || rejectAgentNotes;
  const notes = memory?.notes || { body: '', version: 0, updatedAt: null };
  const proposals = Array.isArray(memory?.proposals) ? memory.proposals : [];
  const [draft, setDraft] = useState(notes.body);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (error) announce(error);
  }, [error, announce]);

  /** Takes a memory from the server; new notes replace the draft, a rejection keeps it. */
  function showMemory(next) {
    const nextNotes = next.notes || { body: '', version: 0 };
    if (nextNotes.version !== notes.version) setDraft(nextNotes.body);
    onChange(next);
  }

  async function run(action, done, failed) {
    setBusy(true);
    setError(null);
    try {
      const after = await action();
      if (after) showMemory(after);
      announce(done);
    } catch (err) {
      if (err?.code === 'VERSION_CONFLICT') {
        setError(t('agents.notes.conflict'));
        // Show the newer notes the message speaks of; the next save is made against them.
        const found = reload ? await reload() : null;
        if (found) showMemory(found);
      } else {
        setError(errorMessage(err, failed));
      }
    } finally {
      setBusy(false);
    }
  }

  function saveNotes(event) {
    event.preventDefault();
    void run(
      () => save(agentId, draft, notes.version),
      t('agents.notes.saved'),
      t('agents.notes.saveFailed')
    );
  }

  function approveProposal(proposal, body) {
    void run(
      () => approve(agentId, proposal.id, body),
      t('agents.notes.approved'),
      t('agents.notes.decideFailed')
    );
  }

  function rejectProposal(proposal) {
    void run(
      async () => {
        await reject(agentId, proposal.id);
        return { ...memory, proposals: proposals.filter(item => item.id !== proposal.id) };
      },
      t('agents.notes.rejected'),
      t('agents.notes.decideFailed')
    );
  }

  const editable = memory?.editable !== false;
  const changed = draft !== notes.body;

  const updatedLine = notes.updatedAt ? (
    <p className="text-xs text-fg-tertiary">
      {t('agents.memory.updated', { when: formatDateTime(notes.updatedAt, i18n.language) })}
    </p>
  ) : null;

  return (
    <section className="space-y-3 border-t border-line pt-4" data-testid="agent-notes">
      <div>
        <h3 id={`${id}-title`} className="text-sm font-medium text-fg">
          {t('agents.notes.title')}
        </h3>
        <p id={`${id}-hint`} className="mt-0.5 text-xs text-fg-tertiary">
          {t('agents.notes.hint')}
        </p>
      </div>

      {editable ? (
        <form onSubmit={saveNotes} className="space-y-2">
          <label htmlFor={`${id}-notes`} className="sr-only">
            {t('agents.notes.title')}
          </label>
          <textarea
            id={`${id}-notes`}
            rows={6}
            value={draft}
            maxLength={MAX_NOTES_CHARS}
            placeholder={t('agents.notes.empty')}
            onChange={e => setDraft(e.target.value)}
            aria-describedby={`${id}-hint`}
            className={textareaClass}
          />
          {updatedLine}
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy || !changed} className={primaryButton}>
              {t('agents.notes.save')}
            </button>
            {changed && (
              <button
                type="button"
                onClick={() => setDraft(notes.body)}
                className={secondaryButton}
              >
                {t('agents.memory.discard')}
              </button>
            )}
          </div>
        </form>
      ) : notes.body ? (
        <div className="whitespace-pre-wrap rounded-lg border border-line bg-surface-muted px-3 py-2 text-sm font-mono text-fg">
          {notes.body}
        </div>
      ) : (
        <p className="text-sm text-fg-muted">{t('agents.notes.empty')}</p>
      )}
      {!editable && updatedLine}

      {editable && proposals.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-sm font-medium text-fg">
            {t('agents.notes.proposals', { count: proposals.length })}
          </h4>
          <p className="text-xs text-fg-tertiary">{t('agents.notes.proposalsHint')}</p>
          <ul className="space-y-3">
            {proposals.map(proposal => (
              <Proposal
                key={proposal.id}
                proposal={proposal}
                busy={busy}
                onApprove={approveProposal}
                onReject={rejectProposal}
              />
            ))}
          </ul>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-danger/30 bg-danger-subtle px-4 py-3 text-sm text-danger-strong">
          {error}
        </div>
      )}
    </section>
  );
}
