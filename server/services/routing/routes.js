// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Routes of automatic model routing (concept
 * `concepts/auto-model-routing-2026-12/`, "How a turn is routed", step 4):
 * which kind of request a message is, so the router prefers the models the
 * admin listed for it. Routes only order the models cleared for the turn's
 * level; they never let a turn reach a model below it.
 *
 * - **Patterns** run on the last user message, each time-limited
 *   (`customRegex.js`). The first route with a matching pattern wins.
 * - **The judge** (off by default) is a model cleared for the highest level,
 *   with its model's own sampling. It reads the route descriptions and
 *   examples and the person's last messages, and answers with one route id
 *   or `other`. It runs only when no pattern matched, with a short timeout
 *   and no retry; a slow or failing judge means the default route.
 * - Otherwise the **default route**.
 *
 * @module services/routing/routes
 */
import llmClient from '../loop/LLMClient.js';
import logger from '../../utils/logger.js';
import { cutMiddle, matchPatternRoute, userTexts } from './routePatterns.js';
import { isClearedFor } from '../../../shared/routing/levels.js';
import { recordRoutingJudge } from '../../telemetry/metrics.js';

const COMPONENT = 'ModelRouting';

export { crossCheckExamples, matchPatternRoute } from './routePatterns.js';

/** What the judge came to (`ihub.routing.judge.calls`, the stored decision). */
export const JUDGE_STATUSES = Object.freeze(['ok', 'other', 'timeout', 'error', 'skipped']);

/** Where the route of a turn came from. */
export const ROUTE_SOURCES = Object.freeze(['pattern', 'judge', 'default']);

/** How much of the conversation the judge reads. */
const JUDGE_MAX_CHARS = 4000;
const JUDGE_EARLIER_MESSAGES = 2;
const JUDGE_MAX_TOKENS = 20;

/**
 * The judge model, when it can be asked: on, configured, enabled, and cleared
 * for the highest level (it reads the message before its level counts).
 *
 * @param {Object} policy
 * @param {Array<Object>} models - All configured models
 * @returns {Object|null}
 */
export function judgeModelOf(policy, models) {
  const judge = policy?.router?.judge;
  if (!judge?.enabled || !judge.modelId || (policy.router.routes || []).length === 0) return null;
  const model = (Array.isArray(models) ? models : []).find(
    candidate => candidate?.id === judge.modelId && candidate.enabled !== false
  );
  const top = policy.levels.at(-1)?.id;
  if (!model || !top || !isClearedFor(policy.levels, model, top)) return null;
  return model;
}

/**
 * What the judge is told and asked: the routes, and at most the last three
 * messages of the person, cut from the middle.
 *
 * @param {Object} policy
 * @param {Array<Object>} messages
 * @param {string|null} [currentRouteId] - The chat's route so far, as a hint
 * @returns {Array<{role: string, content: string}>}
 */
export function buildJudgeMessages(policy, messages, currentRouteId = null) {
  const routes = policy.router.routes
    .map(route => {
      const examples = (route.examples || []).map(example => `  - ${example}`).join('\n');
      return `- ${route.id}: ${route.description.en}${examples ? `\n  Examples:\n${examples}` : ''}`;
    })
    .join('\n');
  const texts = userTexts(messages).slice(-(JUDGE_EARLIER_MESSAGES + 1));
  const conversation = cutMiddle(
    texts.map((text, index) => `[${index + 1}] ${text}`).join('\n\n'),
    JUDGE_MAX_CHARS
  );
  return [
    {
      role: 'system',
      content:
        'You sort requests into routes. Answer with the id of the one route that fits the ' +
        'last message best, or "other" when none fits. Answer with the id only.\n\nRoutes:\n' +
        routes +
        (currentRouteId ? `\n\nThe conversation so far was on the route ${currentRouteId}.` : '')
    },
    { role: 'user', content: conversation }
  ];
}

/** The route id in a judge's answer, or `other`. */
export function parseJudgeAnswer(answer, routes) {
  const ids = new Set(routes.map(route => route.id));
  let text = String(answer ?? '').trim();
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed.route === 'string') text = parsed.route;
  } catch {
    // A plain answer.
  }
  const token = text
    .toLowerCase()
    .replace(/["'`.]/g, '')
    .trim()
    .split(/\s+/)[0];
  return ids.has(token) ? token : 'other';
}

/**
 * Ask the judge which route a turn is on. Never throws: a judge that is off,
 * slow or failing yields no route, and the turn takes the default route.
 *
 * @param {Object} input
 * @param {Object} input.policy
 * @param {Array<Object>} input.models - All configured models
 * @param {Array<Object>} input.messages - The conversation
 * @param {Object} [input.user] - Charged for the call
 * @param {string} [input.appId]
 * @param {string} [input.chatId]
 * @param {string|null} [input.currentRouteId]
 * @param {AbortSignal} [input.signal]
 * @returns {Promise<{routeId: string|null, status: string}>}
 */
export async function askJudge({
  policy,
  models,
  messages,
  user,
  appId,
  chatId,
  currentRouteId = null,
  signal
}) {
  const model = judgeModelOf(policy, models);
  if (!model) {
    if (policy?.router?.judge?.enabled) recordRoutingJudge({ status: 'skipped' });
    return { routeId: null, status: 'skipped' };
  }
  const started = process.hrtime.bigint();
  const routes = policy.router.routes;
  let status = 'error';
  let routeId = null;
  try {
    const response = await llmClient.complete({
      model,
      messages: buildJudgeMessages(policy, messages, currentRouteId),
      options: {
        maxTokens: JUDGE_MAX_TOKENS,
        thinkingEnabled: false,
        user,
        ...(model.supportsStructuredOutput
          ? {
              responseSchema: {
                type: 'object',
                properties: {
                  route: { type: 'string', enum: [...routes.map(r => r.id), 'other'] }
                },
                required: ['route'],
                additionalProperties: false
              }
            }
          : {})
      },
      timeoutMs: policy.router.judge.timeoutMs,
      retries: 0,
      signal,
      contentLevel: policy.levels.at(-1).id,
      telemetry: { autoRun: false, kind: 'utility', purpose: 'routing-judge', user, appId, chatId }
    });
    const answer = parseJudgeAnswer(response?.content, routes);
    status = answer === 'other' ? 'other' : 'ok';
    routeId = answer === 'other' ? null : answer;
  } catch (error) {
    status = error?.code === 'TIMEOUT' ? 'timeout' : 'error';
    logger.warn('The routing judge did not answer', {
      component: COMPONENT,
      modelId: model.id,
      error: error?.code || error?.name
    });
  }
  recordRoutingJudge({ status, seconds: Number(process.hrtime.bigint() - started) / 1e9 });
  return { routeId, status };
}

/**
 * The route of a turn: a matching pattern, else the judge's verdict, else
 * the default route.
 *
 * @param {Object} policy
 * @param {Array<Object>} messages
 * @param {{routeId: string|null, status: string}|null} [judge] - From {@link askJudge}
 * @returns {{id: string|null, source: string, models: string[]}}
 */
export function chooseRoute(policy, messages, judge = null) {
  const pattern = matchPatternRoute(policy, messages);
  if (pattern) return { id: pattern.id, source: 'pattern', models: pattern.models };
  const judged = judge?.routeId && policy.router.routes.find(route => route.id === judge.routeId);
  if (judged) return { id: judged.id, source: 'judge', models: judged.models };
  return { id: null, source: 'default', models: policy.router.defaultRoute?.models || [] };
}
