// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { fetchRepairedPage } from '../../../api/endpoints/accessibilityRepairs';
import { draftOf, isCorrected } from '../utils/pageDraft';

const NOTHING = { page: null, version: null, drafts: [], error: null };

/**
 * The correction of one page: its blocks as the server has them, and the
 * steps of the person, which can be taken back one by one.
 *
 * @param {{ id: string, fileId: string, page: number, isOn: boolean }} params - Read again each time
 *   it is switched on.
 * @returns {{ page: Object|null, version: string|null, draft: Object|null, error: unknown,
 *   isChanged: boolean, canUndo: boolean, change: (draft: Object) => void, undo: () => void }}
 */
export function usePageCorrection({ id, fileId, page, isOn }) {
  const [state, setState] = useState(NOTHING);
  useEffect(() => {
    if (!isOn) return undefined;
    const abort = new AbortController();
    fetchRepairedPage(id, fileId, page, { signal: abort.signal })
      .then(({ page: read, version }) => {
        if (abort.signal.aborted) return;
        setState({ page: read, version, drafts: [draftOf(read)], error: null });
      })
      .catch(error => !abort.signal.aborted && setState({ ...NOTHING, error }));
    return () => {
      abort.abort();
      setState(NOTHING);
    };
  }, [id, fileId, page, isOn]);
  const change = useCallback(
    draft => setState(own => ({ ...own, drafts: [...own.drafts, draft] })),
    []
  );
  const undo = useCallback(
    () =>
      setState(own => (own.drafts.length > 1 ? { ...own, drafts: own.drafts.slice(0, -1) } : own)),
    []
  );
  const draft = state.drafts.at(-1) || null;
  return {
    page: state.page,
    version: state.version,
    draft,
    error: state.error,
    isChanged: Boolean(draft) && isCorrected(state.page, draft),
    canUndo: state.drafts.length > 1,
    change,
    undo
  };
}
