// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Suspense, lazy, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../../../shared/components/Modal';
import Icon from '../../../shared/components/Icon';
import {
  CLOUD_ITEM_KINDS,
  PROJECT_ITEM_KIND,
  SAVED_SEARCH_KIND,
  buildItemDialogTabs,
  kindIcon,
  localizedText,
  projectUrls,
  visibleItemDialogTabs
} from '../utils/projectItems';
import {
  itemDialogFillsHeight,
  itemDialogHeaderClassName,
  itemDialogModalSizing,
  itemDialogTabOwnsUsage,
  nextItemDialogTab
} from '../utils/itemDialogLayout';
import useItemDialogTabLayout from '../hooks/useItemDialogTabLayout';
import ItemFormBody from './item-dialog/ItemFormBody';
import ProjectLinkTab from './item-dialog/ProjectLinkTab';
import ProjectUsageBar from './ProjectUsageBar';
import { itemDialogTexts } from './item-dialog/dialogTexts';

// The cloud tab pulls in the cloud file browsers; load it only when a cloud
// tab is opened (the admin editor never offers one).
const CloudItemTab = lazy(() => import('./item-dialog/CloudItemTab'));
// The iFinder browser is a chunk of its own (≤ 45 KB gzip): loaded when its tab opens.
const IFinderItemTab = lazy(() => import('./item-dialog/IFinderItemTab'));

/** Id of the iFinder browser's tab (`ITEM_DIALOG_TABS`). */
const IFINDER_TAB_ID = 'ifinder';

/** The kinds whose tabs "Edit search" offers: the iFinder browser's. */
const EDIT_SEARCH_KINDS = Object.freeze(['ifinder-document']);

/** Id of the heading that names the dialog. */
const TITLE_ID = 'add-project-item-title';
/** Id of the one tab panel: the selected tab controls it and labels it. */
const TABPANEL_ID = 'add-project-item-tabpanel';

/**
 * The id of a kind tab's button (the tab panel's `aria-labelledby`).
 *
 * @param {string} tabId
 * @returns {string}
 */
const tabButtonId = tabId => `add-project-item-tab-${tabId}`;

/** Focus ring of the kind tabs, as `Tabs` draws it (WCAG 2.4.7). */
const TAB_FOCUS_RING =
  'focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface';

/** The title's text colour, as on main: the Modal's panel keeps its fixed white / gray-800. */
const TITLE_TEXT = 'text-gray-900 dark:text-gray-100';
/** Secondary text on the dialog's fixed surface (Modal: white, gray-800). */
const SECONDARY_TEXT = 'text-gray-600 dark:text-gray-400';
/** A tab's loading line on the dialog's fixed surface. */
const LOADING_CLASS = 'px-6 py-4 text-sm text-gray-500 dark:text-gray-400';

/**
 * The dialog's close button (✕). In the DOM it follows the title and comes
 * before the kind tabs, so Tab goes from the selected tab straight into the
 * tab panel (WAI-ARIA tabs pattern), and it keeps its place when the header
 * collapses (`compact`), so focus on it survives the collapse. Expanded it
 * sits in the panel's top right corner, beside the title (which keeps room
 * for it); collapsed it is shown at the end of the row (`order-last`), after
 * the tabs.
 *
 * @param {boolean} compact - The header is one 44 px row.
 * @param {boolean} alone - No tab list in the row: the button takes the free space on its left.
 * @returns {string}
 */
function closeButtonClassName(compact, alone) {
  const place = compact
    ? `order-last shrink-0 ${alone ? 'ml-auto' : ''}`
    : 'absolute top-4 right-4';
  return `${place} inline-flex items-center justify-center rounded-md p-1.5 ${SECONDARY_TEXT} hover:bg-subtle ${TAB_FOCUS_RING} pointer-coarse:min-h-11 pointer-coarse:min-w-11`;
}

/**
 * @typedef {Object} ProjectItemApi
 * @property {(projectId: string, body: Object) => Promise<Object>} addItem - JSON item.
 * @property {(projectId: string, upload: {file: File, name?: string, pinned?: boolean})
 *   => Promise<Object>} uploadItem - Multipart upload.
 * @property {() => Promise<Array<Object>>} fetchPages - iHub pages.
 * @property {(projectId: string, items: Object[], options?: {signal?: AbortSignal})
 *   => Promise<Object>} [addIFinderDocuments] - The iFinder browser's batch add: E5
 *   (`addProjectItems`) on the project page, E6 (`addAdminProjectItems`) in the admin editor.
 * @property {'project'|'adminProject'} [selectionScope='project'] - Where the iFinder
 *   browser stores its selection: the admin editor keeps it apart from the project page.
 * @property {(url: string) => Promise<{ok: boolean, error?: string}>} checkUrl
 * @property {(url: string) => Promise<Object>} [previewUrl] - The text a URL would
 *   give the model (`POST …/pickers/url/_preview`).
 * @property {(url: string, options: Object, request?: {signal?: AbortSignal}) => Promise<Object>} [crawlUrl] - The
 *   pages of a website below a URL (`POST …/pickers/url/_crawl`).
 * @property {() => Promise<Array<Object>>} [fetchCloudProviders] - Cloud connections.
 * @property {() => Promise<Array<Object>>} [fetchLinkSources] - Projects whose
 *   documents can be linked (`projectLinks`).
 * @property {(projectId: string) => Promise<Object>} [fetchLinkSource] - One of
 *   them with its documents.
 * @property {(error: Error) => string} errorMessage
 * @property {(projectId: string, item: Object, options: {pinned: boolean}) => Object} [linkedItemBody] -
 *   The request that adds a document of a project; a link to it by default.
 * @property {(item: Object) => boolean} [canLinkItem] - Whether a document of a project can be
 *   added at all; the others are not listed.
 * @property {Object} [wholeProject] - Offers whole projects in the project tab
 *   (see `ProjectLinkTab`).
 * @property {Object} [iFinderDestination] - Where the iFinder browser adds to; the project by
 *   default.
 */

/**
 * Props every tab component of the dialog receives besides its own, so that a
 * tab can shape the dialog around it and close it the way the dialog does.
 * Tabs that never collapse the header and hold nothing worth a discard
 * question ignore the layout callbacks (all tabs today; the iFinder browser
 * is the first to use them).
 *
 * @typedef {Object} ItemDialogTabLayoutProps
 * @property {(compact: boolean) => void} onCompactChange - `true` collapses the
 *   title and the kind tabs to one 44 px row; `false` restores them. The usage
 *   bar is not part of it: a tab that shows the usage itself declares
 *   `ownsUsage` (see `itemDialogTabOwnsUsage`).
 * @property {(isDirty: boolean, details?: {title?: string, message?: string}) => void} onDirtyChange -
 *   `true` while the tab holds input that closing the dialog would lose: Escape
 *   and `requestClose` then ask first and a backdrop click does nothing
 *   (`Modal` `isDirty`). `title` names that input in the question ("What you
 *   entered in "{title}" will be lost."); `message` replaces the question's
 *   sentence altogether ("Discard 12 selected documents?"). A tab reports
 *   `false` once the input is saved or cleared.
 * @property {(busy: boolean) => void} onBusyChange - `true` while the tab is
 *   adding items: Escape, the backdrop and `requestClose` do not close the
 *   dialog then, and no discard question is asked.
 * @property {() => void} requestClose - What a tab's Cancel button calls:
 *   closes the dialog, after the discard question when the tab reported
 *   unsaved input, and not at all while the tab is busy. (`onClose` closes
 *   without asking: a tab calls it after a successful add.)
 */

/**
 * Dialog that adds items to a project, with one tab per item kind (#1036,
 * spec 1 §4.1): file upload (multipart), pasted text, web page (URL, with a
 * preview of its text and a crawl that adds several pages of a site), iHub
 * page, the iFinder browser (S6c), and — where `cloud` is set — the cloud
 * kinds (OneDrive / SharePoint, Google Drive, Nextcloud) through the cloud
 * file browsers. The admin project editor and the user project page share
 * it, each with its own API (`api`).
 *
 * The header holds the title, the usage bar, the kind tabs and a close button
 * (✕, "Close") that calls the Modal's `requestClose`: the discard question of
 * a tab with unsaved input and the busy rule (`closeUnlessBusy`) apply as for
 * Escape and a tab's Cancel. With a single tab (Edit search, a smart
 * collection) there is no tab list: one tab is nothing to choose, and a lone
 * pill would read as a button. The content then sits in a plain region, and
 * focus starts on the first control of the dialog (the ✕ while the tab loads).
 * "Edit search" puts one line of help under the header.
 *
 * The kind tabs follow the WAI-ARIA tabs pattern (as `Tabs`): only the
 * selected tab is in the Tab order and has focus when the dialog opens;
 * ←/→ select and focus the previous / next tab (wrapping), Home / End the
 * first / last one. Disabled tabs are stops too (`aria-disabled`): their panel
 * says why the kind cannot be used, and the panel takes focus itself while it
 * holds nothing else to focus. The content sits in one `tabpanel` labelled by
 * the selected tab. While a tab adds items (`busy`) the other tabs are
 * `aria-disabled` and cannot be selected: switching would unmount the tab and
 * abort a request the server may already have carried out.
 *
 * A tab with `wide: true` (from `buildItemDialogTabs`) turns the dialog into
 * the wide sheet (`itemDialogModalSizing`: 1152 px, 88 vh, full screen below
 * 640 px); a tab with `ownsUsage: true` shows the project's usage itself, so
 * the dialog leaves out its own usage bar. Every tab receives
 * {@link ItemDialogTabLayoutProps} to collapse the header, to report unsaved
 * input and work in progress, and to close the dialog through the dirty guard.
 *
 * Mount it only while it is open (`{open && <AddProjectItemDialog … />}`):
 * every opening then starts from a clean draft. Pass a stable `api` object
 * (a module constant).
 *
 * @param {Object} props
 * @param {boolean} props.isOpen
 * @param {() => void} props.onClose
 * @param {string} props.projectId
 * @param {Array<{id: string, name: Object, enabled?: boolean}>} props.kinds
 * @param {Object|null} props.config - `_config` (upload accept list, limits).
 * @param {(item: Object) => void} props.onAdded - Called after items were added
 *   (the upload and URL tabs call it once for several files or pages).
 * @param {(outcome: Object) => void} [props.onIFinderAdded] - The iFinder browser added
 *   documents (`outcome.items`: what Undo removes); called before the dialog closes.
 * @param {ProjectItemApi} props.api
 * @param {boolean} [props.cloud=false] - Offer the cloud kinds.
 * @param {boolean} [props.projectLinks=false] - Offer linking documents of
 *   other projects.
 * @param {boolean} [props.hideUnavailable=false] - Hide the tabs of kinds this
 *   installation does not offer instead of showing them disabled.
 * @param {boolean} [props.multipleUploads=false] - Allow several files at once.
 * @param {Object|null} [props.project] - The project, for the quota bar, the
 *   item quota and the pages it has already.
 * @param {string[]|null} [props.allowedKinds] - Offer only the tabs of these item
 *   kinds (a smart collection from iFinder takes `ifinder-document` and nothing
 *   else), without the name and pinned options. A tab list that ends up empty
 *   stays empty: the dialog says there is nothing to add.
 * @param {{item: Object, save: (changes: Object) => Promise<Object|undefined>}|null} [props.editSearch] -
 *   "Edit search" of a saved iFinder search (S7): the dialog shows only the iFinder
 *   browser, opened with the search's profile, query, filters and order, and its search
 *   review saves into this item through `save` (the caller's `PATCH`).
 * @param {'project'|'task'} [props.variant='project'] - What the dialog adds to: its texts and
 *   its one option follow (`item-dialog/dialogTexts.js`). A scheduled task (`'task'`) has no usage
 *   bar and keeps no saved searches; `project` then only holds the sources it has (`items`).
 * @param {string[]|null} [props.allowedTabs] - Offer only the tabs with these ids (stable).
 * @param {string[]|null} [props.hiddenTabs] - Leave out the tabs with these ids (stable).
 * @param {string|null} [props.initialTab=null] - Id of the tab to open on (e.g.
 *   `'url'`); that tab is selected and has focus. The choice is read once, at
 *   mount, and kept: when the kinds are still loading and the tab is not
 *   offered yet, the dialog shows the first usable tab meanwhile and switches
 *   to `initialTab` as soon as it appears among the tabs (until the user picks
 *   another tab). An id that never appears leaves the first usable tab open.
 * @returns {JSX.Element|null}
 */
function AddProjectItemDialog({
  isOpen,
  onClose,
  projectId,
  kinds,
  config,
  onAdded,
  api,
  cloud = false,
  projectLinks = false,
  hideUnavailable = false,
  multipleUploads = false,
  project = null,
  allowedKinds = null,
  initialTab = null,
  onIFinderAdded,
  editSearch = null,
  variant = 'project',
  allowedTabs = null,
  hiddenTabs = null
}) {
  const { t, i18n } = useTranslation();
  const language = i18n?.language || 'en';
  // Editing a saved search offers the iFinder browser only.
  const onlyKinds = editSearch ? EDIT_SEARCH_KINDS : allowedKinds;
  const forTask = variant === 'task';
  const texts = itemDialogTexts(t, variant);
  const tabs = useMemo(() => {
    const all = buildItemDialogTabs(kinds, config, { cloud, projectLinks }).filter(
      candidate =>
        (!allowedTabs || allowedTabs.includes(candidate.id)) && !hiddenTabs?.includes(candidate.id)
    );
    if (onlyKinds) {
      return visibleItemDialogTabs(all).filter(candidate => onlyKinds.includes(candidate.kind));
    }
    const shown = hideUnavailable ? visibleItemDialogTabs(all) : all;
    return shown.length > 0 ? shown : all;
  }, [kinds, config, cloud, projectLinks, hideUnavailable, onlyKinds, allowedTabs, hiddenTabs]);
  // "Keep this search" is offered where the project takes saved searches; a
  // smart collection holds documents only.
  const keepSearches =
    !forTask &&
    !allowedKinds &&
    (kinds || []).some(kind => kind?.id === SAVED_SEARCH_KIND && kind.enabled !== false);
  const existingUrls = useMemo(() => projectUrls(project), [project]);
  // While a form adds items, Escape, the backdrop and Cancel do not close the
  // dialog, and no discard question is asked.
  const [busy, setBusy] = useState(false);
  const closeUnlessBusy = () => {
    if (!busy) onClose();
  };
  const firstEnabled = tabs.find(tab => tab.enabled)?.id || tabs[0]?.id;
  // `null` until a tab is picked: follows the first usable one, which may
  // change while the kinds are still loading. `initialTab` counts as picked;
  // while it is not (yet) among the tabs, the first usable one shows.
  const [chosenTab, setChosenTab] = useState(editSearch ? IFINDER_TAB_ID : initialTab);
  /** Select a tab, unless an add runs: the busy tab stays (its request must settle). */
  const selectTab = tabId => {
    if (!busy) setChosenTab(tabId);
  };
  const tab =
    tabs.find(candidate => candidate.id === (chosenTab ?? firstEnabled)) ||
    tabs.find(candidate => candidate.id === firstEnabled) ||
    tabs[0];
  const isCloudTab = Boolean(tab) && CLOUD_ITEM_KINDS.includes(tab.kind) && tab.enabled;
  const isLinkTab = Boolean(tab) && tab.kind === PROJECT_ITEM_KIND && tab.enabled;
  const isIFinderTab = Boolean(tab) && tab.id === IFINDER_TAB_ID && tab.enabled;
  /** "Upload files instead" of the iFinder browser: only when the upload tab is usable. */
  const uploadUsable = tabs.some(candidate => candidate.id === 'upload' && candidate.enabled);

  const layout = useItemDialogTabLayout(tab?.id);
  const showUsage =
    !forTask &&
    Boolean(project && (config?.limits || allowedKinds)) &&
    !itemDialogTabOwnsUsage(tab);
  // A disabled tab (its notice) and the "nothing to add" text hold nothing to
  // focus: the panel itself is then a Tab stop, so the text can be reached.
  const panelIsTabStop = !tab?.enabled;
  // One tab is nothing to choose: no tab list, and the content is no tab panel.
  const showTablist = tabs.length > 1;
  const editingSearch = isIFinderTab && Boolean(editSearch);

  // The tab list, to find a tab button by its `data-tab-id`; the selected
  // tab's button, which the Modal focuses when it opens.
  const tablistRef = useRef(null);
  const selectedTabRef = useRef(null);

  /**
   * ←/→/Home/End on a kind tab select the target tab and move focus to it.
   * The walk starts from the tab the key was pressed on. Keys with a modifier
   * are left to the browser (Alt+← is "back").
   *
   * @param {React.KeyboardEvent<HTMLButtonElement>} event
   */
  const handleTabKeyDown = event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const nextId = nextItemDialogTab(tabs, event.currentTarget.dataset.tabId, event.key);
    if (nextId === null) return;
    event.preventDefault();
    if (busy) return;
    setChosenTab(nextId);
    const buttons = tablistRef.current?.querySelectorAll('[role="tab"]') || [];
    Array.from(buttons)
      .find(button => button.dataset.tabId === nextId)
      ?.focus();
  };

  const tabLabel = candidate => {
    if (candidate.id === 'upload') return t('projects.addItem.tabs.upload', 'Upload');
    if (candidate.id === 'text') return t('projects.addItem.tabs.text', 'Text');
    if (candidate.id === IFINDER_TAB_ID) return t('projects.addItem.tabs.ifinder', 'iFinder');
    if (candidate.kind === PROJECT_ITEM_KIND && texts.projectTab) return texts.projectTab;
    const entry = (kinds || []).find(kind => kind.id === candidate.kind);
    return entry ? localizedText(entry.name, language) || candidate.id : candidate.id;
  };

  /**
   * The content of the tab panel for the selected tab.
   *
   * @param {ItemDialogTabLayoutProps} layoutProps
   * @returns {JSX.Element}
   */
  const renderTabContent = layoutProps => {
    if (!tab) {
      return (
        <p className={`px-6 py-4 text-sm ${SECONDARY_TEXT}`}>
          {t('projects.addItem.nothingToAdd', 'This kind of item is not available here.')}
        </p>
      );
    }
    if (isIFinderTab) {
      return (
        <Suspense fallback={<p className={LOADING_CLASS}>{t('common.loading', 'Loading...')}</p>}>
          <IFinderItemTab
            projectId={projectId}
            project={project}
            config={config}
            api={api}
            onAdded={onAdded}
            onIFinderAdded={onIFinderAdded}
            onClose={onClose}
            onRequestTab={uploadUsable && !editSearch ? selectTab : undefined}
            keepSearches={keepSearches}
            editSearch={editSearch}
            {...layoutProps}
          />
        </Suspense>
      );
    }
    if (isLinkTab) {
      return (
        <ProjectLinkTab
          projectId={projectId}
          project={project}
          api={api}
          onAdded={onAdded}
          onClose={onClose}
          variant={variant}
          {...layoutProps}
        />
      );
    }
    if (isCloudTab) {
      return (
        <Suspense fallback={<p className={LOADING_CLASS}>{t('common.loading', 'Loading...')}</p>}>
          <CloudItemTab
            key={tab.id}
            kind={tab.kind}
            kindEntry={(kinds || []).find(kind => kind.id === tab.kind)}
            projectId={projectId}
            api={api}
            config={config}
            onAdded={onAdded}
            onClose={onClose}
            variant={variant}
            {...layoutProps}
          />
        </Suspense>
      );
    }
    return (
      <ItemFormBody
        tab={tab}
        projectId={projectId}
        config={config}
        api={api}
        multipleUploads={multipleUploads}
        usage={project?.usage || null}
        existingUrls={existingUrls}
        onAdded={onAdded}
        onClose={onClose}
        hideItemOptions={Boolean(allowedKinds)}
        variant={variant}
        {...layoutProps}
      />
    );
  };

  let dialogTitle = texts.title;
  if (isIFinderTab && editSearch) {
    // "Edit search in Contracts": the browser saves into the saved search.
    dialogTitle = (
      <>
        {t('projects.addItem.titleEditSearch', 'Edit search')}{' '}
        <span className={`font-normal ${SECONDARY_TEXT}`}>
          {t('projects.addItem.inProject', 'in {{name}}', {
            name: localizedText(project?.name, language) || projectId
          })}
        </span>
      </>
    );
  } else if (isIFinderTab && !forTask) {
    // "Add documents to Contracts" (FQ-5): the browser adds to this project only.
    dialogTitle = (
      <>
        {t('projects.addItem.titleDocuments', 'Add documents')}{' '}
        <span className={`font-normal ${SECONDARY_TEXT}`}>
          {t('projects.addItem.toProject', 'to {{name}}', {
            name: localizedText(project?.name, language) || projectId
          })}
        </span>
      </>
    );
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={closeUnlessBusy}
      {...itemDialogModalSizing(tab)}
      labelledBy={TITLE_ID}
      initialFocusRef={showTablist ? selectedTabRef : undefined}
      isDirty={layout.isDirty && !busy}
      dirtyTitle={layout.dirtyTitle}
      dirtyMessage={layout.dirtyMessage}
    >
      {({ requestClose }) => (
        <>
          <div
            className={itemDialogHeaderClassName(layout.compact)}
            data-testid="add-item-header"
            data-compact={layout.compact ? 'true' : 'false'}
          >
            {/* Expanded, the title keeps clear of the ✕ in the corner. */}
            <div className={layout.compact ? 'min-w-0 shrink' : 'pr-10'}>
              <h3
                id={TITLE_ID}
                className={
                  layout.compact
                    ? `min-w-0 shrink truncate text-base font-medium ${TITLE_TEXT}`
                    : `text-lg font-medium ${TITLE_TEXT}`
                }
              >
                {dialogTitle}
              </h3>
            </div>
            <button
              type="button"
              onClick={requestClose}
              aria-label={t('common.close', 'Close')}
              className={closeButtonClassName(layout.compact, !showTablist)}
              data-testid="add-item-close"
            >
              <Icon name="x-mark" size="sm" aria-hidden="true" />
            </button>
            {showUsage && !layout.compact && (
              <ProjectUsageBar project={project} config={config} className="mt-3" />
            )}
            {showTablist && (
              <div
                ref={tablistRef}
                role="tablist"
                aria-label={t('projects.addItem.kinds', 'Item kinds')}
                className={
                  layout.compact
                    ? 'ml-auto flex min-w-0 flex-nowrap gap-1 overflow-x-auto'
                    : 'mt-3 flex flex-wrap gap-1'
                }
              >
                {tabs.map(candidate => {
                  const selected = candidate.id === tab?.id;
                  const unusable = !candidate.enabled || (busy && !selected);
                  return (
                    <button
                      key={candidate.id}
                      ref={selected ? selectedTabRef : undefined}
                      id={tabButtonId(candidate.id)}
                      data-tab-id={candidate.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      aria-controls={selected ? TABPANEL_ID : undefined}
                      aria-disabled={unusable || undefined}
                      tabIndex={selected ? 0 : -1}
                      onClick={() => selectTab(candidate.id)}
                      onKeyDown={handleTabKeyDown}
                      className={`inline-flex items-center gap-1.5 rounded-md ${TAB_FOCUS_RING} ${
                        layout.compact ? 'shrink-0 px-2 py-1 text-xs' : 'px-3 py-1.5 text-sm'
                      } ${
                        selected
                          ? 'bg-indigo-600 text-white'
                          : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
                      } ${unusable ? 'opacity-50' : ''}`}
                    >
                      <Icon name={kindIcon(candidate.id)} size="xs" />
                      {tabLabel(candidate)}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Compact, the header row holds only the title, the tabs and the ✕;
              the usage bar (unless the tab shows its own) sits right under it. */}
          {showUsage && layout.compact && (
            <div
              className="px-4 py-2 border-b border-gray-200 dark:border-gray-700"
              data-testid="add-item-compact-usage"
            >
              <ProjectUsageBar project={project} config={config} />
            </div>
          )}

          {/* Edit search: what to do, in one line under the (collapsed) title. */}
          {editingSearch && (
            <p
              className={`px-4 py-2 text-sm border-b border-line ${SECONDARY_TEXT}`}
              data-testid="add-item-edit-search-hint"
            >
              {t('projects.addItem.editSearchHint')}
            </p>
          )}

          <div
            role={showTablist ? 'tabpanel' : undefined}
            id={TABPANEL_ID}
            aria-labelledby={showTablist ? (tab ? tabButtonId(tab.id) : TITLE_ID) : undefined}
            tabIndex={panelIsTabStop ? 0 : undefined}
            className={`flex flex-col min-h-0 ${itemDialogFillsHeight(tab) ? 'flex-1' : ''} ${
              panelIsTabStop
                ? 'focus:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus'
                : ''
            }`}
          >
            {renderTabContent({
              onCompactChange: layout.onCompactChange,
              onDirtyChange: layout.onDirtyChange,
              onBusyChange: setBusy,
              requestClose
            })}
          </div>
        </>
      )}
    </Modal>
  );
}

export default AddProjectItemDialog;
