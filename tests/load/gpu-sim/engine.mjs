// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A model of one vLLM server on one card, for Qwen3.6-35B-A3B. It decides, step
 * by step, what vLLM's scheduler would put on the card, and how long the step
 * takes. It never looks at a clock: `step()` returns the duration, and the front
 * end (virtual time in `replay.mjs`, real time in `serve.mjs`) lets it pass.
 *
 * What it takes from vLLM's source (0.34.0, and main at ff595ac):
 * - running requests first, one token each, then prompt chunks from the same
 *   token budget, then new requests while budget, slots and blocks last;
 * - a new request starts only when its whole prompt fits into what is free now. It
 *   takes the blocks chunk by chunk, so a second one can start on the same blocks;
 * - when a running request finds no block, the last one that started is thrown
 *   back into the queue and its prompt is read again. With `priority` the one with
 *   the largest number goes, and the queue is sorted by it (smallest first); who
 *   runs is never stopped only because someone more important waits;
 * - Qwen3.6 has 10 attention layers and 30 layers with a running state. A
 *   prefix can only be continued where the attention blocks AND a saved state
 *   exist, and states are saved at block boundaries: the last one of a prompt,
 *   the last one of an answer, and where a second request was seen to share a
 *   prefix (`retention: 'sparse'`), or at every chunk end ('dense');
 * - prompt chunks end at block boundaries, except the last one of a prompt.
 *
 * - with draft tokens (speculative decoding) every running request holds one
 *   more state set per draft token and takes them from the step's token budget.
 *
 * What it does not model: images, several cards, beam
 * search, and the odd extra blocks the project and file probes used (README).
 */

import { BlockPool, CpuTier } from './blockPool.mjs';

/** Blocks one saved state takes: 30 state layers in 3 groups of 10. */
export const STATE_BLOCKS = 3;

/** Marks a state a later turn of its chat continued from already. */
const EXTENDED = Symbol('extended');

/**
 * The card as measured in November 2026 (#3631). Sources: `kv` = follows from
 * the reported cache size, `code` = vLLM default, `fit` = `calibrate.mjs`,
 * `guess` = neither; the README has a sensitivity range for each guess.
 */
export const DEFAULT_PARAMS = Object.freeze({
  blockTokens: 1056, // kv
  poolBlocks: 171, // kv
  /**
   * Tokens one step may take: vLLM's default for a card below 70 GB. The probe fits
   * anything from 256 up about equally well; the step times of the card in December
   * 2026 (a separate peak at 0.15 to 0.2 s) fit one block per step, which is this.
   */
  maxBatchTokens: 2048, // code
  /** `--long-prefill-token-threshold`: most tokens of one prompt per step, 0 = no limit. */
  longPromptChunk: 0,
  /** `--prefix-match-unit`: a prompt's state is saved at multiples of this; 0 = the block. */
  matchTokens: 0,
  maxRunning: 256, // code
  prefixCaching: true, // kv
  retention: 'sparse', // code
  /**
   * `--scheduling-policy=priority` with the number iHub sends, smallest first:
   * 'size' = the prompt's tokens, 'aged' = arrival plus 0.25 ms per prompt token
   * (`shortFirstPriority` in server/adapters/vllm.js). null = first come, first served.
   */
  priority: null,
  /**
   * `--prefill-schedule-interval`: after a step that read prompts, so many steps minus one
   * only write, unless requests are left waiting. 1 = off.
   */
  prefillInterval: 1,
  /** More per token and per 1,000 tokens already read: attention looks at all of them. */
  prefillMsPerTokenAt1k: 0,
  /**
   * iHub's `oneLongPromptAtATime` with its 40,000 tokens (server/services/loop/longPrompts.js):
   * a prompt from this size on waits in iHub, first come first served, until the one before
   * it has its whole answer. Its priority stays that of its arrival. 0 = off.
   */
  holdLongFrom: 0,
  /** `--no-scheduler-reserve-full-isl` = false: a prompt starts when its first chunk fits. */
  reserveFull: true,
  /** State sets a request holds while it generates; a second one while it reads. */
  decodeStates: 1, // fit: chat probe, blocks per running request
  /** Speculative decoding: tokens guessed per step; `decodeStates` must be 1 more than this. */
  draftTokens: 0,
  /** Share of steps in which the 1st, 2nd, … guessed token was right. */
  draftAcceptance: [0.85, 0.698], // the card's /metrics, lifetime average in December 2026
  /**
   * What guessing and checking costs. Set by hand so that a step takes less than
   * 10 ms with one running request and more with two: 27 % of the card's steps were
   * below 10 ms, 94 % below 25 ms.
   */
  draftStepFactor: 1.5, // guess
  draftRequestFactor: 2, // guess
  stepBaseMs: 5.62, // fit
  decodeMsPerRequest: 0.498, // fit
  prefillMsPerToken: 0.1211, // fit
  /** Extra time of a step that reads prompt text, however little. */
  prefillStepMs: 0, // guess
  /** HTTP, tokenizing and sampling before the first token leaves. */
  requestOverheadMs: 100, // guess
  /** Main memory behind the card. Like vLLM's native offload it keeps prompts, not answers. */
  cpuBlocks: 0,
  /** One block is 21.6 MB; at 12 GB/s of real PCIe throughput. */
  cpuLoadMsPerBlock: 1.8 // guess
});

/** Seconds; vLLM's buckets of `inter_token_latency_seconds`. */
export const STEP_BUCKETS = [
  0.01, 0.025, 0.05, 0.075, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.75, 1, 2.5, 5, 7.5, 10, 20, 40, 80
];

/** Whether `a` comes after `b` in vLLM's order: larger number, then later arrival there. */
const after = (a, b) =>
  a.priority > b.priority || (a.priority === b.priority && a.queuedAt > b.queuedAt);

export class Engine {
  constructor(params = {}) {
    this.params = { ...DEFAULT_PARAMS, ...params };
    const { poolBlocks, cpuBlocks } = this.params;
    this.pool = new BlockPool(poolBlocks, cpuBlocks > 0 ? new CpuTier(cpuBlocks) : null);
    this.match = this.params.matchTokens || this.params.blockTokens;
    this.running = [];
    this.waiting = [];
    /** Very long prompts that wait in iHub (`holdLongFrom`), and when the last one ended. */
    this.held = [];
    this.longEndSeenAt = 0;
    /** Requests whose prefix is on its way from main memory: { request, readyAt } */
    this.loading = [];
    /** State key → key of the state of the turn before (null: none, EXTENDED: used). */
    this.lineage = new Map();
    /** What vLLM measures per request: the times `fit-metrics.mjs` compares. */
    this.times = {
      stepCount: 0,
      stepSum: 0,
      /** Steps up to each of STEP_BUCKETS, not cumulative; the last is everything above. */
      steps: new Array(STEP_BUCKETS.length + 1).fill(0),
      prefillCount: 0,
      prefillSum: 0
    };
    this.totals = {
      requests: 0,
      promptTokens: 0,
      hitTokens: 0,
      loadedBlocks: 0,
      prefillTokens: 0,
      generatedTokens: 0,
      preemptions: 0,
      steps: 0,
      busyMs: 0,
      prefillMs: 0
    };
  }

  /**
   * @param {object} request
   * @param {number} request.prompt  prompt tokens
   * @param {number} request.output  tokens the answer will have
   * @param {(tokens: number) => string|number} request.key  name of the first `tokens`
   *   tokens of prompt + answer; equal names mean equal text (multiples of a block)
   * @param {(ms: number) => void} [request.onToken]  called after the step with its end time
   * @param {(ms: number) => void} [request.onEnd]
   * @param {number} now
   */
  submit(request, now) {
    const { blockTokens, poolBlocks, decodeStates } = this.params;
    const blocks =
      Math.ceil((request.prompt + request.output) / blockTokens) +
      (decodeStates + 1) * STATE_BLOCKS;
    if (blocks > poolBlocks) throw new Error(`request needs ${blocks} of ${poolBlocks} blocks`);
    const entry = {
      ...request,
      arrivedAt: now,
      queuedAt: now,
      generated: 0,
      computed: 0,
      firstTokenAt: null,
      firstHit: null,
      preempted: 0
    };
    const { priority } = this.params;
    entry.priority = 0;
    if (priority === 'size') entry.priority = request.prompt;
    if (priority === 'aged') entry.priority = Math.round(now + request.prompt * 0.25);
    const { holdLongFrom } = this.params;
    if (holdLongFrom && request.prompt >= holdLongFrom) this.held.push(entry);
    else this.enqueue(entry);
    this.totals.requests += 1;
    this.totals.promptTokens += request.prompt;
    return entry;
  }

  /** Into the queue: at its end, or by priority and arrival. A preempted one goes first. */
  enqueue(request, first = false) {
    const { waiting } = this;
    if (!this.params.priority) {
      if (first) waiting.unshift(request);
      else waiting.push(request);
      return;
    }
    const at = waiting.findIndex(other => after(other, request));
    waiting.splice(at < 0 ? waiting.length : at, 0, request);
  }

  /** The next very long prompt goes to the server when the one before it is answered. */
  releaseHeld(now) {
    const { running, waiting, loading } = this;
    const isLong = request => request.prompt >= this.params.holdLongFrom;
    if (running.some(isLong) || waiting.some(isLong)) return;
    if (loading.some(({ request }) => isLong(request))) return;
    // iHub sees the end of an answer a little later than the card.
    if (now < this.longEndSeenAt) return;
    const next = this.held.shift();
    next.queuedAt = now;
    this.enqueue(next);
  }

  /** When a card that had no step to run at `now` has something to do again. */
  wakeAfter(now) {
    const times = this.loading.map(({ readyAt }) => readyAt);
    if (this.held.length) times.push(this.longEndSeenAt);
    return Math.min(Infinity, ...times.filter(time => time > now));
  }

  /** The client hung up: `entry` is what `submit` returned. */
  cancel(entry) {
    this.waiting = this.waiting.filter(request => request !== entry);
    this.held = this.held.filter(request => request !== entry);
    const started = this.running.length + this.loading.length;
    this.running = this.running.filter(request => request !== entry);
    this.loading = this.loading.filter(({ request }) => request !== entry);
    if (this.running.length + this.loading.length < started) this.leave(entry);
  }

  get idle() {
    return (
      !this.running.length && !this.waiting.length && !this.loading.length && !this.held.length
    );
  }

  // --- prefix cache -----------------------------------------------------------

  /** What the cache must hold to continue after `tokens`, besides the full attention blocks. */
  resumeKeys(request, tokens) {
    const name = request.key(tokens);
    const keys = [[`s${name}`, STATE_BLOCKS]];
    if (tokens % this.params.blockTokens) keys.push([`p${name}`, 1]);
    return keys;
  }

  /**
   * Longest prefix that can be continued (`hit`), and the longest one other
   * requests share without a saved state (`shared`), both in tokens.
   */
  lookup(request, length, most = length) {
    if (!this.params.prefixCaching) return { hit: 0, shared: 0 };
    const { blockTokens } = this.params;
    const { pool, match } = this;
    const there = key => pool.has(key) || pool.cpu?.has(key);
    const limit = Math.floor((Math.min(length, most + 1) - 1) / match) * match;
    let attention = 0;
    while (
      (attention + 1) * blockTokens <= limit &&
      there(`a${request.key((attention + 1) * blockTokens)}`)
    ) {
      attention += 1;
    }
    let hit = Math.min(limit, (attention + 1) * blockTokens - 1);
    hit = Math.floor(hit / match) * match;
    while (hit > 0 && !this.resumeKeys(request, hit).every(([key]) => there(key))) hit -= match;
    const shared = attention * blockTokens;
    return { hit, shared: shared > hit ? shared : 0 };
  }

  /** Tokens to read before the next answer token: the prompt, or after a preemption all. */
  readLength(request) {
    return request.prompt + request.generated;
  }

  /**
   * Start a request: take its cached prefix and the room for the rest of its prompt.
   * vLLM lets it wait when that does not fit. Only when nothing runs, so that waiting
   * can never help, a shorter prefix is taken: the blocks it holds are then free.
   */
  admit(request, now) {
    const length = this.readLength(request);
    let found = this.lookup(request, length);
    while (!this.start(request, length, found, now)) {
      if (found.hit === 0 || this.running.length || this.loading.length) return false;
      found = { ...this.lookup(request, length, found.hit - 1), shared: found.shared };
    }
    return true;
  }

  start(request, length, { hit, shared }, now) {
    const { blockTokens, decodeStates, cpuLoadMsPerBlock } = this.params;
    const { pool } = this;
    const total = Math.ceil(length / blockTokens);
    const full = Math.floor(hit / blockTokens);
    const wanted = [];
    for (let i = 1; i <= full; i++) wanted.push([`a${request.key(i * blockTokens)}`, 1]);
    // The state and a partly filled block are copied: they only have to survive the start.
    const copied = hit > 0 ? this.resumeKeys(request, hit) : [];
    const there = ([key]) => pool.has(key);
    const weightOf = list => list.reduce((sum, [, weight]) => sum + weight, 0);
    const missing = wanted.filter(item => !there(item));
    const missingCopies = copied.filter(item => !there(item));
    const loaded = weightOf(missing) + weightOf(missingCopies);
    const pinned = [...wanted, ...copied].filter(there).map(([key]) => key);
    for (const key of pinned) pool.ref(key);
    const states = (decodeStates + 1) * STATE_BLOCKS;
    // A load cannot be stopped: it leaves room for the prompts that are being read.
    const reserved = loaded ? this.running.reduce((sum, r) => sum + this.missingBlocks(r), 0) : 0;
    const first = Math.min(total - full, Math.ceil(this.params.longPromptChunk / blockTokens) || 1);
    const needed = this.params.reserveFull || loaded ? total - full : first;
    if (needed + states + loaded > pool.free - reserved) {
      for (const key of pinned) pool.unref(key);
      return false;
    }
    pool.allocate(states + loaded);
    for (const [key] of [...wanted, ...copied]) if (pool.cpu?.has(key)) pool.cpu.touch(key);
    for (const [key] of copied.filter(there)) pool.unref(key);
    request.held = wanted.filter(there).map(([key]) => key);
    // What is on its way from main memory gets its name when it is there (`arrived`).
    request.anonymous = missing.length;
    request.arriving = { blocks: missing, copies: missingCopies };
    request.states = decodeStates + 1;
    request.blocks = full;
    request.computed = hit;
    request.target = length;
    request.published = full;
    request.junction = shared > hit ? shared : 0;
    request.hitState = hit > 0 ? copied[0][0] : null;
    request.tipState = null;
    if (request.firstHit === null) {
      request.firstHit = hit;
      this.totals.hitTokens += hit;
      this.totals.loadedBlocks += loaded;
    }
    if (loaded) this.loading.push({ request, readyAt: now + loaded * cpuLoadMsPerBlock });
    else {
      request.scheduledAt ??= now;
      this.running.push(request);
    }
    return true;
  }

  /** The prefix has come from main memory: from now on others can hit it as well. */
  arrived(request) {
    const { pool } = this;
    for (const [key, weight] of request.arriving.blocks) {
      if (!pool.publish(key, weight)) continue;
      request.held.push(key);
      request.anonymous -= weight;
    }
    for (const [key, weight] of request.arriving.copies) {
      if (pool.publish(key, weight)) pool.unref(key);
      else pool.release(weight);
    }
    request.arriving = null;
  }

  /** Attention blocks that are now complete can be hit by others. */
  publishAttention(request, inCpu = true) {
    if (!this.params.prefixCaching) return;
    const { blockTokens } = this.params;
    const full = Math.floor(request.computed / blockTokens);
    while (request.published < full) {
      request.published += 1;
      const key = `a${request.key(request.published * blockTokens)}`;
      if (this.pool.publish(key, 1, inCpu)) {
        request.held.push(key);
        request.anonymous -= 1;
      }
    }
  }

  /** Keep the running state where the request stands now, when there is room for a copy. */
  saveState(request, inCpu = true, position = request.computed) {
    if (!this.params.prefixCaching || position === 0) return;
    const keys = this.resumeKeys(request, position);
    for (const [key, weight] of keys) {
      if (this.pool.has(key)) continue;
      if (!this.pool.allocate(weight)) return;
      this.pool.publish(key, weight, inCpu);
      this.pool.unref(key);
    }
    request.tipState = keys[0][0];
  }

  /** Give everything back; what is cached stays until its room is needed. */
  leave(request) {
    const { pool } = this;
    const copies = request.arriving?.copies ?? [];
    const arriving = copies.reduce((sum, [, weight]) => sum + weight, 0);
    pool.release(request.anonymous + request.states * STATE_BLOCKS + arriving);
    request.arriving = null;
    // The end of a chat goes before its beginning.
    for (let i = request.held.length - 1; i >= 0; i--) pool.unref(request.held[i]);
    request.held = [];
    request.anonymous = 0;
    request.states = 0;
  }

  /**
   * A chat moved on: its state of two turns ago is worth least. A state that
   * several requests continued from is a shared one and stays
   * (vLLM's MambaManager._deprioritize_superseded_state).
   */
  supersede(request) {
    const { tipState: tip, hitState: hit } = request;
    const { lineage } = this;
    const junction = request.junction ? `s${request.key(request.junction)}` : null;
    if (junction) lineage.delete(junction);
    if (!tip || tip === hit || tip === junction) return;
    if (!hit || !lineage.has(hit)) lineage.set(tip, null);
    else if (lineage.get(hit) === EXTENDED) {
      lineage.delete(hit);
      lineage.set(tip, null);
    } else {
      const before = lineage.get(hit);
      lineage.set(hit, EXTENDED);
      lineage.set(tip, hit);
      if (before && lineage.delete(before)) this.pool.supersede(before);
    }
    if (lineage.size > 20 * this.params.poolBlocks) {
      for (const key of lineage.keys()) if (!this.pool.has(key)) lineage.delete(key);
    }
  }

  // --- scheduling ---------------------------------------------------------------

  /** Where the next chunk of a prompt ends, given the tokens left in this step. */
  chunkEnd(request, budget) {
    const { blockTokens, maxBatchTokens, prefixCaching } = this.params;
    // Somebody else has to be there for a long prompt to be held back.
    const alone = this.running.length + this.waiting.length + this.loading.length <= 1;
    const longPromptChunk = alone ? 0 : this.params.longPromptChunk;
    const start = request.computed;
    const most = longPromptChunk > 0 ? Math.min(budget, longPromptChunk) : budget;
    let end = Math.min(request.target, start + most);
    if (!prefixCaching) return end;
    if (end < request.target) {
      const aligned = Math.floor(end / blockTokens) * blockTokens;
      // A block that is larger than the whole budget is read in private pieces.
      if (aligned > start || blockTokens <= maxBatchTokens) end = Math.max(aligned, start);
    }
    if (start % blockTokens)
      end = Math.min(end, (Math.floor(start / blockTokens) + 1) * blockTokens);
    for (const stop of [this.lastSaved(request.target), request.junction]) {
      if (stop > start && stop < end) end = stop;
    }
    return end;
  }

  /** The last position of a prompt whose state is kept for the next turn. */
  lastSaved(target) {
    return Math.floor((target - 1) / this.match) * this.match;
  }

  /** Blocks a request still needs until its prompt is read. */
  missingBlocks(request) {
    return Math.max(0, Math.ceil(request.target / this.params.blockTokens) - request.blocks);
  }

  /** Throws one running request out: the last one, or the least important one. */
  preemptOne() {
    const { running } = this;
    const victim = this.params.priority
      ? running.reduce((worst, request) => (after(worst, request) ? worst : request))
      : running.at(-1);
    running.splice(running.indexOf(victim), 1);
    this.leave(victim);
    victim.preempted += 1;
    victim.computed = 0;
    this.enqueue(victim, true);
    this.totals.preemptions += 1;
    return victim;
  }

  /** Blocks for the first `tokens` tokens of a request that runs. */
  grow(request, tokens) {
    const count = Math.ceil(tokens / this.params.blockTokens) - request.blocks;
    if (count <= 0) return true;
    if (!this.pool.allocate(count)) return false;
    request.blocks += count;
    request.anonymous += count;
    return true;
  }

  /**
   * One step of the card.
   * @returns {{ ms: number, decode: number, prefill: number }|null} null when
   *   there is nothing to do before the next arrival or load
   */
  step(now) {
    const { params } = this;
    if (this.held.length) this.releaseHeld(now);
    this.loading = this.loading.filter(({ request, readyAt }) => {
      if (readyAt > now) return true;
      this.arrived(request);
      request.scheduledAt ??= readyAt;
      this.running.push(request);
      return false;
    });
    let budget = params.maxBatchTokens;
    /** Request → where its prompt chunk ends, or null while it answers. */
    const scheduled = new Map();
    let preempted = false;
    this.sinceReading = (this.sinceReading ?? params.prefillInterval) + 1;
    const defer =
      this.sinceReading < params.prefillInterval &&
      !this.backedUp &&
      this.running.some(request => request.computed >= request.target);
    for (let i = 0; i < this.running.length && budget > 0;) {
      const request = this.running[i];
      const reads = request.computed < request.target;
      if (reads && defer) {
        i += 1;
        continue;
      }
      const end = reads
        ? this.chunkEnd(request, budget)
        : request.computed + 1 + params.draftTokens;
      if (end <= request.computed) {
        i += 1;
        continue;
      }
      let gone = false;
      while (!gone && !this.grow(request, end)) {
        preempted = true;
        const victim = this.preemptOne();
        gone = victim === request;
        if (scheduled.has(victim)) {
          budget += scheduled.get(victim).tokens;
          scheduled.delete(victim);
          i -= 1;
        }
      }
      if (gone) {
        if (params.priority) continue; // the others are more important and may fit now
        break;
      }
      scheduled.set(request, { end: reads ? end : null, tokens: end - request.computed });
      budget -= end - request.computed;
      i += 1;
    }
    while (!preempted && !defer && this.waiting.length && budget > 0) {
      if (this.running.length + this.loading.length >= params.maxRunning) break;
      const request = this.waiting[0];
      // The first one starts or nobody does: also when the tokens left in this
      // step do not reach its next block boundary, not only when room is missing.
      if (this.chunkEnd(this.preview(request), budget) <= request.lookupStart) break;
      if (!this.admit(request, now)) break;
      this.waiting.shift();
      if (this.running.at(-1) !== request) continue; // loads from main memory first
      const end = this.chunkEnd(request, budget);
      if (end > request.computed && this.grow(request, end)) {
        scheduled.set(request, { end, tokens: end - request.computed });
        budget -= end - request.computed;
      }
    }
    if (!defer) this.backedUp = this.waiting.length > 0;
    const decoding = [];
    const readers = [];
    for (const [request, { end }] of scheduled) {
      if (end === null) decoding.push(request);
      else readers.push([request, end]);
    }
    if (!decoding.length && !readers.length) return null;

    if (readers.length) this.sinceReading = 0;
    const prefill = readers.reduce((sum, [request, end]) => sum + end - request.computed, 0);
    const depth = readers.reduce((sum, [q, end]) => sum + (end ** 2 - q.computed ** 2) / 2000, 0);
    const prefillMs = prefill
      ? params.prefillStepMs +
        prefill * params.prefillMsPerToken +
        depth * params.prefillMsPerTokenAt1k
      : 0;
    const drafts = params.draftTokens > 0 && decoding.length > 0;
    const ms =
      params.stepBaseMs * (drafts ? params.draftStepFactor : 1) +
      decoding.length * params.decodeMsPerRequest * (drafts ? params.draftRequestFactor : 1) +
      prefillMs;
    this.finishStep(decoding, readers, now + ms);
    this.totals.steps += 1;
    this.totals.busyMs += ms;
    this.totals.prefillMs += prefillMs;
    this.totals.prefillTokens += prefill;
    return { ms, decode: decoding.length, prefill };
  }

  /** The waiting request as `chunkEnd` would see it once started. */
  preview(request) {
    const target = this.readLength(request);
    const { hit, shared } = this.lookup(request, target);
    request.lookupStart = hit;
    return { computed: hit, target, junction: shared };
  }

  /** Time since the request's last token (one per step, as vLLM counts), or its reading time. */
  measure(request, end) {
    const { times } = this;
    if (request.lastTokenAt === undefined) {
      times.prefillCount += 1;
      times.prefillSum += (end - request.scheduledAt) / 1000;
    } else {
      const seconds = (end - request.lastTokenAt) / 1000;
      const bucket = STEP_BUCKETS.findIndex(most => seconds <= most);
      times.steps[bucket < 0 ? STEP_BUCKETS.length : bucket] += 1;
      times.stepCount += 1;
      times.stepSum += seconds;
    }
    request.lastTokenAt = end;
  }

  /** Answer tokens of one step: 1, plus the right guesses at their average rate. */
  tokensOfStep(request) {
    const { draftTokens, draftAcceptance } = this.params;
    if (!draftTokens) return 1;
    const extra = draftAcceptance.slice(0, draftTokens).reduce((sum, share) => sum + share, 0);
    request.lucky = (request.lucky ?? 0) + extra;
    const guessed = Math.floor(request.lucky);
    request.lucky -= guessed;
    return Math.min(1 + guessed, request.output - request.generated);
  }

  finishStep(decoding, readers, end) {
    const { blockTokens, retention, decodeStates } = this.params;
    const produced = [];
    for (const [request, to] of readers) {
      request.computed = to;
      this.publishAttention(request);
      const wanted = to === this.lastSaved(request.target) || to === request.junction;
      if (wanted || (retention === 'dense' && to % blockTokens === 0)) {
        this.saveState(request);
      }
      if (to === request.target) {
        // The state set for reading is not needed any more.
        this.pool.release((request.states - decodeStates) * STATE_BLOCKS);
        request.states = decodeStates;
        produced.push([request, 1]);
      }
    }
    for (const request of decoding) {
      const tokens = this.tokensOfStep(request);
      const boundary = Math.floor((request.computed + tokens) / blockTokens) * blockTokens;
      const crossed = boundary > request.computed;
      request.computed += tokens;
      this.publishAttention(request, false);
      if (crossed) this.saveState(request, false, boundary);
      produced.push([request, tokens]);
    }
    for (const [request, tokens] of produced) {
      request.generated += tokens;
      request.target = request.computed;
      this.totals.generatedTokens += tokens;
      this.measure(request, end);
      const at = end + this.params.requestOverheadMs;
      if (request.firstTokenAt === null) request.firstTokenAt = at;
      for (let i = 0; i < tokens; i++) request.onToken?.(at);
      if (request.generated >= request.output) {
        if (request.prompt >= this.params.holdLongFrom) this.longEndSeenAt = at;
        this.running.splice(this.running.indexOf(request), 1);
        this.leave(request);
        this.supersede(request);
        request.onEnd?.(at, request);
      }
    }
  }

  /** The gauges vLLM publishes, for the load test's observer. */
  gauges() {
    return {
      running: this.running.length,
      waiting: this.waiting.length + this.loading.length,
      kvUsage: this.pool.used / this.pool.size
    };
  }
}
