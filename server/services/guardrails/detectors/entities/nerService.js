// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds entities with an NER service the installation runs (#4433 slice 3).
 *
 * Two contracts. A Presidio analyzer (`protocol: "presidio"`): `{ text,
 * language, entities, score_threshold }` to `/analyze`, `[{ entity_type,
 * start, end, score }]` back, asked once in each of the first three languages
 * of the model (English when none is set). Otherwise
 * the `/pooling` contract of the vLLM NER plugin, the one iFinder's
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
import { startSpan, SpanKind } from '../../../../telemetry/spans.js';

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

/** The analyzer URL with the `/analyze` path. */
export function analyzeUrl(url) {
  const parsed = new URL(url);
  const trimmed = parsed.pathname.replace(/\/+$/u, '');
  parsed.pathname = trimmed.endsWith('/analyze') ? trimmed : `${trimmed}/analyze`;
  return parsed.toString();
}

/** The languages an analyzer is asked in: the model's, else English; at most three. */
function analyzerLanguages(info) {
  const languages = (info.languages || []).filter(language => /^[a-z]{2}$/u.test(language));
  return (languages.length ? languages : ['en']).slice(0, 3);
}

const serviceError = (code, status) =>
  Object.assign(new Error('NER service failed'), { code, ...(status ? { status } : {}) });

/**
 * Join overlapping or touching passages of the same kind, kind by kind, so a
 * name that several languages of an analyzer found, with another kind found
 * in between, is still one passage. Passages of different kinds stay apart.
 */
function joinEachKind(spans, text) {
  const byKind = new Map();
  for (const span of spans) {
    if (!byKind.has(span.kind)) byKind.set(span.kind, []);
    byKind.get(span.kind).push(span);
  }
  const byText = (a, b) => a.start - b.start || a.end - b.end;
  const joined = [...byKind.values()].flatMap(list => joinSameKind(list.sort(byText), text));
  return joined.sort(byText);
}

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
  const { url, model, maxChars = DEFAULT_MAX_CHARS, protocol = 'pooling' } = info.service;
  const analyzer = protocol === 'presidio';
  const endpoint = analyzer ? analyzeUrl(url) : poolingUrl(url);
  const post = async body => {
    // One CLIENT span per call: the service and its protocol, never the text.
    const span = startSpan('guardrail_entity_service', {
      kind: SpanKind.CLIENT,
      attributes: { 'ihub.guardrail.entity_protocol': analyzer ? 'presidio' : 'pooling' }
    });
    try {
      const response = await httpFetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
        },
        body: JSON.stringify(body),
        dependency: 'other',
        timeout: TIMEOUT_MS,
        signal
      });
      if (!response.ok) throw serviceError(`SERVICE_HTTP_${response.status}`, response.status);
      return await response.json().catch(() => null);
    } catch (error) {
      span.fail(error);
      throw error;
    } finally {
      span.end();
    }
  };
  // The analyzer answers entity types as they are (`PERSON`); the pooling
  // service in BIO labels (`B-PER`), which `parseLabel` takes apart.
  const typeOf = entity =>
    analyzer ? String(entity?.entity_type ?? '') : parseLabel(String(entity?.entity ?? '')).type;
  const spans = [];
  for (const piece of pieces(text, maxChars)) {
    const entities = [];
    if (analyzer) {
      for (const language of analyzerLanguages(info)) {
        const body = await post({
          text: piece.text,
          language,
          entities: Object.keys(info.kinds),
          ...(info.minScore != null ? { score_threshold: info.minScore } : {})
        });
        if (!Array.isArray(body)) throw serviceError('SERVICE_INVALID');
        entities.push(...body);
      }
    } else {
      const body = await post({ model, data: { text: piece.text } });
      const found = body?.data?.entities ?? body?.entities;
      if (!Array.isArray(found)) throw serviceError('SERVICE_INVALID');
      entities.push(...found);
    }
    const offsets = codePointOffsets(piece.text);
    for (const entity of entities) {
      const type = typeOf(entity);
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
  return dropCommonNouns(text, joinEachKind(spans, text));
}
