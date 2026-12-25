// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import Modal from '../../../shared/components/Modal';
import Icon from '../../../shared/components/Icon';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { fetchAgents, handOverChat } from '../../../api';
import { errorMessage } from '../../tasks/utils/taskFormat';
import { agentChatWithMessagePath } from '../utils/agentRoutes';
import { getLocalizedContent } from '../../../utils/localizeContent';

/**
 * The agents a person can hand a chat to: their own and those shared or
 * provided for them that they may use now. An agent whose chats they may
 * only read, whose share is suspended, or that runs a fixed workflow (which
 * starts from the message alone and never reads the handoff) is left out.
 *
 * @param {Object[]} agents - From `fetchAgents`.
 * @returns {Object[]}
 */
export function handoffTargets(agents) {
  return (agents || []).filter(
    agent =>
      agent.access !== 'chatAccess' && !agent.suspended && !agent.paused && agent.mode !== 'fixed'
  );
}

/**
 * Hand the chat on screen over to an agent. The agent gets a copy of the
 * conversation as it is now, as information and not as instructions, and goes
 * on with it in a new chat of its own; the person's task is that chat's first
 * message.
 *
 * @param {Object} props
 * @param {string} props.chatId - The chat to hand over.
 * @param {string} [props.initialAgentId] - The agent chosen already (`@agent` in the input).
 * @param {string} [props.initialTask] - What was typed after it, as the task.
 * @param {() => void} props.onClose
 */
export default function HandoffDialog({ chatId, initialAgentId, initialTask, onClose }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const announce = useAnnounce();
  const titleId = useId();
  const taskId = useId();
  const errorId = useId();
  const [agents, setAgents] = useState(null);
  const [selected, setSelected] = useState('');
  // What the task starts as: the text typed with `@agent` stays in the message
  // box, so only a change made here is unsaved input.
  const [initialValue] = useState(() => initialTask?.trim() || t('agents.handoff.defaultTask'));
  const [task, setTask] = useState(initialValue);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    let alive = true;
    fetchAgents()
      .then(({ items }) => {
        if (!alive) return;
        const targets = handoffTargets(items);
        setAgents(targets);
        if (initialAgentId && targets.some(agent => agent.id === initialAgentId)) {
          setSelected(initialAgentId);
        } else if (targets.length === 1) setSelected(targets[0].id);
      })
      .catch(err => {
        if (!alive) return;
        setAgents([]);
        const message = errorMessage(err, t('agents.handoff.loadFailed'));
        setError(message);
        announce(message);
      });
    return () => {
      alive = false;
    };
  }, [t, announce, initialAgentId]);

  const submit = async event => {
    event.preventDefault();
    if (!selected || !task.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await handOverChat(selected, chatId);
      announce(t('agents.handoff.done'));
      onClose();
      navigate(agentChatWithMessagePath(selected, created.chatId, task.trim()));
    } catch (err) {
      const message = errorMessage(err, t('agents.handoff.failed'));
      setError(message);
      announce(message);
      setBusy(false);
    }
  };

  const nameOf = agent => getLocalizedContent(agent.name, i18n.language) || agent.id;

  let agentChoice;
  if (agents === null) {
    agentChoice = <LoadingSpinner />;
  } else if (agents.length === 0) {
    agentChoice = (
      <p data-testid="handoff-no-agents">
        {t('agents.handoff.noAgents')}{' '}
        <Link to="/agents/new" className="text-link underline" onClick={onClose}>
          {t('agents.handoff.createAgent')}
        </Link>
      </p>
    );
  } else {
    agentChoice = (
      <fieldset>
        <legend className="mb-2 font-medium">{t('agents.handoff.agentLabel')}</legend>
        <div className="max-h-56 space-y-1 overflow-y-auto">
          {agents.map(agent => (
            <label
              key={agent.id}
              className={`flex cursor-pointer items-start gap-3 rounded-control border px-3 py-2 ${
                selected === agent.id ? 'border-primary bg-subtle' : 'border-line hover:bg-subtle'
              }`}
            >
              <input
                type="radio"
                name="handoff-agent"
                value={agent.id}
                checked={selected === agent.id}
                onChange={() => setSelected(agent.id)}
                className="mt-1"
              />
              <span className="min-w-0">
                <span className="block font-medium">{nameOf(agent)}</span>
                {agent.goal && (
                  <span className="block truncate text-xs text-fg-muted">
                    {getLocalizedContent(agent.goal, i18n.language)}
                  </span>
                )}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
    );
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      labelledBy={titleId}
      maxWidthClassName="max-w-lg"
      isDirty={task.trim() !== initialValue && task.trim() !== ''}
      dirtyTitle={t('agents.handoff.title')}
    >
      {({ requestClose }) => (
        <form onSubmit={submit} className="flex flex-col min-h-0" data-testid="handoff-dialog">
          <div className="flex items-start justify-between gap-3 border-b border-line px-6 py-4">
            <h2 id={titleId} className="text-lg font-semibold text-fg">
              {t('agents.handoff.title')}
            </h2>
            <button
              type="button"
              onClick={requestClose}
              aria-label={t('common.close', 'Close')}
              className="rounded-control p-1 text-fg-muted hover:bg-subtle hover:text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
            >
              <Icon name="x" size="sm" />
            </button>
          </div>

          <div className="space-y-4 overflow-y-auto px-6 py-4 text-sm text-fg">
            <p className="text-fg-muted">{t('agents.handoff.intro')}</p>

            {agentChoice}

            {agents?.length > 0 && (
              <div>
                <label htmlFor={taskId} className="mb-1 block font-medium">
                  {t('agents.handoff.taskLabel')}
                </label>
                <textarea
                  id={taskId}
                  value={task}
                  onChange={event => setTask(event.target.value)}
                  rows={3}
                  maxLength={4000}
                  aria-describedby={error ? errorId : undefined}
                  className="w-full rounded-control border border-line bg-surface px-3 py-2 text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
                />
              </div>
            )}

            {error && (
              <p id={errorId} className="text-danger">
                {error}
              </p>
            )}
          </div>

          <div className="flex justify-end gap-2 border-t border-line px-6 py-3">
            <button
              type="button"
              onClick={requestClose}
              className="rounded-control border border-line px-4 py-2 text-sm text-fg hover:bg-subtle"
            >
              {t('common.cancel', 'Cancel')}
            </button>
            <button
              type="submit"
              disabled={!selected || !task.trim() || busy}
              className="rounded-control bg-primary px-4 py-2 text-sm font-medium text-on-primary hover:opacity-90 disabled:opacity-50"
              data-testid="handoff-submit"
            >
              {busy ? t('agents.handoff.handingOver') : t('agents.handoff.submit')}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
