// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Suspense, useCallback, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import lazyWithRetry from '../../../utils/lazyWithRetry';
import { useOptionalAuth } from '../../../shared/contexts/authContextValue';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import { useProjectsAvailability } from '../../projects/hooks/useProjects';
import { canCopyArtifactToProject } from '../../projects/utils/projectImport';
import { openAppWithAttachment } from '../openAppWithAttachment';
import { artifactDisplayName } from '../utils/artifactFiles';
import {
  CHAT_ARTIFACT_SOURCE,
  answerAttachment,
  artifactAttachment,
  artifactRef,
  canUseAnswerInApp,
  canUseArtifactInApp
} from '../utils/useInApp';
import useImageTextRecognition from './useImageTextRecognition';

// Loaded when first opened: most chats never use them.
const UseInAppDialog = lazyWithRetry(() => import('../components/UseInAppDialog'));
const CopyToProjectDialog = lazyWithRetry(
  () => import('../../projects/components/CopyToProjectDialog')
);

/**
 * "Use in app…" and "Copy to project…" for the generated files of one chat
 * (the owner's chat page) or one share (a shared chat, a shared file): the
 * handlers the workspace pane and the cards call, and the dialogs
 * they open. Every page that shows artifacts mounts the same flow through it.
 *
 * - **Use in app**: never for ZIP archives, for pictures only while the server recognizes their
 *   text (`canUseArtifactInApp`); the app picker; the chosen app opens a new chat with a copy
 *   of the file attached (`openAppWithAttachment`). `onUseInCurrentApp` lets the
 *   page that *is* that app start the new chat itself.
 * - **Use an answer in app**: the same picker and hand-over for an answer of the chat
 *   (`onUseAnswerInApp`); the server copies it as a Markdown file that names where it
 *   comes from (`answerAttachment`). Only for a signed-in user on an installation that
 *   keeps chat files: the copy has no browser fallback, unlike a generated file.
 * - **Copy to project**: the project dialog, which then says how many documents
 *   were added, what was skipped and why, and links to the project. Offered only
 *   where user projects are on, for pictures only while projects
 *   recognize their text (`canCopyArtifactToProject`).
 *
 * @param {Object} options
 * @param {{chatId?: string, shareId?: string}|null} options.owner - Where the artifacts live
 *   (`artifactRef`). Without one nothing is offered.
 * @param {boolean} [options.enabled=true] - Whether the page may offer the actions at all
 *   (a signed-in viewer, not an embedded chat).
 * @param {string} [options.currentAppId] - The app of the page.
 * @param {(attachment: Object) => void} [options.onUseInCurrentApp] - Picking `currentAppId`.
 * @returns {{onUseInApp: ((artifact: Object) => void)|null,
 *   onUseAnswerInApp: ((message: Object) => void)|null,
 *   onCopyToProject: ((artifact: Object) => void)|null,
 *   menuItems: (artifact: Object, t: Function) => Array<Object>, elements: JSX.Element}}
 *   `menuItems` are ⋯ items (`PaneHeader`'s `MenuAction`) for a viewer outside a workspace
 *   pane (a shared file page); `elements` are the dialogs, to render once.
 *
 * @example
 * const reuse = useArtifactReuse({ owner: { chatId }, enabled: !embedded });
 * <ArtifactViewerHost onUseInApp={reuse.onUseInApp} onCopyToProject={reuse.onCopyToProject}>
 * {reuse.elements}
 */
export default function useArtifactReuse({
  owner,
  enabled = true,
  currentAppId = null,
  onUseInCurrentApp = null
}) {
  const navigate = useNavigate();
  const { userProjectsEnabled } = useProjectsAvailability();
  const imageTextRecognition = useImageTextRecognition();
  const [attachment, setAttachment] = useState(null);
  const [copyTarget, setCopyTarget] = useState(null);
  const chatId = owner?.chatId || null;
  const shareId = owner?.shareId || null;
  const active = Boolean(enabled && (chatId || shareId));
  const auth = useOptionalAuth();
  const { platformConfig } = usePlatformConfig();
  const answersActive =
    active &&
    auth?.isAuthenticated === true &&
    Boolean(auth?.user?.id) &&
    auth.user.id !== 'anonymous' &&
    platformConfig?.uploads?.enabled === true;

  const onUseInApp = useMemo(
    () =>
      active
        ? artifact =>
            setAttachment(
              artifactAttachment({ chatId, shareId }, artifact, artifactDisplayName(artifact))
            )
        : null,
    [active, chatId, shareId]
  );

  const onUseAnswerInApp = useMemo(
    () =>
      answersActive
        ? message => {
            if (!canUseAnswerInApp(message)) return;
            const picked = answerAttachment({ chatId, shareId }, message);
            if (picked) setAttachment(picked);
          }
        : null,
    [answersActive, chatId, shareId]
  );

  const onCopyToProject = useMemo(
    () =>
      active && userProjectsEnabled
        ? artifact => {
            const ref = artifactRef({ chatId, shareId }, artifact?.id);
            if (!ref) return;
            setCopyTarget({
              source: { kind: CHAT_ARTIFACT_SOURCE, ref },
              name: artifactDisplayName(artifact)
            });
          }
        : null,
    [active, userProjectsEnabled, chatId, shareId]
  );

  const handleSelect = useCallback(
    app => {
      const picked = attachment;
      setAttachment(null);
      if (!picked || !app?.id) return;
      if (app.id === currentAppId && onUseInCurrentApp) onUseInCurrentApp(picked);
      else openAppWithAttachment({ navigate, appId: app.id, attachment: picked });
    },
    [attachment, currentAppId, onUseInCurrentApp, navigate]
  );

  const menuItems = useCallback(
    (artifact, t) => [
      ...(onUseInApp &&
      canUseArtifactInApp(artifact, {
        textRecognition: imageTextRecognition.apps,
        imageTypes: imageTextRecognition.appImageTypes
      })
        ? [
            {
              key: 'use-in-app',
              icon: 'chat-bubble-left-right',
              label: t('chatArtifacts.useInApp', 'Use in app…'),
              onClick: () => onUseInApp(artifact),
              testId: 'artifact-viewer-use-in-app'
            }
          ]
        : []),
      ...(onCopyToProject &&
      canCopyArtifactToProject(artifact, {
        textRecognition: imageTextRecognition.projects,
        imageTypes: imageTextRecognition.projectImageTypes
      })
        ? [
            {
              key: 'copy-to-project',
              icon: 'folder',
              label: t('chatArtifacts.copyToProject', 'Copy to project…'),
              onClick: () => onCopyToProject(artifact),
              testId: 'artifact-viewer-copy-to-project'
            }
          ]
        : [])
    ],
    [onUseInApp, onCopyToProject, imageTextRecognition]
  );

  const elements = (
    <>
      {attachment && (
        <Suspense fallback={null}>
          <UseInAppDialog
            isOpen
            attachment={attachment}
            onClose={() => setAttachment(null)}
            onSelect={handleSelect}
          />
        </Suspense>
      )}
      {copyTarget && (
        <Suspense fallback={null}>
          <CopyToProjectDialog
            isOpen
            source={copyTarget.source}
            fileName={copyTarget.name}
            onClose={() => setCopyTarget(null)}
          />
        </Suspense>
      )}
    </>
  );

  return { onUseInApp, onUseAnswerInApp, onCopyToProject, menuItems, elements };
}
