// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { makeAdminApiCall } from '../../../api/adminApi';

/**
 * An open access the person opened.
 *
 * @param {string} accessId
 * @returns {{access: Object|null, status: 'loading'|'ready'|'gone'|'error', error: Error|null}}
 *   `gone`: it has ended, never was, or is somebody else's
 */
export default function useGovernanceAccess(accessId) {
  const [state, setState] = useState({ access: null, status: 'loading', error: null });
  useEffect(() => {
    let current = true;
    setState({ access: null, status: 'loading', error: null });
    makeAdminApiCall('/admin/governance/accesses').then(
      ({ data }) => {
        if (!current) return;
        const access = data?.items?.find(({ id, isOwn }) => id === accessId && isOwn) || null;
        setState({ access, status: access ? 'ready' : 'gone', error: null });
      },
      error => {
        if (current) setState({ access: null, status: 'error', error });
      }
    );
    return () => {
      current = false;
    };
  }, [accessId]);
  return state;
}
