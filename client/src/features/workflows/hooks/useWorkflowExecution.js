// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { apiClient } from '../../../api/client';
import { answerInteraction } from '../../../api';
import { buildApiUrl } from '../../../utils/runtimeBasePath';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import useRunStream from '../../../shared/hooks/useRunStream';
import { refreshShownActivity } from '../../activity/hooks/useMyActivity';
import { RUN_EVENTS, getRuns } from '../../../../../shared/run/runReducer.js';
import { projectWorkflowState, isActiveWorkflowStatus } from '../workflowRunProjection';

/** Delay before reconnecting after the stream dropped while the execution is still active. */
const RECONNECT_DELAY_MS = 3000;
/** Delay before reading the state again when a run waits for a question the page has not seen. */
const MISSING_QUESTION_REFETCH_MS = 500;

/** Delay before refetching the REST state after the root run completed (server has the full state). */
const REFETCH_AFTER_COMPLETE_MS = 500;
/** How often a state that is older than the stream's end is asked for again. */
const STALE_STATE_RETRIES = 5;

/**
 * Hook for managing a single workflow execution (or agent run).
 *
 * The live stream (`GET ${streamEndpoint}/:id/stream`, SSE v2) is consumed via
 * `useRunStream` and projected with `projectWorkflowState` onto the state
 * shape the pages read; the REST state (`GET ${stateEndpoint}/:id`) is the
 * base the live frames are layered on. Events of child runs (sub-workflow
 * executions) arriving on the same stream are folded into the same state.
 * Only fetches if the required feature flag(s) are enabled.
 *
 * @param {string} executionId - The workflow execution ID (root run id of the stream)
 * @param {Object} [options]
 * @param {string|string[]} [options.requireFeature='workflows'] - Feature flag id(s); any one enabled suffices
 * @param {string} [options.stateEndpoint='workflows/executions'] - REST base path (relative to the API root)
 * @param {string} [options.streamEndpoint='workflows/executions'] - Stream base path (buildApiUrl prepends /api)
 * @param {string} [options.cancelEndpoint='_cancel'] - Suffix for the cancel endpoint
 * @returns {Object} Execution state and methods
 * @property {Object|null} state - Current execution state (REST state + live projection)
 * @property {boolean} loading - Whether initial state is loading
 * @property {boolean} connected - Whether the stream is open
 * @property {string|null} error - Error message if any
 * @property {Function} respondToCheckpoint - Answer a human checkpoint (the execution's pending interaction)
 * @property {Function} cancelExecution - Cancel the execution
 * @property {Function} reconnect - Reconnect the stream
 * @property {Function} refetch - Refetch the REST state
 * @property {Function} refetchResumed - Refetch it after an ended run was resumed
 */
function useWorkflowExecution(executionId, options = {}) {
  const {
    requireFeature = 'workflows',
    stateEndpoint = 'workflows/executions',
    streamEndpoint = 'workflows/executions',
    cancelEndpoint = '_cancel'
  } = options;

  const [baseState, setBaseState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const reconnectTimeoutRef = useRef(null);
  // Tracks whether the hook is still mounted so the reconnect timer and the
  // post-completion refetch bail out after unmount.
  const mountedRef = useRef(true);
  const featureFlags = useFeatureFlags();

  const requiredFeatures = useMemo(
    () => (Array.isArray(requireFeature) ? requireFeature : [requireFeature]),
    [requireFeature]
  );
  const isFeatureEnabled = useCallback(
    () => requiredFeatures.some(id => featureFlags.isEnabled(id, true)),
    [requiredFeatures, featureFlags]
  );
  const featureDisabledMessage = () =>
    `Required feature(s) ${requiredFeatures.join(' or ')} disabled`;

  // Latest values for callbacks that must not re-create the stream.
  const fetchStateRef = useRef(null);
  const connectRef = useRef(null);
  const statusRef = useRef(null);
  const streamStateRef = useRef(null);

  const scheduleReconnect = useCallback(() => {
    if (reconnectTimeoutRef.current) clearTimeout(reconnectTimeoutRef.current);
    reconnectTimeoutRef.current = setTimeout(() => {
      reconnectTimeoutRef.current = null;
      // Bail out if the component unmounted while we were waiting.
      if (!mountedRef.current) return;
      // Only reconnect if the execution is still running/paused
      if (isActiveWorkflowStatus(statusRef.current)) {
        console.log('Attempting SSE reconnection...');
        connectRef.current?.();
      }
    }, RECONNECT_DELAY_MS);
  }, []);

  // Set once the stream reported the run's end; a state the server sends
  // afterwards that still calls the run active is older than that end.
  const runEndedRef = useRef(false);
  const staleRetriesRef = useRef(0);

  const handleRunEnd = useCallback(envelope => {
    runEndedRef.current = true;
    // Refetch state after completion to ensure all data is loaded (the stream
    // payload may be truncated; the server has the full state). After a failure it
    // also names the step that failed.
    if (['completed', 'failed', 'error'].includes(envelope?.data?.status)) {
      setTimeout(() => {
        if (mountedRef.current) fetchStateRef.current?.();
      }, REFETCH_AFTER_COMPLETE_MS);
    }
  }, []);

  const handleStreamError = useCallback(
    err => {
      console.error('Workflow SSE error:', err);
      scheduleReconnect();
    },
    [scheduleReconnect]
  );

  const {
    state: streamState,
    connect,
    disconnect,
    reset,
    push,
    connected
  } = useRunStream({
    closeOnRunEnd: true,
    onRunEnd: handleRunEnd,
    onError: handleStreamError,
    onClose: scheduleReconnect
  });
  streamStateRef.current = streamState;

  const state = useMemo(
    () => (baseState ? projectWorkflowState(streamState, executionId, baseState) : null),
    [streamState, baseState, executionId]
  );
  statusRef.current = state?.status ?? null;

  // Fetch the REST execution state. The response is authoritative: the live
  // accumulation is dropped (the legacy hook replaced the whole state on fetch)
  // and later frames layer on top of the fresh base.
  const fetchState = useCallback(async () => {
    if (!executionId) return;

    if (!isFeatureEnabled()) {
      setBaseState(null);
      setLoading(false);
      setError(featureDisabledMessage());
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const response = await apiClient.get(`/${stateEndpoint}/${executionId}`);
      if (!mountedRef.current) return;
      if (runEndedRef.current && isActiveWorkflowStatus(response.data?.status)) {
        // The server has not saved the end yet. Keep what the stream showed
        // (the stream is closed, so nothing would correct an older state) and
        // ask again.
        if (staleRetriesRef.current < STALE_STATE_RETRIES) {
          staleRetriesRef.current += 1;
          setTimeout(() => {
            if (mountedRef.current) fetchStateRef.current?.();
          }, REFETCH_AFTER_COMPLETE_MS * 2);
        }
        return;
      }
      staleRetriesRef.current = 0;
      setBaseState(response.data);
      reset({ keepConnection: true, keepSeq: true });
    } catch (err) {
      console.error('Failed to fetch execution state:', err);
      if (mountedRef.current) {
        setError(err.response?.data?.detail || err.message || 'Failed to load execution');
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [executionId, stateEndpoint, isFeatureEnabled, reset]);
  fetchStateRef.current = fetchState;

  // The run goes on after its end (it was resumed): an active state is news now.
  const refetchResumed = useCallback(() => {
    runEndedRef.current = false;
    staleRetriesRef.current = 0;
    return fetchState();
  }, [fetchState]);

  // Open the SSE v2 stream (root run = executionId).
  const connectSSE = useCallback(() => {
    if (!executionId) return;
    if (!isFeatureEnabled()) return;
    connect(buildApiUrl(`${streamEndpoint}/${executionId}/stream`), {
      streamId: executionId,
      rootRunId: executionId
    });
  }, [executionId, streamEndpoint, isFeatureEnabled, connect]);
  connectRef.current = connectSSE;

  // Answer a human checkpoint: the checkpoint is a pending interaction of the
  // run that raised it (checkpoint id === interaction id; for a sub-workflow
  // that run is the child execution), answered through the one answer
  // endpoint, which resumes the execution.
  const respondToCheckpoint = useCallback(
    async ({ checkpointId, response, data, skipped = false }) => {
      if (!executionId) return;

      if (!isFeatureEnabled()) {
        throw new Error(featureDisabledMessage());
      }

      try {
        const owner =
          getRuns(streamStateRef.current).find(r => r.interactions?.[checkpointId]) || null;
        const ownerRunId =
          owner?.interactions?.[checkpointId]?.runId || owner?.runId || executionId;
        const result = await answerInteraction(
          ownerRunId,
          checkpointId,
          skipped ? { skipped: true } : { value: response, ...(data ? { data } : {}) },
          { channel: 'run_page' }
        );

        // Optimistic local update until the server's interaction/answered +
        // run/resumed frames arrive.
        const now = new Date().toISOString();
        push({
          v: 2,
          runId: ownerRunId,
          ts: now,
          type: RUN_EVENTS.INTERACTION_ANSWERED,
          data: {
            interactionId: checkpointId,
            kind: owner?.interactions?.[checkpointId]?.kind || 'approval',
            answer: {
              value: response,
              ...(data ? { data } : {}),
              by: 'user',
              at: now,
              channel: 'run_page'
            }
          }
        });
        push({
          v: 2,
          runId: ownerRunId,
          ts: now,
          type: RUN_EVENTS.RUN_RESUMED,
          data: { interactionId: checkpointId }
        });
        setBaseState(prev =>
          prev ? { ...prev, pendingCheckpoint: null, status: 'running' } : prev
        );

        return result;
      } catch (err) {
        console.error('Failed to respond to checkpoint:', err);
        throw err;
      }
    },
    // eslint-disable-next-line @eslint-react/exhaustive-deps
    [executionId, isFeatureEnabled, push]
  );

  // Cancel execution
  const cancelExecution = useCallback(
    async (reason = 'user_cancelled') => {
      if (!executionId) return;

      if (!isFeatureEnabled()) {
        throw new Error(featureDisabledMessage());
      }

      try {
        const result = await apiClient.post(`/${stateEndpoint}/${executionId}/${cancelEndpoint}`, {
          reason
        });

        // Optimistic: mark the root run cancelled; the server's run/ended confirms.
        const now = new Date().toISOString();
        push({
          v: 2,
          runId: executionId,
          ts: now,
          type: RUN_EVENTS.RUN_ENDED,
          data: { status: 'aborted', finishReason: 'cancelled' }
        });
        setBaseState(prev => (prev ? { ...prev, status: 'cancelled' } : prev));

        return result.data;
      } catch (err) {
        console.error('Failed to cancel execution:', err);
        throw err;
      }
    },
    // eslint-disable-next-line @eslint-react/exhaustive-deps
    [executionId, stateEndpoint, cancelEndpoint, isFeatureEnabled, push]
  );

  // Initial fetch (a new execution starts without a known end)
  useEffect(() => {
    runEndedRef.current = false;
    staleRetriesRef.current = 0;
    fetchState();
  }, [fetchState]);

  // Track mount status so timers can bail out after unmount.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
      }
    };
  }, []);

  // Stream while the execution is running or paused (one connection across
  // pause/resume; closed once the execution reaches a terminal status).
  const shouldStream = !!state && isActiveWorkflowStatus(state.status) && !!state.canReconnect;
  useEffect(() => {
    if (shouldStream) {
      connectSSE();
    }

    return () => {
      disconnect();
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
      }
    };
  }, [shouldStream, connectSSE, disconnect]);

  // A run that waits for an answer the page does not know: the question came
  // before the stream was connected (the page loaded while the run was getting
  // there). Read the state again, once per pause, so the question shows.
  const missingQuestion =
    !!state && state.status === 'paused' && !state.pendingCheckpoint
      ? state.updatedAt || 'paused'
      : null;
  const askedForQuestionRef = useRef(null);
  useEffect(() => {
    if (!missingQuestion || askedForQuestionRef.current === missingQuestion) return undefined;
    askedForQuestionRef.current = missingQuestion;
    const timer = setTimeout(() => {
      if (mountedRef.current) fetchStateRef.current?.();
    }, MISSING_QUESTION_REFETCH_MS);
    return () => clearTimeout(timer);
  }, [missingQuestion]);

  // A question that appears or goes away changes what waits for the person:
  // the sidebar's Activity count follows at once, not at its next poll.
  const questionId = state?.pendingCheckpoint?.id ?? null;
  const shownQuestionRef = useRef(null);
  useEffect(() => {
    if (shownQuestionRef.current === questionId) return;
    shownQuestionRef.current = questionId;
    refreshShownActivity();
  }, [questionId]);

  return {
    state,
    loading,
    connected,
    error,
    respondToCheckpoint,
    cancelExecution,
    reconnect: connectSSE,
    refetch: fetchState,
    refetchResumed
  };
}

export default useWorkflowExecution;
