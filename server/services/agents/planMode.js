// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Planned mode of an agent (feature `agentPlannedMode`, slice G "G4"): the
 * plan a model writes, how the server checks it, and the version 2 workflow
 * it becomes.
 *
 * The model writes a plan in a small format of its own, not in the workflow
 * format: open-weight models write a short list of steps more reliably than
 * the full step schema, and the small format can only express what a plan may
 * do. {@link checkModelPlan} checks it; {@link buildPlanDefinition} turns it
 * into the steps of a version 2 workflow:
 *
 * ```json
 * { "doneCriteria": ["Names three suppliers with a price each"],
 *   "steps": [
 *     { "id": "research", "title": "Find suppliers", "kind": "agent",
 *       "instructions": "…", "tools": ["web-search"] },
 *     { "id": "pick", "title": "Ask which region", "kind": "ask",
 *       "question": "Which region?", "answer": "choice", "options": ["EU", "US"] },
 *     { "id": "write", "title": "Write the comparison", "kind": "agent",
 *       "instructions": "…", "uses": ["pick"] } ] }
 * ```
 *
 * | Model format | Workflow step |
 * | --- | --- |
 * | `kind: "agent"` | Agent step, with the agent's model and instructions, the tools of the agent it names, `uses` as values it reads |
 * | `kind: "ask"` | Ask a person, answered by the person the run runs for |
 * | `kind: "action"` | Action step: one action the agent binds (`<installation>:<action>`), its arguments as text or `{ "from": "<step>" }` |
 * | `kind: "loop"` | For each over the list an earlier Agent step returns (`over`), with its own steps; an Agent step it goes over returns `{ items }` |
 * | `kind: "branch"` | Branch on the answer to an earlier question (`when`), with the later steps of each arm (`ifTrue`, `ifFalse`) |
 * | `doneCriteria` | a Check step after the last step, which grades the last answer and revises it up to twice; its answer is the plan's result |
 * | plan approval (agent setting) | none when approved in the chat (`planApproval.js`); in a run nobody watches, an Ask a person step before the first step, with Approve, Request changes and Cancel |
 * | a revision that needs approval | the same, before the first step that has not started (`plan-reapproval-<n>`) |
 *
 * The steps run in the order of the plan. A loop holds no loop and no branch,
 * and its steps read the current item as `item`. A step in an arm is read
 * only by steps of the same arm. A loop whose steps call an action that asks
 * for approval asks once for every item (`workflow/v2/loopApproval.js`).
 *
 * Everything the server adds to a plan comes from the run's plan context
 * (`record.source.plan`, kept with the definition when the run starts): the
 * same plan always becomes the same steps, so a revision that leaves a step
 * as it was keeps it unchanged (`planAmend.js`).
 *
 * @module services/agents/planMode
 */
import { z } from 'zod';
import { MAX_CHECK_ROUNDS } from '../../validators/workflowStepSchemaV2.js';

/** The prefix of the workflow id of a plan's run; no stored workflow has it. */
const PLAN_WORKFLOW_ID_PREFIX = 'agent-plan-';

/**
 * Whether a run's workflow id stands for an agent's plan. Such a run has no
 * stored workflow to open or edit.
 *
 * @param {unknown} id
 * @returns {boolean}
 */
export function isPlanWorkflowId(id) {
  return typeof id === 'string' && id.startsWith(PLAN_WORKFLOW_ID_PREFIX);
}

/** The id of the Start step of every plan. */
export const PLAN_START_STEP_ID = 'start';

/** The id of the plan approval, an Ask a person step before the first step. */
export const PLAN_APPROVAL_STEP_ID = 'plan-approval';

/** The id of the Check step after the last step, which grades the result. */
export const PLAN_CHECK_STEP_ID = 'plan-check';

/** The prefix of the approval of a revision: `plan-reapproval-1`, `-2`, … */
export const PLAN_REAPPROVAL_PREFIX = 'plan-reapproval-';

/** The prefix no step of a model may use: the server's own steps have it. */
const RESERVED_PREFIX = 'plan-';

/** The kinds of steps a model may write. */
export const PLAN_STEP_KINDS = Object.freeze(['agent', 'ask', 'action', 'loop', 'branch']);

/** The kinds of steps a loop may hold. */
export const PLAN_LOOP_STEP_KINDS = Object.freeze(['agent', 'ask', 'action']);

/** The answers of the plan approval. */
export const PLAN_APPROVAL_ANSWERS = Object.freeze({
  approve: 'approve',
  changes: 'changes',
  cancel: 'cancel'
});

/** The tool id of the platform's web search in a step. */
export const WEB_SEARCH_STEP_TOOL = 'web-search';

/** What a step of a loop reads the current item as, in `uses` and `from`. */
export const PLAN_ITEM = 'item';

/** Criteria of one plan at most. */
export const MAX_PLAN_CRITERIA = 10;
/** Characters of one criterion at most. */
export const MAX_CRITERION_CHARS = 500;
/** Characters of a step's title at most. */
export const MAX_STEP_TITLE_CHARS = 120;
/** Characters of a step's instructions at most. */
export const MAX_STEP_INSTRUCTIONS_CHARS = 8000;
/** Characters of a question at most. */
export const MAX_QUESTION_CHARS = 2000;
/** Tools of one step at most, as many as a workflow step takes. */
export const MAX_STEP_TOOLS = 100;
/** Steps of one loop at most. */
export const MAX_LOOP_STEPS = 10;
/** Arguments of one action at most. */
export const MAX_ACTION_ARGS = 20;
/** Characters of one argument of an action at most. */
export const MAX_ACTION_ARG_CHARS = 4000;
/** The plan as a tool result shows it, in characters at most. */
const MAX_RENDERED_PLAN_CHARS = 9000;
/**
 * The plan approval in characters at most, as an Ask a person question takes
 * it. A plan whose approval would be longer is refused, never cut: the owner
 * approves every step and tool it lists.
 */
export const MAX_APPROVAL_CHARS = 10000;
/** Characters of the agent's prompt each step gets at most. */
const MAX_STEP_SYSTEM_CHARS = 24000;
/** How long a plan may run, paused time not counted (the engine's ceiling). */
export const PLAN_MAX_EXECUTION_MS = 60 * 60 * 1000;

/** The rough cost of one step, for the estimate on the approval. */
const ESTIMATE = Object.freeze({
  agentTokens: 12000,
  toolTokens: 8000,
  checkTokens: 6000,
  /** The items a loop is counted with: how many it gets is known only when it runs. */
  loopItems: 5
});

const ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const ARG_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/**
 * Ids a workflow reference cannot name (`workflow/v2/references.js`), and the
 * value a step of a plan reads its plan from (`AgentStep`).
 */
const UNUSABLE_IDS = new Set(['constructor', 'prototype', '__proto__', 'currentPlan']);

const idSchema = z
  .string()
  .regex(ID_PATTERN, 'Use letters, digits, "_" and "-", starting with a letter (at most 64)')
  .refine(id => !id.startsWith(RESERVED_PREFIX) && id !== PLAN_START_STEP_ID && id !== PLAN_ITEM, {
    message: `Ids starting with "${RESERVED_PREFIX}", "${PLAN_START_STEP_ID}" and "${PLAN_ITEM}" belong to the server`
  })
  .refine(id => !UNUSABLE_IDS.has(id), {
    message: `"constructor", "prototype", "__proto__" and "currentPlan" cannot be ids`
  });

const plainText = max =>
  z
    .string()
    .transform(text => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim())
    .pipe(z.string().min(1, 'The text cannot be empty').max(max, `At most ${max} characters`));

const stepRefSchema = z.string().min(1).max(64);

const agentStepSchema = z
  .object({
    id: idSchema,
    title: plainText(MAX_STEP_TITLE_CHARS),
    kind: z.literal('agent'),
    instructions: plainText(MAX_STEP_INSTRUCTIONS_CHARS),
    tools: z.array(z.string().min(1).max(200)).max(MAX_STEP_TOOLS).optional(),
    uses: z.array(stepRefSchema).max(20).optional(),
    fresh: z.boolean().optional()
  })
  .strict();

const askStepSchema = z
  .object({
    id: idSchema,
    title: plainText(MAX_STEP_TITLE_CHARS),
    kind: z.literal('ask'),
    question: plainText(MAX_QUESTION_CHARS),
    answer: z.enum(['text', 'choice', 'confirm']).optional(),
    options: z.array(plainText(200)).min(1).max(10).optional()
  })
  .strict();

/** An argument of an action: fixed text, a number, yes or no, or what a step returned. */
const actionArgSchema = z.union([
  z.string().max(MAX_ACTION_ARG_CHARS, `At most ${MAX_ACTION_ARG_CHARS} characters`),
  z.number().finite(),
  z.boolean(),
  z.object({ from: stepRefSchema }).strict()
]);

const actionStepSchema = z
  .object({
    id: idSchema,
    title: plainText(MAX_STEP_TITLE_CHARS),
    kind: z.literal('action'),
    tool: z.string().min(1).max(200),
    with: z
      .record(z.string().regex(ARG_NAME_PATTERN, 'Not an argument name'), actionArgSchema)
      .refine(args => Object.keys(args).length <= MAX_ACTION_ARGS, {
        message: `At most ${MAX_ACTION_ARGS} arguments`
      })
      .optional()
  })
  .strict();

const loopStepSchema = z
  .object({
    id: idSchema,
    title: plainText(MAX_STEP_TITLE_CHARS),
    kind: z.literal('loop'),
    over: stepRefSchema,
    steps: z
      .array(z.discriminatedUnion('kind', [agentStepSchema, askStepSchema, actionStepSchema]))
      .min(1)
      .max(MAX_LOOP_STEPS)
  })
  .strict();

const branchStepSchema = z
  .object({
    id: idSchema,
    title: plainText(MAX_STEP_TITLE_CHARS),
    kind: z.literal('branch'),
    when: z
      .object({ step: stepRefSchema, equals: z.union([z.string().min(1).max(200), z.boolean()]) })
      .strict(),
    ifTrue: z.array(stepRefSchema).min(1).max(20),
    ifFalse: z.array(stepRefSchema).max(20).optional()
  })
  .strict();

/** The plan as a model writes it. */
const modelPlanSchema = z
  .object({
    doneCriteria: z.array(plainText(MAX_CRITERION_CHARS)).min(1).max(MAX_PLAN_CRITERIA),
    steps: z
      .array(
        z.discriminatedUnion('kind', [
          agentStepSchema,
          askStepSchema,
          actionStepSchema,
          loopStepSchema,
          branchStepSchema
        ])
      )
      .min(1)
  })
  .strict();

/** A path as a JSON pointer (`/steps/2/tools/0`). */
/**
 * Why a list or object arrived as text, for the model. vLLM's `qwen3_coder`
 * parser hands back a parameter value whose JSON the model broke (a `]`
 * left out, a `}` too many) as a string, and "expected array, received
 * string" makes the model send the same broken call again: it did write a
 * list. So say where its JSON breaks.
 * @returns {string|null} The message, or null when the issue is another one
 */
function textInsteadOfJson(issue, input) {
  if (issue.code !== 'invalid_type' || !['array', 'object'].includes(issue.expected)) return null;
  const value = issue.path.reduce((at, key) => at?.[key], input);
  if (typeof value !== 'string') return null;
  let problem;
  try {
    JSON.parse(value);
    problem = 'it is valid JSON, but sent inside a string';
  } catch (error) {
    problem = `its JSON is broken: ${error.message}`;
  }
  return `Expected ${issue.expected === 'array' ? 'a list' : 'an object'}, but it came as text, and ${problem}. Send it as JSON itself, not as a string, and close every [ and { exactly once.`;
}

function pointerOf(path) {
  return `/${path.map(part => String(part).replaceAll('~', '~0').replaceAll('/', '~1')).join('/')}`;
}

/**
 * The tools an agent's steps may name: the web search when the agent has
 * it, and each action the agent binds, as `<installation>:<action>`.
 *
 * @param {Object} [tools] - The agent's `content.tools`.
 * @returns {{webSearch: boolean, actions: Object<string, string[]>}}
 */
export function planToolGrantOf(tools = {}) {
  const actions = {};
  for (const binding of Array.isArray(tools?.integrations) ? tools.integrations : []) {
    if (typeof binding?.id !== 'string' || !Array.isArray(binding.actions)) continue;
    actions[binding.id] = binding.actions.filter(action => typeof action === 'string');
  }
  return { webSearch: tools?.webSearch === true, actions };
}

/**
 * The grant cut to what the chat's app may use: the tools the ceiling let
 * through for the person the agent runs as (`fromAgent.js`). For someone the
 * owner shared the agent with that is what both of them may use, so a plan
 * never reaches a tool the chat itself could not.
 *
 * @param {ReturnType<typeof planToolGrantOf>} grant
 * @param {Object|null|undefined} app - The chat's app config; none leaves the grant as it is.
 * @returns {ReturnType<typeof planToolGrantOf>}
 */
export function narrowPlanGrant(grant, app) {
  if (!app || typeof app !== 'object') return grant;
  const integrations =
    app.integrations && typeof app.integrations === 'object' ? app.integrations : {};
  const actions = {};
  for (const [id, wanted] of Object.entries(grant?.actions || {})) {
    const allowed = Array.isArray(integrations[id]?.actions) ? integrations[id].actions : [];
    const kept = wanted.filter(action => allowed.includes(action));
    if (kept.length > 0) actions[id] = kept;
  }
  return { webSearch: grant?.webSearch === true && app.websearch?.enabled === true, actions };
}

/**
 * Every tool entry a grant allows, in the form a step names it.
 *
 * @param {ReturnType<typeof planToolGrantOf>} grant
 * @returns {string[]}
 */
export function grantedStepTools(grant) {
  const out = grant?.webSearch ? [WEB_SEARCH_STEP_TOOL] : [];
  for (const [id, actions] of Object.entries(grant?.actions || {})) {
    for (const action of actions) out.push(`${id}:${action}`);
  }
  return out;
}

/**
 * The grant that allows exactly these entries: {@link grantedStepTools} read back.
 *
 * @param {string[]} entries
 * @returns {ReturnType<typeof planToolGrantOf>}
 */
export function grantOfStepTools(entries) {
  const actions = Object.create(null);
  let webSearch = false;
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (entry === WEB_SEARCH_STEP_TOOL) {
      webSearch = true;
      continue;
    }
    const { id, action } = splitTool(entry);
    if (action !== null) (actions[id] ||= []).push(action);
  }
  return { webSearch, actions: { ...actions } };
}

/** An entry `<installation>:<action>` split in two; the action is null without one. */
function splitTool(entry) {
  const parts = String(entry).split(':', 2);
  return { id: parts[0], action: parts.length > 1 ? parts[1] : null };
}

/**
 * The tools a step names, each as an entry the grant allows: an installation
 * named without an action stands for every action the agent binds of it.
 *
 * @param {string[]} tools
 * @param {ReturnType<typeof planToolGrantOf>} grant
 * @returns {{tools: string[]}|{error: {index: number, message: string}}}
 */
export function expandStepTools(tools, grant) {
  const out = [];
  for (const [index, entry] of (tools || []).entries()) {
    if (entry === WEB_SEARCH_STEP_TOOL) {
      if (!grant?.webSearch) {
        return { error: { index, message: 'This agent has no web search' } };
      }
      out.push(entry);
      continue;
    }
    const { id, action } = splitTool(entry);
    // The grant's own list only: a name like "constructor" is no tool.
    const actions = grant?.actions;
    const bound =
      actions && Object.hasOwn(actions, id) && Array.isArray(actions[id]) ? actions[id] : null;
    if (!bound || bound.length === 0) {
      return { error: { index, message: `"${entry}" is not a tool of this agent` } };
    }
    if (action === null) {
      out.push(...bound.map(name => `${id}:${name}`));
    } else if (bound.includes(action)) {
      out.push(`${id}:${action}`);
    } else {
      return { error: { index, message: `"${entry}" is not a tool of this agent` } };
    }
  }
  const unique = [...new Set(out)];
  if (unique.length > MAX_STEP_TOOLS) {
    return { error: { index: 0, message: `A step has at most ${MAX_STEP_TOOLS} tools` } };
  }
  return { tools: unique };
}

/** Whether an Action step may call this entry: one action the agent binds, named in full. */
function isGrantedAction(entry, grant) {
  const { id, action } = splitTool(entry);
  const actions = grant?.actions;
  const bound =
    actions && Object.hasOwn(actions, id) && Array.isArray(actions[id]) ? actions[id] : [];
  return action !== null && bound.includes(action);
}

/** Every step of a plan, the steps of its loops after their loop, with where each sits. */
function flatSteps(plan) {
  const out = [];
  plan.steps.forEach((step, index) => {
    out.push({ step, pointer: `/steps/${index}`, loop: null });
    if (step.kind === 'loop') {
      step.steps.forEach((inner, at) => {
        out.push({ step: inner, pointer: `/steps/${index}/steps/${at}`, loop: step.id });
      });
    }
  });
  return out;
}

/** How many workflow steps a plan's steps become: each loop and each of its steps. */
export function planStepCount(plan) {
  return flatSteps(plan).length;
}

/** The arm each step is in: `<branch>:ifTrue` or `<branch>:ifFalse`, by step id. */
function armsOf(plan) {
  const arms = new Map();
  for (const step of plan.steps) {
    if (step.kind !== 'branch') continue;
    for (const target of step.ifTrue) if (!arms.has(target)) arms.set(target, `${step.id}:ifTrue`);
    for (const target of step.ifFalse || [])
      if (!arms.has(target)) arms.set(target, `${step.id}:ifFalse`);
  }
  return arms;
}

/**
 * The step ids a step reads: `uses`, `from` of its arguments, the step a
 * loop goes over and the question a branch decides on (not the item).
 */
export function planReadsOf(step) {
  if (step.kind === 'agent') return (step.uses || []).filter(id => id !== PLAN_ITEM);
  if (step.kind === 'action') {
    return Object.values(step.with || {})
      .filter(value => value && typeof value === 'object' && value.from !== PLAN_ITEM)
      .map(value => value.from);
  }
  if (step.kind === 'loop') return [step.over];
  if (step.kind === 'branch') return [step.when.step];
  return [];
}

/**
 * Check a plan a model wrote.
 *
 * @param {unknown} input - The arguments of a `plan_set` call.
 * @param {Object} options
 * @param {ReturnType<typeof planToolGrantOf>} options.grant - The agent's tools.
 * @param {number} [options.maxSteps] - Steps of the model at most, the steps of loops included.
 * @returns {{ok: true, plan: Object}|{ok: false, errors: {pointer: string, message: string}[]}}
 */
export function checkModelPlan(input, { grant, maxSteps = 27 } = {}) {
  const parsed = modelPlanSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.slice(0, 20).map(issue => ({
        pointer: pointerOf(issue.path),
        message: textInsteadOfJson(issue, input) ?? issue.message
      }))
    };
  }
  const plan = parsed.data;
  const errors = [];
  const add = (pointer, message) => errors.push({ pointer, message });
  const flat = flatSteps(plan);
  if (flat.length > maxSteps) {
    add('/steps', `A plan has at most ${maxSteps} steps, the steps of its loops included`);
  }
  const topIndex = new Map();
  plan.steps.forEach((step, index) => {
    if (!topIndex.has(step.id)) topIndex.set(step.id, index);
  });
  const arms = armsOf(plan);

  // The arms of every branch: later steps, each in one arm, never a branch.
  const claimed = new Map();
  plan.steps.forEach((step, index) => {
    if (step.kind !== 'branch') return;
    for (const arm of ['ifTrue', 'ifFalse']) {
      (step[arm] || []).forEach((target, at) => {
        const pointer = `/steps/${index}/${arm}/${at}`;
        const position = topIndex.get(target);
        if (position === undefined || position <= index) {
          add(pointer, `"${target}" is not a step after this branch`);
        } else if (claimed.has(target)) {
          add(pointer, `"${target}" is already in an arm of "${claimed.get(target)}"`);
        } else if (plan.steps[position].kind === 'branch') {
          add(pointer, 'A branch cannot be in an arm of another branch');
        }
        if (!claimed.has(target)) claimed.set(target, step.id);
      });
    }
  });

  // Each step reads only what came before it, in its loop or outside any,
  // and in its own arm or outside any.
  const seen = new Map();
  for (const { step, pointer, loop } of flat) {
    if (seen.has(step.id)) add(`${pointer}/id`, `The id "${step.id}" is used twice`);
    const arm = arms.get(loop ?? step.id) ?? null;
    const readable = (id, at) => {
      if (loop !== null && id === loop) {
        return add(at, 'A step of a loop reads the item, not its own loop');
      }
      const source = seen.get(id);
      if (!source) return add(at, `"${id}" is not a step before this one`);
      if (source.loop !== null && source.loop !== loop) {
        return add(at, `"${id}" is a step of the loop "${source.loop}": use the loop`);
      }
      if (source.arm !== null && source.arm !== arm) {
        return add(at, `"${id}" runs only in an arm of a branch, which this step is not in`);
      }
      return source;
    };
    if (step.kind === 'agent') {
      (step.uses || []).forEach((used, at) => {
        if (used === PLAN_ITEM) {
          if (loop === null) add(`${pointer}/uses/${at}`, 'Only a step of a loop reads the item');
          return;
        }
        const source = readable(used, `${pointer}/uses/${at}`);
        if (source?.kind === 'branch') {
          add(`${pointer}/uses/${at}`, `"${used}" is a branch: it returns nothing to read`);
        }
      });
      const expanded = expandStepTools(step.tools, grant);
      if (expanded.error) {
        const allowed = grantedStepTools(grant);
        add(
          `${pointer}/tools/${expanded.error.index}`,
          `${expanded.error.message}. ${
            allowed.length ? `A step can use: ${allowed.join(', ')}` : 'This agent has no tools'
          }`
        );
      }
    }
    if (step.kind === 'ask' && step.answer === 'choice' && !step.options) {
      add(`${pointer}/options`, 'A choice needs options');
    }
    if (step.kind === 'action') {
      if (!isGrantedAction(step.tool, grant)) {
        const actions = grantedStepTools(grant).filter(entry => entry !== WEB_SEARCH_STEP_TOOL);
        add(
          `${pointer}/tool`,
          `"${step.tool}" is not an action of this agent. ${
            actions.length
              ? `An action step can call: ${actions.join(', ')}`
              : 'This agent has no actions'
          }`
        );
      }
      for (const [name, value] of Object.entries(step.with || {})) {
        if (!value || typeof value !== 'object') continue;
        const at = `${pointer}/with/${name}/from`;
        if (value.from === PLAN_ITEM) {
          if (loop === null) add(at, 'Only a step of a loop reads the item');
          continue;
        }
        const source = readable(value.from, at);
        if (source && !['agent', 'ask', 'action', 'loop'].includes(source.kind)) {
          add(at, `"${value.from}" returns nothing to read`);
        }
      }
    }
    if (step.kind === 'loop') {
      const source = readable(step.over, `${pointer}/over`);
      if (source && (source.kind !== 'agent' || source.loop !== null)) {
        add(`${pointer}/over`, 'A loop goes over the list an agent step before it returns');
      }
    }
    if (step.kind === 'branch') {
      const at = `${pointer}/when/step`;
      const source = readable(step.when.step, at);
      const question = source ? flat.find(entry => entry.step.id === step.when.step)?.step : null;
      if (source && source.kind !== 'ask') {
        add(at, 'A branch decides on the answer to a question before it');
      } else if (question) {
        const answer = question.answer || 'text';
        if (answer === 'text') {
          add(at, 'A branch decides on a choice or a yes/no question, not on a free answer');
        } else if (answer === 'confirm' && typeof step.when.equals !== 'boolean') {
          add(`${pointer}/when/equals`, 'A yes/no question is decided with true or false');
        } else if (answer === 'choice' && !(question.options || []).includes(step.when.equals)) {
          add(
            `${pointer}/when/equals`,
            `Use one of the options: ${(question.options || []).join(', ')}`
          );
        }
      }
    }
    seen.set(step.id, { kind: step.kind, loop, arm });
  }

  const last = plan.steps.at(-1);
  if (last?.kind !== 'agent' || arms.has(last.id)) {
    add(
      `/steps/${plan.steps.length - 1}`,
      'The last step is an agent step outside any branch: its answer is the result of the plan'
    );
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, plan };
}

/** The cost of one agent step, for the estimate. */
function agentCostOf(step) {
  const tools = (step.tools || []).length;
  return {
    modelCalls: tools > 0 ? 3 : 1,
    tokens: ESTIMATE.agentTokens + tools * ESTIMATE.toolTokens
  };
}

/**
 * A rough estimate of what a plan costs, for its approval: model calls and
 * tokens, the Check after the last step included. A loop is counted with
 * {@link ESTIMATE.loopItems} items; an action calls no model.
 *
 * @param {Object} plan - A checked plan.
 * @returns {{modelCalls: number, tokens: number, loops: boolean}}
 */
export function estimatePlan(plan) {
  let modelCalls = 0;
  let tokens = 0;
  let loops = false;
  for (const step of plan?.steps || []) {
    if (step.kind === 'agent') {
      const cost = agentCostOf(step);
      modelCalls += cost.modelCalls;
      tokens += cost.tokens;
    }
    if (step.kind === 'loop') {
      loops = true;
      for (const inner of step.steps) {
        if (inner.kind !== 'agent') continue;
        const cost = agentCostOf(inner);
        modelCalls += cost.modelCalls * ESTIMATE.loopItems;
        tokens += cost.tokens * ESTIMATE.loopItems;
      }
    }
  }
  // The grading, and a revision of the last step per round.
  modelCalls += 1 + MAX_CHECK_ROUNDS;
  tokens += ESTIMATE.checkTokens * (1 + MAX_CHECK_ROUNDS);
  return { modelCalls, tokens: Math.round(tokens / 1000) * 1000, loops };
}

const WORDS = Object.freeze({
  en: {
    plan: 'Plan',
    steps: count => `${count} ${count === 1 ? 'step' : 'steps'}`,
    question: 'a question to you',
    tools: 'tools',
    action: 'action',
    fresh: 'on its own',
    loop: title => `for each item "${title}" returns`,
    branch: (title, equals, yes, no) =>
      `if the answer to "${title}" is ${equals}: ${yes}${no ? `; otherwise: ${no}` : ''}`,
    yes: 'yes',
    no: 'no',
    done: 'Done when',
    effort: (calls, tokens) =>
      `About ${calls} model calls and roughly ${tokens.toLocaleString('en')} tokens.`,
    loopEffort: `Each loop is counted with ${ESTIMATE.loopItems} items.`,
    approve: 'Approve',
    changes: 'Request changes',
    cancel: 'Cancel',
    approvalTitle: 'Approve the plan',
    reapprovalTitle: 'Approve the changed plan',
    checkTitle: 'Check the result',
    hint: 'Approve to start it. To change it, choose Request changes and tell the agent in the chat what to change.',
    changed:
      'The agent changed the plan while it ran. Nothing after this point runs before you approve it.',
    changeLines: { added: 'New', changed: 'Changed', removed: 'Taken out' },
    reapprovalHint:
      'Approve to go on with the changed plan. Request changes or Cancel stops the run; what is done stays.'
  },
  de: {
    plan: 'Plan',
    steps: count => `${count} ${count === 1 ? 'Schritt' : 'Schritte'}`,
    question: 'eine Frage an Sie',
    tools: 'Werkzeuge',
    action: 'Aktion',
    fresh: 'für sich',
    loop: title => `für jeden Eintrag, den „${title}“ liefert`,
    branch: (title, equals, yes, no) =>
      `wenn die Antwort auf „${title}“ ${equals} ist: ${yes}${no ? `; sonst: ${no}` : ''}`,
    yes: 'ja',
    no: 'nein',
    done: 'Erledigt, wenn',
    effort: (calls, tokens) =>
      `Etwa ${calls} Modellaufrufe und rund ${tokens.toLocaleString('de')} Tokens.`,
    loopEffort: `Jede Schleife ist mit ${ESTIMATE.loopItems} Einträgen gerechnet.`,
    approve: 'Freigeben',
    changes: 'Änderungen anfordern',
    cancel: 'Abbrechen',
    approvalTitle: 'Plan freigeben',
    reapprovalTitle: 'Geänderten Plan freigeben',
    checkTitle: 'Ergebnis prüfen',
    hint: 'Geben Sie ihn frei, um ihn zu starten. Für Änderungen wählen Sie „Änderungen anfordern“ und schreiben dem Agenten im Chat, was er ändern soll.',
    changed:
      'Der Agent hat den Plan während der Ausführung geändert. Was danach kommt, läuft erst, wenn Sie ihn freigeben.',
    changeLines: { added: 'Neu', changed: 'Geändert', removed: 'Herausgenommen' },
    reapprovalHint:
      'Geben Sie ihn frei, um mit dem geänderten Plan weiterzumachen. „Änderungen anfordern“ oder „Abbrechen“ beendet die Ausführung; was erledigt ist, bleibt.'
  }
});

function wordsOf(language) {
  return WORDS[String(language || 'en').slice(0, 2)] || WORDS.en;
}

/** An answer a branch decides on, as the plan shows it. */
function shownAnswer(value, words) {
  if (value === true) return words.yes;
  if (value === false) return words.no;
  return `"${value}"`;
}

/**
 * A plan as plain text with line breaks: the steps, the steps of each loop
 * under it, the criteria and, when given, the estimate.
 *
 * @param {Object} plan - A checked plan.
 * @param {Object} [options]
 * @param {string} [options.language]
 * @param {{modelCalls: number, tokens: number, loops?: boolean}|null} [options.estimate]
 * @param {Object<string, string>} [options.statuses] - The status of each step, by id.
 * @param {number} [options.maxChars] - Cut there; `Infinity` keeps the whole plan.
 * @returns {string}
 */
export function renderPlan(
  plan,
  { language = 'en', estimate = null, statuses = null, maxChars = MAX_RENDERED_PLAN_CHARS } = {}
) {
  const words = wordsOf(language);
  const titles = new Map(flatSteps(plan).map(({ step }) => [step.id, step.title]));
  const numbers = new Map(plan.steps.map((step, index) => [step.id, String(index + 1)]));
  const numbered = ids => ids.map(id => numbers.get(id) || id).join(', ');
  const lineOf = (step, number, indent = '') => {
    const notes = [];
    if (step.kind === 'ask') notes.push(words.question);
    if (step.kind === 'agent' && step.tools?.length) {
      notes.push(`${words.tools}: ${step.tools.join(', ')}`);
    }
    if (step.kind === 'action') notes.push(`${words.action}: ${step.tool}`);
    if (step.kind === 'loop') notes.push(words.loop(titles.get(step.over) || step.over));
    if (step.kind === 'branch') {
      notes.push(
        words.branch(
          titles.get(step.when.step) || step.when.step,
          shownAnswer(step.when.equals, words),
          numbered(step.ifTrue),
          step.ifFalse?.length ? numbered(step.ifFalse) : null
        )
      );
    }
    if (step.fresh) notes.push(words.fresh);
    const status = statuses?.[step.id] ? ` [${statuses[step.id]}]` : '';
    return `${indent}${number}. ${step.title}${notes.length ? ` (${notes.join('; ')})` : ''}${status}`;
  };
  const lines = [`${words.plan} (${words.steps(plan.steps.length)})`, ''];
  plan.steps.forEach((step, index) => {
    lines.push(lineOf(step, index + 1));
    if (step.kind === 'loop') {
      step.steps.forEach((inner, at) => lines.push(lineOf(inner, `${index + 1}.${at + 1}`, '   ')));
    }
  });
  lines.push('', `${words.done}:`);
  for (const criterion of plan.doneCriteria) lines.push(`- ${criterion}`);
  if (estimate) {
    lines.push('', words.effort(estimate.modelCalls, estimate.tokens));
    if (estimate.loops) lines.push(words.loopEffort);
  }
  const text = lines.join('\n');
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

/** A text in English and German, as a step's title takes it. */
function bothLanguages(key) {
  return { en: WORDS.en[key], de: WORDS.de[key] };
}

/** An approval as an Ask a person step: the text, then Approve, Request changes and Cancel. */
function approvalAskOf(id, titleKey, text) {
  return {
    id,
    kind: 'ask-person',
    title: bothLanguages(titleKey),
    question: '{{plan}}',
    variables: { plan: text.slice(0, MAX_APPROVAL_CHARS) },
    answer: 'choice',
    options: [
      { value: PLAN_APPROVAL_ANSWERS.approve, label: bothLanguages('approve') },
      { value: PLAN_APPROVAL_ANSWERS.changes, label: bothLanguages('changes') },
      { value: PLAN_APPROVAL_ANSWERS.cancel, label: bothLanguages('cancel') }
    ]
  };
}

/**
 * The whole text of the plan approval: every step with its tools, the
 * criteria, the estimate and how to answer. Never cut; see
 * {@link MAX_APPROVAL_CHARS}.
 *
 * @param {Object} plan - A checked plan.
 * @param {Object} [options]
 * @param {string} [options.language]
 * @returns {string}
 */
export function approvalTextOf(plan, { language = 'en' } = {}) {
  const words = wordsOf(language);
  const shown = renderPlan(plan, { language, estimate: estimatePlan(plan), maxChars: Infinity });
  return `${shown}\n\n${words.hint}`;
}

/**
 * The plan approval: an Ask a person step that shows the plan and its
 * estimate. Built once, from the first plan, and kept in the plan context,
 * so a later revision leaves it unchanged.
 *
 * @param {Object} plan - A checked plan.
 * @param {Object} [options]
 * @param {string} [options.language]
 * @returns {Object} The step.
 */
export function approvalStepOf(plan, { language = 'en' } = {}) {
  return approvalAskOf(PLAN_APPROVAL_STEP_ID, 'approvalTitle', approvalTextOf(plan, { language }));
}

/**
 * The whole text of the approval of a revision: what changed and the plan as
 * it stands. Never cut; a revision whose text is longer than
 * {@link MAX_APPROVAL_CHARS} is refused.
 *
 * @param {Object} plan - The revised plan, checked.
 * @param {Object} params
 * @param {{added: string[], changed: string[], removed: string[]}} params.changes - Step titles.
 * @param {Object<string, string>} [params.statuses] - Where each step stands, by id.
 * @param {string} [params.language]
 * @returns {string}
 */
export function reapprovalTextOf(plan, { changes, statuses = null, language = 'en' }) {
  const words = wordsOf(language);
  const changeLines = ['added', 'changed', 'removed']
    .filter(kind => changes?.[kind]?.length)
    .map(kind => `${words.changeLines[kind]}: ${changes[kind].join(', ')}`);
  return [
    words.changed,
    changeLines.join('\n'),
    renderPlan(plan, { language, statuses, maxChars: Infinity }),
    words.reapprovalHint
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * The approval of a revision: an Ask a person step that shows what changed
 * and the plan as it stands, before the first step that has not started.
 *
 * @param {Object} plan - The revised plan, checked.
 * @param {Object} params
 * @param {number} params.number - The how-manieth approval of a revision in the run, from 1.
 * @param {{added: string[], changed: string[], removed: string[]}} params.changes - Step titles.
 * @param {Object<string, string>} [params.statuses] - Where each step stands, by id.
 * @param {string} [params.language]
 * @returns {Object} The step.
 */
export function reapprovalStepOf(plan, { number, changes, statuses = null, language = 'en' }) {
  const text = reapprovalTextOf(plan, { changes, statuses, language });
  return approvalAskOf(`${PLAN_REAPPROVAL_PREFIX}${number}`, 'reapprovalTitle', text);
}

/** Whether a step is one of the approvals of a plan: the first one or one of a revision. */
export function isPlanApprovalStepId(id) {
  return id === PLAN_APPROVAL_STEP_ID || String(id).startsWith(PLAN_REAPPROVAL_PREFIX);
}

/**
 * The prompt every Agent step of a plan gets: who the agent is, its goal and
 * its instructions, and that it works on one step of a plan.
 *
 * @param {Object} agent - The stored agent.
 * @returns {string}
 */
export function planStepSystemOf(agent) {
  const content = agent?.content || {};
  const sections = [
    [
      `You are "${content.name}", an agent. You work on one step of a plan you wrote and the user`,
      'approved. Do what the step asks, with the tools it gives you, and answer with what you',
      'found or made. Later steps read your answer. The current plan is in your values as',
      '"currentPlan": the id of the step you work on, then the plan as plan_set takes it, with',
      'the status of each step. When the plan no longer fits what you found, call plan_set with',
      'the whole revised plan, or plan_close_step with the id of a step that is no longer',
      'needed. Send finished steps and the step you work on back exactly as they are shown.'
    ].join(' '),
    `## Your goal\n${content.goal || ''}`
  ];
  if (typeof content.instructions === 'string' && content.instructions.trim()) {
    sections.push(`## Your instructions\n${content.instructions}`);
  }
  const text = sections.join('\n\n');
  return text.length > MAX_STEP_SYSTEM_CHARS ? text.slice(0, MAX_STEP_SYSTEM_CHARS) : text;
}

/**
 * The plan context a run keeps with its definition (`record.source.plan`):
 * what the server adds to every revision of the plan.
 *
 * @param {Object} params
 * @param {Object} params.agent - The stored agent.
 * @param {Object} params.plan - The first plan, checked.
 * @param {string|null} [params.modelId] - The model of the steps.
 * @param {string} [params.language] - The language of the approval.
 * @param {boolean} [params.inChat] - The plan was approved in the chat before
 *   the run exists: the run has no approval step for it.
 * @returns {Object}
 */
export function planContextOf({
  agent,
  plan,
  modelId = null,
  language = 'en',
  grant = null,
  inChat = false
}) {
  const approval = {
    required: agent?.content?.planApproval?.required === true,
    coversLaterChanges: agent?.content?.planApproval?.coversLaterChanges !== false
  };
  return {
    v: 1,
    agentId: String(agent?.id || ''),
    approval,
    grant: grant || planToolGrantOf(agent?.content?.tools),
    modelId: typeof modelId === 'string' && modelId ? modelId : null,
    system: planStepSystemOf(agent),
    approvalStep: approval.required && !inChat ? approvalStepOf(plan, { language }) : null
  };
}

/** The shape an Agent step that a loop goes over returns: the list as `items`. */
export const LOOP_ITEMS_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    items: {
      type: 'array',
      description: 'The items the next loop of the plan works on, one entry each',
      items: { type: 'string' }
    }
  },
  required: ['items'],
  additionalProperties: false
});

/**
 * The stored answers of a yes/no question: the cards send `'yes'` and `'no'`,
 * and an answer given through the API may be a boolean (`ActionStep.approves`).
 */
const CONFIRM_ANSWERS = Object.freeze({ true: ['yes', true], false: ['no', false] });

/**
 * The condition of a plan's branch. A yes/no question is decided with true or
 * false and matches either stored form of that answer; a choice matches its
 * option.
 */
function branchConditionOf(ref, equals) {
  if (typeof equals !== 'boolean') return { equals: [{ ref }, equals] };
  return { or: CONFIRM_ANSWERS[equals].map(value => ({ equals: [{ ref }, value] })) };
}

/** The question a branch reads and the answer it takes, from its condition. */
function branchAnswerOf(when) {
  if (Array.isArray(when?.or)) {
    const [first] = when.or;
    const value = first?.equals?.[1];
    const equals = value === 'yes' || value === true;
    return { ref: first?.equals?.[0]?.ref, equals };
  }
  const [left, equals] = when?.equals || [];
  return { ref: left?.ref, equals };
}

/** Where a loop reads its list: the `items` of the Agent step it goes over. */
function loopItemsRef(over) {
  return `steps.${over}.output.data.items`;
}

/** What a later step reads of a step, by its kind. */
function outputRefOf(id, kind) {
  if (kind === 'ask') return `steps.${id}.output.answer`;
  if (kind === 'loop') return `steps.${id}.output.items`;
  return `steps.${id}.output.text`;
}

/** The step id a reference reads, `item` for the item, or null. */
function readOf(ref) {
  if (ref === PLAN_ITEM) return PLAN_ITEM;
  const match = /^steps\.([^.]+)\./.exec(String(ref || ''));
  return match ? match[1] : null;
}

/**
 * The version 2 workflow of a plan.
 *
 * @param {Object} plan - A checked plan.
 * @param {Object} context - {@link planContextOf}.
 * @param {Object} [options]
 * @param {string} [options.name] - The agent's name, for the run's heading.
 * @param {{after: string, step: Object}[]} [options.gates] - Approvals of revisions, each
 *   after the step it follows ({@link gatesOf}, {@link newGateOf}).
 * @param {string[]} [options.listSteps] - Agent steps that answer with a list although no
 *   loop goes over them now: started steps whose loop was taken out.
 * @returns {Object} The workflow: `id`, `schemaVersion`, `name`, `config`, `steps`, `results`.
 */
export function buildPlanDefinition(plan, context, { name = '', gates = [], listSteps = [] } = {}) {
  const steps = [];
  let previous = null;
  const pending = [...gates];
  // A step, then the approvals of revisions that follow it.
  const place = step => {
    steps.push(step);
    previous = step.id;
    for (let gate = pending.findIndex(entry => entry.after === step.id); gate >= 0;) {
      const [entry] = pending.splice(gate, 1);
      steps.push({ ...structuredClone(entry.step), after: [previous] });
      previous = entry.step.id;
      gate = pending.findIndex(next => next.after === previous);
    }
  };
  place({ id: PLAN_START_STEP_ID, kind: 'start' });
  if (context.approvalStep) place(structuredClone(context.approvalStep));
  const kinds = new Map(flatSteps(plan).map(({ step }) => [step.id, step.kind]));
  const lists = new Set([
    ...plan.steps.filter(step => step.kind === 'loop').map(step => step.over),
    ...listSteps
  ]);
  const variablesOf = (uses, inLoop) => {
    const variables = {};
    if (inLoop) variables[PLAN_ITEM] = { ref: PLAN_ITEM };
    for (const used of uses || []) {
      if (used === PLAN_ITEM) continue;
      variables[used] = { ref: outputRefOf(used, kinds.get(used)) };
    }
    return variables;
  };
  const stepOf = (step, { parent = null, after = null } = {}) => {
    const placed = {
      ...(parent ? { parent } : {}),
      ...(after ? { after: [after] } : {})
    };
    if (step.kind === 'agent') {
      const tools = expandStepTools(step.tools, context.grant).tools || [];
      const variables = variablesOf(step.uses, parent !== null);
      return {
        id: step.id,
        kind: 'agent-step',
        title: step.title,
        instructions: step.instructions,
        ...(context.system ? { system: context.system } : {}),
        ...(Object.keys(variables).length ? { variables } : {}),
        ...(tools.length ? { tools } : {}),
        ...(step.fresh ? { freshContext: true } : {}),
        ...(lists.has(step.id) ? { outputSchema: structuredClone(LOOP_ITEMS_SCHEMA) } : {}),
        ...(context.modelId ? { model: context.modelId } : {}),
        ...placed
      };
    }
    if (step.kind === 'action') {
      const args = {};
      for (const [key, value] of Object.entries(step.with || {})) {
        args[key] =
          value && typeof value === 'object'
            ? {
                ref:
                  value.from === PLAN_ITEM
                    ? PLAN_ITEM
                    : outputRefOf(value.from, kinds.get(value.from))
              }
            : value;
      }
      return {
        id: step.id,
        kind: 'action',
        title: step.title,
        action: step.tool,
        ...(Object.keys(args).length ? { with: args } : {}),
        ...placed
      };
    }
    const answer = step.answer || 'text';
    return {
      id: step.id,
      kind: 'ask-person',
      title: step.title,
      // The question is a value, never a template: braces in it stay text.
      question: '{{question}}',
      variables: { question: step.question },
      answer,
      ...(answer === 'choice'
        ? { options: step.options.map(option => ({ value: option, label: option })) }
        : {}),
      ...placed
    };
  };
  for (const step of plan.steps) {
    if (step.kind === 'loop') {
      const last = step.steps.at(-1);
      place({
        id: step.id,
        kind: 'for-each',
        title: step.title,
        items: loopItemsRef(step.over),
        // What each item returns: what a later step reads of the loop.
        collect: outputRefOf(last.id, last.kind),
        after: [previous]
      });
      let inner = null;
      for (const bodyStep of step.steps) {
        steps.push(stepOf(bodyStep, { parent: step.id, after: inner }));
        inner = bodyStep.id;
      }
      continue;
    }
    if (step.kind === 'branch') {
      place({
        id: step.id,
        kind: 'branch',
        title: step.title,
        when: branchConditionOf(outputRefOf(step.when.step, 'ask'), step.when.equals),
        ifTrue: [...step.ifTrue],
        ...(step.ifFalse?.length ? { ifFalse: [...step.ifFalse] } : {}),
        after: [previous]
      });
      continue;
    }
    place(stepOf(step, { after: previous }));
  }
  // Approvals whose step is gone come before the plan's first step.
  for (const entry of pending) steps.splice(1, 0, structuredClone(entry.step));
  const lastAgent = plan.steps.at(-1).id;
  steps.push({
    id: PLAN_CHECK_STEP_ID,
    kind: 'check',
    title: bothLanguages('checkTitle'),
    target: `steps.${lastAgent}.output.text`,
    criteria: [...plan.doneCriteria],
    rounds: MAX_CHECK_ROUNDS,
    ...(context.modelId ? { model: context.modelId } : {}),
    after: [previous]
  });
  return {
    id: `${PLAN_WORKFLOW_ID_PREFIX}${context.agentId || 'unknown'}`,
    schemaVersion: 2,
    name: name ? `${WORDS.en.plan}: ${name}` : WORDS.en.plan,
    config: { maxExecutionTime: PLAN_MAX_EXECUTION_MS },
    steps,
    // The answer as the Check left it: revised when a criterion was not met.
    results: { answer: `steps.${PLAN_CHECK_STEP_ID}.output.value` }
  };
}

/** A step's title as a model writes it: the text itself, or the English one. */
function titleOf(title) {
  if (typeof title === 'string') return title;
  return title?.en || Object.values(title || {})[0] || '';
}

/** One step of a definition in the model's format, or null for a step of the server. */
function modelStepOf(step) {
  if (step.kind === 'agent-step') {
    const uses = Object.keys(step.variables || {}).filter(name => name !== PLAN_ITEM);
    return {
      id: step.id,
      title: titleOf(step.title),
      kind: 'agent',
      instructions: step.instructions,
      ...(step.tools?.length ? { tools: [...step.tools] } : {}),
      ...(uses.length ? { uses } : {}),
      ...(step.freshContext ? { fresh: true } : {})
    };
  }
  if (step.kind === 'ask-person' && !isPlanApprovalStepId(step.id)) {
    return {
      id: step.id,
      title: titleOf(step.title),
      kind: 'ask',
      question: String(step.variables?.question ?? ''),
      answer: step.answer || 'text',
      ...(step.answer === 'choice'
        ? { options: (step.options || []).map(option => option.value) }
        : {})
    };
  }
  if (step.kind === 'action') {
    const args = {};
    for (const [key, value] of Object.entries(step.with || {})) {
      args[key] =
        value && typeof value === 'object' && 'ref' in value ? { from: readOf(value.ref) } : value;
    }
    return {
      id: step.id,
      title: titleOf(step.title),
      kind: 'action',
      tool: step.action,
      ...(Object.keys(args).length ? { with: args } : {})
    };
  }
  if (step.kind === 'branch') {
    const { ref, equals } = branchAnswerOf(step.when);
    return {
      id: step.id,
      title: titleOf(step.title),
      kind: 'branch',
      when: { step: readOf(ref), equals },
      ifTrue: [...(step.ifTrue || [])],
      ...(step.ifFalse?.length ? { ifFalse: [...step.ifFalse] } : {})
    };
  }
  return null;
}

/**
 * The plan in the model's format, read back from a workflow definition that
 * {@link buildPlanDefinition} made: what `plan_close_step` changes, and what
 * a step sees as the current plan.
 *
 * @param {Object} definition
 * @returns {{doneCriteria: string[], steps: Object[]}}
 */
export function modelPlanOf(definition) {
  const all = definition?.steps || [];
  const steps = [];
  let doneCriteria = [];
  for (const step of all) {
    if (step.parent !== undefined) continue;
    if (step.id === PLAN_CHECK_STEP_ID) {
      doneCriteria = (step.criteria || []).map(entry =>
        typeof entry === 'string' ? entry : entry.text
      );
      continue;
    }
    if (step.kind === 'for-each') {
      steps.push({
        id: step.id,
        title: titleOf(step.title),
        kind: 'loop',
        over: readOf(step.items),
        steps: all
          .filter(inner => inner.parent === step.id)
          .map(modelStepOf)
          .filter(Boolean)
      });
      continue;
    }
    const read = modelStepOf(step);
    if (read) steps.push(read);
  }
  return { doneCriteria, steps };
}

/**
 * The approvals of revisions a plan's definition holds, each with the step it
 * follows: a new revision keeps them where they are.
 *
 * @param {Object} definition
 * @returns {{after: string, step: Object}[]}
 */
export function gatesOf(definition) {
  return (definition?.steps || [])
    .filter(step => String(step.id).startsWith(PLAN_REAPPROVAL_PREFIX))
    .map(step => {
      const { after = [], ...rest } = step;
      return { after: after[0] ?? PLAN_START_STEP_ID, step: structuredClone(rest) };
    });
}

/** Whether a step has not started: no entry, or a pending one. */
function notStarted(entry) {
  return (entry?.status ?? 'pending') === 'pending';
}

/**
 * Where the approval of a revision goes: after the last top-level step of the
 * revised plan that has started, so nothing that has not started runs before
 * it. Approvals already there come first.
 *
 * @param {Object} plan - The revised plan, checked.
 * @param {Object<string, Object>} stepStates - The run's step entries.
 * @param {Object} context - The run's plan context.
 * @param {{after: string, step: Object}[]} gates - {@link gatesOf} of the current definition.
 * @returns {string} The id of the step it follows.
 */
export function gateAnchorOf(plan, stepStates, context, gates = []) {
  let anchor = context?.approvalStep ? PLAN_APPROVAL_STEP_ID : PLAN_START_STEP_ID;
  for (const step of plan.steps) {
    if (notStarted(stepStates?.[step.id])) break;
    anchor = step.id;
  }
  // An approval already after that step: the new one follows it.
  for (let next = gates.find(gate => gate.after === anchor); next;) {
    anchor = next.step.id;
    next = gates.find(gate => gate.after === anchor);
  }
  return anchor;
}

/**
 * What a revised plan changes against the plan it replaces, as step titles:
 * what the approval of the revision shows.
 *
 * @param {Object} before - The plan as it stood.
 * @param {Object} after - The revised plan.
 * @returns {{added: string[], changed: string[], removed: string[], addedActions: string[]}}
 */
export function planChangesOf(before, after) {
  const index = plan => new Map(flatSteps(plan).map(({ step }) => [step.id, step]));
  const old = index(before);
  const now = index(after);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const out = { added: [], changed: [], removed: [], addedActions: [] };
  for (const [id, step] of now) {
    const was = old.get(id);
    if (!was) out.added.push(step.title);
    else if (!same(stripBody(was), stripBody(step))) out.changed.push(step.title);
    if (step.kind === 'action' && (!was || !same(was, step))) out.addedActions.push(id);
  }
  for (const [id, step] of old) if (!now.has(id)) out.removed.push(step.title);
  if (!same(before.doneCriteria, after.doneCriteria)) out.changed.push(WORDS.en.done);
  return out;
}

/** A loop without its steps, which are compared one by one. */
function stripBody(step) {
  if (step.kind !== 'loop') return step;
  const { steps: _steps, ...rest } = step;
  return rest;
}

/** The answers that stop a run at an approval of its plan, with what the run says. */
const STOPS = Object.freeze({
  first: {
    changes: {
      code: 'PLAN_CHANGES_REQUESTED',
      message:
        'You asked for changes to the plan, so nothing of it ran. Tell the agent in the chat what to change; it writes a new plan.'
    },
    other: {
      code: 'PLAN_NOT_APPROVED',
      message: 'The plan was not approved, so nothing of it ran.'
    }
  },
  revision: {
    changes: {
      code: 'PLAN_CHANGES_REQUESTED',
      message:
        'You asked for changes to the changed plan, so it stopped before the changed steps. What was done stays. Tell the agent in the chat what to change.'
    },
    other: {
      code: 'PLAN_NOT_APPROVED',
      message:
        'The changed plan was not approved, so it stopped before the changed steps. What was done stays.'
    }
  }
});

/**
 * Why a planned run stops: one of its plan's approvals (the first one, or
 * one of a revision) was answered with anything but Approve. Null while they
 * wait, when they approved, and for a run without one.
 *
 * @param {Object} record - The definition record (`record.source.plan`, `record.definition`).
 * @param {Object<string, Object>} steps - The run's step entries.
 * @returns {{code: string, message: string}|null}
 */
export function planApprovalStopOf(record, steps) {
  if (!record?.source?.plan) return null;
  const ids = (record.definition?.steps || [])
    .map(step => step.id)
    .filter(id => String(id).startsWith(PLAN_REAPPROVAL_PREFIX));
  if (record.source.plan.approvalStep) ids.unshift(PLAN_APPROVAL_STEP_ID);
  for (const id of ids) {
    const entry = steps?.[id];
    if (entry?.status !== 'completed') continue;
    const answer = entry.output?.answer;
    if (answer === PLAN_APPROVAL_ANSWERS.approve) continue;
    const words = id === PLAN_APPROVAL_STEP_ID ? STOPS.first : STOPS.revision;
    return answer === PLAN_APPROVAL_ANSWERS.changes ? words.changes : words.other;
  }
  return null;
}
