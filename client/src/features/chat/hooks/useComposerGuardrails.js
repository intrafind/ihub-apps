// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * The API of the browser check, loaded on first use: every composer has this
 * hook, and most installations have no guardrail with a browser check.
 */
const loadApi = () => import('../../../api/endpoints/guardrails');
import createComposerGuardrailWorker from '../workers/createComposerGuardrailWorker';
import {
  addEntityFindings,
  checkComposerText,
  hasCustomPattern,
  usesEntityModel
} from '../utils/composerGuardrails';
import {
  dropUnusedPiiModel,
  findEntities,
  loadPiiModel,
  reportLateModel,
  retainPiiModel
} from '../utils/piiModel';
import { knownValueFindings } from '../utils/browserMasks';

/** Wait after the last key before the text is checked. */
export const COMPOSER_CHECK_DEBOUNCE_MS = 300;
/** Longest a check in the worker may take; then it is stopped. */
export const WORKER_TIMEOUT_MS = 1000;
/** Longest a message being sent waits for the entity model (#4437). */
export const SEND_WAIT_MS = 500;
/** While typing, what the patterns found shows after this long, without the model. */
const TYPING_WAIT_MS = 400;

const NONE = Object.freeze([]);

/** The guardrails without an admin's own patterns: what runs on the page after a timeout. */
function withoutCustomPatterns(guardrails) {
  return guardrails.map(guardrail => ({
    ...guardrail,
    detectors: guardrail.detectors.filter(detector => detector?.type !== 'regex')
  }));
}

/**
 * The browser check of the content guardrails for one composer (#4432,
 * level 1).
 *
 * Fetches the guardrails whose browser check is on for this app and model,
 * checks the text 300 ms after the last key, and says what the guardrails in
 * active mode found (`found`: kinds and counts, for the line under the
 * field). `check(text)` checks a text now, for the moment it is sent;
 * `report(items)` tells the server what the person did (kinds only).
 *
 * A guardrail with an admin's own pattern is checked in a worker, which is
 * stopped after a second; its other detectors then run on the page, and its
 * own patterns do not run at all.
 *
 * A guardrail with `entities` is also checked by the entity model in the
 * browser (#4437, `utils/piiModel.js`), which loads once a person starts to
 * write (`prepare`, or the first text). A message being sent waits for it
 * {@link SEND_WAIT_MS} at most.
 *
 * Nothing here decides whether a message may go: the server check always runs.
 *
 * @param {Object} params
 * @param {string|null} params.appId
 * @param {string|null} params.modelId
 * @param {string} [params.language]
 * @param {string} params.text - The text of the composer
 * @param {boolean} [params.enabled=true]
 * @param {string|null} [params.maskScope] - The chat whose masked values are found again
 * @returns {{
 *   guardrails: Object[],
 *   byId: Map<string, Object>,
 *   found: Record<string, number>|null,
 *   check: (text: string) => Promise<Array<{id: string, findings: Object[], kinds: Object}>>,
 *   report: (items: Object[]) => void,
 *   prepare: () => void
 * }}
 */
export default function useComposerGuardrails({
  appId,
  modelId,
  language,
  text,
  enabled = true,
  maskScope = null
}) {
  // Kept with the app, model and language they were loaded for: while the
  // guardrails of another model load, the previous ones are not used.
  const [loaded, setLoaded] = useState({ key: null, guardrails: NONE, browserModel: null });
  const key = `${appId ?? ''}|${modelId ?? ''}|${language ?? ''}`;
  const guardrails = enabled && appId && loaded.key === key ? loaded.guardrails : NONE;
  const browserModel = guardrails === NONE ? null : loaded.browserModel;
  const [found, setFound] = useState(null);
  const workerRef = useRef(null);
  const pendingRef = useRef(new Map());
  const nextIdRef = useRef(0);
  // The browser has no worker: the admin's own patterns do not run.
  const noWorkerRef = useRef(false);

  useEffect(() => {
    if (!enabled || !appId) return undefined;
    let cancelled = false;
    loadApi()
      .then(api => api.fetchGuardrailClientConfig({ appId, modelId, language }))
      .then(config => {
        if (!cancelled) {
          setLoaded({
            key,
            guardrails: config.guardrails.length ? config.guardrails : NONE,
            browserModel: config.browserModel || null
          });
        }
      })
      // No browser check is no harm: the server checks every message.
      .catch(() => !cancelled && setLoaded({ key, guardrails: NONE, browserModel: null }));
    return () => {
      cancelled = true;
    };
  }, [enabled, appId, modelId, language, key]);

  const byId = useMemo(
    () => new Map(guardrails.map(guardrail => [guardrail.id, guardrail])),
    [guardrails]
  );
  const needsWorker = useMemo(() => guardrails.some(hasCustomPattern), [guardrails]);
  const hasActive = useMemo(
    () => guardrails.some(guardrail => guardrail.mode === 'active'),
    [guardrails]
  );

  const entityKinds = useMemo(
    () => [
      ...new Set(guardrails.filter(usesEntityModel).flatMap(guardrail => guardrail.entities.kinds))
    ],
    [guardrails]
  );

  // The entity model (#4437) loads when the person clicks into the composer or
  // writes, not with the page: many pages are only read.
  const [started, setStarted] = useState(false);
  const prepare = useCallback(() => setStarted(true), []);
  const writing = started || Boolean(text?.trim());
  // Counts up when the model is ready, so a text typed meanwhile is read.
  const [modelReady, setModelReady] = useState(0);
  const modelVersion = browserModel?.version ?? null;
  const browserModelRef = useRef(browserModel);
  browserModelRef.current = browserModel;
  const configLoaded = loaded.key === key;
  useEffect(() => {
    // Switched off, or no guardrail here uses it: it ends now, not a minute later.
    if (configLoaded && !modelVersion) dropUnusedPiiModel();
  }, [configLoaded, modelVersion]);
  useEffect(() => {
    if (!modelVersion || !writing) return undefined;
    let cancelled = false;
    const release = retainPiiModel(browserModelRef.current);
    const load = () =>
      loadPiiModel().then(() => {
        if (!cancelled) setModelReady(count => count + 1);
      });
    let cancelIdle = () => {};
    // Safari has no idle callback.
    if (typeof window.requestIdleCallback === 'function') {
      const idle = window.requestIdleCallback(load, { timeout: 2000 });
      cancelIdle = () => window.cancelIdleCallback(idle);
    } else {
      load();
    }
    return () => {
      cancelled = true;
      cancelIdle();
      release();
    };
  }, [modelVersion, writing]);

  const stopWorker = useCallback(() => {
    workerRef.current?.terminate();
    workerRef.current = null;
    for (const settle of pendingRef.current.values()) settle(null);
    pendingRef.current.clear();
  }, []);

  useEffect(() => stopWorker, [stopWorker]);

  /** Check in the worker; `null` when there is none, it failed or it took too long. */
  const checkInWorker = useCallback(
    (value, list) =>
      new Promise(resolve => {
        if (!workerRef.current) {
          workerRef.current = createComposerGuardrailWorker();
          if (!workerRef.current) {
            noWorkerRef.current = true;
            resolve(null);
            return;
          }
          workerRef.current.onmessage = ({ data }) => {
            const settle = pendingRef.current.get(data?.id);
            pendingRef.current.delete(data?.id);
            settle?.(data?.error ? null : data.results);
          };
          workerRef.current.onerror = () => stopWorker();
        }
        const id = (nextIdRef.current += 1);
        const timer = setTimeout(() => {
          // A pattern that takes this long would freeze any page: stop it.
          if (pendingRef.current.has(id)) stopWorker();
        }, WORKER_TIMEOUT_MS);
        pendingRef.current.set(id, results => {
          clearTimeout(timer);
          resolve(results);
        });
        workerRef.current.postMessage({ id, text: value, guardrails: list });
      }),
    [stopWorker]
  );

  /** What the patterns find; `skipped`: an admin's own patterns did not run. */
  const checkPatterns = useCallback(
    async value => {
      if (guardrails.length === 0 || typeof value !== 'string' || !value.trim()) {
        return { results: [], skipped: false };
      }
      if (!needsWorker) return { results: checkComposerText(value, guardrails), skipped: false };
      const results = noWorkerRef.current ? null : await checkInWorker(value, guardrails);
      if (results) return { results, skipped: false };
      // Without the worker (none in this browser, failed, too slow) an
      // admin's own patterns never run on the page, where one could freeze
      // it.
      return {
        results: checkComposerText(value, withoutCustomPatterns(guardrails)),
        skipped: true
      };
    },
    [guardrails, needsWorker, checkInWorker]
  );

  /** The patterns and what the entity model finds in time; `complete`: it read all of the text. */
  const checkAll = useCallback(
    async (value, options) => {
      const [patterns, entities] = await Promise.all([
        checkPatterns(value),
        entityKinds.length > 0 && value?.trim()
          ? findEntities(value, options)
          : { found: [], complete: true }
      ]);
      const known = entityKinds.length > 0 ? knownValueFindings(value, maskScope, entityKinds) : [];
      const results = addEntityFindings(
        patterns.results,
        value,
        [...known, ...entities.found],
        guardrails
      );
      // What was found is then not all there is: Send masked is not offered
      // for it (`browserRefusalOf`).
      const partial = guardrail =>
        (patterns.skipped && hasCustomPattern(guardrail)) ||
        (entities.unread === true && usesEntityModel(guardrail));
      // Also when another guardrail is the partial one: it may have found
      // nothing yet, and the masked message is sent for all of them.
      const incomplete = guardrails.some(
        guardrail =>
          guardrail.mode === 'active' &&
          ['warn', 'block'].includes(guardrail.action) &&
          partial(guardrail)
      );
      return {
        results: incomplete ? results.map(result => ({ ...result, complete: false })) : results,
        complete: entities.complete
      };
    },
    [checkPatterns, entityKinds, guardrails, maskScope]
  );

  const check = useCallback(
    async value => {
      const { results, complete } = await checkAll(value, { waitMs: SEND_WAIT_MS });
      if (!complete) reportLateModel();
      return results;
    },
    [checkAll]
  );

  useEffect(() => {
    // In test mode too: what the model read while typing is not read again on send.
    if ((!hasActive && entityKinds.length === 0) || !text?.trim()) return undefined;
    let cancelled = false;
    const changed = new AbortController();
    const show = results => {
      if (cancelled) return;
      const kinds = {};
      for (const result of results) {
        if (byId.get(result.id)?.mode !== 'active') continue;
        for (const [kind, count] of Object.entries(result.kinds)) {
          kinds[kind] = (kinds[kind] || 0) + count;
        }
      }
      setFound(Object.keys(kinds).length ? kinds : null);
    };
    const timer = setTimeout(async () => {
      const { signal } = changed;
      const first = await checkAll(text, { waitMs: TYPING_WAIT_MS, signal });
      show(first.results);
      if (first.complete || cancelled) return;
      show((await checkAll(text, { signal })).results);
    }, COMPOSER_CHECK_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      changed.abort();
      clearTimeout(timer);
    };
  }, [text, hasActive, entityKinds, byId, checkAll, modelReady]);

  const report = useCallback(
    items => {
      const list = (items || []).map(item => ({
        ...item,
        ...(appId ? { appId } : {}),
        ...(modelId ? { modelId } : {})
      }));
      // A lost report loses a count, nothing else.
      loadApi()
        .then(api => api.reportGuardrailBrowserEvents(list))
        .catch(() => {});
    },
    [appId, modelId]
  );

  // A finding of an earlier text is not shown for an empty field.
  const shown = hasActive && text?.trim() ? found : null;
  return { guardrails, byId, found: shown, check, report, prepare };
}
