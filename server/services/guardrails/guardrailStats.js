// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the guardrails did in a range, for Admin → Usage Reports → Safety and
 * the hit counts of Admin → Guardrails. Read from the daily guardrail event
 * files (`guardrailEvents.js`), with the range rules of the usage reports
 * (`usage/usageQuery.js` `resolveRange`).
 *
 * Counts only: guardrail ids, kinds, apps, models, surfaces, actions and
 * pseudonymous user ids, the way the events store them. No event holds the
 * text that matched, so nothing here can show it.
 *
 * @module services/guardrails/guardrailStats
 */
import {
  flushGuardrailEvents,
  GUARDRAIL_EVENT_TYPES,
  readGuardrailEventDay
} from './guardrailEvents.js';
import { resolveRange, UsageQueryError } from '../usage/usageQuery.js';
import { isUsageTrackingEnabled } from '../usage/usageRecorder.js';
import { STAGES, VERDICTS } from '../../../shared/guardrails/kinds.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** Most rows of a "where they fired" list. */
const TOP_ROWS = 20;
/** Largest page of the event list. */
const MAX_PAGE = 200;
/** Event types that mean a detector failed. */
const FAILURES = new Set(['error', 'timeout']);
/** Event types that are counted but are no finding: the event list leaves them out. */
const COUNT_ONLY = new Set(['checked', 'browser_model']);
/** How long a computed summary is reused. */
const CACHE_TTL_MS = 30_000;
const cache = new Map();

const isoDay = ms => new Date(ms).toISOString().slice(0, 10);

/** The day files a window touches. */
function daysOf(from, to) {
  const days = [];
  for (let t = Date.parse(`${isoDay(from)}T00:00:00Z`); t <= to; t += DAY_MS) days.push(isoDay(t));
  return days;
}

/** The events of a window, oldest first. */
async function eventsIn(from, to) {
  const fromIso = new Date(from).toISOString();
  const toIso = new Date(to).toISOString();
  const events = [];
  for (const day of daysOf(from, to)) {
    for (const event of await readGuardrailEventDay(day)) {
      if (event.ts >= fromIso && event.ts <= toIso) events.push(event);
    }
  }
  return events;
}

function emptyCounts() {
  return { events: 0, blocked: 0, warned: 0, masked: 0, observed: 0, overridden: 0, errors: 0 };
}

/** Add one event to a set of counts. */
function count(counts, event) {
  counts.events += 1;
  if (FAILURES.has(event.type)) counts.errors += 1;
  if (event.type === 'overridden') counts.overridden += 1;
  else if (event.act === 'block') counts.blocked += 1;
  else if (event.act === 'warn') counts.warned += 1;
  else if (event.act === 'mask') counts.masked += 1;
  else if (event.act === 'observe') counts.observed += 1;
}

/** Counts of a window: totals, people and conversations. */
function totalsOf(events) {
  const totals = emptyCounts();
  const people = new Set();
  const conversations = new Set();
  for (const event of events) {
    count(totals, event);
    if (event.uid) people.add(event.uid);
    if (event.cid) conversations.add(event.cid);
  }
  return { ...totals, people: people.size, conversations: conversations.size };
}

/** Rows per value of one field, most events first. */
function rowsBy(events, keyOf, limit = TOP_ROWS) {
  const rows = new Map();
  for (const event of events) {
    for (const key of [].concat(keyOf(event) ?? [])) {
      if (!key) continue;
      let row = rows.get(key);
      if (!row) {
        row = { key, ...emptyCounts(), people: new Set() };
        rows.set(key, row);
      }
      count(row, event);
      if (event.uid) row.people.add(event.uid);
    }
  }
  return [...rows.values()]
    .map(row => ({ ...row, people: row.people.size }))
    .sort((a, b) => b.events - a.events || a.key.localeCompare(b.key))
    .slice(0, limit);
}

/**
 * What the browser check did (#4432, level 1): warnings it would have shown
 * in test mode, and what people did after one it showed. `model` counts how
 * often its entity model ran in a browser, failed there, was skipped, or had
 * not read a message when it was sent (#4437).
 */
function browserOf(events) {
  const browser = { wouldWarn: 0, masked: 0, edited: 0, people: 0 };
  const model = { loaded: 0, failed: 0, skipped: 0, late: 0 };
  const people = new Set();
  for (const event of events) {
    if (event.src !== 'browser') continue;
    if (event.type === 'browser_model') {
      if (Object.hasOwn(model, event.outcome)) model[event.outcome] += 1;
      continue;
    }
    if (event.type === 'browser_would_warn') browser.wouldWarn += 1;
    else if (event.type === 'masked_in_browser') browser.masked += 1;
    else if (event.type === 'edited') browser.edited += 1;
    if (event.uid) people.add(event.uid);
  }
  browser.people = people.size;
  return { ...browser, model };
}

/**
 * What the model checks did (#4435), per guardrail: how many texts they
 * checked, flagged, and failed on, the categories they named, and how long a
 * check took (median and 95th percentile of the recorded times).
 */
function modelChecksOf(events) {
  const rows = new Map();
  for (const event of events) {
    if (event.det !== 'modelCheck' || event.src === 'browser') continue;
    let row = rows.get(event.gid);
    if (!row) {
      row = {
        guardrailId: event.gid,
        checked: 0,
        flagged: 0,
        failed: 0,
        timeouts: 0,
        blocked: 0,
        warned: 0,
        categories: {},
        byStage: {},
        ms: []
      };
      rows.set(event.gid, row);
    }
    row.checked += 1;
    row.byStage[event.stage] = (row.byStage[event.stage] || 0) + 1;
    if (FAILURES.has(event.type)) {
      row.failed += 1;
      if (event.type === 'timeout') row.timeouts += 1;
    } else if (event.type !== 'checked') {
      row.flagged += 1;
      for (const [category, n] of Object.entries(event.cats || {})) {
        row.categories[category] = (row.categories[category] || 0) + n;
      }
    }
    if (event.act === 'block') row.blocked += 1;
    else if (event.act === 'warn') row.warned += 1;
    if (Number.isFinite(event.ms)) row.ms.push(event.ms);
  }
  const quantile = (sorted, q) =>
    sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : null;
  return [...rows.values()]
    .map(({ ms, ...row }) => {
      const sorted = ms.sort((a, b) => a - b);
      return { ...row, p50Ms: quantile(sorted, 0.5), p95Ms: quantile(sorted, 0.95) };
    })
    .sort((a, b) => b.checked - a.checked || a.guardrailId.localeCompare(b.guardrailId));
}

/** Events per bucket and action; buckets without events are zero. */
function seriesOf(events, resolved) {
  const step = resolved.granularity === 'hour' ? HOUR_MS : DAY_MS;
  const bucketOf = ms => Math.floor(ms / step) * step;
  const buckets = new Map();
  for (let t = bucketOf(resolved.from); t <= resolved.to; t += step) {
    const iso = new Date(t).toISOString();
    buckets.set(t, {
      // Like the usage series: an hour as its ISO time, a day as YYYY-MM-DD.
      t: resolved.granularity === 'hour' ? iso : iso.slice(0, 10),
      block: 0,
      warn: 0,
      mask: 0,
      observe: 0,
      error: 0
    });
  }
  for (const event of events) {
    const bucket = buckets.get(bucketOf(Date.parse(event.ts)));
    if (!bucket) continue;
    if (FAILURES.has(event.type)) bucket.error += 1;
    else if (bucket[event.act] !== undefined) bucket[event.act] += 1;
  }
  return [...buckets.values()];
}

function windowInfo(resolved) {
  return {
    range: resolved.range,
    granularity: resolved.granularity,
    from: new Date(resolved.from).toISOString(),
    to: new Date(resolved.to).toISOString()
  };
}

/** Forget cached summaries (tests). */
export function clearGuardrailStatsCache() {
  cache.clear();
}

/**
 * What the guardrails did in a range: totals against the previous period of
 * the same length, events over time by action, per guardrail, and where they
 * fired (app, model, surface, stage, kind).
 *
 * @param {Object} params - Range params (`range`, `from`, `to`)
 * @param {number} [now]
 * @returns {Promise<Object>}
 */
export async function getGuardrailSummary(params = {}, now = Date.now()) {
  const resolved = resolveRange(params, now);
  // The previous period is in the key: two custom ranges can share their
  // current bounds (the end capped at now) but not their previous period.
  const key = [
    resolved.range,
    resolved.from,
    Math.floor(resolved.to / CACHE_TTL_MS),
    resolved.previous.from,
    // A range that ends now has a previous end that moves with now as well.
    Math.floor(resolved.previous.to / CACHE_TTL_MS)
  ].join('|');
  const cached = cache.get(key);
  if (cached && now - cached.at < CACHE_TTL_MS) return cached.value;
  if (resolved.to >= now - DAY_MS) await flushGuardrailEvents().catch(() => {});

  const window = await eventsIn(resolved.from, resolved.to);
  // A model check that allowed a text is no hit: it counts only in the model
  // check panel (#4435).
  const all = window.filter(event => event.type !== 'checked');
  // What browsers reported is counted only as such: the server checks the
  // same message as well, so in the hit counts it would count twice.
  const events = all.filter(event => event.src !== 'browser');
  const previous = (await eventsIn(resolved.previous.from, resolved.previous.to)).filter(
    event => event.src !== 'browser' && event.type !== 'checked'
  );
  const value = {
    ...windowInfo(resolved),
    generatedAt: new Date(now).toISOString(),
    // Whether guardrail events are recorded now (usage tracking on): without
    // it, no row of a guardrail does not mean that it found nothing.
    recording: isUsageTrackingEnabled(),
    totals: totalsOf(events),
    previous: totalsOf(previous),
    series: seriesOf(events, resolved),
    byGuardrail: rowsBy(events, event => event.gid, Infinity).map(row => ({
      ...row,
      lastTs: events.findLast(event => event.gid === row.key)?.ts || null
    })),
    byApp: rowsBy(events, event => event.app),
    byModel: rowsBy(events, event => event.model),
    bySurface: rowsBy(events, event => event.surf),
    byStage: rowsBy(events, event => event.stage),
    byKind: rowsBy(events, event => Object.keys(event.kinds || {})),
    bySource: rowsBy(
      all.filter(event => event.type !== 'browser_model'),
      event => event.src
    ),
    browser: browserOf(all),
    modelChecks: modelChecksOf(window)
  };
  cache.set(key, { at: now, value });
  while (cache.size > 50) cache.delete(cache.keys().next().value);
  return value;
}

function encodeCursor(cursor) {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

function decodeCursor(text) {
  if (!text) return null;
  try {
    const cursor = JSON.parse(Buffer.from(String(text), 'base64url').toString('utf8'));
    if (typeof cursor?.ts === 'string' && Number.isInteger(cursor.i)) return cursor;
  } catch {
    /* fall through */
  }
  throw new UsageQueryError('Invalid cursor');
}

function text(value, max = 200) {
  return typeof value === 'string' && value ? value.slice(0, max) : '';
}

/** The fields of an event the list shows: no spans, no groups. */
function listItem(id, event) {
  return {
    id,
    ts: event.ts,
    type: event.type,
    guardrailId: event.gid,
    action: event.act,
    mode: event.mode,
    stage: event.stage,
    // At a tool stage: the tool's rule id (#4434).
    tool: event.tool || null,
    parts: event.parts || [],
    kinds: event.kinds || {},
    detector: event.det,
    source: event.src,
    app: event.app || null,
    model: event.model || null,
    surface: event.surf || null,
    userId: event.uid || null,
    requestId: event.rid || null,
    ms: event.ms ?? null
  };
}

/**
 * One page of guardrail events, newest first.
 *
 * @param {Object} params - Range params plus filters `guardrail`, `type`,
 *   `action`, `stage`, `app`, `model`, `user`, `requestId`, and `limit`, `cursor`
 * @param {number} [now]
 * @returns {Promise<{items: Object[], nextCursor: string|null, from: string, to: string}>}
 */
export async function queryGuardrailEvents(params = {}, now = Date.now()) {
  const resolved = resolveRange(params, now);
  const filters = {
    gid: text(params.guardrail),
    type: text(params.type),
    act: text(params.action),
    stage: text(params.stage),
    app: text(params.app),
    model: text(params.model),
    uid: text(params.user),
    rid: text(params.requestId)
  };
  if (filters.type && !GUARDRAIL_EVENT_TYPES.includes(filters.type)) {
    throw new UsageQueryError(`Unknown event type: ${filters.type}`);
  }
  if (filters.act && !VERDICTS.includes(filters.act)) {
    throw new UsageQueryError(`Unknown action: ${filters.act}`);
  }
  if (filters.stage && !STAGES.includes(filters.stage)) {
    throw new UsageQueryError(`Unknown stage: ${filters.stage}`);
  }
  const limit = Math.min(Math.max(Number.parseInt(params.limit, 10) || 50, 1), MAX_PAGE);
  const cursor = decodeCursor(params.cursor);
  if (resolved.to >= now - DAY_MS) await flushGuardrailEvents().catch(() => {});

  const fromIso = new Date(resolved.from).toISOString();
  const toIso = new Date(resolved.to).toISOString();
  const days = daysOf(resolved.from, resolved.to).reverse();
  const items = [];
  let more = false;
  for (const day of days) {
    if (cursor && day > cursor.ts.slice(0, 10)) continue;
    const entries = (await readGuardrailEventDay(day))
      .map((event, i) => ({ event, i }))
      .filter(
        ({ event }) =>
          event.ts >= fromIso &&
          event.ts <= toIso &&
          // Not findings, so listed only when asked for: a model check that
          // allowed a text, and how the model in a browser did (#4437).
          (!COUNT_ONLY.has(event.type) || filters.type === event.type) &&
          Object.entries(filters).every(([field, value]) => !value || event[field] === value)
      )
      .sort((a, b) => (a.event.ts === b.event.ts ? b.i - a.i : a.event.ts < b.event.ts ? 1 : -1));
    for (const { event, i } of entries) {
      if (cursor && (event.ts > cursor.ts || (event.ts === cursor.ts && i >= cursor.i))) continue;
      if (items.length === limit) {
        more = true;
        break;
      }
      items.push({ item: listItem(`${day}:${i}`, event), cursor: { ts: event.ts, i } });
    }
    if (more) break;
  }
  const last = items[items.length - 1];
  return {
    from: fromIso,
    to: toIso,
    items: items.map(entry => entry.item),
    nextCursor: more && last ? encodeCursor(last.cursor) : null
  };
}
