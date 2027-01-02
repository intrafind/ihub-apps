// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The KV cache of the card: a fixed number of equal blocks that hold either the
 * attention entries of one block of tokens or a third of one saved running
 * state (`weight` 3). Entries nobody uses stay until their room is needed and
 * then go in this order: superseded states first, then least recently used
 * (vLLM's FreeKVCacheBlockQueue).
 */
export class BlockPool {
  /**
   * @param {number} size       blocks on the card
   * @param {CpuTier|null} cpu  second tier that keeps a copy of what is cached
   */
  constructor(size, cpu = null) {
    this.size = size;
    this.cpu = cpu;
    /** Blocks nobody uses and nothing is cached in. */
    this.blank = size;
    /** key → { key, weight, refs } for everything that can be hit. */
    this.cached = new Map();
    /** Unused entries, least recently used first. */
    this.idle = new Map();
    this.superseded = new Map();
    this.idleWeight = 0;
    this.evictions = 0;
  }

  /** Blocks an allocation could get: blank ones and those of idle entries. */
  get free() {
    return this.blank + this.idleWeight;
  }

  get used() {
    return this.size - this.free;
  }

  has(key) {
    return this.cached.has(key);
  }

  /** Take `count` blocks, evicting idle entries as needed. False when they do not exist. */
  allocate(count) {
    if (count > this.free) return false;
    while (this.blank < count) this.evictOne();
    this.blank -= count;
    return true;
  }

  evictOne() {
    const queue = this.superseded.size ? this.superseded : this.idle;
    const [key, entry] = queue.entries().next().value;
    queue.delete(key);
    this.cached.delete(key);
    this.idleWeight -= entry.weight;
    this.blank += entry.weight;
    this.evictions += 1;
  }

  /** Give back blocks that hold nothing worth keeping. */
  release(count) {
    this.blank += count;
  }

  /**
   * Name the content of blocks the caller holds, so that others can hit it.
   * When the content is cached already the caller's copy stays anonymous.
   * @param {boolean} inCpu  whether main memory gets a copy
   * @returns {boolean} whether the caller now holds the cached entry
   */
  publish(key, weight, inCpu = true) {
    if (this.cached.has(key)) return false;
    this.cached.set(key, { key, weight, refs: 1 });
    if (inCpu) this.cpu?.store(key, weight);
    return true;
  }

  /** Use a cached entry: it cannot be evicted until `unref`. */
  ref(key) {
    const entry = this.cached.get(key);
    if (entry.refs === 0) {
      if (!this.idle.delete(key)) this.superseded.delete(key);
      this.idleWeight -= entry.weight;
    }
    entry.refs += 1;
  }

  unref(key) {
    const entry = this.cached.get(key);
    entry.refs -= 1;
    if (entry.refs === 0) {
      this.idle.set(key, entry);
      this.idleWeight += entry.weight;
    }
  }

  /** A state two turns behind its chat: goes before everything else. */
  supersede(key) {
    const entry = this.idle.get(key);
    if (!entry) return;
    this.idle.delete(key);
    this.superseded.set(key, entry);
  }
}

/** Main memory behind the card: least recently used entries go first. */
export class CpuTier {
  /** @param {number} size capacity in blocks of the card */
  constructor(size) {
    this.size = size;
    this.used = 0;
    this.entries = new Map();
  }

  has(key) {
    return this.entries.has(key);
  }

  store(key, weight) {
    if (this.entries.has(key)) return this.touch(key);
    while (this.used + weight > this.size && this.entries.size) {
      const [oldest, oldWeight] = this.entries.entries().next().value;
      this.entries.delete(oldest);
      this.used -= oldWeight;
    }
    if (weight <= this.size) {
      this.entries.set(key, weight);
      this.used += weight;
    }
  }

  touch(key) {
    const weight = this.entries.get(key);
    this.entries.delete(key);
    this.entries.set(key, weight);
  }
}
