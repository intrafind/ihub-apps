// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchAgentShareTargets, updateAgentShares } from '../../../api';
import Icon from '../../../shared/components/Icon';
import PromptShareDialog from '../../prompts/components/PromptShareDialog';
import { errorMessage } from '../../tasks/utils/taskFormat';

const NO_EVERYONE = Object.freeze({ user: true, group: true, everyone: false });

const keysOf = shares =>
  shares
    .map(share => `${share.type}:${share.id}`)
    .sort()
    .join('\n');

/**
 * The owner of the agent, and the way to make somebody else the owner. Held
 * back while the share list has unsaved changes, which leaving the dialog
 * would drop.
 */
function OwnerSection({ shares, savedShares, onHandOver }) {
  const { t } = useTranslation();
  const hintId = useId();
  const unsaved = keysOf(shares) !== keysOf(savedShares);
  return (
    <section className="mt-4 border-t border-line pt-4" data-testid="agent-owner">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-tertiary">
        {t('agents.handOver.owner')}
      </h3>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        <p id={hintId} className="min-w-0 flex-1 basis-60 text-sm text-fg-secondary">
          {unsaved ? t('agents.handOver.saveFirst') : t('agents.handOver.ownerHint')}
        </p>
        <button
          type="button"
          onClick={onHandOver}
          disabled={unsaved}
          aria-describedby={hintId}
          data-testid="hand-over-agent"
          className="inline-flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border border-button-secondary-border bg-button-secondary text-button-secondary-fg hover:bg-button-secondary-hover disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <Icon name="user" size="sm" />
          {t('agents.handOver.action')}
        </button>
      </div>
    </section>
  );
}

/**
 * Who an agent is shared with: the prompt share dialog with the agent API
 * calls and texts. Only people and groups, and only "Can use": the people
 * reached chat with the agent as themselves, and only its owner changes it. Under
 * the list, the owner can hand the agent over to somebody else.
 *
 * @param {Object} props
 * @param {Object} props.agent - The agent as its owner reads it (`id`, `name`, `shares`, `mode`).
 * @param {() => void} props.onClose
 * @param {(agent: Object) => void} props.onSaved
 * @param {() => void} props.onHandOver - Goes on to handing the agent over.
 */
export default function AgentShareDialog({ agent, onClose, onSaved, onHandOver }) {
  const { t } = useTranslation();
  const toMessage = (err, translate) =>
    errorMessage(err, translate('agents.sharing.saveFailed', 'Sharing could not be saved.'));
  return (
    <PromptShareDialog
      prompt={{
        id: agent.id,
        name: agent.name,
        shares: (agent.shares || []).map(share => ({ ...share, permission: 'use' }))
      }}
      onClose={onClose}
      onSaved={onSaved}
      fetchTargets={fetchAgentShareTargets}
      saveShares={updateAgentShares}
      errorMessage={toMessage}
      useOnly
      Extra={OwnerSection}
      extraProps={{ savedShares: agent.shares || [], onHandOver }}
      initialAllowed={NO_EVERYONE}
      labels={{
        title: t('agents.sharing.title', 'Share agent'),
        private: t('agents.sharing.private', 'Only you — this agent is private'),
        help:
          agent.mode === 'fixed'
            ? `${t('agents.sharing.help')} ${t('agents.sharing.fixedHint')}`
            : t('agents.sharing.help')
      }}
    />
  );
}
