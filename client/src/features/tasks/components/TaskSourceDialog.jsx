// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  checkPickerUrl,
  crawlPickerUrl,
  fetchPickerCloudProviders,
  fetchPickerPages,
  fetchProject,
  fetchProjectCatalog,
  fetchProjects,
  previewPickerUrl
} from '../../../api';
import AddProjectItemDialog from '../../projects/components/AddProjectItemDialog';
import { localizedText, PROJECT_ITEM_KIND } from '../../projects/utils/projectItems';
import { uploadErrorCode } from '../../chat/utils/chatFileUpload';
import { appAllowsUserProjects, appUsesProjects } from '../../../../../shared/appProjects.js';
import { sourceErrorMessage } from '../utils/taskSourceErrors';
import {
  buildTaskDestination,
  canUseProjectDocument,
  fileEntry,
  hasProjectDocument,
  MAX_TASK_PROJECTS,
  projectDocumentRequest,
  requestEntry
} from '../utils/taskSources';

/** The item kind of the upload and text tabs, where projects are off. */
const UPLOAD_ONLY = Object.freeze([{ id: 'upload', name: 'Upload' }]);

/** What a task an administrator sets up for users takes: nothing read with one person's account. */
const ASSIGNED_TABS = Object.freeze(['upload', 'text', 'url', 'page', PROJECT_ITEM_KIND]);

/**
 * "Add source" of a scheduled task: the "Add item" dialog of the projects, whose
 * requests become sources of the task. It also offers whole projects.
 *
 * It is rendered into `<body>`: the task editor is a form, and the dialog holds
 * forms of its own. React passes their submit on to the editor's all the same,
 * so it stops here.
 *
 * Mount it only while it is open.
 *
 * @param {Object} props
 * @param {string|null} props.taskId - The saved task, or null while it is created.
 * @param {() => void} props.onClose
 * @param {(entry: import('../utils/taskSources').TaskSourceEntry) => Promise<Object>} props.onAdd -
 *   Uploads or holds the source; rejects with the server's error.
 * @param {(item: Object) => void} props.onAdded - After an add, with the last source.
 * @param {Array<{id: string, kind: string, ref: Object}>} props.sources - What the task has.
 * @param {string[]} props.projectIds - The whole projects the task has.
 * @param {(project: Object) => void} props.onAddProject
 * @param {Object|null} props.app - The task's app: it may take no projects.
 * @param {Object|null} props.config - `GET /api/projects/_config`; null where projects are off.
 * @param {Object} [props.uploads] - The platform's `uploads` block.
 * @param {boolean} [props.assigned=false] - An administrator sets the task up for users.
 * @returns {JSX.Element}
 */
export default function TaskSourceDialog({
  taskId,
  onClose,
  onAdd,
  onAdded,
  sources,
  projectIds,
  onAddProject,
  app,
  config,
  uploads,
  assigned = false
}) {
  const { t, i18n } = useTranslation();
  const language = i18n?.language || 'en';
  const filesOff = uploads?.enabled === false;
  const uploadOff = uploads?.storageMode === 'client_text_only';

  // An installation can switch off single documents of other projects; whole
  // projects stay.
  const documentKind = (config?.kinds || []).some(
    kind => kind.id === PROJECT_ITEM_KIND && kind.enabled !== false
  );
  const projectsOnly = filesOff || assigned || !documentKind;
  const kinds = useMemo(() => {
    if (!config) return UPLOAD_ONLY;
    const list = (config.kinds || []).filter(kind => kind.id !== PROJECT_ITEM_KIND);
    return [...list, { id: PROJECT_ITEM_KIND }];
  }, [config]);
  const allowedTabs = useMemo(() => {
    if (filesOff) return [PROJECT_ITEM_KIND];
    if (assigned) return ASSIGNED_TABS.filter(tab => !(tab === 'upload' && uploadOff));
    return null;
  }, [filesOff, assigned, uploadOff]);
  const hiddenTabs = useMemo(() => (uploadOff ? ['upload'] : null), [uploadOff]);

  const dialogConfig = useMemo(
    () => ({
      limits: { maxFileBytes: uploads?.quotas?.maxFileBytes },
      // Files go to the task's own store, which takes the formats projects take.
      upload: { ...config?.upload, available: true }
    }),
    [config, uploads]
  );
  const target = useMemo(() => ({ id: '', items: sources }), [sources]);

  // The API object stays the same while the dialog is open (its tabs load again
  // for another one), so it knows the task as it was when the dialog opened. A
  // whole project closes the dialog; the iFinder browser tracks its own adds.
  const [opened] = useState({ sources, projectIds });
  // The callbacks change with every render of the editor, which a staged source
  // causes while the dialog is open.
  const callbacksRef = useRef(null);
  callbacksRef.current = { onAdd, onAddProject };

  const api = useMemo(() => {
    let pageTitles = new Map();
    const addItem = body =>
      callbacksRef.current.onAdd(
        requestEntry(body, { language, displayName: pageTitles.get(body.ref?.pageId) })
      );
    return {
      addItem: (_projectId, body) => addItem(body),
      uploadItem: (_projectId, { file }) => callbacksRef.current.onAdd(fileEntry(file)),
      fetchPages: async () => {
        const pages = await fetchPickerPages();
        pageTitles = new Map(pages.map(page => [page.id, localizedText(page.title, language)]));
        return pages;
      },
      checkUrl: url => checkPickerUrl(url),
      previewUrl: url => previewPickerUrl(url),
      crawlUrl: (url, options) => crawlPickerUrl(url, options),
      fetchCloudProviders: () => fetchPickerCloudProviders(),
      fetchLinkSources: async () => {
        const [projects, catalog] = await Promise.all([
          fetchProjects(),
          fetchProjectCatalog().catch(() => ({ items: [] }))
        ]);
        return [...projects, ...(catalog?.items || [])];
      },
      fetchLinkSource: projectId => fetchProject(projectId),
      canLinkItem: canUseProjectDocument,
      linkedItemBody: projectDocumentRequest,
      hasLinkedItem: hasProjectDocument,
      wholeProject: {
        only: projectsOnly,
        add: project => callbacksRef.current.onAddProject(project),
        blockedBy: project => {
          if (opened.projectIds.includes(project.id)) {
            return t('scheduledTasks.sources.projectAdded', 'The task already uses this project.');
          }
          if (!(project.ownership === 'user' ? appAllowsUserProjects(app) : appUsesProjects(app))) {
            return t(
              'scheduledTasks.sources.projectNotAllowed',
              "The task's app does not work with this project."
            );
          }
          if (opened.projectIds.length >= MAX_TASK_PROJECTS) {
            return t(
              'scheduledTasks.sources.tooManyProjects',
              'A task can use at most {{max}} projects.',
              { max: MAX_TASK_PROJECTS }
            );
          }
          return null;
        }
      },
      iFinderDestination: buildTaskDestination({
        taskId,
        existingDocumentIds: opened.sources
          .filter(source => source.kind === 'ifinder-document')
          .map(source => source.ref?.documentId),
        addItem,
        errorCode: uploadErrorCode
      }),
      errorMessage: error => sourceErrorMessage(error, t)
    };
  }, [taskId, opened, projectsOnly, app, language, t]);

  return createPortal(
    <div onSubmit={event => event.stopPropagation()}>
      <AddProjectItemDialog
        isOpen
        variant="task"
        onClose={onClose}
        projectId=""
        project={target}
        kinds={kinds}
        config={dialogConfig}
        api={api}
        cloud
        projectLinks
        hideUnavailable
        multipleUploads
        allowedTabs={allowedTabs}
        hiddenTabs={hiddenTabs}
        onAdded={onAdded}
      />
    </div>,
    document.body
  );
}
