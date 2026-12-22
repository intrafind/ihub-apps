// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds entities with an NER service the installation runs (#4433 slice 3).
 *
 * Speaks the `/pooling` contract of the vLLM NER plugin, the one iFinder's
 * NER client uses: `{ model, data: { text } }` in, `{ data: { entities: [{
 * entity, score, text, start, end }] } }` back, offsets in code points of the
 * text sent (the service is Python), turned into JavaScript string offsets here. Long texts are sent in pieces of at most `maxChars` characters
 * (2,000 by default), cut at a sentence end or a space; offsets are moved back
 * to the whole text. iHub ships no model for it: the installation runs the
 * service and chooses its model.
 *
 * The call goes through `httpFetch()`, so the SSL whitelist and the proxy
 * apply and the outbound metrics count it as an `other` dependency (not
 * `llm`: a down NER service must not look like a down LLM provider). The text
 * is never logged.
 *
 * @module services/guardrails/detectors/entities/nerService
 */
import { httpFetch } from '../../../../utils/httpConfig.js';
import { joinSameKind, parseLabel } from '../../../../../shared/guardrails/entities/decode.js';
import { dropCommonNouns } from '../../../../../shared/guardrails/entities/postprocess.js';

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
      // Never between the two halves of a character outside the BMP (an emoji).
      const code = text.charCodeAt(end - 1);
      if (end - start > 1 && code >= 0xd800 && code <= 0xdbff) end -= 1;
    }
    result.push({ start, text: text.slice(start, end) });
    start = end;
  }
  return result;
}

/**
 * String offsets (UTF-16 units) for code point offsets of a text: `[k]` is
 * where code point `k` starts; one more entry for the end of the text.
 */
export function codePointOffsets(text) {
  const offsets = [];
  for (let index = 0; index < text.length;) {
    offsets.push(index);
    index += text.codePointAt(index) > 0xffff ? 2 : 1;
  }
  offsets.push(text.length);
  return offsets;
}

const serviceError = code => Object.assign(new Error('NER service failed'), { code });

/**
 * @param {Object} info - The model's settings (`entityModelInfo`), with `service`
 * @param {string} text
 * @param {Object} [options]
 * @param {AbortSignal} [options.signal]
 * @param {string|null} [options.apiKey] - Sent as a bearer token when set
 * @returns {Promise<Array<{start: number, end: number, kind: string, score: number}>>}
 * @throws {Error} With `code` `SERVICE_HTTP_<status>`, `SERVICE_INVALID` or the fetch error's code
 */
export async function detectWithService(info, text, { signal, apiKey = null } = {}) {
  const { url, model, maxChars = DEFAULT_MAX_CHARS } = info.service;
  const endpoint = poolingUrl(url);
  const spans = [];
  for (const piece of pieces(text, maxChars)) {
    const response = await httpFetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
      },
      body: JSON.stringify({ model, data: { text: piece.text } }),
      dependency: 'other',
      timeout: TIMEOUT_MS,
      signal
    });
    if (!response.ok) throw serviceError(`SERVICE_HTTP_${response.status}`);
    const body = await response.json().catch(() => null);
    const entities = body?.data?.entities ?? body?.entities;
    if (!Array.isArray(entities)) throw serviceError('SERVICE_INVALID');
    const offsets = codePointOffsets(piece.text);
    for (const entity of entities) {
      const { type } = parseLabel(String(entity?.entity ?? ''));
      const kind = type && Object.hasOwn(info.kinds, type) ? info.kinds[type] : undefined;
      const startPoint = Number(entity?.start);
      const endPoint = Number(entity?.end);
      if (!kind || !Number.isInteger(startPoint) || !Number.isInteger(endPoint)) continue;
      if (startPoint < 0 || endPoint <= startPoint || endPoint >= offsets.length) continue;
      const start = offsets[startPoint];
      const end = offsets[endPoint];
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
  return dropCommonNouns(text, joinSameKind(spans, text));
}
