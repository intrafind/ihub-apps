// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { formatDateTime } from '../../tasks/utils/taskFormat';

/**
 * Says that an administrator paused the agent, since when and why, or that it
 * has no owner any more and until when it can be taken over. Shown on the
 * agent's page and in its chats, where nothing can be sent meanwhile. Renders
 * nothing for an agent that is not paused.
 *
 * @param {Object} props
 * @param {{pausedAt: string, reason: string, noOwner?: boolean, deletesAt?: string}|null|undefined} props.paused - As the server sends it.
 * @param {string} [props.className]
 */
export default function AgentPausedNotice({ paused, className = '' }) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const reason = paused?.reason || '';
  const isPaused = Boolean(paused);
  // It can appear while the person is typing: a message was refused.
  useEffect(() => {
    if (isPaused) announce([t('agents.paused.title'), reason].filter(Boolean).join(': '));
  }, [isPaused, reason, announce, t]);
  if (!paused) return null;
  return (
    <div
      data-testid="agent-paused"
      className={`flex items-start gap-3 rounded-xl border border-warning/40 bg-warning-subtle px-4 py-3 text-sm ${className}`}
    >
      <Icon name="pause" size="sm" className="mt-0.5 shrink-0 text-warning" />
      <div className="min-w-0">
        <p className="font-semibold text-warning">{t('agents.paused.title')}</p>
        {paused.reason && (
          <p className="mt-0.5 text-fg whitespace-pre-wrap break-words">{paused.reason}</p>
        )}
        <p className="mt-0.5 text-fg-secondary">
          {paused.noOwner
            ? t('agents.paused.noOwner', { when: formatDateTime(paused.deletesAt, i18n.language) })
            : t('agents.paused.text', { when: formatDateTime(paused.pausedAt, i18n.language) })}
        </p>
      </div>
    </div>
  );
}
