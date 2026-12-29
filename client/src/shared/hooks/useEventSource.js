// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useRef, useCallback, useEffect } from 'react';
import { checkAppChatStatus, stopAppChatStream } from '../../api';
import {
  openSseStream,
  toRunEnvelope,
  syntheticStreamError,
  TRANSPORT_ERROR_CODES
} from '../utils/openSseStream';
import { getSessionId } from '../../utils/sessionManager';
import { RUN_EVENTS } from '../../../../shared/run/runReducer.js';

/**
 * How long a turn sent on its own POST may take to be accepted (its headers).
 * The request is checked and its files prepared before that, so this matches
 * the POST timeout of the JSON path, not the GET connect timeout.
 */
const TURN_ACCEPT_TIMEOUT_MS = 300000;

/** Statuses of a reply lost on its way (a proxy gave up), not of a refusal. */
const LOST_REPLY_STATUSES = new Set([502, 504]);

/**
 * How long an accepted turn's POST stream may stay silent before it counts as
 * dropped: twice the server's 30-second heartbeat. A half-open connection
 * (the peer gone without a close) otherwise stays "streaming" forever.
 */
export const TURN_IDLE_TIMEOUT_MS = 60000;

/**
 * Per connection: drop a frame of a run this connection has already passed.
 *
 * The server numbers a run's frames (`rseq`). A re-attached stream starts with
 * a snapshot that covers the frames up to a cursor and the server drops the
 * live ones below it; this is the safety net for anything that still slips
 * through. A new connection (`stream/connected`) starts over, because a run
 * continued on another worker counts again from 1. Gaps are not checked.
 *
 * @returns {(envelope: Object) => boolean} Whether to keep the frame
 */
function createRseqFilter() {
  const lastByRun = new Map();
  return envelope => {
    if (envelope.type === RUN_EVENTS.STREAM_CONNECTED) {
      lastByRun.clear();
      return true;
    }
    const rseq = envelope.rseq;
    if (!Number.isInteger(rseq)) return true;
    if (rseq <= (lastByRun.get(envelope.runId) || 0)) return false;
    lastByRun.set(envelope.runId, rseq);
    return true;
  };
}

/**
 * How long a stream stays open after its turn ended while messages the person
 * sent into that turn wait for the frame that says what became of them
 * (`holdAfterTurnEnd`). The server sends those frames right after the turn's
 * `run/ended`; this is the limit for a frame that never comes.
 */
export const TURN_END_HOLD_MS = 10000;

/** The first top-level `run/started` on a connection is the turn's own run. */
function startsTurn(envelope, turnRunId) {
  return envelope.type === RUN_EVENTS.RUN_STARTED && !turnRunId && !envelope.data?.parentRunId;
}

/** Only the turn's own `run/ended` closes the stream: a chat-launched child run ending must not. */
function endsTurn(envelope, turnRunId) {
  return envelope.type === RUN_EVENTS.RUN_ENDED && (!turnRunId || envelope.runId === turnRunId);
}

/**
 * Chat stream transport (SSE v2) on top of the shared fetch-based
 * `openSseStream` transport (Bearer header + 401 refresh for the Office
 * add-in, no native EventSource).
 *
 * Delivers every frame as `onEvent({ type, envelope })` where `envelope` is
 * the SSE v2 envelope `{ v: 2, seq, runId, ts, type, data }`. Transport
 * failures (timeout, network, non-OK response) are delivered as synthetic
 * `stream/error` envelopes so consumers only ever see one dialect.
 *
 * Terminal frames: `run/ended` of the turn's run and `stream/error` close the
 * fetch (release the HTTP/1.1 connection slot) and flip processing to false.
 * Also includes connection timeout and the chat heartbeat
 * (`checkAppChatStatus`).
 *
 * **This hook never stops a turn on its own.** A turn is stopped by a person
 * (the Stop button, through {@link stopEventSource}) or by the server. Timing
 * out, a failing heartbeat, replacing a stream, switching chats and unmounting
 * only *detach*: they close this surface's fetch and send nothing. The stop
 * endpoint is the unconditional abort — it ends a stored turn too — so a client
 * that sent it from those paths could cancel a scheduled run someone merely
 * opened. A turn nobody can read (an ephemeral chat) is ended by the server
 * when it sees the connection close.
 *
 * @param {Object} options
 * @param {string} options.appId - App ID (used for heartbeat + stop)
 * @param {string} options.chatId - Chat session ID (stream id; heartbeat + stop)
 * @param {number} [options.timeoutDuration=60000] - Connection timeout in ms
 * @param {Function} options.onEvent - Called for each SSE v2 frame: ({ type, envelope })
 * @param {Function} [options.onProcessingChange] - Called with true/false as stream starts/stops
 * @param {Function} [options.isFollowingExistingRun] - Whether this stream is
 *   following a turn it did not start. Only then does the heartbeat treat "the
 *   server is running nothing on this chat" as a reason to stop — see
 *   {@link startHeartbeat}.
 * @param {(runId: string) => boolean} [options.holdAfterTurnEnd] - Asked at the end
 *   of the turn a chat's GET stream follows, and after every frame while it holds:
 *   true keeps the stream open after the turn's `run/ended`, for the frames the
 *   server sends after it (what became of the messages the person sent into the
 *   turn, `steer/*`), at most {@link TURN_END_HOLD_MS}. A turn's own POST stream
 *   needs none: it ends when the server ends it.
 * @param {(drop: {runId: string|null}) => void} [options.onStreamDropped] - The chat's GET
 *   stream broke, could not be opened (no answer, a 5xx, 408 or 429), or ended without the
 *   turn's end: the turn may still be running. `runId` is the turn's run when the stream
 *   named it. The caller decides what happens next, `onProcessingChange` included. Without
 *   it such a failure is a synthetic `stream/error`. A refusal (another 4xx) always is.
 */
function useEventSource({
  appId,
  chatId,
  timeoutDuration = 60000,
  onEvent,
  onProcessingChange,
  isFollowingExistingRun,
  holdAfterTurnEnd,
  onStreamDropped
}) {
  // Read when a stream breaks, so a new callback does not re-create the stream functions.
  const onStreamDroppedRef = useRef(onStreamDropped);
  onStreamDroppedRef.current = onStreamDropped;

  // Stores the AbortController for the active fetch stream — non-null == connected
  const abortControllerRef = useRef(null);
  // Exposed as eventSourceRef for backward-compatible isConnected check by callers
  const eventSourceRef = abortControllerRef;

  const connectionTimeoutRef = useRef(null);
  const heartbeatIntervalRef = useRef(null);
  // The stream whose Stop is on its way to the server: it delivers no more
  // frames, but stays open until the server has the stop (see stopEventSource).
  const stoppingRef = useRef(null);
  // Whether this hook is still mounted. Declared before the teardown effect so
  // its cleanup runs first (and before the
  // callbacks that open a stream, which check it): React destroys effects in declaration order, so by
  // the time the teardown below runs on a real unmount this is already false,
  // while a mere dependency change leaves it true.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Whether a run this surface started or followed may still be going on the
  // server. A detached surface has no stream and is not "processing", yet the
  // run lives on (a stored turn keeps going), so "Clear chat" still has to stop
  // it. Left true after a detach; cleared by the run's end, by a stop, and when
  // the server says it runs nothing here.
  const serverRunActiveRef = useRef(false);

  // Synchronously release the connection slot: abort the fetch and clear timers.
  // Kept separate from cleanupEventSource so callers (and initEventSource) can
  // tear the slot down without awaiting a 30s axios round-trip — that delay
  // re-opened the original leak window (an in-flight fetch keeps holding its
  // HTTP/1.1 slot until ac.abort() actually runs).
  // A run belongs to its chat: switching chats forgets the previous one's.
  useEffect(() => {
    serverRunActiveRef.current = false;
  }, [chatId]);

  const clearTimers = useCallback(() => {
    if (heartbeatIntervalRef.current) {
      clearInterval(heartbeatIntervalRef.current);
      heartbeatIntervalRef.current = null;
    }
    if (connectionTimeoutRef.current) {
      clearTimeout(connectionTimeoutRef.current);
      connectionTimeoutRef.current = null;
    }
  }, []);

  const abortAndClearTimers = useCallback(() => {
    const ac = abortControllerRef.current;
    abortControllerRef.current = null;
    clearTimers();

    if (ac) {
      try {
        ac.abort();
      } catch {
        // already aborted — nothing to do
      }
    }

    return !!ac;
  }, [clearTimers]);

  /**
   * Let go of the stream: close this surface's fetch and drop its timers. The
   * server is told nothing — it sees the connection close, and a stored turn
   * keeps running.
   */
  const detachEventSource = abortAndClearTimers;

  /** Send the stop request; a failure is reported, never thrown. */
  const sendStop = useCallback(
    async source => {
      if (!appId || !chatId) return;
      try {
        await stopAppChatStream(appId, chatId, { source });
      } catch (err) {
        console.warn('Failed to stop chat stream:', err);
      }
    },
    [appId, chatId]
  );

  /**
   * Stop the turn on the server, because a person asked to (the Stop button).
   * The only path in this hook that sends the stop request.
   *
   * @param {Object} [options]
   * @param {string} [options.source='stop-button'] - The control that asked; the server records it
   * @param {boolean} [options.force=false] - Also send it when this surface has no stream open
   *   and no run it knows of (a turn running with nobody attached still has to be stoppable)
   */
  /** Whether there is a run to stop: a stream is open, the caller knows one runs, or this surface does. */
  const mayHaveRun = useCallback(
    (ac, force) => Boolean(ac) || force || serverRunActiveRef.current,
    []
  );

  /** Close the stream that was open when Stop was pressed, not one opened since. */
  const finishStop = useCallback(
    ac => {
      if (abortControllerRef.current === ac) abortAndClearTimers();
      if (stoppingRef.current === ac) stoppingRef.current = null;
    },
    [abortAndClearTimers]
  );

  const stopEventSource = useCallback(
    async ({ source = 'stop-button', force = false } = {}) => {
      // The server gets the stop while this stream is still open. A turn that
      // is not stored ends the moment the server sees its stream close, and that
      // end is recorded as "the browser disconnected" — closing first would let
      // it win over the attributed stop. Frames stop being delivered at once, so
      // the UI does not keep drawing a turn the user stopped.
      const ac = abortControllerRef.current;
      stoppingRef.current = ac;
      clearTimers();
      if (mayHaveRun(ac, force)) await sendStop(source);
      serverRunActiveRef.current = false;
      finishStop(ac);
    },
    [mayHaveRun, sendStop, finishStop, clearTimers]
  );

  /**
   * Poll the server for whether this chat's stream is still worth holding.
   *
   * `active` answers whether the server still has this client's stream, which
   * is the original question. `processing` answers whether anything is
   * actually producing on the chat, and it is only trustworthy as a stop
   * signal for a stream that is *following* a turn it did not start.
   *
   * That distinction matters. A stream this surface opened for its own turn is
   * briefly connected before the turn's POST reaches the server, and treating
   * `processing: false` as terminal there would cancel the turn the user just
   * sent. But a surface re-attached to a chat the store says is running has
   * nothing of its own in flight, and "the server is running nothing" is then
   * the whole answer: the turn ended in a process that died before it could
   * write a terminal frame. Without this the SSE connects, no frame ever
   * arrives, and the chat renders as generating — with the composer disabled
   * behind a Stop button — on every single open, forever.
   *
   * @param {() => void} onGone - The server no longer holds this stream (it was
   *   restarted, and a proxy kept this side of the connection open)
   */
  const startHeartbeat = useCallback(
    onGone => {
      if (heartbeatIntervalRef.current) {
        clearInterval(heartbeatIntervalRef.current);
      }
      heartbeatIntervalRef.current = setInterval(async () => {
        const checked = abortControllerRef.current;
        if (!checked || !appId || !chatId) return;
        try {
          const status = await checkAppChatStatus(appId, chatId);
          // Another stream was opened (or this one closed) while the check was out.
          if (abortControllerRef.current !== checked) return;
          const idle =
            status?.active && status.processing === false && isFollowingExistingRun?.() === true;
          if (!status || !status.active || idle) {
            // Detach only: the server has nothing running on this chat (or no
            // longer holds this stream), so there is nothing to stop.
            if (idle) serverRunActiveRef.current = false;
            detachEventSource();
            if (!idle && onStreamDroppedRef.current) onGone();
            else if (onProcessingChange) onProcessingChange(false);
          }
        } catch (err) {
          console.warn('Error checking chat status:', err);
        }
      }, 60000);
    },
    [appId, chatId, detachEventSource, onProcessingChange, isFollowingExistingRun]
  );

  /**
   * Open the SSE stream to the given URL.
   * Caller does not need to await — errors are reported via onEvent as
   * synthetic `stream/error` envelopes.
   *
   * @param {string} url - SSE endpoint URL (absolute or relative)
   */
  const initEventSource = useCallback(
    async url => {
      // A surface that is gone opens nothing (a re-attach finishing its replay
      // after an unmount would otherwise leak a GET).
      if (!mountedRef.current) return;
      // Synchronously detach any prior stream first. Only detach: the server
      // sees the old connection close, and the turn the new stream follows or
      // starts supersedes whatever was still running. Telling it to stop here
      // would abort a stored turn this surface is merely re-attaching to.
      abortAndClearTimers();

      if (onProcessingChange) onProcessingChange(true);
      serverRunActiveRef.current = true;

      const ac = new AbortController();
      abortControllerRef.current = ac;

      let connectionEstablished = false;
      // The run of this turn: first top-level `run/started` on this connection.
      // Only ITS `run/ended` closes the stream (a chat-launched child run
      // ending must not end the turn).
      let turnRunId = null;
      const keep = createRseqFilter();
      // The turn that ended while the stream stays open for what follows its end.
      let held = null;
      const endHold = () => {
        if (held) clearTimeout(held.timer);
        held = null;
      };

      const emit = envelope => {
        if (stoppingRef.current === ac) return;
        if (onEvent) onEvent({ type: envelope.type, envelope });
      };

      // The turn's end came, or the server's last word on it: nothing after it is a drop.
      let settled = false;
      const dropped = () => {
        if (stoppingRef.current === ac) return;
        // The turn itself is over: only frames about what follows it were awaited.
        if (settled) {
          if (onProcessingChange) onProcessingChange(false);
          return;
        }
        onStreamDroppedRef.current?.({ runId: turnRunId });
      };

      const releaseSlot = () => {
        endHold();
        abortControllerRef.current = null;
        if (onProcessingChange) onProcessingChange(false);
        // Release the browser's HTTP/1.1 connection slot. Without this the
        // fetch sits in the pool until TCP keep-alive times out; opening 2
        // streams per round in compare mode hits the 6-connection limit by
        // the third message and the whole UI appears to hang.
        try {
          ac.abort();
        } catch {
          // already aborted — nothing to do
        }
      };

      const connectTimer = setTimeout(() => {
        if (!connectionEstablished) {
          console.error('SSE connection timeout');
          detachEventSource();
          if (onStreamDroppedRef.current) {
            dropped();
            return;
          }
          emit(
            syntheticStreamError(
              chatId,
              'Connection timeout. Please try again.',
              TRANSPORT_ERROR_CODES.TIMEOUT
            )
          );
          if (onProcessingChange) onProcessingChange(false);
        }
      }, timeoutDuration);
      connectionTimeoutRef.current = connectTimer;

      try {
        await openSseStream(url, {
          signal: ac.signal,
          onOpen: () => {
            connectionEstablished = true;
            clearTimeout(connectTimer);
            if (connectionTimeoutRef.current === connectTimer) connectionTimeoutRef.current = null;
            startHeartbeat(dropped);
          },
          onEvent: (name, data) => {
            // The parser reports a broken read as an `error` frame and ends: a
            // drop, decided once the stream is over.
            if (name === 'error' && data?.v === undefined && onStreamDroppedRef.current) return;
            const envelope = toRunEnvelope(name, data, chatId);
            if (!envelope || !keep(envelope)) return;

            if (envelope.type === RUN_EVENTS.STREAM_CONNECTED) {
              connectionEstablished = true;
            }
            const starts = startsTurn(envelope, turnRunId);
            if (starts) {
              turnRunId = envelope.runId;
              settled = false;
              // A turn that follows on this stream: it is followed like the first.
              endHold();
            }

            emit(envelope);

            if (envelope.type === RUN_EVENTS.STREAM_ERROR) {
              settled = true;
              releaseSlot();
              return;
            }
            if (held) {
              // Every message of the held turn is settled: nothing more to wait for.
              if (!starts && holdAfterTurnEnd?.(held.runId) !== true) releaseSlot();
              return;
            }
            if (!endsTurn(envelope, turnRunId)) return;
            serverRunActiveRef.current = false;
            settled = true;
            if (holdAfterTurnEnd?.(envelope.runId) === true) {
              held = {
                runId: envelope.runId,
                timer: setTimeout(() => {
                  if (abortControllerRef.current === ac) releaseSlot();
                }, TURN_END_HOLD_MS)
              };
              turnRunId = null;
              return;
            }
            releaseSlot();
          }
        });
        // Over while still this hook's stream: nobody closed it here, so the
        // connection broke or the server ended it before the turn's end.
        if (abortControllerRef.current === ac && !ac.signal.aborted) {
          abortControllerRef.current = null;
          clearTimers();
          dropped();
        }
      } catch (err) {
        endHold();
        // AbortError means we cancelled intentionally — not an error to report
        if (err.name === 'AbortError' || abortControllerRef.current !== ac) return;

        const passing =
          !err.status || err.status >= 500 || err.status === 408 || err.status === 429;
        if (passing && onStreamDroppedRef.current) {
          abortControllerRef.current = null;
          clearTimers();
          dropped();
          return;
        }
        console.error('SSE stream error:', err);
        emit(
          syntheticStreamError(
            chatId,
            err.message || 'Streaming connection failed. Please try again.',
            err.status ? TRANSPORT_ERROR_CODES.HTTP : TRANSPORT_ERROR_CODES.CONNECTION,
            err.status ? { status: err.status, body: err.body ?? null } : undefined
          )
        );
        if (onProcessingChange) onProcessingChange(false);
      } finally {
        endHold();
        // Always abort the controller — release the HTTP/1.1 connection slot.
        // The terminal-frame path already aborts on the happy path; this
        // finally covers the failure paths (mid-stream network error,
        // malformed event, exception thrown by the consumer's onEvent
        // callback) that would otherwise leave the fetch hanging in the
        // browser's connection pool until TCP keep-alive expires.
        try {
          ac.abort();
        } catch {
          // already aborted — nothing to do
        }
        // A stream opened since (a turn's POST after this GET was let go of)
        // owns the shared timers now: only this stream's own are cleared, or
        // that stream would lose its accept timeout.
        const replaced = abortControllerRef.current !== null && abortControllerRef.current !== ac;
        // Ensure we don't hold a stale abort controller after the stream ends
        if (abortControllerRef.current === ac) {
          abortControllerRef.current = null;
        }
        clearTimeout(connectTimer);
        if (connectionTimeoutRef.current === connectTimer) connectionTimeoutRef.current = null;
        if (!replaced && heartbeatIntervalRef.current) {
          clearInterval(heartbeatIntervalRef.current);
          heartbeatIntervalRef.current = null;
        }
      }
    },
    [
      abortAndClearTimers,
      clearTimers,
      chatId,
      detachEventSource,
      onProcessingChange,
      onEvent,
      startHeartbeat,
      timeoutDuration,
      holdAfterTurnEnd
    ]
  );

  /**
   * Send a chat turn and read its frames from the same request: the POST with
   * `Accept: text/event-stream` (no GET first). One connection per turn.
   *
   * Frames go to `onEvent` exactly as from {@link initEventSource}. What only
   * the sender can act on goes to the callbacks instead:
   *
   * - `onRefused(error)` — the server refused the request before the turn
   *   started (`SseHttpError` with `status` and the problem body), or the
   *   request never reached it. Nothing was emitted for it.
   * - `onAnswer(body)` — the server answered with JSON instead of a stream (an
   *   `@workflow` mention, whose frames come over the GET).
   * - `onAccepted()` — the turn is committed (headers arrived).
   * - `onEnded()` — the stream ended with the turn's own end.
   * - `onDropped(runId, { durable })` — the stream broke before the turn's
   *   end, or stayed silent for {@link TURN_IDLE_TIMEOUT_MS} (a half-open
   *   connection); the turn may still be running on the server and can be
   *   re-attached to. `durable` is what the server said on `stream/connected`
   *   (whether the turn outlives the connection), undefined if it said
   *   nothing. `runId` is null when the turn's run was not named yet. Never
   *   after Stop: that turn is over.
   * - `onLost(refuse)` — the request was lost before the response headers: a
   *   502/504 (a proxy timed out while the server was still preparing the
   *   turn), a proxy's 503, a network failure, or no answer within
   *   {@link TURN_ACCEPT_TIMEOUT_MS}. The server may have committed the turn
   *   all the same. The handler finds out; `refuse()` reports it as the
   *   failure it would otherwise be (`onRefused`, or the timeout error).
   *   Without `onLost` that happens at once.
   *
   * No status polling: the response itself ends with the turn. Stop works as for
   * {@link initEventSource}: the stop is sent while this request is still open.
   *
   * @param {string} url - The chat URL
   * @param {Object} body - The JSON body of the chat POST
   * @param {Object} [handlers] - See above
   */
  const startTurn = useCallback(
    async (url, body, { onRefused, onAnswer, onAccepted, onEnded, onDropped, onLost } = {}) => {
      abortAndClearTimers();
      if (onProcessingChange) onProcessingChange(true);
      serverRunActiveRef.current = true;

      const ac = new AbortController();
      abortControllerRef.current = ac;
      const keep = createRseqFilter();
      let turnRunId = null;
      let durable;
      // The turn's run as `stream/connected` named it, before its first frame.
      let announcedRunId = null;
      let ended = false;
      let timedOut = false;
      let accepted = false;
      let idle = false;
      let idleTimer = null;

      const emit = envelope => {
        if (stoppingRef.current === ac) return;
        if (onEvent) onEvent({ type: envelope.type, envelope });
      };
      const abort = () => {
        try {
          ac.abort();
        } catch {
          // already aborted — nothing to do
        }
      };
      // This stream's own timers: a newer stream's are never touched.
      const acceptTimer = setTimeout(() => {
        timedOut = true;
        abort();
      }, TURN_ACCEPT_TIMEOUT_MS);
      connectionTimeoutRef.current = acceptTimer;
      const clearAcceptTimer = () => {
        clearTimeout(acceptTimer);
        if (connectionTimeoutRef.current === acceptTimer) connectionTimeoutRef.current = null;
      };
      // Any byte (a frame or the server's heartbeat comment) proves the
      // connection alive; silence past the limit is a drop.
      const touch = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          if (ac.signal.aborted) return;
          idle = true;
          abort();
        }, TURN_IDLE_TIMEOUT_MS);
      };

      let answer;
      let failure = null;
      try {
        answer = await openSseStream(url, {
          method: 'POST',
          body,
          headers: { 'X-Session-ID': getSessionId() },
          signal: ac.signal,
          onOpen: () => {
            accepted = true;
            clearAcceptTimer();
            touch();
            onAccepted?.();
          },
          onChunk: touch,
          onEvent: (name, data) => {
            // The parser reports a broken read as an `error` frame and then
            // throws: a drop, decided below.
            if (name === 'error') return;
            const envelope = toRunEnvelope(name, data, chatId);
            if (!envelope || !keep(envelope)) return;
            if (envelope.type === RUN_EVENTS.STREAM_CONNECTED) {
              durable = envelope.data?.durable;
              announcedRunId = envelope.data?.turnRunId || null;
            }
            if (startsTurn(envelope, turnRunId)) turnRunId = envelope.runId;
            const ownEnd =
              (envelope.type === RUN_EVENTS.RUN_ENDED || envelope.type === RUN_EVENTS.RUN_PAUSED) &&
              envelope.runId === turnRunId;
            // A stream error is the server's last word on this request.
            if (ownEnd || envelope.type === RUN_EVENTS.STREAM_ERROR) ended = true;
            if (envelope.type === RUN_EVENTS.RUN_ENDED && envelope.runId === turnRunId) {
              serverRunActiveRef.current = false;
            }
            emit(envelope);
          }
        });
      } catch (err) {
        // Once accepted, a broken read is a drop (decided below), not a refusal.
        if (!accepted) failure = err;
      } finally {
        clearAcceptTimer();
        clearTimeout(idleTimer);
      }

      // Detached, stopped or replaced: whoever did that owns what happens next.
      // A silent connection was aborted here, and is still this hook's to handle.
      const current = abortControllerRef.current === ac && (!ac.signal.aborted || idle);
      if (abortControllerRef.current === ac) abortControllerRef.current = null;
      try {
        ac.abort();
      } catch {
        // already aborted — nothing to do
      }
      // Not answered at all: told as the failure it looks like, unless the
      // caller finds the turn running after all (`onLost`).
      const refuse = () => {
        if (onProcessingChange) onProcessingChange(false);
        if (timedOut) {
          emit(
            syntheticStreamError(
              chatId,
              'Connection timeout. Please try again.',
              TRANSPORT_ERROR_CODES.TIMEOUT
            )
          );
          return;
        }
        serverRunActiveRef.current = false;
        onRefused?.(failure);
      };
      if (timedOut || (current && failure)) {
        const lost =
          timedOut ||
          !failure.status ||
          LOST_REPLY_STATUSES.has(failure.status) ||
          // A proxy with no server behind it; the server's own 503 names its reason.
          (failure.status === 503 && !failure.body?.code);
        if (lost && onLost) onLost(refuse);
        else refuse();
        return;
      }
      if (!current) return;
      if (onProcessingChange) onProcessingChange(false);

      if (answer !== undefined) {
        onAnswer?.(answer);
        return;
      }
      if (ended) {
        onEnded?.();
        return;
      }
      // Stopped: the turn is over, there is nothing to re-attach to.
      if (stoppingRef.current === ac) return;
      if (onDropped) {
        onDropped(turnRunId || announcedRunId, { durable });
        return;
      }
      serverRunActiveRef.current = false;
      emit(
        syntheticStreamError(
          chatId,
          'Streaming connection failed. Please try again.',
          TRANSPORT_ERROR_CODES.READ
        )
      );
    },
    [abortAndClearTimers, chatId, onProcessingChange, onEvent]
  );

  // Read through a ref so the teardown below stays keyed on the stream's
  // identity alone: an unstable callback in the dependency array would abort a
  // live stream on an unrelated re-render.
  const onProcessingChangeRef = useRef(onProcessingChange);
  onProcessingChangeRef.current = onProcessingChange;

  // Teardown. This effect is keyed on the stream's identity, so it also runs
  // when the surface stays mounted and simply switches to another chat —
  // `/apps/:appId/c/:chatId` does exactly that.
  //
  // Both cases only detach: release the HTTP slot and drop the timers, and on a
  // switch report the turn as no longer processing *here*, so the composer of
  // the chat just opened is not stuck behind a Stop button. Nothing is sent to
  // the server. A stored chat's turn must outlive this surface; an ephemeral
  // one has nobody left to read it, and the server ends it when it sees the
  // connection close. Only the Stop button (`stopEventSource`) tells the server
  // to stop.
  useEffect(() => {
    return () => {
      const wasActive = abortAndClearTimers();
      if (mountedRef.current && wasActive) onProcessingChangeRef.current?.(false);
    };
  }, [abortAndClearTimers, appId, chatId]);

  return {
    initEventSource,
    startTurn,
    detachEventSource,
    stopEventSource,
    eventSourceRef,
    isConnected: !!abortControllerRef.current
  };
}

export default useEventSource;
