// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { isActiveTranslation } from '../../../../../shared/documentTranslation/translation.js';
import { fetchTranslation } from '../../../api/endpoints/documentTranslations';

const POLL_MS = 1500;
/** After a failed look the next one waits longer: the server may be restarting. */
const RETRY_MS = 5000;
/** How often to look for a file that is being written again; a failure shows at the download. */
const MAX_BUILD_LOOKS = 40;

/** Whether something of it still changes without the person. */
const isMoving = (record, looks) =>
  isActiveTranslation(record.status) ||
  (record.status === 'done' && !record.isBuilt && looks < MAX_BUILD_LOOKS);

/**
 * A translation, kept up to date while the server works on it.
 *
 * @param {string} id
 * @returns {{ record: Object|null, error: unknown, setRecord: (record: Object) => void }}
 *   `error` is of the first look only; later ones are tried again.
 */
export function useTranslationRecord(id) {
  const [record, setRecord] = useState(null);
  const [error, setError] = useState(null);
  const [failures, setFailures] = useState(0);
  const [looks, setLooks] = useState(0);

  const load = useCallback(
    async signal => {
      try {
        const fresh = await fetchTranslation(id, { signal });
        if (signal.aborted) return;
        setRecord(fresh);
        setLooks(count => count + 1);
        setError(null);
        setFailures(0);
      } catch (cause) {
        if (signal.aborted) return;
        setError(cause);
        setFailures(count => count + 1);
      }
    },
    [id]
  );

  useEffect(() => {
    const abort = new AbortController();
    load(abort.signal);
    return () => abort.abort();
  }, [load]);

  useEffect(() => {
    if (!record || !isMoving(record, looks)) return undefined;
    // Deleted meanwhile: there is nothing to wait for.
    if (error?.response?.status === 404) return undefined;
    const abort = new AbortController();
    const timer = setTimeout(() => load(abort.signal), failures ? RETRY_MS : POLL_MS);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [record, error, failures, looks, load]);

  /** The answer of a change is the newest state. */
  const replaceRecord = useCallback(changed => {
    setLooks(0);
    setRecord(changed);
  }, []);

  const isGone = error?.response?.status === 404;
  return {
    record: isGone ? null : record,
    error: record && !isGone ? null : error,
    setRecord: replaceRecord
  };
}
