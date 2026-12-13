// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { searchIFinderDocuments } from '../../../api/endpoints/ifinderBrowser';
import { browserErrorOf, MAX_RESTORE_DOCUMENT_IDS } from '../contract';
import { SELECTION_CAP, SELECTION_WRITE_THROTTLE_MS } from '../config';
import { shortPathOf } from '../format';
import {
  getSelectionStorage,
  readSelection,
  removeOtherUsersSelections,
  removeSelection,
  writeSelection
} from '../selectionStorage';

/**
 * @typedef {Object} SelectionEntry
 * @property {string} documentId
 * @property {string|null} profile - The profile the document was found in.
 * @property {string} title - In memory only; never stored.
 * @property {string|null} fileName
 * @property {string} fileType
 * @property {number|null} sizeBytes
 * @property {string[]} path - At most three levels.
 */

/**
 * @typedef {Object} RestoreOutcome
 * @property {number} restored - Entries selected again.
 * @property {number} unavailable - Stored ids iFinder did not return to the current user
 *   (deleted, or no longer readable); never named.
 * @property {number} droppedProfiles - Entries of a profile the user can no longer search in.
 * @property {number} refusedForRoom - Entries iFinder returned that did not fit into the room
 *   left (destination room, the cap of 200).
 * @property {import('../contract').IFinderBrowserError|null} error - The restore failed; the
 *   offer stays.
 * @property {boolean} cancelled - The restore was dropped: the user or the destination changed
 *   while it ran, the hook unmounted, or `signal` aborted. Nothing was changed; show nothing.
 */

/** A restore that changed nothing. */
const NOTHING_RESTORED = Object.freeze({
  restored: 0,
  unavailable: 0,
  droppedProfiles: 0,
  refusedForRoom: 0,
  error: null,
  cancelled: false
});

/**
 * Whether the user may tick a hit at all, whatever the room left: not when it
 * is already in the project, and not when the server marked it
 * `selectable: false` (its document id can be neither restored nor added to a
 * project, as with ids from iFinder's Indexing API or Confluence Data Center).
 * The server decides `selectable`; the client never checks the id itself.
 *
 * @param {import('../contract').IFinderHit} hit
 * @returns {boolean}
 *
 * @example
 * canSelectHit({ documentId: 'd1', selectable: true, inProject: null }); // → true
 * canSelectHit({ documentId: 'd2', selectable: false, inProject: null }); // → false
 */
export function canSelectHit(hit) {
  return Boolean(hit) && !hit.inProject && hit.selectable !== false;
}

/** A hit as a selection entry: only what the selection bar, popover and review show. */
export function entryOf(hit, profile) {
  return {
    documentId: hit.documentId,
    profile: profile ?? null,
    title: typeof hit.title === 'string' ? hit.title : '',
    fileName: hit.fileName ?? null,
    fileType: hit.fileType ?? 'other',
    sizeBytes: hit.sizeBytes ?? null,
    path: shortPathOf(hit.path)
  };
}

/** Split a list into chunks of `size`. */
function chunksOf(list, size) {
  const chunks = [];
  for (let index = 0; index < list.length; index += size)
    chunks.push(list.slice(index, index + size));
  return chunks;
}

/** A restore that was dropped: a new object each time, as callers may keep it. */
function cancelledRestore() {
  return { ...NOTHING_RESTORED, cancelled: true };
}

/**
 * The outcome of a restore whose E3 call failed: the error when it is one the
 * browser shows, else `cancelled` (an abort shows nothing).
 *
 * @param {import('../contract').IFinderBrowserError|null} error - What `browserErrorOf` made of the thrown value.
 * @returns {RestoreOutcome}
 */
function failedRestoreOf(error) {
  return error ? { ...NOTHING_RESTORED, error } : cancelledRestore();
}

/**
 * The stored document ids by the profile to ask for them. An entry without a
 * profile goes to the listing's default; one whose profile the listing does not
 * offer (or with no profile at all) is dropped and counted.
 *
 * @param {{documentId: string, profile: string|null}[]} storedEntries
 * @param {import('../contract').IFinderProfileListing|null|undefined} listing
 * @returns {{byProfile: Map<string, string[]>, droppedProfiles: number}}
 */
function groupStoredByProfile(storedEntries, listing) {
  const usable = new Set((listing?.items ?? []).map(item => item.id));
  const byProfile = new Map();
  let droppedProfiles = 0;
  for (const entry of storedEntries) {
    const profile = entry.profile ?? listing?.defaultProfile ?? null;
    if (!profile || !usable.has(profile)) {
      droppedProfiles += 1;
      continue;
    }
    if (!byProfile.has(profile)) byProfile.set(profile, []);
    byProfile.get(profile).push(entry.documentId);
  }
  return { byProfile, droppedProfiles };
}

/**
 * The E3 calls of a restore, in order: one per profile and per
 * {@link MAX_RESTORE_DOCUMENT_IDS} ids.
 *
 * @param {Map<string, string[]>} byProfile
 * @returns {{profile: string, documentIds: string[]}[]}
 */
function restoreRequestsOf(byProfile) {
  const requests = [];
  for (const [profile, ids] of byProfile) {
    for (const documentIds of chunksOf(ids, MAX_RESTORE_DOCUMENT_IDS)) {
      requests.push({ profile, documentIds });
    }
  }
  return requests;
}

/**
 * Sort the hits of one E3 answer: hits that were not asked for, or that an
 * earlier answer already named, are skipped; a hit already in the project is
 * counted; a hit marked `selectable: false` is left out (it counts as
 * unavailable); every other hit becomes an entry of `profile`. Adds each hit
 * it takes to `seen`.
 *
 * @param {import('../contract').IFinderHit[]} items - The answer's hits.
 * @param {string[]} documentIds - The ids the call asked for.
 * @param {string} profile
 * @param {Set<string>} seen - Ids taken from earlier answers; updated.
 * @returns {{entries: SelectionEntry[], inProject: number}}
 */
function sortRestoredHits(items, documentIds, profile, seen) {
  const asked = new Set(documentIds);
  const entries = [];
  let inProject = 0;
  for (const hit of items) {
    if (!asked.has(hit.documentId) || seen.has(hit.documentId)) continue;
    seen.add(hit.documentId);
    if (hit.inProject) inProject += 1;
    // A hit that may not be selected is not restored; it counts as unavailable.
    else if (hit.selectable !== false) entries.push(entryOf(hit, profile));
  }
  return { entries, inProject };
}

/**
 * Add entries to a selection in order, as many as `cap` allows. Entries already
 * selected are skipped and not counted.
 *
 * @param {Map<string, SelectionEntry>} current - Left unchanged.
 * @param {SelectionEntry[]} candidates
 * @param {number} cap - The most entries the selection may hold.
 * @returns {{next: Map<string, SelectionEntry>, added: number, refusedForRoom: number}}
 */
function addWithinCap(current, candidates, cap) {
  const next = new Map(current);
  let added = 0;
  let refusedForRoom = 0;
  for (const entry of candidates) {
    if (next.has(entry.documentId)) continue;
    if (next.size >= cap) {
      refusedForRoom += 1;
      continue;
    }
    next.set(entry.documentId, entry);
    added += 1;
  }
  return { next, added, refusedForRoom };
}

/**
 * The documents the user has ticked, across pages and profiles (frontend.md
 * 1.5, plan decision 10, controls C35/C36).
 *
 * In memory, an entry holds what the screen shows (title, file type, size,
 * folder). In `sessionStorage` (`selectionStorage.js`) only document ids and
 * profile ids are written, throttled to one write per 500 ms, and only while
 * no restore offer is pending (the offer must not be overwritten before the
 * user answers it).
 *
 * - Keyed by `documentId`: the first profile wins.
 * - `room`: the destination's free places. A tick beyond them is refused
 *   (`toggle` returns `'refused'`); so is one beyond {@link SELECTION_CAP}.
 * - A hit marked `selectable: false` is never selected: `toggle` returns
 *   `'unselectable'` and `addMany` skips it without counting it.
 * - `clear()` returns a token for `undoClear(token)`.
 * - **Restore.** When the browser opens and a stored selection of the same user
 *   younger than 8 hours exists, `restoreOffer` is `{ count }`: a number, no
 *   titles. Nothing is selected until `acceptRestore()`, which asks iFinder
 *   again with E3 `documentIds` as the current user. Ids that do not come back
 *   are counted as unavailable and never shown.
 * - **User change.** Keys of every other user are removed when the hook mounts
 *   and when `userId` changes; the in-memory selection of the previous user is
 *   dropped too, and so is a storage write the throttle still holds for them.
 *   A restore still running for the previous user or destination changes
 *   nothing when it answers (`cancelled`).
 * - **No user id** (`undefined`, `null`, `''`): the selection lives in memory
 *   only; storage is neither read nor written nor cleaned up.
 * - Blocked or full storage: the selection lives in memory, without an error.
 *
 * @param {Object} options
 * @param {string} options.userId - The signed-in user's id; anything but a non-empty string
 *   keeps the selection in memory only.
 * @param {string} options.destinationKey - `project:<id>`, `adminProject:<id>`.
 * @param {{remaining: number}|null} [options.room] - Free places of the destination.
 * @param {Storage|null} [options.storage] - Defaults to the tab's `sessionStorage`.
 * @returns {Object} The selection; see the members below.
 */
export function useSelection({ userId, destinationKey, room = null, storage: given }) {
  const storable = typeof userId === 'string' && userId.length > 0;
  const storage = useMemo(() => {
    if (!storable) return null;
    return given === undefined ? getSelectionStorage() : given;
  }, [given, storable]);
  const [entries, setEntries] = useState(() => new Map());
  const [restoreOffer, setRestoreOffer] = useState(null);
  const [owner, setOwner] = useState(null);
  const clearedRef = useRef(new Map());
  const writeTimerRef = useRef(null);
  const lastWriteRef = useRef(0);
  const pendingWriteRef = useRef(null);
  const offerRef = useRef(null);

  const ownerKey = `${userId}\u0000${destinationKey}`;
  /** The owner of this render, read after an `await` and by a throttled write. */
  const ownerKeyRef = useRef(ownerKey);
  ownerKeyRef.current = ownerKey;
  const mountedRef = useRef(true);

  const flush = useCallback(() => {
    clearTimeout(writeTimerRef.current);
    writeTimerRef.current = null;
    const pending = pendingWriteRef.current;
    if (!pending) return;
    pendingWriteRef.current = null;
    // A write held for a previous user or destination is never written.
    if (pending.ownerKey !== ownerKeyRef.current) return;
    // Removing an empty selection is not a write the throttle counts: the
    // first tick after it is stored at once.
    if (pending.entries.length > 0) lastWriteRef.current = Date.now();
    writeSelection(storage, pending.userId, pending.destinationKey, pending.entries);
  }, [storage]);

  /** Write the pending selection after `wait` ms, unless a write is already scheduled. */
  const scheduleFlush = useCallback(
    wait => {
      if (!writeTimerRef.current) writeTimerRef.current = setTimeout(flush, wait);
    },
    [flush]
  );

  // Persist ids and profiles, throttled; an empty selection is removed at once.
  useEffect(() => {
    if (owner !== ownerKey || offerRef.current) return;
    const list = [...entries.values()];
    pendingWriteRef.current = { ownerKey, userId, destinationKey, entries: list };
    if (list.length === 0) {
      flush();
      return;
    }
    const wait = SELECTION_WRITE_THROTTLE_MS - (Date.now() - lastWriteRef.current);
    if (wait <= 0) flush();
    else scheduleFlush(wait);
  }, [entries, owner, ownerKey, userId, destinationKey, flush, scheduleFlush]);

  // Unmount or a new storage: write what is pending (this also clears the timer).
  useEffect(() => flush, [flush]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const count = entries.size;
  const roomLeft = room && Number.isFinite(room.remaining) ? Math.max(0, room.remaining) : Infinity;
  const remaining = Math.max(0, Math.min(roomLeft, SELECTION_CAP) - count);

  // The latest selection and room, so the actions below stay stable across
  // renders (rows are memoised) and two actions in one event see each other.
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const capRef = useRef(0);
  capRef.current = Math.min(roomLeft, SELECTION_CAP);

  const commit = useCallback(next => {
    entriesRef.current = next;
    setEntries(next);
  }, []);

  // A new user or destination: forget the old selection, remove other users'
  // keys, and offer what this user stored for this destination. An effect, not
  // state derived during render: it reads and cleans up sessionStorage.
  /* eslint-disable @eslint-react/set-state-in-effect */
  useEffect(() => {
    // A write still held for the previous owner goes with them.
    clearTimeout(writeTimerRef.current);
    writeTimerRef.current = null;
    pendingWriteRef.current = null;
    removeOtherUsersSelections(storage, userId);
    const stored = readSelection(storage, userId, destinationKey);
    offerRef.current = stored;
    setRestoreOffer(stored ? { count: stored.entries.length } : null);
    commit(new Map());
    clearedRef.current = new Map();
    setOwner(ownerKey);
  }, [commit, storage, userId, destinationKey, ownerKey]);
  /* eslint-enable @eslint-react/set-state-in-effect */

  const has = useCallback(documentId => entries.has(documentId), [entries]);

  /**
   * Tick or untick a hit. A hit marked `selectable: false` is never added.
   *
   * @param {import('../contract').IFinderHit} hit
   * @param {string|null} profile
   * @returns {'added'|'removed'|'refused'|'unselectable'}
   */
  const toggle = useCallback(
    (hit, profile) => {
      const current = entriesRef.current;
      const next = new Map(current);
      if (current.has(hit.documentId)) {
        next.delete(hit.documentId);
        commit(next);
        return 'removed';
      }
      if (hit.selectable === false) return 'unselectable';
      if (current.size >= capRef.current) return 'refused';
      next.set(hit.documentId, entryOf(hit, profile));
      commit(next);
      return 'added';
    },
    [commit]
  );

  /**
   * Select several hits (a page, a range), as many as there is room for, in order.
   * A hit marked `selectable: false` is skipped and counted nowhere.
   *
   * @param {import('../contract').IFinderHit[]} hits
   * @param {string|null} profile
   * @returns {{added: number, refusedForRoom: number}}
   */
  const addMany = useCallback(
    (hits, profile) => {
      const next = new Map(entriesRef.current);
      let added = 0;
      let refusedForRoom = 0;
      for (const hit of hits) {
        if (hit.selectable === false || next.has(hit.documentId)) continue;
        if (next.size >= capRef.current) {
          refusedForRoom += 1;
          continue;
        }
        next.set(hit.documentId, entryOf(hit, profile));
        added += 1;
      }
      if (added > 0) commit(next);
      return { added, refusedForRoom };
    },
    [commit]
  );

  const remove = useCallback(
    documentId => {
      if (!entriesRef.current.has(documentId)) return;
      const next = new Map(entriesRef.current);
      next.delete(documentId);
      commit(next);
    },
    [commit]
  );

  /**
   * Take several documents out of the selection at once: the ones an add has
   * put into the project (plan S6c: "the 9 leave the selection"), or the
   * failed ones the user gives up on. Ids that are not selected are ignored.
   *
   * @param {Iterable<string>} documentIds
   * @returns {number} How many entries were removed.
   */
  const removeMany = useCallback(
    documentIds => {
      const next = new Map(entriesRef.current);
      let removed = 0;
      for (const documentId of documentIds) {
        if (next.delete(documentId)) removed += 1;
      }
      if (removed > 0) commit(next);
      return removed;
    },
    [commit]
  );

  /** Empty the selection; the returned token undoes it. */
  const clear = useCallback(() => {
    const token = Symbol('cleared');
    clearedRef.current.set(token, entriesRef.current);
    commit(new Map());
    return token;
  }, [commit]);

  const undoClear = useCallback(
    token => {
      const previous = clearedRef.current.get(token);
      if (!previous) return false;
      clearedRef.current.delete(token);
      commit(new Map(previous));
      return true;
    },
    [commit]
  );

  /** Empty the selection and its stored copy for good (after an add, on "Discard"). */
  const reset = useCallback(() => {
    clearedRef.current = new Map();
    offerRef.current = null;
    setRestoreOffer(null);
    commit(new Map());
    removeSelection(storage, userId, destinationKey);
  }, [commit, storage, userId, destinationKey]);

  /** Decline the restore offer: the stored copy goes; what is selected now is stored instead. */
  const dismissRestore = useCallback(() => {
    offerRef.current = null;
    setRestoreOffer(null);
    removeSelection(storage, userId, destinationKey);
    commit(new Map(entriesRef.current));
  }, [commit, storage, userId, destinationKey]);

  /**
   * Select the stored documents again, as the current user: E3 with
   * `{ q: '', documentIds, facets: false }` plus `profileId`, `projectId` and
   * `lang`, one call per profile (and per 200 ids). Only what iFinder
   * returns is selected, with the title it returns now; a document already in
   * the project is left out without counting as unavailable; a document named
   * twice in the answer counts once; what does not fit into the room left is
   * counted (`refusedForRoom`).
   *
   * The restore belongs to the user and destination it started for: when
   * either changes while it runs, or the hook unmounts, or `signal` aborts, it
   * changes nothing and returns `cancelled: true`.
   *
   * @param {Object} options
   * @param {import('../contract').IFinderProfileListing|null} options.listing - Entries of a
   *   profile not listed here are dropped and counted.
   * @param {string|null} [options.projectId]
   * @param {string} [options.lang]
   * @param {AbortSignal} [options.signal]
   * @returns {Promise<RestoreOutcome>}
   */
  const acceptRestore = useCallback(
    async ({ listing, projectId = null, lang, signal } = {}) => {
      const stored = offerRef.current;
      if (!stored) return NOTHING_RESTORED;
      const owner = ownerKeyRef.current;
      const stale = () =>
        ownerKeyRef.current !== owner || !mountedRef.current || signal?.aborted === true;
      const { byProfile, droppedProfiles } = groupStoredByProfile(stored.entries, listing);

      const found = [];
      const seen = new Set();
      let inProject = 0;
      try {
        for (const { profile, documentIds } of restoreRequestsOf(byProfile)) {
          // A restore is a lookup: exactly these members, no filters, sort or cursor
          // (the server refuses them beside documentIds, NOT_WITH_DOCUMENT_IDS).
          const page = await searchIFinderDocuments({
            profileId: profile,
            q: '',
            documentIds,
            facets: false,
            projectId: projectId || undefined,
            lang,
            signal
          });
          if (stale()) return cancelledRestore();
          const answer = sortRestoredHits(page.items, documentIds, profile, seen);
          found.push(...answer.entries);
          inProject += answer.inProject;
        }
      } catch (caught) {
        if (stale()) return cancelledRestore();
        return failedRestoreOf(browserErrorOf(caught));
      }

      const asked = stored.entries.length - droppedProfiles;
      const unavailable = Math.max(0, asked - found.length - inProject);
      offerRef.current = null;
      setRestoreOffer(null);
      const {
        next,
        added: restored,
        refusedForRoom
      } = addWithinCap(entriesRef.current, found, capRef.current);
      commit(next);
      return { ...NOTHING_RESTORED, restored, unavailable, droppedProfiles, refusedForRoom };
    },
    [commit]
  );

  const list = useMemo(() => [...entries.values()], [entries]);
  const profiles = useMemo(
    () => [...new Set(list.map(entry => entry.profile).filter(Boolean))],
    [list]
  );

  return {
    entries: list,
    count,
    profiles,
    remaining,
    has,
    toggle,
    addMany,
    remove,
    removeMany,
    clear,
    undoClear,
    reset,
    restoreOffer,
    acceptRestore,
    dismissRestore
  };
}
