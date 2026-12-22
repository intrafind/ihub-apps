// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What an evaluation run can measure (#4433): one detector, or a whole
 * guardrail (the union of its detectors).
 *
 * An adapter turns a detector spec of a run request into something that finds
 * spans in a text. The registry is open: the entity model runner (slice 3) and
 * the model check (#4435) register their own adapters with
 * {@link registerEvalDetector}.
 *
 * Evaluation runs the detectors directly (`shared/guardrails/detect.js`, custom
 * patterns in the same sandbox as in production), never through the guardrail
 * chain: an evaluation writes no guardrail event and records no
 * `ihub.guardrail.checks`. The secrets detector is never evaluated (its values
 * are secrets), so a guardrail is measured on its pattern detectors only.
 *
 * @module services/guardrails/evaluation/adapters
 */
import { createHash } from 'node:crypto';
import { detectPatterns } from '../../../../shared/guardrails/detect.js';
import { BUILTIN_KINDS } from '../../../../shared/guardrails/kinds.js';
import { canonicalJson } from '../../../storage/canonicalJson.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import { detectorSchema } from '../../../validators/guardrailsConfigSchema.js';
import { runCustomRegex } from '../detectors/customRegex.js';
import { getCompiledGuardrails } from '../guardrailConfig.js';
import { findEntities, resolveEntityModel } from '../detectors/entities/entityDetection.js';
import { findingsOfSpans } from '../detectors/entities/entityLookup.js';
import { modelKinds } from '../detectors/entities/modelInfo.js';

/** Detector types a guardrail is measured on. */
const PATTERN_TYPES = new Set(['builtin', 'regex', 'wordlist']);

/**
 * @typedef {Object} ResolvedDetector
 * @property {string} key - Unique in a run: `guardrail:<id>` or `<type>:<hash>`
 * @property {string} type - The metric label: a detector type or `guardrail`
 * @property {string[]} kinds - Kinds it can find; other kinds are "not covered"
 * @property {Object} snapshot - What was measured, without words or patterns
 * @property {string} configHash - Changes when what was measured changes
 * @property {boolean} [resolveAtStart] - Resolved again when the run starts (pinned files)
 * @property {(text: string) => Array<Object>|Promise<Array<{start: number, end: number, kind: string, score?: number}>>} detect
 *   Throws (or rejects) when the detector fails on this text
 */

/** @type {Map<string, {resolve: (spec: Object) => ResolvedDetector, list?: () => Array<Object>}>} */
const registry = new Map();

/**
 * Register an adapter for a detector type.
 *
 * @param {string} type
 * @param {{resolve: (spec: Object) => ResolvedDetector|Promise<ResolvedDetector>, list?: () => Array<Object>|Promise<Array<Object>>}} adapter
 */
export function registerEvalDetector(type, adapter) {
  registry.set(type, adapter);
}

function hashOf(value) {
  return `sha256:${createHash('sha256').update(canonicalJson(value)).digest('hex')}`;
}

function unavailable(message, details) {
  return new ServiceError('GUARDRAIL_EVAL_DETECTOR_UNAVAILABLE', message, { details });
}

/** The kind a pattern finding is scored as: a custom pattern by its label. */
function evalKindOf(finding) {
  if (finding.kind === 'custom' && finding.label) return `custom:${finding.label}`;
  return finding.kind;
}

function kindsOf(detectors) {
  const kinds = new Set();
  for (const detector of detectors) {
    if (detector.type === 'builtin') for (const kind of detector.patterns) kinds.add(kind);
    else if (detector.type === 'wordlist') kinds.add('word');
    else if (detector.type === 'regex') kinds.add(`custom:${detector.label}`);
  }
  return [...kinds].sort((a, b) => a.localeCompare(b));
}

/** Run pattern detectors over a text, in the same sandbox as production. */
function patternDetect(detectors) {
  const compiled = new Map();
  return text => {
    const { findings } = detectPatterns(text, detectors, { runRegex: runCustomRegex, compiled });
    return findings.map(finding => ({
      start: finding.start,
      end: finding.end,
      kind: evalKindOf(finding)
    }));
  };
}

/** What a run stores about a detector: its type and counts, never words or patterns. */
function snapshotOf(detector) {
  if (detector.type === 'builtin') return { type: 'builtin', patterns: [...detector.patterns] };
  if (detector.type === 'wordlist') {
    return { type: 'wordlist', label: detector.label, words: detector.words.length };
  }
  if (detector.type === 'regex') return { type: 'regex', label: detector.label };
  return { type: detector.type };
}

function resolvePatternSpec(spec) {
  const { kind: _kind, ...config } = spec || {};
  const parsed = detectorSchema.safeParse(config);
  if (!parsed.success || !PATTERN_TYPES.has(parsed.data.type)) {
    throw unavailable('This detector cannot be evaluated', { type: config?.type ?? null });
  }
  const detector = parsed.data;
  const configHash = hashOf(detector);
  return {
    key: `${detector.type}:${configHash.slice(7, 19)}`,
    type: detector.type,
    kinds: kindsOf([detector]),
    snapshot: snapshotOf(detector),
    configHash,
    detect: patternDetect([detector])
  };
}

for (const type of PATTERN_TYPES) {
  registerEvalDetector(type, {
    resolve: resolvePatternSpec,
    list:
      type === 'builtin'
        ? () => [{ kind: 'detector', type: 'builtin', patterns: [...BUILTIN_KINDS] }]
        : undefined
  });
}

/**
 * The hash a guardrail's last evaluation is compared with: it changes when a
 * detector the evaluation measures changes, not when its action or reach does.
 *
 * @param {Object} guardrail
 * @returns {string}
 */
export function guardrailConfigHash(guardrail) {
  const detectors = guardrail?.detectors || [];
  const patterns = detectors
    .filter(detector => PATTERN_TYPES.has(detector.type))
    .map(({ type, patterns, label, words, wholeWord, pattern, flags }) => ({
      type,
      patterns,
      label,
      words,
      wholeWord,
      pattern,
      flags
    }));
  const entities = detectors
    .filter(detector => detector.type === 'entities')
    .map(({ model, kinds, minScore }) => ({ type: 'entities', model, kinds, minScore }));
  // A guardrail without an entity model keeps the hash it had before they existed.
  return hashOf(entities.length ? [...patterns, ...entities] : patterns);
}

/** Detectors of a guardrail the evaluation measures: patterns and entity models. */
const measuredOf = guardrail =>
  guardrail.detectors.filter(
    detector => PATTERN_TYPES.has(detector.type) || detector.type === 'entities'
  );

function findGuardrail(guardrailId) {
  return getCompiledGuardrails().find(guardrail => guardrail.id === guardrailId) || null;
}

registerEvalDetector('guardrail', {
  async resolve(spec) {
    const guardrail =
      typeof spec?.guardrailId === 'string' ? findGuardrail(spec.guardrailId) : null;
    if (!guardrail) {
      throw unavailable('No guardrail with this id', { guardrailId: spec?.guardrailId ?? null });
    }
    const measured = measuredOf(guardrail);
    if (measured.length === 0) {
      throw unavailable('This guardrail has no detector that can be evaluated', {
        guardrailId: guardrail.id
      });
    }
    const patterns = measured.filter(detector => PATTERN_TYPES.has(detector.type));
    const entityDetectors = measured.filter(detector => detector.type === 'entities');
    // The kinds an entity model finds for this guardrail: its own list, or all
    // the installed model maps. A model that is not installed fails each text.
    const kinds = new Set(kindsOf(patterns));
    for (const detector of entityDetectors) {
      const model = await resolveEntityModel(detector.model);
      const found = detector.kinds?.length ? detector.kinds : model ? modelKinds(model.info) : [];
      for (const kind of found) kinds.add(kind);
    }
    const findPatterns = patternDetect(patterns);
    return {
      key: `guardrail:${guardrail.id}`,
      type: 'guardrail',
      kinds: [...kinds].sort((a, b) => a.localeCompare(b)),
      snapshot: {
        type: 'guardrail',
        guardrailId: guardrail.id,
        detectorTypes: [...new Set(measured.map(detector => detector.type))]
      },
      configHash: guardrailConfigHash(guardrail),
      detect: entityDetectors.length
        ? async text => {
            const found = findPatterns(text);
            for (const detector of entityDetectors) {
              // Behind chats and tool calls, as the entity model evaluation reads.
              const spans = await findEntities(detector.model, text, {
                timeoutMs: detector.timeoutMs,
                priority: 'batch'
              });
              for (const finding of findingsOfSpans(detector, spans)) {
                found.push({
                  start: finding.start,
                  end: finding.end,
                  kind: finding.kind,
                  ...(typeof finding.score === 'number' ? { score: finding.score } : {})
                });
              }
            }
            return found;
          }
        : findPatterns
    };
  },
  list() {
    return getCompiledGuardrails()
      .filter(guardrail => measuredOf(guardrail).length > 0)
      .map(guardrail => ({
        kind: 'guardrail',
        guardrailId: guardrail.id,
        name: guardrail.name,
        kinds: [
          ...new Set([
            ...kindsOf(guardrail.detectors.filter(detector => PATTERN_TYPES.has(detector.type))),
            ...guardrail.detectors
              .filter(detector => detector.type === 'entities')
              .flatMap(detector => detector.kinds || [])
          ])
        ].sort((a, b) => a.localeCompare(b))
      }));
  }
});

/**
 * Resolve one detector spec of a run request.
 *
 * @param {Object} spec - `{ kind: 'guardrail', guardrailId }` or `{ kind: 'detector', type, ... }`
 * @returns {Promise<ResolvedDetector>}
 * @throws {ServiceError} `GUARDRAIL_EVAL_DETECTOR_UNAVAILABLE`
 */
export async function resolveEvalDetector(spec) {
  const type = spec?.kind === 'guardrail' ? 'guardrail' : spec?.type;
  const adapter = typeof type === 'string' ? registry.get(type) : null;
  if (!adapter) throw unavailable('This detector cannot be evaluated', { type: type ?? null });
  return adapter.resolve(spec);
}

/**
 * What can be evaluated now: the detectors with a ready-made spec and every
 * guardrail that has a pattern detector.
 *
 * @returns {Promise<Array<Object>>}
 */
export async function listEvalDetectors() {
  const items = [];
  for (const adapter of registry.values()) if (adapter.list) items.push(...(await adapter.list()));
  return items;
}

/** The detector types adapters are registered for. */
export function evalDetectorTypes() {
  return [...registry.keys()];
}
