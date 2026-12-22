// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../../shared/components/Icon';
import { formatBytes } from '../../../admin/utils/systemResourcesFormat';
import {
  buildItemRequest,
  buildUrlItemRequests,
  remainingItemSlots,
  validateItemCount,
  validateUploads
} from '../../utils/projectItems';
import { projectErrorDetails } from '../../utils/projectErrors';
import { uploadProjectFiles } from '../../utils/projectImport';
import ProjectImportSummary from '../ProjectImportSummary';
import { DisabledTabNotice, LinkKindPicker, TextPicker, UploadPicker } from './ItemPickers';
import { itemDialogTexts } from './dialogTexts';
import { INPUT_CLASS, LABEL_CLASS, PRIMARY_BUTTON, SECONDARY_BUTTON } from './dialogStyles';

/** A fresh draft: shared fields plus each picker's input. */
const EMPTY_DRAFT = Object.freeze({
  name: '',
  pinned: false,
  text: '',
  url: '',
  selectedUrls: [],
  pageId: '',
  language: '',
  documentId: '',
  documentTitle: '',
  searchProfile: '',
  query: ''
});

/**
 * The translated message of a validation code of the dialog.
 *
 * @param {Function} t
 * @param {string} code
 * @param {Object|null} config
 * @returns {string}
 */
function validationMessage(t, code, config) {
  const limits = config?.limits || {};
  switch (code) {
    case 'fileRequired':
      return t('projects.addItem.errors.fileRequired', 'Choose a file to upload.');
    case 'fileTooLarge':
      return t('projects.addItem.errors.fileTooLarge', 'The file is larger than {{max}}.', {
        max: formatBytes(limits.maxFileBytes)
      });
    case 'quotaFiles':
      return t(
        'projects.addItem.errors.quotaFiles',
        'A project holds at most {{max}} items; remove some first.',
        { max: limits.maxFiles }
      );
    case 'quotaProjectBytes':
      return t(
        'projects.addItem.errors.quotaProjectBytes',
        'These files do not fit into the {{max}} a project may hold.',
        { max: formatBytes(limits.maxProjectBytes) }
      );
    case 'textRequired':
      return t('projects.addItem.errors.textRequired', 'Enter the text to add.');
    case 'urlInvalid':
      return t('projects.addItem.errors.urlInvalid', 'Enter a valid http(s) URL.');
    case 'pageRequired':
      return t('projects.addItem.errors.pageRequired', 'Choose a page.');
    case 'documentRequired':
      return t('projects.addItem.errors.documentRequired', 'Search iFinder and choose a document.');
    case 'queryRequired':
      return t('projects.addItem.errors.queryRequired', 'Enter a search query.');
    default:
      return t('projects.addItem.errors.unsupported', 'This kind cannot be added here.');
  }
}

/** Most failed pages named after an add; a large website must not fill the dialog. */
const MAX_FAILURES_SHOWN = 5;

/**
 * Add the pages picked from a site crawl one by one; a failure does not stop
 * the others, except that the project is full. `isStopped` ends it after the
 * page being added.
 *
 * @returns {Promise<{added: Array<Object>, addedUrls: Set<string>, failures: string[],
 *   stopped: boolean}>}
 */
async function addAllUrls(api, projectId, pages, { pinned, onProgress, isStopped }) {
  const added = [];
  const addedUrls = new Set();
  const failures = [];
  const bodies = buildUrlItemRequests(pages, { pinned });
  for (const [index, body] of bodies.entries()) {
    if (isStopped()) return { added, addedUrls, failures, stopped: true };
    onProgress({ done: index, total: bodies.length });
    try {
      added.push(await api.addItem(projectId, body));
      addedUrls.add(body.ref.url);
    } catch (err) {
      const message = api.errorMessage(err);
      if (projectErrorDetails(err).code === 'QUOTA_FILES') {
        failures.push(message);
        break;
      }
      failures.push(`${body.name || body.ref.url}: ${message}`);
    }
  }
  return { added, addedUrls, failures, stopped: false };
}

/**
 * The form of every non-cloud tab: the tab's picker, the optional name, the
 * pinned flag, and the submit. A disabled tab shows why instead.
 *
 * @param {Object} props
 * @param {{id: string, enabled: boolean, reason: string|null}} props.tab
 * @param {string} props.projectId
 * @param {Object|null} props.config
 * @param {Object} props.api - See `AddProjectItemDialog`.
 * @param {boolean} props.multipleUploads
 * @param {{items?: number, weight?: number, bytes?: number}|null} props.usage - The
 *   project's usage; its `weight` is measured against `limits.maxFiles`.
 * @param {Set<string>} [props.existingUrls] - `comparableUrl` forms of the URLs
 *   the project has already.
 * @param {(item: Object) => void} props.onAdded - Called after an add, with the
 *   item added (once for several files or pages, with the last one).
 * @param {() => void} props.onClose - Closes the dialog without asking (after an add).
 * @param {() => void} [props.requestClose] - What Cancel calls: closes the dialog
 *   through its dirty guard (`ItemDialogTabLayoutProps`); defaults to `onClose`.
 * @param {(busy: boolean) => void} [props.onBusyChange] - Items are being added:
 *   the dialog must not close.
 * @param {boolean} [props.hideItemOptions=false] - Leave out the name and the pinned
 *   flag (a smart collection from iFinder stores neither: it holds document ids).
 * @param {'project'|'task'} [props.variant='project'] - See `AddProjectItemDialog`. A scheduled
 *   task's sources are read again before every run unless the user says otherwise; an uploaded
 *   file and a written text have nothing to read again, and a file keeps its own name.
 * @returns {JSX.Element}
 */
function ItemFormBody({
  tab,
  projectId,
  config,
  api,
  multipleUploads,
  usage,
  existingUrls,
  onAdded,
  onClose,
  requestClose = onClose,
  onBusyChange,
  hideItemOptions = false,
  variant = 'project'
}) {
  const { t } = useTranslation();
  const forTask = variant === 'task';
  const [draft, setDraft] = useState(() => ({ ...EMPTY_DRAFT, pinned: forTask }));
  const [files, setFiles] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  // What the imported ZIP archives did, while one of them skipped entries: the dialog
  // stays open so the user can read which and why.
  const [archiveReports, setArchiveReports] = useState([]);
  const [pages, setPages] = useState(null);
  const update = changes => setDraft(prev => ({ ...prev, ...changes }));
  // Pages picked from a site crawl: added instead of the URL in the field.
  const pickedUrls = tab.id === 'url' ? draft.selectedUrls.length : 0;
  // The pages of a large website take minutes to add: how far it is, and a way to stop.
  const [addProgress, setAddProgress] = useState(null);
  const stopAddingRef = useRef(false);
  const markSubmitting = value => {
    setSubmitting(value);
    onBusyChange?.(value);
  };

  // A new tab starts without the previous tab's error, and without pages
  // picked from a crawl, whose list the URL tab no longer shows (adjusted
  // during render).
  const [errorTab, setErrorTab] = useState(tab.id);
  if (errorTab !== tab.id) {
    setErrorTab(tab.id);
    setError(null);
    if (draft.selectedUrls.length > 0) update({ selectedUrls: [] });
  }

  // The page list is loaded once, the first time the page tab is shown.
  useEffect(() => {
    if (tab.id !== 'page' || !tab.enabled || pages !== null) return;
    api
      .fetchPages()
      .then(setPages)
      .catch(err => {
        setPages([]);
        setError(api.errorMessage(err));
      });
  }, [tab.id, tab.enabled, pages, api]);

  const submitUpload = async () => {
    const uploadError = validateUploads(files, config, usage);
    if (uploadError) return setError(validationMessage(t, uploadError, config));
    markSubmitting(true);
    setArchiveReports([]);
    const { added, uploaded, failures, archives } = await uploadProjectFiles(
      api,
      projectId,
      files,
      { name: draft.name.trim(), pinned: draft.pinned },
      t
    );
    if (added.length > 0) onAdded(added.at(-1));
    // The added files leave the selection: after a partial failure, Add
    // retries only the files that failed instead of adding the others again.
    setFiles(prev => prev.filter(file => !uploaded.includes(file)));
    markSubmitting(false);
    const withSkipped = archives.filter(archive => archive.summary.skipped.length > 0);
    setArchiveReports(withSkipped);
    if (failures.length > 0) return setError(failures.join('\n'));
    if (withSkipped.length > 0) return undefined;
    return onClose();
  };

  const submitUrls = async () => {
    const quotaError = validateItemCount(draft.selectedUrls.length, config, usage);
    if (quotaError) return setError(validationMessage(t, quotaError, config));
    markSubmitting(true);
    stopAddingRef.current = false;
    const { added, addedUrls, failures, stopped } = await addAllUrls(
      api,
      projectId,
      draft.selectedUrls,
      {
        pinned: draft.pinned,
        onProgress: setAddProgress,
        isStopped: () => stopAddingRef.current
      }
    );
    setAddProgress(null);
    if (added.length > 0) onAdded(added.at(-1));
    // As with uploads: Add retries only the pages that failed.
    setDraft(prev => ({
      ...prev,
      selectedUrls: prev.selectedUrls.filter(page => !addedUrls.has(page.url))
    }));
    markSubmitting(false);
    if (failures.length > 0) {
      const hidden = failures.length - MAX_FAILURES_SHOWN;
      return setError(
        [
          ...failures.slice(0, MAX_FAILURES_SHOWN),
          ...(hidden > 0
            ? [
                t('projects.addItem.moreFailures', {
                  count: hidden,
                  defaultValue_one: 'and {{count}} more page',
                  defaultValue_other: 'and {{count}} more pages'
                })
              ]
            : [])
        ].join('\n')
      );
    }
    if (stopped) return undefined;
    return onClose();
  };

  const submitJson = async () => {
    const { body, error: requestError } = buildItemRequest(tab.id, draft);
    if (requestError) return setError(validationMessage(t, requestError, config));
    markSubmitting(true);
    try {
      // A smart collection stores neither a name nor a pin: send the reference only.
      onAdded(
        await api.addItem(projectId, hideItemOptions ? { kind: body.kind, ref: body.ref } : body)
      );
      onClose();
    } catch (err) {
      setError(api.errorMessage(err));
    } finally {
      markSubmitting(false);
    }
    return undefined;
  };

  const handleSubmit = event => {
    event.preventDefault();
    setError(null);
    if (tab.id === 'upload') return void submitUpload();
    if (tab.id === 'url' && pickedUrls > 0) return void submitUrls();
    return void submitJson();
  };

  const renderPicker = () => {
    if (!tab.enabled) return <DisabledTabNotice reason={tab.reason} />;
    switch (tab.id) {
      case 'upload':
        return (
          <UploadPicker
            files={files}
            onFilesChange={setFiles}
            config={config}
            multiple={multipleUploads}
            acceptArchives={typeof api.importItem === 'function'}
          />
        );
      case 'text':
        return <TextPicker draft={draft} update={update} />;
      default:
        return (
          <LinkKindPicker
            kind={tab.id}
            draft={draft}
            update={update}
            api={api}
            pages={pages}
            urlProps={{
              crawlUrl: api.crawlUrl,
              existingUrls,
              remaining: remainingItemSlots(config, usage),
              maxPagesLimit: config?.limits?.maxCrawlPages,
              busy: submitting
            }}
          />
        );
    }
  };

  // Several files or pages are each named after themselves.
  const showName =
    tab.enabled && !(tab.id === 'upload' && (forTask || files.length > 1)) && pickedUrls === 0;
  const showOption = !forTask || (tab.id !== 'upload' && tab.id !== 'text');
  const texts = itemDialogTexts(t, variant);

  return (
    <form onSubmit={handleSubmit} className="flex flex-col min-h-0">
      <div className="px-6 py-4 space-y-4 overflow-y-auto">
        {renderPicker()}

        {tab.enabled && !hideItemOptions && (showName || showOption) && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
            {showName ? (
              <div className="sm:col-span-2">
                <label htmlFor="project-item-name" className={LABEL_CLASS}>
                  {t('projects.addItem.name', 'Name')}
                </label>
                <input
                  id="project-item-name"
                  type="text"
                  value={draft.name}
                  placeholder={t(
                    'projects.addItem.namePlaceholder',
                    'Optional; derived from the content when empty'
                  )}
                  onChange={e => update({ name: e.target.value })}
                  className={INPUT_CLASS}
                />
              </div>
            ) : (
              <div className="sm:col-span-2" />
            )}
            {showOption && (
              <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 pb-2">
                <input
                  type="checkbox"
                  checked={draft.pinned}
                  onChange={e => update({ pinned: e.target.checked })}
                  className="h-4 w-4 text-indigo-600 border-gray-300 rounded-sm focus:ring-indigo-500"
                />
                {texts.option}
              </label>
            )}
          </div>
        )}

        {error && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400 whitespace-pre-line">
            {error}
          </p>
        )}
        {archiveReports.length > 0 && (
          <div
            role="status"
            className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-100"
            data-testid="project-archive-report"
          >
            {archiveReports.map(report => (
              <div key={report.name}>
                <p className="text-xs font-semibold">{report.name}</p>
                <ProjectImportSummary summary={report.summary} />
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="px-6 py-4 border-t border-gray-200 dark:border-gray-700 flex flex-wrap items-center justify-end gap-2">
        {addProgress && (
          <p className="mr-auto text-sm text-fg-muted" data-testid="add-pages-progress">
            {t('projects.addItem.addingPages', 'Adding page {{number}} of {{total}}...', {
              number: addProgress.done + 1,
              total: addProgress.total
            })}
          </p>
        )}
        {/* Closing while items are being added would leave them half added. */}
        {addProgress && addProgress.total > 1 ? (
          <button
            type="button"
            onClick={() => {
              stopAddingRef.current = true;
            }}
            className={SECONDARY_BUTTON}
          >
            {t('projects.addItem.stopAdding', 'Stop adding')}
          </button>
        ) : (
          <button
            type="button"
            onClick={requestClose}
            disabled={submitting}
            className={SECONDARY_BUTTON}
          >
            {t('common.cancel', 'Cancel')}
          </button>
        )}
        <button type="submit" disabled={!tab.enabled || submitting} className={PRIMARY_BUTTON}>
          {submitting && <Icon name="arrow-path" size="sm" className="animate-spin mr-2" />}
          {pickedUrls > 0
            ? t('projects.addItem.submitPages', {
                count: pickedUrls,
                defaultValue_one: 'Add {{count}} page',
                defaultValue_other: 'Add {{count}} pages'
              })
            : t('projects.addItem.submit', 'Add')}
        </button>
      </div>
    </form>
  );
}

export default ItemFormBody;
