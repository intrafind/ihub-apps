// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { chatLevelOf, levelName, routerOf } from '../utils/routingReason';

/**
 * How sensitive the chat is, next to its title, once "Automatisch" answered in
 * it at a level above the lowest: a lock and the level's name. From the
 * answers' `routing.level` (the server's decision); a chat never becomes less
 * sensitive, so the highest one is shown.
 *
 * @param {Object} props
 * @param {Array<Object>} props.messages - The chat's messages
 * @param {Array<Object>} props.models - The model list with the router entry
 */
export default function ChatLevelBadge({ messages, models }) {
  const { t, i18n } = useTranslation();
  const router = routerOf(models);
  const level = chatLevelOf(messages, router);
  const order = Array.isArray(router?.levels) ? router.levels.map(entry => entry.id) : [];
  // The lowest level needs no mark: nothing in the chat asked for more.
  if (!level || order.indexOf(level) === 0) return null;
  const name = levelName(router, level, i18n?.language);
  const explanation = t(
    'modelRouting.chatLevel.title',
    'This chat counts as {{level}}. Only models cleared for it answer.',
    { level: name }
  );
  return (
    <span
      className="inline-flex h-6 max-w-[10rem] shrink-0 items-center gap-1 rounded-full border border-line px-2 text-xs font-medium text-fg-secondary"
      title={explanation}
      data-testid="chat-level-badge"
    >
      <Icon name="lock-closed" size="xs" aria-hidden="true" className="shrink-0" />
      <span className="truncate">{name}</span>
      <span className="sr-only">{explanation}</span>
    </span>
  );
}
