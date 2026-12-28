// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import UsageText from '../../../shared/components/UsageText';
import { formatDateTime, formatRelative } from '../../tasks/utils/taskFormat';
import { agentChatPath } from '../utils/agentRoutes';

const END_STATE_CLASS = {
  done: 'bg-success-subtle text-success',
  no_change: 'bg-subtle text-fg-secondary-strong',
  blocked: 'bg-danger-subtle text-danger-strong',
  needs_attention: 'bg-warning-subtle text-warning'
};

/** How a run of an agent ended, as a badge with a text. */
export function EndStateBadge({ endState }) {
  const { t } = useTranslation();
  if (!endState || !END_STATE_CLASS[endState]) return null;
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${END_STATE_CLASS[endState]}`}
    >
      {t(`agents.endState.${endState}`)}
    </span>
  );
}

/**
 * One chat of an agent in a list: its title, how its last run ended, what it
 * left open, what it used in all, and when it last changed. The title opens the chat.
 *
 * @param {Object} props
 * @param {string} props.agentId
 * @param {Object} props.entry - An item of the agent's chats or feed.
 * @param {boolean} [props.showAction=false] - Show what the person is asked to do.
 */
export default function AgentChatEntry({ agentId, entry, showAction = false }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const title = entry.title || t('agents.page.untitledChat');
  // A text iHub wrote itself comes with its code and is shown in the person's
  // language; what the agent wrote is shown as it is.
  const result = entry.resultCode
    ? t(`agents.endText.result.${entry.resultCode}`, { defaultValue: entry.result })
    : entry.result;
  const action = entry.actionCode
    ? t(`agents.endText.action.${entry.actionCode}`, { defaultValue: entry.action })
    : entry.action;
  return (
    <li className="bg-surface/60 border border-line rounded-xl p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Link
          to={agentChatPath(agentId, entry.chatId)}
          className="font-medium text-fg hover:text-primary-fg break-words"
        >
          {title}
        </Link>
        <EndStateBadge endState={entry.endState} />
        <span className="text-xs text-fg-tertiary">
          {t(`agents.chat.kind.${entry.kind || 'conversation'}`)}
        </span>
        {entry.runsAs === 'agent' && (
          <span
            className="inline-flex items-center gap-1 text-xs text-fg-tertiary"
            data-testid="agent-chat-runs-as-agent"
          >
            <Icon name="cpu-chip" size="xs" />
            {t('agents.identity.runsAsItself')}
          </span>
        )}
        <span
          className="ml-auto text-xs text-fg-tertiary"
          title={formatDateTime(entry.activityAt, language)}
        >
          {formatRelative(entry.activityAt, language)}
        </span>
      </div>
      {result && <p className="mt-1 text-sm text-fg-secondary break-words">{result}</p>}
      {showAction && entry.reason && (
        <p className="mt-1 text-sm text-fg-secondary">
          <span className="font-medium">{t(`agents.reason.${entry.reason}`)}</span>
          {action ? ` ${action}` : ''}
        </p>
      )}
      {entry.openItems?.length > 0 && (
        <div className="mt-2">
          <p className="text-xs font-medium text-fg-tertiary">{t('agents.page.openItems')}</p>
          <ul className="mt-1 list-disc pl-5 text-sm text-fg-secondary">
            {entry.openItems.map((item, index) => (
              // eslint-disable-next-line @eslint-react/no-array-index-key -- open items are plain texts that may repeat
              <li key={`${index}-${item}`} className="break-words">
                {item}
              </li>
            ))}
          </ul>
        </div>
      )}
      <UsageText
        usage={entry.usage}
        testId="agent-chat-usage"
        className="mt-1 block text-xs text-fg-tertiary"
      />
    </li>
  );
}
