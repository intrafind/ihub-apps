// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { getLocalizedContent } from '../../../utils/localizeContent';
import Icon from '../../../shared/components/Icon';

/**
 * The line above an agent chat that says whose agent it is and as whom it
 * runs: "<Agent> · Conversation · Runs as you". Nothing for a chat of an app.
 *
 * @param {Object} props
 * @param {Object|null} props.app - The app of the chat; an agent's carries `agent`.
 */
function AgentChatLine({ app }) {
  const { t, i18n } = useTranslation();
  if (!app?.agent) return null;
  const name = getLocalizedContent(app.name, i18n.language) || app.id;
  return (
    <p
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-gray-600 dark:text-gray-300 mb-2"
      data-testid="agent-chat-line"
    >
      <Icon name="sparkles" size="sm" className="text-indigo-600 dark:text-indigo-400" />
      <span className="font-medium text-gray-900 dark:text-gray-100">{name}</span>
      <span aria-hidden="true">·</span>
      <span>{t('agents.chat.kind.conversation')}</span>
      <span aria-hidden="true">·</span>
      <span>{t('agents.chat.runsAsYou')}</span>
    </p>
  );
}

export default AgentChatLine;
