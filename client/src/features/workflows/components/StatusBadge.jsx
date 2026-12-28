// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import RunStateBadge from '../../../shared/components/RunStateBadge';
import { workflowRunState } from '../utils/runResults';

/**
 * The state of a workflow run in a list or card, in the words every run
 * of the app uses: the shared `RunStateBadge`, so a run that waits for its
 * person reads "Waiting for an answer", never "Paused". Changes of state are
 * announced by the page that follows the run, not by this badge.
 *
 * @param {Object} props
 * @param {string} props.status - The execution's status as the server sends it.
 * @param {boolean} [props.needsAttention] - A step may have taken effect before its server stopped.
 * @param {Object|null} [props.leftOut] - The items the result leaves out, as the server sends it.
 * @param {string} [props.className]
 */
function StatusBadge({ status, needsAttention = false, leftOut = null, className = '' }) {
  return (
    <RunStateBadge
      state={workflowRunState({ status, needsAttention, leftOut })}
      className={className}
    />
  );
}

export default StatusBadge;
