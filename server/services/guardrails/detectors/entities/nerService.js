// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds entities with an NER service the installation runs (#4433 slice 3).
 *
 * Speaks the `/pooling` contract of the vLLM NER plugin, the one iFinder's
 * NER client uses: `{ model, data: { text } }` in, `{ data: { entities: [{
 * entity, score, text, start, end }] } }` back, offsets in characters of the
 * text sent. Long texts are sent in pieces of at most `maxChars` characters
 * (2,000 by default), cut at a sentence end or a space; offsets are moved back
 * to the whole text. iHub ships no model for it: the installation runs the
 * service and chooses its model.
 *
 * The call goes through `httpFetch()`, so the SSL whitelist and the proxy
 * apply and the outbound metrics count it as an `llm` dependency. The text
 * is never logged.
 *
 * @module services/guardrails/detectors/entities/nerService
 */
import { httpFetch } from '../../../../utils/httpConfig.js';
import { joinSameKind, parseLabel } from '../../../../../shared/guardrails/entities/decode.js';

const DEFAULT_MAX_CHARS = 2000;
const TIMEOUT_MS = 30_000;
const SUFFIX = '/pooling';

/** The service URL with the `/pooling` path, as the iFinder client builds it. */
export function poolingUrl(url) {
  const parsed = new URL(url);
  const trimmed = parsed.pathname.replace(/\/+$/u, '');
  if (!trimmed.endsWith(SUFFIX)) parsed.pathname = `${trimmed}${SUFFIX}`;
  return parsed.toString();
}

/**
 * Cut a text into pieces of at most `maxChars`, at a sentence end or a space
 * where there is one in the second half of the piece.
 *
 * @param {string} text
 * @param {number} maxChars
 * @returns {Array<{start: number, text: string}>}
 */
export function pieces(text, maxChars) {
  const result = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + maxChars);
    if (end < text.length) {
      const window = text.slice(start, end);
      const sentence = Math.max(window.lastIndexOf('. '), window.lastIndexOf('\n'));
      const space = window.lastIndexOf(' ');
      const cut = sentence > maxChars / 2 ? sentence + 1 : space > maxChars / 2 ? space : -1;
      if (cut > 0) end = start + cut;
    }
    result.push({ start, text: text.slice(start, end) });
    start = end;
  }
  return result;
}

const serviceError = code => Object.assign(new Error('NER service failed'), { code });

/**
 * @param {Object} info - The model's `labels.json`, with `service`
 * @param {string} text
 * @param {Object} [options]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<Array<{start: number, end: number, kind: string, score: number}>>}
 * @throws {Error} With `code` `SERVICE_HTTP_<status>`, `SERVICE_INVALID` or the fetch error's code
 */
export async function detectWithService(info, text, { signal } = {}) {
  const { url, model, maxChars = DEFAULT_MAX_CHARS } = info.service;
  const endpoint = poolingUrl(url);
  const spans = [];
  for (const piece of pieces(text, maxChars)) {
    const response = await httpFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ model, data: { text: piece.text } }),
      dependency: 'llm',
      timeout: TIMEOUT_MS,
      signal
    });
    if (!response.ok) throw serviceError(`SERVICE_HTTP_${response.status}`);
    const body = await response.json().catch(() => null);
    const entities = body?.data?.entities ?? body?.entities;
    if (!Array.isArray(entities)) throw serviceError('SERVICE_INVALID');
    for (const entity of entities) {
      const { type } = parseLabel(String(entity?.entity ?? ''));
      const kind = type ? info.kinds[type] : undefined;
      const start = Number(entity?.start);
      const end = Number(entity?.end);
      if (!kind || !Number.isInteger(start) || !Number.isInteger(end)) continue;
      if (start < 0 || end <= start || end > piece.text.length) continue;
      const score = Number(entity?.score);
      if (info.minScore != null && Number.isFinite(score) && score < info.minScore) continue;
      spans.push({
        start: piece.start + start,
        end: piece.start + end,
        kind,
        score: Number.isFinite(score) ? Math.round(score * 1000) / 1000 : 1
      });
    }
  }
  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  return joinSameKind(spans);
}
