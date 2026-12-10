// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchScheduledTaskAppTools } from '../../../api';
import TaskToolChips, { toolSummaryText } from './TaskToolChips';
import {
  initialToolSelection,
  normalizeToolOptions,
  summarizeSelection,
  toolsNoLongerOffered
} from '../utils/taskTools';

/**
 * What a saved task may use, on its page: a summary line ("Web search on ·
 * 5 integrations on · 1 asks for approval") and a chip per integration that
 * is on. A task saved before tasks kept their own selection shows what it
 * runs with, the app's defaults, and says so. Tools the task still lists but
 * the app no longer offers are struck through.
 *
 * Loads the app's tool options (the same endpoint the task form uses), and
 * again when the page becomes visible again (after connecting an integration
 * in another tab). While they load, or when they cannot be loaded, shows the
 * saved tool ids.
 *
 * @param {Object} props
 * @param {{appId: string, enabledTools: string[]|null, websearchEnabled: boolean|null}} props.task
 * @returns {JSX.Element}
 */
export default function TaskToolsSummary({ task }) {
  const { t } = useTranslation();
  // `{ appId, options }`: the options belong to the app they were loaded for.
  const [loaded, setLoaded] = useState(null);
  const appId = task?.appId;

  useEffect(() => {
    if (!appId) return undefined;
    let cancelled = false;
    // Only the latest load counts: an earlier one that answers late must not
    // bring back an older connection state.
    let latest = 0;
    // A failed reload keeps what was shown; a failed first load shows the ids.
    const load = () => {
      const request = ++latest;
      fetchScheduledTaskAppTools(appId)
        .then(result => {
          if (!cancelled && request === latest) {
            setLoaded({ appId, options: normalizeToolOptions(result) });
          }
        })
        .catch(() => {});
    };
    load();
    // "Connect …" opens the settings in a new tab: back here, the connection
    // may have changed, so read the options again.
    const onVisible = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [appId]);

  // Another app's options (the task moved to another app) are not this task's.
  const options = loaded?.appId === appId ? loaded.options : null;

  if (!options) {
    return (
      <span className="text-gray-900 dark:text-gray-100">
        {Array.isArray(task.enabledTools)
          ? task.enabledTools.join(', ') || t('scheduledTasks.noTools', 'None')
          : t('scheduledTasks.tools.appDefaults', "The app's defaults")}
      </span>
    );
  }

  const selection = initialToolSelection(options, {
    kind: 'task',
    enabledTools: task.enabledTools ?? null,
    websearchEnabled: task.websearchEnabled ?? null
  });
  const summary = summarizeSelection(options, selection);
  const missing = toolsNoLongerOffered(selection.enabledTools, options);
  const text = toolSummaryText(
    { webSearch: summary.webSearch, on: summary.onRows.length, approval: summary.approval },
    t
  );

  return (
    <div className="space-y-2">
      <p className="text-gray-700 dark:text-gray-300">
        {text}
        {selection.legacy && (
          <span className="text-gray-600 dark:text-gray-400">
            {' '}
            {t('scheduledTasks.tools.appDefaultsSuffix', "(app's defaults)")}
          </span>
        )}
      </p>
      <TaskToolChips
        webSearch={summary.webSearch === true}
        rows={summary.onRows}
        missing={missing.map(id => ({ id }))}
      />
    </div>
  );
}
