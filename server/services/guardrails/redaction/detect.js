// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The engines of the redaction app (#4436) and how their findings are merged.
 *
 * - `patterns`: the built-in patterns of the content guardrails (e-mail,
 *   phone, IBAN, credit card, German tax ID, keys) and the word lists and own
 *   patterns of the installation's guardrails (all enabled ones, or those the
 *   app names in `wordLists`).
 * - `entities`: the first entity model an admin has installed and switched on
 *   (names, addresses, organisations, dates of birth).
 * - `llm`: an admin-picked model that returns spans; a later slice.
 *
 * Findings of one kind that overlap become one, with every engine that found
 * it. The text of a finding is the original text at its offsets, never what
 * an engine said it found.
 *
 * @module services/guardrails/redaction/detect
 */
import { detectPatterns } from '../../../../shared/guardrails/detect.js';
import { BUILTIN_KINDS } from '../../../../shared/guardrails/kinds.js';
import { redactionKindOf } from '../../../../shared/redaction/kinds.js';
import { getCompiledGuardrails } from '../guardrailConfig.js';
import { runCustomRegex } from '../detectors/customRegex.js';
import { findEntities, resolveEntityModel } from '../detectors/entities/entityDetection.js';
import { entityModelConfigs } from '../detectors/entities/entityModels.js';

/** Characters the pattern engine reads at a time, cut at a line break. */
export const PATTERN_CHUNK_CHARS = 4000;

/** Findings one job keeps at most; more are counted, not listed. */
export const MAX_FINDINGS = 5000;

/**
 * The word lists and own patterns the app applies: those of every enabled
 * guardrail, or of the guardrails the app names.
 *
 * @param {string[]|undefined} wordLists - Guardrail ids from `redactionConfig.wordLists`
 * @param {Object[]} [guardrails] - Compiled guardrails (tests)
 * @returns {Object[]} Detector configs (`wordlist`, `regex`)
 */
export function ownDetectorsOf(wordLists, guardrails = getCompiledGuardrails()) {
  const wanted = Array.isArray(wordLists) ? new Set(wordLists) : null;
  const detectors = [];
  for (const guardrail of guardrails) {
    if (!guardrail || guardrail.enabled === false) continue;
    if (wanted && !wanted.has(guardrail.id)) continue;
    for (const detector of guardrail.detectors || []) {
      if (detector?.type === 'wordlist' || detector?.type === 'regex') detectors.push(detector);
    }
  }
  return detectors;
}

/** How far each piece reaches into the next, so a value across a cut is still found whole. */
export const PATTERN_CHUNK_OVERLAP = 400;

/**
 * Pieces of a text of about `size` characters, cut after a line break where
 * there is one, else after a space. Each piece owns `[start, end)` and its
 * `text` reaches `overlap` characters further, so a value that crosses the
 * cut is still matched whole in the piece that owns its start.
 */
export function chunksOf(text, size = PATTERN_CHUNK_CHARS, overlap = PATTERN_CHUNK_OVERLAP) {
  const chunks = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const breakAt = text.lastIndexOf('\n', end);
      const spaceAt =
        breakAt > start ? -1 : Math.max(text.lastIndexOf(' ', end), text.lastIndexOf('\t', end));
      if (breakAt > start) end = breakAt + 1;
      else if (spaceAt > start) end = spaceAt + 1;
    }
    chunks.push({ start, end, text: text.slice(start, Math.min(text.length, end + overlap)) });
    start = end;
  }
  return chunks;
}

/**
 * The pattern engine over a whole text.
 *
 * @param {string} text
 * @param {Object[]} ownDetectors - From {@link ownDetectorsOf}
 * @returns {Array<{kind: string, label: string|null, start: number, end: number, engine: 'patterns'}>}
 */
export function findWithPatterns(text, ownDetectors) {
  const detectors = [{ type: 'builtin', patterns: [...BUILTIN_KINDS] }, ...ownDetectors];
  const found = [];
  // How far the finds of the earlier pieces reach: a piece's find inside
  // that range is the tail of a value an earlier piece found whole.
  let coveredUntil = 0;
  for (const chunk of chunksOf(text)) {
    const { findings } = detectPatterns(chunk.text, detectors, {
      runRegex: (detector, normalized) => runCustomRegex(detector, normalized),
      maxPerDetector: 1000
    });
    let reach = coveredUntil;
    for (const finding of findings) {
      const start = finding.start + chunk.start;
      const end = finding.end + chunk.start;
      // Starts in the overlap: the next piece owns it.
      if (start >= chunk.end) continue;
      if (start < coveredUntil) continue;
      reach = Math.max(reach, end);
      found.push({
        kind: redactionKindOf(finding.kind),
        label: finding.label || null,
        start,
        end,
        engine: 'patterns'
      });
    }
    coveredUntil = reach;
  }
  return found;
}

/**
 * The entity model the app reads with: the first one an admin has installed
 * and switched on, or null.
 *
 * @returns {Promise<Object|null>} `resolveEntityModel` result
 */
export async function availableEntityModel() {
  for (const config of entityModelConfigs()) {
    const model = await resolveEntityModel(config.id);
    if (model) return model;
  }
  return null;
}

/**
 * The entity engine over a whole text.
 *
 * @param {string} text
 * @param {string} modelId
 * @param {{signal?: AbortSignal}} [options]
 */
export async function findWithEntities(text, modelId, { signal } = {}) {
  const spans = await findEntities(modelId, text, { signal, priority: 'batch' });
  return spans.map(span => ({
    kind: redactionKindOf(span.kind),
    label: null,
    start: span.start,
    end: span.end,
    engine: 'entities',
    ...(typeof span.score === 'number' ? { confidence: span.score } : {})
  }));
}

/**
 * Merge the findings of all engines: one finding per kind and place.
 *
 * @param {string} text - The original, for each finding's text
 * @param {Array<{kind: string, label: string|null, start: number, end: number, engine: string, confidence?: number}>} raw
 * @returns {{findings: Array<{kind: string, label: string|null, text: string, start: number, end: number, engines: string[], confidence?: number}>, truncated: number}}
 */
export function mergeFindings(text, raw) {
  const sorted = raw
    .filter(item => item.end > item.start && item.start >= 0 && item.end <= text.length)
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const merged = [];
  const open = new Map();
  for (const item of sorted) {
    const key = `${item.kind}\u0000${item.label || ''}`;
    const last = open.get(key);
    if (last && item.start < last.end) {
      last.end = Math.max(last.end, item.end);
      if (!last.engines.includes(item.engine)) last.engines.push(item.engine);
      if (typeof item.confidence === 'number') {
        last.confidence = Math.max(last.confidence ?? 0, item.confidence);
      }
      continue;
    }
    const finding = {
      kind: item.kind,
      label: item.label || null,
      start: item.start,
      end: item.end,
      engines: [item.engine],
      ...(typeof item.confidence === 'number' ? { confidence: item.confidence } : {})
    };
    open.set(key, finding);
    merged.push(finding);
  }
  const kept = merged.slice(0, MAX_FINDINGS);
  return {
    findings: kept.map(finding => ({ ...finding, text: text.slice(finding.start, finding.end) })),
    truncated: merged.length - kept.length
  };
}
