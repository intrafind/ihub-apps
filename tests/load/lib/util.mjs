// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as delay } from 'node:timers/promises';

export const sleep = ms => delay(Math.max(0, ms));

const draws = new AsyncLocalStorage();

/** Math.random(), or the next draw of the user this code runs for (see `withSeed`). */
export const random = () => (draws.getStore() ?? Math.random)();

/**
 * Run `fn` with its own sequence of random draws (mulberry32). Two runs with the
 * same seed then make the same choices for a user, in the same order.
 */
export function withSeed(seed, fn) {
  let a = seed >>> 0;
  return draws.run(() => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }, fn);
}

/**
 * The seed of one session of a user. Each has its own, so a failed turn, which
 * skips the draws left in its session, does not change the sessions after it.
 */
export const sessionSeed = (seed, user, session) =>
  Math.imul(Math.imul(seed * 7919 + user, 0x9e3779b1) + session, 0x85ebca6b);

/** Integer in [min, max] from a [min, max] pair (or a plain number). */
export function between(range) {
  if (!Array.isArray(range)) return range;
  const [min, max] = range;
  return min + Math.floor(random() * (max - min + 1));
}

export function pick(list) {
  return list[Math.floor(random() * list.length)];
}

export function pickWeighted(weights) {
  const entries = Object.entries(weights).filter(([, w]) => w > 0);
  const total = entries.reduce((a, [, w]) => a + w, 0);
  let r = random() * total;
  for (const [k, w] of entries) {
    r -= w;
    if (r <= 0) return k;
  }
  return entries.at(-1)[0];
}

/** Counting semaphore, e.g. to cap concurrent crawls against a real website. */
export class Semaphore {
  constructor(n) {
    this.free = n;
    this.waiters = [];
  }

  async use(fn) {
    if (this.free > 0) this.free -= 1;
    else await new Promise(resolve => this.waiters.push(resolve));
    try {
      return await fn();
    } finally {
      const next = this.waiters.shift();
      if (next) next();
      else this.free += 1;
    }
  }
}

/** Run `fn` over items with at most `n` in flight. */
export async function mapLimit(items, n, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Retry on HTTP 429 / network errors with backoff (honours Retry-After). */
export async function withRetry(
  fn,
  { attempts = 6, baseMs = 2000, label = 'request', retryStatuses = [429, 503] } = {}
) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const retryable = !err.status || retryStatuses.includes(err.status);
      if (!retryable || i === attempts - 1) break;
      const after = Number(err.retryAfter) * 1000;
      const wait = Number.isFinite(after) && after > 0 ? after : baseMs * 2 ** i;
      console.warn(`[retry] ${label}: ${err.message} — waiting ${Math.round(wait / 1000)} s`);
      await sleep(wait);
    }
  }
  throw lastErr;
}

export function log(...args) {
  console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...args);
}
