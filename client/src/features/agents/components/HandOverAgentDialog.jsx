// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import TransferOwnerDialog from '../../../shared/components/TransferOwnerDialog';
import { errorMessage } from '../../tasks/utils/taskFormat';

/**
 * Gives an agent to a new owner, who has it at once: by its owner on the
 * agent's page, or by an administrator once nobody is responsible for it. Says
 * what the new owner gets, and what is gone, before anything is sent.
 *
 * Mount it only while open.
 *
 * @param {Object} props
 * @param {{id: string, name: string}} props.agent
 * @param {boolean} [props.byAdmin] - An administrator gives away an agent without an owner.
 * @param {(query: string) => Promise<{users: Array<Object>}>} props.fetchTargets
 * @param {(agentId: string, ownerId: string) => Promise<void>} props.transfer
 * @param {() => void} props.onClose
 * @param {(newOwner: {id: string, name: string}) => void} props.onDone
 */
export default function HandOverAgentDialog({
  agent,
  byAdmin = false,
  fetchTargets,
  transfer,
  onClose,
  onDone
}) {
  const { t } = useTranslation();
  const text = (key, values) => t(`agents.handOver.${key}`, values);
  const labels = {
    title: text(byAdmin ? 'titleAdmin' : 'title', { name: agent.name }),
    hint: text('hint'),
    search: text('search'),
    submit: text('submit'),
    submitTo: owner => text('submitTo', { name: owner.name }),
    confirmTitle: owner => text('confirmTitle', { agent: agent.name, name: owner.name }),
    confirmIntro: text('confirmIntro'),
    lines: owner => [
      text('newOwner', { name: owner.name }),
      text('rights', { name: owner.name }),
      text('asks', { name: owner.name }),
      text('gone'),
      text(byAdmin ? 'keepsGoal' : 'you')
    ],
    footnote: byAdmin ? undefined : text('undo', { name: agent.name }),
    confirm: owner => text('submitTo', { name: owner.name }),
    sending: text('sending')
  };
  return (
    <TransferOwnerDialog
      item={agent}
      fetchTargets={fetchTargets}
      transfer={(item, owner) => transfer(item.id, owner.id)}
      errorMessage={error => errorMessage(error, text('failed'))}
      labels={labels}
      titleId="hand-over-agent-title"
      onClose={onClose}
      onTransferred={(_result, owner) => onDone(owner)}
    />
  );
}
