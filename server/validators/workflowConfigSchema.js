// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { z } from 'zod';
import {
  APP_ID_PATTERN,
  APP_ID_MAX_LENGTH,
  LANGUAGE_CODE_PATTERN
} from '../../shared/validationPatterns.js';
import { hasEndOutput } from '../../shared/workflowEndOutput.js';
import { reservedProjectInputNames } from '../../shared/workflowProjectInputs.js';
import { projectLinksSchema } from './projectSchema.js';
import {
  MAX_STEPS,
  SCHEMA_STEP_KINDS,
  checkStepGraph,
  layoutSchemaV2,
  resultsSchemaV2,
  stepSchemaV2
} from './workflowStepSchemaV2.js';
import {
  DEFAULT_WORKFLOW_DELEGATION_LEVEL,
  DELEGATION_LEVELS
} from '../../shared/delegationLevels.js';

/**
 * Workflow Configuration Schema
 *
 * Defines the validation schema for workflow definitions used in the
 * agentic workflow orchestration system. Workflows consist of nodes
 * connected by edges, forming a directed graph that represents the
 * execution flow of AI agents, tools, and decision points.
 *
 * @module workflowConfigSchema
 */

// ============================================================================
// Shared Schemas
// ============================================================================

/**
 * Localized string schema - matches client pattern for language codes
 * Allows specifying text in multiple languages (e.g., { "en": "Hello", "de": "Hallo" })
 */
const localizedStringSchema = z.record(
  z
    .string()
    .regex(LANGUAGE_CODE_PATTERN, 'Invalid language code format (e.g., "en", "de", "en-US")'),
  z.string().min(1, 'Localized string cannot be empty')
);

/**
 * Optional localized string schema - same as localizedStringSchema but values can be empty
 * Used for optional descriptive fields where empty strings are acceptable
 */
const optionalLocalizedStringSchema = z.record(
  z
    .string()
    .regex(LANGUAGE_CODE_PATTERN, 'Invalid language code format (e.g., "en", "de", "en-US")'),
  z.string()
);

/**
 * Semver pattern for version validation
 * Matches versions like 1.0.0, 2.1.3, 0.0.1-beta, 1.0.0-alpha.1
 */
const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

// ============================================================================
// Node Execution Configuration
// ============================================================================

/**
 * Node execution configuration schema
 * Defines timeout, retry behavior, and error handling for individual nodes
 */
const nodeExecutionSchema = z
  .object({
    /** Maximum execution time for this node in milliseconds */
    timeout: z.number().int().min(1000).max(300000).optional().prefault(30000),
    /** Number of retry attempts on failure (0 = no retries) */
    retries: z.number().int().min(0).max(5).optional().prefault(0),
    /** Delay between retry attempts in milliseconds */
    retryDelay: z.number().int().min(100).max(60000).optional().prefault(1000),
    /** How to handle errors at this node */
    errorHandler: z.enum(['fail', 'continue', 'llm_recovery']).optional()
  })
  .optional();

// ============================================================================
// Node Position Schema (for Visual Editor)
// ============================================================================

/**
 * Position schema for visual editor canvas placement
 * Coordinates are in pixels relative to canvas origin
 */
const positionSchema = z.object({
  /** X coordinate on the canvas */
  x: z.number(),
  /** Y coordinate on the canvas */
  y: z.number()
});

// ============================================================================
// Node Configuration Schema
// ============================================================================

/**
 * Workflow node types enumeration
 *
 * - start: Entry point of the workflow (exactly one required)
 * - end: Exit point of the workflow (at least one required)
 * - prompt: LLM prompt step that processes input and produces output
 * - tool: External tool or API integration
 * - decision: Conditional branching based on data or LLM evaluation
 * - parallel: Fork execution into multiple parallel branches
 * - join: Synchronization point for parallel branches
 * - human: Human-in-the-loop interaction point
 * - transform: Data transformation and mapping
 * - memory: Memory read/write operations for context persistence
 */
const nodeTypeEnum = z.enum([
  'start',
  'end',
  'prompt',
  'tool',
  'decision',
  'parallel',
  'join',
  'human',
  'transform',
  'memory',
  'planner',
  'verifier',
  'loop',
  'http',
  // Completeness-analysis primitives. See concepts/2026-06-02 Completeness Analysis Workflows.md
  'query-plan',
  'corpus-search',
  'structured-record',
  'quote-validator',
  'template-render',
  'progress',
  // Agent-runtime deterministic primitives. A hand-written
  // agent workflow could name them.
  'inbox-load',
  'inbox-finalize',
  'memory-finalize',
  // Project steps (#1036, spec 2 §8): list a project's documents, read one,
  // write a text back.
  'project-items',
  'project-read',
  'project-write'
]);

/**
 * Per-node thinking override schema.
 *
 * Mirrors the model config `thinking` shape (see
 * `server/validators/modelConfigSchema.js`) but every field is optional — a
 * node may set only what it wants to override. Mapped to per-request adapter
 * options by `thinkingConfigToOptions()` in
 * `server/services/workflow/thinkingOptions.js`. `.strict()` catches typos
 * (e.g. `enabld`) instead of silently ignoring them.
 *
 *   { enabled, level: "minimal"|"low"|"medium"|"high", thoughts }
 */
const nodeThinkingSchema = z
  .object({
    enabled: z.boolean().optional(),
    level: z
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
    thoughts: z.boolean().optional(),
    chatTemplateKwargs: z.record(z.any()).optional()
  })
  .strict()
  .optional();

/**
 * Node configuration schema
 * Represents a single node in the workflow graph
 */
export const nodeConfigSchema = z.object({
  /** Unique identifier for this node within the workflow */
  id: z.string().min(1, 'Node ID cannot be empty'),

  /** Type of node determining its behavior */
  type: nodeTypeEnum,

  /** Display name for the node (localized) */
  name: localizedStringSchema,

  /** Optional description of what this node does (localized) */
  description: optionalLocalizedStringSchema.optional(),

  /** Position on the visual editor canvas */
  position: positionSchema,

  /**
   * Container membership: the ID of a `loop` node this node belongs to.
   * Nodes with a parentId form the loop's body — they are run once per
   * iteration instead of as top-level nodes.
   * For container children, `position` is relative to the container's
   * top-left corner (React Flow parent/child convention).
   */
  parentId: z.string().min(1).optional(),

  /**
   * Rendered size on the visual editor canvas. Persisted for container
   * nodes (loop) so the body area survives round-trips through the editor.
   */
  size: z
    .object({
      width: z.number().positive(),
      height: z.number().positive()
    })
    .optional(),

  /**
   * Type-specific configuration object
   * Structure varies based on node type. Uses passthrough to allow
   * flexible configuration without strict type-specific validation.
   *
   * Examples:
   * - prompt: { appId: string, model: string, prompt: string }
   * - tool: { toolId: string, parameters: object }
   * - decision: { conditions: array }
   * - transform: { mappings: object }
   * - memory: { operation: 'read' | 'write', key: string }
   * - human: {
   *     message: LocalizedString,        // Message to display to user
   *     options: Array<{                 // Available response options
   *       value: string,                 // Option value for workflow routing
   *       label: LocalizedString,        // Display label
   *       style?: 'primary' | 'secondary' | 'danger'  // Button style
   *     }>,
   *     inputSchema?: JSONSchema,        // Optional form schema for additional input
   *     showData?: string[],             // JSONPath expressions for data to display
   *     timeout?: number                 // Optional timeout in milliseconds
   *   }
   */
  config: z
    .object({
      /** Whether this node's progress is visible in the chat step indicator. Defaults to true. */
      chatVisible: z.boolean().optional(),
      /**
       * Optional progress note shown while this node runs — the friendly
       * alternative to a separate `progress` node in a loop body.
       * `when` is a boolean expression over workflow state; the note is
       * skipped when it evaluates false.
       * Standalone `progress` nodes keep using a plain string here as a
       * legacy alias for their own message, so only objects are treated
       * as a node-level note.
       */
      progress: z
        .union([
          z.string(),
          localizedStringSchema,
          z.object({
            /** Plain text, or a localized object resolved against the run's language. */
            message: z.union([z.string(), localizedStringSchema]),
            when: z.string().optional(),
            status: z.enum(['running', 'completed']).optional()
          })
        ])
        .optional(),
      /**
       * Optional per-node thinking override for LLM-backed nodes (prompt,
       * planner, verifier, query-plan). Overrides the model's thinking config
       * for this node's LLM call only. See nodeThinkingSchema.
       */
      thinking: nodeThinkingSchema,
      /**
       * Cap on provider-run web searches per model call when the node sets
       * `webSearch: true` and the model has native search
       * (Anthropic `max_uses`). Defaults to 5.
       */
      maxWebSearches: z.number().int().min(1).max(50).optional(),
      /**
       * `required`: the node's first model call must call one of its tools
       * (later calls are `auto`, so the node can still answer). Default `auto`.
       */
      toolChoice: z.enum(['auto', 'required']).optional(),
      /**
       * Integration scopes the node's tool calls are bound to (#3057), for
       * prompt and tool nodes: `{ [integrationId]: scopeId }`, each value
       * fixed (`"contracts"`) or a state reference (`"$.data.searchProfile"`).
       */
      integrationScopes: z
        .record(z.string().regex(/^[\w.:-]{1,100}$/), z.string().min(1).max(256))
        .optional(),
      /**
       * Tool approval in prompt / agent nodes (#2945). A node has no person in
       * the loop, so a tool call that needs approval is refused
       * (`APPROVAL_REQUIRED_NO_USER`) — unless the node names approver groups:
       * then the run parks the approval for them (Admin → Approvals) and the
       * node continues with the approved call once a member answers.
       */
      toolApproval: z
        .object({
          approverGroups: z.array(z.string().min(1).max(128)).max(20).optional()
        })
        .optional()
    })
    .passthrough()
    .optional(),

  /** Execution configuration for this node */
  execution: nodeExecutionSchema
});

// ============================================================================
// Edge Condition Schema
// ============================================================================

/**
 * Edge condition types
 *
 * - always: Edge is always traversed (default)
 * - never: Edge is never traversed (useful for disabling paths)
 * - expression: Edge is traversed if expression evaluates to true
 * - equals: Edge is traversed if field equals value
 * - contains: Edge is traversed if field contains value
 * - exists: Edge is traversed if field exists and is truthy
 * - llm: Edge is traversed based on LLM evaluation of a prompt
 */
const edgeConditionSchema = z
  .object({
    /** Type of condition evaluation */
    type: z
      .enum(['always', 'never', 'expression', 'equals', 'contains', 'exists', 'llm'])
      .optional()
      .prefault('always'),

    /**
     * Expression for 'expression' type conditions
     * Example: "result.success === true"
     */
    expression: z.string().optional(),

    /**
     * Field path for 'equals', 'contains', 'exists' type conditions
     * Example: "result.branch" or "data.status"
     */
    field: z.string().optional(),

    /**
     * Value to compare against for 'equals' and 'contains' conditions
     */
    value: z.union([z.string(), z.number(), z.boolean()]).optional(),

    /**
     * Prompt for LLM-based routing decisions
     * The LLM evaluates this prompt and returns true/false
     * Example: "Should this request be escalated to a human agent?"
     */
    llmPrompt: z.string().optional()
  })
  .optional();

// ============================================================================
// Edge Configuration Schema
// ============================================================================

/**
 * Edge configuration schema
 * Represents a connection between two nodes in the workflow graph
 */
export const edgeConfigSchema = z.object({
  /** Unique identifier for this edge */
  id: z.string().min(1, 'Edge ID cannot be empty'),

  /** ID of the source node */
  source: z.string().min(1, 'Source node ID cannot be empty'),

  /** ID of the target node */
  target: z.string().min(1, 'Target node ID cannot be empty'),

  /**
   * Handle identifier on the source node for multi-output nodes
   * Used when a node has multiple output ports (e.g., decision node with yes/no)
   */
  sourceHandle: z.string().optional(),

  /**
   * Handle identifier on the target node for multi-input nodes
   * Used when a node can receive input from multiple sources
   */
  targetHandle: z.string().optional(),

  /** Condition that determines if this edge should be traversed */
  condition: edgeConditionSchema,

  /** Optional label for display on the visual editor (localized) */
  label: optionalLocalizedStringSchema.optional()
});

// ============================================================================
// Workflow Global Configuration Schema
// ============================================================================

/**
 * Workflow-level configuration options
 * Controls observability, persistence, error handling, and resource limits
 */
const workflowGlobalConfigSchema = z
  .object({
    /**
     * Level of observability/logging for workflow execution
     * - minimal: Only errors and completion status
     * - standard: Node transitions and key events
     * - full: Detailed logging including all inputs/outputs
     */
    observability: z.enum(['minimal', 'standard', 'full']).optional().prefault('standard'),

    /**
     * Data persistence strategy
     * - none: No persistence, workflow state lost on completion
     * - session: Persist within session, cleared on session end
     * - long_term: Persist across sessions for future reference
     */
    persistence: z.enum(['none', 'session', 'long_term']).optional().prefault('session'),

    /**
     * Default error handling strategy
     * - fail: Stop workflow execution on error
     * - retry: Retry failed node based on execution config
     * - llm_recovery: Use LLM to attempt error recovery
     */
    errorHandling: z.enum(['fail', 'retry', 'llm_recovery']).optional().prefault('fail'),

    /**
     * Human-in-the-loop configuration
     * - none: Fully automated execution
     * - approval_gates: Human approval at designated nodes
     * - real_time: Real-time human intervention capability
     */
    humanInLoop: z.enum(['none', 'approval_gates', 'real_time']).optional().prefault('none'),

    /**
     * Maximum total execution time for the workflow in milliseconds.
     * Default: 300000 (5 minutes). Maximum: 3600000 (1 hour) — long-running
     * agentic workflows (multi-step research, large doc analysis) routinely
     * exceed the old 10-minute cap.
     */
    maxExecutionTime: z.number().int().min(1000).max(3600000).optional().prefault(300000),

    /**
     * Maximum number of nodes allowed in this workflow
     * Default: 20, Maximum: 50
     */
    maxNodes: z.number().int().min(2).max(50).optional().prefault(20),

    /**
     * Maximum times any single node can be executed (for cycles/loops)
     * Used to prevent infinite loops in workflows with intentional cycles.
     * Default: 10, Maximum: 1000.
     *
     * Audit/completeness workflows that cycle once per document need this
     * scaled with corpus size — e.g. a corpus-search returning up to 200
     * docs visits its `pick-doc` cycle node up to 200 times, and a
     * decomposed (sub-question × per-doc) shape can multiply further.
     * The engine's per-node tracking still catches genuine infinite loops.
     */
    maxIterations: z.number().int().min(1).max(1000).optional().prefault(10),

    /**
     * Whether to allow cycles/loops in the workflow graph
     * When true (default), workflows can contain intentional cycles for revision loops
     * and iterative patterns. The maxIterations config protects against infinite loops.
     * When false, strict DAG validation is enforced and cycles are rejected at start.
     */
    allowCycles: z.boolean().optional().prefault(true),

    /**
     * Default model ID for agent nodes that don't specify their own modelId.
     * Avoids repeating the same modelId in every agent node config.
     */
    defaultModelId: z.string().optional()
  })
  .optional();

// ============================================================================
// Canvas Metadata Schema (for Visual Editor)
// ============================================================================

/**
 * Canvas metadata for visual editor state persistence
 * Stores zoom level and viewport offset
 */
const canvasSchema = z
  .object({
    /** Current zoom level (1.0 = 100%) */
    zoom: z.number().min(0.1).max(5).optional(),
    /** Horizontal offset of the viewport in pixels */
    offsetX: z.number().optional(),
    /** Vertical offset of the viewport in pixels */
    offsetY: z.number().optional()
  })
  .optional();

// ============================================================================
// Main Workflow Configuration Schema
// ============================================================================

/**
 * Base workflow configuration schema without refinements
 * Defines the complete structure of a workflow definition
 */
const baseWorkflowConfigSchema = z.object({
  /**
   * Unique identifier for this workflow
   * Must contain only alphanumeric characters, underscores, dots, and hyphens
   */
  id: z
    .string()
    .regex(
      APP_ID_PATTERN,
      'ID must contain only lowercase alphanumeric characters, underscores, dots, and hyphens'
    )
    .min(1, 'ID cannot be empty')
    .max(APP_ID_MAX_LENGTH, `ID cannot exceed ${APP_ID_MAX_LENGTH} characters`),

  /** Display name for the workflow (localized) */
  name: localizedStringSchema,

  /** Description of what this workflow does (localized) */
  description: localizedStringSchema,

  /** The icon of its card (`client/src/shared/components/Icon.jsx`) */
  icon: z.string().max(100).optional(),

  /** The colour behind the icon, as `#RRGGBB` */
  color: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/, 'Color must be a hex value such as #2563EB')
    .optional(),

  /**
   * Semantic version of the workflow definition
   * Format: MAJOR.MINOR.PATCH (e.g., 1.0.0, 2.1.3-beta)
   */
  version: z.string().regex(SEMVER_PATTERN, 'Version must be in semver format (e.g., 1.0.0)'),

  /** Whether this workflow is active and can be executed */
  enabled: z.boolean().optional().prefault(true),

  /** Global workflow configuration options */
  config: workflowGlobalConfigSchema,

  /**
   * Array of nodes that make up the workflow graph
   * Must contain at least 2 nodes (one start and one end)
   */
  nodes: z.array(nodeConfigSchema).min(2, 'Workflow must have at least 2 nodes (start and end)'),

  /** Array of edges connecting the nodes */
  edges: z.array(edgeConfigSchema),

  /**
   * Projects linked to the workflow (#1036, spec 1 §6.2): a bare id or
   * `{ id, mode, write }`. Prompt, planner and verifier nodes may name their
   * own in `config.projects`, which wins over this list.
   */
  projects: projectLinksSchema.optional(),

  /**
   * Groups that are allowed to execute this workflow
   * If not specified, workflow visibility follows default platform permissions
   */
  allowedGroups: z.array(z.string()).optional(),

  /**
   * Chat integration configuration
   * Controls how this workflow appears and behaves when used as a tool from chat
   */
  chatIntegration: z
    .object({
      /** Whether the workflow appears as a selectable tool in chat apps */
      enabled: z.boolean().optional().prefault(false),
      /** Overrides workflow description for the LLM tool definition */
      toolDescription: localizedStringSchema.optional(),
      /** Output format hint for the client renderer */
      outputFormat: z.enum(['markdown', 'text', 'json']).optional()
    })
    .optional(),

  /** Visual editor canvas state */
  canvas: canvasSchema,

  /**
   * Workflow lifecycle status
   * - draft: Work in progress, not yet available for execution
   * - published: Ready for execution by users
   */
  status: z.enum(['draft', 'published']).optional().prefault('draft'),

  /**
   * Trigger definitions for automated workflow execution.
   * Supports scheduled (cron) and webhook-based triggers, and new mail in a mailbox.
   */
  triggers: z
    .array(
      z
        .object({
          /** Unique trigger identifier */
          id: z.string(),
          /** Trigger type: schedule (cron-based), webhook (HTTP-based) or mail (a new mail) */
          type: z.enum(['schedule', 'webhook', 'mail']),
          /** Cron expression for schedule triggers (e.g., "0 9 * * 1" for Monday 9am) */
          cron: z.string().optional(),
          /** IANA timezone for schedule evaluation (e.g., "Europe/Berlin") */
          timezone: z.string().optional(),
          /**
           * Shared HMAC-SHA256 secret for webhook authentication, at least
           * 16 characters. Minted by the server and shown once
           * (`…/triggers/{triggerId}/_new-secret`); a save without one keeps
           * the stored secret. A webhook without a secret refuses every call,
           * so nobody who can reach the server can fire the workflow.
           */
          secret: z.string().min(16).optional(),
          /** URL path suffix for webhook triggers */
          path: z.string().optional(),
          /** The Outlook Mail installation a mail trigger uses */
          integration: z.string().optional(),
          /** The mailbox a mail trigger looks into: `me` (the owner's own) or a shared one's address */
          mailbox: z.string().optional(),
          /** Default initial data passed to the workflow on trigger */
          initialData: z.record(z.any()).optional(),
          /**
           * The runs of this trigger may change other systems without asking
           * its owner. Deleting, and what an admin's rule asks for, still asks.
           */
          withoutAsking: z.boolean().optional(),
          /**
           * Whom a run of this trigger acts as: a snapshot of the admin who
           * last set it, stamped by the server on save. A trigger without one
           * (set before triggers had owners) runs as the `system` principal.
           */
          owner: z.any().optional()
        })
        .refine(t => t.type !== 'schedule' || (typeof t.cron === 'string' && t.cron.length > 0), {
          message: 'Schedule triggers require a cron expression',
          path: ['cron']
        })
        .refine(t => t.type !== 'mail' || Boolean(t.integration), {
          message: 'Mail triggers require an integration',
          path: ['integration']
        })
    )
    .optional()
});

/**
 * A workflow of the new engine (#3788, #3774): `schemaVersion: 2`, a list of
 * steps of the ten kinds (`workflowStepSchemaV2.js`) instead of nodes and
 * edges, and named results. The two formats cannot be mixed: a version 2 file
 * with `nodes` or `edges` is refused, and so is a legacy file with `steps`.
 */
const v2WorkflowConfigSchema = baseWorkflowConfigSchema
  .omit({ nodes: true, edges: true })
  .extend({
    /** The format of the file: 2 is the new engine. Absent means a legacy workflow. */
    schemaVersion: z.literal(2),
    /** The steps; their order follows from what each reads. */
    steps: z.array(stepSchemaV2).min(1).max(MAX_STEPS),
    /** The results the workflow returns, each bound to a step output. */
    results: resultsSchemaV2.optional(),
    /** How much the workflow's Agent steps may hand to sub-agents, as for apps and agents. */
    delegation: z.enum(DELEGATION_LEVELS).optional().prefault(DEFAULT_WORKFLOW_DELEGATION_LEVEL),
    /** Where the flow editor draws each step; the engine ignores it. */
    layout: layoutSchemaV2.optional()
  })
  .strict()
  .superRefine(checkStepGraph);

// Export known workflow keys from base schema before adding refinements
export const knownWorkflowKeys = [
  ...Object.keys(baseWorkflowConfigSchema.shape),
  'schemaVersion',
  'steps',
  'results',
  'delegation',
  'layout'
];

// ============================================================================
// Schema Refinements
// ============================================================================

/**
 * Complete workflow configuration schema with validation refinements
 *
 * Refinements ensure:
 * 1. Exactly one 'start' node exists
 * 2. At least one 'end' node exists, and every end node has an output
 * 3. All edge source/target references are valid node IDs
 * 4. No orphan nodes (every node except start must have an incoming edge)
 */
const legacyWorkflowConfigSchema = baseWorkflowConfigSchema
  .extend({
    /** A legacy workflow has no `schemaVersion`. */
    schemaVersion: z.undefined().optional()
  })
  .strict()
  .refine(
    data => {
      // Count start nodes - must be exactly one
      const startNodes = data.nodes.filter(node => node.type === 'start');
      return startNodes.length === 1;
    },
    {
      message: 'Workflow must have exactly one start node',
      path: ['nodes']
    }
  )
  .refine(
    data => {
      // Count end nodes - must be at least one
      const endNodes = data.nodes.filter(node => node.type === 'end');
      return endNodes.length >= 1;
    },
    {
      message: 'Workflow must have at least one end node',
      path: ['nodes']
    }
  )
  .refine(
    data => {
      // Every end node has an output: the answer the workflow gives, which a
      // chat shows as it is. Without one a run that
      // reaches the end node fails, so it is refused when the workflow is saved.
      return data.nodes
        .filter(node => node.type === 'end')
        .every(node => hasEndOutput(node.config?.output));
    },
    {
      message:
        'Every end node needs an output: set the "output" of each end node to the variable that holds the answer, or to an object of fields',
      path: ['nodes']
    }
  )
  .refine(
    data => {
      // Validate all edge source references point to existing nodes
      const nodeIds = new Set(data.nodes.map(node => node.id));
      return data.edges.every(edge => nodeIds.has(edge.source));
    },
    {
      message: 'All edge source references must point to valid node IDs',
      path: ['edges']
    }
  )
  .refine(
    data => {
      // Validate all edge target references point to existing nodes
      const nodeIds = new Set(data.nodes.map(node => node.id));
      return data.edges.every(edge => nodeIds.has(edge.target));
    },
    {
      message: 'All edge target references must point to valid node IDs',
      path: ['edges']
    }
  )
  .refine(
    data => {
      // Check for orphan nodes - every node except start must have an incoming edge.
      // Container children (nodes with a parentId) are exempt: a loop body's
      // entry node deliberately has no incoming edge — execution enters the
      // body through the container, not through an edge.
      const nodesWithIncomingEdges = new Set(data.edges.map(edge => edge.target));
      const startNodes = new Set(
        data.nodes.filter(node => node.type === 'start').map(node => node.id)
      );

      for (const node of data.nodes) {
        if (node.parentId) continue;
        if (!startNodes.has(node.id) && !nodesWithIncomingEdges.has(node.id)) {
          return false;
        }
      }
      return true;
    },
    {
      message:
        'All nodes except the start node and loop-body nodes must have at least one incoming edge',
      path: ['nodes']
    }
  )
  .refine(
    data =>
      // A chat run passes the message as `input`: a project input of that
      // name would take the sentence for a project id.
      data.nodes
        .filter(node => node.type === 'start')
        .every(node => reservedProjectInputNames(node.config?.inputVariables).length === 0),
    {
      message:
        'A start input of type "project" cannot be named "input": a chat run passes the message under that name',
      path: ['nodes']
    }
  )
  .refine(
    data => {
      // parentId must reference an existing loop node, never the node itself,
      // and parent chains must not cycle (a→b→a).
      const byId = new Map(data.nodes.map(node => [node.id, node]));
      for (const node of data.nodes) {
        if (!node.parentId) continue;
        const parent = byId.get(node.parentId);
        if (!parent || parent.type !== 'loop' || node.parentId === node.id) {
          return false;
        }
        // Walk the parent chain with a visited set to reject cycles.
        const visited = new Set([node.id]);
        let current = parent;
        while (current) {
          if (visited.has(current.id)) return false;
          visited.add(current.id);
          current = current.parentId ? byId.get(current.parentId) : null;
        }
      }
      return true;
    },
    {
      message: 'Node parentId must reference an existing loop node without creating a cycle',
      path: ['nodes']
    }
  )
  .refine(
    data => {
      // Edges must not cross a container boundary: source and target must
      // belong to the same parent (both top-level, or both children of the
      // same loop node). The loop container itself connects to the outer
      // graph; its body is entered implicitly, not via edges.
      const parentOf = new Map(data.nodes.map(node => [node.id, node.parentId || null]));
      return data.edges.every(
        edge => (parentOf.get(edge.source) ?? null) === (parentOf.get(edge.target) ?? null)
      );
    },
    {
      message:
        'Edges must not cross a loop container boundary — connect body nodes to each other and the container to outside nodes',
      path: ['edges']
    }
  );

/**
 * A stored workflow: a legacy one (no `schemaVersion`, nodes and edges) or one
 * of the new engine (`schemaVersion: 2`, steps). `schemaVersion` decides
 * which engine runs it (`services/workflow/startWorkflow.js`).
 */
export const workflowConfigSchema = z.discriminatedUnion('schemaVersion', [
  legacyWorkflowConfigSchema,
  v2WorkflowConfigSchema
]);

/**
 * Why a stored workflow is in a format this server cannot run, or null when
 * it is not: an unknown `schemaVersion`, a file that mixes steps with nodes or
 * edges, or a step kind that is not one of the ten. Checked before the schema,
 * so such a file is refused with `WORKFLOW_FORMAT_UNSUPPORTED` at save and at
 * install and is left out when workflows are loaded.
 *
 * @param {unknown} workflow
 * @returns {string|null}
 */
export function workflowFormatProblem(workflow) {
  if (!workflow || typeof workflow !== 'object') return null;
  const version = workflow.schemaVersion;
  if (version === undefined) {
    return workflow.steps !== undefined
      ? 'A workflow without schemaVersion uses nodes and edges, not steps'
      : null;
  }
  if (version !== 2) return `Workflow format version ${JSON.stringify(version)} is not supported`;
  if (workflow.nodes !== undefined || workflow.edges !== undefined) {
    return 'A schemaVersion 2 workflow uses steps; it cannot also have nodes or edges';
  }
  if (!Array.isArray(workflow.steps)) return 'A schemaVersion 2 workflow needs a list of steps';
  const steps = workflow.steps;
  const unknown = [
    ...new Set(steps.map(step => step?.kind).filter(kind => !SCHEMA_STEP_KINDS.includes(kind)))
  ];
  if (unknown.length > 0) {
    return `Unknown step kind: ${unknown.map(kind => JSON.stringify(kind ?? null)).join(', ')}`;
  }
  return null;
}
