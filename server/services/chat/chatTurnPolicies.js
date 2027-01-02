// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The policies of a chat turn: its default tool rounds, compaction, how the tool calls of a step run, the model that
 * writes findings digests, and usage as it goes on the wire.
 *
 * A chat turn (`services/run/hosts/ChatHost.js`) and an app run on the run
 * service (`services/run/RunService.js`) read them. They live in a module of
 * their own so neither needs `ChatService.js` for them: the chat host and the
 * run service import no module that imports them back.
 *
 * @module services/chat/chatTurnPolicies
 */
import configCache from '../../configCache.js';
import { isFeatureEnabled } from '../../featureRegistry.js';
import { OPTIONAL_COUNTERS } from '../loop/llmUsage.js';
import { resolveTitleModel } from './chatTitles.js';
import { chatCompactionSettings } from './chatPersistence.js';
import modelDiscoveryService from '../ModelDiscoveryService.js';
import { DELEGATE_TOOL_ID } from '../delegation/delegateToolIds.js';
import { resolve as resolveLimits } from '../run/limits.js';
import { decidesSearchFirst } from '../../../shared/modelCapabilities.js';

/** The log component of a chat turn, whichever module writes the line. */
export const COMPONENT = 'ChatService';

/**
 * Tool rounds per chat turn (the loop forces a final answer on the last one),
 * and the default of `platform.runs.interactive.maxToolRounds`.
 * Sized for multi-step web research (several searches plus reading the most
 * relevant pages with the page reader easily takes more than ten rounds) and for
 * resumable batch tools such as the website corpus crawl, which needs one round
 * per batch of pages.
 */
export const CHAT_MAX_TOOL_ROUNDS = 50;

// The time limit of a chat turn is a run limit of `platform.runs` (#3781):
// `interactive.maxWallClockMinutes` for a turn a person waits for, stored or
// not (it ends through the stop path and keeps what it wrote), and
// `unattended.maxWallClockMinutes` for a scheduled run (the loop's wall
// clock). See `services/run/limits.js` and `run/hosts/ChatHost.js`.

/**
 * Floor for the chat compaction threshold, and the share of a model's context
 * window a chat turn may fill before old tool output is collapsed.
 *
 * The loop's flat 16k default is sized for workflow nodes. Chat turns carry
 * websearch results and extracted pages, so on a 128k-1M window model that
 * default collapsed still-relevant tool output into a 200-char preview and
 * visibly shrank answers. Scaling with the window keeps the depth while still
 * bounding the O(N^2) prompt growth compaction exists to prevent; half the
 * window leaves ample room for the reply and the system prompt.
 */
export const CHAT_COMPACT_MIN_TOKENS = 16000;
const CHAT_COMPACT_WINDOW_SHARE = 0.5;

/**
 * Compaction threshold for a chat turn on `model`.
 *
 * A configured contextWindow always wins — operators lower it deliberately.
 * Only when the model declares none do we fall back to the context length
 * discovery saw on the endpoint (vLLM's `max_model_len`), and to the floor
 * when that is unknown too.
 *
 * @param {{contextWindow?: number, id?: string}} model - resolved model config
 * @returns {number} threshold in estimated tokens
 */
export function chatCompactThresholdTokens(model) {
  let window = Number(model?.contextWindow);
  if ((!Number.isFinite(window) || window <= 0) && model?.id) {
    window = Number(modelDiscoveryService.getDiscoveredContextWindow(model.id));
  }
  if (!Number.isFinite(window) || window <= 0) return CHAT_COMPACT_MIN_TOKENS;
  return Math.max(CHAT_COMPACT_MIN_TOKENS, Math.floor(window * CHAT_COMPACT_WINDOW_SHARE));
}

/**
 * Context policies of a chat turn: the threshold above, and tool results
 * condensed into a findings digest instead of collapsed to previews (#3819),
 * so a long research turn keeps what it found and the model does not search
 * again.
 *
 * @param {Object} model - resolved model config
 * @returns {Object} `policies.context`
 */
export function chatContextPolicies(model) {
  return { compactThresholdTokens: chatCompactThresholdTokens(model), strategy: 'digest' };
}

/**
 * How a chat turn (and an app run headlessly: MCP, A2A) runs the tool calls of one model
 * step (`policies.tools`).
 *
 * One call at a time, as always, unless the feature `parallelToolCalls` is on
 * and the model does not opt out (`parallelToolCalls: false` in its config):
 * then the calls of a step that are all trusted reads run side by side, at
 * most four at once (`segmentPlanner`, mode `readOnly`). A call that changes
 * something, asks a person or needs an approval makes its step serial again.
 *
 * The sub-agents of one step are the exception (#4670): with the feature
 * `subAgents` on, a step whose calls are all `delegate` calls starts them side
 * by side, whatever `parallelToolCalls` says, as many at once as the person
 * may have working (`subAgents.maxConcurrentPerUser`, 10 at most). More at once
 * would only be refused. The opt-out of a model holds for them too.
 *
 * A model that decides first whether to search (`decidesSearchFirst`) has to
 * choose between its tools and a direct answer in the first step of a turn with
 * web search. An app's own `toolChoice` wins.
 *
 * @param {Object} params
 * @param {Object} params.app - the app (its `toolChoice`)
 * @param {Object} [params.model] - resolved model config
 * @param {Object} [params.user] - the person the turn runs for (their sub-agent limit)
 * @param {Object} [params.features] - feature configuration (default: the cached one)
 * @returns {Object} `policies.tools`
 * @example
 * chatToolPolicies({ app: {}, model: { id: 'm' }, features: {} })
 * // → { parallel: false, choice: undefined }
 */
export function chatToolPolicies({ app, model, user, features = configCache.getFeatures() }) {
  const optedOut = model?.parallelToolCalls === false;
  const sideBySide = isFeatureEnabled('parallelToolCalls', features) && !optedOut;
  const subAgentsAtOnce =
    !optedOut && isFeatureEnabled('subAgents', features) ? subAgentsAtOnceFor(user) : 0;
  const alwaysParallel =
    subAgentsAtOnce > 1 ? { alwaysParallel: { [DELEGATE_TOOL_ID]: subAgentsAtOnce } } : {};
  const choice = app?.toolChoice ?? (decidesSearchFirst(model) ? 'decide' : undefined);
  return sideBySide
    ? {
        parallel: true,
        parallelMode: 'readOnly',
        maxParallel: 4,
        ...alwaysParallel,
        choice
      }
    : { parallel: false, ...alwaysParallel, choice };
}

/** The most sub-agents one step starts at once, however high the limit per person is. */
export const MAX_SUB_AGENTS_AT_ONCE = 10;

/**
 * How many sub-agents of one step start at once for a person: as many as may
 * work for them at the same time, 10 at most.
 *
 * @param {Object} [user]
 * @returns {number}
 */
function subAgentsAtOnceFor(user) {
  const limit = resolveLimits('subAgent', user).maxConcurrentPerUser;
  if (!Number.isFinite(limit)) return MAX_SUB_AGENTS_AT_ONCE;
  return Math.max(0, Math.min(MAX_SUB_AGENTS_AT_ONCE, Math.floor(limit)));
}

/**
 * The model that writes a chat turn's findings digests (#3819): the one an
 * admin set (`chats.compaction.modelId`) when this user may use it, else the
 * chat's own model. Chosen like the chat-title model: a configured model the
 * user's groups do not allow is never used.
 *
 * @param {Object} params
 * @param {Object} params.model - the chat's model
 * @param {Object} [params.user]
 * @param {Object} [params.platform] - platform configuration (default: the cached one)
 * @returns {Object} resolved model config
 */
export function chatCompactionModel({ model, user, platform = configCache.getPlatform?.() }) {
  const { modelId } = chatCompactionSettings(platform || {});
  if (!modelId || modelId === model?.id) return model;
  return resolveTitleModel({ configuredId: modelId, chatModel: model, user }) || model;
}

/**
 * Usage as carried on the wire (contract fields only): the three counters,
 * the optional provider counters (cache read/write, reasoning, web searches)
 * when reported, and the source.
 */
export function wireUsage(usage) {
  if (!usage) return undefined;
  const out = {
    promptTokens: usage.promptTokens || 0,
    completionTokens: usage.completionTokens || 0,
    totalTokens: usage.totalTokens || (usage.promptTokens || 0) + (usage.completionTokens || 0)
  };
  for (const key of OPTIONAL_COUNTERS) {
    if (Number.isInteger(usage[key]) && usage[key] >= 0) out[key] = usage[key];
  }
  if (usage.source === 'provider' || usage.source === 'estimate' || usage.source === 'mixed') {
    out.source = usage.source;
  }
  return out;
}
