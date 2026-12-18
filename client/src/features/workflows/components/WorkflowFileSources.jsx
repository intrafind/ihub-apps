// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import ActionMenu from '../../../shared/components/ActionMenu';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import { useOptionalAuth } from '../../../shared/contexts/authContextValue';
import { fetchIntegrationFilesProbe } from '../../../api/endpoints/integrationFiles';
import { useUsableProjects } from '../../projects/hooks/useProjects';
import { buildWorkflowInputDestination } from '../../ifinder-browser/destinations/workflowInputDestination';
import { OverlayOwner, useOverlayStack } from '../../../shared/hooks/useOverlayStack';
import ProjectFilesDialog from './ProjectFilesDialog';

// The browsers are their own chunks: nobody loads them who does not open them.
const CloudStoragePicker = lazy(() => import('../../upload/components/CloudStoragePicker'));
const IFinderDialog = lazy(() => import('../../chat/ifinder/IFinderChatAttachDialog'));

/**
 * An overlay that has no place in the overlay stack of its own (the storage
 * picker): it joins it, so Escape closes it and not the dialog below it.
 */
function StackedOverlay({ onEscape, children }) {
  const { owner } = useOverlayStack(true, onEscape);
  return <OverlayOwner owner={owner}>{children}</OverlayOwner>;
}

/** Whether iFinder hands documents to this user, asked once per page and user. */
const ifinderProbes = new Map();

function useIFinderAvailable(userId) {
  const [probe, setProbe] = useState({ userId: null, available: false });
  useEffect(() => {
    if (!userId || userId === 'anonymous') return undefined;
    let active = true;
    if (!ifinderProbes.has(userId)) {
      ifinderProbes.set(
        userId,
        fetchIntegrationFilesProbe({ integration: 'ifinder' })
          .then(answer => Boolean(answer))
          .catch(() => {
            // A failed probe is not kept: the next dialog asks again.
            ifinderProbes.delete(userId);
            return false;
          })
      );
    }
    ifinderProbes.get(userId).then(available => {
      if (active) setProbe({ userId, available });
    });
    return () => {
      active = false;
    };
  }, [userId]);
  return probe.userId === userId && probe.available;
}

/** Forget the iFinder probes (tests). */
export function resetWorkflowFileSourceProbesForTests() {
  ifinderProbes.clear();
}

/**
 * Where a workflow's input can take files and searches from, for this user:
 * the connected storages their groups grant, the projects they may use, and
 * iFinder when it hands documents to them.
 *
 * @returns {{cloudProviders: Object[], projects: boolean, ifinder: boolean, userId: string}}
 */
export function useWorkflowFileSources() {
  const { platformConfig } = usePlatformConfig() || {};
  const auth = useOptionalAuth();
  const userId = auth?.user?.id ?? 'anonymous';
  const signedIn = userId !== 'anonymous';
  const { available: projectsAvailable } = useUsableProjects();
  const ifinder = useIFinderAvailable(signedIn ? userId : null);
  const cloudProviders = useMemo(
    () =>
      (platformConfig?.cloudStorage?.providers || []).filter(
        provider => provider && provider.enabled !== false
      ),
    [platformConfig]
  );
  return {
    cloudProviders: signedIn ? cloudProviders : [],
    projects: signedIn && Boolean(projectsAvailable),
    ifinder: signedIn && ifinder,
    userId
  };
}

/** The icon of a file input's entry, by where it came from. */
export function entryIcon(entry) {
  switch (entry?.source?.kind) {
    case 'project':
      return 'folder';
    case 'project-item':
      return 'document-text';
    case 'ifinder-document':
      return 'magnifying-glass';
    default:
      return 'paper-clip';
  }
}

/** The name a file input shows for an entry: a file's name, a reference's name. */
export function entryName(entry) {
  return entry?.fileName || entry?.name || entry?.source?.ref?.documentId || '';
}

/** Whether an entry is a reference the run reads, not a file read in the browser. */
export function isReferenceEntry(entry) {
  return typeof entry?.source === 'object' && entry.source !== null && Boolean(entry.source.kind);
}

/**
 * A key that tells entries apart: the reference, or a file's name and size.
 * An uploaded file carries `source: 'local'`, which is no reference.
 */
export function entryKey(entry) {
  if (isReferenceEntry(entry)) return `${entry.source.kind}:${JSON.stringify(entry.source.ref)}`;
  return `file:${entryName(entry)}:${entry?.fileSize ?? entry?.size ?? ''}`;
}

/** Whether two entries stand for the same file or reference. */
export function sameEntry(a, b) {
  return entryKey(a) === entryKey(b);
}

/**
 * "Add files" of a file input: upload from the computer, a connected storage,
 * a project or iFinder. One button for upload alone; a menu when there is more.
 *
 * @param {Object} props
 * @param {string} props.inputName
 * @param {string} props.label - The input's label, for the dialogs.
 * @param {string} [props.workflowId]
 * @param {boolean} props.multiple
 * @param {boolean} [props.disabled]
 * @param {Object[]} props.entries - What the input holds.
 * @param {() => void} props.onUpload - Opens the file dialog of the uploader.
 * @param {(entries: Object[]) => void} props.onAdd - Adds files or references.
 * @param {Object} [props.uploadConfig] - The uploader's config, for the storage picker.
 * @param {boolean} [props.references=true] - Offer project and iFinder references: only a
 *   workflow of steps reads them when it starts; an older workflow gets files only.
 * @returns {JSX.Element}
 */
export function AddFilesButton({
  inputName,
  label,
  workflowId,
  multiple,
  disabled = false,
  entries,
  onUpload,
  onAdd,
  uploadConfig,
  references = true
}) {
  const { t } = useTranslation();
  const offered = useWorkflowFileSources();
  const sources = references ? offered : { ...offered, projects: false, ifinder: false };
  const [open, setOpen] = useState(null);

  const ifinderDestination = useMemo(
    () =>
      sources.ifinder
        ? {
            ...buildWorkflowInputDestination({
              inputName,
              workflowId,
              name: label,
              onEntries: onAdd,
              existingDocumentIds: entries
                .filter(entry => entry?.source?.kind === 'ifinder-document')
                .map(entry => entry.source.ref.documentId)
            }),
            // A file input takes documents; a search is an input of its own.
            modes: ['documents'],
            saveSearch: undefined
          }
        : null,
    [sources.ifinder, inputName, workflowId, label, onAdd, entries]
  );

  const chooseText = multiple
    ? t('workflows.startModal.chooseFiles', 'Choose files')
    : t('workflows.startModal.chooseFile', 'Choose a file');
  const buttonClass =
    'self-start inline-flex items-center gap-2 px-3 py-2 text-sm font-medium border border-button-secondary-border rounded-lg bg-button-secondary hover:bg-button-secondary-hover text-button-secondary-fg focus:outline-hidden focus:ring-2 focus:ring-focus disabled:opacity-50';

  const items = [
    {
      id: 'upload',
      label: t('workflows.fileSources.upload', 'Upload from this device'),
      icon: 'upload',
      onSelect: onUpload
    },
    ...sources.cloudProviders.map(provider => ({
      id: `cloud-${provider.id}`,
      label: t('workflows.fileSources.cloud', 'From {{name}}', {
        name: provider.displayName || provider.name || provider.type
      }),
      icon: 'cloud',
      onSelect: () => setOpen({ kind: 'cloud', provider })
    })),
    ...(sources.projects
      ? [
          {
            id: 'project',
            label: t('workflows.fileSources.fromProject', 'From a project…'),
            icon: 'folder',
            onSelect: () => setOpen({ kind: 'project' })
          }
        ]
      : []),
    ...(ifinderDestination
      ? [
          {
            id: 'ifinder',
            label: t('workflows.fileSources.fromIFinder', 'From iFinder…'),
            icon: 'magnifying-glass',
            onSelect: () => setOpen({ kind: 'ifinder' })
          }
        ]
      : [])
  ];

  return (
    <>
      {items.length === 1 ? (
        <button
          type="button"
          id={`workflow-input-${inputName}`}
          onClick={onUpload}
          disabled={disabled}
          className={buttonClass}
        >
          <Icon name="paper-clip" className="w-4 h-4" aria-hidden="true" />
          {chooseText}
        </button>
      ) : disabled ? (
        <button type="button" disabled className={buttonClass}>
          <Icon name="paper-clip" className="w-4 h-4" aria-hidden="true" />
          {t('workflows.fileSources.add', 'Add files')}
        </button>
      ) : (
        <ActionMenu
          label={t('workflows.fileSources.add', 'Add files')}
          items={items}
          align="start"
          testId={`workflow-add-files-${inputName}`}
          buttonClassName={buttonClass}
          buttonProps={{ id: `workflow-input-${inputName}` }}
          buttonContent={
            <>
              <Icon name="paper-clip" className="w-4 h-4" aria-hidden="true" />
              {t('workflows.fileSources.add', 'Add files')}
              <Icon name="chevron-down" className="w-4 h-4" aria-hidden="true" />
            </>
          }
        />
      )}

      <Suspense fallback={null}>
        {open?.kind === 'cloud' && (
          <StackedOverlay onEscape={() => setOpen(null)}>
            <CloudStoragePicker
              providers={sources.cloudProviders}
              preSelectedProvider={open.provider}
              uploadConfig={uploadConfig}
              onClose={() => setOpen(null)}
              onFileSelect={files => {
                onAdd(Array.isArray(files) ? files : [files]);
                setOpen(null);
              }}
            />
          </StackedOverlay>
        )}
        {open?.kind === 'ifinder' && ifinderDestination && (
          <IFinderDialog
            isOpen
            onClose={() => setOpen(null)}
            destination={ifinderDestination}
            userId={sources.userId}
            title={t(
              'workflows.fileSources.ifinderTitle',
              'Documents from iFinder for “{{name}}”',
              {
                name: label
              }
            )}
          />
        )}
      </Suspense>
      {open?.kind === 'project' && (
        <ProjectFilesDialog isOpen onClose={() => setOpen(null)} onAdd={onAdd} />
      )}
    </>
  );
}

/**
 * The field of an input of type `search`: "Pick a search" opens the iFinder
 * browser in search mode; the search shows as a chip with Change and Remove.
 * The run goes through every document it finds (Find documents).
 *
 * @param {Object} props
 * @param {{name: string, label: string}} props.variable
 * @param {string} [props.workflowId]
 * @param {Object|null} props.value - `{query, searchProfile?, filters?, sort?, name?}`
 * @param {(name: string, value: Object|undefined) => void} props.onChange
 * @param {boolean} [props.disabled]
 * @param {string} props.label
 * @returns {JSX.Element}
 */
export function SearchField({ variable, workflowId, value, onChange, disabled = false, label }) {
  const { t } = useTranslation();
  const sources = useWorkflowFileSources();
  const [open, setOpen] = useState(false);

  const destination = useMemo(
    () =>
      sources.ifinder
        ? {
            ...buildWorkflowInputDestination({
              inputName: variable.name,
              workflowId,
              name: label,
              onEntries: entries => {
                const ref = entries[0]?.source?.ref;
                if (!ref) return;
                onChange(variable.name, { ...ref, name: entries[0].name });
              }
            }),
            // A search input takes a search; documents go into a file input.
            modes: ['search'],
            add: undefined
          }
        : null,
    [sources.ifinder, variable.name, workflowId, label, onChange]
  );

  const filters = Array.isArray(value?.filters) ? value.filters.length : 0;
  const summary = value
    ? value.name ||
      value.query ||
      t('workflows.searchInput.allDocuments', 'All documents of the search profile')
    : '';

  return (
    <div className="flex flex-col gap-2" data-testid={`workflow-search-${variable.name}`}>
      {value ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface-inset px-3 py-1.5 text-sm">
          <Icon name="magnifying-glass" className="w-4 h-4 text-fg-muted" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-fg-secondary-strong">{summary}</span>
          {(filters > 0 || value.searchProfile) && (
            <span className="text-xs text-fg-muted">
              {[
                value.searchProfile,
                filters > 0
                  ? t('workflows.searchInput.filters', '{{count}} filters', { count: filters })
                  : null
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          )}
          <button
            type="button"
            onClick={() => onChange(variable.name, undefined)}
            disabled={disabled}
            aria-label={t('workflows.searchInput.remove', 'Remove the search {{name}}', {
              name: summary
            })}
            className="text-fg-muted hover:text-danger rounded-sm focus:outline-hidden focus:ring-2 focus:ring-focus"
          >
            <Icon name="x" className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {destination ? (
        <button
          type="button"
          id={`workflow-input-${variable.name}`}
          onClick={() => setOpen(true)}
          disabled={disabled}
          className="self-start inline-flex items-center gap-2 px-3 py-2 text-sm font-medium border border-button-secondary-border rounded-lg bg-button-secondary hover:bg-button-secondary-hover text-button-secondary-fg focus:outline-hidden focus:ring-2 focus:ring-focus disabled:opacity-50"
        >
          <Icon name="magnifying-glass" className="w-4 h-4" aria-hidden="true" />
          {value
            ? t('workflows.searchInput.change', 'Change the search')
            : t('workflows.searchInput.pick', 'Pick a search in iFinder')}
        </button>
      ) : (
        <p className="text-sm text-fg-muted">
          {t(
            'workflows.searchInput.unavailable',
            'iFinder is not available to you, so no search can be picked.'
          )}
        </p>
      )}
      <p className="text-xs text-fg-muted">
        {t(
          'workflows.searchInput.hint',
          'The workflow goes through every document this search finds, with your rights.'
        )}
      </p>
      <Suspense fallback={null}>
        {open && destination && (
          <IFinderDialog
            isOpen
            onClose={() => setOpen(false)}
            destination={destination}
            userId={sources.userId}
            title={t('workflows.searchInput.title', 'Pick a search for “{{name}}”', {
              name: label
            })}
          />
        )}
      </Suspense>
    </div>
  );
}
