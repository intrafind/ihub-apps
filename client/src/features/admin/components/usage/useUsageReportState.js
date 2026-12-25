// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';

export const RANGES = ['today', '24h', '7d', '30d', '90d', '12m', 'custom'];

const DAY_MS = 24 * 60 * 60 * 1000;
const utcDay = ms => new Date(ms).toISOString().slice(0, 10);

/**
 * A custom range from the day before to the day after a time: a request's
 * guardrail event and its call record can fall on two days (a call that
 * starts before midnight UTC and ends after it). The drill-downs between the
 * Safety tab and the request log use it, so the report range never hides the
 * linked record. Null for a missing or unreadable time.
 *
 * @param {string|number|null|undefined} ts
 * @returns {{range: 'custom', from: string, to: string}|null}
 */
export function rangeAround(ts) {
  const ms = typeof ts === 'number' ? ts : Date.parse(ts || '');
  if (!Number.isFinite(ms)) return null;
  return { range: 'custom', from: utcDay(ms - DAY_MS), to: utcDay(ms + DAY_MS) };
}
export const TABS = [
  'overview',
  'breakdown',
  'reliability',
  'safety',
  'requests',
  'limits',
  'storage'
];
export const DIMENSIONS = ['user', 'group', 'app', 'model', 'provider', 'surface', 'agent'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const DEFAULTS = {
  tab: 'overview',
  range: '7d',
  dim: 'user',
  sort: 'totalTokens',
  order: 'desc',
  metric: 'tokens'
};

const NO_OVERRIDES = Object.freeze({});

/**
 * The usage reports' view state, kept in the URL so a view can be shared and
 * survives a reload: tab, range (with custom from/to), breakdown dimension
 * and sort, chart metric, auto-refresh, request-log and safety-event filters.
 *
 * @param {Object} [overrides] - Other defaults of the page (`range`); a stable object
 */
export default function useUsageReportState(overrides = NO_OVERRIDES) {
  const [params, setParams] = useSearchParams();
  const defaults = useMemo(() => ({ ...DEFAULTS, ...overrides }), [overrides]);

  const state = useMemo(() => {
    const get = (key, allowed) => {
      const value = params.get(key);
      return value && (!allowed || allowed.includes(value)) ? value : defaults[key];
    };
    let range = get('range', RANGES);
    const from = params.get('from');
    const to = params.get('to');
    const customOk = DATE.test(from || '') && DATE.test(to || '') && from <= to;
    if (range === 'custom' && !customOk) range = defaults.range;
    return {
      tab: get('tab', TABS),
      range,
      from: range === 'custom' ? from : null,
      to: range === 'custom' ? to : null,
      dim: get('dim', DIMENSIONS),
      sort: params.get('sort') || defaults.sort,
      order: params.get('order') === 'asc' ? 'asc' : 'desc',
      metric: params.get('metric') === 'requests' ? 'requests' : 'tokens',
      auto: params.get('auto') === '1',
      filters: {
        user: params.get('f_user') || '',
        app: params.get('f_app') || '',
        model: params.get('f_model') || '',
        surface: params.get('f_surface') || '',
        outcome: params.get('f_outcome') || '',
        origin: params.get('f_origin') || '',
        agent: params.get('f_agent') || '',
        requestId: params.get('f_request') || ''
      },
      // The Safety tab's event list.
      safety: {
        guardrail: params.get('f_guardrail') || '',
        action: params.get('f_action') || '',
        requestId: params.get('f_request') || ''
      }
    };
  }, [params, defaults]);

  /** Merge changes into the URL; null/'' (or the default) removes a key. */
  const update = useCallback(
    changes => {
      setParams(
        prev => {
          const next = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(changes)) {
            if (value === null || value === undefined || value === '' || value === defaults[key]) {
              next.delete(key);
            } else {
              next.set(key, String(value));
            }
          }
          return next;
        },
        { replace: true }
      );
    },
    [setParams, defaults]
  );

  const rangeParams = useMemo(
    () =>
      state.range === 'custom'
        ? { range: 'custom', from: state.from, to: state.to }
        : { range: state.range },
    [state.range, state.from, state.to]
  );

  return { ...state, rangeParams, update };
}
