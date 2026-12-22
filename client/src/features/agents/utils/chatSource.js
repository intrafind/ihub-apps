// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { isAgentId } from '../../../../../shared/agentDefinition.js';
import { getLocalizedContent } from '../../../utils/localizeContent';

/**
 * What a chat in a list runs with, for its label and tile: the app from the
 * viewer's apps list or, for a chat of an agent, the agent as `GET /api/chats`
 * describes it (`chat.agent`). An agent the viewer can no longer see has no
 * name there and reads "Agent", never its id.
 *
 * @param {Object} chat - A chat of the list.
 * @param {Object|null|undefined} app - The chat's app, when the viewer's list has it.
 * @param {string} language - The UI language.
 * @param {(key: string, fallback: string) => string} t
 * @returns {{name: string, color: string|null, icon: string|null}} `name` is empty for a chat
 *   without an app; `color` and `icon` are null when the list's own default applies.
 */
export function chatSource(chat, app, language, t) {
  if (isAgentId(chat?.appId)) {
    return {
      name: chat.agent?.name || t('scheduledTasks.agent.label', 'Agent'),
      color: chat.agent?.color || null,
      icon: chat.agent?.icon || 'cpu-chip'
    };
  }
  return {
    name: (app && getLocalizedContent(app.name, language)) || chat?.appId || '',
    color: app?.color || null,
    icon: app?.icon || null
  };
}
