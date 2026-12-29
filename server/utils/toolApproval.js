// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tool approval resolver (intrafind/ihub-apps#2945).
 *
 * Every tool an app offers is stamped once, in `getToolsForApp`, with the
 * policy the approval seam reads:
 *
 * - `approval`         `never | writes | always`
 * - `sideEffect`       `read | write | destructive | unknown`
 * - `sideEffectSource` where the side effect came from (`admin`, `tool`,
 *                      `definition`, `annotation`, `default`)
 * - `dataFlow`         `internal | external`
 * - `approvalSource`   which layer set the effective mode (for audit and the admin UI)
 * - `readOnly`         whether the tool is a **trusted** read ({@link isTrustedReadOnly}):
 *                      what the segment planner batches side by side (#2485)
 *
 * ## Precedence
 *
 * The layers below are read in this order. **The strictest mode wins**, so a
 * later layer can only tighten what an earlier one set:
 *
 * | # | Layer                     | Where                                                        |
 * |---|---------------------------|--------------------------------------------------------------|
 * | 1 | Platform default          | `platform.json` → `toolApproval.defaults[dataFlow]`, else `.default` |
 * | 2 | Tool config               | tool file `approval` (per function, else the tool's), `requiresApproval: true` = `always` |
 * | 2 | Installation default      | `integrations.json` → `installed[].approval.default`         |
 * | 3 | Installation action       | `installed[].approval.actions[<action name>]`                |
 * | 3 | New or changed action     | `installed[].approval.newOrChanged` (default `always`) while the action's fingerprint is not the one an admin accepted (#2916) |
 * | 4 | App override              | app `toolApproval.tools[<tool id or installation id>]`, else `toolApproval.default` (not for a shipped internal read when `exemptInternalReads` is set) |
 *
 * Rules by pattern (#3195) sit on top: `toolApproval.rules` of the platform
 * (`deny`, `ask`, `allow`) and of the app (`deny`, `ask`), matched against the
 * tool's rule id ({@link toolRuleIdOf}). **Deny wins**: the tool is not offered
 * and a call is refused (`denied: true`). `ask` is at least `always`. A
 * platform `allow` drops layers 1 to 3, except a platform default of `always`
 * and the new-or-changed reset; the app can still tighten.
 *
 * Nothing configured resolves to `never`: approval is opt-in. The new-or-changed
 * layer applies only to an installation that has an `approval` setting and a
 * fingerprint baseline (`actions.fingerprints`, see `actionFingerprint.js`).
 *
 * An app value looser than the admin floor is ignored and logged once.
 * Annotations a remote MCP server puts on its tools feed `sideEffect` only;
 * they never relax a gate (a claimed `read` still counts as a write under
 * `writes`, see `shared/toolApproval.js#needsApproval`).
 *
 * Actions are keyed by their **original name** (`_integration.action`, the
 * MCP tool's own name), never by the prefixed tool id, so a changed tool
 * prefix does not drop the setting.
 *
 * @module utils/toolApproval
 */
import logger from './logger.js';
import { actionReviewState } from './actionFingerprint.js';
import { redact } from '../middleware/auditLogger.js';
import { categoryOf } from '../services/tools/toolCategory.js';
import { isRunContext } from '../services/run/RunContext.js';
import { principalTypeOf } from '../services/run/principalTypes.js';
import {
  APPROVAL_MODES,
  CONTENT_TRUST,
  DATA_FLOWS,
  SIDE_EFFECTS,
  isApprovalMode,
  modeRank,
  needsApproval
} from '../../shared/toolApproval.js';
import {
  TOOL_RULE_DECISIONS,
  matchToolRule,
  toolHooksProblem,
  toolRulesProblem
} from '../../shared/toolRules.js';

export { APPROVAL_MODES, SIDE_EFFECTS, DATA_FLOWS, needsApproval };

const COMPONENT = 'ToolApproval';

/** App overrides that tried to loosen a gate, logged once per app, tool and value. */
const loggedLoosening = new Set();

/**
 * The platform's approval defaults, cleaned: only known modes survive.
 *
 * Shape in `platform.json`:
 *
 * ```json
 * "toolApproval": { "defaults": { "default": "never", "external": "writes" } }
 * ```
 *
 * `internal` / `external` apply to tools of that data flow; `default` to every
 * tool whose data flow has no entry of its own.
 *
 * @param {Object|null|undefined} platform - platform config
 * @returns {{default?: string, internal?: string, external?: string}}
 */
export function platformApprovalDefaults(platform) {
  const raw = platform?.toolApproval?.defaults;
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const key of ['default', ...DATA_FLOWS]) {
    if (isApprovalMode(raw[key])) out[key] = raw[key];
  }
  return out;
}

/** What is wrong with `toolApproval.review` (#4485), or null. `null` clears it. */
function toolReviewProblem(review) {
  if (review === undefined || review === null) return null;
  if (typeof review !== 'object' || Array.isArray(review)) {
    return 'toolApproval.review must be an object';
  }
  for (const key of Object.keys(review)) {
    if (!['enabled', 'modelId', 'timeoutMs'].includes(key)) {
      return `toolApproval.review.${key} is not a known key (enabled, modelId, timeoutMs)`;
    }
  }
  if (review.enabled !== undefined && typeof review.enabled !== 'boolean') {
    return 'toolApproval.review.enabled must be true or false';
  }
  if (
    review.modelId !== undefined &&
    review.modelId !== null &&
    typeof review.modelId !== 'string'
  ) {
    return 'toolApproval.review.modelId must be a model id';
  }
  const timeout = review.timeoutMs;
  if (timeout !== undefined && (!Number.isInteger(timeout) || timeout < 1000 || timeout > 60000)) {
    return 'toolApproval.review.timeoutMs must be a whole number from 1000 to 60000';
  }
  return null;
}

/**
 * What is wrong with a `toolApproval` platform block, or null when it is fine
 * (for the admin save). Only `defaults.default`, `.internal` and `.external`
 * with a known mode are accepted, `rules` and `hooks` as
 * `shared/toolRules.js` describes them, and `review` with its three keys.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
export function toolApprovalConfigProblem(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return 'toolApproval must be an object';
  }
  const rulesProblem = toolRulesProblem(value.rules, 'toolApproval.rules');
  if (rulesProblem) return rulesProblem;
  const hooksProblem = toolHooksProblem(value.hooks, 'toolApproval.hooks');
  if (hooksProblem) return hooksProblem;
  const reviewProblem = toolReviewProblem(value.review);
  if (reviewProblem) return reviewProblem;
  const defaults = value.defaults;
  if (defaults === undefined) return null;
  if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults)) {
    return 'toolApproval.defaults must be an object';
  }
  for (const [key, mode] of Object.entries(defaults)) {
    if (!['default', ...DATA_FLOWS].includes(key)) {
      return `toolApproval.defaults.${key} is not a known key (default, internal, external)`;
    }
    if (mode !== undefined && !isApprovalMode(mode)) {
      return `toolApproval.defaults.${key} must be one of ${APPROVAL_MODES.join(', ')}`;
    }
  }
  return null;
}

/**
 * Side effect from MCP tool annotations (spec 2025-03-26). Kept here, beside
 * the resolver, so the gate and the integration adapter read them the same way.
 *
 * @param {Object|null|undefined} annotations
 * @returns {'read'|'write'|'destructive'|'unknown'}
 */
export function sideEffectFromAnnotations(annotations) {
  if (!annotations || typeof annotations !== 'object') return 'unknown';
  if (annotations.readOnlyHint === true) return 'read';
  if (annotations.destructiveHint === true) return 'destructive';
  if (annotations.destructiveHint === false || annotations.readOnlyHint === false) return 'write';
  return 'unknown';
}

/**
 * The original action name of an integration tool (what `approval.actions`
 * and `actions.overrides` are keyed by), or null for any other tool.
 *
 * @param {Object} toolDef
 * @returns {string|null}
 */
export function actionNameOf(toolDef) {
  const name = toolDef?._integration?.action || toolDef?._mcp?.originalName;
  return typeof name === 'string' && name ? name : null;
}

/**
 * The resolved side effect of a tool and where it came from.
 *
 * 1. The installation's admin override (`actions.overrides[action].sideEffect`).
 * 2. A tool's own `sideEffect` (a platform tool's shipped definition).
 * 3. An integration action's declared side effect (definition, OpenAPI method).
 *    Steps 2 and 3 never hold for a tool of a remote MCP server or A2A agent
 *    (`_mcp`, `_a2a`): what such a tool carries is what the remote side says
 *    about itself, so only step 1 declares it.
 * 4. MCP annotations — **untrusted**, see the module docs.
 * 5. `readOnly: true` (iHub's own connectors) or an internal tool → `read`.
 * 6. `unknown`.
 *
 * Steps 1 to 3 are a **declaration** by someone iHub trusts (the admin, the
 * shipped definition, the tool's own code). Steps 4 and 5 are not: an
 * annotation is what a remote server says about itself, and step 5 is a
 * fallback for a tool that says nothing. The approval gate accepts a `read`
 * of step 5; {@link isTrustedReadOnly} accepts neither.
 *
 * @param {Object} toolDef
 * @param {Object|null} [installation] - the tool's installed integration
 * @returns {{sideEffect: string, sideEffectSource: string}}
 */
export function resolveSideEffect(toolDef, installation = null) {
  const { sideEffect, sideEffectSource } = sideEffectOf(toolDef, installation);
  return { sideEffect, sideEffectSource };
}

/**
 * {@link resolveSideEffect} plus whether the value was declared (steps 1 to 3).
 *
 * @param {Object} toolDef
 * @param {Object|null} installation
 * @returns {{sideEffect: string, sideEffectSource: string, declared: boolean}}
 */
function sideEffectOf(toolDef, installation) {
  const action = actionNameOf(toolDef);
  const override = action ? installation?.actions?.overrides?.[action]?.sideEffect : undefined;
  if (SIDE_EFFECTS.includes(override)) {
    return { sideEffect: override, sideEffectSource: 'admin', declared: true };
  }
  const declared = toolDef?.sideEffect;
  const isMcp = Boolean(toolDef?._mcp);
  // A remote tool's own `sideEffect` is never a declaration: nobody iHub
  // trusts wrote it. Only the admin's override above declares such a tool.
  const isRemote = isMcp || Boolean(toolDef?._a2a);
  if (SIDE_EFFECTS.includes(declared) && declared !== 'unknown' && !isRemote) {
    return {
      sideEffect: declared,
      sideEffectSource: toolDef?._integration ? 'definition' : 'tool',
      declared: true
    };
  }
  if (isMcp) {
    const fromAnnotations = sideEffectFromAnnotations(toolDef._mcp.annotations);
    if (fromAnnotations !== 'unknown') {
      return { sideEffect: fromAnnotations, sideEffectSource: 'annotation', declared: false };
    }
  }
  if (toolDef?.readOnly === true || toolDef?.isInternalTool === true) {
    return { sideEffect: 'read', sideEffectSource: 'tool', declared: false };
  }
  return { sideEffect: 'unknown', sideEffectSource: 'default', declared: false };
}

/** Sources of a side effect that someone iHub trusts declared. */
const TRUSTED_SIDE_EFFECT_SOURCES = Object.freeze(['admin', 'definition', 'tool']);

/**
 * Whether a tool only reads, **declared by a source iHub trusts** (#2485,
 * #3785). This is what lets a call run without waiting for the call before it
 * (the segment planner's `readOnly`), so it fails closed:
 *
 * - true only for `sideEffect: 'read'` that an admin set on the action
 *   (`actions.overrides[action].sideEffect`), that the definition of an
 *   integration declares, or that the tool's own shipped definition or code
 *   declares;
 * - never for a `read` that only an MCP server's `readOnlyHint` annotation
 *   claims, never for a tool that declares nothing (the internal-tool and
 *   `readOnly: true` fallback of {@link resolveSideEffect}), never for a tool
 *   of a remote MCP server or A2A agent without an admin's override, and never
 *   for `unknown`.
 *
 * A stamped tool ({@link stampToolApproval}) is answered from its stamp; any
 * other tool is resolved here.
 *
 * @param {Object|null|undefined} toolDef
 * @param {Object|null} [installation] - the tool's installed integration (its admin overrides)
 * @returns {boolean}
 * @example
 * isTrustedReadOnly({ id: 'read_url', sideEffect: 'read' })                              // true
 * isTrustedReadOnly({ id: 'x__list', _mcp: { annotations: { readOnlyHint: true } } })    // false
 * isTrustedReadOnly({ id: 'recall', isInternalTool: true })                              // false
 */
export function isTrustedReadOnly(toolDef, installation = null) {
  if (!toolDef || typeof toolDef !== 'object') return false;
  if (typeof toolDef.approvalSource === 'string') {
    return (
      toolDef.readOnly === true &&
      toolDef.sideEffect === 'read' &&
      TRUSTED_SIDE_EFFECT_SOURCES.includes(toolDef.sideEffectSource)
    );
  }
  const resolved = sideEffectOf(toolDef, installation);
  return resolved.declared && resolved.sideEffect === 'read';
}

/**
 * Whether what a tool returns is content from outside iHub's control, which a
 * run must not take as an instruction (#3785): a page, a document, a file, the
 * answer of another system.
 *
 * True for a tool that declares it (`untrustedInput: true`, also set by an
 * admin on the action: `actions.overrides[action].untrustedInput`).
 *
 * Else the integration decides, when it says whose content it holds
 * ({@link contentOf}): a system of the company (iFinder, Jira, a file share)
 * is `company` and trusted; the web, a mailbox or open data is `outside`.
 *
 * Without such a statement: true for every tool whose data flow is
 * `external`, for every tool of a remote MCP server or A2A agent, and for
 * every search and every read of a page, a document or a file (the tool's
 * declared activity, `services/tools/toolCategory`), except the documents of
 * a project and of iFinder.
 *
 * `untrustedInput: false` on a tool or in an override never clears what the
 * rules above set.
 *
 * @param {Object|null|undefined} toolDef
 * @param {Object|null} [installation] - the tool's installed integration (its admin overrides)
 * @returns {boolean}
 * @example
 * resolveUntrustedInput({ id: 'read_url', dataFlow: 'external' })   // true
 * resolveUntrustedInput({ id: 'write_memory', sideEffect: 'write' }) // false
 */
export function resolveUntrustedInput(toolDef, installation = null) {
  if (!toolDef || typeof toolDef !== 'object') return false;
  if (isMarkedUntrusted(toolDef, installation)) return true;
  const content = contentOf(toolDef, installation);
  if (content) return content === 'outside';
  if (toolDef._mcp || toolDef._a2a) return true;
  if (resolveDataFlow(toolDef, installation) === 'external') return true;
  const { kind, origin } = categoryOf(toolDef);
  return (kind === 'search' || kind === 'fetch') && !COMPANY_ORIGINS.has(origin);
}

/**
 * Whether the tool itself, or an admin on the action, says that what it
 * returns comes from outside (`untrustedInput: true`).
 *
 * @param {Object} toolDef
 * @param {Object|null} [installation]
 * @returns {boolean}
 */
export function isMarkedUntrusted(toolDef, installation = null) {
  if (toolDef.untrustedInput === true) return true;
  const action = actionNameOf(toolDef);
  return Boolean(action && installation?.actions?.overrides?.[action]?.untrustedInput === true);
}

/** Where a search or a read finds the company's own documents (`services/tools/toolCategory`). */
const COMPANY_ORIGINS = new Set(['project', 'ifinder', 'iassistant']);

/**
 * Whose content an integration holds: what an admin set on the installation
 * (`approval.content`), else what its definition says (`content`), else null.
 *
 * @param {Object|null|undefined} toolDef
 * @param {Object|null} [installation] - the tool's installed integration
 * @returns {'company'|'outside'|null}
 */
export function contentOf(toolDef, installation = null) {
  for (const content of [installation?.approval?.content, toolDef?._integration?.content]) {
    if (CONTENT_TRUST.includes(content)) return content;
  }
  return null;
}

/**
 * Where a tool's data goes. The installation's admin override
 * (`actions.overrides[action].dataFlow`, set in the integration builder for
 * an MCP tool or an A2A skill) wins; then declared values; remote MCP servers
 * and A2A agents are external; everything else is iHub's own
 * (`internal`).
 *
 * @param {Object} toolDef
 * @param {Object|null} [installation] - the tool's installed integration
 * @returns {'internal'|'external'}
 */
export function resolveDataFlow(toolDef, installation = null) {
  const action = actionNameOf(toolDef);
  const override = action ? installation?.actions?.overrides?.[action]?.dataFlow : undefined;
  if (DATA_FLOWS.includes(override)) return override;
  if (DATA_FLOWS.includes(toolDef?.dataFlow)) return toolDef.dataFlow;
  if (toolDef?._mcp || toolDef?._a2a) return 'external';
  return 'internal';
}

/**
 * The rule id of a tool: what a pattern of `toolApproval.rules` or a hook's
 * `match` is compared with (`shared/toolRules.js`).
 *
 * - `mcp:<server>:<tool>` for a remote MCP server's tool, by the tool's own name
 * - `a2a:<agent>:<skill>` for an A2A agent's skill
 * - `integration:<installation>:<action>` for every other installed integration
 * - `tool:<tool id>` for everything else
 *
 * @param {Object} toolDef
 * @returns {string}
 */
export function toolRuleIdOf(toolDef) {
  if (!toolDef || typeof toolDef !== 'object') return 'tool:';
  if (toolDef._mcp?.serverId) {
    return `mcp:${toolDef._mcp.serverId}:${toolDef._mcp.originalName || actionNameOf(toolDef) || toolDef.id}`;
  }
  if (toolDef._a2a?.agentId) {
    return `a2a:${toolDef._a2a.agentId}:${toolDef._a2a.skillId || actionNameOf(toolDef) || toolDef.id}`;
  }
  if (toolDef._integration?.instanceId) {
    return `integration:${toolDef._integration.instanceId}:${actionNameOf(toolDef) || toolDef.id}`;
  }
  return `tool:${toolDef.id ?? ''}`;
}

/**
 * The rule that decides for a tool, from the platform's rules and the app's
 * (an app has no `allow`). Deny of either wins, then ask of either, then the
 * platform's allow. Null when no rule matches.
 *
 * @param {Object} toolDef
 * @param {Object|null} app
 * @param {Object|null} platform
 * @returns {{decision: 'deny'|'ask'|'allow', pattern: string, scope: 'platform'|'app'}|null}
 */
export function toolRuleFor(toolDef, app, platform) {
  const ruleId = toolRuleIdOf(toolDef);
  const platformRule = matchToolRule(platform?.toolApproval?.rules, ruleId);
  const appRule = matchToolRule(app?.toolApproval?.rules, ruleId, { decisions: ['deny', 'ask'] });
  let best = null;
  for (const [rule, scope] of [
    [platformRule, 'platform'],
    [appRule, 'app']
  ]) {
    if (!rule) continue;
    const rank = TOOL_RULE_DECISIONS.indexOf(rule.decision);
    if (!best || rank < TOOL_RULE_DECISIONS.indexOf(best.decision)) best = { ...rule, scope };
  }
  return best;
}

/**
 * The app's override for a tool: by the tool id, else by the installation id
 * of an integration tool, else the app's default. Null when the app sets none.
 *
 * @param {Object|null} app
 * @param {Object} toolDef
 * @param {Object} [options]
 * @param {boolean} [options.exemptDefault=false] - Leave the app's `default` out, for a tool
 *   that {@link isExemptInternalRead} names.
 * @returns {string|null}
 */
export function appApprovalFor(app, toolDef, { exemptDefault = false } = {}) {
  const config = app?.toolApproval;
  if (!config || typeof config !== 'object') return null;
  const tools = config.tools && typeof config.tools === 'object' ? config.tools : {};
  const instanceId = toolDef?._integration?.instanceId;
  const candidates = [
    tools[toolDef?.id],
    instanceId ? tools[instanceId] : undefined,
    // A mode set for this very tool or its installation still applies; the app's blanket one
    // does not, for a tool the exemption names.
    exemptDefault ? undefined : config.default
  ];
  let strictest = null;
  for (const mode of candidates) {
    if (modeRank(mode) > modeRank(strictest)) strictest = mode;
  }
  return strictest;
}

/**
 * Whether the app's blanket mode (`toolApproval.default`) leaves this tool out:
 * the app sets `toolApproval.exemptInternalReads`, and the tool is one iHub ships
 * (`_shipped`, read from `server/defaults/tools`), declares that it only reads
 * (`sideEffect: 'read'`, from the definition and not from an annotation) and
 * keeps its data inside iHub (`dataFlow: 'internal'`).
 *
 * An integration, an MCP or A2A tool, a tool an admin wrote and everything that writes
 * or sends data out is never exempt: `read_url`, web search and every connected
 * system keep asking. The exemption does not loosen the platform, the tool, the
 * installation or the action, which are applied before the app.
 *
 * @param {Object|null} app
 * @param {Object} toolDef
 * @param {{ sideEffect: string, sideEffectSource: string, dataFlow: string }} resolved
 * @returns {boolean}
 */
export function isExemptInternalRead(app, toolDef, resolved) {
  return (
    app?.toolApproval?.exemptInternalReads === true &&
    toolDef?._shipped === true &&
    !toolDef._integration &&
    !toolDef._mcp &&
    !toolDef._a2a &&
    // Declared on the definition: the legacy `readOnly` flag and the `internal` default of a
    // tool that names no data flow do not qualify.
    toolDef.sideEffect === 'read' &&
    toolDef.dataFlow === 'internal' &&
    resolved.sideEffect === 'read' &&
    resolved.sideEffectSource === 'tool' &&
    resolved.dataFlow === 'internal'
  );
}

/**
 * Whether the person a workflow acts for may waive the approval of a call
 * ("change other systems without asking"). Not for a call that deletes or
 * overwrites, and not where an admin's rule or hook asks, or an action is new
 * or changed since the last review.
 *
 * @param {{sideEffect?: string, approvalSource?: string, pendingReview?: boolean,
 *   denied?: boolean, noGrant?: boolean}} policy
 * @returns {boolean}
 */
export function mayWaiveApproval(policy) {
  if (!policy || policy.sideEffect === 'destructive') return false;
  if (policy.denied || policy.pendingReview || policy.noGrant) return false;
  return !['rule', 'hook'].includes(policy.approvalSource);
}

/**
 * Whether an admin chose "Never ask" for this very tool, on its installation
 * or its action. A tool that asks for nothing only because nobody set a mode
 * does not count, nor does a rule that allows it (a pattern can match tools
 * nobody thought of), nor a tool a stricter layer still asks for, one that is new or changed since the last
 * review, or one that deletes or overwrites.
 *
 * @param {Object|null|undefined} toolDef
 * @param {Object|null} [installation] - the tool's installed integration
 * @param {Object|null} [platform] - platform config
 * @returns {boolean}
 * @example
 * adminNeverAsks(createIssue, { id: 'jira', approval: { default: 'never' } }, platform) // true
 * adminNeverAsks(createIssue, { id: 'jira' }, platform) // false: nobody chose it
 */
export function adminNeverAsks(toolDef, installation = null, platform = null) {
  if (!toolDef || typeof toolDef !== 'object') return false;
  const policy = resolveToolApproval(toolDef, null, platform, { installation });
  if (policy.approval !== 'never' || policy.pendingReview || policy.denied) return false;
  if (policy.sideEffect === 'destructive') return false;
  const action = actionNameOf(toolDef);
  const modes = installation?.approval;
  return modes?.default === 'never' || (Boolean(action) && modes?.actions?.[action] === 'never');
}

/**
 * Resolve the approval policy of one tool for one app.
 *
 * Idempotent: a tool that was already stamped (it carries `approvalSource`)
 * comes back with its stamped policy.
 *
 * @param {Object} toolDef - the tool as `loadTools` / `getToolsForApp` produce it
 * @param {Object|null} app - the app the tool is offered by (null: no app override)
 * @param {Object|null} platform - platform config
 * @param {Object} [options]
 * @param {Object|null} [options.installation] - the tool's installed integration, when it has one
 * @param {Object} [options.log] - logger (tests)
 * @returns {{approval: string, sideEffect: string, sideEffectSource: string,
 *   dataFlow: string, approvalSource: string, pendingReview?: true}} `pendingReview`:
 *   the action is new or changed since an admin last accepted it (#2916), whichever
 *   layer set the mode
 *
 * @example
 * resolveToolApproval(
 *   { id: 'jira__comment', _integration: { instanceId: 'jira', action: 'comment' }, sideEffect: 'write' },
 *   { id: 'support' },
 *   { toolApproval: { defaults: { external: 'writes' } } },
 *   { installation: { id: 'jira', approval: { actions: { comment: 'always' } } } }
 * ) // { approval: 'always', approvalSource: 'action', sideEffect: 'write', … }
 */
export function resolveToolApproval(toolDef, app, platform, options = {}) {
  if (toolDef && typeof toolDef.approvalSource === 'string' && isApprovalMode(toolDef.approval)) {
    return {
      approval: toolDef.approval,
      sideEffect: SIDE_EFFECTS.includes(toolDef.sideEffect) ? toolDef.sideEffect : 'unknown',
      sideEffectSource: toolDef.sideEffectSource || 'default',
      dataFlow: resolveDataFlow(toolDef),
      approvalSource: toolDef.approvalSource,
      ...(toolDef.denied === true ? { denied: true } : {}),
      ...(toolDef.pendingReview === true ? { pendingReview: true } : {}),
      ...(toolDef.rule ? { rule: toolDef.rule } : {})
    };
  }
  const installation = options.installation || null;
  const log = options.log || logger;
  const { sideEffect, sideEffectSource } = resolveSideEffect(toolDef, installation);
  const dataFlow = resolveDataFlow(toolDef, installation);

  let approval = 'never';
  let approvalSource = 'default';
  // New or changed since the last admin review, whichever layer set the mode.
  let pendingReview = false;
  const apply = (mode, source) => {
    if (modeRank(mode) > modeRank(approval)) {
      approval = mode;
      approvalSource = source;
    }
  };

  // Rules by pattern (#3195). Deny ends it: the tool is not offered, and a
  // call that reaches the gate anyway is refused.
  const rule = toolRuleFor(toolDef, app, platform);
  if (rule?.decision === 'deny') {
    return {
      approval: 'always',
      sideEffect,
      sideEffectSource,
      dataFlow,
      approvalSource: 'rule',
      denied: true,
      rule
    };
  }
  // A platform allow drops the classification below, but not a platform
  // default of `always` and not the new-or-changed reset.
  const allowed = rule?.decision === 'allow';

  // 1. platform default by data flow
  const defaults = platformApprovalDefaults(platform);
  const platformMode = defaults[dataFlow] || defaults.default;
  if (!allowed || platformMode === 'always') {
    if (defaults[dataFlow]) apply(defaults[dataFlow], `platform:${dataFlow}`);
    else if (defaults.default) apply(defaults.default, 'platform');
  }

  // 2. tool config / installation default
  if (!allowed && toolDef?.requiresApproval === true) apply('always', 'tool');
  if (!allowed && !toolDef?._integration && isApprovalMode(toolDef?.approval)) {
    apply(toolDef.approval, 'tool');
  }
  const installationApproval = installation?.approval;
  if (installationApproval && typeof installationApproval === 'object') {
    const action = actionNameOf(toolDef);
    if (!allowed) {
      apply(installationApproval.default, 'installation');
      // 3. the action, by its original name
      if (action) apply(installationApproval.actions?.[action], 'action');
    }
    // 3. new or changed since the last admin review (#2916): at least `newOrChanged`
    const review = actionReviewState(installation, action, toolDef?._integration?.fingerprint);
    if (review) {
      pendingReview = true;
      apply(
        isApprovalMode(installationApproval.newOrChanged)
          ? installationApproval.newOrChanged
          : 'always',
        'newOrChanged'
      );
    }
  }

  // A rule that asks: at least `always`.
  if (rule?.decision === 'ask') apply('always', 'rule');

  // 4. the app: may only tighten
  const appMode = appApprovalFor(app, toolDef, {
    exemptDefault: isExemptInternalRead(app, toolDef, { sideEffect, sideEffectSource, dataFlow })
  });
  if (appMode) {
    if (modeRank(appMode) < modeRank(approval)) {
      const key = `${app?.id}|${toolDef?.id}|${appMode}`;
      if (!loggedLoosening.has(key)) {
        loggedLoosening.add(key);
        log.warn('App tool approval override is looser than the admin setting; ignored', {
          component: COMPONENT,
          appId: app?.id,
          toolId: toolDef?.id,
          appMode,
          effective: approval,
          effectiveSource: approvalSource
        });
      }
    } else {
      apply(appMode, 'app');
    }
  }

  // An allow rule that left nothing to ask for is the reason nothing is asked.
  if (allowed && approvalSource === 'default') approvalSource = 'rule';

  return {
    approval,
    sideEffect,
    sideEffectSource,
    dataFlow,
    approvalSource,
    ...(pendingReview ? { pendingReview: true } : {}),
    ...(rule ? { rule } : {})
  };
}

/**
 * Stamp every tool with its resolved policy. Returns new tool objects: the
 * loaded tools are shared between apps and must not carry one app's policy.
 *
 * @param {Array<Object>} tools
 * @param {Object|null} app
 * @param {Object|null} platform
 * @param {Object} [options]
 * @param {(instanceId: string) => Object|null} [options.getInstallation] - installed integration lookup
 * @returns {Array<Object>}
 */
export function stampToolApproval(tools, app, platform, { getInstallation } = {}) {
  return (Array.isArray(tools) ? tools : []).map(tool => {
    if (!tool || typeof tool !== 'object') return tool;
    const instanceId = tool._integration?.instanceId;
    const installation = instanceId && getInstallation ? getInstallation(instanceId) : null;
    // Decided on the tool as it was loaded: the stamp below overwrites
    // `sideEffect` with the resolved value, annotation and fallback included.
    const trustedRead = isTrustedReadOnly(tool, installation);
    const stamped = { ...tool, ...resolveToolApproval(tool, app, platform, { installation }) };
    // `readOnly` is what the segment planner batches by. It is the trusted
    // value, never the tool's own claim: set for a declared read, and taken
    // away from a tool that says `readOnly` without a declared side effect.
    if (trustedRead) stamped.readOnly = true;
    else if (stamped.readOnly !== undefined) stamped.readOnly = false;
    return stamped;
  });
}

/**
 * Whether this tool, as offered, needs a person's approval. Interactive tools
 * (`ask_user`) never do: they do not run, they ask.
 *
 * @param {Object} toolDef - a stamped tool (or one resolved on the fly)
 * @param {Object|null} [app]
 * @param {Object|null} [platform]
 * @returns {boolean}
 */
export function toolNeedsApproval(toolDef, app = null, platform = null) {
  if (!toolDef || toolDef.interactive === true || toolDef.requiresUserInput === true) return false;
  return needsApproval(resolveToolApproval(toolDef, app, platform));
}

/**
 * Whether an administrator's rule says never to run this tool (#3195): the
 * deny it was stamped with when offered, or a platform deny saved since.
 * Calls outside the agent loop (MCP gateway, A2A, the direct tool API,
 * workflow action steps) refuse such a tool; no person can approve it.
 *
 * @param {Object|null} toolDef
 * @param {Object|null} platform
 * @returns {boolean}
 */
export function isToolDeniedByRule(toolDef, platform) {
  if (!toolDef) return false;
  if (resolveToolApproval(toolDef, null, platform).denied === true) return true;
  return toolRuleFor(toolDef, null, platform)?.decision === 'deny';
}

/**
 * Whether a call that reaches a tool outside the agent loop — the MCP gateway,
 * the direct tool API for a token caller — needs a person's
 * approval. Nobody on those paths can give it, so such a call is refused
 * (`APPROVAL_REQUIRED_NO_USER`). Resolved like in a chat without an app:
 * platform default, tool or installation, action.
 *
 * @param {Object} toolDef
 * @param {Object|null} platform
 * @param {Object} [options]
 * @param {(instanceId: string) => Object|null} [options.getInstallation]
 * @returns {boolean}
 */
export function directCallNeedsApproval(toolDef, platform, { getInstallation } = {}) {
  if (!toolDef || toolDef.interactive === true || toolDef.requiresUserInput === true) return false;
  const instanceId = toolDef._integration?.instanceId || toolDef._mcp?.serverId;
  const installation = instanceId && getInstallation ? getInstallation(instanceId) : null;
  return needsApproval(resolveToolApproval(toolDef, null, platform, { installation }));
}

/**
 * Whether nobody can answer for a run or a request: no person at a screen.
 *
 * Given a run context (`services/run/RunContext.js`), its `unattended` decides:
 * true for every origin other than `person` and for every principal that is
 * not a person's account. Given a request's principal, the same rule for a
 * request of a person: a program (an OAuth client, a personal API key, a
 * third-party app acting with a user's token, `oauth_*`) is unattended, and
 * so are a missing principal and a legacy agent principal (`isAgent`), which
 * no run carries since the Agent Factory was removed.
 *
 * @param {Object|null} subject - a run context, or a request's principal
 * @returns {boolean}
 */
export function isUnattendedCaller(subject) {
  if (!subject) return true;
  if (isRunContext(subject)) return subject.unattended === true;
  return subject.isAgent === true || principalTypeOf(subject) !== 'user';
}

/**
 * Arguments with secret-looking keys (password, token, secret, api key,
 * authorization, credential, …) replaced, for anyone but the person who asked
 * (admin and approver views, logs). The requester's own card shows them in
 * full, and the approved call always runs with the full arguments.
 *
 * @param {unknown} args
 * @returns {unknown}
 */
export function redactApprovalArgs(args) {
  return redact(args);
}

/**
 * An approval interaction as someone other than its requester sees it: its
 * `prompt.displayData.args` redacted. Other interactions come back unchanged.
 *
 * @param {Object} interaction
 * @returns {Object}
 */
export function redactInteractionForViewer(interaction) {
  const display = interaction?.prompt?.displayData;
  if (interaction?.kind !== 'approval' || !display || display.args === undefined) {
    return interaction;
  }
  return {
    ...interaction,
    prompt: { ...interaction.prompt, displayData: { ...display, args: redact(display.args) } }
  };
}

/** Test hook: forget which loosening attempts were already logged. */
export function _resetLoggedLoosening() {
  loggedLoosening.clear();
}
