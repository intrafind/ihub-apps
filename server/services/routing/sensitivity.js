// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How sensitive a turn is: the level of automatic model routing (concept
 * `concepts/auto-model-routing-2026-12/`, "How a turn is routed", step 1).
 *
 * The level is the highest of the start level, the rules that the guardrail
 * detectors' findings meet, and the minimum levels of the app and the
 * person's groups. Routing ships no detectors of
 * its own: rules name the built-in kinds of `shared/guardrails/` and word
 * lists, and run through the same `detectPatterns`.
 *
 * Pure apart from the compile cache: no I/O, no clock. The result holds rule
 * ids and counts, never text or matched values.
 *
 * @module services/routing/sensitivity
 */
import { compileWordlist, detectPatterns } from '../../../shared/guardrails/detect.js';
import { highestLevel, levelRank } from '../../../shared/routing/levels.js';

/** Compiled detectors per policy object: compiled once, reused for every turn. */
const compiledPolicies = new WeakMap();

/**
 * A value as the allowlist compares it: no spaces, dots or dashes, upper case
 * (so `DE89 3704 0044 …` and `de89370400…` are the same IBAN).
 *
 * @param {string} value
 * @returns {string}
 */
export function allowlistKey(value) {
  return String(value || '')
    .replace(/[\s.\-–]/g, '')
    .toUpperCase();
}

/**
 * The detectors and lookups a policy needs, built once per policy object.
 *
 * @param {Object} policy - A validated `modelRouting.json`
 * @returns {{rules: Object[], detectors: Object[], compiled: Map, allowed: Set<string>, ownDomains: string[]}}
 */
export function compilePolicy(policy) {
  const cached = compiledPolicies.get(policy);
  if (cached) return cached;
  const rules = (policy.levelRules || []).filter(rule => rule.enabled !== false);
  const kinds = [...new Set(rules.flatMap(rule => rule.kinds || []))];
  const detectors = [];
  if (kinds.length > 0) detectors.push({ type: 'builtin', patterns: kinds });
  const compiled = new Map();
  for (const rule of rules) {
    if (!rule.keywords) continue;
    const detector = { type: 'wordlist', label: rule.id, words: rule.keywords, wholeWord: true };
    compiled.set(detector, compileWordlist(detector));
    detectors.push(detector);
  }
  const result = {
    rules,
    detectors,
    compiled,
    allowed: new Set((policy.allowlist?.values || []).map(allowlistKey)),
    ownDomains: (policy.allowlist?.emailDomains || []).map(domain => domain.toLowerCase())
  };
  compiledPolicies.set(policy, result);
  return result;
}

function inOwnDomain(address, ownDomains) {
  const at = address.lastIndexOf('@');
  if (at === -1 || ownDomains.length === 0) return false;
  const domain = address.slice(at + 1).toLowerCase();
  return ownDomains.some(own => domain === own || domain.endsWith(`.${own}`));
}

/**
 * Which rules the text meets.
 *
 * @param {Object} compiledPolicy - From {@link compilePolicy}
 * @param {string} text
 * @returns {{hits: Array<{id: string, level: string, count: number}>, truncated: boolean}}
 */
export function matchRules(compiledPolicy, text) {
  const { rules, detectors, compiled, allowed, ownDomains } = compiledPolicy;
  if (!text || detectors.length === 0) return { hits: [], truncated: false };
  const { findings, truncated } = detectPatterns(text, detectors, { compiled });
  const byKind = new Map();
  const byLabel = new Map();
  for (const finding of findings) {
    const value = text.slice(finding.start, finding.end);
    if (allowed.has(allowlistKey(value))) continue;
    if (finding.kind === 'email' && inOwnDomain(value, ownDomains)) continue;
    const bucket = finding.kind === 'word' ? byLabel : byKind;
    const key = finding.kind === 'word' ? finding.label : finding.kind;
    if (!bucket.has(key)) bucket.set(key, []);
    bucket.get(key).push(finding.kind === 'email' ? value.toLowerCase() : allowlistKey(value));
  }
  const hits = [];
  for (const rule of rules) {
    const values = rule.keywords
      ? byLabel.get(rule.id) || []
      : rule.kinds.flatMap(kind => byKind.get(kind) || []);
    if (values.length === 0) continue;
    const count = rule.minDistinct ? new Set(values).size : values.length;
    if (count >= (rule.minDistinct || rule.minCount || 1)) {
      hits.push({ id: rule.id, level: rule.level, count });
    }
  }
  return { hits, truncated: truncated > 0 };
}

/**
 * The minimum levels that apply to a turn.
 *
 * @param {Object} policy
 * @param {{appId?: string, groups?: string[]}} scope
 * @returns {Array<{source: string, id: string, level: string}>}
 */
export function floorsFor(policy, { appId, groups = [] } = {}) {
  const floors = policy.floors || {};
  const out = [];
  if (appId && floors.apps?.[appId]) {
    out.push({ source: 'floor_app', id: appId, level: floors.apps[appId] });
  }
  for (const group of groups) {
    if (floors.groups?.[group]) {
      out.push({ source: 'floor_group', id: group, level: floors.groups[group] });
    }
  }
  return out;
}

/**
 * The level of a turn.
 *
 * @param {Object} policy - A validated `modelRouting.json`
 * @param {Object} input
 * @param {string} input.text - Everything of the turn that is scanned
 * @param {string} [input.appId]
 * @param {string[]} [input.groups]
 * @param {(policy: Object, text: string) => Object} [input.match] - Replaces {@link matchRules} (tests)
 * @returns {{level: string, rank: number, levelSources: Array<Object>, detectorError: boolean, truncated: boolean}}
 */
export function assessLevel(policy, { text, appId, groups, match } = {}) {
  if (!Array.isArray(policy?.levels) || policy.levels.length === 0) {
    // Only a validated policy reaches here; anything else must not pass as harmless.
    throw new TypeError('A model routing policy needs levels');
  }
  const levelSources = [];
  let detectorError = false;
  let truncated = false;
  try {
    const result = match
      ? match(policy, text)
      : matchRules(compilePolicy(policy), typeof text === 'string' ? text : '');
    truncated = result.truncated;
    for (const hit of result.hits) {
      levelSources.push({ source: 'rule', id: hit.id, level: hit.level, count: hit.count });
    }
  } catch {
    // A detector that fails must not make the turn look harmless.
    detectorError = true;
    levelSources.push({
      source: 'detector_error',
      level: policy.unsure?.detectorError || policy.levels[policy.levels.length - 1].id
    });
  }
  levelSources.push(...floorsFor(policy, { appId, groups }));
  const level = highestLevel(policy.levels, [
    policy.unsure?.startLevel,
    ...levelSources.map(source => source.level)
  ]);
  return {
    level,
    rank: levelRank(policy.levels, level),
    levelSources,
    detectorError,
    truncated
  };
}
