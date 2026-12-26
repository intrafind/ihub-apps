// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the browser needs to check a message while it is typed (#4432,
 * browser check level 1): the guardrails that apply to this person, app and
 * model, whose browser check is on, with their pattern detectors.
 *
 * Only guardrails an admin turned the browser check on for are sent: their
 * word lists and patterns become readable in the person's browser, and the
 * edit page says so. Secrets of the installation are never sent, and a
 * guardrail that only checks those has no browser check (schema). The browser
 * verdict never adds trust: the server check always runs.
 *
 * @module services/guardrails/clientConfig
 */
import crypto from 'node:crypto';
import { mayOverride, resolveApplicable } from './guardrailConfig.js';
import { guardrailMessage } from './contentGuardrails.js';
import { browserModelForClient } from './browserModel.js';
import { DEFAULT_BROWSER_ENTITY_KINDS } from '../../../shared/guardrails/kinds.js';

/** The detector fields the browser runs; nothing else of a detector is sent. */
function browserDetector(detector) {
  switch (detector.type) {
    case 'builtin':
      return { type: 'builtin', patterns: [...(detector.patterns || [])] };
    case 'wordlist':
      return {
        type: 'wordlist',
        label: detector.label,
        words: [...detector.words],
        wholeWord: detector.wholeWord !== false
      };
    case 'regex':
      return {
        type: 'regex',
        label: detector.label,
        pattern: detector.pattern,
        ...(detector.flags ? { flags: detector.flags } : {})
      };
    default:
      // `secrets` and anything later: server only.
      return null;
  }
}

/** A guardrail's name in the person's language. */
function nameOf(guardrail, language) {
  const name = guardrail?.name || {};
  const base = typeof language === 'string' ? language.split('-')[0] : null;
  return String(
    (language && name[language]) || (base && name[base]) || name.en || guardrail.id
  ).slice(0, 200);
}

/**
 * What the person may choose when the browser warns: "Send masked" where the
 * guardrail warns and its choices allow it (all choices when none are set),
 * "Send anyway" where they may overrule it.
 */
function choicesOf(guardrail, user) {
  const choices = ['edit'];
  const allowed = guardrail.warnChoices || ['edit', 'sendMasked', 'sendAnyway'];
  if (guardrail.action === 'warn' && allowed.includes('sendMasked')) choices.push('sendMasked');
  if (mayOverride(guardrail, user)) choices.push('sendAnyway');
  return choices;
}

/**
 * What the model in the browser looks for in a guardrail (#4437): those of the
 * kinds of its entity model on the server that browsers find, at its
 * confidence, else names and addresses. `null` when the guardrail does not use the browser's model, or
 * the model finds none of them.
 */
function entitiesOf(guardrail, browserModel) {
  if (!browserModel || guardrail.browser.model !== true) return null;
  const server = guardrail.detectors.find(detector => detector.type === 'entities');
  const wanted = server ? server.kinds || browserModel.kinds : DEFAULT_BROWSER_ENTITY_KINDS;
  const kinds = wanted.filter(kind => browserModel.kinds.includes(kind));
  if (kinds.length === 0) return null;
  return { kinds, ...(server?.minScore !== undefined ? { minScore: server.minScore } : {}) };
}

/**
 * The browser config of one person, app and model.
 *
 * @param {Object} params
 * @param {Object|null} params.user - `req.user`
 * @param {string|null} [params.appId]
 * @param {string|null} [params.modelId]
 * @param {string|null} [params.language]
 * @param {Object[]} [params.guardrails] - Compiled guardrails (tests)
 * @param {Object|null} [params.browserModel] - From `getBrowserModel`
 * @returns {{guardrails: Object[], browserModel: Object|null, etag: string}} `browserModel` only
 *   when one of the guardrails uses it
 */
export function buildClientConfig({
  user,
  appId = null,
  modelId = null,
  language = null,
  guardrails,
  browserModel = null
}) {
  const items = [];
  for (const guardrail of resolveApplicable({
    stage: 'input',
    user,
    appId,
    modelId,
    ...(guardrails ? { guardrails } : {})
  })) {
    if (!guardrail.browser?.enabled) continue;
    // The browser sees what the person types: nothing else of the request.
    if (!guardrail.scope.includes('userMessage')) continue;
    const detectors = guardrail.detectors.map(browserDetector).filter(Boolean);
    const entities = entitiesOf(guardrail, browserModel);
    if (detectors.length === 0 && !entities) continue;
    items.push({
      id: guardrail.id,
      name: nameOf(guardrail, language),
      message: guardrailMessage(guardrail, language),
      mode: guardrail.browser.mode === 'active' ? 'active' : 'test',
      action: guardrail.action,
      choices: choicesOf(guardrail, user),
      ...(guardrail.override?.reasonRequired ? { reasonRequired: true } : {}),
      detectors,
      ...(entities ? { entities } : {})
    });
  }
  const model = items.some(item => item.entities) ? browserModelForClient(browserModel) : null;
  const etag = crypto
    .createHash('sha256')
    .update(JSON.stringify([items, model]))
    .digest('base64url');
  return { guardrails: items, browserModel: model, etag: `"${etag.slice(0, 27)}"` };
}
