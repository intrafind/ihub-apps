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
 * | `doneCriteria` | a Check step after the last step, which grades the last answer and revises it up to twice; its answer is the plan's result |
 * | plan approval (agent setting) | an Ask a person step before the first step, with Approve, Request changes and Cancel |
 *
 * The steps run in the order of the plan. Loops, branches, actions and
 * searches are not part of a plan yet (slice G "G5").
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

/** The id of the Start step of every plan. */
export const PLAN_START_STEP_ID = 'start';

/** The id of the plan approval, an Ask a person step before the first step. */
export const PLAN_APPROVAL_STEP_ID = 'plan-approval';

/** The id of the Check step after the last step, which grades the result. */
export const PLAN_CHECK_STEP_ID = 'plan-check';

/** The prefix no step of a model may use: the server's own steps have it. */
const RESERVED_PREFIX = 'plan-';

/** The kinds of steps a model may write. */
export const PLAN_STEP_KINDS = Object.freeze(['agent', 'ask']);

/** The answers of the plan approval. */
export const PLAN_APPROVAL_ANSWERS = Object.freeze({
  approve: 'approve',
  changes: 'changes',
  cancel: 'cancel'
});

/** The tool id of the platform's web search in a step. */
export const WEB_SEARCH_STEP_TOOL = 'web-search';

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
  checkTokens: 6000
});

const ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

/**
 * Ids a workflow reference cannot name (`workflow/v2/references.js`), and the
 * value a step of a plan reads its plan from (`AgentStep`).
 */
const UNUSABLE_IDS = new Set(['constructor', 'prototype', '__proto__', 'currentPlan']);

const idSchema = z
  .string()
  .regex(ID_PATTERN, 'Use letters, digits, "_" and "-", starting with a letter (at most 64)')
  .refine(id => !id.startsWith(RESERVED_PREFIX) && id !== PLAN_START_STEP_ID, {
    message: `Ids starting with "${RESERVED_PREFIX}" and "${PLAN_START_STEP_ID}" belong to the server`
  })
  .refine(id => !UNUSABLE_IDS.has(id), {
    message: `"constructor", "prototype", "__proto__" and "currentPlan" cannot be ids`
  });

const plainText = max =>
  z
    .string()
    .transform(text => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim())
    .pipe(z.string().min(1, 'The text cannot be empty').max(max, `At most ${max} characters`));

const agentStepSchema = z
  .object({
    id: idSchema,
    title: plainText(MAX_STEP_TITLE_CHARS),
    kind: z.literal('agent'),
    instructions: plainText(MAX_STEP_INSTRUCTIONS_CHARS),
    tools: z.array(z.string().min(1).max(200)).max(MAX_STEP_TOOLS).optional(),
    uses: z.array(z.string().min(1).max(64)).max(20).optional(),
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

/** The plan as a model writes it. */
const modelPlanSchema = z
  .object({
    doneCriteria: z.array(plainText(MAX_CRITERION_CHARS)).min(1).max(MAX_PLAN_CRITERIA),
    steps: z.array(z.discriminatedUnion('kind', [agentStepSchema, askStepSchema])).min(1)
  })
  .strict();

/** A path as a JSON pointer (`/steps/2/tools/0`). */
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
    const parts = entry.split(':', 2);
    const id = parts[0];
    const action = parts.length > 1 ? parts[1] : null;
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

/**
 * Check a plan a model wrote.
 *
 * @param {unknown} input - The arguments of a `plan_set` call.
 * @param {Object} options
 * @param {ReturnType<typeof planToolGrantOf>} options.grant - The agent's tools.
 * @param {number} [options.maxSteps] - Steps of the model at most.
 * @returns {{ok: true, plan: Object}|{ok: false, errors: {pointer: string, message: string}[]}}
 */
export function checkModelPlan(input, { grant, maxSteps = 27 } = {}) {
  const parsed = modelPlanSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.slice(0, 20).map(issue => ({
        pointer: pointerOf(issue.path),
        message: issue.message
      }))
    };
  }
  const plan = parsed.data;
  const errors = [];
  if (plan.steps.length > maxSteps) {
    errors.push({ pointer: '/steps', message: `A plan has at most ${maxSteps} steps` });
  }
  const seen = new Map();
  plan.steps.forEach((step, index) => {
    if (seen.has(step.id)) {
      errors.push({ pointer: `/steps/${index}/id`, message: `The id "${step.id}" is used twice` });
    }
    if (step.kind === 'agent') {
      for (const [at, used] of (step.uses || []).entries()) {
        if (!seen.has(used)) {
          errors.push({
            pointer: `/steps/${index}/uses/${at}`,
            message: `"${used}" is not a step before this one`
          });
        }
      }
      const expanded = expandStepTools(step.tools, grant);
      if (expanded.error) {
        const allowed = grantedStepTools(grant);
        errors.push({
          pointer: `/steps/${index}/tools/${expanded.error.index}`,
          message: `${expanded.error.message}. ${
            allowed.length ? `A step can use: ${allowed.join(', ')}` : 'This agent has no tools'
          }`
        });
      }
    }
    if (step.kind === 'ask' && step.answer === 'choice' && !step.options) {
      errors.push({ pointer: `/steps/${index}/options`, message: 'A choice needs options' });
    }
    seen.set(step.id, step.kind);
  });
  if (plan.steps.at(-1)?.kind !== 'agent') {
    errors.push({
      pointer: `/steps/${plan.steps.length - 1}`,
      message: 'The last step is an agent step: its answer is the result of the plan'
    });
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, plan };
}

/**
 * A rough estimate of what a plan costs, for its approval: model calls and
 * tokens, the Check after the last step included.
 *
 * @param {Object} plan - A checked plan.
 * @returns {{modelCalls: number, tokens: number}}
 */
export function estimatePlan(plan) {
  let modelCalls = 0;
  let tokens = 0;
  for (const step of plan?.steps || []) {
    if (step.kind !== 'agent') continue;
    const tools = (step.tools || []).length;
    modelCalls += tools > 0 ? 3 : 1;
    tokens += ESTIMATE.agentTokens + tools * ESTIMATE.toolTokens;
  }
  // The grading, and a revision of the last step per round.
  modelCalls += 1 + MAX_CHECK_ROUNDS;
  tokens += ESTIMATE.checkTokens * (1 + MAX_CHECK_ROUNDS);
  return { modelCalls, tokens: Math.round(tokens / 1000) * 1000 };
}

const WORDS = Object.freeze({
  en: {
    plan: 'Plan',
    steps: count => `${count} ${count === 1 ? 'step' : 'steps'}`,
    question: 'a question to you',
    tools: 'tools',
    fresh: 'on its own',
    done: 'Done when',
    effort: (calls, tokens) =>
      `About ${calls} model calls and roughly ${tokens.toLocaleString('en')} tokens.`,
    approve: 'Approve',
    changes: 'Request changes',
    cancel: 'Cancel',
    approvalTitle: 'Approve the plan',
    checkTitle: 'Check the result',
    hint: 'Approve to start it. To change it, choose Request changes and tell the agent in the chat what to change.'
  },
  de: {
    plan: 'Plan',
    steps: count => `${count} ${count === 1 ? 'Schritt' : 'Schritte'}`,
    question: 'eine Frage an Sie',
    tools: 'Werkzeuge',
    fresh: 'für sich',
    done: 'Erledigt, wenn',
    effort: (calls, tokens) =>
      `Etwa ${calls} Modellaufrufe und rund ${tokens.toLocaleString('de')} Tokens.`,
    approve: 'Freigeben',
    changes: 'Änderungen anfordern',
    cancel: 'Abbrechen',
    approvalTitle: 'Plan freigeben',
    checkTitle: 'Ergebnis prüfen',
    hint: 'Geben Sie ihn frei, um ihn zu starten. Für Änderungen wählen Sie „Änderungen anfordern“ und schreiben dem Agenten im Chat, was er ändern soll.'
  }
});

function wordsOf(language) {
  return WORDS[String(language || 'en').slice(0, 2)] || WORDS.en;
}

/**
 * A plan as plain text with line breaks: the steps, the criteria and, when
 * given, the estimate.
 *
 * @param {Object} plan - A checked plan.
 * @param {Object} [options]
 * @param {string} [options.language]
 * @param {{modelCalls: number, tokens: number}|null} [options.estimate]
 * @param {Object<string, string>} [options.statuses] - The status of each step, by id.
 * @param {number} [options.maxChars] - Cut there; `Infinity` keeps the whole plan.
 * @returns {string}
 */
export function renderPlan(
  plan,
  { language = 'en', estimate = null, statuses = null, maxChars = MAX_RENDERED_PLAN_CHARS } = {}
) {
  const words = wordsOf(language);
  const lines = [`${words.plan} (${words.steps(plan.steps.length)})`, ''];
  plan.steps.forEach((step, index) => {
    const notes = [];
    if (step.kind === 'ask') notes.push(words.question);
    if (step.kind === 'agent' && step.tools?.length) {
      notes.push(`${words.tools}: ${step.tools.join(', ')}`);
    }
    if (step.fresh) notes.push(words.fresh);
    const status = statuses?.[step.id] ? ` [${statuses[step.id]}]` : '';
    lines.push(
      `${index + 1}. ${step.title}${notes.length ? ` (${notes.join('; ')})` : ''}${status}`
    );
  });
  lines.push('', `${words.done}:`);
  for (const criterion of plan.doneCriteria) lines.push(`- ${criterion}`);
  if (estimate) lines.push('', words.effort(estimate.modelCalls, estimate.tokens));
  const text = lines.join('\n');
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

/** A text in English and German, as a step's title takes it. */
function bothLanguages(key) {
  return { en: WORDS.en[key], de: WORDS.de[key] };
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
  const text = approvalTextOf(plan, { language });
  return {
    id: PLAN_APPROVAL_STEP_ID,
    kind: 'ask-person',
    title: bothLanguages('approvalTitle'),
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
 * @returns {Object}
 */
export function planContextOf({ agent, plan, modelId = null, language = 'en' }) {
  const approval = {
    required: agent?.content?.planApproval?.required === true,
    coversLaterChanges: agent?.content?.planApproval?.coversLaterChanges !== false
  };
  return {
    v: 1,
    agentId: String(agent?.id || ''),
    approval,
    grant: planToolGrantOf(agent?.content?.tools),
    modelId: typeof modelId === 'string' && modelId ? modelId : null,
    system: planStepSystemOf(agent),
    approvalStep: approval.required ? approvalStepOf(plan, { language }) : null
  };
}

/**
 * The version 2 workflow of a plan.
 *
 * @param {Object} plan - A checked plan.
 * @param {Object} context - {@link planContextOf}.
 * @param {Object} [options]
 * @param {string} [options.name] - The agent's name, for the run's heading.
 * @returns {Object} The workflow: `id`, `schemaVersion`, `name`, `config`, `steps`, `results`.
 */
export function buildPlanDefinition(plan, context, { name = '' } = {}) {
  const steps = [{ id: PLAN_START_STEP_ID, kind: 'start' }];
  let previous = null;
  if (context.approvalStep) {
    steps.push(structuredClone(context.approvalStep));
    previous = PLAN_APPROVAL_STEP_ID;
  }
  const kinds = new Map();
  let lastAgent = null;
  for (const step of plan.steps) {
    const after = previous ? { after: [previous] } : {};
    if (step.kind === 'agent') {
      const tools = expandStepTools(step.tools, context.grant).tools || [];
      const variables = {};
      for (const used of step.uses || []) {
        variables[used] = {
          ref:
            kinds.get(used) === 'ask' ? `steps.${used}.output.answer` : `steps.${used}.output.text`
        };
      }
      steps.push({
        id: step.id,
        kind: 'agent-step',
        title: step.title,
        instructions: step.instructions,
        ...(context.system ? { system: context.system } : {}),
        ...(Object.keys(variables).length ? { variables } : {}),
        ...(tools.length ? { tools } : {}),
        ...(step.fresh ? { freshContext: true } : {}),
        ...(context.modelId ? { model: context.modelId } : {}),
        ...after
      });
      lastAgent = step.id;
    } else {
      const answer = step.answer || 'text';
      steps.push({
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
        ...after
      });
    }
    kinds.set(step.id, step.kind);
    previous = step.id;
  }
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
    id: `agent-plan-${context.agentId || 'unknown'}`,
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

/**
 * The plan in the model's format, read back from a workflow definition that
 * {@link buildPlanDefinition} made: what `plan_close_step` changes, and what
 * a step sees as the current plan.
 *
 * @param {Object} definition
 * @returns {{doneCriteria: string[], steps: Object[]}}
 */
export function modelPlanOf(definition) {
  const steps = [];
  let doneCriteria = [];
  for (const step of definition?.steps || []) {
    if (step.id === PLAN_CHECK_STEP_ID) {
      doneCriteria = (step.criteria || []).map(entry =>
        typeof entry === 'string' ? entry : entry.text
      );
      continue;
    }
    if (step.kind === 'agent-step') {
      const uses = Object.keys(step.variables || {});
      steps.push({
        id: step.id,
        title: titleOf(step.title),
        kind: 'agent',
        instructions: step.instructions,
        ...(step.tools?.length ? { tools: [...step.tools] } : {}),
        ...(uses.length ? { uses } : {}),
        ...(step.freshContext ? { fresh: true } : {})
      });
    } else if (step.kind === 'ask-person' && step.id !== PLAN_APPROVAL_STEP_ID) {
      steps.push({
        id: step.id,
        title: titleOf(step.title),
        kind: 'ask',
        question: String(step.variables?.question ?? ''),
        answer: step.answer || 'text',
        ...(step.answer === 'choice'
          ? { options: (step.options || []).map(option => option.value) }
          : {})
      });
    }
  }
  return { doneCriteria, steps };
}

/**
 * Why a planned run stops before its first step: its plan approval was
 * answered with anything but Approve. Null while the approval waits, when it
 * approved, and for a run without one.
 *
 * @param {Object} record - The definition record (`record.source.plan`).
 * @param {Object<string, Object>} steps - The run's step entries.
 * @returns {{code: string, message: string}|null}
 */
export function planApprovalStopOf(record, steps) {
  if (!record?.source?.plan?.approvalStep) return null;
  const entry = steps?.[PLAN_APPROVAL_STEP_ID];
  if (entry?.status !== 'completed') return null;
  const answer = entry.output?.answer;
  if (answer === PLAN_APPROVAL_ANSWERS.approve) return null;
  if (answer === PLAN_APPROVAL_ANSWERS.changes) {
    return {
      code: 'PLAN_CHANGES_REQUESTED',
      message:
        'You asked for changes to the plan, so nothing of it ran. Tell the agent in the chat what to change; it writes a new plan.'
    };
  }
  return {
    code: 'PLAN_NOT_APPROVED',
    message: 'The plan was not approved, so nothing of it ran.'
  };
}
