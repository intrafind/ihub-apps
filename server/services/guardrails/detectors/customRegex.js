// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Runs an admin's custom regular expression on the server with a time budget.
 *
 * `validateRegexPattern` refuses the common catastrophic shapes when the
 * guardrail is saved, but no denylist makes an arbitrary JavaScript regex
 * safe. Here the match runs inside a `vm` context with a hard timeout: V8
 * interrupts backtracking, the check ends with a `timeout`, and the guardrail's
 * `onError` decides (concept engineering.md, "Errors").
 *
 * Unlike `utils/safeRegex.js` `testRegexSafely`, the input is not capped at
 * 2,000 characters: a guardrail reads whole messages and documents. The time
 * budget is what bounds it.
 *
 * @module services/guardrails/detectors/customRegex
 */
import vm from 'node:vm';
import { MAX_FINDINGS_PER_DETECTOR } from '../../../../shared/guardrails/detect.js';

/** Default CPU budget of one custom pattern on one text. */
export const CUSTOM_REGEX_TIMEOUT_MS = 20;

/** Raised when a pattern ran out of time. */
export class GuardrailTimeoutError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GuardrailTimeoutError';
    this.code = 'GUARDRAIL_TIMEOUT';
  }
}

const SCRIPT = new vm.Script(`(() => {
  const ranges = [];
  re.lastIndex = 0;
  let match;
  while ((match = re.exec(text)) !== null) {
    if (match[0].length === 0) { re.lastIndex++; continue; }
    ranges.push([match.index, match.index + match[0].length]);
    if (ranges.length > limit) break;
  }
  return JSON.stringify(ranges);
})()`);

/** One context per process: creating one per call costs about a millisecond. */
let context = null;

/**
 * All matches of `detector.pattern` in `text`.
 *
 * @param {{pattern: string, flags?: string}} detector
 * @param {string} text
 * @param {Object} [options]
 * @param {number} [options.timeoutMs=CUSTOM_REGEX_TIMEOUT_MS]
 * @returns {Array<{start: number, end: number}>}
 * @throws {GuardrailTimeoutError} When the pattern ran out of time
 */
export function runCustomRegex(detector, text, { timeoutMs = CUSTOM_REGEX_TIMEOUT_MS } = {}) {
  if (!context) context = vm.createContext({ re: null, text: '', limit: 0 });
  context.re = new RegExp(detector.pattern, `g${detector.flags || ''}`);
  context.text = String(text ?? '');
  context.limit = MAX_FINDINGS_PER_DETECTOR * 4;
  try {
    const ranges = JSON.parse(SCRIPT.runInContext(context, { timeout: timeoutMs }));
    return ranges.map(([start, end]) => ({ start, end }));
  } catch (error) {
    if (error?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
      throw new GuardrailTimeoutError('Custom pattern ran out of time');
    }
    throw error;
  } finally {
    // Do not keep the text of the last message alive in the context.
    context.text = '';
    context.re = null;
  }
}
