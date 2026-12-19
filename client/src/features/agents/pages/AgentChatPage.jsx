// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { fetchAppDetails } from '../../../api';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import AppChat from '../../apps/pages/AppChat';
import NotFound from '../../../pages/error/NotFound';
import Button from '../../../shared/components/Button';
import { isAgentId } from '../../../../../shared/agentDefinition.js';

/**
 * A chat with one of the person's agents: `/agents/:agentId/chats/new` and
 * `/agents/:agentId/chats/:chatId` (feature `agents`).
 *
 * The chat runs on the chat page of apps: the server answers the agent as the
 * app its chats run with (`GET /api/apps/{agentId}`), and the chat page keeps
 * its address under `/agents`. An agent the person does not own answers 404,
 * shown as the not-found page; any other failure (network, server, session)
 * shows an error with a way to try again.
 */
function AgentChatPage() {
  const { agentId } = useParams();
  const { t } = useTranslation();
  const [state, setState] = useState({ agentId: null, app: null, failed: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!isAgentId(agentId)) return undefined;
    let cancelled = false;
    fetchAppDetails(agentId)
      .then(app => {
        if (!cancelled) setState({ agentId, app, failed: app?.agent ? null : 'notFound' });
      })
      .catch(error => {
        if (cancelled) return;
        const failed = error?.status === 404 ? 'notFound' : 'error';
        setState({ agentId, app: null, failed });
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, attempt]);

  const retry = () => {
    setState({ agentId: null, app: null, failed: null });
    setAttempt(value => value + 1);
  };

  if (!isAgentId(agentId)) return <NotFound />;
  if (state.agentId !== agentId) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center">
        <LoadingSpinner message={t('agents.chat.loading')} />
      </div>
    );
  }
  if (state.failed === 'notFound') return <NotFound />;
  if (state.failed) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center gap-4 text-center">
        <p className="text-danger">{t('agents.chat.loadFailed')}</p>
        <Button variant="secondary" onClick={retry}>
          {t('common.tryAgain')}
        </Button>
      </div>
    );
  }
  return <AppChat key={agentId} preloadedApp={state.app} agentId={agentId} />;
}

export default AgentChatPage;
