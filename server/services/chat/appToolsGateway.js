// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * App Tools Gateway
 *
 * Lets an Agent Factory workflow node call other iHub apps as tools: when an
 * agent profile lists apps (`node.config.apps`), PromptNodeExecutor registers
 * them as synthetic `app__<appId>` tools (`getAppAsTools()`) and calls
 * `invokeAppTool()` when the model uses one. Chat apps do not offer apps as
 * tools; external MCP and A2A clients reach apps through
 * `services/mcp/appInvoker.js`, not through here.
 *
 * Each tool's parameters are derived from `app.variables` and its description
 * is the localized app description. Invocation routes through
 * `ChatService.invokeAppInternal()`, which runs the standard chat pipeline
 * (model resolution, system prompt, tool loop) against an in-memory sink.
 *
 * Guard rails:
 *  - The `agentFactory` feature must be enabled.
 *  - Principals that carry resolved `permissions` may only invoke apps they
 *    are allowed to access — the same check `chatAuthRequired` applies on the
 *    HTTP route. Bare agent principals (no `permissions` object) are
 *    operator-configured and skip this check.
 *  - App→App nesting is disallowed: the callee runs with
 *    `isInvokedViaAppAsTool: true`, which makes `stripAppToolsForAgent()` drop
 *    further `app__*` tools and `invokeAppTool()` reject the call outright.
 */

import configCache from '../../configCache.js';
import { areAppFeaturesEnabled, isFeatureEnabled } from '../../featureRegistry.js';
import { areAppIntegrationsEnabled } from '../../integrationRegistry.js';
import logger from '../../utils/logger.js';
import ChatService from './ChatService.js';
import { getLocalizedString } from '../../utils/localize.js';
import { canUserAccessResource } from '../../utils/authorization.js';
import { findByIdCaseInsensitive } from '../../utils/resourceLookup.js';

/** Prefix of the tool an app becomes for an agent (`app__<appId>`). */
export const APP_TOOL_ID_PREFIX = 'app__';

/** Most sources an app invoked as a tool hands back to its caller. */
const MAX_FORWARDED_SOURCES = 50;

const chatService = new ChatService();

function getAppById(appId) {
  const apps = configCache.getApps(true);
  if (!apps?.data) return null;
  return findByIdCaseInsensitive(apps.data, appId) || null;
}

function buildToolParameters(app) {
  const properties = {
    message: {
      type: 'string',
      description: 'The user-equivalent message you want this app to respond to.'
    }
  };
  const required = ['message'];

  if (Array.isArray(app.variables)) {
    for (const v of app.variables) {
      if (!v?.name) continue;
      let schemaType;
      switch (v.type) {
        case 'number':
          schemaType = 'number';
          break;
        case 'boolean':
          schemaType = 'boolean';
          break;
        case 'date':
        case 'select':
        case 'text':
        default:
          schemaType = 'string';
      }
      properties[v.name] = {
        type: schemaType,
        description: typeof v.label === 'string' ? v.label : v.label?.en || v.name
      };
      if (v.required && !required.includes(v.name)) required.push(v.name);
    }
  }

  return { type: 'object', properties, required };
}

function localizedDescription(app, language = 'en') {
  if (!app.description) return `Invoke iHub app ${app.id}.`;
  return getLocalizedString(app.description, language, undefined, app.id);
}

/**
 * Whether the principal is allowed to invoke the given app. Principals with
 * resolved permissions (regular users, incl. materialized anonymous users)
 * get the same check the chat HTTP route applies. Principals WITHOUT a
 * permissions object (bare agent principals) pass — which apps an agent may
 * call is operator-configured on the agent profile.
 *
 * @param {Object} user
 * @param {string} appId
 * @returns {boolean}
 */
function isAppInvocationAllowed(user, appId) {
  if (!user || !user.permissions) return true;
  return canUserAccessResource(user, 'apps', appId);
}

/**
 * Whether users get the app: enabled, and every feature and integration it
 * requires is on.
 *
 * @param {Object} app
 * @returns {boolean}
 */
function isAppAvailable(app) {
  if (app.enabled === false || !areAppFeaturesEnabled(app, configCache.getFeatures())) {
    return false;
  }
  return areAppIntegrationsEnabled(app, configCache.getIntegrationContext());
}

/** Whether agents may call apps as tools: the Agent Factory feature is on. */
function isAgentFactoryEnabled() {
  return isFeatureEnabled('agentFactory', configCache.getFeatures());
}

/**
 * Build the synthetic tool descriptors for a list of app IDs. None while the
 * Agent Factory feature is off.
 *
 * @param {string[]} appIds
 * @param {string} language
 * @returns {Promise<Array>} tool descriptors
 */
export async function getAppAsTools(appIds, language = 'en') {
  const tools = [];
  if (!isAgentFactoryEnabled()) return tools;
  for (const appId of appIds) {
    const app = getAppById(appId);
    if (!app) {
      logger.warn('App-as-tool: app not found', { component: 'AppToolsGateway', appId });
      continue;
    }
    if (!isAppAvailable(app)) continue;
    // name / description MUST be plain strings — Google's function_declarations
    // schema rejects nested objects ("Starting an object on a scalar field").
    // Other adapters' converters also pass these straight through. Resolve
    // locale here, do NOT re-wrap as a localized object.
    const appName = getLocalizedString(app.name, language, undefined, app.id);
    tools.push({
      id: `${APP_TOOL_ID_PREFIX}${app.id}`,
      name: `App: ${appName}`,
      description: localizedDescription(app, language),
      parameters: buildToolParameters(app),
      isAppAsTool: true,
      _appId: app.id
    });
  }
  return tools;
}

/**
 * Strip `app__*` tools from the array when the calling user is an agent.
 * Prevents an agent that's serving an app call from recursively calling more
 * apps.
 *
 * @param {Array} tools
 * @param {Object} user
 * @returns {Array}
 */
export function stripAppToolsForAgent(tools, user) {
  if (!user || user.isAgent !== true) return tools;
  if (!user.isInvokedViaAppAsTool) return tools;
  return tools.filter(
    t => !(t.id && typeof t.id === 'string' && t.id.startsWith(APP_TOOL_ID_PREFIX))
  );
}

/**
 * Invoke a synthetic app tool. Called by PromptNodeExecutor.executeToolCall
 * for agent runs when the tool id matches `app__<appId>`.
 *
 * Returns a SLIM payload — callers feed the result back into an LLM tool
 * message, so it must stay small: `{ content, sources?, usage?,
 * finishReason? }` or `{ error, message }`. `sources` is the app's source
 * set as the tool-result envelope (`services/sources/producers/envelope.js`),
 * so the calling chat lists what the app found; passages and snippets stay
 * behind, the model only needs what it cites.
 *
 * @param {Object} opts
 * @param {string} opts.toolId
 * @param {Object} opts.args
 * @param {Object} opts.user
 * @param {string} opts.chatId
 * @param {string} [opts.executionId]
 * @param {AbortSignal} [opts.abortSignal]
 * @param {string} [opts.modelOverride]
 */
export async function invokeAppTool({
  toolId,
  args = {},
  user,
  chatId,
  executionId,
  abortSignal,
  modelOverride
}) {
  if (!toolId || !toolId.startsWith(APP_TOOL_ID_PREFIX)) {
    throw new Error(`Invalid app tool id: ${toolId}`);
  }
  const appId = toolId.slice(APP_TOOL_ID_PREFIX.length);

  // App→App nesting guard. `stripAppToolsForAgent` already suppresses
  // `app__*` tools for nested principals; this rejects anything that slips
  // through (e.g. a hallucinated tool call).
  if (user?.isInvokedViaAppAsTool === true) {
    return {
      error: true,
      message:
        'Nested app-to-app calls are not allowed (an app invoked as a tool cannot invoke further apps)'
    };
  }

  const app = getAppById(appId);
  if (!app) {
    return { error: true, message: `App ${appId} not found` };
  }
  if (!isAppAvailable(app)) {
    return { error: true, message: `App ${appId} is disabled` };
  }

  if (!isAgentFactoryEnabled()) {
    return { error: true, message: 'features.agentFactory is disabled on this platform' };
  }

  // Enforce the calling user's app permissions — invoking an app through a
  // tool must not grant more access than opening it directly would.
  if (!isAppInvocationAllowed(user, app.id)) {
    return { error: true, message: `You do not have permission to access app ${app.id}` };
  }

  const messageBody = args.message || JSON.stringify(args);
  const messages = [{ role: 'user', content: messageBody }];
  const variables = { ...args };
  delete variables.message;

  // Mark the principal so nested calls strip further app__ tools.
  const nestedUser = { ...user, isInvokedViaAppAsTool: true };

  logger.info('Invoking app via App-as-tool gateway', {
    component: 'AppToolsGateway',
    appId,
    callerUserId: user?.id,
    runId: executionId || chatId,
    modelOverride: modelOverride || null
  });

  try {
    const result = await chatService.invokeAppInternal({
      appId: app.id,
      user: nestedUser,
      messages,
      variables,
      abortSignal,
      runId: executionId || chatId,
      // Propagate the calling agent's model into the app so the operator's
      // model choice flows through the whole call tree instead of every
      // app silently running on whatever bedrock-nova-* the app config
      // shipped with. App authors can still override per-app if needed
      // by leaving their own modelId in the config and not setting one
      // on the calling profile, but with a modelId set here it wins.
      ...(modelOverride ? { modelOverride } : {})
    });

    // Return a SLIM payload to the caller. The internal result from
    // `invokeAppInternal` can carry adapter-specific debug fields, full raw
    // responses with chain-of-thought, and other large extras. Callers invoke
    // this gateway from inside an LLM tool loop, so whatever we return
    // gets JSON.stringify'd into a tool message and fed back to the model.
    // Returning the unfiltered object blows up the caller's context (the
    // user observed 10KB+ of Gemini thought text leaking in). Keep only:
    //   - content: the actual answer the app produced
    //   - sources: what the app found, for the caller's sources panel
    //   - usage: token counts (optional, useful for audit)
    //   - finishReason: brief stop reason
    if (result?.status === 'error') {
      return {
        error: true,
        message: result.error?.message || result.error || 'app invocation failed'
      };
    }
    const content =
      (result?.finalMessage && typeof result.finalMessage.content === 'string'
        ? result.finalMessage.content.trim()
        : '') || '';
    const sources = (result?.sources?.items || [])
      .slice(0, MAX_FORWARDED_SOURCES)
      // Explicit `private`: the envelope treats a source that names none as private.
      .map(({ passages: _passages, snippet: _snippet, ...source }) => ({
        ...source,
        private: source.private === true
      }));
    return {
      content,
      ...(sources.length > 0 ? { sources } : {}),
      ...(result?.usage ? { usage: result.usage } : {}),
      ...(result?.finishReason ? { finishReason: result.finishReason } : {})
    };
  } catch (err) {
    logger.error('App-as-tool invocation failed', {
      component: 'AppToolsGateway',
      appId,
      error: err.message
    });
    return { error: true, message: err.message };
  }
}
