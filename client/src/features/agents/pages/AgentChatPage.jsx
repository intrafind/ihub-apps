// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { fetchAppDetails } from '../../../api';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import AppChat from '../../apps/pages/AppChat';
import NotFound from '../../../pages/error/NotFound';
import { isAgentId } from '../../../../../shared/agentDefinition.js';

/**
 * A chat with one of the person's agents: `/agents/:agentId/chats/new` and
 * `/agents/:agentId/chats/:chatId` (feature `agents`).
 *
 * The chat runs on the chat page of apps: the server answers the agent as the
 * app its chats run with (`GET /api/apps/{agentId}`), and the chat page keeps
 * its address under `/agents`. An agent the person does not own answers 404,
 * shown as the not-found page.
 */
function AgentChatPage() {
  const { agentId } = useParams();
  const { t } = useTranslation();
  const [state, setState] = useState({ agentId: null, app: null, failed: false });

  useEffect(() => {
    if (!isAgentId(agentId)) return undefined;
    let cancelled = false;
    fetchAppDetails(agentId)
      .then(app => {
        if (!cancelled) setState({ agentId, app, failed: !app?.agent });
      })
      .catch(() => {
        if (!cancelled) setState({ agentId, app: null, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [agentId]);

  if (!isAgentId(agentId)) return <NotFound />;
  if (state.agentId !== agentId) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center">
        <LoadingSpinner message={t('agents.chat.loading')} />
      </div>
    );
  }
  if (state.failed) return <NotFound />;
  return <AppChat key={agentId} preloadedApp={state.app} agentId={agentId} />;
}

export default AgentChatPage;
