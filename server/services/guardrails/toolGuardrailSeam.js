// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Content guardrails on tool calls (#4434 slice 2): the stages
 * `toolArguments` (what a tool gets) and `toolResult` (what it returns to the
 * model). The loop puts this seam right behind the tool rules and admin hooks
 * (`toolPolicySeam`), so it applies alike in chats, sub-agents, workflow and
 * agent nodes and scheduled runs, and before an approval card shows the
 * arguments.
 *
 * - **Arguments that a guardrail blocks**: the tool does not run. The model
 *   gets a tool result that says a safety check stopped the call, with the
 *   administrator's message, and the chat says which guardrail and what it
 *   found.
 * - **Arguments that a guardrail masks** (owner decision 2026-12-21): a tool
 *   whose data leaves iHub (`dataFlow: external`) gets placeholders such as
 *   `<pii type='email' id='1'/>` instead of the values the detectors find; an internal tool, and
 *   an external one that the guardrail's `restoreFor` names, gets the real
 *   values, so the guardrail does not apply to it. A call that cannot be
 *   masked whole is stopped.
 * - **A result that a guardrail blocks** is withheld: the model gets a fixed
 *   text in its place.
 * - **A result that a guardrail masks** is marked (`guardrailMask`), and
 *   `LLMClient` sends it to the model with placeholders, like the other
 *   masked content; the run keeps the result as the tool returned it.
 *
 * Nobody can answer a warning in the middle of a run: `warn` acts as the
 * guardrail's `unattended` action, as at the model call. Results are written
 * as guardrail events with the stage; they never hold the text.
 *
 * Tools that answer the person directly (passthrough workflow tools) are taken
 * over before this seam's result check; their output is not checked yet.
 *
 * @module services/guardrails/toolGuardrailSeam
 */
import { checkText } from './GuardrailChain.js';
import { resolveApplicable } from './guardrailConfig.js';
import { recordGuardrailResults } from './guardrailEvents.js';
import { getInstallationSecrets } from './detectors/secrets.js';
import { runCustomRegex } from './detectors/customRegex.js';
import { guardrailMessage, kindOfToken } from './contentGuardrails.js';
import { canonicalJson, escapedStrings, maskToolArguments } from './pseudonymizer.js';
import { OFF_THREAD_MIN_CHARS, runChainOffThread } from './checkPool.js';
import { withEntities } from './detectors/entities/entityDetection.js';
import { usesEntities } from './detectors/entities/entityLookup.js';
import { addRemoteFindings } from './remoteDetectors.js';
import { FINDING_KINDS, mergeMarks } from '../../../shared/guardrails/kinds.js';
import { resolveDataFlow, toolRuleIdOf } from '../../utils/toolApproval.js';
import { toolPatternMatches } from '../../../shared/toolRules.js';
import { hookContentOf, isIntegrationSignIn, replaceResult } from '../loop/seams/toolPolicySeam.js';
import { recordGuardrailMasked } from '../../telemetry/metrics.js';
import logger from '../../utils/logger.js';

const COMPONENT = 'ToolGuardrails';

/** The error code of a tool result that a guardrail stopped or withheld. */
export const TOOL_GUARDRAIL_CODE = 'GUARDRAIL_BLOCKED';

const FINDING_KIND_SET = new Set(FINDING_KINDS);

/** The payload of a call that a guardrail stopped. */
export function stoppedPayload(toolName, message) {
  return {
    error: true,
    code: TOOL_GUARDRAIL_CODE,
    message:
      `The call of the tool "${toolName}" was stopped by a safety check of the organization: ${message} ` +
      'It was not run. Do not call it again with the same values; continue without it, or tell the user why it was stopped.'
  };
}

/** The payload of a result that a guardrail withheld. */
export function withheldPayload(toolName, message) {
  return {
    error: true,
    code: TOOL_GUARDRAIL_CODE,
    message:
      `The tool "${toolName}" ran, but a safety check of the organization withheld its result: ${message} ` +
      'Do not call it again for the same result; continue without it, or tell the user why it was withheld.'
  };
}

/** What the run says about the call: who, where, which model. */
/**
 * The text a guardrail checks for a tool's arguments or result: as JSON,
 * plus every key and string value that JSON writes with escapes, decoded. A
 * private key's line breaks are `\n` in JSON, and a detector looks for the
 * value as it is.
 *
 * @param {string} json - The arguments or the result as the model gets them
 * @param {unknown} [value] - The same as a value; parsed from `json` if not given
 * @returns {string}
 */
export function checkedText(json, value) {
  // Escapes `JSON.stringify` does not write (`\u0040`) hide a value from a
  // detector: such a text is checked as `JSON.stringify` writes it.
  const text = value === undefined ? canonicalJson(json) : json;
  const decoded = escapedStrings(text, value);
  return decoded.length ? `${text}\n${decoded.join('\n')}` : text;
}

function callOf(ctx) {
  const request = ctx?.request || {};
  const refs = ctx?.refs && typeof ctx.refs === 'object' ? ctx.refs : {};
  return {
    user: request.user ?? request.options?.user ?? null,
    appId: refs.appId ?? request.options?.appConfig?.id ?? null,
    modelId: ctx?.model?.id ?? null,
    chatId: refs.chatId ?? null,
    runId: ctx?.runId ?? null,
    language: request.language ?? null
  };
}

/** What a check service is told about the call besides the text (#4434). */
function remoteContext(call, toolId) {
  return {
    requestId: call.runId,
    // A model check (#4435) samples by run and reports its call with the chat.
    runId: call.runId,
    chatId: call.chatId,
    language: call.language,
    toolId,
    appId: call.appId,
    modelId: call.modelId,
    user: call.user
  };
}

/** The guardrails' names in the person's language, for the chat's notice. */
function namesOf(guardrails, language) {
  return guardrails.slice(0, 20).map(guardrail => {
    const name = guardrail.name || {};
    const base = typeof language === 'string' ? language.split('-')[0] : null;
    return {
      id: guardrail.id,
      name: String(
        (language && name[language]) || (base && name[base]) || name.en || guardrail.id
      ).slice(0, 200)
    };
  });
}

/** Kinds of the findings, as the chat names them (`email`), never the text. */
function kindsOf(results) {
  const kinds = new Set();
  for (const result of results) {
    for (const finding of result.findings || []) {
      if (FINDING_KIND_SET.has(finding.kind)) kinds.add(finding.kind);
    }
  }
  return [...kinds].slice(0, 20);
}

function toolMessage(info, payload) {
  return {
    role: 'tool',
    tool_call_id: info.call?.id,
    name: info.name,
    content: JSON.stringify(payload)
  };
}

/**
 * Whether a guardrail that masks puts placeholders into this tool's
 * arguments: only for a tool whose data leaves iHub, and not one the
 * guardrail's `restoreFor` names.
 */
export function masksArgumentsOf(guardrail, toolDef, toolId) {
  if (guardrail.action !== 'mask') return true;
  const dataFlow = toolDef?.dataFlow || resolveDataFlow(toolDef);
  if (dataFlow !== 'external') return false;
  return !(guardrail.restoreFor || []).some(pattern => toolPatternMatches(pattern, toolId));
}

/**
 * @param {Object} [deps] - For tests
 * @param {Function} [deps.resolve] - `(stage, call) => guardrails`
 * @param {Function} [deps.record] - `recordGuardrailResults`
 * @param {Function} [deps.secrets] - This installation's secrets
 * @param {Function|null} [deps.offThread] - The check thread; null checks on the event loop
 * @returns {Object} the seam
 */
export function toolGuardrailSeam(deps = {}) {
  const resolve = deps.resolve || ((stage, call) => resolveApplicable({ stage, ...call }));
  const record = deps.record || recordGuardrailResults;
  const secrets = deps.secrets || getInstallationSecrets;
  const offThread = deps.offThread === undefined ? runChainOffThread : deps.offThread;

  const persist = (results, stage, call, toolId) => {
    record({
      results,
      context: {
        stage,
        user: call.user,
        chatId: call.chatId,
        appId: call.appId,
        modelId: call.modelId,
        runId: call.runId,
        toolId,
        source: 'server'
      }
    }).catch(error =>
      logger.warn('Could not record guardrail results', {
        component: COMPONENT,
        error: error?.message
      })
    );
  };

  const notify = (ctx, notice) => {
    try {
      ctx?.reportGuardrailNotice?.(notice);
    } catch (error) {
      logger.warn('Could not report a guardrail notice', {
        component: COMPONENT,
        error: error?.message
      });
    }
  };

  /** The guardrails of a stage that apply to this tool call. */
  const applicable = (stage, ctx, info) => {
    const toolDef = info?.toolDef;
    if (!toolDef || toolDef.interactive === true) return [];
    const call = callOf(ctx);
    const toolId = toolRuleIdOf(toolDef);
    const guardrails = resolve(stage, {
      user: call.user,
      appId: call.appId,
      modelId: call.modelId,
      toolId,
      // A model check reads what a tool returned before the model does (#4435).
      modelChecks: stage === 'toolResult' ? 'include' : 'exclude'
    });
    // A guardrail that masks arguments leaves an internal tool alone.
    const own =
      stage === 'toolArguments'
        ? guardrails.filter(guardrail => masksArgumentsOf(guardrail, toolDef, toolId))
        : guardrails;
    return own.length ? [{ guardrails: own, call, toolId }] : [];
  };

  /**
   * Check one text; long texts in the check thread, as at the model call.
   * Then the guardrails' check services (#4434) add what they find.
   */
  const check = async (stage, part, text, guardrails, signal, context = null) => {
    const local = await checkLocally(stage, part, text, guardrails, signal);
    if (!context) return local;
    return addRemoteFindings(
      local,
      {
        guardrails,
        parts: [{ part, text }],
        stage,
        unattended: true,
        context,
        signal,
        modelChecks: stage === 'toolResult'
      },
      { call: deps.callWebhook, callModelCheck: deps.callModelCheck }
    );
  };

  const checkLocally = (stage, part, text, guardrails, signal) => {
    const parts = [{ part, text }];
    const request = { stage, parts, guardrails, unattended: true };
    const run = async lookup => {
      if (offThread && text.length >= OFF_THREAD_MIN_CHARS) {
        let threadSecrets = null;
        try {
          threadSecrets = guardrails.some(guardrail =>
            guardrail.detectors?.some(detector => detector.type === 'secrets')
          )
            ? secrets()
            : [];
        } catch {
          // Left to the event loop, where the guardrail's error policy applies.
        }
        if (threadSecrets) {
          try {
            return await offThread(
              {
                guardrails,
                parts,
                unattended: true,
                secrets: threadSecrets,
                ...(lookup ? { entities: lookup.toJSON() } : {})
              },
              { signal }
            );
          } catch (error) {
            if (signal?.aborted) throw error;
            logger.warn('Guardrail check thread failed; checking on the event loop', {
              component: COMPONENT,
              error: error?.code || error?.name
            });
          }
        }
      }
      return checkText(request, {
        secrets,
        runRegex: runCustomRegex,
        entities: lookup?.find ?? null
      });
    };
    // An entity model reads the text first, in its own thread (#4434).
    return withEntities(guardrails, run, { signal });
  };

  return {
    name: 'tool-guardrails',

    // No `mayTakeOver`: a stopped call gets a tool result and the turn goes
    // on, so calls that only read still run side by side.

    async preTool(ctx, info) {
      const [found] = applicable('toolArguments', ctx, info);
      if (!found) return null;
      const { guardrails, call, toolId } = found;
      const toolName = String(info.name || info.toolId || info.toolDef?.id);
      const args = info.args && typeof info.args === 'object' ? info.args : {};
      const outcome = await check(
        'toolArguments',
        'toolArguments',
        checkedText(JSON.stringify(args), args),
        guardrails,
        ctx?.signal,
        remoteContext(call, toolId)
      );
      const step = Number.isInteger(ctx?.iteration) ? ctx.iteration : 0;
      const callId = info.call?.id ? String(info.call.id) : undefined;

      const stop = (blocking, results) => {
        notify(ctx, {
          step,
          kind: 'toolBlocked',
          stage: 'toolArguments',
          ...(callId ? { callId } : {}),
          guardrailIds: blocking.map(guardrail => guardrail.id),
          guardrails: namesOf(blocking, call.language),
          kinds: kindsOf(results),
          message: guardrailMessage(blocking[0], call.language)
        });
        return {
          handled: true,
          execution: 'clarification',
          // The call never runs: the loop logs this stand-in as its result.
          recordResult: true,
          message: toolMessage(
            info,
            stoppedPayload(toolName, guardrailMessage(blocking[0], call.language))
          )
        };
      };

      if (outcome.verdict === 'block') {
        persist(outcome.results, 'toolArguments', call, toolId);
        const ids = new Set(
          outcome.results.filter(result => result.action === 'block').map(r => r.guardrailId)
        );
        return stop(
          guardrails.filter(guardrail => ids.has(guardrail.id)),
          outcome.results
        );
      }

      const maskingIds = new Set(
        outcome.results.filter(result => result.action === 'mask').map(r => r.guardrailId)
      );
      if (maskingIds.size === 0) {
        persist(outcome.results, 'toolArguments', call, toolId);
        return null;
      }
      const masking = guardrails.filter(guardrail => maskingIds.has(guardrail.id));
      const maskWith = lookup =>
        maskToolArguments(info.args, masking, {
          secrets,
          runRegex: runCustomRegex,
          entities: lookup?.find ?? null
        });
      const { args: masked, map } = masking.some(guardrail => usesEntities(guardrail))
        ? await withEntities(masking, maskWith, { signal: ctx?.signal })
        : maskWith(null);
      // The check read the arguments as one text; the masking reads each key
      // and value. A finding that only the whole text holds is not masked:
      // check the masked arguments again, and stop the call when a masking
      // guardrail still finds something in them.
      let leftOver = map.incomplete;
      if (!leftOver) {
        const again = await check(
          'toolArguments',
          'toolArguments',
          checkedText(JSON.stringify(masked ?? {}), masked ?? {}),
          masking,
          ctx?.signal
        );
        leftOver = again.results.some(
          result => maskingIds.has(result.guardrailId) && result.action !== 'pass'
        );
      }
      if (leftOver) {
        // Some values could not be masked: the tool would get them.
        const results = outcome.results.map(result =>
          maskingIds.has(result.guardrailId) ? { ...result, action: 'block' } : result
        );
        persist(results, 'toolArguments', call, toolId);
        return stop(masking, results);
      }
      persist(outcome.results, 'toolArguments', call, toolId);
      if (map.size === 0) return null;
      info.args = masked;
      info.argsMasked = true;
      recordGuardrailMasked(map.valueCount, 'toolArguments');
      const counts = {};
      for (const token of map.countedTokens()) {
        const kind = kindOfToken(token);
        counts[kind] = (counts[kind] || 0) + 1;
      }
      notify(ctx, {
        step,
        kind: 'masked',
        stage: 'toolArguments',
        ...(callId ? { callId } : {}),
        guardrailIds: masking.map(guardrail => guardrail.id),
        guardrails: namesOf(masking, call.language),
        kinds: Object.keys(counts).filter(kind => FINDING_KIND_SET.has(kind)),
        counts,
        message: ''
      });
      return null;
    },

    /**
     * Runs after the tool policy's hooks, before the result is bounded and
     * spilled, so the spill and every later seam hold the result this left.
     */
    async filterResult(ctx, info, result) {
      if (!result || (result.message === undefined && result.rawResult === undefined)) return;
      if (isIntegrationSignIn(info?.toolDef, result)) return;
      const [found] = applicable('toolResult', ctx, info);
      if (!found) return;
      const { guardrails, call, toolId } = found;
      const text = hookContentOf(result);
      if (typeof text !== 'string' || text.length === 0) return;
      const outcome = await check(
        'toolResult',
        'toolResult',
        checkedText(text),
        guardrails,
        ctx?.signal,
        remoteContext(call, toolId)
      );
      persist(outcome.results, 'toolResult', call, toolId);
      const step = Number.isInteger(ctx?.iteration) ? ctx.iteration : 0;
      const callId = info.call?.id ? String(info.call.id) : undefined;
      if (outcome.verdict === 'block') {
        const ids = new Set(
          outcome.results.filter(r => r.action === 'block').map(r => r.guardrailId)
        );
        const blocking = guardrails.filter(guardrail => ids.has(guardrail.id));
        const toolName = String(info.name || info.toolId || info.toolDef?.id);
        replaceResult(
          result,
          JSON.stringify(withheldPayload(toolName, guardrailMessage(blocking[0], call.language)))
        );
        notify(ctx, {
          step,
          kind: 'toolWithheld',
          stage: 'toolResult',
          ...(callId ? { callId } : {}),
          guardrailIds: blocking.map(guardrail => guardrail.id),
          guardrails: namesOf(blocking, call.language),
          kinds: kindsOf(outcome.results),
          message: guardrailMessage(blocking[0], call.language)
        });
        return;
      }
      const masking = outcome.results.filter(r => r.action === 'mask').map(r => r.guardrailId);
      // `LLMClient` masks the marked result on the wire; the loop copies the
      // mark onto the tool message. A mark set already (a recalled result)
      // stays.
      if (masking.length) info.guardrailMask = mergeMarks(info.guardrailMask, masking);
    }
  };
}

export default toolGuardrailSeam;
