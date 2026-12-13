// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { v4 as uuidv4 } from 'uuid';
import { fetchChat, removeHumanEvent, sendHumanEvent } from '../../../api';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { useToasts } from '../../../shared/components/ToastHost';
import { RUN_EVENTS } from '../../../../../shared/run/runReducer.js';

/** At most this many messages wait for one answer (`MAX_QUEUED_STEERS` on the server). */
export const MAX_WAITING_MESSAGES = 20;

/**
 * How long after the end of an answer the messages sent into it may still wait
 * for the frame that says what became of them, before the chat's read model is
 * asked (`pending[]` of `GET /api/chats/:chatId`).
 */
export const SETTLE_CHECK_MS = 3000;

/** The label of an item, per kind, as the server names it in `pending[]`. */
const LABEL_KEYS = Object.freeze({
  steer: 'chat.pending.steer',
  send_after: 'chat.pending.sendAfter'
});

/** The frames about a message for the running answer. */
const STEER_FRAMES = new Set([
  RUN_EVENTS.STEER_QUEUED,
  RUN_EVENTS.STEER_APPLIED,
  RUN_EVENTS.STEER_DROPPED
]);

/**
 * Whether an envelope is a `steer/*` frame.
 *
 * @param {Object} envelope - SSE v2 envelope
 * @returns {boolean}
 */
export function isSteerFrame(envelope) {
  return STEER_FRAMES.has(envelope?.type);
}

/**
 * An item of the server's `pending[]`, as the strip takes it; null for one it
 * cannot show (no id, no run to remove it under).
 *
 * @param {Object} item
 * @returns {Object|null}
 */
function pendingItemOf(item) {
  if (!item || typeof item.id !== 'string' || typeof item.runId !== 'string') return null;
  const kind = item.kind === 'send_after' ? 'send_after' : 'steer';
  return {
    id: item.id,
    runId: item.runId,
    kind,
    text: typeof item.text === 'string' ? item.text : '',
    labelKey: typeof item.labelKey === 'string' ? item.labelKey : LABEL_KEYS[kind],
    actions: Array.isArray(item.actions) ? item.actions : []
  };
}

/**
 * Whether an item waits for the answer `runId`: the one it was sent to, or,
 * once the answer it was sent to left it over, the next turn's run it moved
 * into (`waitsIn`). `runId` stays the run a removal names.
 *
 * @param {Object} item
 * @param {string} runId
 * @returns {boolean}
 */
function waitsFor(item, runId) {
  return (item.waitsIn || item.runId) === runId;
}

/**
 * How often the check after an answer's end looks again: while a message sent
 * into it is still being sent, or the read model still lists one (the server
 * has not settled the answer yet).
 */
const MAX_SETTLE_CHECKS = 5;

/**
 * What became of the messages of an answer that ended, as far as the chat's
 * read model tells: the ones it no longer lists (`gone`), and of those the ones
 * the stored chat does not have as read (a message with their `steerId`), which
 * were dropped with `ended.reason` and give their text back.
 *
 * An answer that ended on its own (`ended.reason` null: no Stop) may have left
 * its messages over as the next turn's question. A message gone from `pending[]`
 * was dropped then only when the chat runs no next turn and the stored chat has
 * it neither as read nor as a question: the server names the next turn's
 * question by its first message (`clientMessageId`), and steers the answer did
 * not read are joined into one question.
 *
 * While the chat runs a turn, a message it neither lists, nor has as read or as
 * a question, is not decided yet (`undecided`): the server takes the leftover
 * and claims the chat for the next turn in one write, and hands the messages on
 * to that turn only after it. Such a message stays listed until a later read or
 * its frame says what became of it; `chat.status` alone says nothing about it.
 *
 * @param {Object} params
 * @param {Array<Object>} params.items - What the strip lists now
 * @param {Array<Object>} params.listed - What `pending[]` lists
 * @param {Object} params.readModel - The body of `GET /api/chats/:chatId`
 * @param {{runId: string, reason: string|null}} params.ended
 * @param {Set<string>} params.settled - Ids already done with
 * @returns {{gone: string[], undecided: string[], notDelivered: Array<{id: string, text: string, reason: string|null}>}}
 */
export function goneAfterEnd({ items, listed, readModel, ended, settled }) {
  const listedIds = new Set(listed.map(item => item.id));
  const messages = Array.isArray(readModel?.messages) ? readModel.messages : [];
  const read = new Set(
    messages
      .filter(message => message?.steer === true && typeof message.steerId === 'string')
      .map(message => message.steerId)
  );
  const lost = items.filter(
    item =>
      waitsFor(item, ended.runId) &&
      !item.sending &&
      !listedIds.has(item.id) &&
      !settled.has(item.id)
  );
  let delivered = item => read.has(item.id);
  // A turn runs that has not shown what it was made of yet.
  let turnRunning = false;
  if (!ended.reason) {
    const asQuestion = new Set(
      messages
        .filter(message => message?.role === 'user' && typeof message.clientMessageId === 'string')
        .map(message => message.clientMessageId)
    );
    // A steer that heads a question takes the steers sent after it along, up
    // to the next message sent with "after this answer".
    const joined = new Set();
    let joining = false;
    for (const item of lost) {
      if (asQuestion.has(item.id)) joining = item.kind === 'steer';
      else if (item.kind !== 'steer') joining = false;
      if (joining) joined.add(item.id);
    }
    delivered = item => read.has(item.id) || asQuestion.has(item.id) || joined.has(item.id);
    turnRunning = readModel?.chat?.status === 'running';
  }
  const undecided = item => turnRunning && !delivered(item);
  const decided = lost.filter(item => !undecided(item));
  return {
    gone: decided.map(item => item.id),
    undecided: lost.filter(item => undecided(item)).map(item => item.id),
    notDelivered: decided
      .filter(item => !delivered(item) && item.text)
      .map(item => ({ id: item.id, text: item.text, reason: ended.reason || null }))
  };
}

/**
 * Why a message for the running answer was not sent, in the person's language,
 * by the problem code or status of the refusal (`POST /api/runs/{runId}/human-events`).
 * The server's `detail` is English and is never shown; a refusal this client
 * does not know gets the general text.
 *
 * @param {Function} t
 * @param {{status?: number, code?: string}|null|undefined} error
 * @returns {string}
 */
export function notSentText(t, error) {
  const code = error?.code;
  const status = error?.status;
  if (code === 'RUN_STEER_FORBIDDEN' || status === 403) {
    return t(
      'chat.steer.notSentForbidden',
      'Not sent: only the person this answer is written for can add a message to it.'
    );
  }
  if (code === 'RUN_NOT_ACTIVE') {
    return t('chat.steer.notSentApproval', 'Not sent: answer the approval above first.');
  }
  if (status === 400) {
    return t(
      'chat.steer.notSentInvalid',
      'Not sent: the message could not be taken. Shorten it and try again.'
    );
  }
  if (status === 429) {
    return t(
      'chat.steer.notSentTooMany',
      'Not sent: too many messages in a short time. Please wait a moment.'
    );
  }
  if (status === 503) {
    return t(
      'chat.steer.notSentBusy',
      'Not sent: $t(product.nameShort) is busy. Please try again in a moment.'
    );
  }
  return t('chat.steer.notSentRetry', 'Not sent. Please try again.');
}

/**
 * The messages the person sends into the running answer of a chat (#3191):
 * what waits, what was not delivered, and whether the person may send at all.
 *
 * The server decides every part of it. `maySteer` and what waits come from the
 * chat's read model (`GET /api/chats/:chatId`, {@link adopt}); while the answer
 * runs, the `steer/*` frames of its stream say what became of each message
 * ({@link onFrame}): read at a step, sent as the next message, or dropped with
 * its text, which the chat gives back ("Copy to input"). A message the person
 * sends shows at once, marked as being sent, and takes the id the server
 * answers with.
 *
 * What it says to a screen reader goes through the page's one announcer
 * (`useAnnounce`); the refusal of a removal ("Already read by iHub") is a toast.
 *
 * @param {Object} options
 * @param {string} options.chatId - The chat on screen
 * @returns {Object} See the returned fields
 */
function useRunSteering({ chatId }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const { show: showToast } = useToasts();
  const [items, setItems] = useState([]);
  const [dropped, setDropped] = useState([]);
  const [maySteer, setMaySteer] = useState(null);
  // Another chat: nothing of the one left is shown (adjusted while rendering).
  const [shownChatId, setShownChatId] = useState(chatId);
  if (shownChatId !== chatId) {
    setShownChatId(chatId);
    setItems([]);
    setDropped([]);
    setMaySteer(null);
  }
  // The list as of now, for the stream's questions between two renders.
  const itemsRef = useRef([]);
  // Ids that were read, sent, dropped or removed: a late frame or answer never
  // brings one back.
  const settledRef = useRef(new Set());
  const chatRef = useRef(chatId);
  const timersRef = useRef(new Set());
  // Answers that ended while messages sent into them still waited: runId ->
  // the reason for what still waited (`run_stopped`), or null for an answer
  // that ended on its own. Every read of the chat's read model settles their
  // messages, not only the one the check after the end asked for.
  const endedRef = useRef(new Map());
  // Ids sent as the question of the next turn (`steer/applied` with
  // `nextRunId`): that turn can still fail to start, and their drop then gives
  // the text back.
  const nextTurnIdsRef = useRef(new Set());
  // Each change this page makes to the list counts up; an item carries the count
  // of the change that added it (`rev`), so a read that began before it never
  // takes it off.
  const revisionRef = useRef(0);
  // Answers whose check after the end is armed: a send that finishes after the
  // last check arms it again.
  const checkingRef = useRef(new Set());
  // `checkAfterEnd`, declared below `send`, which needs it.
  const checkAfterEndRef = useRef(null);

  const updateItems = useCallback(update => {
    const next = typeof update === 'function' ? update(itemsRef.current) : update;
    itemsRef.current = next;
    setItems(next);
  }, []);

  // Another chat: nothing of the one left is asked about.
  useEffect(() => {
    chatRef.current = chatId;
    settledRef.current = new Set();
    itemsRef.current = [];
    endedRef.current = new Map();
    nextTurnIdsRef.current = new Set();
    checkingRef.current = new Set();
  }, [chatId]);

  // Unmounted: a check that was out sets no new timer.
  const mountedRef = useRef(true);
  useEffect(() => {
    const timers = timersRef.current;
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  /** Mark an id as done with and take it off the list. */
  const settle = useCallback(
    id => {
      settledRef.current.add(id);
      updateItems(list => list.filter(item => item.id !== id));
    },
    [updateItems]
  );

  /**
   * Take what the chat's read model says: `maySteer` (absent: the feature is
   * off, read as false) and `pending[]`. Messages being sent stay.
   *
   * With `ended`, the answer `ended.runId` is over and the caller knows what
   * became of what still waited for it (`ended.reason`, one of
   * `STEER_DROP_REASONS`): a message of that answer that `pending[]` no longer
   * lists and that the stored chat does not have as read (a message with its
   * `steerId`) was dropped with that reason. Its frame did not reach this page
   * (a stopped answer's stream closes at once), so its text comes back as a
   * notice instead of going silently. The same holds for every answer
   * {@link checkAfterEnd} was told ended with a reason, whichever read comes
   * first: a read without `ended` never takes such a message off silently.
   *
   * With `since`, the read began at that revision of the list: a message this
   * page listed after it (its answer or its frame came while the read was out)
   * is not known to that read and stays.
   *
   * @param {Object|null} readModel - The body of `GET /api/chats/:chatId`
   * @param {Object} [options]
   * @param {{runId: string, reason: string|null}} [options.ended]
   * @param {number} [options.since] - The revision of the list when the read began
   */
  const adopt = useCallback(
    (readModel, { ended = null, since = null } = {}) => {
      if (!readModel || typeof readModel !== 'object') return;
      const newer = item => since !== null && (item.rev ?? 0) > since;
      setMaySteer(readModel.maySteer === true);
      // `pending[]` lists what waits in the chat's running answer; an item sent
      // to an earlier answer waits there since it was left over.
      const chat = readModel.chat;
      const activeRunId =
        chat?.status === 'running' && typeof chat.activeRunId === 'string'
          ? chat.activeRunId
          : null;
      const known = new Map(itemsRef.current.map(item => [item.id, item]));
      const listed = (Array.isArray(readModel.pending) ? readModel.pending : [])
        .map(item => pendingItemOf(item))
        .filter(item => item && !settledRef.current.has(item.id))
        .map(item => {
          const before = known.get(item.id);
          const waitsIn = activeRunId && activeRunId !== item.runId ? activeRunId : before?.waitsIn;
          // A row keeps the revision it was listed at; one this read lists first
          // is a change of its own, so a read that began earlier keeps it.
          const rev = before ? before.rev : (revisionRef.current += 1);
          return { ...item, ...(waitsIn ? { waitsIn } : {}), ...(rev ? { rev } : {}) };
        });
      const listedIds = new Set(listed.map(item => item.id));
      const reasons = new Map(endedRef.current);
      if (ended?.runId) reasons.set(ended.runId, ended.reason ?? null);
      const endings = [...reasons].map(([runId, reason]) => ({ runId, reason }));
      const notDelivered = [];
      // Taken by the next turn, but not handed on to it yet: still listed.
      const undecided = new Set();
      for (const ending of endings) {
        const result = goneAfterEnd({
          items: itemsRef.current.filter(item => !newer(item)),
          listed,
          readModel,
          ended: ending,
          settled: settledRef.current
        });
        for (const id of result.gone) settledRef.current.add(id);
        for (const id of result.undecided) undecided.add(id);
        notDelivered.push(...result.notDelivered);
      }
      if (notDelivered.length > 0) {
        setDropped(list => [
          ...list,
          ...notDelivered.filter(entry => !list.some(known => known.id === entry.id))
        ]);
        announce(t('chat.steer.announceDropped', 'Your message was not delivered'));
      }
      const next = [
        ...listed,
        ...itemsRef.current.filter(
          item =>
            item.sending ||
            ((newer(item) || undecided.has(item.id)) &&
              !listedIds.has(item.id) &&
              !settledRef.current.has(item.id))
        )
      ];
      // An ended answer nothing waits for any more needs no further settling.
      for (const runId of endedRef.current.keys()) {
        if (!next.some(item => waitsFor(item, runId))) endedRef.current.delete(runId);
      }
      updateItems(next);
    },
    [announce, updateItems, t]
  );

  /**
   * Ask the chat's read model again.
   *
   * @param {Object} [options] - See {@link adopt}
   * @returns {Promise<boolean>} Whether the chat could be read
   */
  const refresh = useCallback(
    async (options = {}) => {
      const requested = chatRef.current;
      if (!requested) return false;
      const since = revisionRef.current;
      try {
        const body = await fetchChat(requested);
        if (chatRef.current === requested) adopt(body, { since, ...options });
        return true;
      } catch {
        // What is listed stays; the next frame or read corrects it.
        return false;
      }
    },
    [adopt]
  );

  /**
   * Send a message into the running answer: read at its next step, or with
   * `mode: 'afterwards'` sent as the next message once it is done.
   *
   * @param {string} runId - The running answer
   * @param {string} text
   * @param {'steer'|'afterwards'} [mode='steer']
   * @returns {Promise<{delivered: boolean, id?: string, error?: Error, chatLeft?: boolean}>}
   *   `delivered: false` without an error: no answer was running to take it (send it
   *   as a new message); `chatLeft`: another chat is on screen since, its text
   *   belongs to none of its fields
   */
  const send = useCallback(
    async (runId, text, mode = 'steer') => {
      const kind = mode === 'afterwards' ? 'send_after' : 'steer';
      const requested = chatRef.current;
      const tempId = `sending-${uuidv4()}`;
      updateItems(list => [
        ...list,
        { id: tempId, runId, kind, text, labelKey: LABEL_KEYS[kind], actions: [], sending: true }
      ]);
      const dropTemp = () => updateItems(list => list.filter(item => item.id !== tempId));
      try {
        const body = await sendHumanEvent(runId, {
          kind: 'steer',
          message: text,
          ...(mode === 'afterwards' ? { mode } : {})
        });
        // Another chat is on screen now: nothing of this one is listed there.
        if (chatRef.current !== requested) {
          return typeof body?.id === 'string'
            ? { delivered: true, id: body.id }
            : { delivered: false, chatLeft: true };
        }
        if (typeof body?.id !== 'string') {
          dropTemp();
          return { delivered: false };
        }
        const id = body.id;
        updateItems(list => {
          const rest = list.filter(item => item.id !== tempId);
          // Already listed by its frame, or already read: nothing to add.
          if (settledRef.current.has(id) || rest.some(item => item.id === id)) return rest;
          const at = list.findIndex(item => item.id === tempId);
          revisionRef.current += 1;
          const entry = {
            id,
            runId,
            kind,
            text,
            labelKey: LABEL_KEYS[kind],
            actions: ['remove'],
            rev: revisionRef.current
          };
          if (at === -1) return [...rest, entry];
          return [...list.slice(0, at), entry, ...list.slice(at + 1)];
        });
        announce(
          kind === 'send_after'
            ? t('chat.steer.announceSendAfter', 'Your message will be sent as the next message')
            : t('chat.steer.announceQueued', 'Your message will be read at the next step')
        );
        // Its answer ended while it was being sent, and the checks after that
        // end are over: one more asks what became of it.
        if (endedRef.current.has(runId) && !checkingRef.current.has(runId)) {
          checkAfterEndRef.current?.(runId, { reason: endedRef.current.get(runId) });
        }
        return { delivered: true, id };
      } catch (error) {
        if (chatRef.current !== requested) return { delivered: false, error, chatLeft: true };
        dropTemp();
        return { delivered: false, error };
      }
    },
    [announce, updateItems, t]
  );

  /**
   * Remove a message that waits. Read already (409 `STEER_ALREADY_APPLIED`):
   * it leaves the list and a toast says so.
   *
   * @param {Object} item - An item of {@link items}
   */
  const remove = useCallback(
    async item => {
      if (!item?.id || item.sending) return;
      const requested = chatRef.current;
      // What it says belongs to the chat it was removed in.
      const here = () => chatRef.current === requested;
      try {
        await removeHumanEvent(item.runId, item.id);
        settle(item.id);
        if (here()) announce(t('chat.steer.announceRemoved', 'Your message was removed'));
      } catch (error) {
        if (error?.status === 409 || error?.code === 'STEER_ALREADY_APPLIED') {
          settle(item.id);
          if (!here()) return;
          showToast({
            id: `steer-read-${item.id}`,
            text: t('chat.steer.alreadyRead', 'Already read by $t(product.nameShort)'),
            icon: 'chat-bubble-left'
          });
        } else if (error?.status === 404) {
          // It no longer waits (the frame that said so did not reach this page):
          // it will not be read, which is what the person asked for.
          settle(item.id);
          if (here()) announce(t('chat.steer.announceRemoved', 'Your message was removed'));
        } else if (here()) {
          showToast({
            id: `steer-remove-${item.id}`,
            text: t(
              'chat.steer.removeFailed',
              'The message could not be removed right now. Please try again.'
            ),
            tone: 'danger'
          });
        }
      }
    },
    [announce, settle, showToast, t]
  );

  /**
   * Take a `steer/*` frame of the chat's stream.
   *
   * @param {Object} envelope - SSE v2 envelope
   */
  const onFrame = useCallback(
    envelope => {
      if (!isSteerFrame(envelope)) return;
      const data = envelope.data || {};
      const id = typeof data.id === 'string' ? data.id : null;
      if (!id) return;
      if (envelope.type === RUN_EVENTS.STEER_QUEUED) {
        if (settledRef.current.has(id)) return;
        const kind = data.kind === 'send_after' ? 'send_after' : 'steer';
        const text = typeof data.text === 'string' ? data.text : '';
        updateItems(list => {
          const listedAt = list.findIndex(item => item.id === id);
          if (listedAt !== -1) {
            // Moved into the next turn's run (the answer it was sent to left it
            // over): it now waits for that answer, and is still removed under
            // the run it was sent to.
            const item = list[listedAt];
            if (!envelope.runId || waitsFor(item, envelope.runId)) return list;
            return list.map((entry, at) =>
              at === listedAt ? { ...entry, waitsIn: envelope.runId } : entry
            );
          }
          revisionRef.current += 1;
          const entry = {
            id,
            runId: envelope.runId,
            kind,
            text,
            labelKey: LABEL_KEYS[kind],
            actions: ['remove'],
            rev: revisionRef.current
          };
          // The message this page is sending: its frame came before its answer.
          const at = list.findIndex(
            item => item.sending && item.kind === kind && item.text === text
          );
          if (at === -1) return [...list, entry];
          return [...list.slice(0, at), { ...entry, runId: list[at].runId }, ...list.slice(at + 1)];
        });
        return;
      }
      // A message sent as the next turn's question is done with, unless that
      // turn does not start: its drop still gives the text back, once.
      const asNextTurn = nextTurnIdsRef.current.has(id);
      if (
        settledRef.current.has(id) &&
        !(asNextTurn && envelope.type === RUN_EVENTS.STEER_DROPPED)
      ) {
        return;
      }
      nextTurnIdsRef.current.delete(id);
      settle(id);
      if (envelope.type === RUN_EVENTS.STEER_APPLIED) {
        const nextTurn = typeof data.nextRunId === 'string';
        if (nextTurn) nextTurnIdsRef.current.add(id);
        announce(
          nextTurn
            ? t('chat.steer.announceSentNext', 'Your message was sent as the next message')
            : t('chat.steer.announceRead', '$t(product.nameShort) read your message')
        );
        return;
      }
      // Dropped: removed by the person says nothing more; anything else gives the text back.
      if (data.reason === 'removed' || typeof data.text !== 'string' || !data.text) return;
      setDropped(list =>
        list.some(entry => entry.id === id)
          ? list
          : [...list, { id, text: data.text, reason: data.reason || null }]
      );
      announce(t('chat.steer.announceDropped', 'Your message was not delivered'));
    },
    [announce, updateItems, settle, t]
  );

  /**
   * Whether messages sent into `runId` still wait for the frame that says what
   * became of them.
   *
   * @param {string} runId
   * @returns {boolean}
   */
  const hasWaitingFor = useCallback(
    runId => itemsRef.current.some(item => waitsFor(item, runId) && !item.sending),
    []
  );

  /**
   * The answer `runId` ended: when messages sent into it are still listed a
   * moment later (their frame did not reach this page), ask the read model.
   * With `reason` (the person stopped the answer: `run_stopped`), what the read
   * model no longer lists was dropped for it and comes back as a notice. A
   * message still being sent into it is waited for (its answer can come after
   * the end), and a message that moved into the next turn's run counts for that run.
   *
   * @param {string} runId
   * @param {Object} [options]
   * @param {string} [options.reason] - What became of what still waited, when the caller knows.
   */
  const checkAfterEnd = useCallback(
    (runId, { reason = null } = {}) => {
      // A message still being sent counts: its answer can come after the end
      // (the person pressed Stop right after sending), and its item then waits too.
      const anyFor = () => itemsRef.current.some(item => waitsFor(item, runId));
      if (!anyFor()) return;
      // A known reason is never replaced by an ordinary end of the same answer.
      if (reason || !endedRef.current.has(runId)) endedRef.current.set(runId, reason || null);
      const requested = chatRef.current;
      const done = () => checkingRef.current.delete(runId);
      const arm = checks => {
        if (!mountedRef.current) return done();
        checkingRef.current.add(runId);
        const timer = setTimeout(() => {
          timersRef.current.delete(timer);
          if (chatRef.current !== requested || !anyFor()) return done();
          const sending = itemsRef.current.some(item => waitsFor(item, runId) && item.sending);
          if (sending && checks < MAX_SETTLE_CHECKS) {
            arm(checks + 1);
            return;
          }
          // Not armed while the read is out: a send that finishes now is in
          // this read or arms a check of its own.
          done();
          void refresh({ ended: { runId, reason: endedRef.current.get(runId) ?? reason } }).then(
            () => {
              // Still listed: the server has not settled the answer yet; look again.
              if (
                chatRef.current === requested &&
                anyFor() &&
                checks < MAX_SETTLE_CHECKS &&
                !checkingRef.current.has(runId)
              ) {
                arm(checks + 1);
              }
            }
          );
        }, SETTLE_CHECK_MS);
        timersRef.current.add(timer);
      };
      arm(1);
    },
    [refresh]
  );
  checkAfterEndRef.current = checkAfterEnd;

  /**
   * Give a text back as a notice with "Copy to input": a message whose send was
   * refused while something new was typed in its place.
   *
   * @param {string} text
   */
  const giveBack = useCallback(text => {
    if (!text) return;
    const id = `not-sent-${uuidv4()}`;
    setDropped(list => [...list, { id, text, reason: 'not_sent' }]);
  }, []);

  /**
   * The revision of the list now: a caller that reads the chat itself passes it
   * to {@link adopt} as `since`, so its read never takes off what was listed
   * while it was out.
   *
   * @returns {number}
   */
  const revision = useCallback(() => revisionRef.current, []);

  /** Close the notice of a message that was not delivered. */
  const dismissDropped = useCallback(id => {
    setDropped(list => list.filter(entry => entry.id !== id));
  }, []);

  return useMemo(
    () => ({
      items,
      dropped,
      maySteer,
      full: items.length >= MAX_WAITING_MESSAGES,
      adopt,
      refresh,
      send,
      remove,
      onFrame,
      hasWaitingFor,
      checkAfterEnd,
      giveBack,
      revision,
      dismissDropped
    }),
    [
      items,
      dropped,
      maySteer,
      adopt,
      refresh,
      send,
      remove,
      onFrame,
      hasWaitingFor,
      checkAfterEnd,
      giveBack,
      revision,
      dismissDropped
    ]
  );
}

export default useRunSteering;
