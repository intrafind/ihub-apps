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
 *                      `definition`, `annotation`, `annotation-trusted`, `default`)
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
 * Nothing configured resolves to `never`: approval is opt-in. The new-or-changed
 * layer applies only to an installation that has an `approval` setting and a
 * fingerprint baseline (`actions.fingerprints`, see `actionFingerprint.js`).
 *
 * An app value looser than the admin floor is ignored and logged once.
 * Annotations a remote MCP server puts on its tools feed `sideEffect` only;
 * they never relax a gate (a claimed `read` still counts as a write under
 * `writes`, see `shared/toolApproval.js#needsApproval`). The one exception is
 * an installation whose admin set `approval.trustReadOnlyHints` (#4178): there
 * a `readOnlyHint: true` resolves with `sideEffectSource: 'annotation-trusted'`
 * and passes `writes`. It changes the side effect's source only, never a mode,
 * so `always`, an action's mode, `newOrChanged`, the platform default and the
 * app still apply as above, and the tool is still no trusted read for the
 * segment planner ({@link isTrustedReadOnly}).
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
import {
  APPROVAL_MODES,
  DATA_FLOWS,
  SIDE_EFFECTS,
  isApprovalMode,
  modeRank,
  needsApproval
} from '../../shared/toolApproval.js';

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

/**
 * What is wrong with a `toolApproval` platform block, or null when it is fine
 * (for the admin save). Only `defaults.default`, `.internal` and `.external`
 * with a known mode are accepted.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
export function toolApprovalConfigProblem(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return 'toolApproval must be an object';
  }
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
 * 4. MCP annotations — **untrusted**, see the module docs. A `read` claim
 *    resolves with the source `annotation-trusted` instead of `annotation`
 *    when the installation trusts the server's read-only hints
 *    (`approval.trustReadOnlyHints`, #4178); it is still no declaration.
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
      // The admin's choice to trust this server's read-only hints (#4178)
      // marks the claim, so the approval gate can take it as a read. It stays
      // undeclared: `isTrustedReadOnly` (parallel execution) never accepts it.
      const trusted = fromAnnotations === 'read' && trustsReadOnlyHints(installation);
      return {
        sideEffect: fromAnnotations,
        sideEffectSource: trusted ? 'annotation-trusted' : 'annotation',
        declared: false
      };
    }
  }
  if (toolDef?.readOnly === true || toolDef?.isInternalTool === true) {
    return { sideEffect: 'read', sideEffectSource: 'tool', declared: false };
  }
  return { sideEffect: 'unknown', sideEffectSource: 'default', declared: false };
}

/**
 * Whether an admin chose to trust the read-only hints of this installation's
 * server for the approval gate (`approval.trustReadOnlyHints`, #4178). Off
 * unless set to `true`.
 *
 * @param {Object|null|undefined} installation
 * @returns {boolean}
 */
export function trustsReadOnlyHints(installation) {
  return installation?.approval?.trustReadOnlyHints === true;
}

/**
 * Whether a call runs without asking only because the admin trusts the
 * server's read-only hints (#4178): the mode is `writes` and the `read` comes
 * from a trusted annotation. For the log line that makes such a pass visible.
 *
 * @param {{approval?: string, sideEffect?: string, sideEffectSource?: string}|null} policy
 * @returns {boolean}
 */
export function passedOnTrustedReadOnlyHint(policy) {
  return (
    policy?.approval === 'writes' &&
    policy.sideEffect === 'read' &&
    policy.sideEffectSource === 'annotation-trusted'
  );
}

/**
 * Log that a call ran without asking because its server's read-only hint is
 * trusted (#4178). Ids only, never the call's arguments.
 *
 * @param {Object} policy - the resolved policy
 * @param {Object} fields - `toolId`, `chatId`, `serverId`, … (ids only)
 * @param {Object} [log] - logger (tests)
 */
export function logTrustedReadOnlyPass(policy, fields = {}, log = logger) {
  if (!passedOnTrustedReadOnlyHint(policy)) return;
  log.info('Tool approval skipped: trusted read-only hint', {
    component: COMPONENT,
    ...fields,
    sideEffect: policy.sideEffect,
    sideEffectSource: policy.sideEffectSource,
    approvalSource: policy.approvalSource
  });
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
 *   claims (also not when the installation trusts those hints for the
 *   approval gate: `annotation-trusted`), never for a tool that declares nothing (the internal-tool and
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
 * admin on the action: `actions.overrides[action].untrustedInput`), for every
 * tool whose data flow is `external`, for every tool of a remote MCP server
 * or A2A agent, and for every search and every read of a page, a document or
 * a file (the tool's declared activity, `services/tools/toolCategory`).
 *
 * The flag can only be added: `untrustedInput: false` on a tool or in an
 * override never clears what the rules above set.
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
  if (toolDef.untrustedInput === true) return true;
  const action = actionNameOf(toolDef);
  if (action && installation?.actions?.overrides?.[action]?.untrustedInput === true) return true;
  if (toolDef._mcp || toolDef._a2a) return true;
  if (resolveDataFlow(toolDef, installation) === 'external') return true;
  const { kind } = categoryOf(toolDef);
  return kind === 'search' || kind === 'fetch';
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
 *   dataFlow: string, approvalSource: string}}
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
      approvalSource: toolDef.approvalSource
    };
  }
  const installation = options.installation || null;
  const log = options.log || logger;
  const { sideEffect, sideEffectSource } = resolveSideEffect(toolDef, installation);
  const dataFlow = resolveDataFlow(toolDef, installation);

  let approval = 'never';
  let approvalSource = 'default';
  const apply = (mode, source) => {
    if (modeRank(mode) > modeRank(approval)) {
      approval = mode;
      approvalSource = source;
    }
  };

  // 1. platform default by data flow
  const defaults = platformApprovalDefaults(platform);
  if (defaults[dataFlow]) apply(defaults[dataFlow], `platform:${dataFlow}`);
  else if (defaults.default) apply(defaults.default, 'platform');

  // 2. tool config / installation default
  if (toolDef?.requiresApproval === true) apply('always', 'tool');
  if (!toolDef?._integration && isApprovalMode(toolDef?.approval)) apply(toolDef.approval, 'tool');
  const installationApproval = installation?.approval;
  if (installationApproval && typeof installationApproval === 'object') {
    apply(installationApproval.default, 'installation');
    // 3. the action, by its original name
    const action = actionNameOf(toolDef);
    if (action) apply(installationApproval.actions?.[action], 'action');
    // 3. new or changed since the last admin review (#2916): at least `newOrChanged`
    const review = actionReviewState(installation, action, toolDef?._integration?.fingerprint);
    if (review) {
      apply(
        isApprovalMode(installationApproval.newOrChanged)
          ? installationApproval.newOrChanged
          : 'always',
        'newOrChanged'
      );
    }
  }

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

  return { approval, sideEffect, sideEffectSource, dataFlow, approvalSource };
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
 * Whether a request's principal is a program rather than a person at a
 * screen: an OAuth client, a personal API key, a third-party app acting with
 * a user's token (`oauth_*`), an agent. Such a caller cannot approve.
 *
 * @param {Object|null} user
 * @returns {boolean}
 */
export function isUnattendedCaller(user) {
  if (!user) return true;
  return (
    user.isOAuthClient === true ||
    user.isPersonalApiKey === true ||
    user.isAgent === true ||
    (typeof user.authMode === 'string' && user.authMode.startsWith('oauth_'))
  );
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
