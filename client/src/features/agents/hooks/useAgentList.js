// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchAgents } from '../../../api';
import { errorMessage } from '../../tasks/utils/taskFormat';

/**
 * The agents the viewer may use: their own, those shared with them and those
 * the organization provides.
 *
 * @param {boolean} enabled - Off for a viewer who may not use agents: nothing is fetched.
 * @returns {{agents: Object[], limit: number, loading: boolean, error: string|null, refetch: Function}}
 *   `limit` is how many agents a person may own (0: no limit).
 */
export default function useAgentList(enabled) {
  const { t } = useTranslation();
  const [state, setState] = useState({ agents: [], limit: 0, loading: true, error: null });

  const refetch = useCallback(async () => {
    setState(current => ({ ...current, loading: true, error: null }));
    try {
      const result = await fetchAgents();
      setState({
        agents: result.items,
        limit: result.limits.maxAgentsPerUser,
        loading: false,
        error: null
      });
    } catch (err) {
      setState(current => ({
        ...current,
        loading: false,
        error: errorMessage(err, t('agents.list.loadFailed'))
      }));
    }
  }, [t]);

  useEffect(() => {
    if (enabled) void refetch();
  }, [enabled, refetch]);

  return { ...state, loading: enabled && state.loading, refetch };
}
