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
 * - `today-restart`: hypothetical, the same without speculative decoding and LoRA.
 * - c1 to c5, c2n: vLLM settings proposed for many users. None has run on a card.
 *   c1 removes the LoRA slot, c2 adds large steps and finer matching, c2n is c2
 *   without speculative decoding, c3 adds 64 GiB of main memory, c4 4-bit
 *   weights, c5 an 8-bit cache. Their block counts are arithmetic for a LoRA rank
 *   of 16; ranks 8 and 32 give 38 fewer and 75 more.
 *
 * How fast the card reads prompts with a large batch is not known, so every one
 * of these exists twice: `-slow` keeps the measured ceiling (about 8,000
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

const plain = { blockTokens: 1088 };
/** Two guessed tokens per step. */
const guessing = { draftTokens: 2, decodeStates: 3 };
const today = { ...plain, ...guessing, poolBlocks: 182 };
const c1 = { ...today, poolBlocks: 318 };
const large = {
  maxBatchTokens: 16_384,
  longPromptChunk: 4352,
  matchTokens: 64,
  preserveThinking: true
};
const c2 = { ...c1, ...large, poolBlocks: 289 };
/** One block is 24.5 MB with the draft layer's share. */
const c3 = { ...c2, cpuBlocks: Math.floor((64 * 2 ** 30) / 24.5e6), cpuLoadMsPerBlock: 0.5 };
/** 4-bit weights also read about 11 % faster. */
const c4 = { ...c3, poolBlocks: 860, prefillSpeedup: 1.11 };
/** 8-bit cache: the same number of blocks, each with 2,112 tokens. */
const c5 = { ...c4, blockTokens: 2112, longPromptChunk: 4224 };

function candidate({ prefillSpeedup = 1, ...settings }, speed) {
  return { ...speed, ...settings, prefillMsPerToken: speed.prefillMsPerToken / prefillSpeedup };
}

const candidates = {
  'today-restart': { ...plain, poolBlocks: 319 },
  c1,
  c2,
  c2n: { ...plain, ...large, poolBlocks: 357 },
  c3,
  c4,
  c5
};

export const CARDS = {
  november: {},
  'november-512': SMALL_BATCH,
  today,
  'today-512': { ...SMALL_BATCH, ...today },
  'today-fast': candidate(today, FAST),
  ...Object.fromEntries(
    Object.entries(candidates).flatMap(([name, settings]) => [
      [`${name}-slow`, candidate(settings, SLOW)],
      [`${name}-fast`, candidate(settings, FAST)]
    ])
  )
};
