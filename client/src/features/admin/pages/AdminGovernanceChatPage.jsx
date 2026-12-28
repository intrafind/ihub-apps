// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  downloadChatArtifactsZip,
  fetchChat,
  fetchChatArtifact,
  fetchChatArtifacts,
  fetchChatFileBlob,
  fetchChatFiles,
  fetchChatFileText
} from '../../../api';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import Icon from '../../../shared/components/Icon';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import ArtifactViewerHost from '../../chat/components/ArtifactViewerHost';
import ChatMessageList from '../../chat/components/ChatMessageList';
import ChatFilesContext from '../../chat/contexts/ChatFilesContext';
import { transformStoredMessages } from '../../chat/hooks/useChatMessages';
import WorkspaceLayout from '../../workspace/components/WorkspaceLayout';
import GovernanceNotice from '../components/GovernanceNotice';
import useGovernanceAccess from '../hooks/useGovernanceAccess';
import { SECONDARY_BUTTON_CLASS } from '../components/formStyles';

/** A stored chat, once `enabled`. */
function useStoredChat(chatId, enabled) {
  const [state, setState] = useState({ status: 'loading', chat: null, messages: [], error: null });
  useEffect(() => {
    if (!enabled) return undefined;
    let current = true;
    setState({ status: 'loading', chat: null, messages: [], error: null });
    fetchChat(chatId).then(
      ({ chat, messages }) => {
        if (!current) return;
        setState({
          status: 'ready',
          chat,
          messages: transformStoredMessages(messages),
          error: null
        });
      },
      error => {
        if (!current) return;
        const status = error?.status === 404 ? 'gone' : 'error';
        setState({ status, chat: null, messages: [], error });
      }
    );
    return () => {
      current = false;
    };
  }, [chatId, enabled]);
  return state;
}

/** Admin → Governance → an access → a chat: the messages and files of another person, read-only. */
function AdminGovernanceChatPage() {
  const { t, i18n } = useTranslation();
  const { accessId, chatId } = useParams();
  const { access, status: accessStatus, error: accessError } = useGovernanceAccess(accessId);
  const { chat, messages, status, error } = useStoredChat(chatId, accessStatus === 'ready');
  const workspaceRef = useRef(null);
  const files = useMemo(
    () => ({
      artifacts: {
        list: () => fetchChatArtifacts(chatId),
        fetchBlob: artifactId => fetchChatArtifact(chatId, artifactId),
        zip: artifactIds => downloadChatArtifactsZip(chatId, artifactIds)
      },
      uploaded: {
        list: () => fetchChatFiles(chatId),
        fetchText: fileId => fetchChatFileText(chatId, fileId),
        fetchBlob: fileId => fetchChatFileBlob(chatId, fileId)
      },
      zipName: chat?.title || chatId
    }),
    [chatId, chat?.title]
  );
  const filesContext = useMemo(
    () => ({
      openFile: fileId => workspaceRef.current?.openFile(fileId),
      fetchBlob: files.uploaded.fetchBlob
    }),
    [files]
  );

  if (accessStatus === 'gone' || accessStatus === 'error') {
    return (
      <GovernanceNotice
        title={
          accessStatus === 'gone'
            ? t('admin.governance.access.gone')
            : apiErrorMessage(accessError, t, t('admin.governance.access.loadError'))
        }
        text={accessStatus === 'gone' ? t('admin.governance.access.goneHint') : null}
        backTo="/admin/governance"
        backLabel={t('admin.governance.access.back')}
      />
    );
  }
  const toChats = `/admin/governance/accesses/${accessId}`;
  if (status === 'gone' || status === 'error') {
    return (
      <GovernanceNotice
        title={
          status === 'gone'
            ? t('admin.governance.access.chatGone')
            : apiErrorMessage(error, t, t('admin.governance.access.chatError'))
        }
        text={status === 'gone' ? t('admin.governance.access.chatGoneHint') : null}
        backTo={toChats}
        backLabel={t('admin.governance.access.backToChats')}
      />
    );
  }
  if (status === 'loading') return <LoadingSpinner />;

  return (
    <ArtifactViewerHost
      messages={messages}
      chatId={chatId}
      inline
      controllerRef={workspaceRef}
      files={files}
    >
      <div className="h-full flex flex-col overflow-hidden bg-surface">
        <div
          role="note"
          className="flex items-center gap-3 px-4 py-2 text-sm bg-warning-subtle text-admin-fg dark:text-admin-fg-dark border-b border-warning/40"
        >
          <Icon name="eye" size="sm" className="text-warning shrink-0" />
          <span className="min-w-0 break-words">
            {t('admin.governance.access.reading', { name: access.person.name })}{' '}
            {t('admin.governance.record.reason', { reason: access.reason })}
          </span>
        </div>
        <header className="border-b border-line bg-surface-raised px-4 sm:px-6 py-3 flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1 basis-64">
            <Link to={toChats} className="text-sm font-medium text-link underline">
              {t('admin.governance.access.backToChats')}
            </Link>
            <h1 className="mt-1 text-lg font-bold text-admin-fg dark:text-admin-fg-dark break-words">
              {chat.title || t('admin.governance.access.untitled')}
            </h1>
            <p className="text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
              {[
                t('admin.governance.access.readOnly'),
                chat.createdAt && new Date(chat.createdAt).toLocaleString(i18n.language)
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => workspaceRef.current?.openFiles()}
            className={SECONDARY_BUTTON_CLASS}
          >
            <Icon name="archive-box" size="sm" />
            {t('admin.governance.access.files')}
          </button>
        </header>
        <WorkspaceLayout chatClassName="overflow-y-auto">
          <div className="flex-1 flex flex-col max-w-4xl w-full mx-auto px-2 sm:px-6 py-4">
            <ChatFilesContext.Provider value={filesContext}>
              <ChatMessageList
                messages={messages}
                editable={false}
                readOnly
                appId={chat.appId || undefined}
                chatId={chatId}
                app={null}
                models={[]}
              />
            </ChatFilesContext.Provider>
          </div>
        </WorkspaceLayout>
      </div>
    </ArtifactViewerHost>
  );
}

export default AdminGovernanceChatPage;
