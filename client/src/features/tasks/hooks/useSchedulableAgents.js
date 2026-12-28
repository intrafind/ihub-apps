// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { fetchAgents, fetchProvidedAgents } from '../../../api';
import { useAuth } from '../../../shared/contexts/AuthContext';

/**
 * Whether the viewer may schedule an agent. An agent that follows a fixed
 * workflow starts only from a message, one that is suspended or only read
 * cannot be used, and only an administrator schedules one that runs as its own
 * identity. The server checks all of it again.
 *
 * @param {Object} agent - As the agents API returns it.
 * @param {boolean} isAdmin
 * @returns {boolean}
 */
export function canScheduleAgent(agent, isAdmin) {
  if (!agent || agent.suspended || agent.mode === 'fixed') return false;
  if (agent.ownIdentity || agent.hasOwnIdentity) return isAdmin;
  return agent.access !== 'chatAccess';
}

/** Whether the viewer is an administrator. */
export function useViewerIsAdmin() {
  const { user } = useAuth();
  return user?.isAdmin === true || user?.permissions?.adminAccess === true;
}

/**
 * The agents the viewer may schedule.
 *
 * @returns {{agents: Object[], loading: boolean, failed: boolean, retry: () => void}} An
 *   agent with its own identity carries `ownIdentity: true`.
 */
export default function useSchedulableAgents() {
  const isAdmin = useViewerIsAdmin();
  const [state, setState] = useState({ agents: [], loading: true, failed: false });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const ofIdentity = isAdmin
      ? fetchProvidedAgents()
          .then(list => (list || []).filter(agent => agent.runsAs === 'agent'))
          .catch(() => [])
      : Promise.resolve([]);
    Promise.all([fetchAgents().then(result => result.items), ofIdentity])
      .then(([mine, withIdentity]) => {
        if (cancelled) return;
        const ids = new Set(withIdentity.map(agent => agent.id));
        const agents = [
          ...mine.filter(agent => !ids.has(agent.id)),
          ...withIdentity.map(agent => ({ ...agent, ownIdentity: true }))
        ].filter(agent => canScheduleAgent(agent, isAdmin));
        setState({ agents, loading: false, failed: false });
      })
      .catch(() => !cancelled && setState({ agents: [], loading: false, failed: true }));
    return () => {
      cancelled = true;
    };
  }, [isAdmin, attempt]);

  const retry = useCallback(() => {
    setState({ agents: [], loading: true, failed: false });
    setAttempt(count => count + 1);
  }, []);
  return { ...state, retry };
}
