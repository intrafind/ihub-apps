// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import {
  applyContrastToDocument,
  getContrastSnapshot,
  setContrastPreference,
  subscribeContrast
} from '../../utils/contrastPreference';

/**
 * The enhanced-contrast preference (`auto`, `more`, `standard`) and whether it is in effect,
 * from the shared store in `utils/contrastPreference.js`. Every caller sees the same value.
 *
 * @returns {{
 *   preference: 'auto'|'more'|'standard',
 *   isMore: boolean,
 *   setPreference: (preference: 'auto'|'more'|'standard') => void,
 *   toggle: () => void
 * }}
 * @example
 * const { isMore, toggle } = useContrastPreference();
 * <button role="menuitemcheckbox" aria-checked={isMore} onClick={toggle}>…</button>
 */
export default function useContrastPreference() {
  const { preference, isMore } = useSyncExternalStore(
    subscribeContrast,
    getContrastSnapshot,
    getContrastSnapshot
  );

  const setPreference = useCallback(next => {
    setContrastPreference(next);
  }, []);

  // On sets `more`, off sets `standard`: an explicit choice wins over the system setting.
  const toggle = useCallback(() => {
    setContrastPreference(getContrastSnapshot().isMore ? 'standard' : 'more');
  }, []);

  useEffect(() => {
    applyContrastToDocument(isMore);
  }, [isMore]);

  return { preference, isMore, setPreference, toggle };
}
