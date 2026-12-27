// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchUsersForAdmin, provideAgent, transferAgentAsAdmin } from '../../../../api';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import ConfirmDialog from '../../../../shared/components/ConfirmDialog';
import HandOverAgentDialog from '../../../agents/components/HandOverAgentDialog';
import { formatDateTime } from '../../../tasks/utils/taskFormat';
import { useConfirmAction } from '../../hooks/useConfirmAction';
import { PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from '../formStyles';

const MAX_FOUND = 10;

/**
 * What to do with a shared agent nobody is responsible for: give it to a new
 * owner, or make it a provided agent. Says until when, once its owner's account
 * was deleted. The server decides for which agents it is offered.
 *
 * @param {Object} props
 * @param {Object} props.agent - The agent as `GET …/overview` answers it.
 * @param {Object} props.focusAfter - Ref of what gets the focus once the card is gone.
 * @param {() => Promise<void>} props.onChanged
 */
export default function OwnerlessAgentCard({ agent, focusAfter, onChanged }) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const [choosing, setChoosing] = useState(false);
  const { requestConfirm, dialogProps } = useConfirmAction();
  const usersRef = useRef(null);
  const text = (key, values) => t(`admin.agents.ownerless.${key}`, values);

  const findUsers = useCallback(async query => {
    // Read once per card: a list of users does not change while somebody types.
    usersRef.current ??= fetchUsersForAdmin().catch(error => {
      usersRef.current = null;
      throw error;
    });
    const needle = query.toLowerCase();
    const users = (await usersRef.current)
      .filter(user => user.active !== false)
      .filter(user =>
        [user.name, user.username, user.email].some(value =>
          String(value || '')
            .toLowerCase()
            .includes(needle)
        )
      )
      .slice(0, MAX_FOUND)
      .map(user => ({ id: user.id, name: user.name || user.username, email: user.email }));
    return { users };
  }, []);

  function confirmProvide() {
    requestConfirm({
      title: text('provide.title', { name: agent.name }),
      message: text('provide.text'),
      consequences: ['groups', 'visible', 'gone', 'asks'].map(key => text(`provide.${key}`)),
      confirmLabel: text('provide.confirm'),
      focusAfterSuccess: focusAfter,
      action: async () => {
        await provideAgent(agent.id);
        await onChanged();
        announce(text('provide.done', { name: agent.name }));
      }
    });
  }

  const deletesAt = agent.paused?.deletesAt;
  return (
    <section
      className="mb-6 rounded-lg border border-l-4 border-line border-l-danger bg-surface p-5"
      data-testid="ownerless-agent"
    >
      <h2 className="text-lg font-semibold text-fg">{text('title')}</h2>
      <p className="mt-1 max-w-3xl text-sm text-fg-secondary">
        {deletesAt
          ? text('left', { when: formatDateTime(deletesAt, i18n.language) })
          : text(agent.owner.state)}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" onClick={() => setChoosing(true)} className={PRIMARY_BUTTON_CLASS}>
          {text('give')}
        </button>
        <button type="button" onClick={confirmProvide} className={SECONDARY_BUTTON_CLASS}>
          {text('provide.action')}
        </button>
      </div>
      {choosing && (
        <HandOverAgentDialog
          agent={agent}
          byAdmin
          fetchTargets={findUsers}
          transfer={transferAgentAsAdmin}
          onClose={() => setChoosing(false)}
          onDone={async owner => {
            setChoosing(false);
            await onChanged();
            focusAfter.current?.focus();
            announce(t('agents.handOver.done', { agent: agent.name, name: owner.name }));
          }}
        />
      )}
      <ConfirmDialog {...dialogProps} />
    </section>
  );
}
