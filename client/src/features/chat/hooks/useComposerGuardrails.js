// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * The API of the browser check, loaded on first use: every composer has this
 * hook, and most installations have no guardrail with a browser check.
 */
const loadApi = () => import('../../../api/endpoints/guardrails');
import createComposerGuardrailWorker from '../workers/createComposerGuardrailWorker';
import { checkComposerText, hasCustomPattern } from '../utils/composerGuardrails';

/** Wait after the last key before the text is checked. */
export const COMPOSER_CHECK_DEBOUNCE_MS = 300;
/** Longest a check in the worker may take; then it is stopped. */
export const WORKER_TIMEOUT_MS = 1000;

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
 * own patterns do not run at all. Nothing
 * here decides whether a message may go: the server check always runs.
 *
 * @param {Object} params
 * @param {string|null} params.appId
 * @param {string|null} params.modelId
 * @param {string} [params.language]
 * @param {string} params.text - The text of the composer
 * @param {boolean} [params.enabled=true]
 * @returns {{
 *   guardrails: Object[],
 *   byId: Map<string, Object>,
 *   found: Record<string, number>|null,
 *   check: (text: string) => Promise<Array<{id: string, findings: Object[], kinds: Object}>>,
 *   report: (items: Object[]) => void
 * }}
 */
export default function useComposerGuardrails({ appId, modelId, language, text, enabled = true }) {
  // Kept with the app, model and language they were loaded for: while the
  // guardrails of another model load, the previous ones are not used.
  const [loaded, setLoaded] = useState({ key: null, guardrails: NONE });
  const key = `${appId ?? ''}|${modelId ?? ''}|${language ?? ''}`;
  const guardrails = enabled && appId && loaded.key === key ? loaded.guardrails : NONE;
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
          setLoaded({ key, guardrails: config.guardrails.length ? config.guardrails : NONE });
        }
      })
      // No browser check is no harm: the server checks every message.
      .catch(() => !cancelled && setLoaded({ key, guardrails: NONE }));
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

  const check = useCallback(
    async value => {
      if (guardrails.length === 0 || typeof value !== 'string' || !value.trim()) return [];
      if (!needsWorker) return checkComposerText(value, guardrails);
      const results = noWorkerRef.current ? null : await checkInWorker(value, guardrails);
      if (results) return results;
      // Without the worker (none in this browser, failed, too slow) an
      // admin's own patterns never run on the page, where one could freeze
      // it. What the other detectors found is then not all there is: Send
      // masked is not offered for it (`browserRefusalOf`).
      return checkComposerText(value, withoutCustomPatterns(guardrails)).map(result =>
        hasCustomPattern(byId.get(result.id)) ? { ...result, complete: false } : result
      );
    },
    [guardrails, needsWorker, checkInWorker, byId]
  );

  useEffect(() => {
    if (!hasActive || !text?.trim()) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      check(text).then(results => {
        if (cancelled) return;
        const kinds = {};
        for (const result of results) {
          if (byId.get(result.id)?.mode !== 'active') continue;
          for (const [kind, count] of Object.entries(result.kinds)) {
            kinds[kind] = (kinds[kind] || 0) + count;
          }
        }
        setFound(Object.keys(kinds).length ? kinds : null);
      });
    }, COMPOSER_CHECK_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [text, hasActive, byId, check]);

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
  return { guardrails, byId, found: shown, check, report };
}
