// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The gate between a model's answer and its reader while a model check that
 * may refuse the call is still out (#4435).
 *
 * - **Message checks** (`input`) run beside the model call. With timing
 *   `interrupt` the answer streams while the check runs; a tool call and the
 *   end of the answer wait for the verdict. With `hold` nothing passes until
 *   the check allows it. A refusal withdraws what was shown.
 * - **Answer checks** (`output`) run once the answer is complete. With
 *   `interrupt` the answer streams and its end waits for the verdict; with
 *   `hold` all of it waits. A warning goes with the end of the answer.
 *
 * Where shown text cannot be taken back (`canWithdraw` false: the API, voice,
 * unattended runs), every check holds.
 *
 * The gate decides only what passes and when; the caller builds the refusal
 * (`refuse`), so the answer's record says what the reader saw.
 *
 * @module services/guardrails/modelCheckGate
 */
import { performance } from 'node:perf_hooks';

/** Whether a chunk shows something to the reader. */
function shows(chunk) {
  return Boolean(
    chunk.content?.length ||
    chunk.thinking?.length ||
    chunk.images?.length ||
    chunk.tool_calls?.length ||
    chunk.sources
  );
}

/**
 * @param {AsyncGenerator<Object>} inner - The answer's chunks, as the reader would get them
 * @param {Object} gate
 * @param {{acting: boolean, timing: string, verdict: Promise<{block: Object|null}>}|null} gate.input
 * @param {{acting: boolean, timing: string,
 *   check: (answer: string, toolText: string) => Promise<{block: Object|null, warning: Object|null}>}|null} gate.answer
 * @param {boolean} gate.canWithdraw
 * @param {AbortSignal} [gate.signal] - The caller's stop: waiting ends with it
 * @param {() => Error|null} [gate.stoppedError] - The error a stop ends a wait with
 *   (a deadline's timeout); null for an abort
 * @param {() => {answer: string, toolText: string}} gate.answerText - The whole answer so far
 * @param {() => boolean} gate.refused - Whether an output guardrail refused the answer already
 * @param {(notice: Object, info: {withdrawn: boolean}) => Object} gate.refuse - The last chunk of a refused answer
 * @param {(notice: Object) => Object|null} gate.warn - A chunk that carries a warning
 * @param {(stage: string, timing: string, seconds: number) => void} [gate.onWait]
 * @returns {AsyncGenerator<Object>}
 */
export async function* gateStream(inner, gate) {
  const { input, answer, canWithdraw, signal } = gate;
  const inputTiming = input?.acting ? (canWithdraw ? input.timing : 'hold') : null;
  const answerActing = Boolean(answer?.acting);
  const answerTiming = answerActing ? (canWithdraw ? answer.timing : 'hold') : null;

  let inputDone = !inputTiming;
  let inputOutcome = null;
  if (!inputDone) {
    input.verdict.then(
      outcome => (inputOutcome = outcome || { block: null }),
      () => (inputOutcome = { block: null })
    );
  }
  const held = [];
  let heldSince = null;
  let shown = false;
  let pending = null;
  let completed = false;
  // What the answer found (a provider's sources and grounding) is no text to
  // take back: it waits until no check can refuse the answer any more, and a
  // refusal drops it.
  const heldSources = [];
  let answerPassed = !answerActing;
  const sourcesWait = () => !inputDone || !answerPassed;
  const keepSources = chunk => {
    if (!(chunk.sources || chunk.groundingMetadata) || !sourcesWait()) return chunk;
    const { sources, groundingMetadata, ...rest } = chunk;
    heldSources.push({
      ...(sources ? { sources } : {}),
      ...(groundingMetadata ? { groundingMetadata } : {})
    });
    return rest;
  };

  const stopped = () => {
    const own = gate.stoppedError?.();
    if (own) return own;
    const error = new Error('The operation was aborted');
    error.name = 'AbortError';
    return error;
  };
  /** Wait for a promise unless the caller stops. */
  const unlessStopped = promise => {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(stopped());
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(stopped());
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        value => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        error => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        }
      );
    });
  };
  const waited = (stage, timing, since) => {
    if (since === null) return;
    gate.onWait?.(stage, timing, (performance.now() - since) / 1000);
  };
  /** Everything held, in order, then nothing. */
  const release = function* () {
    while (held.length) {
      const chunk = held.shift();
      if (shows(chunk)) shown = true;
      yield chunk;
    }
    heldSince = null;
    if (sourcesWait()) return;
    while (heldSources.length) {
      shown = true;
      yield heldSources.shift();
    }
  };
  /** The message check's verdict, waited for. Null: it allows the answer. */
  const inputVerdict = async () => {
    if (inputDone) return null;
    const since = performance.now();
    const outcome = inputOutcome || (await unlessStopped(input.verdict.catch(() => null)));
    inputDone = true;
    waited('input', inputTiming, heldSince ?? since);
    return outcome?.block || null;
  };
  /** The next chunk, or the message check's verdict if it comes first. */
  const next = async () => {
    if (!inputDone && inputOutcome) return { verdict: true };
    pending ??= inner.next();
    if (!inputDone) {
      const first = await Promise.race([
        pending.then(() => 'chunk'),
        input.verdict.then(
          () => 'verdict',
          () => 'verdict'
        )
      ]);
      if (first === 'verdict') return { verdict: true };
    }
    const result = await pending;
    pending = null;
    return result;
  };
  const end = () => {
    if (pending) {
      // A read is still out: the provider call was stopped, so it settles; the
      // answer's record is closed when it does.
      pending.then(
        () => inner.return?.(),
        () => inner.return?.()
      );
      pending.catch(() => {});
      return;
    }
    return inner.return?.();
  };
  /**
   * The answer check of the whole answer so far. An observing check runs
   * beside and nothing waits for it (null); an acting one is waited for.
   */
  const answerVerdict = async () => {
    const { answer: text, toolText } = gate.answerText();
    if (!answerActing) {
      answer.check(text, toolText).catch(() => {});
      return null;
    }
    const since = heldSince ?? performance.now();
    const verdict = await unlessStopped(
      answer.check(text, toolText).catch(() => ({ block: null, warning: null }))
    );
    waited('output', answerTiming, since);
    return verdict;
  };
  const refuse = notice => {
    const chunk = gate.refuse(notice, { withdrawn: shown });
    held.length = 0;
    heldSources.length = 0;
    return chunk;
  };

  try {
    for (;;) {
      const step = await next();
      if (step.verdict) {
        const block = await inputVerdict();
        if (block) {
          yield refuse(block);
          return;
        }
        if (answerTiming !== 'hold') yield* release();
        continue;
      }
      if (step.done) break;
      // An output guardrail refused the answer already: its refusal passes.
      if (gate.refused()) {
        held.length = 0;
        heldSources.length = 0;
        yield step.value;
        continue;
      }
      const chunk = keepSources(step.value);
      const waitsForInput =
        !inputDone && (inputTiming === 'hold' || chunk.tool_calls?.length || chunk.complete);
      if (waitsForInput) {
        held.push(chunk);
        heldSince ??= performance.now();
        // Held text waits for the verdict while the answer goes on.
        if (!chunk.tool_calls?.length && !chunk.complete) continue;
        held.pop();
        const block = await inputVerdict();
        if (block) {
          yield refuse(block);
          return;
        }
        if (answerTiming !== 'hold') yield* release();
      }
      if (chunk.complete) completed = true;
      if (chunk.complete && answer) {
        const verdict = await answerVerdict();
        if (verdict?.block) {
          yield refuse(verdict.block);
          return;
        }
        answerPassed = true;
        if (answerActing) {
          yield* release();
          const warning = verdict?.warning ? gate.warn(verdict.warning) : null;
          if (warning) yield warning;
        }
      } else if (answerTiming === 'hold') {
        held.push(chunk);
        heldSince ??= performance.now();
        continue;
      }
      yield* release();
      if (shows(chunk)) shown = true;
      yield chunk;
    }
    // A stream that ended without its end (a provider that closes without a
    // completion): nothing more passes before every verdict the end would
    // have waited for. The message check, also when nothing is held, then the
    // answer check.
    const block = await inputVerdict();
    if (block) {
      yield refuse(block);
      return;
    }
    if (!completed && answer && !gate.refused()) {
      const verdict = await answerVerdict();
      if (verdict?.block) {
        yield refuse(verdict.block);
        return;
      }
      answerPassed = true;
      yield* release();
      const warning = answerActing && verdict?.warning ? gate.warn(verdict.warning) : null;
      if (warning) yield warning;
      return;
    }
    yield* release();
  } finally {
    await end();
  }
}
