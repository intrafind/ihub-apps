// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { fetchTranslationSheet } from '../../../api/endpoints/documentTranslations';

/**
 * A sheet of an Excel file as a table; those looked at before are there at once.
 *
 * @param {{ id: string, part: number, isEnabled: boolean }} params
 * @returns {{ sheet: Object|null, hasFailed: boolean, retry: () => void }}
 */
export function useSheet({ id, part, isEnabled }) {
  const [sheets, setSheets] = useState({});
  const known = sheets[part];
  const isMissing = isEnabled && !known;
  useEffect(() => {
    if (!isMissing) return undefined;
    const abort = new AbortController();
    const keep = result => {
      if (!abort.signal.aborted) setSheets(all => ({ ...all, [part]: result }));
    };
    fetchTranslationSheet(id, part, { signal: abort.signal })
      .then(sheet => keep({ sheet }))
      .catch(() => keep({ sheet: null, hasFailed: true }));
    return () => abort.abort();
  }, [id, part, isMissing]);
  return {
    sheet: known?.sheet || null,
    hasFailed: Boolean(known?.hasFailed),
    retry: () => setSheets(({ [part]: _failed, ...rest }) => rest)
  };
}
