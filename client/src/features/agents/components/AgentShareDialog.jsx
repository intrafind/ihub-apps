// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { fetchAgentShareTargets, updateAgentShares } from '../../../api';
import PromptShareDialog from '../../prompts/components/PromptShareDialog';
import { errorMessage } from '../../tasks/utils/taskFormat';

const NO_EVERYONE = Object.freeze({ user: true, group: true, everyone: false });

/**
 * Who an agent is shared with: the prompt share dialog with the agent API
 * calls and texts. Only people and groups, and only "Can use": the people
 * reached chat with the agent as themselves, and only its owner changes it.
 *
 * @param {Object} props
 * @param {Object} props.agent - The agent as its owner reads it (`id`, `name`, `shares`, `mode`).
 * @param {() => void} props.onClose
 * @param {(agent: Object) => void} props.onSaved
 */
export default function AgentShareDialog({ agent, onClose, onSaved }) {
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
