// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useMemo } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * Lets a detail page return to its list as the admin left it.
 *
 * The list opens a row with `navigate(path, { state: listState })`; `listState`
 * carries the list's path and URL query (its filters and sort). The detail page
 * passes the same state on when it opens another detail page (view → edit) and
 * goes back with `navigate(returnTo)`. Router state is kept in the browser
 * history, so it also survives a reload of the detail page.
 */

/** The router state to open a row of the current list with. */
export function useListState() {
  const { pathname, search } = useLocation();
  return useMemo(() => ({ returnTo: `${pathname}${search}` }), [pathname, search]);
}

/**
 * Where "back to the list" goes: the list the page was opened from, or `listPath`.
 * Only a location on `listPath` itself is accepted, so the state cannot send the
 * admin anywhere else.
 *
 * @param {string} listPath  The list's path, e.g. `/admin/users`
 * @returns {{ returnTo: string, listState: { returnTo: string } }}
 *   `listState` is the state to pass on when this page opens a sibling page.
 */
export function useListReturn(listPath) {
  const location = useLocation();
  const candidate = location.state?.returnTo;
  const returnTo =
    typeof candidate === 'string' &&
    (candidate === listPath || candidate.startsWith(`${listPath}?`))
      ? candidate
      : listPath;
  const listState = useMemo(() => ({ returnTo }), [returnTo]);
  return { returnTo, listState };
}
