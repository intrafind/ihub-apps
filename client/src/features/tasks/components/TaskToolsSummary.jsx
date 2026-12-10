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
 * Loads the app's tool options (the same endpoint the task form uses); while
 * they load, or when they cannot be loaded, shows the saved tool ids.
 *
 * @param {Object} props
 * @param {{appId: string, enabledTools: string[]|null, websearchEnabled: boolean|null}} props.task
 * @returns {JSX.Element}
 */
export default function TaskToolsSummary({ task }) {
  const { t } = useTranslation();
  const [options, setOptions] = useState(null);
  const appId = task?.appId;

  useEffect(() => {
    if (!appId) return undefined;
    let cancelled = false;
    fetchScheduledTaskAppTools(appId)
      .then(result => !cancelled && setOptions(normalizeToolOptions(result)))
      .catch(() => !cancelled && setOptions(null));
    return () => {
      cancelled = true;
    };
  }, [appId]);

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
  const missing = toolsNoLongerOffered(selection.enabledTools, options.items);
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
