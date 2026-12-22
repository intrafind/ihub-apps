// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import ToolActivity from '../ToolActivity';

/** The statuses in which a step still works. */
const WORKING = new Set(['running', 'waiting']);

/**
 * What one step of a workflow run does and did, as the activity list of a chat
 * answer: its searches, the documents and pages it opened, the tools and
 * connected systems it called, and that it waits for the model. Open while the
 * step works, one line once it is done. The server decides the rows
 * (`steps[].activity` of `GET /api/runs/{runId}/plan`) and sends them only to
 * the person the run belongs to.
 *
 * @param {Object} props
 * @param {{id: string, status: string,
 *   activity?: {items: Object[], more?: number, moreRuns?: number, waitingMs?: number}}} props.step
 * @param {string} [props.className]
 */
function StepActivity({ step, className = '' }) {
  const { t } = useTranslation();
  const working = WORKING.has(step.status);
  const { activity } = step;
  const shown = useMemo(() => {
    if (!activity) return null;
    return {
      items: activity.items || [],
      reading: null,
      ...(Number.isFinite(activity.waitingMs)
        ? {
            idle: {
              kind: 'waiting',
              elapsedMs: activity.waitingMs,
              receivedAt: performance.now()
            }
          }
        : {})
    };
  }, [activity]);
  if (!shown || (shown.items.length === 0 && !(working && shown.idle))) return null;
  return (
    <div className={`min-w-0 ${className}`} data-testid={`step-activity-${step.id}`}>
      <ToolActivity activity={shown} loading={working} />
      {(activity.moreRuns > 0 || activity.more > 0) && (
        <p className="text-xs text-fg-muted">
          {activity.moreRuns > 0
            ? t('plan.activityOlderItems', 'Only the newest items are shown, not the earlier ones.')
            : t('plan.activityMore', 'Only the newest are shown. {{count}} more came before.', {
                count: activity.more
              })}
        </p>
      )}
    </div>
  );
}

export default StepActivity;
