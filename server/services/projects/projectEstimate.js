// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Estimating a project's size in tokens and what that means for the prompt.
 *
 * The estimate reads every item the way a chat would (link items are fetched,
 * with the caller's rights for iFinder), counts the tokens of its text and
 * recommends, per item and for the project, whether the text belongs in the
 * prompt or is better searched with the knowledge tools. It is a guide: the
 * real decision of a request is the planner's (`KnowledgeScopePlanner`), made
 * against the model's context window.
 *
 * @module services/projects/projectEstimate
 */
import { estimateTokens } from '../../../shared/tokenEstimator.js';
import { getItemText } from '../knowledge/ItemTextService.js';
import { CONTEXT_SHARE, loadAllBudget } from '../knowledge/KnowledgeScopePlanner.js';

/** The share of the load-all budget a project may take and still be put into the prompt as is. */
const COMFORTABLE_SHARE = 0.5;
/** The share of the load-all budget one document may take and still be pinned. */
const PIN_SHARE = 0.2;

/**
 * The recommendation for one document.
 *
 * - `prompt`: small enough to pin (always in the prompt) or to be loaded with its project.
 * - `search`: large; leave it to the knowledge tools.
 * - `unknown`: its size could not be measured.
 *
 * @param {number|null} tokens
 * @param {number} budgetTokens
 * @returns {{recommendation: 'prompt'|'search'|'unknown', reason: string}}
 */
export function recommendForItem(tokens, budgetTokens) {
  if (!Number.isFinite(tokens)) return { recommendation: 'unknown', reason: 'unmeasured' };
  if (tokens <= budgetTokens * PIN_SHARE) return { recommendation: 'prompt', reason: 'small' };
  return { recommendation: 'search', reason: 'large' };
}

/**
 * The recommendation for a whole project.
 *
 * - `prompt` / `comfortable`: well inside the budget; link it in `context` mode.
 * - `prompt` / `tight`: fits, but takes most of the budget that other projects share.
 * - `search` / `exceeds`: over the budget; link it in `tools` mode (or `auto`, which searches it).
 *
 * @param {number} tokens - Measured tokens (items without a size are not counted).
 * @param {number} budgetTokens
 * @param {{unmeasured?: number}} [options]
 * @returns {{recommendation: 'prompt'|'search'|'unknown', reason: string}}
 */
export function recommendForProject(tokens, budgetTokens, { unmeasured = 0 } = {}) {
  if (tokens > budgetTokens) return { recommendation: 'search', reason: 'exceeds' };
  if (unmeasured > 0) return { recommendation: 'unknown', reason: 'incomplete' };
  if (tokens === 0) return { recommendation: 'unknown', reason: 'empty' };
  if (tokens <= budgetTokens * COMFORTABLE_SHARE) {
    return { recommendation: 'prompt', reason: 'comfortable' };
  }
  return { recommendation: 'prompt', reason: 'tight' };
}

/**
 * The budget an estimate measures against: what a request with the platform's
 * default model may load in full (`loadAllBudget`: 40 % of the model's context
 * window, capped by the platform limit `loadAllMaxTokens`).
 *
 * The default model is the enabled model with `default: true`, as a request
 * without a model of its own finds it (`RequestBuilder`). Without one, or when
 * it states no context window, the budget is the platform limit.
 *
 * @param {Array<{id: string, name?: Object|string, default?: boolean, enabled?: boolean,
 *   contextWindow?: number}>|null|undefined} models - The configured models.
 * @param {{loadAllMaxTokens?: number}} settings - `projectSettings(...)`.
 * @returns {{budgetTokens: number,
 *   budgetModel: {id: string, name: Object|string, contextWindow: number}|null,
 *   budgetLimitedBy: 'model'|'platform'}} `budgetModel` names the model the budget was
 *   computed with (its `name` as the model list serves it, localized by the client);
 *   `budgetLimitedBy` says which bound won: `model` when 40 % of its window is below the
 *   platform limit, `platform` otherwise.
 *
 * @example
 * estimateBudgetOf([{ id: 'gpt-5', default: true, contextWindow: 128000 }], { loadAllMaxTokens: 60000 });
 * // { budgetTokens: 51200, budgetModel: { id: 'gpt-5', name: 'gpt-5', contextWindow: 128000 },
 * //   budgetLimitedBy: 'model' }
 */
export function estimateBudgetOf(models, settings) {
  const cap = loadAllBudget(null, settings);
  const model =
    (Array.isArray(models) ? models : []).find(
      entry => entry && entry.default === true && entry.enabled !== false
    ) ?? null;
  const contextWindow = Number(model?.contextWindow);
  if (!model || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return { budgetTokens: cap, budgetModel: null, budgetLimitedBy: 'platform' };
  }
  const budgetTokens = loadAllBudget(model, settings);
  return {
    budgetTokens,
    budgetModel: { id: model.id, name: model.name || model.id, contextWindow },
    budgetLimitedBy: budgetTokens < cap ? 'model' : 'platform'
  };
}

/**
 * Estimate one project: read its items, count tokens, recommend.
 *
 * @param {Object} project - A stored project.
 * @param {Object} options
 * @param {Object|null} options.user - The reader; link items are fetched with their rights.
 * @param {string} [options.language]
 * @param {number} options.budgetTokens - What a prompt may load in full ({@link estimateBudgetOf}).
 * @param {{id: string, name: Object|string, contextWindow: number}|null} [options.budgetModel] -
 *   The model the budget was computed with; returned as is.
 * @param {'model'|'platform'} [options.budgetLimitedBy='platform'] - Which bound set the
 *   budget; returned as is.
 * @param {number} [options.toolResultBudgetTokens]
 * @returns {Promise<{projectId: string, tokens: number, budgetTokens: number,
 *   budgetModel: Object|null, budgetLimitedBy: 'model'|'platform',
 *   toolResultBudgetTokens: number|null, share: number, minContextWindow: number,
 *   unmeasured: number, recommendation: string, reason: string, items: Array<Object>}>}
 */
export async function estimateProject(
  project,
  {
    user,
    language = 'en',
    budgetTokens,
    budgetModel = null,
    budgetLimitedBy = 'platform',
    toolResultBudgetTokens = null
  }
) {
  const items = [];
  let total = 0;
  let unmeasured = 0;
  for (const item of project.items || []) {
    const base = { id: item.id, name: item.name, kind: item.kind, storage: item.storage };
    // A search without a fixed query is never loaded in full: the model's
    // terms become the query. It has no size to estimate.
    if (item.kind === 'ifinder-query' && !item.ref?.query) {
      items.push({
        ...base,
        ok: true,
        tokens: null,
        dynamic: true,
        recommendation: 'search',
        reason: 'dynamic'
      });
      continue;
    }
    const at = Date.now();
    try {
      // A stored text was counted when it was extracted: use that count and
      // neither decrypt nor tokenize a text of up to 10 MB again.
      const stored =
        item.storage === 'text' &&
        (item.status === 'ready' || item.status === 'stale') &&
        Number.isFinite(item.text?.tokens)
          ? item.text
          : null;
      const {
        text,
        truncated,
        failed = []
      } = stored
        ? { text: null, truncated: stored.truncated === true }
        : await getItemText(project, item, {
            user,
            chatId: `project-estimate-${project.id}-${item.id}`,
            language,
            purpose: 'estimate'
          });
      const tokens = stored ? stored.tokens : estimateTokens(text);
      total += tokens;
      items.push({
        ...base,
        ok: true,
        chars: stored ? (stored.chars ?? null) : text.length,
        tokens,
        // The source handed over only the start of the document, or lacks
        // documents it could not fetch: the real size is larger.
        ...(truncated ? { truncated: true } : {}),
        ...(failed.length ? { incomplete: true } : {}),
        duration: Date.now() - at,
        ...(truncated || failed.length
          ? { recommendation: 'search', reason: 'partial' }
          : recommendForItem(tokens, budgetTokens))
      });
    } catch (error) {
      unmeasured += 1;
      items.push({
        ...base,
        ok: false,
        tokens: null,
        error: error.message,
        code: error.code || 'ERROR',
        duration: Date.now() - at,
        recommendation: 'unknown',
        reason: 'unmeasured'
      });
    }
  }
  // The planner searches a project whose documents it could not load whole,
  // and one with an iFinder search it can only run with the model's terms.
  const dynamic = items.some(entry => entry.dynamic);
  const partial = items.some(entry => entry.truncated || entry.incomplete);
  const verdict = dynamic
    ? { recommendation: 'search', reason: 'dynamic' }
    : partial
      ? { recommendation: 'search', reason: 'partial' }
      : recommendForProject(total, budgetTokens, { unmeasured });
  return {
    projectId: project.id,
    tokens: total,
    budgetTokens,
    budgetModel,
    budgetLimitedBy,
    toolResultBudgetTokens,
    share: budgetTokens > 0 ? total / budgetTokens : 0,
    // The smallest context window with which `auto` loads the project in full.
    minContextWindow: Math.ceil(total / CONTEXT_SHARE),
    unmeasured,
    ...verdict,
    items
  };
}
