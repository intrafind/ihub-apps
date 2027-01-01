// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { fetchWorkflow } from '../../../api';

/**
 * The workflow whose form a new chat opens with.
 *
 * @param {string|null} workflowId - From `startFormWorkflowIdOf`, or null for none.
 * @returns {{status: 'none'|'loading'|'ready'|'unavailable', workflow: Object|null}}
 *   `unavailable`: the person may not use it, it is switched off or it does not start in chats;
 *   the chat then opens with the message box.
 */
export function useStartFormWorkflow(workflowId) {
  const [loaded, setLoaded] = useState({ id: null, workflow: null });
  useEffect(() => {
    if (!workflowId) return undefined;
    let active = true;
    fetchWorkflow(workflowId)
      .then(data => {
        const usable = data?.enabled !== false && data?.chatIntegration?.enabled === true;
        if (active) setLoaded({ id: workflowId, workflow: usable ? data : null });
      })
      .catch(() => {
        if (active) setLoaded({ id: workflowId, workflow: null });
      });
    return () => {
      active = false;
    };
  }, [workflowId]);

  if (!workflowId) return { status: 'none', workflow: null };
  if (loaded.id !== workflowId) return { status: 'loading', workflow: null };
  return { status: loaded.workflow ? 'ready' : 'unavailable', workflow: loaded.workflow };
}
