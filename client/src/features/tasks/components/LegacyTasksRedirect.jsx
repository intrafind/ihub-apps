// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Navigate, useLocation } from 'react-router-dom';
import { scheduledPathFromLegacy } from '../routes';

/**
 * `/tasks` and every path below it: the pages moved to `/scheduled`. Replaces
 * the history entry and keeps the task id, the query, the hash and the router
 * state, so a bookmark or an old link opens the same page.
 */
export default function LegacyTasksRedirect() {
  const location = useLocation();
  return (
    <Navigate
      to={scheduledPathFromLegacy(location.pathname, location.search, location.hash)}
      state={location.state}
      replace
    />
  );
}
