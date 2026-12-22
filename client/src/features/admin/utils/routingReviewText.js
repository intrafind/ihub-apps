// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Split a text into plain and marked pieces by the ranges the detectors found
 * (`{ start, end, kind }`, as the admin approval request answers them).
 * Overlapping ranges are merged; ranges outside the text are cut to it.
 *
 * @param {string} text
 * @param {Array<{start: number, end: number, kind: string}>} [ranges]
 * @returns {Array<{text: string, kind?: string}>}
 */
export function textSegments(text, ranges) {
  const value = typeof text === 'string' ? text : '';
  const sorted = (Array.isArray(ranges) ? ranges : [])
    .filter(range => Number.isInteger(range?.start) && Number.isInteger(range?.end))
    .map(range => ({
      start: Math.max(0, range.start),
      end: Math.min(value.length, range.end),
      kind: range.kind
    }))
    .filter(range => range.end > range.start)
    .sort((a, b) => a.start - b.start);
  const segments = [];
  let at = 0;
  for (const range of sorted) {
    if (range.end <= at) continue;
    const start = Math.max(range.start, at);
    if (start > at) segments.push({ text: value.slice(at, start) });
    segments.push({ text: value.slice(start, range.end), kind: range.kind });
    at = range.end;
  }
  if (at < value.length) segments.push({ text: value.slice(at) });
  return segments;
}
