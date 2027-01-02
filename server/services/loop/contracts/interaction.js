// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Interaction contract — every human touchpoint as one typed model
 * (concept §5.5). Generalizes the workflow `human` node checkpoint
 * ({id, nodeId, type, message, options, inputSchema, showData, displayData,
 * timeout, expiresAt}) and the chat `ask_user` clarification
 * ({questionId, toolCallId, question, inputType, options, allowSkip,
 * allowOther, placeholder, validation, context}).
 *
 * @module services/loop/contracts/interaction
 */
import { z } from 'zod';
import {
  INTERACTION_KINDS,
  INTERACTION_ORIGINS,
  INTERACTION_STATUSES,
  HUMAN_EVENT_KINDS,
  LEDGER_IDENTITY_MODES,
  STEER_MODES
} from '../../../../shared/runEvents.js';

const ts = z.string().datetime({ offset: true });

export const interactionKindSchema = z.enum(INTERACTION_KINDS);
export const interactionOriginSchema = z.enum(INTERACTION_ORIGINS);
export const interactionStatusSchema = z.enum(INTERACTION_STATUSES);
export const humanEventKindSchema = z.enum(HUMAN_EVENT_KINDS);

/** Selectable option, for an Ask a person step and for ask_user. */
export const interactionOptionSchema = z.object({
  value: z.string(),
  label: z.string(),
  description: z.string().optional(),
  /** Visual hint used by HumanCheckpoint ('primary' | 'danger' | 'secondary' …). */
  style: z.string().optional(),
  /** The person confirms this choice before it is sent (an Ask a person option the author marked). */
  confirm: z.boolean().optional()
});

/** Input widget types (client vocabulary; ask_user's server names are mapped onto these). */
export const interactionInputTypeSchema = z.enum([
  'text',
  'single_select',
  'multi_select',
  'confirm',
  'number',
  'date',
  'date_range',
  'file',
  'form',
  // A text to approve or reject, changed first if the person wants (`prompt.draft`).
  'review'
]);

export const interactionValidationSchema = z.object({
  pattern: z.string().max(200).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  message: z.string().max(200).optional()
});

/** What is shown to the human. */
export const interactionPromptSchema = z.object({
  message: z.string(),
  title: z.string().optional(),
  inputType: interactionInputTypeSchema.prefault('text'),
  options: z.array(interactionOptionSchema).optional(),
  /** JSON schema for structured answers (human node `inputSchema`). */
  inputSchema: z.record(z.any()).nullable().optional(),
  /** Variable paths to display (human node `showData`). */
  showData: z.array(z.string()).nullable().optional(),
  /** Resolved values for `showData`, or an arbitrary payload for `review`. */
  displayData: z.record(z.any()).optional(),
  /** The text to approve (`inputType: 'review'`); the answer holds it as `data.text`. */
  draft: z.string().optional(),
  allowSkip: z.boolean().prefault(false),
  allowOther: z.boolean().prefault(false),
  placeholder: z.string().max(200).optional(),
  validation: interactionValidationSchema.optional(),
  /** Short context the model supplied with the question. */
  context: z.string().max(500).optional()
});

/** Behavior with no human attached / on expiry. */
export const interactionPolicySchema = z.object({
  approverGroups: z.array(z.string()).optional(),
  expiresAt: ts.nullable().optional(),
  timeoutMs: z.number().int().positive().nullable().optional(),
  /** 'fail' | 'deny' | 'branch:<value>' */
  onTimeout: z
    .string()
    .regex(/^(fail|deny|branch:.+)$/)
    .prefault('fail'),
  /** 'park' | 'deny' | 'default:<value>' */
  fallback: z
    .string()
    .regex(/^(park|deny|default:.+)$/)
    .prefault('park'),
  /** Optional escalation channels for parked interactions. */
  notify: z.array(z.enum(['email', 'teams', 'webhook'])).optional()
});

export const interactionAnswerSchema = z.object({
  /** Primary answer: the chosen option value, free text, or a decision keyword. */
  value: z.any(),
  /** Structured payload (form data, edited tool args, reviewer comments). */
  data: z.record(z.any()).optional(),
  /** Decision for approvals: approve | edit | reject | respond. */
  decision: z.enum(['approve', 'edit', 'reject', 'respond']).optional(),
  reason: z.string().optional(),
  skipped: z.boolean().optional(),
  by: z.string(),
  /**
   * Who answered and on what authority, so an approval is documented (#2945):
   * their id in the run's identity mode, their display name (not in the
   * pseudonymized mode), whether an approver group, admin rights or owning
   * the run let them answer, and the approver groups that matched. Never the
   * identity a resumed run acts as.
   */
  approver: z
    .object({
      id: z.string(),
      name: z.string().optional(),
      via: z.enum(['approverGroups', 'admin', 'owner']),
      groups: z.array(z.string()).prefault([])
    })
    .optional(),
  at: ts,
  channel: z.enum(['chat', 'run_page', 'queue', 'api', 'system', 'headless']).prefault('api')
});

/** Where the interaction originated (for routing the answer back). */
export const interactionSourceSchema = z.object({
  toolCallId: z.string().optional(),
  toolId: z.string().optional(),
  nodeId: z.string().optional(),
  nodeName: z.string().optional(),
  executionId: z.string().optional(),
  chatId: z.string().optional(),
  appId: z.string().optional(),
  profileId: z.string().optional(),
  /** Legacy checkpoint id for the workflow `human` node bridge. */
  checkpointId: z.string().optional(),
  /**
   * The step of a new-engine workflow that asks (Ask a person,
   * `services/workflow/v2/questions.js`): the step, and inside a For each the
   * loop, the item (from 0) and the round. Answered through the one answer
   * endpoint; the answer continues the execution. Never a legacy checkpoint.
   */
  workflowStep: z
    .object({
      stepId: z.string().max(64),
      loopId: z.string().max(64).optional(),
      index: z.number().int().min(0).optional(),
      round: z.number().int().min(1).optional(),
      /** The defaults an action's approval showed for inputs the step left out. */
      filled: z.record(z.string(), z.unknown()).optional(),
      /** Where an Agent step stood when a call of it needed approval (`stepState.js#keepPause`). */
      paused: z.string().max(64).optional()
    })
    .optional(),
  /**
   * A tool approval raised for an MCP App view's own `tools/call` (#2945): the
   * view's app and rendering tool, so only that view's host may answer it, and
   * the server runs the stored call when it is approved.
   */
  viewCall: z
    .object({
      appId: z.string().max(128),
      viewToolId: z.string().max(200),
      serverId: z.string().max(200),
      name: z.string().max(200)
    })
    .optional(),
  /**
   * A question an MCP server asked the chat user in the middle of a tool call
   * (MCP elicitation): the server it came from. The tool call waits for the
   * answer while the turn goes on streaming (`services/mcp/mcpElicitation.js`).
   */
  mcpElicitation: z
    .object({
      serverId: z.string().max(200),
      serverName: z.string().max(200).optional(),
      toolId: z.string().max(400).optional(),
      /** `url`: the server asks the person to open a page (`url`) and come back. */
      mode: z.enum(['form', 'url']).optional(),
      url: z.string().max(2048).optional()
    })
    .optional(),
  /** The scheduled task and run an approval of an unattended run belongs to. */
  scheduledTaskId: z.string().optional(),
  scheduledRunId: z.string().optional(),
  /** Owner of the run (its ledger principal id) and the identity mode it was recorded in. */
  principalId: z.string().optional(),
  identityMode: z.enum(LEDGER_IDENTITY_MODES).optional(),
  /**
   * The run is anonymous: whoever holds the run and interaction ids may read
   * the interaction; only the guest who owns the run's chat answers it
   * (`runAccess.authorizeInteraction`).
   */
  anonymous: z.boolean().optional(),
  /**
   * The chat the card is shown in when that is not the run's own chat: a
   * sub-agent asks in its parent's chat (`services/delegation/childInteractions.js`).
   * Answered on the runs endpoint by the chat's owner, never with the next message.
   */
  surfaceChatId: z.string().max(200).optional(),
  /**
   * Who asks, for a card a sub-agent raised: set by the server, never by a
   * model. `title` is the start of the task the parent wrote, `actsAs: 'user'`
   * says the sub-agent acts with the rights of the chat's user.
   */
  subAgent: z
    .object({
      runId: z.string().max(200),
      parentRunId: z.string().max(200),
      title: z.string().max(200),
      depth: z.number().int().positive(),
      actsAs: z.enum(['user']),
      appId: z.string().max(200).optional(),
      appName: z.string().max(200).optional(),
      /** None of its tools changes anything: the card says what it may do from this field. */
      readsOnly: z.literal(true).optional(),
      /** It has a tool that can change something in a connected system. */
      mayChange: z.literal(true).optional(),
      /** It read content from outside the organization before it asked. */
      readOutside: z.literal(true).optional()
    })
    .optional()
});

export const interactionSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  step: z.number().int().nonnegative().prefault(0),
  kind: interactionKindSchema,
  origin: interactionOriginSchema,
  prompt: interactionPromptSchema,
  policy: interactionPolicySchema.prefault({}),
  status: interactionStatusSchema.prefault('pending'),
  source: interactionSourceSchema.prefault({}),
  createdAt: ts,
  updatedAt: ts.optional(),
  answer: interactionAnswerSchema.optional(),
  /** Sequence number within the run (n-th interaction) — clarification caps key off it. */
  ordinal: z.number().int().positive().optional(),
  /** Set while a worker is answering the interaction (see InteractionService.answer). */
  claim: z.object({ pid: z.number().int(), at: ts }).optional()
});

/** Body of POST /api/runs/:runId/interactions/:id/answer */
export const interactionAnswerRequestSchema = z
  .object({
    value: z.any().optional(),
    data: z.record(z.any()).optional(),
    decision: z.enum(['approve', 'edit', 'reject', 'respond']).optional(),
    reason: z.string().max(2000).optional(),
    skipped: z.boolean().optional()
  })
  .refine(
    body =>
      body.skipped === true ||
      body.value !== undefined ||
      body.data !== undefined ||
      body.decision !== undefined ||
      body.reason !== undefined,
    { message: 'An answer needs a value, data, decision or reason — or skipped: true' }
  );

/** Body of POST /api/runs/:runId/human-events (`answer` goes through the answer endpoint). */
export const humanEventRequestSchema = z
  .object({
    kind: z.enum(['steer', 'stop', 'feedback']),
    message: z.string().max(4000).optional(),
    /** A `steer` only: read at the next step (`steer`, the default) or sent after the answer. */
    mode: z.enum(STEER_MODES).optional(),
    messageId: z.string().max(200).optional(),
    rating: z.union([z.number(), z.string().max(50)]).optional()
  })
  .superRefine((body, ctx) => {
    if (body.kind === 'steer' && !(typeof body.message === 'string' && body.message.trim())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['message'],
        message: 'A steer event needs a non-empty message'
      });
    }
    if (body.mode !== undefined && body.kind !== 'steer') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mode'],
        message: 'Only a steer event has a mode'
      });
    }
  });

/** A human→agent event delivered into a run (steer / stop / feedback). */
export const humanEventSchema = z.object({
  kind: humanEventKindSchema,
  runId: z.string().min(1),
  message: z.string().optional(),
  messageId: z.string().optional(),
  rating: z.union([z.number(), z.string()]).optional(),
  /** A `steer`: the id of the message, minted by the route. */
  steerId: z.string().optional(),
  /** A `steer`: read at the next step, or sent after the answer. */
  mode: z.enum(STEER_MODES).optional(),
  /** A `steer`: the person removed the message `steerId` before it was read. */
  removed: z.literal(true).optional(),
  by: z.string(),
  at: ts
});
