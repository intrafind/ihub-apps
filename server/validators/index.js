// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { z } from 'zod';
import { mcpAppContextSchema } from '../services/mcp/mcpAppContext.js';
import { CHAT_ON_BUSY_MODES } from '../../shared/runEvents.js';
import { MAX_GOAL_DONE_WHEN_CHARS } from '../../shared/goalRuns.js';
export { zSafeId } from './common.js';

export {
  auditEntrySchema,
  validateAuditEntry,
  auditActions,
  auditResults,
  auditSources
} from './auditEntrySchema.js';

export const startSessionSchema = {
  body: z.object({
    sessionId: z.string().min(1),
    type: z.string().optional(),
    metadata: z.record(z.any()).optional()
  })
};

// Optional fields are nullish: a client may send `null` for a value it does not
// have. The iFinder conversation and message id are not part of the body — the
// server resolves them from `chatId` and `runId`.
export const feedbackSchema = {
  body: z
    .object({
      messageId: z.string().min(1),
      appId: z.string().min(1),
      chatId: z.string().min(1),
      messageContent: z.string().nullish(),
      rating: z
        .number()
        .min(0.5, 'Rating must be at least 0.5')
        .max(5, 'Rating must be at most 5')
        .refine(val => val % 0.5 === 0, {
          message: 'Rating must be in 0.5 increments (0.5, 1.0, 1.5, ..., 5.0)'
        }),
      feedback: z.string().nullish(),
      modelId: z.string().nullish(),
      /** Run the rated message belongs to — records a `human/event` on its ledger. */
      runId: z.string().nullish(),
      /**
       * How the user rated: thumbs (up = 5, down = 1) or stars. Only changes the
       * rating an iAssistant answer reaches iFinder with (thumbs: ±100).
       */
      scale: z.enum(['thumbs', 'stars']).nullish()
    })
    .superRefine((body, ctx) => {
      // Thumbs are up (5) or down (1); nothing in between.
      if (body.scale === 'thumbs' && body.rating !== 1 && body.rating !== 5) {
        ctx.addIssue({
          code: 'custom',
          path: ['rating'],
          message: 'A thumbs rating is 1 (down) or 5 (up)'
        });
      }
    })
};

export const magicPromptSchema = {
  // The instruction is resolved on the server from the app's configuration.
  body: z.object({
    input: z.string().min(1),
    modelId: z.string().optional(),
    appId: z.string().optional()
  })
};

export const chatTestSchema = {
  params: z.object({ modelId: z.string().min(1) })
};

export const chatConnectSchema = {
  params: z.object({
    appId: z.string().min(1),
    chatId: z.string().min(1)
  }),
  // Re-attach to a running turn: the run, and the last ledger seq the client
  // replayed of it (`services/chat/chatResume.js`).
  query: z.object({
    resumeRun: z.string().max(200).optional(),
    afterLedgerSeq: z.coerce.number().int().nonnegative().optional()
  })
};

export const chatPostSchema = {
  params: z.object({
    appId: z.string().min(1),
    chatId: z.string().min(1)
  }),
  body: z.object({
    messages: z.array(z.any()),
    modelId: z.string().optional(),
    style: z.string().optional(),
    outputFormat: z.string().optional(),
    language: z.string().optional(),
    bypassAppPrompts: z.any().optional(),
    thinkingEnabled: z.boolean().optional(),
    thinkingLevel: z
      .enum([
        'minimal',
        'low',
        'medium',
        'high',
        'xhigh',
        'MINIMAL',
        'LOW',
        'MEDIUM',
        'HIGH',
        'XHIGH'
      ])
      .optional(),
    thinkingThoughts: z.boolean().optional(),
    enabledTools: z.array(z.string()).optional(),
    websearchEnabled: z.boolean().optional(),
    subAgentsEnabled: z.boolean().optional(),
    imageAspectRatio: z.string().optional(),
    imageQuality: z.string().optional(),
    requestedSkills: z.array(z.string().max(64)).max(10).optional(),
    documentIds: z.array(z.string()).optional(),
    /**
     * MCP Apps: the latest `ui/update-model-context` of each open view, handed
     * to the model with this turn only (see services/mcp/mcpAppContext.js).
     */
    mcpAppContext: mcpAppContextSchema.optional(),
    /**
     * Stored message id to fork the persisted history from (inclusive) — an
     * edit or a regenerate. Ignored unless the chat is persisted.
     */
    replaceFromMessageId: z.string().optional(),
    /**
     * The turn is incognito: never written to the chat store. Client-asserted
     * and therefore advisory — it can only ever turn persistence off.
     */
    ephemeral: z.boolean().optional(),
    /**
     * The viewer's "Include chat history in requests" setting, off. Every
     * non-persisted surface says this by posting a one-element array; a
     * persisted chat posts one message whatever the setting, so it has to say
     * so out loud or the server would prepend the stored transcript anyway.
     * Like the app-level flag it can only ever remove history, never add it.
     */
    sendChatHistory: z.boolean().optional(),
    /**
     * The message was spoken in voice mode and the answer will be read aloud:
     * the server adds the voice style instruction, a low thinking level and
     * marks the stored message (services/chat/voiceMode.js). Ignored unless
     * voice mode is enabled on the platform.
     */
    voiceMode: z.boolean().optional(),
    /**
     * Projects (#1036): the chat's container project, or null to run it in
     * none, and the projects attached from the picker for this turn. Checked
     * against the caller's access in the route (`resolveChatProjects`).
     */
    projectId: z.string().max(200).nullable().optional(),
    projects: z.array(z.string().max(200)).max(20).optional(),
    /**
     * Admin → Projects → Test (#3309): run the turn with this admin project as
     * the only one in scope, as a temporary chat. Content admins only; checked
     * in the route (`resolveProjectTestScope`).
     */
    testProjectId: z.string().min(1).max(200).optional(),
    /**
     * The scope picked per integration for this chat (#3050), e.g.
     * `{ ifinder: 'contracts' }`. Checked against what each integration
     * offers the user in the route (`resolveChatScopes`).
     */
    integrationScopes: z.record(z.string().max(64), z.string().max(256)).optional(),
    /**
     * The search attached per integration, which its tools search inside:
     * `{ ifinder: { name, query, searchProfile, filters } }`. `{}` removes the
     * chat's. Its shape is the integration's to check (`resolveChatSearches`).
     */
    integrationSearches: z.record(z.string().max(64), z.record(z.string(), z.unknown())).optional(),
    /**
     * The client draws tool approval cards (#2945) and answers them with the
     * next message's `approvalResponse`. A client that does not say so (an
     * integration, an embed without the card) is treated as headless: a call
     * that needs approval is refused with `APPROVAL_REQUIRED_NO_USER`
     * instead of pausing a turn nobody can resume.
     */
    toolApprovalCapable: z.boolean().optional(),
    /**
     * The answer to a content guardrail's warning or overridable refusal
     * (#4432): the confirmation the server gave with `GUARDRAIL_WARNING` or
     * `GUARDRAIL_BLOCKED`, sent back with the same message ("Send anyway"),
     * and the person's reason when the guardrail asks for one.
     */
    guardrailConfirmation: z
      .object({
        token: z.string().min(1).max(2048),
        reason: z.string().max(500).optional()
      })
      .strict()
      .optional(),
    /**
     * An accepted failover offer (#4516): the model that was busy or down.
     * The turn then runs on `modelId` only if that model may still take over
     * from this one; otherwise it is refused, never sent to another model.
     */
    failoverFrom: z.string().min(1).max(200).optional(),
    /** With `failoverFrom`: later failovers of this chat switch on their own. */
    failoverAlways: z.boolean().optional(),
    // Enforce mode of model routing: the way out of a model that is not cleared
    // for the chat (an expert sends anyway, soft rules set aside, confirmed), or
    // `review`: nothing is sent, an admin is asked to approve the model for the chat.
    clearanceOverride: z
      .object({
        kind: z.enum(['expert', 'dismiss', 'confirm', 'review']),
        reason: z.string().trim().max(500).optional(),
        // The chat's level the way out was given for: a kept "Send anyway"
        // does not cover a later message at a higher level.
        level: z.string().min(1).max(64).optional()
      })
      .strict()
      .optional()
  })
};

/**
 * `POST /api/chats/{chatId}/messages` (#3777): one new message for a chat,
 * with the setup of the turn. The fields are those of the app chat POST
 * (`chatPostSchema`), with `message` for the one new message instead of a list,
 * the app in the body, and the client's time zone.
 */
export const chatMessageSchema = {
  params: z.object({
    chatId: z.string().min(1).max(200)
  }),
  body: chatPostSchema.body.omit({ messages: true }).extend({
    appId: z.string().min(1).max(200),
    message: z.object({}).passthrough(),
    /** The sender's IANA time zone, for the tools and the scheduling note of the prompt. */
    clientTimezone: z.string().min(1).max(64).optional(),
    /**
     * What to do when the chat has a run: hand the message to the running answer
     * (`steer`), send it once the answer ended (`queue`), or stop the answer and
     * answer this message instead (`supersede`). Without it a busy chat answers 409
     * `CHAT_BUSY`.
     */
    onBusy: z.enum(CHAT_ON_BUSY_MODES).optional(),
    /**
     * Work until done (feature `goalRuns`, agent chats only): the message is the
     * goal, `doneWhen` says when it is met. After each turn a check decides
     * whether the agent goes on (`services/agents/goalCheck.js`).
     */
    goal: z
      .object({ doneWhen: z.string().trim().max(MAX_GOAL_DONE_WHEN_CHARS).optional() })
      .strict()
      .optional()
  })
};
