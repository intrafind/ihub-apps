// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect } from 'react';

/**
 * Tells the page of a file that a form on it has changes that are not saved,
 * until they are saved or the form is gone.
 *
 * @param {(name: string, hasDraft: boolean) => void} onDraft - Stays the same.
 * @param {string} name - Of the form.
 * @param {boolean} hasDraft
 */
export function useNotedDraft(onDraft, name, hasDraft) {
  useEffect(() => {
    if (!hasDraft) return undefined;
    onDraft(name, true);
    return () => onDraft(name, false);
  }, [onDraft, name, hasDraft]);
}
