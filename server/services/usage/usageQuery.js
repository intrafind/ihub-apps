// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Usage queries over a time range: stored daily rollups for past days, a
 * live aggregation of today's event file (and of any day whose rollup is
 * behind its events), and raw events for the hourly ranges. Results are
 * cached for 30 seconds, so the dashboard is current without an hourly lag
 * and without re-reading files on every request.
 *
 * All days and hours are UTC.
 *
 * @module services/usage/usageQuery
 */
import { readDayEvents, eventFileMtime, flushQueue, listEventDays } from '../UsageEventLog.js';
import { ServiceError } from '../../utils/ServiceError.js';
import {
  readDailyRollup,
  readMonthlyRollup,
  isDailyRollupFresh,
  listDailyRollupDays
} from '../UsageAggregator.js';
import {
  buildRollup,
  mergeRollups,
  summarizeStats,
  lightCounters,
  countersOf,
  dimField,
  emptyRollup,
  emptyStats,
  mergeEntries,
  DIMENSIONS
} from './rollup.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const CACHE_TTL_MS = 30 * 1000;
const MAX_CUSTOM_DAYS = 3 * 366;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const RANGES = Object.freeze(['today', '24h', '7d', '30d', '90d', '12m', 'custom']);
export const BREAKDOWN_DIMENSIONS = Object.freeze(Object.keys(DIMENSIONS));

/** A request-level error the route turns into a 400. */
export class UsageQueryError extends ServiceError {
  constructor(message) {
    super('BAD_REQUEST', message);
    this.name = 'UsageQueryError';
  }
}

const utcDay = ms => new Date(ms).toISOString().slice(0, 10);
const startOfDay = date => Date.parse(`${date}T00:00:00.000Z`);

/** A real calendar day as `YYYY-MM-DD` (rejects `2026-13-01`, `2026-02-30`). */
function isRealDay(value) {
  if (typeof value !== 'string' || !DATE.test(value)) return false;
  const t = startOfDay(value);
  return Number.isFinite(t) && utcDay(t) === value;
}

function daysBetween(fromDay, toDay) {
  const out = [];
  for (let t = startOfDay(fromDay); t <= startOfDay(toDay); t += DAY_MS) out.push(utcDay(t));
  return out;
}

/**
 * Resolve a range to a window and the previous window of equal length.
 *
 * @param {Object} params
 * @param {string} [params.range='7d'] - one of RANGES
 * @param {string} [params.from] - `YYYY-MM-DD` (custom)
 * @param {string} [params.to] - `YYYY-MM-DD` (custom, inclusive)
 * @param {number} [now]
 * @returns {{range: string, granularity: 'hour'|'day', from: number, to: number,
 *   previous: {from: number, to: number}}}
 */
export function resolveRange({ range = '7d', from, to } = {}, now = Date.now()) {
  if (!RANGES.includes(range)) throw new UsageQueryError(`Unknown range: ${range}`);
  if (range === 'today') {
    const start = startOfDay(utcDay(now));
    return {
      range,
      granularity: 'hour',
      from: start,
      to: now,
      previous: { from: start - DAY_MS, to: now - DAY_MS }
    };
  }
  if (range === '24h') {
    const start = Math.floor(now / HOUR_MS) * HOUR_MS - 23 * HOUR_MS;
    return {
      range,
      granularity: 'hour',
      from: start,
      to: now,
      previous: { from: start - DAY_MS, to: now - DAY_MS }
    };
  }
  let firstDay;
  let lastDay;
  if (range === 'custom') {
    if (!isRealDay(from) || !isRealDay(to)) {
      throw new UsageQueryError('Custom ranges need from and to as YYYY-MM-DD');
    }
    if (from > to) throw new UsageQueryError('from must not be after to');
    if ((startOfDay(to) - startOfDay(from)) / DAY_MS + 1 > MAX_CUSTOM_DAYS) {
      throw new UsageQueryError(`Custom ranges are limited to ${MAX_CUSTOM_DAYS} days`);
    }
    firstDay = from;
    lastDay = to;
  } else {
    const days = range === '12m' ? 365 : Number.parseInt(range, 10);
    lastDay = utcDay(now);
    firstDay = utcDay(startOfDay(lastDay) - (days - 1) * DAY_MS);
  }
  const fromMs = startOfDay(firstDay);
  const toMs = Math.min(startOfDay(lastDay) + DAY_MS - 1, Math.max(now, fromMs));
  const length = startOfDay(lastDay) + DAY_MS - fromMs;
  // The previous window ends at the same time of day as this one, so a range
  // that ends part-way through today is compared with an equally partial day.
  return {
    range,
    granularity: 'day',
    from: fromMs,
    to: toMs,
    previous: { from: fromMs - length, to: toMs - length }
  };
}

// ── caches ────────────────────────────────────────────────────────────────

/** day → { mtime, events } for the raw reads of the hourly ranges. */
const eventCache = new Map();
/** day → { mtime, rollup } for days aggregated live. */
const liveRollupCache = new Map();
/** query key → { at, value } */
const resultCache = new Map();

function remember(map, key, value, max) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value);
}

/** Forget every cached result (tests, and after an on-demand rollup). */
export function clearUsageQueryCache() {
  eventCache.clear();
  liveRollupCache.clear();
  resultCache.clear();
}

/** The answer to a query, kept for {@link CACHE_TTL_MS}. */
export async function cachedResult(key, compute, now = Date.now()) {
  const hit = resultCache.get(key);
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.value;
  const value = await compute();
  remember(resultCache, key, { at: now, value }, 200);
  return value;
}

async function dayEvents(date) {
  const mtime = await eventFileMtime(date);
  if (mtime === null) return [];
  const hit = eventCache.get(date);
  if (hit && hit.mtime === mtime) return hit.events;
  const events = await readDayEvents(date);
  remember(eventCache, date, { mtime, events }, 4);
  return events;
}

/**
 * One day's rollup: the stored one when it is current, otherwise built live
 * from the day's events (today always). Null for a day without data.
 */
export async function getDayRollup(date) {
  if (await isDailyRollupFresh(date)) {
    const stored = await readDailyRollup(date);
    if (stored) return stored;
  }
  const mtime = await eventFileMtime(date);
  if (mtime === null) return null;
  const hit = liveRollupCache.get(date);
  if (hit && hit.mtime === mtime) return hit.rollup;
  const rollup = buildRollup(await readDayEvents(date), { date });
  remember(liveRollupCache, date, { mtime, rollup }, 400);
  return rollup;
}

/**
 * The rollup and the time series of a window.
 * @param {{from: number, to: number, granularity: 'hour'|'day'}} window
 * @param {(rollup: Object) => Object} [pointOf] - More fields for a point of the series, from
 *   the rollup of its hour or day
 * @returns {Promise<{rollup: Object, series: Object[]}>}
 */
export async function computeWindow({ from, to, granularity }, pointOf = null) {
  const extra = rollup => (pointOf ? pointOf(rollup || emptyRollup()) : {});
  const days = daysBetween(utcDay(from), utcDay(to));
  if (granularity === 'hour') {
    const fromIso = new Date(from).toISOString();
    const toIso = new Date(to).toISOString();
    const events = [];
    for (const day of days) {
      for (const e of await dayEvents(day)) if (e.ts >= fromIso && e.ts <= toIso) events.push(e);
    }
    const byHour = new Map();
    for (const e of events) {
      const key = e.ts.slice(0, 13);
      if (!byHour.has(key)) byHour.set(key, []);
      byHour.get(key).push(e);
    }
    const series = [];
    for (let t = Math.floor(from / HOUR_MS) * HOUR_MS; t <= to; t += HOUR_MS) {
      const key = new Date(t).toISOString().slice(0, 13);
      const ofHour = byHour.get(key) || [];
      series.push({
        t: `${key}:00:00.000Z`,
        ...countersOf(ofHour),
        ...(pointOf ? extra(buildRollup(ofHour)) : {})
      });
    }
    return { rollup: buildRollup(events), series };
  }

  const lastDay = days[days.length - 1];
  const cutLastDay = to < startOfDay(lastDay) + DAY_MS - 1;
  const byDay = new Map();
  for (const day of days) {
    byDay.set(
      day,
      cutLastDay && day === lastDay ? await partialDay(day, to) : await getDayRollup(day)
    );
  }

  // Months whose daily rollups are gone (past daily retention) still count
  // through their monthly rollup, but only when the whole month lies in the
  // window: a monthly rollup cannot be split into days. It replaces the
  // month's surviving daily rollups when it holds more days than they do.
  const rollups = [];
  const monthlyFor = new Map();
  for (const month of new Set(days.map(d => d.slice(0, 7)))) {
    if (!wholeMonthInWindow(month, from, to)) continue;
    const dailies = days.filter(d => d.startsWith(month) && byDay.get(d)).length;
    if (dailies === daysInMonth(month)) continue;
    const monthly = await readMonthlyRollup(month);
    if (monthly && (monthly.days || 0) > dailies) monthlyFor.set(month, monthly);
  }

  const series = [];
  for (const day of days) {
    const month = day.slice(0, 7);
    const monthly = monthlyFor.get(month);
    if (monthly) {
      // The month's figures sit on its first day.
      const first = day === `${month}-01`;
      if (first) rollups.push(monthly);
      series.push({
        t: day,
        ...lightCounters(first ? monthly.totals : null),
        ...extra(first ? monthly : null),
        ...(first ? { month: true } : {})
      });
      continue;
    }
    const rollup = byDay.get(day);
    if (rollup) rollups.push(rollup);
    series.push({ t: day, ...lightCounters(rollup?.totals), ...extra(rollup) });
  }
  return { rollup: mergeRollups(rollups), series };
}

function daysInMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function wholeMonthInWindow(month, from, to) {
  const start = startOfDay(`${month}-01`);
  const end = start + daysInMonth(month) * DAY_MS - 1;
  return start >= from && end <= to;
}

/**
 * A day up to `to` only, built from its events. Falls back to the whole day
 * when its events have expired.
 */
async function partialDay(day, to) {
  const events = await dayEvents(day);
  if (!events.length) return getDayRollup(day);
  const toIso = new Date(to).toISOString();
  const kept = events.filter(e => e.ts <= toIso);
  if (kept.length === events.length) return getDayRollup(day);
  return kept.length ? buildRollup(kept, { date: day }) : null;
}

function activeUsers(rollup) {
  return Object.keys(rollup.byUser || {}).length;
}

export function averageRating(ratings) {
  let n = 0;
  let sum = 0;
  for (const k of [1, 2, 3, 4, 5]) {
    n += ratings?.[k] || 0;
    sum += k * (ratings?.[k] || 0);
  }
  return n ? sum / n : null;
}

function kpis(rollup) {
  return {
    ...summarizeStats(rollup.totals),
    activeUsers: activeUsers(rollup),
    feedbackCount: rollup.feedback?.count || 0,
    averageRating: averageRating(rollup.feedback?.ratings)
  };
}

/**
 * The rows of the breakdown per agent: provided and shared agents by name, all
 * others in one row, so no private agent is told apart.
 */
function agentRowsOf(rollup, { fold, describe }) {
  const byAgent = fold(rollup.byAgent, () => ({ ...emptyStats(), models: {} }), mergeEntries);
  return rowsOf({ byAgent }, 'agent').map(row => {
    const { name, kind } = describe(row.key);
    return { ...row, name, kind };
  });
}

function rowsOf(rollup, dimension) {
  return Object.entries(rollup[dimField(dimension)] || {}).map(([key, entry]) => ({
    key,
    ...summarizeStats(entry),
    ...(entry.models
      ? {
          models: Object.entries(entry.models)
            .map(([model, c]) => ({
              key: model,
              ...c,
              totalTokens: c.promptTokens + c.completionTokens
            }))
            .sort((a, b) => b.totalTokens - a.totalTokens)
        }
      : {})
  }));
}

function topBy(rows, field, n = 5) {
  return [...rows].sort((a, b) => (b[field] || 0) - (a[field] || 0)).slice(0, n);
}

export function windowInfo(resolved) {
  return {
    range: resolved.range,
    granularity: resolved.granularity,
    from: new Date(resolved.from).toISOString(),
    to: new Date(resolved.to).toISOString()
  };
}

/** Write this worker's records of a range that reaches now, so the answer has them. */
export async function maybeFlush(resolved, now) {
  if (resolved.to >= now - DAY_MS) await flushQueue().catch(() => {});
}

export function cacheKey(kind, resolved, extra = '') {
  // The end of a range that reaches now moves every request; bucket it by the
  // cache lifetime so the requests of one window share a result.
  return `${kind}|${resolved.range}|${resolved.granularity}|${resolved.from}|${Math.floor(resolved.to / CACHE_TTL_MS)}|${extra}`;
}

/**
 * KPIs (with the previous equal period), the time series, top models and
 * top apps.
 */
export async function getUsageSummary(params, now = Date.now()) {
  const resolved = resolveRange(params, now);
  return cachedResult(cacheKey('summary', resolved), async () => {
    await maybeFlush(resolved, now);
    const current = await computeWindow(resolved);
    const previous = await computeWindow({
      ...resolved.previous,
      granularity: resolved.granularity
    });
    return {
      ...windowInfo(resolved),
      generatedAt: new Date(now).toISOString(),
      totals: kpis(current.rollup),
      previous: kpis(previous.rollup),
      series: current.series,
      topModels: topBy(rowsOf(current.rollup, 'model'), 'totalTokens'),
      topApps: topBy(rowsOf(current.rollup, 'app'), 'totalTokens'),
      byOutcome: current.rollup.byOutcome
    };
  });
}

const SORTABLE = new Set([
  'key',
  'requests',
  'promptTokens',
  'completionTokens',
  'cacheReadTokens',
  'totalTokens',
  'errors',
  'errorRate',
  'latencyP95',
  'lastTs'
]);

/** Agents by the name their row shows; those without a name are always last. */
function compareNames(a, b, direction) {
  if (!a.name || !b.name) return Number(!a.name) - Number(!b.name);
  return direction * a.name.localeCompare(b.name);
}

/** The order of the rows of a breakdown. */
function rowOrder({ sort, order, named }) {
  const direction = order === 'asc' ? 1 : -1;
  if (named && sort === 'key') return (a, b) => compareNames(a, b, direction);
  return (a, b) => {
    const av = a[sort] ?? '';
    const bv = b[sort] ?? '';
    const numbers = typeof av === 'number' && typeof bv === 'number';
    return direction * (numbers ? av - bv : String(av).localeCompare(String(bv)));
  };
}

/**
 * One row per key of a dimension, each with per-model sub-rows.
 * @param {Object} params - range params plus `dimension`, `sort`, `order`
 */
export async function getUsageBreakdown(params, now = Date.now()) {
  const dimension = params.dimension || 'user';
  if (!BREAKDOWN_DIMENSIONS.includes(dimension)) {
    throw new UsageQueryError(`Unknown dimension: ${dimension}`);
  }
  const sort = SORTABLE.has(params.sort) ? params.sort : 'totalTokens';
  const order = params.order === 'asc' ? 'asc' : 'desc';
  const resolved = resolveRange(params, now);
  // Read before the cache: an agent can become private while its figures are kept.
  const names =
    dimension === 'agent'
      ? await (await import('../agents/agentUsageNames.js')).agentUsageNames()
      : null;
  return cachedResult(
    cacheKey('breakdown', resolved, `${dimension}|${sort}|${order}|${names?.version || ''}`),
    async () => {
      await maybeFlush(resolved, now);
      const { rollup } = await computeWindow(resolved);
      const unsorted = names ? agentRowsOf(rollup, names) : rowsOf(rollup, dimension);
      const rows = unsorted.sort(rowOrder({ sort, order, named: Boolean(names) }));
      return { ...windowInfo(resolved), dimension, sort, order, rows };
    }
  );
}

/** Errors over time, by code and by provider, and latency per model. */
export async function getUsageReliability(params, now = Date.now()) {
  const resolved = resolveRange(params, now);
  return cachedResult(cacheKey('reliability', resolved), async () => {
    await maybeFlush(resolved, now);
    const { rollup, series } = await computeWindow(resolved);
    return {
      ...windowInfo(resolved),
      series: series.map(p => ({
        t: p.t,
        requests: p.requests,
        errors: p.errors,
        errorRate: p.requests ? p.errors / p.requests : 0
      })),
      byOutcome: rollup.byOutcome,
      byError: Object.entries(rollup.byError)
        .map(([code, e]) => ({ code, count: e.count, byProvider: e.byProvider }))
        .sort((a, b) => b.count - a.count),
      byProvider: rowsOf(rollup, 'provider')
        .map(({ models: _m, ...row }) => row)
        .sort((a, b) => b.requests - a.requests),
      byModel: rowsOf(rollup, 'model').sort((a, b) => b.requests - a.requests)
    };
  });
}

function feedbackBucket(ratings) {
  const total = [1, 2, 3, 4, 5].reduce((n, k) => n + (ratings?.[k] || 0), 0);
  return { total, ratings: { ...ratings }, averageRating: averageRating(ratings) || 0 };
}

/** Feedback ratings in the range: totals and per user, app and model. */
export async function getFeedbackSummary(params, now = Date.now()) {
  const resolved = resolveRange(params, now);
  return cachedResult(cacheKey('feedback', resolved), async () => {
    await maybeFlush(resolved, now);
    const { rollup } = await computeWindow(resolved);
    const fb = rollup.feedback;
    const per = map =>
      Object.fromEntries(Object.entries(map || {}).map(([k, r]) => [k, feedbackBucket(r)]));
    return {
      ...windowInfo(resolved),
      ...feedbackBucket(fb.ratings),
      perUser: per(fb.byUser),
      perApp: per(fb.byApp),
      perModel: per(fb.byModel)
    };
  });
}

/** Oldest day with data, for the range picker. */
export async function getDataStart() {
  const [events, rollups] = await Promise.all([listEventDays(), listDailyRollupDays()]);
  return [events[0], rollups[0]].filter(Boolean).sort((a, b) => a.localeCompare(b))[0] || null;
}
