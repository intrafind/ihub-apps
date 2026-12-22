// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { getLocalizedContent } from '../../../utils/localizeContent';
import Icon from '../../../shared/components/Icon';
import { storedChatPath } from '../utils/chatPath.js';
import { agentPath } from '../utils/agentRoutes';

/**
 * The line above an agent chat that says whose agent it is and as whom it
 * runs: "<Agent> · Conversation · Runs as you". The name opens the agent's
 * page. Nothing for a chat of an app.
 *
 * A chat a person handed over to the agent says "Handed over" and, under the
 * line, where the conversation came from and that the agent reads a copy of
 * it as information.
 *
 * @param {Object} props
 * @param {Object|null} props.app - The app of the chat; an agent's carries `agent`.
 * @param {{sourceChatId: string, sourceAppId: string|null, sourceTitle: string,
 *   messageCount: number, fileCount?: number, filesSkipped?: number, handedOverAt: string}|null} [props.handoff] - The chat's `handoff`.
 */
function AgentChatLine({ app, handoff = null }) {
  const { t, i18n } = useTranslation();
  if (!app?.agent) return null;
  const name = getLocalizedContent(app.name, i18n.language) || app.id;
  const handed = Boolean(handoff?.sourceChatId);
  const sourceTitle = handoff?.sourceTitle || t('agents.handoff.untitled');
  return (
    <div className="mb-2" data-testid="agent-chat-line">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg-muted-strong">
        <Icon name="cpu-chip" size="sm" className="text-primary-fg" />
        <Link to={agentPath(app.id)} className="font-medium text-link underline">
          {name}
        </Link>
        <span aria-hidden="true">·</span>
        <span>{t(handed ? 'agents.chat.kind.handoff' : 'agents.chat.kind.conversation')}</span>
        <span aria-hidden="true">·</span>
        <span>{t('agents.chat.runsAsYou')}</span>
      </p>
      {handed && (
        <p className="mt-1 flex items-start gap-2 text-xs text-fg-muted" data-testid="handoff-note">
          <Icon name="arrows-right-left" size="sm" className="mt-px shrink-0" />
          <span>
            {t('agents.handoff.noteFrom', { count: handoff.messageCount || 0 })}{' '}
            {handoff.sourceAppId ? (
              <Link
                to={storedChatPath(handoff.sourceAppId, handoff.sourceChatId)}
                className="text-link underline"
              >
                {sourceTitle}
              </Link>
            ) : (
              <span className="font-medium">{sourceTitle}</span>
            )}
            {'. '}
            {handoff.fileCount > 0 && (
              <>{t('agents.handoff.noteFiles', { count: handoff.fileCount })} </>
            )}
            {handoff.filesSkipped > 0 && (
              <>{t('agents.handoff.noteFilesSkipped', { count: handoff.filesSkipped })} </>
            )}
            {t('agents.handoff.noteData')}
          </span>
        </p>
      )}
    </div>
  );
}

export default AgentChatLine;
