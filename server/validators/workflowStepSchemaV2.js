// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The steps of a version 2 workflow (#3774): a Zod discriminated union over
 * exactly the ten kinds of the step registry
 * (`server/services/workflow/v2/steps/index.js`), and the rules that span the
 * whole step list.
 *
 * - Every step has an `id`, a `kind`, an optional `title` and the options of
 *   its kind. Nothing else: no edges, no `assign`, no shared variables, no
 *   credentials. The order of the steps follows from what they read
 *   (references, `../services/workflow/v2/references.js`) and from `after`.
 * - The body of a For each is stored as flat steps with `parent: <forEachId>`.
 * - Conditions use the comparison grammar of `../services/workflow/v2/conditions.js`;
 *   a raw expression is refused.
 * - Steps that call a model may name a `model`; every step may set `limits`.
 *
 * @module validators/workflowStepSchemaV2
 */
import { z } from 'zod';
import { conditionSchema, referencesOfCondition } from '../services/workflow/v2/conditions.js';
import {
  LOOP_ROOTS,
  REPEAT_ROOTS,
  isRefObject,
  parseReference
} from '../services/workflow/v2/references.js';
import { STEP_KINDS } from '../services/workflow/v2/steps/index.js';

/** A step id or an input name: usable as a reference segment. */
const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** The most steps a workflow may hold. */
export const MAX_STEPS = 100;

/** The most items a For each may take, and the most it may run at once. */
export const MAX_FOR_EACH_ITEMS = 1000;
export const MAX_FOR_EACH_PARALLEL = 8;

/** The most check rounds (a revise and a new grading) a Check may ask for. */
export const MAX_CHECK_ROUNDS = 2;

const nameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(NAME_PATTERN, 'Use letters, digits, "_" and "-", starting with a letter or "_"');

const localizedTextSchema = z.union([
  z.string().min(1).max(500),
  z.record(z.string().regex(/^[a-z]{2}(?:-[A-Z]{2})?$/), z.string().min(1).max(500))
]);

/** A field that holds only a reference, written as a plain string. */
const referenceSchema = z
  .string()
  .refine(
    text => parseReference(text) !== null,
    'Not a reference (e.g. steps.find.output.documents)'
  );

const scalarSchema = z.union([z.string().max(10000), z.number().finite(), z.boolean(), z.null()]);

/** A field that takes a reference `{ ref }` or a fixed value. */
const valueSchema = z.union([
  z.object({ ref: referenceSchema }).strict(),
  scalarSchema,
  z.array(z.union([z.object({ ref: referenceSchema }).strict(), scalarSchema])).max(100)
]);

/** Named values a prompt or a template sees. */
const variablesSchema = z.record(nameSchema, valueSchema);

/** A JSON schema for structured model output; checked further when the step runs. */
const jsonSchemaSchema = z.record(z.string(), z.unknown());

const modelSchema = z.string().min(1).max(200);

const limitsSchema = z
  .object({
    /** The most tokens a model answer of the step may have. */
    maxTokens: z.number().int().min(1).max(1000000).optional(),
    /** How long the step may run, in seconds. */
    timeoutSeconds: z.number().int().min(1).max(86400).optional()
  })
  .strict();

const progressSchema = z.union([
  z.string().min(1).max(500),
  z.object({ message: z.string().min(1).max(500), when: conditionSchema.optional() }).strict()
]);

const onItemErrorSchema = z.enum(['fail', 'skip']);
const retriesSchema = z.number().int().min(0).max(3);

/** Fields every step has. */
const common = {
  id: nameSchema,
  title: localizedTextSchema.optional(),
  description: localizedTextSchema.optional(),
  /** The For each whose body this step belongs to. */
  parent: nameSchema.optional(),
  /** Steps that must be done first, besides the ones this step reads. */
  after: z.array(nameSchema).max(MAX_STEPS).optional(),
  progress: progressSchema.optional(),
  limits: limitsSchema.optional()
};

/** Fields every step that calls a model has. */
const modelFields = {
  model: modelSchema.optional()
};

const startInputSchema = z
  .object({
    /**
     * `search`: an iFinder search the person picks (query, filters, profile), for Find documents.
     * `project`: one of the person's projects, for Find documents to search in.
     * `data`: a structured value (JSON), such as the payload of a webhook.
     */
    type: z.enum([
      'text',
      'number',
      'boolean',
      'select',
      'files',
      'lines',
      'search',
      'project',
      'data'
    ]),
    label: localizedTextSchema.optional(),
    description: localizedTextSchema.optional(),
    required: z.boolean().optional(),
    /** Also applies to an empty value. */
    default: z
      .union([
        scalarSchema,
        z.array(z.union([z.string().max(10000), z.number().finite()])).max(100)
      ])
      .optional(),
    /** The choices of a `select`. */
    options: z
      .array(z.union([z.string().min(1).max(200), z.number().finite()]))
      .min(1)
      .max(100)
      .optional(),
    /** An example of a `data` input, as JSON: the editor offers its fields. */
    example: z.string().max(100000).optional(),
    /** File kinds a `files` input takes, such as `pdf`. */
    accept: z.array(z.string().min(1).max(20)).max(50).optional(),
    maxSizeMB: z.number().positive().max(1024).optional(),
    maxFiles: z.number().int().min(1).max(500).optional()
  })
  .strict()
  .refine(input => input.type !== 'select' || Array.isArray(input.options), {
    message: 'A select input needs options',
    path: ['options']
  })
  // The start dialog shows each option as text: `3` and `'3'` look the same
  // to the person choosing, and the dialog could not tell them apart.
  .refine(
    input =>
      !Array.isArray(input.options) ||
      new Set(input.options.map(option => String(option))).size === input.options.length,
    { message: 'The options of a select input must differ as text', path: ['options'] }
  );

const startStep = z
  .object({
    ...common,
    kind: z.literal('start'),
    inputs: z.record(nameSchema, startInputSchema).optional()
  })
  .strict();

const agentStep = z
  .object({
    ...common,
    ...modelFields,
    kind: z.literal('agent-step'),
    instructions: z.string().min(1).max(100000),
    system: z.string().min(1).max(100000).optional(),
    variables: variablesSchema.optional(),
    /** With it the step also returns `data` of this shape. */
    outputSchema: jsonSchemaSchema.optional(),
    /**
     * Integrations the step may use (`lookup`), one action of one (`ihub:ask_user`), and
     * `web-search` for the platform's web search.
     */
    tools: z.array(z.string().min(1).max(200)).max(100).optional(),
    /** Skills the step works with, active from its start (`translate-document`). */
    skills: z.array(z.string().min(1).max(64)).max(10).optional(),
    /** Run as a sub-agent with a fresh context instead of a segment of the run. */
    freshContext: z.boolean().optional()
  })
  .strict();

/** The most characters of a document's text Find documents loads, unless the step says. */
export const DEFAULT_FULL_CHARS = 50_000;

/** The most `maxChars` of Find documents: a step hands its model no more text at once. */
export const MAX_FULL_CHARS = 400_000;

/**
 * The most text a step with `maxChars` may load: its `limit` times its
 * `maxChars`. The texts are kept with the run, so they must not grow without
 * end. It is what the defaults (500 documents, 50,000 characters) come to.
 */
export const MAX_FOUND_CHARS = 25_000_000;

const findDocumentsStep = z
  .object({
    ...common,
    ...modelFields,
    kind: z.literal('find-documents'),
    /** Where to search: `ifinder`, or `project` with `project`. */
    source: z.string().min(1).max(100),
    /** The project a `project` source searches: usually a Start input of type `project`. */
    project: valueSchema.optional(),
    profile: valueSchema.optional(),
    /**
     * An iFinder search to run in, usually a Start input of type `search`: its query runs
     * first, and every query runs inside its profile and filters.
     */
    search: valueSchema.optional(),
    /** Concatenated and de-duplicated, in this order. At least one, unless `search` is set. */
    queries: z.array(valueSchema).max(50).optional(),
    filters: valueSchema.optional(),
    limit: z.number().int().min(1).max(10000).optional(),
    perQueryLimit: z.union([z.number().int().min(1).max(10000), z.literal('none')]).optional(),
    /** `on-demand`: the text is loaded when a step reads it, and not kept with the run. */
    content: z.enum(['none', 'snippet', 'full', 'on-demand']).optional(),
    /** With the whole text (`full`, `on-demand`): where each document's text is cut. */
    maxChars: z.number().int().min(1).max(MAX_FULL_CHARS).optional(),
    refine: z
      .object({
        maxRounds: z.number().int().min(1).max(5),
        /** The prompt of the judge that decides whether another round helps. */
        judge: z.string().min(1).max(100000)
      })
      .strict()
      .optional()
  })
  .strict()
  .refine(step => step.maxChars === undefined || ['full', 'on-demand'].includes(step.content), {
    message: 'maxChars needs the whole text (content: full or on-demand)',
    path: ['maxChars']
  })
  .refine(
    step =>
      step.content !== 'full' || (step.maxChars ?? 0) * (step.limit ?? 500) <= MAX_FOUND_CHARS,
    {
      message: `limit (500 unless set) times maxChars may be at most ${MAX_FOUND_CHARS} characters with content: full. Lower one of them, or use content: on-demand`,
      path: ['maxChars']
    }
  );

const extractStep = z
  .object({
    ...common,
    ...modelFields,
    kind: z.literal('extract'),
    /** A list of documents or one document. */
    documents: referenceSchema,
    /** The text to read, when it does not come with the documents. */
    content: referenceSchema.optional(),
    system: z.string().min(1).max(100000).optional(),
    instructions: z.string().min(1).max(100000),
    variables: variablesSchema.optional(),
    schema: jsonSchemaSchema,
    /** Where the quotes sit in a record, such as `quotes[].text`. */
    quotes: z.string().min(1).max(200).optional(),
    maxChars: z.number().int().min(1).max(10000000).optional(),
    limit: z.number().int().min(1).max(MAX_FOR_EACH_ITEMS).optional(),
    onItemError: onItemErrorSchema.optional(),
    onInvalidOutput: z.enum(['record', 'fail']).optional(),
    retries: retriesSchema.optional()
  })
  .strict();

const forEachStep = z
  .object({
    ...common,
    kind: z.literal('for-each'),
    items: referenceSchema,
    limit: z.number().int().min(1).max(MAX_FOR_EACH_ITEMS).optional(),
    parallel: z.number().int().min(1).max(MAX_FOR_EACH_PARALLEL).optional(),
    onItemError: onItemErrorSchema.optional(),
    retries: retriesSchema.optional(),
    /** A body step's output to gather from every item, flattened one level. */
    collect: referenceSchema.optional(),
    /** Repeat mode: run the body again, round by round, until the condition holds. */
    repeat: z
      .object({
        maxRounds: z.number().int().min(1).max(20),
        until: conditionSchema
      })
      .strict()
      .optional()
  })
  .strict();

const checkStep = z
  .object({
    ...common,
    ...modelFields,
    kind: z.literal('check'),
    /** What to grade. */
    target: referenceSchema,
    criteria: z
      .array(
        z.union([
          z.string().min(1).max(2000),
          z.object({ id: nameSchema, text: z.string().min(1).max(2000) }).strict()
        ])
      )
      .min(1)
      .max(30)
      .superRefine((criteria, ctx) => {
        // A criterion without an id is c1, c2, … by its place; every id once.
        const seen = new Set();
        criteria.forEach((entry, index) => {
          const id = typeof entry === 'string' ? `c${index + 1}` : entry.id;
          if (seen.has(id)) {
            ctx.addIssue({
              code: 'custom',
              path: [index],
              message: `The criterion id "${id}" is used twice (a criterion without an id is c${index + 1})`
            });
          }
          seen.add(id);
        });
      }),
    instructions: z.string().min(1).max(100000).optional(),
    /** How often the step that produced the target revises after a failed grading. */
    rounds: z.number().int().min(0).max(MAX_CHECK_ROUNDS).optional()
  })
  .strict();

const askPersonStep = z
  .object({
    ...common,
    kind: z.literal('ask-person'),
    question: z.string().min(1).max(10000),
    /**
     * Who answers: the groups whose members may answer. Without it the person
     * the run runs for answers. With it, the question waits in the approvals
     * queue of those groups, and the run's own person answers only as one of
     * them. Admin workflows only: a personal workflow cannot ask a group.
     */
    approvers: z.array(z.string().trim().min(1).max(200)).min(1).max(20).optional(),
    variables: variablesSchema.optional(),
    /** `review`: the person approves the `draft`, after changing it if they want, or rejects it. */
    answer: z.enum(['text', 'choice', 'confirm', 'review']).optional(),
    /** The text to approve: a template that sees the `variables`, as the question does. */
    draft: z.string().min(1).max(200000).optional(),
    options: z
      .array(
        z
          .object({
            value: z.string().min(1).max(200),
            label: localizedTextSchema,
            // The person confirms this choice before it is sent: it cannot be
            // undone, such as a mail to every customer. No one-click answer.
            confirm: z.boolean().optional()
          })
          .strict()
      )
      .min(1)
      .max(20)
      .optional()
  })
  .strict()
  .refine(step => step.answer !== 'choice' || Array.isArray(step.options), {
    message: 'A choice needs options',
    path: ['options']
  })
  .refine(step => (step.answer === 'review') === (step.draft !== undefined), {
    message: 'A text to approve needs a draft, and only it has one',
    path: ['draft']
  });

const branchStep = z
  .object({
    ...common,
    kind: z.literal('branch'),
    when: conditionSchema,
    /**
     * The steps that run when the condition holds. Not `then`: an object
     * with a `then` key reads like a promise.
     */
    ifTrue: z.array(nameSchema).min(1).max(MAX_STEPS),
    /** The steps that run when it does not. */
    ifFalse: z.array(nameSchema).max(MAX_STEPS).optional()
  })
  .strict();

const actionStep = z
  .object({
    ...common,
    kind: z.literal('action'),
    /** An action of an installed integration, or a built-in such as `memory.read-section`. */
    action: z.string().min(1).max(200),
    with: variablesSchema.optional(),
    onError: z.enum(['fail', 'empty']).optional()
  })
  .strict();

const writeResultStep = z
  .object({
    ...common,
    kind: z.literal('write-result'),
    /** The file name of the result. */
    name: z.string().min(1).max(200),
    template: z.string().min(1).max(200000),
    /** What the template sees, and nothing else: each a reference. */
    variables: z.record(nameSchema, referenceSchema).optional(),
    format: z.enum(['markdown', 'text', 'json']).optional()
  })
  .strict();

/** One step of a version 2 workflow. */
export const stepSchemaV2 = z.discriminatedUnion('kind', [
  startStep,
  agentStep,
  findDocumentsStep,
  extractStep,
  forEachStep,
  checkStep,
  askPersonStep,
  branchStep,
  actionStep,
  writeResultStep
]);

/** The kinds the union accepts: the registry's, and only those. */
export const SCHEMA_STEP_KINDS = Object.freeze([...STEP_KINDS]);

/** The named results of a workflow: each bound to a step output. */
export const resultsSchemaV2 = z.record(nameSchema, referenceSchema);

/** How far from the origin the flow editor may place a step, in canvas units. */
const LAYOUT_LIMIT = 100_000;

/**
 * Where the flow editor draws each step: `{ <stepId>: { x, y } }`. Read by the
 * editor only; the engine, the plan and the run's definition leave it out.
 */
export const layoutSchemaV2 = z
  .record(
    nameSchema,
    z
      .object({
        x: z.number().finite().min(-LAYOUT_LIMIT).max(LAYOUT_LIMIT),
        y: z.number().finite().min(-LAYOUT_LIMIT).max(LAYOUT_LIMIT)
      })
      .strict()
  )
  .refine(layout => Object.keys(layout).length <= MAX_STEPS, {
    message: `A layout places at most ${MAX_STEPS} steps`
  });

/** The fields of a step that hold a plain reference. */
const REFERENCE_FIELDS = ['documents', 'content', 'items', 'collect', 'target'];

/** Every reference a value holds: `{ ref }` objects, also inside lists and records. */
function refsInValue(value) {
  if (isRefObject(value)) return [value.ref];
  if (Array.isArray(value)) return value.flatMap(refsInValue);
  if (value && typeof value === 'object') return Object.values(value).flatMap(refsInValue);
  return [];
}

/**
 * Every reference a step reads, with where it sits.
 *
 * @param {Object} step - A step that passed {@link stepSchemaV2}.
 * @returns {Array<{ref: string, path: Array<string|number>}>}
 */
export function referencesOfStep(step) {
  const found = [];
  const add = (refs, path) => refs.forEach(ref => found.push({ ref, path }));
  for (const field of REFERENCE_FIELDS) {
    // `content` of Find documents is a choice (`none`, `snippet`, `full`), not a reference.
    if (field === 'content' && step.kind !== 'extract') continue;
    if (typeof step[field] === 'string') add([step[field]], [field]);
  }
  for (const field of ['variables', 'with']) {
    if (step[field] && typeof step[field] === 'object') {
      for (const [name, value] of Object.entries(step[field])) {
        // Write result binds each variable to a plain reference; elsewhere a
        // string is a fixed value and a reference is `{ ref }`.
        const refs =
          step.kind === 'write-result' && typeof value === 'string' ? [value] : refsInValue(value);
        add(refs, [field, name]);
      }
    }
  }
  for (const field of ['profile', 'search', 'filters', 'project']) {
    if (step[field] !== undefined) add(refsInValue(step[field]), [field]);
  }
  if (Array.isArray(step.queries)) {
    step.queries.forEach((query, index) => add(refsInValue(query), ['queries', index]));
  }
  if (step.when) add(referencesOfCondition(step.when), ['when']);
  if (step.repeat?.until) add(referencesOfCondition(step.repeat.until), ['repeat', 'until']);
  if (step.progress && typeof step.progress === 'object' && step.progress.when) {
    add(referencesOfCondition(step.progress.when), ['progress', 'when']);
  }
  return found;
}

/**
 * The steps a step depends on: those it reads, its `after` list, and the
 * Branch whose arm it is in.
 *
 * @param {Object} step
 * @param {Map<string, string>} branchOf - Step id to the id of the Branch that routes to it.
 * @returns {Set<string>}
 */
export function dependenciesOfStep(step, branchOf = new Map()) {
  const deps = new Set(step.after || []);
  for (const { ref } of referencesOfStep(step)) {
    const parsed = parseReference(ref);
    if (parsed?.root === 'steps') deps.add(parsed.name);
  }
  if (branchOf.has(step.id)) deps.add(branchOf.get(step.id));
  deps.delete(step.id);
  return deps;
}

/**
 * The rules that span the whole step list, as Zod issues: ids, the Start
 * step, the For each bodies, the Branch arms, what each reference may name,
 * the results and cycles.
 *
 * @param {{steps: Object[], results?: Object}} workflow
 * @param {import('zod').RefinementCtx} ctx
 */
export function checkStepGraph(workflow, ctx) {
  const steps = workflow.steps;
  const issue = (path, message) => ctx.addIssue({ code: 'custom', path, message });
  const byId = new Map();
  steps.forEach((step, index) => {
    if (byId.has(step.id)) issue(['steps', index, 'id'], `Step id "${step.id}" is used twice`);
    else byId.set(step.id, { step, index });
  });

  const starts = steps.filter(step => step.kind === 'start');
  if (starts.length !== 1) issue(['steps'], 'A workflow has exactly one Start step');
  const inputs = new Set(Object.keys(starts[0]?.inputs || {}));

  // Branch arms: each step is routed by at most one Branch.
  const branchOf = new Map();
  steps.forEach((step, index) => {
    if (step.kind !== 'branch') return;
    for (const arm of ['ifTrue', 'ifFalse']) {
      (step[arm] || []).forEach((target, at) => {
        const entry = byId.get(target);
        const path = ['steps', index, arm, at];
        if (!entry) return issue(path, `Branch names a step that does not exist: "${target}"`);
        if (target === step.id || entry.step.kind === 'start') {
          return issue(path, `A Branch cannot route to "${target}"`);
        }
        if ((entry.step.parent || null) !== (step.parent || null)) {
          return issue(path, `A Branch routes only to steps in the same For each body`);
        }
        if (branchOf.has(target)) {
          return issue(path, `Step "${target}" is in the arm of more than one Branch`);
        }
        branchOf.set(target, step.id);
      });
    }
  });

  steps.forEach((step, index) => {
    const at = field => ['steps', index, ...field];
    const loop = step.parent ? byId.get(step.parent)?.step : null;

    if (step.parent !== undefined) {
      if (loop?.kind !== 'for-each') {
        issue(at(['parent']), `"parent" names no For each: "${step.parent}"`);
      } else if (loop.parent !== undefined) {
        issue(at(['parent']), 'A For each cannot sit inside another For each');
      }
      if (step.kind === 'start' || step.kind === 'for-each') {
        issue(at(['parent']), `A ${step.kind} step cannot sit inside a For each`);
      }
    }

    for (const target of step.after || []) {
      if (!byId.has(target))
        issue(at(['after']), `"after" names a step that does not exist: "${target}"`);
      else if (target === step.id) issue(at(['after']), 'A step cannot wait for itself');
      else if (
        byId.get(target).step.parent !== undefined &&
        byId.get(target).step.parent !== step.parent
      ) {
        // A body step runs once per item: only a step of the same body can wait for it.
        issue(at(['after']), `"${target}" is inside a For each; wait for the For each instead`);
      }
    }

    if (step.kind === 'find-documents' && step.source === 'project' && step.project === undefined) {
      issue(at(['project']), 'Find documents in a project needs the project to search');
    }
    // A project searched without a query gives every document of it.
    if (
      step.kind === 'find-documents' &&
      step.source !== 'project' &&
      step.search === undefined &&
      !(Array.isArray(step.queries) && step.queries.length > 0)
    ) {
      issue(at(['queries']), 'Find documents needs a search to run in or at least one query');
    }

    for (const { ref, path } of referencesOfStep(step)) {
      const parsed = parseReference(ref);
      const where = at(path);
      if (!parsed) {
        issue(where, `Not a reference: "${ref}"`);
        continue;
      }
      if (parsed.root === 'input') {
        if (!inputs.has(parsed.name)) issue(where, `The Start step has no input "${parsed.name}"`);
        continue;
      }
      // The chat the run started from: empty lists outside a chat.
      if (parsed.root === 'chat') continue;
      if (LOOP_ROOTS.includes(parsed.root) || REPEAT_ROOTS.includes(parsed.root)) {
        // A For each's own options read its body's scope only through `collect`
        // and `repeat.until`; every other loop value needs a body step.
        const ownLoop =
          step.kind === 'for-each' && (path[0] === 'collect' || path[0] === 'repeat') ? step : loop;
        if (ownLoop?.kind !== 'for-each') {
          issue(where, `"${ref}" exists only inside a For each`);
        } else if (REPEAT_ROOTS.includes(parsed.root) && !ownLoop.repeat) {
          issue(where, `"${ref}" exists only inside a For each in repeat mode`);
        }
        if (parsed.root === 'previous') {
          const target = byId.get(parsed.name)?.step;
          if (!target || target.parent !== ownLoop?.id) {
            issue(where, `"previous" reads only steps of the same For each body`);
          }
        }
        continue;
      }
      // steps.<id>.output...
      const target = byId.get(parsed.name)?.step;
      if (!target) {
        issue(where, `No step "${parsed.name}"`);
        continue;
      }
      if (target.id === step.id) {
        issue(where, 'A step cannot read its own output');
        continue;
      }
      if (target.parent !== undefined) {
        // A For each reads its own body in `collect` and in `repeat.until`
        // (after each round, for each item).
        const readsOwnBody =
          step.kind === 'for-each' &&
          target.parent === step.id &&
          (path[0] === 'collect' || path[0] === 'repeat');
        const sameBody = step.parent === target.parent;
        if (!readsOwnBody && !sameBody) {
          issue(where, `"${ref}" is inside a For each; read the For each's output instead`);
        }
      }
    }
  });

  for (const [name, ref] of Object.entries(workflow.results || {})) {
    const parsed = parseReference(ref);
    const target = parsed?.root === 'steps' ? byId.get(parsed.name)?.step : null;
    if (!target) issue(['results', name], `A result reads a step output: "${ref}" does not`);
    else if (target.parent !== undefined) {
      issue(['results', name], `"${ref}" is inside a For each; read the For each's output instead`);
    }
  }

  // The order follows from the dependencies: they must not go round in a circle.
  const deps = new Map(
    steps.map(step => [step.id, [...dependenciesOfStep(step, branchOf)].filter(id => byId.has(id))])
  );
  // A For each ends after the steps of its body: a body step that waits for
  // its own For each, directly or through other steps, is a circle too.
  for (const step of steps) {
    if (step.parent !== undefined && deps.has(step.parent)) deps.get(step.parent).push(step.id);
  }
  const state = new Map();
  const visit = id => {
    if (state.get(id) === 'done') return false;
    if (state.get(id) === 'active') return true;
    state.set(id, 'active');
    for (const dep of deps.get(id) || []) {
      if (visit(dep)) return true;
    }
    state.set(id, 'done');
    return false;
  };
  for (const id of deps.keys()) {
    if (visit(id)) {
      issue(['steps'], `The steps depend on each other in a circle (at "${id}")`);
      break;
    }
  }
}
