// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What an entity model found, ready for the guardrail chain (#4434 slice 4).
 *
 * The chain and the masking run synchronously, on the event loop or in the
 * check thread. An entity model answers later, from its own thread or an NER
 * service. So the chain does not ask the model: it reads a lookup table of
 * texts the model has already read. A text that is not in the table yet is
 * noted as missing, and the caller (`entityDetection.js`, `withEntities`)
 * has the model read it and runs the chain again. A text the model could not
 * read is in the table with the failure, which the chain counts as the
 * detector's failure (the guardrail's `onError`).
 *
 * Imports nothing that reads configuration or starts a thread, so the check
 * thread can use it.
 *
 * @module services/guardrails/detectors/entities/entityLookup
 */
import crypto from 'node:crypto';

/** Thrown for a text the model has not read yet; never seen outside a round. */
export const ENTITIES_PENDING = 'ENTITIES_PENDING';

/**
 * The key of a text as one model reads it.
 *
 * @param {string} model - The model id
 * @param {string} text
 * @returns {string}
 */
export function entityKey(model, text) {
  return crypto.createHash('sha256').update(model).update('\u0000').update(text).digest('hex');
}

const fail = code => Object.assign(new Error('Entity model could not read the text'), { code });

/**
 * A detector's findings from a model's spans: only the kinds it asks for, and
 * only at or above its own minimum confidence.
 *
 * @param {Object} detector - `{ type: 'entities', model, kinds?, minScore? }`
 * @param {Array<{start: number, end: number, kind: string, score?: number}>} spans
 * @returns {Array<{kind: string, detector: 'entities', start: number, end: number, score?: number}>}
 */
export function findingsOfSpans(detector, spans) {
  const kinds = Array.isArray(detector.kinds) && detector.kinds.length ? detector.kinds : null;
  const minScore = typeof detector.minScore === 'number' ? detector.minScore : 0;
  const findings = [];
  for (const span of spans || []) {
    if (kinds && !kinds.includes(span.kind)) continue;
    if (typeof span.score === 'number' && span.score < minScore) continue;
    findings.push({
      kind: span.kind,
      detector: 'entities',
      start: span.start,
      end: span.end,
      ...(typeof span.score === 'number' ? { score: span.score } : {})
    });
  }
  return findings;
}

export class EntityLookup {
  /**
   * @param {Map<string, {spans?: Array<Object>, error?: string}>} [table] - By {@link entityKey}
   */
  constructor(table = new Map()) {
    this.table = table;
    /** @type {Map<string, {model: string, text: string}>} */
    this.missing = new Map();
    this.find = this.find.bind(this);
  }

  /**
   * The findings of a detector in a text, as the chain's detectors give them.
   *
   * @param {Object} detector
   * @param {string} text
   * @returns {Array<Object>}
   * @throws {Error} `ENTITIES_PENDING` for a text not read yet; the model's failure code
   *   (`GUARDRAIL_TIMEOUT` when it ran out of time) for one it could not read
   */
  find(detector, text) {
    if (typeof text !== 'string' || text.length === 0) return [];
    const key = entityKey(detector.model, text);
    const known = this.table.get(key);
    if (!known) {
      this.missing.set(key, { model: detector.model, text });
      throw fail(ENTITIES_PENDING);
    }
    if (known.error) throw fail(known.error);
    return findingsOfSpans(detector, known.spans);
  }

  /** The table as plain data, for the check thread. */
  toJSON() {
    return Object.fromEntries(this.table);
  }

  /**
   * A lookup over a table sent to the check thread.
   *
   * @param {Object} data - From {@link EntityLookup#toJSON}
   * @returns {EntityLookup}
   */
  static fromJSON(data) {
    return new EntityLookup(new Map(Object.entries(data || {})));
  }

  /** The texts not read yet, as plain data. */
  missingList() {
    return [...this.missing.values()];
  }
}

/**
 * Whether a guardrail reads text with an entity model.
 *
 * @param {Object} guardrail
 * @returns {boolean}
 */
export function usesEntities(guardrail) {
  return Boolean(guardrail?.detectors?.some(detector => detector.type === 'entities'));
}
