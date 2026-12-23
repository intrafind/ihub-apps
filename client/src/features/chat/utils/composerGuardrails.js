// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { countKinds, detectPatterns } from '../../../../../shared/guardrails/detect.js';
import { maskText } from '../../../../../shared/guardrails/mask.js';

export { maskText };

/**
 * The browser check of the content guardrails (#4432, level 1): what the
 * guardrails the server sent (`GET /api/guardrails/client-config`) find in the
 * text of the composer, and the text with those findings masked.
 *
 * The same detector code as on the server (`shared/guardrails/detect.js`), so
 * both find the same thing. The server check always runs too; this one only
 * lets a person see and fix a finding before anything leaves the browser.
 */

/** Longest text the browser checks; the server checks the rest. */
export const MAX_BROWSER_CHECK_CHARS = 100_000;

/** Whether a guardrail has a detector that runs an admin's own pattern. */
export function hasCustomPattern(guardrail) {
  return (guardrail?.detectors || []).some(detector => detector?.type === 'regex');
}

/**
 * Check a text against the browser guardrails.
 *
 * @param {string} text
 * @param {Object[]} guardrails - From the client config
 * @param {Object} [options]
 * @param {Map<Object, RegExp|null>} [options.compiled] - Cache of compiled word lists
 * @returns {Array<{id: string, findings: Object[], kinds: Record<string, number>, complete: boolean}>}
 *   One entry per guardrail that found something; `complete` is false when
 *   it found more than it lists or the text is longer than the browser checks
 */
export function checkComposerText(text, guardrails, { compiled } = {}) {
  const full = typeof text === 'string' ? text : '';
  const value = full.slice(0, MAX_BROWSER_CHECK_CHARS);
  if (!value.trim()) return [];
  const results = [];
  for (const guardrail of guardrails || []) {
    const { findings, truncated } = detectPatterns(value, guardrail.detectors, { compiled });
    if (findings.length > 0) {
      results.push({
        id: guardrail.id,
        findings,
        kinds: countKinds(findings),
        // Every finding is listed: masking them leaves none behind.
        complete: truncated === 0 && full.length <= MAX_BROWSER_CHECK_CHARS
      });
    }
  }
  return results;
}

/** A placeholder of a masked value, as the server looks for it (`runChain.js`). */
const PLACEHOLDER = /\[[A-Z][A-Z0-9_]*_\d+\]/g;

/** Whether a guardrail also looks with the entity model in the browser (#4437). */
export function usesEntityModel(guardrail) {
  return (guardrail?.entities?.kinds?.length ?? 0) > 0;
}

/**
 * Add what the entity model of the browser found (#4437) to the results of
 * the patterns: per guardrail its kinds, at its confidence. A find inside one
 * of a pattern is dropped, and so is one inside a placeholder such as
 * `[NAME_1]`. Overlapping finds of one kind are one find.
 *
 * @param {ReturnType<typeof checkComposerText>} results
 * @param {string} text
 * @param {Array<{kind: string, start: number, end: number, score?: number}>} entities
 * @param {Object[]} guardrails - From the client config
 * @returns {ReturnType<typeof checkComposerText>} In the order of the guardrails
 */
export function addEntityFindings(results, text, entities, guardrails) {
  if (!entities?.length) return results;
  const placeholders = [...text.matchAll(PLACEHOLDER)].map(match => ({
    start: match.index,
    end: match.index + match[0].length
  }));
  const real = entities.filter(
    entity => !placeholders.some(each => entity.start >= each.start && entity.end <= each.end)
  );
  const byId = new Map(results.map(result => [result.id, result]));
  for (const guardrail of guardrails || []) {
    if (!usesEntityModel(guardrail)) continue;
    const { kinds, minScore = 0 } = guardrail.entities;
    const result = byId.get(guardrail.id);
    const findings = [...(result?.findings || [])];
    let added = false;
    for (const { kind, start, end, score = 1 } of real) {
      if (!kinds.includes(kind) || score < minScore) continue;
      if (findings.some(other => start >= other.start && end <= other.end)) continue;
      added = true;
      const same = findings.findIndex(
        other => other.kind === kind && start < other.end && end > other.start
      );
      if (same < 0) {
        findings.push({ kind, detector: 'entities', start, end });
      } else {
        const other = findings[same];
        findings[same] = {
          ...other,
          start: Math.min(start, other.start),
          end: Math.max(end, other.end)
        };
      }
    }
    if (!added) continue;
    findings.sort((a, b) => a.start - b.start);
    byId.set(guardrail.id, {
      id: guardrail.id,
      findings,
      kinds: countKinds(findings),
      complete: result ? result.complete : text.length <= MAX_BROWSER_CHECK_CHARS
    });
  }
  return (guardrails || []).map(guardrail => byId.get(guardrail.id)).filter(Boolean);
}

/**
 * The kinds of several results added up.
 *
 * @param {Array<{kinds: Record<string, number>}>} results
 * @returns {Record<string, number>}
 */
export function sumKinds(results) {
  const kinds = {};
  for (const result of results || []) {
    for (const [kind, count] of Object.entries(result.kinds || {})) {
      kinds[kind] = (kinds[kind] || 0) + count;
    }
  }
  return kinds;
}

/**
 * What the dialog shows for the guardrails the browser found something for,
 * in the shape of a server refusal's `details` (`chatPrecheck.js`), so one
 * dialog serves both.
 *
 * @param {Array<{id: string, kinds: Object}>} acting - Results of active guardrails that warn or block
 * @param {Map<string, Object>} byId - The guardrails of the client config
 * @returns {{code: string, details: Object}}
 */
export function browserRefusalOf(acting, byId) {
  const guardrails = acting.map(result => {
    const guardrail = byId.get(result.id);
    return {
      id: result.id,
      name: guardrail.name,
      message: guardrail.message,
      action: guardrail.action,
      kinds: result.kinds,
      ...(guardrail.reasonRequired ? { reasonRequired: true } : {})
    };
  });
  const choicesOf = result => byId.get(result.id)?.choices || ['edit'];
  const overridable = acting.every(result => choicesOf(result).includes('sendAnyway'));
  // Only when masking leaves nothing behind that the dialog promised to replace.
  const maskable = acting.every(
    result => choicesOf(result).includes('sendMasked') && result.complete !== false
  );
  return {
    code: acting.some(result => byId.get(result.id)?.action === 'block')
      ? 'GUARDRAIL_BLOCKED'
      : 'GUARDRAIL_WARNING',
    details: {
      source: 'browser',
      guardrails,
      kinds: sumKinds(acting),
      ...(overridable
        ? {
            overridable: true,
            reasonRequired: acting.some(result => byId.get(result.id)?.reasonRequired === true)
          }
        : {}),
      ...(maskable ? { maskable: true } : {})
    }
  };
}
