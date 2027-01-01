// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useState } from 'react';
import { fetchApps } from '../../../api';
import { appsForWorkflow } from '../utils/workflowChatStart';

/** The last choice of this browser: `{ place, appId }`. */
const STORAGE_KEY = 'ihub_workflow_start_place';

function readChoice() {
  try {
    const choice = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return choice && typeof choice === 'object' ? choice : {};
  } catch {
    return {};
  }
}

/**
 * Where the workflow in the start dialog starts: in a chat when an app of the
 * person can take it, unless they chose the run page the last time.
 *
 * @param {{workflow: Object, personal: boolean}|null} starting
 * @returns {{apps: Array<Object>, place: 'chat'|'run', appId: string|undefined,
 *   choose: (choice: Object) => void}}
 */
export function useStartPlace(starting) {
  const [allApps, setAllApps] = useState([]);
  const [choice, setChoice] = useState(readChoice);

  // The apps the person may use, read when the page opens: the dialog shows the choice at once.
  useEffect(() => {
    let active = true;
    fetchApps()
      .then(apps => active && setAllApps(Array.isArray(apps) ? apps : []))
      .catch(() => {}); // Without the apps, a workflow starts on its run page.
    return () => {
      active = false;
    };
  }, []);

  const apps = useMemo(
    () => (starting ? appsForWorkflow(allApps, starting.workflow, starting.personal) : []),
    [allApps, starting]
  );
  const choose = next => {
    setChoice(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Without storage the choice holds for this visit.
    }
  };
  return {
    apps,
    place: apps.length > 0 && choice.place !== 'run' ? 'chat' : 'run',
    appId: (apps.find(app => app.id === choice.appId) || apps[0])?.id,
    choose
  };
}
