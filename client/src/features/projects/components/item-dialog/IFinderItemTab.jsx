// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useOptionalAuth } from '../../../../shared/contexts/authContextValue';
import IFinderBrowser from '../../../ifinder-browser/components/IFinderBrowser';
import { buildProjectDestination } from '../../../ifinder-browser/destinations/projectDestination';
import ProjectUsageBar from '../ProjectUsageBar';

/**
 * The `ifinder` tab of the add dialog (plan S6c; frontend.md 1.1): the iFinder
 * browser, adding to this project. It is its own lazy chunk, so nobody loads
 * the browser who does not open the tab.
 *
 * - The destination is the project (`buildProjectDestination`): its room, the
 *   documents it links, its members for the sharing notice, and the batch call
 *   of the caller's item API (`api.addIFinderDocuments`: E5 on the project
 *   page, E6 in the admin editor, which also sets `selectionScope`).
 * - The browser is keyed by the signed-in user: another user starts afresh
 *   (security L2), and the selection is stored per user.
 * - The usage meter is the project's own (`ProjectUsageBar` with the selection
 *   as the pending part, "14 + 12 of 50"); the tab declares `ownsUsage`.
 * - Once the add is over the dialog closes (`onClose`), after the dialog's
 *   `onAdded` (the page reloads) and `onIFinderAdded` (the page's Undo banner).
 *   A partial add left without "Done" (`leaving`) reloads and reports too, but
 *   the dialog stays open.
 * - One announcement for one add (K15): with `onIFinderAdded` the page
 *   announces the add with its banner, so the browser does not.
 *
 * @param {Object} props
 * @param {string} props.projectId
 * @param {Object|null} props.project
 * @param {Object|null} props.config
 * @param {import('../AddProjectItemDialog').ProjectItemApi} props.api
 * @param {() => void} props.onAdded
 * @param {(outcome: import('../../../ifinder-browser/review/outcome').AddOutcome, details?: {leaving?: boolean}) => void} [props.onIFinderAdded]
 * @param {() => void} props.onClose
 * @param {(tabId: string) => void} [props.onRequestTab] - "Upload files instead".
 * @param {(compact: boolean) => void} props.onCompactChange
 * @param {(dirty: boolean, details?: Object) => void} props.onDirtyChange
 * @param {(busy: boolean) => void} props.onBusyChange
 * @returns {JSX.Element}
 */
export default function IFinderItemTab({
  projectId,
  project,
  config,
  api,
  onAdded,
  onIFinderAdded,
  onClose,
  onRequestTab,
  onCompactChange,
  onDirtyChange,
  onBusyChange
}) {
  const { i18n } = useTranslation();
  const language = i18n?.language || 'en';
  const auth = useOptionalAuth();
  const userId = auth?.user?.id ?? 'anonymous';
  const addItems = api.addIFinderDocuments;
  const admin = api.selectionScope === 'adminProject';

  const destination = useMemo(
    () =>
      buildProjectDestination({
        project: project ?? { id: projectId, items: [] },
        config,
        addItems,
        admin,
        language
      }),
    [project, projectId, config, addItems, admin, language]
  );

  const renderUsage = useCallback(
    pending => <ProjectUsageBar project={project} config={config} pending={pending} />,
    [project, config]
  );

  const handleAdded = useCallback(
    (outcome, { leaving = false } = {}) => {
      onAdded?.();
      onIFinderAdded?.(outcome, { leaving });
      if (!leaving) onClose();
    },
    [onAdded, onIFinderAdded, onClose]
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="ifinder-item-tab">
      <IFinderBrowser
        key={userId}
        userId={userId}
        destination={destination}
        renderUsage={project && (config?.limits || config?.ifinder) ? renderUsage : undefined}
        onAdded={handleAdded}
        announceAdded={!onIFinderAdded}
        onBusyChange={onBusyChange}
        onRequestTab={onRequestTab}
        onDirtyChange={onDirtyChange}
        onCompactChange={onCompactChange}
      />
    </div>
  );
}
