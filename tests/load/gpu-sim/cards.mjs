// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Named card configurations for the replay.
 *
 * - `november`: the card of the measurements in #3631, as calibrated;
 *   `-512`: the same with a small batch, which the probe fits slightly better.
 * - `today`: the same card in December 2026 as its /metrics describe it, with
 *   speculative decoding (2 guessed tokens): a request holds 3 state sets while
 *   it answers.
 * - `today-restart`: hypothetical, the same without speculative decoding and
 *   LoRA. `-clean`: the memory these and others take goes to the cache as well.
 * - c1 to c5: vLLM settings proposed for many users, each on top of the one
 *   before. None has run on a card.
 * - `-clean`: hypothetical, all of the memory share for one model, without the
 *   4.7 GB that something else takes today.
 *
 * How fast the card reads prompts with a large batch is not known, so every
 * candidate exists twice: `-slow` keeps the measured ceiling (about 8,000
 * tokens/s), `-fast` assumes 20,000 tokens/s, which is a guess.
 */

/** The other end of what the probe allows: small steps, fitted to the same probe. */
const SMALL_BATCH = {
  maxBatchTokens: 512,
  stepBaseMs: 6.42,
  decodeMsPerRequest: 0.486,
  prefillMsPerToken: 0.0985
};

/** A large batch, fitted to the same probe: no faster than measured. */
const SLOW = { stepBaseMs: 5.75, decodeMsPerRequest: 0.486, prefillMsPerToken: 0.1241 };
const FAST = { ...SLOW, prefillMsPerToken: 0.05 };

const BLOCK_BYTES = 1088 * 20_480;
/** Blocks of 1,088 tokens (vLLM 0.34 and later) in a cache of this many GB. */
const blocks = gigabytes => Math.floor((gigabytes * 1e9) / BLOCK_BYTES);

const plain = { blockTokens: 1088, poolBlocks: 182 };
const today = { ...plain, draftTokens: 2, decodeStates: 3 };
const c1 = { ...plain, maxBatchTokens: 16_384, longPromptChunk: 4352, maxRunning: 128 };
const c2 = { ...c1, matchTokens: 64, preserveThinking: true };
const c3 = {
  ...c2,
  cpuBlocks: Math.floor((64 * 2 ** 30) / BLOCK_BYTES),
  cpuLoadMsPerBlock: 0.5
};
/** 4-bit weights: 14.9 GB more cache and about 11 % faster reading. */
const c4 = { ...c3, poolBlocks: 182 + blocks(14.9), prefillSpeedup: 1.11 };
/** 8-bit cache: the same number of blocks, each with 2,112 tokens. */
const c5 = { ...c4, blockTokens: 2112, longPromptChunk: 4224 };

function candidate(settings, speed) {
  const { prefillSpeedup = 1, ...rest } = settings;
  return { ...speed, ...rest, prefillMsPerToken: speed.prefillMsPerToken / prefillSpeedup };
}

const candidates = {
  c1,
  c2,
  'c2-clean': { ...c2, poolBlocks: blocks(8.8) },
  c3,
  'c3-clean': { ...c3, poolBlocks: blocks(8.8) },
  c4,
  c5
};

export const CARDS = {
  november: {},
  'november-512': SMALL_BATCH,
  today,
  'today-512': { ...SMALL_BATCH, ...today },
  'today-restart': plain,
  'today-restart-clean': { ...plain, poolBlocks: blocks(8.8) },
  ...Object.fromEntries(
    Object.entries(candidates).flatMap(([name, settings]) => [
      [`${name}-slow`, candidate(settings, SLOW)],
      [`${name}-fast`, candidate(settings, FAST)]
    ])
  )
};
