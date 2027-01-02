// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Named card configurations for the replay. All are one 48 GB card.
 *
 * - `november`: the card of the measurements in #3631, as `calibrate.mjs` fits it;
 *   `-512`: the same with a small batch, which the probe fits slightly better.
 * - `today`: vLLM 0.34.0 as it ran in December 2026, 2,048 tokens per step, with
 *   speculative decoding (2 guessed tokens): a request holds 3 state sets while it answers.
 * - `a`: the settings tried on the card on 29 December: no LoRA slot, 16,384 tokens
 *   per step, at most 4,352 of one long prompt, 64 GiB of main memory for idle chats.
 * - `c`: like `a` without speculative decoding, 8,192 tokens per step. NOT measured:
 *   its block count is arithmetic, its reading speed that of `a`.
 * - `d`: like `c` with 4-bit weights. NOT measured, as `c`; answer quality not tested either.
 *
 * How iHub sends its prompts is no property of a card: add it with `--set`, for example
 * `--set priority=aged,holdLongFrom=40000` for `shortPromptsFirst` and
 * `oneLongPromptAtATime`, and `preserveThinking=true` for a recording that has it.
 */

/** The other end of what the probe allows: small steps, fitted to the same probe. */
const SMALL_BATCH = {
  maxBatchTokens: 512,
  stepBaseMs: 6.04,
  decodeMsPerRequest: 0.51,
  prefillMsPerToken: 0.0961
};

/** Two guessed tokens per step. */
const guessing = { draftTokens: 2, decodeStates: 3 };
const plain = { blockTokens: 1088, prefillInterval: 2 };

/**
 * What a token costs to read grows with the tokens before it. Fitted by hand to the first
 * word of two prompts on `a`: 30,000 tokens alone, 134,000 tokens while others were active.
 */
const DEPTH = { prefillMsPerTokenAt1k: 0.00103 };

const today = { ...plain, ...guessing, ...DEPTH, poolBlocks: 182, prefillMsPerToken: 0.1095 };

/** One block is 24.5 MB with the draft layer's share. */
const a = {
  ...plain,
  ...guessing,
  ...DEPTH,
  poolBlocks: 214,
  maxBatchTokens: 16_384,
  longPromptChunk: 4352,
  cpuBlocks: Math.floor((64 * 2 ** 30) / 24.5e6),
  cpuLoadMsPerBlock: 0.5,
  stepBaseMs: 5.89,
  decodeMsPerRequest: 0.51,
  prefillMsPerToken: 0.0395
};
const c = { ...a, draftTokens: 0, decodeStates: 1, maxBatchTokens: 8192, poolBlocks: 305 };
const d = { ...c, poolBlocks: 970 };

export const CARDS = { november: {}, 'november-512': SMALL_BATCH, today, a, c, d };
