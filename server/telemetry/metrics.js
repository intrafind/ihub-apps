// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * OpenTelemetry Gen-AI Metrics Recording
 * Implements the client inference metrics of the OpenTelemetry GenAI semantic
 * conventions (semantic-conventions-genai v0.1.0):
 * https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/client-inference.md
 */

import logger from '../utils/logger.js';
import { errorTypeOf } from './spans.js';
import { SURFACES } from '../services/usage/callRecord.js';
import { CLIENT_CHANNELS } from './channel.js';
import { MAX_MODEL_ENDPOINTS } from '../../shared/modelEndpoints.js';
import { NOTIFICATION_KINDS } from '../../shared/notifications/kinds.js';
import {
  FACTS,
  OPEN_FINDINGS,
  TRANSLATION_FORMATS
} from '../../shared/documentTranslation/translation.js';

// Spec buckets for the per-inference token histograms (in tokens)
const TOKEN_USAGE_BUCKETS = [
  1, 4, 16, 64, 256, 1024, 4096, 16384, 65536, 262144, 1048576, 4194304, 16777216, 67108864
];

// Spec buckets for gen_ai.client.inference.duration and
// gen_ai.client.inference.time_to_first_chunk (in seconds)
const INFERENCE_DURATION_BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];

// Histogram buckets for iHub's own operation durations (in seconds)
const OPERATION_DURATION_BUCKETS = [
  0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56, 5.12, 10.24, 20.48, 40.96, 81.92
];

/**
 * Allow-list of label keys we attach to metrics. Anything outside this set
 * is dropped before the instrument is recorded.
 *
 * Why so strict?  Prometheus creates a brand-new time series for every unique
 * combination of label values. Free-form keys like gen_ai.conversation.id,
 * gen_ai.response.id, gen_ai.usage.input_tokens (which is the value itself!)
 * and conversation.message_count are unbounded, so emitting them as labels
 * creates a series-per-chat or series-per-token-count and explodes storage.
 *
 * The OpenTelemetry gen-ai semantic conventions explicitly mark those high-
 * cardinality attributes as span-only - they belong on the span where you can
 * filter / drill in, not on the histogram aggregation.
 *
 * Keep this list as small as possible; add new keys only when they have a
 * known small set of values (operation, provider, model, error.type, ...).
 */
const ALLOWED_METRIC_LABELS = new Set([
  // gen-ai semantic conventions
  'gen_ai.operation.name',
  'gen_ai.provider.name',
  'gen_ai.request.model',
  'gen_ai.response.model',
  'gen_ai.token.modality',
  // common
  'error.type',
  'error.context',
  // iHub product dimensions
  'app.id',
  'conversation.is_follow_up',
  'auth.provider',
  'auth.event',
  'ratelimit.scope',
  'ratelimit.route',
  'stream.outcome',
  'upload.outcome',
  'upload.kind',
  // website searches of the project URL picker: SITE_CRAWL_OUTCOMES
  'crawl.outcome',
  'crawl.continued',
  // project excerpts next to the questions: EXCERPT_OUTCOMES
  'excerpt.outcome',
  // files over the limit of a model: LONG_FILE_OUTCOMES
  'long_file.outcome',
  'source.type',
  'config.file',
  'feedback.rating',
  'structured_output.outcome',
  'structured_output.source',
  // where an answer came from (#3668): small closed sets, never tool ids
  'tool.origin',
  'tool.outcome',
  'answer.kinds_bucket',
  'source.provider',
  'source.action',
  // telemetry self-monitoring (#4008): closed sets
  'telemetry.signal',
  'telemetry.provider',
  'telemetry.enabled',
  'service.version',
  // operations and product (#4008 P2): closed sets, mapped to `other` outside them
  'ihub.surface',
  'ihub.client.channel',
  'ihub.turn.outcome',
  'tool.name',
  'ihub.workflow.outcome',
  // what started a workflow run: closed set, see WORKFLOW_STARTS
  'ihub.workflow.started_by',
  // a workflow somebody saved: closed sets, see WORKFLOW_SCOPES / WORKFLOW_SAVES / WORKFLOW_BUILDERS
  'ihub.workflow.scope',
  'ihub.workflow.save',
  'ihub.workflow.built_by',
  'ihub.workflow.node.type',
  'server.address',
  'ihub.dependency.kind',
  'ihub.storage.mount',
  'clusterbus.operation',
  'security.event',
  // text watermark detection (RAG-1183): closed sets
  'ihub.watermark.route',
  'ihub.watermark.status',
  // sub-agents (`services/delegation/`, #4662): closed sets, `other` outside them
  'ihub.subagent.mode',
  'ihub.subagent.state',
  'ihub.subagent.refusal',
  'ihub.subagent.question_refusal',
  // runs on the run service (`ihub.runs.active`): a closed set of kinds
  'run.kind',
  // cleanups after a deleted user: closed sets
  'ihub.user_cleanup.outcome',
  'ihub.user_cleanup.trigger',
  // the run executor (`services/run/jobs/RunExecutor.js`): closed sets
  'ihub.run_job.event',
  'ihub.run_job.sweep.outcome',
  // the events that wait for a chat (`services/run/events/EventQueue.js`): closed sets
  'ihub.chat_event.type',
  'ihub.chat_event.outcome',
  // translated files (`services/translation/`): closed sets
  'ihub.translation.format',
  'ihub.translation.outcome',
  'ihub.translation.finding',
  // exports of chats (`services/chatExport/`): closed sets
  'ihub.chat_export.scope',
  'ihub.chat_export.outcome',
  // accesses of members of Governance (`services/governance/`): closed set
  'ihub.governance.access.event',
  // the notification center (`services/notifications/`): closed sets
  'ihub.notification.kind',
  'ihub.notification.outcome',
  'ihub.notification.source',
  'ihub.notification.reason',
  // iFinder browser and project items (#4098, plan 4.8): closed sets, `other` outside them
  'ihub.ifinder.operation',
  'ihub.ifinder.outcome',
  'ihub.ifinder.search_kind',
  'ihub.ifinder.fallback_reason',
  'ihub.ifinder.field_kind',
  'ihub.item.kind',
  'ihub.item.origin',
  'ihub.item.outcome',
  'ihub.item.count_bucket',
  'ihub.item.unreadable_reason',
  // where a workflow's file input read its files: closed sets, see WORKFLOW_INPUT_SOURCE_KINDS
  'ihub.workflow.input_source',
  'ihub.workflow.input_outcome',
  // what started a workflow run without a person, and what came of it: closed sets,
  // see WORKFLOW_TRIGGER_KINDS / WORKFLOW_TRIGGER_OUTCOMES / WEBHOOK_REJECTION_REASONS
  'ihub.workflow.trigger_kind',
  'ihub.workflow.trigger_outcome',
  'ihub.workflow.webhook_rejection',
  // what a look into a mailbox for new mail came to: closed set, see WORKFLOW_MAIL_CHECK_OUTCOMES
  'ihub.workflow.mail_check_outcome',
  // what came of a call of a scheduled task's webhook: closed set, see TASK_WEBHOOK_OUTCOMES
  'ihub.task_webhook.outcome',
  // what a pass of an agent's learning job came to, and what started it: closed sets,
  // see AGENT_LEARNING_OUTCOMES / AGENT_LEARNING_TRIGGERS
  'ihub.agent_learning.outcome',
  'ihub.agent_learning.trigger',
  // what the check of a proposed lesson came to, and what started it: closed sets, see
  // AGENT_LESSON_CHECK_OUTCOMES / AGENT_LESSON_CHECK_TRIGGERS
  'ihub.agent_learning.check_outcome',
  'ihub.agent_learning.check_trigger',
  // what a completion of an agent's per-person chat index came to: closed set, see
  // AGENT_CHAT_INDEX_OUTCOMES
  'ihub.agent_chat_index.outcome',
  // whether an entry of the change record of agents was written: closed set, see
  // AGENT_CHANGE_OUTCOMES
  'ihub.agent_change.outcome',
  // what is wrong with an agent, and whether a run waits longer than allowed: closed sets, see
  // AGENT_PROBLEM_KINDS / AGENT_WAITS
  'ihub.agent_problem.kind',
  'ihub.agent_owner.change',
  'ihub.model_wait.outcome',
  'ihub.outage_restart.outcome',
  'ihub.agent_wait.state',
  // how a daily cleanup of that record ended: closed set, `ok` or `failed`
  'ihub.agent_change.cleanup_outcome',
  // how the wait of a PDF conversion for a place ended: PDF_CONVERSION_WAIT_OUTCOMES
  'ihub.table_query.wait_outcome',
  'ihub.pdf_conversion.wait_outcome',
  // the look of the UI (#4221): closed sets, see UI_LOOKS / UI_THEME_SOURCES
  'ui.look',
  'ui.theme_source',
  // what the retention sweeps delete: closed sets, see RETENTION_KINDS / RETENTION_RULES
  'ihub.retention.kind',
  'ihub.retention.rule',
  // tool rules and hooks (#3195): closed sets, see TOOL_POLICY_SOURCES / TOOL_POLICY_OUTCOMES
  'ihub.tool_policy.source',
  'ihub.tool_policy.outcome',
  // the goal checks of agent runs ("Work until done"): closed sets, see GOAL_VERDICTS / GOAL_OUTCOMES
  'ihub.goal.verdict',
  'ihub.goal.outcome',
  // how agent tasks ended, when the model was asked: closed set, see AGENT_END_ANSWERS
  'ihub.agent.end_state',
  // case files saved: closed sets, see CASE_FILE_LEVELS / CASE_FILE_READERS
  'ihub.case_file.content',
  'ihub.case_file.reader',
  // the plan changes of planned runs: closed set, see PLAN_AMEND_OUTCOMES
  'ihub.plan.outcome',
  // content guardrails (#4432): closed sets, see GUARDRAIL_STAGES / GUARDRAIL_DETECTORS /
  // GUARDRAIL_OUTCOMES / GUARDRAIL_ACTIONS. Never a guardrail id: admins name those.
  'guardrail.stage',
  'guardrail.detector',
  'guardrail.outcome',
  'guardrail.action',
  // what one job of the guardrail check thread came to: GUARDRAIL_THREAD_OUTCOMES
  'guardrail.thread_outcome',
  // what a person did after the browser check: GUARDRAIL_BROWSER_EVENTS
  'guardrail.browser_event',
  // the model of the browser check (#4437): GUARDRAIL_BROWSER_MODEL_OUTCOMES / _REASONS
  'guardrail.browser_model_outcome',
  'guardrail.browser_model_reason',
  'guardrail.webhook_outcome',
  // what one model check came to (#4435): GUARDRAIL_MODEL_CHECK_OUTCOMES
  'guardrail.model_check_outcome',
  // how an answer waited for a model check (#4435): GUARDRAIL_MODEL_CHECK_TIMINGS
  'guardrail.timing',
  'guardrail.entity_outcome',
  'guardrail.entity_priority',
  // how a guardrail evaluation run ended (#4433): GUARDRAIL_EVAL_OUTCOMES
  'guardrail_eval.outcome',
  // redaction jobs (#4436): REDACTION_JOB_OUTCOMES / REDACTION_FORMATS / REDACTION_STAGES
  'redaction.outcome',
  'redaction.format',
  'redaction.stage',
  // automatic model routing (#2900): ROUTING_METRIC_MODES / ROUTING_METRIC_OUTCOMES / the
  // level's rank (0-7, never the admin's level id) / ROUTING_METRIC_STAGES
  'routing.mode',
  'routing.outcome',
  'routing.level_rank',
  'routing.stage',
  // routes of the router: ROUTING_ROUTE_SOURCES / ROUTING_JUDGE_STATUSES
  'routing.route_source',
  'routing.judge_status',
  // approval requests: ROUTING_REVIEW_OUTCOMES
  'routing.review_outcome',
  'routing.decided_as',
  'failover.reason',
  'failover.outcome',
  // endpoints of a model with several servers: the position in its list, ENDPOINT_CALL_OUTCOMES
  'model.endpoint',
  'endpoint.outcome',
  // whether a model searches the web before it answers: LOOKUP_DECISIONS
  'lookup.decision'
]);

/** The label keys metrics may carry (tests and docs read it). */
export const METRIC_LABEL_KEYS = Object.freeze([...ALLOWED_METRIC_LABELS]);

function filterMetricLabels(attrs) {
  if (!attrs) return {};
  const out = {};
  for (const key of Object.keys(attrs)) {
    if (ALLOWED_METRIC_LABELS.has(key)) {
      out[key] = attrs[key];
    }
  }
  return out;
}

// Histogram bucket boundaries for byte-sized observations (uploads, etc.)
const BYTE_SIZE_BUCKETS = [
  1024, 4096, 16384, 65536, 262144, 1048576, 4194304, 16777216, 67108864, 268435456
];

// Index builds and extractions run from milliseconds to tens of seconds (a 10 MB text
// takes about a second to index, a large PDF several to extract).
const WORK_DURATION_BUCKETS = [0.005, 0.025, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120];

// Histogram bucket boundaries for short-lived sub-second operations (config reload,
// auth events, etc.) - similar to standard HTTP request duration buckets.
const SHORT_DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

let inputTokensHistogram = null;
let outputTokensHistogram = null;
/** `gen_ai.client.inference.usage.*` counters, keyed by the usage field they count. */
let tokenUsageCounters = null;
let inferenceDurationHistogram = null;
let appUsageCounter = null;
let errorCounter = null;
let conversationCounter = null;
let activeUsersGauge = null;
let activeChatsGauge = null;

// New instruments for items 1-10
let authEventCounter = null;
let rateLimitHitsCounter = null;
let subAgentsStartedCounter = null;
let subAgentsRefusedCounter = null;
let subAgentQuestionsRefusedCounter = null;
let subAgentsEndedCounter = null;
let subAgentDurationHistogram = null;
let streamOutcomeCounter = null;
let uploadCounter = null;
let siteCrawlCounter = null;
let uploadSizeHistogram = null;
let configReloadCounter = null;
let configReloadDurationHistogram = null;
let magicPromptUsageCounter = null;
let feedbackCounter = null;
let feedbackRatingHistogram = null;
let structuredOutputCounter = null;

// Where an answer came from (#3668)
let toolCallsCounter = null;
let toolPolicyDecisionsCounter = null;
let originMismatchCounter = null;
let answerBasisCounter = null;
let sourceActionsCounter = null;

// Text watermark detection (#3331, RAG-1183)
let watermarkDetectionsCounter = null;

// Project working set, knowledge index cache and extraction (#3652)
let projectsActiveGauge = null;
let projectsActiveCharsGauge = null;
let indexCacheHitsCounter = null;
let indexCacheMissesCounter = null;
let indexCacheEvictionsCounter = null;
let indexCacheEntriesGauge = null;
let indexCacheCharsGauge = null;
let stepActivityCacheHitsCounter = null;
let stepActivityCacheMissesCounter = null;
let stepActivityCacheEvictionsCounter = null;
let stepActivityCacheGauge = null;
/** Step-activity cache registered before telemetry was initialised. */
let pendingStepActivityCacheProvider = null;
let indexBuildDurationHistogram = null;
let extractionDurationHistogram = null;
let extractionQueueHistogram = null;
let excerptTurnsCounter = null;
let longFilesCounter = null;
let excerptCacheLookupsCounter = null;
let excerptCacheEntriesGauge = null;
let excerptCacheCharsGauge = null;
let pendingExcerptCacheProvider = null;
let pendingIndexCacheProvider = null;
let runsActiveGauge = null;
let pendingRunsProvider = null;

// Telemetry self-monitoring (#4008)
let telemetryExportFailuresCounter = null;
let telemetryLastSuccessGauge = null;
let buildInfoGauge = null;
let uiThemeGauge = null;
/** Source of the `ihub.ui.theme` gauge (registerUiThemeObserver). */
let uiThemeProvider = null;
let pendingTelemetryStatusProvider = null;

// Operations and product (#4008 P2)
let timeToFirstChunkHistogram = null;
let turnDurationHistogram = null;
let turnsCounter = null;
let toolDurationHistogram = null;
let workflowExecutionsCounter = null;
let userCleanupsCounter = null;
let userCleanupDurationHistogram = null;
let runJobEventsCounter = null;
let chatEventsCounter = null;
let translationDurationHistogram = null;
let chatExportDurationHistogram = null;
let chatExportDownloadsCounter = null;
let governanceAccessesCounter = null;
let translationSegmentsCounter = null;
let translationFindingsCounter = null;
let notificationsCounter = null;
let notificationSourceErrorsCounter = null;
let runJobSweepHistogram = null;
let runJobQueuedHistogram = null;
let runJobStuckGauge = null;
/** Running runs of other holders this process's last sweep saw silent past the takeover time. */
let runJobsStuck = 0;
let runJobPausedGauge = null;
/** Whether unattended runs were paused when this process last read the pause (0 or 1). */
let unattendedPaused = 0;
let workflowDurationHistogram = null;
let workflowNodeDurationHistogram = null;
let hitlWaitHistogram = null;
let llmInflightCounter = null;
let llmQueuedCounter = null;
let outboundDurationHistogram = null;
let outboundTlsErrorsCounter = null;
let dependencyUpGauge = null;
let filesystemUsageGauge = null;
let filesystemLimitGauge = null;
let lockWaitHistogram = null;
let clusterBusTimeoutsCounter = null;
let securityEventsCounter = null;
// content guardrails (#4432)
let guardrailChecksCounter = null;
let guardrailDurationHistogram = null;
let guardrailThreadJobsCounter = null;
let guardrailThreadDurationHistogram = null;
let guardrailBrowserEventsCounter = null;
let guardrailBrowserModelCounter = null;
let guardrailBrowserModelLoadHistogram = null;
// masking (#4434)
let guardrailMaskedCounter = null;
let guardrailWebhookCounter = null;
let guardrailModelCheckCounter = null;
let guardrailModelCheckDurationHistogram = null;
let guardrailModelCheckWaitHistogram = null;
let guardrailEntityDetectionsCounter = null;
let guardrailEntityWaitHistogram = null;
let guardrailEntityLoadHistogram = null;
let guardrailEntityQueueGauge = null;
let guardrailEntityInstallHistogram = null;
let pendingEntityQueueProvider = null;
// automatic model routing (#2900)
let routingDecisionsCounter = null;
let modelFailoversCounter = null;
let modelCircuitOpenGauge = null;
let modelEndpointCallsCounter = null;
let modelEndpointDownCounter = null;
let lookupDecisionsCounter = null;
/** The models whose circuit is open now (`services/routing/modelCircuit.js`). */
let circuitOpenSource = () => [];
let routingDurationHistogram = null;
let routingRoutesCounter = null;
let routingJudgeCounter = null;
let routingReviewsCounter = null;
let routingDetectorErrorsCounter = null;
// guardrail evaluation (#4433)
let guardrailEvalRunsCounter = null;
let guardrailEvalDurationHistogram = null;
let guardrailEvalDetectorDurationHistogram = null;
// redaction app (#4436)
let redactionJobsCounter = null;
let redactionDurationHistogram = null;
let pendingFilesystemProvider = null;

// iFinder browser and project items (#4098, plan 4.8)
let ifinderBrowserRequestsCounter = null;
let ifinderBrowserDurationHistogram = null;
let ifinderProfileConfigFallbacksCounter = null;
let ifinderAddedFiltersCounter = null;
let projectItemsLinkedCounter = null;
let projectItemsUnreadableCounter = null;
let workflowInputSourcesCounter = null;
let workflowSavesCounter = null;
let workflowStartsCounter = null;
let workflowAbandonedCounter = null;
let workflowTriggerFiresCounter = null;
let workflowMailCheckHistogram = null;
let workflowWebhookRejectionsCounter = null;
let taskWebhookCallsCounter = null;
let agentLearningPassesCounter = null;
let agentLearningDurationHistogram = null;
let agentLessonChecksCounter = null;
let agentLessonCheckDurationHistogram = null;
let agentChatIndexCompletionsCounter = null;
let agentChangesCounter = null;
let agentProblemsCounter = null;
let agentOwnerChangesCounter = null;
let modelWaitsCounter = null;
let outageRestartsCounter = null;
let agentWaitingRunsGauge = null;
/** The runs of agents that wait for a person; null while another process counts them. */
let agentWaitingRuns = null;
let agentChangesCleanupHistogram = null;
let agentChatIndexDurationHistogram = null;
let tableQueryQueuedCounter = null;
let tableQueryWaitHistogram = null;
let pdfConversionQueuedCounter = null;
let pdfConversionWaitHistogram = null;
let retentionDeletedCounter = null;
let goalChecksCounter = null;
let agentEndQuestionsCounter = null;
let caseFilesCounter = null;
let goalRunsCounter = null;
let planAmendsCounter = null;

/**
 * Initialize metrics from a meter source. Accepts anything with a
 * `getMeter(name, version)` method - either the global metrics API
 * (@opentelemetry/api `metrics`) or a MeterProvider instance.
 * @param {Object} meterSource - Meter source with `getMeter(name, version)`
 */
export function initializeMetrics(meterSource) {
  if (!meterSource || typeof meterSource.getMeter !== 'function') return;

  const meter = meterSource.getMeter('ihub-apps-genai', '1.0.0');

  // Per-inference token distribution: one record per inference, failed ones included
  inputTokensHistogram = meter.createHistogram('gen_ai.client.inference.operation.input_tokens', {
    description: 'The number of input (prompt) tokens used per inference operation',
    unit: '{token}',
    advice: { explicitBucketBoundaries: TOKEN_USAGE_BUCKETS }
  });
  outputTokensHistogram = meter.createHistogram('gen_ai.client.inference.operation.output_tokens', {
    description: 'The number of output (completion) tokens used per inference operation',
    unit: '{token}',
    advice: { explicitBucketBoundaries: TOKEN_USAGE_BUCKETS }
  });

  // Token consumption: the counters to sum for totals and cost
  tokenUsageCounters = {};
  for (const [field, name, description] of TOKEN_USAGE_COUNTERS) {
    tokenUsageCounters[field] = meter.createCounter(name, { description, unit: '{token}' });
  }

  inferenceDurationHistogram = meter.createHistogram('gen_ai.client.inference.duration', {
    description: 'GenAI client inference operation duration',
    unit: 's',
    advice: { explicitBucketBoundaries: INFERENCE_DURATION_BUCKETS }
  });

  // Create app usage counter
  appUsageCounter = meter.createCounter('ihub.app.usage', {
    description: 'Number of times each app is used',
    unit: '{request}'
  });

  // Create error counter
  errorCounter = meter.createCounter('ihub.errors', {
    description: 'Number of errors by type and context',
    unit: '{error}'
  });

  // Create conversation counter
  conversationCounter = meter.createCounter('ihub.conversations', {
    description: 'Number of conversations and follow-up messages',
    unit: '{message}'
  });

  // Active users (rolling window) - observable gauge populated by ActivityTracker
  activeUsersGauge = meter.createObservableGauge('ihub.active.users', {
    description: 'Number of distinct users active in the rolling window',
    unit: '{user}'
  });

  // Active chats (rolling window) - observable gauge populated by ActivityTracker
  activeChatsGauge = meter.createObservableGauge('ihub.active.chats', {
    description: 'Number of distinct chat sessions active in the rolling window',
    unit: '{chat}'
  });

  // ---- Platform instruments ----

  authEventCounter = meter.createCounter('ihub.auth.events', {
    description: 'Authentication events by provider and outcome',
    unit: '{event}'
  });

  subAgentsStartedCounter = meter.createCounter('ihub.subagents.started', {
    description: 'Sub-agents started by a delegate call, by mode (wait, background)',
    unit: '{subagent}'
  });
  subAgentsRefusedCounter = meter.createCounter('ihub.subagents.refused', {
    description: 'Delegate calls that started no sub-agent, by reason',
    unit: '{call}'
  });
  subAgentQuestionsRefusedCounter = meter.createCounter('ihub.subagents.questions_refused', {
    description:
      'Questions of a sub-agent that were not shown, or answers not passed on, by reason',
    unit: '{question}'
  });
  subAgentsEndedCounter = meter.createCounter('ihub.subagents.ended', {
    description: 'Sub-agents that ended, by end state and mode',
    unit: '{subagent}'
  });
  subAgentDurationHistogram = meter.createHistogram('ihub.subagents.duration', {
    description: 'How long a sub-agent ran, by end state and mode',
    unit: 's',
    advice: { explicitBucketBoundaries: SUB_AGENT_DURATION_BUCKETS }
  });

  rateLimitHitsCounter = meter.createCounter('ihub.ratelimit.hits', {
    description: 'Number of times a request was rate-limited / throttled',
    unit: '{hit}'
  });

  watermarkDetectionsCounter = meter.createCounter('ihub.watermark.detections', {
    description: 'Text watermark detections by the route that decided and their result',
    unit: '{detection}'
  });

  toolPolicyDecisionsCounter = meter.createCounter('ihub.tool_policy.decisions', {
    description:
      'Tool calls a rule or an admin hook decided on, by source (rule, preTool or postTool hook) and outcome',
    unit: '{call}'
  });

  toolCallsCounter = meter.createCounter('ihub.tool.calls', {
    description: 'Search and fetch calls by where they looked and what they came to',
    unit: '{call}'
  });

  originMismatchCounter = meter.createCounter('ihub.answer.origin.mismatch', {
    description: 'Answers whose sources name an origin that the answer basis leaves out',
    unit: '{answer}'
  });

  answerBasisCounter = meter.createCounter('ihub.answer.basis', {
    description: 'Answers by how many kinds of source their basis names',
    unit: '{answer}'
  });

  sourceActionsCounter = meter.createCounter('ihub.source.actions', {
    description: 'Opens of a source document or its details through its integration',
    unit: '{action}'
  });

  structuredOutputCounter = meter.createCounter('ihub.structured_output.validation', {
    description: 'Server-side structured-output validations by outcome',
    unit: '{validation}'
  });

  streamOutcomeCounter = meter.createCounter('ihub.stream.outcome', {
    description: 'Streaming chat outcomes (completed, aborted, ...)',
    unit: '{stream}'
  });

  uploadCounter = meter.createCounter('ihub.upload.requests', {
    description: 'File upload requests by kind and outcome',
    unit: '{upload}'
  });

  siteCrawlCounter = meter.createCounter('ihub.projects.site_crawls', {
    description: 'Website searches of the project URL picker by outcome',
    unit: '{crawl}'
  });

  uploadSizeHistogram = meter.createHistogram('ihub.upload.size', {
    description: 'Size of uploaded files in bytes',
    unit: 'By',
    advice: { explicitBucketBoundaries: BYTE_SIZE_BUCKETS }
  });

  configReloadCounter = meter.createCounter('ihub.config.reload', {
    description: 'Configuration cache reload events',
    unit: '{reload}'
  });

  configReloadDurationHistogram = meter.createHistogram('ihub.config.reload.duration', {
    description: 'Duration of a configuration cache reload',
    unit: 's',
    advice: { explicitBucketBoundaries: SHORT_DURATION_BUCKETS }
  });

  magicPromptUsageCounter = meter.createCounter('ihub.magicprompt.usage', {
    description: 'Number of magic-prompt invocations',
    unit: '{request}'
  });

  feedbackCounter = meter.createCounter('ihub.feedback', {
    description: 'User feedback events bucketed by rating',
    unit: '{event}'
  });

  feedbackRatingHistogram = meter.createHistogram('ihub.feedback.rating', {
    description: 'Distribution of user feedback ratings (1-5)',
    unit: '{rating}',
    advice: { explicitBucketBoundaries: [1, 2, 3, 4, 5] }
  });

  // ---- Project working set, index cache, extraction (#3652) ----

  projectsActiveGauge = meter.createObservableGauge('ihub.projects.active', {
    description:
      'Distinct projects used by a chat turn or a knowledge tool in the window (union across workers)',
    unit: '{project}'
  });

  projectsActiveCharsGauge = meter.createObservableGauge('ihub.projects.active.chars', {
    description:
      'Text characters of the active projects: the index memory the working set needs (about 4.5 bytes each)',
    unit: '{character}'
  });

  indexCacheHitsCounter = meter.createCounter('ihub.knowledge.index.cache.hits', {
    description: 'Knowledge search-index cache hits (per process)',
    unit: '{lookup}'
  });

  indexCacheMissesCounter = meter.createCounter('ihub.knowledge.index.cache.misses', {
    description: 'Knowledge search-index cache misses, each one an index build (per process)',
    unit: '{lookup}'
  });

  indexCacheEvictionsCounter = meter.createCounter('ihub.knowledge.index.cache.evictions', {
    description: 'Knowledge search indexes dropped to stay within the cache limits (per process)',
    unit: '{index}'
  });

  indexCacheEntriesGauge = meter.createObservableGauge('ihub.knowledge.index.cache.entries', {
    description: 'Knowledge search indexes currently cached (per process)',
    unit: '{index}'
  });

  indexCacheCharsGauge = meter.createObservableGauge('ihub.knowledge.index.cache.chars', {
    description: 'Characters the cached knowledge search indexes stand for (per process)',
    unit: '{character}'
  });

  // ---- Project excerpts next to the questions ----

  longFilesCounter = meter.createCounter('ihub.chat.long_files', {
    description:
      'Uploaded files over the limit of their model (maxFileTokens), sent in part or whole',
    unit: '{file}'
  });
  excerptTurnsCounter = meter.createCounter('ihub.knowledge.excerpt.turns', {
    description:
      'Chat turns whose project excerpts stand next to the questions, by outcome: new, repeated (the earlier excerpts cover the question), reset (older excerpts were dropped to make room, so the prompt cache is lost once) or none',
    unit: '{turn}'
  });

  excerptCacheLookupsCounter = meter.createCounter('ihub.knowledge.excerpt.cache.lookups', {
    description:
      'Lookups of what an earlier question found, by outcome: hit or miss, each miss one search (per process)',
    unit: '{lookup}'
  });

  excerptCacheEntriesGauge = meter.createObservableGauge('ihub.knowledge.excerpt.cache.entries', {
    description: 'Questions whose excerpts are currently cached (per process)',
    unit: '{question}'
  });

  excerptCacheCharsGauge = meter.createObservableGauge('ihub.knowledge.excerpt.cache.chars', {
    description: 'Characters of document text the excerpt cache holds (per process)',
    unit: '{character}'
  });

  stepActivityCacheHitsCounter = meter.createCounter('ihub.workflow.step_activity.cache.hits', {
    description: 'Lookups of what the steps of a run did, served from the cache (per process)',
    unit: '{lookup}'
  });

  stepActivityCacheMissesCounter = meter.createCounter('ihub.workflow.step_activity.cache.misses', {
    description: 'Lookups of what the steps of a run did that read the run ledgers (per process)',
    unit: '{lookup}'
  });

  stepActivityCacheEvictionsCounter = meter.createCounter(
    'ihub.workflow.step_activity.cache.evictions',
    {
      description:
        'Runs dropped from the step-activity cache to stay within its limit (per process)',
      unit: '{run}'
    }
  );

  stepActivityCacheGauge = meter.createObservableGauge(
    'ihub.workflow.step_activity.cache.entries',
    {
      description: 'Runs whose step activity is currently cached (per process)',
      unit: '{run}'
    }
  );

  indexBuildDurationHistogram = meter.createHistogram('ihub.knowledge.index.build.duration', {
    description: 'Time to build a knowledge search index (blocks the event loop)',
    unit: 's',
    advice: { explicitBucketBoundaries: WORK_DURATION_BUCKETS }
  });

  extractionDurationHistogram = meter.createHistogram('ihub.extraction.duration', {
    description: 'Time to extract the text of a file, by format',
    unit: 's',
    advice: { explicitBucketBoundaries: WORK_DURATION_BUCKETS }
  });

  extractionQueueHistogram = meter.createHistogram('ihub.extraction.queue.duration', {
    description: 'Time a file waited for a free extraction thread',
    unit: 's',
    advice: { explicitBucketBoundaries: WORK_DURATION_BUCKETS }
  });

  telemetryExportFailuresCounter = meter.createCounter('ihub.telemetry.export.failures', {
    description:
      'Telemetry exports that failed, by signal and reason (per process: sum across workers)',
    unit: '{export}'
  });
  telemetryLastSuccessGauge = meter.createObservableGauge('ihub.telemetry.export.last_success', {
    description:
      'Time of the last successful telemetry export per signal, seconds since the epoch (per process: max across workers)',
    unit: 's'
  });
  buildInfoGauge = meter.createObservableGauge('ihub.build.info', {
    description: 'Always 1; the labels say which version runs and how telemetry is set up',
    unit: '1'
  });
  runsActiveGauge = meter.createObservableGauge('ihub.runs.active', {
    description: 'Runs on the run service in progress now, by run kind and model (per process)',
    unit: '{run}'
  });
  uiThemeGauge = meter.createObservableGauge('ihub.ui.theme', {
    description:
      'Always 1; the labels say which look the UI shows and where its theme comes from (same on every worker: max)',
    unit: '1'
  });

  initializeOperationsInstruments(meter);

  attachStepActivityCacheObserver();
  attachIndexCacheObservers();
  attachExcerptCacheObservers();
  attachRunsObserver();
  attachTelemetryStatusObservers();
  attachFilesystemObservers();
  attachUiThemeObserver();

  logger.info('Telemetry metrics initialized', {
    component: 'Telemetry',
    allowedLabels: [...ALLOWED_METRIC_LABELS]
  });
}

/**
 * Register observable callbacks for the active-users / active-chats gauges.
 * The provider supplies functions that return the current count for the
 * configured rolling window. Pass `getAttributes` (preferred) when the
 * exported attributes need to reflect runtime config changes - the function
 * is called every time the meter observes the gauge. `attributes` (static)
 * is kept for backwards compatibility.
 *
 * @param {Object} provider
 * @param {() => number} provider.getActiveUsers
 * @param {() => number} provider.getActiveChats
 * @param {() => Object} [provider.getAttributes] - Dynamic attributes (e.g. windowMinutes)
 * @param {Object} [provider.attributes] - Static attributes (legacy)
 */
export function registerActivityObservers(provider) {
  if (!activeUsersGauge || !activeChatsGauge || !provider) return;

  const resolveAttrs = () =>
    typeof provider.getAttributes === 'function'
      ? provider.getAttributes()
      : provider.attributes || {};

  activeUsersGauge.addCallback(observableResult => {
    try {
      const value = provider.getActiveUsers() || 0;
      observableResult.observe(value, resolveAttrs());
    } catch (error) {
      logger.warn('Failed to observe active users', {
        component: 'Telemetry',
        error: error.message
      });
    }
  });

  activeChatsGauge.addCallback(observableResult => {
    try {
      const value = provider.getActiveChats() || 0;
      observableResult.observe(value, resolveAttrs());
    } catch (error) {
      logger.warn('Failed to observe active chats', {
        component: 'Telemetry',
        error: error.message
      });
    }
  });
}

/**
 * Register the observable callbacks for the project working-set gauges.
 *
 * @param {Object} provider
 * @param {() => Array<{minutes: number, projects: number, chars: number}>} provider.getWorkingSet
 */
export function registerProjectObservers(provider) {
  if (!projectsActiveGauge || !projectsActiveCharsGauge || !provider) return;
  projectsActiveGauge.addCallback(result => {
    try {
      for (const w of provider.getWorkingSet()) {
        result.observe(w.projects, { 'window.minutes': w.minutes });
      }
    } catch (error) {
      logger.warn('Failed to observe active projects', {
        component: 'Telemetry',
        error: error.message
      });
    }
  });
  projectsActiveCharsGauge.addCallback(result => {
    try {
      for (const w of provider.getWorkingSet()) {
        result.observe(w.chars, { 'window.minutes': w.minutes });
      }
    } catch (error) {
      logger.warn('Failed to observe active project characters', {
        component: 'Telemetry',
        error: error.message
      });
    }
  });
}

/**
 * Register the observable callbacks for the index-cache size gauges.
 *
 * @param {Object} provider
 * @param {() => {entries: number, chars: number}} provider.getStats
 */
export function registerIndexCacheObservers(provider) {
  if (!provider) return;
  // The cache module is loaded before telemetry is initialised: keep the
  // provider and attach it as soon as the gauges exist.
  pendingIndexCacheProvider = provider;
  attachIndexCacheObservers();
}

function attachIndexCacheObservers() {
  const provider = pendingIndexCacheProvider;
  if (!provider || !indexCacheEntriesGauge || !indexCacheCharsGauge) return;
  pendingIndexCacheProvider = null;
  indexCacheEntriesGauge.addCallback(result => result.observe(provider.getStats().entries));
  indexCacheCharsGauge.addCallback(result => result.observe(provider.getStats().chars));
}

/**
 * Register what the excerpt-cache gauges read, like the index-cache provider.
 *
 * @param {{getStats: () => {entries: number, chars: number}}} provider
 */
export function registerExcerptCacheObservers(provider) {
  if (!provider) return;
  pendingExcerptCacheProvider = provider;
  attachExcerptCacheObservers();
}

function attachExcerptCacheObservers() {
  const provider = pendingExcerptCacheProvider;
  if (!provider || !excerptCacheEntriesGauge || !excerptCacheCharsGauge) return;
  pendingExcerptCacheProvider = null;
  excerptCacheEntriesGauge.addCallback(result => result.observe(provider.getStats().entries));
  excerptCacheCharsGauge.addCallback(result => result.observe(provider.getStats().chars));
}

/** What the excerpts of a turn's question were (`ihub.knowledge.excerpt.turns`). */
export const EXCERPT_OUTCOMES = Object.freeze(['new', 'repeated', 'reset', 'none']);

/**
 * Count a chat turn whose project excerpts stand next to the questions.
 * @param {'new'|'repeated'|'reset'|'none'} outcome
 */
export function recordExcerptTurn(outcome) {
  if (!EXCERPT_OUTCOMES.includes(outcome)) return;
  excerptTurnsCounter?.add(1, filterMetricLabels({ 'excerpt.outcome': outcome }));
}

/**
 * How a file over the limit of its model was sent (`longFileLimit.js`): in part, or whole because
 * of the app's own task (`whole_app`) or because the model could not read the rest
 * (`whole_unreadable`).
 */
export const LONG_FILE_OUTCOMES = Object.freeze(['part', 'whole_app', 'whole_unreadable']);

/**
 * Count the files of a turn that are longer than the model's `maxFileTokens`.
 * @param {string} outcome - One of {@link LONG_FILE_OUTCOMES}
 * @param {number} files
 */
export function recordLongFiles(outcome, files) {
  if (!files || !LONG_FILE_OUTCOMES.includes(outcome)) return;
  longFilesCounter?.add(files, filterMetricLabels({ 'long_file.outcome': outcome }));
}

/**
 * Count a lookup of what an earlier question found.
 * @param {'hit'|'miss'} outcome
 */
export function recordExcerptCacheLookup(outcome) {
  if (outcome !== 'hit' && outcome !== 'miss') return;
  excerptCacheLookupsCounter?.add(1, filterMetricLabels({ 'excerpt.outcome': outcome }));
}

/**
 * Register the provider of the active-runs gauge (`ihub.runs.active`): the
 * runs on the run service in progress in this process, one entry per run
 * kind and model. Kept until the gauge exists, like the index-cache provider.
 *
 * @param {Object} provider
 * @param {() => Array<{kind: string, model: string, count: number}>} provider.getActiveRuns
 */
export function registerRunObservers(provider) {
  if (!provider) return;
  pendingRunsProvider = provider;
  attachRunsObserver();
}

function attachRunsObserver() {
  const provider = pendingRunsProvider;
  if (!provider || !runsActiveGauge) return;
  pendingRunsProvider = null;
  runsActiveGauge.addCallback(result => {
    try {
      for (const { kind, model, count } of provider.getActiveRuns()) {
        result.observe(
          count,
          filterMetricLabels({ 'run.kind': kind, 'gen_ai.request.model': model })
        );
      }
    } catch (error) {
      logger.warn('Failed to observe active runs', {
        component: 'Telemetry',
        error: error.message
      });
    }
  });
}

/**
 * Register the size of the step-activity cache of the plan route.
 *
 * @param {{getSize: () => number}} provider
 */
export function registerStepActivityCacheObserver(provider) {
  if (!provider) return;
  pendingStepActivityCacheProvider = provider;
  attachStepActivityCacheObserver();
}

function attachStepActivityCacheObserver() {
  const provider = pendingStepActivityCacheProvider;
  if (!provider || !stepActivityCacheGauge) return;
  pendingStepActivityCacheProvider = null;
  stepActivityCacheGauge.addCallback(result => result.observe(provider.getSize()));
}

/**
 * Count a lookup in the step-activity cache or an eviction from it.
 * @param {'hit'|'miss'|'eviction'} outcome
 */
export function recordStepActivityCacheEvent(outcome) {
  const counters = {
    hit: stepActivityCacheHitsCounter,
    miss: stepActivityCacheMissesCounter,
    eviction: stepActivityCacheEvictionsCounter
  };
  counters[outcome]?.add(1);
}

/**
 * Count an index-cache lookup or eviction.
 * @param {'hit'|'miss'|'eviction'} outcome
 * @param {number} [count=1]
 */
export function recordIndexCacheEvent(outcome, count = 1) {
  const counters = {
    hit: indexCacheHitsCounter,
    miss: indexCacheMissesCounter,
    eviction: indexCacheEvictionsCounter
  };
  const counter = counters[outcome];
  if (counter && count > 0) counter.add(count);
}

/** @param {number} durationSeconds */
export function recordIndexBuildDuration(durationSeconds) {
  if (indexBuildDurationHistogram && Number.isFinite(durationSeconds)) {
    indexBuildDurationHistogram.record(durationSeconds);
  }
}

/**
 * @param {string} format - Short, bounded format name (`pdf`, `docx`, `text`, ...)
 * @param {number} durationSeconds
 */
export function recordExtractionDuration(format, durationSeconds) {
  if (extractionDurationHistogram && Number.isFinite(durationSeconds)) {
    extractionDurationHistogram.record(durationSeconds, { format });
  }
}

/**
 * Record the time a file waited for a free extraction thread (#3649).
 * @param {number} waitSeconds
 */
export function recordExtractionQueueWait(waitSeconds) {
  if (extractionQueueHistogram && Number.isFinite(waitSeconds)) {
    extractionQueueHistogram.record(waitSeconds);
  }
}

/**
 * `[usage field, counter name, description, per-modality]` of the
 * `gen_ai.client.inference.usage.*` counters. The cache and reasoning counters
 * count subsets of the input and output counters.
 */
const TOKEN_USAGE_COUNTERS = [
  [
    'inputTokens',
    'gen_ai.client.inference.usage.input_tokens',
    'The number of input (prompt) tokens used, including cached tokens',
    true
  ],
  [
    'outputTokens',
    'gen_ai.client.inference.usage.output_tokens',
    'The number of output (completion) tokens used, including reasoning tokens',
    true
  ],
  [
    'cacheReadTokens',
    'gen_ai.client.inference.usage.cache_read.input_tokens',
    'The number of input tokens served from a provider-managed cache',
    true
  ],
  [
    'cacheWriteTokens',
    'gen_ai.client.inference.usage.cache_write.input_tokens',
    'The number of input tokens written to a provider-managed cache',
    true
  ],
  [
    'reasoningTokens',
    'gen_ai.client.inference.usage.reasoning.output_tokens',
    'The number of output tokens used for reasoning',
    false
  ]
];

/** @returns {number|undefined} A finite, non-negative token count, else undefined. */
function tokenCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * Record the tokens of one inference operation.
 *
 * - `gen_ai.client.inference.operation.input_tokens` / `.output_tokens`: one
 *   record each per inference, failed ones included; `0` when the provider
 *   reported no usage. A failure carries `error.type`.
 * - `gen_ai.client.inference.usage.*` counters: only known, strictly positive
 *   counts. The providers do not report the modality of their tokens, so it is
 *   `unknown` (the reasoning counter has no modality).
 *
 * @param {Object} attributes - The call's metric labels; never `span.attributes`
 * @param {Object} [usage] - inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
 *   reasoningTokens (or the OpenAI `prompt_tokens` / `completion_tokens`)
 * @param {unknown} [error] - The failure, mapped to `error.type` by `errorTypeOf`
 */
export function recordInferenceTokens(attributes, usage, error = null) {
  if (!inputTokensHistogram) return;

  try {
    // Filter to the low-cardinality allow-list: an unbounded key (a
    // conversation id, a token count) belongs on the span, never on a series.
    const baseAttrs = filterMetricLabels(attributes);
    const errorType = errorTypeOf(error);
    if (errorType) baseAttrs['error.type'] = errorType;

    const counts = {
      ...usage,
      inputTokens: tokenCount(usage?.inputTokens ?? usage?.prompt_tokens),
      outputTokens: tokenCount(usage?.outputTokens ?? usage?.completion_tokens)
    };

    inputTokensHistogram.record(counts.inputTokens ?? 0, baseAttrs);
    outputTokensHistogram.record(counts.outputTokens ?? 0, baseAttrs);

    for (const [field, , , perModality] of TOKEN_USAGE_COUNTERS) {
      const value = tokenCount(counts[field]);
      if (!value) continue;
      tokenUsageCounters[field].add(
        value,
        perModality ? { ...baseAttrs, 'gen_ai.token.modality': 'unknown' } : baseAttrs
      );
    }
  } catch (err) {
    logger.warn('Failed to record token usage', { component: 'Telemetry', error: err.message });
  }
}

/**
 * Record `gen_ai.client.inference.duration`.
 * @param {number} durationSeconds - Duration in seconds
 * @param {Object} attributes - The call's metric labels (operation, provider, model, app);
 *   never `span.attributes`, which a sampled-out span does not have
 * @param {unknown} [error] - The failure, mapped to `error.type` by `errorTypeOf`
 */
export function recordInferenceDuration(durationSeconds, attributes, error = null) {
  if (!inferenceDurationHistogram) return;

  try {
    // Same allow-list as recordInferenceTokens: only low-cardinality labels.
    const metricAttributes = filterMetricLabels(attributes);

    // A failed call carries its `error.type` (a closed code, never the message).
    const errorType = errorTypeOf(error);
    if (errorType) metricAttributes['error.type'] = errorType;

    inferenceDurationHistogram.record(durationSeconds, metricAttributes);
  } catch (err) {
    logger.warn('Failed to record inference duration', {
      component: 'Telemetry',
      error: err.message
    });
  }
}

/**
 * Record app usage metric. user.id is intentionally NOT a label - in a
 * deployment with many users it explodes Prometheus cardinality. Per-user
 * lookups belong in usage records, and a span names a user only through
 * `telemetry/identity.js` (pseudonymised by default); the counter only carries app.id and the
 * already-resolved gen-ai dimensions.
 *
 * @param {string} appId - Application ID
 * @param {string} userId - Ignored as a metric label, kept for API compat
 * @param {Object} additionalAttributes - Extra attributes (filtered through allow-list)
 */
export function recordAppUsage(appId, userId = null, additionalAttributes = {}) {
  if (!appUsageCounter) return;

  try {
    const attributes = filterMetricLabels({
      'app.id': appId,
      ...additionalAttributes
    });

    appUsageCounter.add(1, attributes);
  } catch (error) {
    logger.warn('Failed to record app usage', { component: 'Telemetry', error: error.message });
  }
  // userId is intentionally unused on the metric; reference for linters
  void userId;
}

/**
 * Record error metric
 * @param {string} errorType - Error type
 * @param {string} context - Error context (e.g., 'llm_call', 'tool_execution', 'validation')
 * @param {Object} additionalAttributes - Additional attributes
 */
export function recordError(errorType, context, additionalAttributes = {}) {
  if (!errorCounter) return;

  try {
    const attributes = filterMetricLabels({
      'error.type': errorType,
      'error.context': context,
      ...additionalAttributes
    });

    errorCounter.add(1, attributes);
  } catch (error) {
    logger.warn('Failed to record error metric', { component: 'Telemetry', error: error.message });
  }
}

/**
 * Record conversation metric. The conversation id is NOT a label - it would
 * create a brand new time series for every chat session and explode
 * Prometheus storage. Aggregations (count, follow-up ratio) work fine
 * without it. The id is still attached to the span where you can drill in.
 *
 * @param {string} conversationId - Ignored as a label, kept for API compat
 * @param {boolean} isFollowUp - Whether this is a follow-up message
 * @param {Object} additionalAttributes - Extra attributes (filtered)
 */
export function recordConversation(conversationId, isFollowUp = false, additionalAttributes = {}) {
  if (!conversationCounter) return;

  try {
    const attributes = filterMetricLabels({
      'conversation.is_follow_up': isFollowUp,
      ...additionalAttributes
    });

    conversationCounter.add(1, attributes);
  } catch (error) {
    logger.warn('Failed to record conversation metric', {
      component: 'Telemetry',
      error: error.message
    });
  }
  void conversationId;
}

// ---- Platform instrument helpers ----

/**
 * Record an authentication event.
 * @param {string} provider - 'oidc' | 'local' | 'jwt' | 'proxy' | 'ldap' | 'ntlm' | ...
 * @param {string} event - 'login_success' | 'login_failure' | 'token_validated' |
 *                         'token_invalid' | 'token_expired' | 'logout' |
 *                         'token_issued' | 'token_issue_failed' (a token iHub hands out,
 *                         e.g. to the iFinder search page) |
 *                         'password_change' | 'password_change_failure' (a local user
 *                         changing their own password)
 */
export function recordAuthEvent(provider, event) {
  if (!authEventCounter) return;
  try {
    authEventCounter.add(
      1,
      filterMetricLabels({
        'auth.provider': inSet(provider, AUTH_PROVIDERS),
        'auth.event': inSet(event, AUTH_EVENTS)
      })
    );
  } catch (error) {
    logger.warn('Failed to record auth event', { component: 'Telemetry', error: error.message });
  }
}

/** The auth providers and events `ihub.auth.events` knows; anything else is `other`. */
const AUTH_PROVIDERS = new Set([
  'local',
  'ldap',
  'oidc',
  'ntlm',
  'proxy',
  'teams',
  'jwt',
  'oauth',
  'anonymous',
  'ifinder',
  'unknown'
]);
const AUTH_EVENTS = new Set([
  'login_success',
  'login_failure',
  'logout',
  'token_validated',
  'token_invalid',
  'token_expired',
  'embed_login_success',
  'token_issued',
  'token_issue_failed',
  'token_denied',
  'password_change',
  'password_change_failure'
]);

/** Seconds: a sub-agent runs from a few seconds to its time limit of some minutes. */
const SUB_AGENT_DURATION_BUCKETS = [1, 5, 15, 30, 60, 120, 300, 600, 1800, 3600];

/** How a sub-agent runs: its parent waits for it, or it goes on after the answer. */
export const SUB_AGENT_MODES = Object.freeze(['wait', 'background']);
const SUB_AGENT_MODE_SET = new Set(SUB_AGENT_MODES);

/** The end states of a sub-agent (`services/delegation/report.js`). */
const SUB_AGENT_STATES = new Set(['completed', 'rounds', 'tokens', 'time', 'stopped', 'failed']);

/** Why a delegate call started no sub-agent (`services/delegation/childRun.js`). */
export const SUB_AGENT_REFUSALS = Object.freeze([
  'unavailable',
  'depth',
  'task_rejected',
  'duplicate_task',
  'agent_paused',
  'level_off',
  'per_answer',
  'per_answer_tokens',
  'per_user',
  'per_model',
  'installation',
  'background_not_allowed',
  'background_outside_content',
  'file_not_allowed'
]);
const SUB_AGENT_REFUSAL_SET = new Set(SUB_AGENT_REFUSALS);

function subAgentWarn(message, error) {
  logger.warn(message, { component: 'Telemetry', error: error.message });
}

/**
 * Count a sub-agent that started (`ihub.subagents.started`).
 * @param {string} mode - one of {@link SUB_AGENT_MODES}
 */
export function recordSubAgentStarted(mode) {
  if (!subAgentsStartedCounter) return;
  try {
    subAgentsStartedCounter.add(
      1,
      filterMetricLabels({ 'ihub.subagent.mode': inSet(mode, SUB_AGENT_MODE_SET) })
    );
  } catch (error) {
    subAgentWarn('Failed to record a started sub-agent', error);
  }
}

/**
 * Count a delegate call that started no sub-agent (`ihub.subagents.refused`).
 * @param {string} reason - one of {@link SUB_AGENT_REFUSALS}
 */
export function recordSubAgentRefused(reason) {
  if (!subAgentsRefusedCounter) return;
  try {
    subAgentsRefusedCounter.add(
      1,
      filterMetricLabels({ 'ihub.subagent.refusal': inSet(reason, SUB_AGENT_REFUSAL_SET) })
    );
  } catch (error) {
    subAgentWarn('Failed to record a refused sub-agent', error);
  }
}

/** Why a sub-agent's question was not shown, or its answer not passed on. */
export const SUB_AGENT_QUESTION_REFUSALS = Object.freeze(['secret', 'answer_secret']);
const SUB_AGENT_QUESTION_REFUSAL_SET = new Set(SUB_AGENT_QUESTION_REFUSALS);

/**
 * Count a question of a sub-agent that asked for a secret and was not shown
 * (`secret`), or an answer that held a secret of the installation and was not
 * passed on (`answer_secret`): `ihub.subagents.questions_refused`.
 * @param {string} reason - one of {@link SUB_AGENT_QUESTION_REFUSALS}
 */
export function recordSubAgentQuestionRefused(reason) {
  if (!subAgentQuestionsRefusedCounter) return;
  try {
    subAgentQuestionsRefusedCounter.add(
      1,
      filterMetricLabels({
        'ihub.subagent.question_refusal': inSet(reason, SUB_AGENT_QUESTION_REFUSAL_SET)
      })
    );
  } catch (error) {
    subAgentWarn('Failed to record a refused sub-agent question', error);
  }
}

/**
 * Count a sub-agent that ended and how long it ran (`ihub.subagents.ended`,
 * `ihub.subagents.duration`).
 * @param {string} state - its end state
 * @param {string} mode - one of {@link SUB_AGENT_MODES}
 * @param {number} durationSeconds
 */
export function recordSubAgentEnded(state, mode, durationSeconds) {
  if (!subAgentsEndedCounter) return;
  try {
    const labels = filterMetricLabels({
      'ihub.subagent.state': inSet(state, SUB_AGENT_STATES),
      'ihub.subagent.mode': inSet(mode, SUB_AGENT_MODE_SET)
    });
    subAgentsEndedCounter.add(1, labels);
    if (Number.isFinite(durationSeconds) && durationSeconds >= 0) {
      subAgentDurationHistogram?.record(durationSeconds, labels);
    }
  } catch (error) {
    subAgentWarn('Failed to record an ended sub-agent', error);
  }
}

/**
 * Record a rate-limit / throttler hit.
 * @param {string} scope - 'http' | 'llm' | 'tool'
 * @param {string} route - express path or model id (low cardinality only)
 */
export function recordRateLimitHit(scope, route) {
  if (!rateLimitHitsCounter) return;
  try {
    rateLimitHitsCounter.add(
      1,
      filterMetricLabels({ 'ratelimit.scope': scope, 'ratelimit.route': route })
    );
  } catch (error) {
    logger.warn('Failed to record rate limit hit', {
      component: 'Telemetry',
      error: error.message
    });
  }
}

/**
 * Record a streaming-chat outcome.
 * @param {string} outcome - 'completed' | 'aborted' | 'timeout' | 'error'
 * @param {Object} extra - additional dimensions filtered through the allow-list
 */
export function recordStreamOutcome(outcome, extra = {}) {
  if (!streamOutcomeCounter) return;
  try {
    streamOutcomeCounter.add(1, filterMetricLabels({ 'stream.outcome': outcome, ...extra }));
  } catch (error) {
    logger.warn('Failed to record stream outcome', {
      component: 'Telemetry',
      error: error.message
    });
  }
}

/**
 * Record the outcome of a server-side structured-output validation.
 * @param {string} outcome - 'valid' | 'valid_after_retry' | 'invalid' | 'skipped'
 * @param {Object} extra - additional dimensions filtered through the allow-list
 *   (`structured_output.source`: 'app' | 'request', `app.id`, `gen_ai.request.model`)
 */
export function recordStructuredOutputValidation(outcome, extra = {}) {
  if (!structuredOutputCounter) return;
  try {
    structuredOutputCounter.add(
      1,
      filterMetricLabels({ 'structured_output.outcome': outcome, ...extra })
    );
  } catch (error) {
    logger.warn('Failed to record structured output validation', {
      component: 'Telemetry',
      error: error.message
    });
  }
}

/**
 * Record a file upload event and (optionally) its size.
 * @param {string} kind - 'chat' | 'admin_asset' | 'admin_backup' | 'ocr' | ...
 * @param {string} outcome - 'accepted' | 'rejected_size' | 'rejected_mime' | 'rejected_other'
 * @param {number} [sizeBytes] - File size in bytes; recorded into the size histogram if numeric
 */
export function recordUpload(kind, outcome, sizeBytes) {
  if (!uploadCounter) return;
  try {
    const labels = filterMetricLabels({ 'upload.kind': kind, 'upload.outcome': outcome });
    uploadCounter.add(1, labels);
    if (typeof sizeBytes === 'number' && sizeBytes >= 0 && uploadSizeHistogram) {
      uploadSizeHistogram.record(sizeBytes, labels);
    }
  } catch (error) {
    logger.warn('Failed to record upload', { component: 'Telemetry', error: error.message });
  }
}

/** How a website search of the project URL picker can end. */
export const SITE_CRAWL_OUTCOMES = Object.freeze([
  'complete',
  'stopped_early',
  'blocked',
  'cancelled',
  'expired',
  'error'
]);

/**
 * Record a website search of the project URL picker.
 *
 * @param {string} outcome - One of {@link SITE_CRAWL_OUTCOMES}; `stopped_early`:
 *   the page or time limit ended it, and it can be continued
 * @param {{continued?: boolean}} [options] - It continued an earlier search
 */
export function recordSiteCrawl(outcome, { continued = false } = {}) {
  if (!siteCrawlCounter) return;
  try {
    siteCrawlCounter.add(
      1,
      filterMetricLabels({
        'crawl.outcome': SITE_CRAWL_OUTCOMES.includes(outcome) ? outcome : 'error',
        'crawl.continued': continued ? 'true' : 'false'
      })
    );
  } catch (error) {
    logger.warn('Failed to record a site crawl', { component: 'Telemetry', error: error.message });
  }
}

/**
 * Record a configuration cache reload.
 * @param {string} configFile - logical file id (e.g. 'config/platform.json')
 * @param {number} durationSeconds - how long the reload took
 * @param {Error} [error]
 */
export function recordConfigReload(configFile, durationSeconds, error = null) {
  const labels = filterMetricLabels({
    'config.file': configFile,
    'error.type': error ? error.name || 'Error' : undefined
  });
  if (configReloadCounter) {
    try {
      configReloadCounter.add(1, labels);
    } catch (err) {
      logger.warn('Failed to record config reload', { component: 'Telemetry', error: err.message });
    }
  }
  if (configReloadDurationHistogram && typeof durationSeconds === 'number') {
    try {
      configReloadDurationHistogram.record(durationSeconds, labels);
    } catch (err) {
      logger.warn('Failed to record config reload duration', {
        component: 'Telemetry',
        error: err.message
      });
    }
  }
}

/**
 * Record a magic-prompt invocation. Token totals already flow through the
 * gen_ai.client.inference.usage.* counters via the LLM instrumentation; this
 * counter is just for "how often is magic prompt being used per app."
 * @param {string} appId
 * @param {Object} extra
 */
export function recordMagicPromptUsage(appId, extra = {}) {
  if (!magicPromptUsageCounter) return;
  try {
    magicPromptUsageCounter.add(1, filterMetricLabels({ 'app.id': appId, ...extra }));
  } catch (error) {
    logger.warn('Failed to record magic prompt usage', {
      component: 'Telemetry',
      error: error.message
    });
  }
}

/**
 * Record a user feedback event.
 * @param {string} appId
 * @param {number} rating - numeric 1-5
 */
export function recordFeedbackEvent(appId, rating, { modelId = null } = {}) {
  if (!feedbackCounter) return;
  try {
    let label = 'unknown';
    let numeric = null;
    if (typeof rating === 'number' && Number.isFinite(rating)) {
      numeric = Math.max(1, Math.min(5, Math.ceil(rating)));
      label = String(numeric);
    }
    // The model id comes from the client: the caller passes it only when it
    // is a configured model, anything else is `other`.
    const labels = filterMetricLabels({
      'app.id': appId,
      'feedback.rating': label,
      'gen_ai.request.model': modelId ? configLabel(modelId) : 'other',
      'ihub.surface': 'chat'
    });
    feedbackCounter.add(1, labels);
    if (numeric !== null && feedbackRatingHistogram) {
      feedbackRatingHistogram.record(numeric, filterMetricLabels({ 'app.id': appId }));
    }
  } catch (error) {
    logger.warn('Failed to record feedback event', {
      component: 'Telemetry',
      error: error.message
    });
  }
}

// ---- Where an answer came from (#3668) -------------------------------------
// Every label is a member of a closed set; a value outside it is recorded as
// the neutral one, so the series count stays bounded whatever a caller passes.

const TOOL_ORIGINS = new Set([
  'project',
  'web',
  'ifinder',
  'iassistant',
  'documents',
  'chats',
  'integration',
  'none'
]);
const TOOL_OUTCOMES = new Set(['results', 'empty', 'error', 'unknown']);
const SOURCE_ACTIONS = new Set(['content', 'details']);
const MAX_PROVIDER_LABEL = 64;

/**
 * Record one search or fetch call: where it looked (the server's own
 * `activityOrigin`; `none` for a call it could not place, which on a built-in
 * tool is a classifier gap) and what it came to.
 * @param {string|undefined} origin - an activity origin
 * @param {'results'|'empty'|'error'|'unknown'} outcome
 */
export function recordToolCall(origin, outcome) {
  if (!toolCallsCounter) return;
  try {
    toolCallsCounter.add(
      1,
      filterMetricLabels({
        'tool.origin': TOOL_ORIGINS.has(origin) ? origin : 'none',
        'tool.outcome': TOOL_OUTCOMES.has(outcome) ? outcome : 'unknown'
      })
    );
  } catch (error) {
    logger.warn('Failed to record tool call', { component: 'Telemetry', error: error.message });
  }
}

const WATERMARK_ROUTES = new Set(['model', 'gateway']);
const WATERMARK_STATUSES = new Set([
  'detected',
  'not_detected',
  'too_short',
  'unavailable',
  'not_configured'
]);

/**
 * Record one text watermark detection: the route whose verdict decided (`none`
 * when no route gave one) and the result. Never the text, a key or a model.
 * @param {'model'|'gateway'|null|undefined} route
 * @param {string} status - a `WATERMARK_STATUS` value
 */
export function recordWatermarkDetection(route, status) {
  if (!watermarkDetectionsCounter) return;
  try {
    watermarkDetectionsCounter.add(
      1,
      filterMetricLabels({
        'ihub.watermark.route': WATERMARK_ROUTES.has(route) ? route : 'none',
        'ihub.watermark.status': WATERMARK_STATUSES.has(status) ? status : 'unavailable'
      })
    );
  } catch (error) {
    logger.warn('Failed to record watermark detection', {
      component: 'Telemetry',
      error: error.message
    });
  }
}

/** Record an answer whose sources name an origin its basis leaves out (the footer and the timeline disagree). */
export function recordAnswerOriginMismatch() {
  if (!originMismatchCounter) return;
  try {
    originMismatchCounter.add(1);
  } catch (error) {
    logger.warn('Failed to record origin mismatch', {
      component: 'Telemetry',
      error: error.message
    });
  }
}

/** The bucket of an answer by its number of source kinds: `0` (none), `1`, `2`, `3+`. */
function kindsBucketOf(kinds) {
  if (!Number.isInteger(kinds) || kinds <= 0) return '0';
  if (kinds >= 3) return '3+';
  return String(kinds);
}

/**
 * Record an answer by how many kinds of source its basis names.
 * @param {number} kinds - non-model source kinds in the basis. `0` means no named
 *   source kind: the model's own knowledge, or a passthrough answer that used none.
 */
export function recordAnswerBasis(kinds) {
  if (!answerBasisCounter) return;
  try {
    answerBasisCounter.add(1, filterMetricLabels({ 'answer.kinds_bucket': kindsBucketOf(kinds) }));
  } catch (error) {
    logger.warn('Failed to record answer basis', { component: 'Telemetry', error: error.message });
  }
}

/**
 * Record that a user opened a source's content or details through its integration.
 * The server sees the document request, not which button caused it, so a
 * preview and a download are both `content`.
 * @param {string} provider - a category, never an instance id: the integration's catalog
 *   definition, the id of a built-in provider, or `unknown` (see `documentProviderCategory`).
 *   The length bound below is a last defence, not what keeps the set small.
 * @param {'content'|'details'} action
 */
export function recordSourceAction(provider, action) {
  if (!sourceActionsCounter) return;
  try {
    sourceActionsCounter.add(
      1,
      filterMetricLabels({
        'source.provider':
          typeof provider === 'string' && provider
            ? provider.slice(0, MAX_PROVIDER_LABEL)
            : 'unknown',
        'source.action': SOURCE_ACTIONS.has(action) ? action : 'content'
      })
    );
  } catch (error) {
    logger.warn('Failed to record source action', { component: 'Telemetry', error: error.message });
  }
}

/**
 * Count a failed telemetry export.
 *
 * @param {string} signal - `traces`, `metrics` or `logs`
 * @param {string} reason - From `EXPORT_FAILURE_REASONS` (`exportStatus.js`)
 */
export function recordTelemetryExportFailure(signal, reason) {
  if (!telemetryExportFailuresCounter) return;
  try {
    telemetryExportFailuresCounter.add(1, {
      'telemetry.signal': TELEMETRY_SIGNALS.has(signal) ? signal : 'unknown',
      'error.type': typeof reason === 'string' ? reason.slice(0, 32) : 'unknown'
    });
  } catch (error) {
    logger.warn('Failed to record telemetry export failure', {
      component: 'Telemetry',
      error: error.message
    });
  }
}

const TELEMETRY_SIGNALS = new Set(['traces', 'metrics', 'logs']);

/**
 * Register the sources of `ihub.telemetry.export.last_success` and
 * `ihub.build.info`. Works before or after `initializeMetrics`.
 *
 * @param {Object} provider
 * @param {() => Array<[string, number]>} provider.lastSuccess - `[signal, epochSeconds]` pairs
 * @param {() => {version: string, provider: string}} provider.buildInfo
 */
export function registerTelemetryStatusObservers(provider) {
  pendingTelemetryStatusProvider = provider;
  attachTelemetryStatusObservers();
}

function attachTelemetryStatusObservers() {
  const provider = pendingTelemetryStatusProvider;
  if (!provider || !telemetryLastSuccessGauge || !buildInfoGauge) return;
  telemetryLastSuccessGauge.addCallback(result => {
    try {
      for (const [signal, seconds] of provider.lastSuccess()) {
        result.observe(seconds, { 'telemetry.signal': signal });
      }
    } catch (error) {
      logger.warn('Failed to observe telemetry export status', {
        component: 'Telemetry',
        error: error.message
      });
    }
  });
  buildInfoGauge.addCallback(result => {
    try {
      const info = provider.buildInfo();
      result.observe(1, {
        'service.version': info.version,
        'telemetry.provider': info.provider,
        'telemetry.enabled': 'true'
      });
    } catch (error) {
      logger.warn('Failed to observe build info', { component: 'Telemetry', error: error.message });
    }
  });
}

// ---- Operations and product (#4008 P2) -------------------------------------

/** A whole turn, seconds: a short answer to several tool rounds. */
const TURN_DURATION_BUCKETS = [0.25, 0.5, 1, 2.5, 5, 10, 20, 40, 80, 160, 320, 640];
/** An evaluation run: patterns take well under a second, an entity model or NER service minutes. */
const GUARDRAIL_EVAL_DURATION_BUCKETS = [0.1, 0.5, 1, 5, 15, 30, 60, 120, 300, 600, 1200, 3600];

/** Waits for a human, seconds: a minute to a week. */
const HITL_WAIT_BUCKETS = [60, 300, 900, 3600, 14400, 43200, 86400, 259200, 604800];

const SURFACE_SET = new Set(SURFACES);
const CHANNEL_SET = new Set(CLIENT_CHANNELS);

/** How a turn ended, as the user saw it. */
export const TURN_OUTCOMES = Object.freeze([
  'ok',
  'error',
  'quota',
  'rate_limited',
  'aborted',
  'empty',
  'tool_degraded'
]);
const TURN_OUTCOME_SET = new Set(TURN_OUTCOMES);

/**
 * How a segment of a workflow run ended. `paused`: it waits for a person;
 * `interrupted`: the segment stopped without an end of the run (the server
 * shut down, another process took the run over), which goes on elsewhere.
 */
const WORKFLOW_OUTCOMES = new Set(['completed', 'failed', 'cancelled', 'paused', 'interrupted']);
const NODE_OUTCOMES = new Set(['ok', 'error', 'cancelled']);

/**
 * What started a workflow run (`ihub.workflow.started_by`); else `other`.
 * `test`: a test run from the workflow editor; `api`: a program with its own
 * credentials.
 */
export const WORKFLOW_STARTS = Object.freeze([
  'person',
  'schedule',
  'webhook',
  'mail',
  'mcp',
  'a2a',
  'api',
  'test',
  'other'
]);
const WORKFLOW_START_SET = new Set(WORKFLOW_STARTS);

/** Whose workflow was saved (`ihub.workflow.scope`): a person's own, or one an admin offers. */
export const WORKFLOW_SCOPES = Object.freeze(['personal', 'admin']);
const WORKFLOW_SCOPE_SET = new Set(WORKFLOW_SCOPES);

/** What a save did (`ihub.workflow.save`). */
export const WORKFLOW_SAVES = Object.freeze(['created', 'changed']);
const WORKFLOW_SAVE_SET = new Set(WORKFLOW_SAVES);

/**
 * How a saved workflow was built (`ihub.workflow.built_by`): `chat` = with the
 * conversation in the editor, `list` = by hand, `converted` = from an old
 * workflow, `plan` = from an agent's plan, `copy` = a duplicate; `other` = not
 * said (an upload, a program).
 */
export const WORKFLOW_BUILDERS = Object.freeze([
  'chat',
  'list',
  'converted',
  'plan',
  'copy',
  'other'
]);
const WORKFLOW_BUILDER_SET = new Set(WORKFLOW_BUILDERS);

/** How a cleanup after a deleted user ended, and what started it. */
export const USER_CLEANUP_OUTCOMES = Object.freeze(['completed', 'failed', 'skipped']);
export const USER_CLEANUP_TRIGGERS = Object.freeze(['delete', 'retry']);
const USER_CLEANUP_OUTCOME_SET = new Set(USER_CLEANUP_OUTCOMES);
const USER_CLEANUP_TRIGGER_SET = new Set(USER_CLEANUP_TRIGGERS);

/**
 * What happened to a run in the run executor: admitted, refused over the
 * quota, claimed, ended (done, failed, cancelled), started to wait, settled as
 * interrupted after its process ended, a claim recovered behind a fence by the
 * sweep, a slot nobody held freed, put back at a shutdown, picked up again
 * after its process ended or put it back.
 */
export const RUN_JOB_EVENTS = Object.freeze([
  'admitted',
  'refused',
  'claimed',
  'done',
  'failed',
  'cancelled',
  'waiting',
  'interrupted',
  'recovered',
  'slot_freed',
  'released',
  'picked_up',
  // The takeover (`RunExecutor`, `fencing.js`): a silent holder's job was
  // taken over; a holder found at a chokepoint that it was taken over; and
  // such a holder had a model call out after its last check (a stale call).
  'taken_over',
  'lease_lost',
  'stale_call',
  // The pause of unattended runs (`services/run/unattendedPause.js`): a run
  // still running when the drain time ended was put back in the queue.
  'parked'
]);
const RUN_JOB_EVENT_SET = new Set(RUN_JOB_EVENTS);
/** The kinds of run a job can be (`run.kind` on the executor's metrics). */
export const RUN_JOB_KINDS = Object.freeze([
  'scheduled',
  'chat',
  'workflow',
  'translation',
  'chatExport'
]);
const RUN_JOB_KIND_SET = new Set(RUN_JOB_KINDS);
const SWEEP_OUTCOME_SET = new Set(['ok', 'failed']);

/** The kinds of outbound dependency. */
export const DEPENDENCY_KINDS = Object.freeze([
  'llm',
  'ifinder',
  'iassistant',
  'mcp',
  'idp',
  'search',
  'web',
  'integration',
  'smtp',
  'ocr',
  // Office files to PDF (`services/pdfConversion/pdfConversion.js`)
  'pdf_conversion',
  'transcription',
  'storage',
  'watermark',
  // an admin's tool hook (#3195)
  'tool_hook',
  // a check service a guardrail asks (#4434)
  'guardrail',
  'other'
]);
const DEPENDENCY_SET = new Set(DEPENDENCY_KINDS);

/** The volumes the filesystem gauges report (`services/systemResources.js`). */
export const STORAGE_MOUNTS = Object.freeze(['contents', 'data', 'uploads', 'logs', 'temp']);
const MOUNT_SET = new Set(STORAGE_MOUNTS);

/** Security events counted by `ihub.security.events` (the audit log has the detail). */
export const SECURITY_EVENTS = Object.freeze([
  'login_failure',
  'admin_config_change',
  'content_capture_change',
  'permission_change',
  'user_change',
  'api_key_change',
  'oauth_client_change',
  'oauth_grant',
  'oauth_revoke',
  'tool_approval_denied',
  'access_refused',
  'bulk_export',
  'share_created',
  'job_integrity',
  // A user whose groups do not grant an integration asked for it anyway (the
  // iFinder project pickers, adding or changing an iFinder project item,
  // writing to a smart collection). Reads are not counted.
  'integration_not_granted',
  // A request to the iFinder browser routes from an origin that is neither
  // iHub's own nor one the CORS allow-list names (plan 8.1, CSRF row).
  'cross_origin_refused',
  // Jira's metadata named an address for an attachment's bytes outside the
  // user's Jira site, and the user's token was not sent there.
  'jira_attachment_address_refused',
  // A call of a tainted run nobody watches was held for a person
  // (`services/run/seams/taintGate.js`).
  'tool_parked',
  // A tool call a rule or an admin's hook refused (#3195, `services/loop/seams/toolPolicySeam.js`).
  'tool_denied',
  // Content guardrails (#4432): an admin switched a guardrail from observing to
  // acting, a confirmation token was refused, a secret of the installation was
  // found, a person sent a message despite a guardrail.
  'guardrail_mode_change',
  'guardrail_confirmation_refused',
  'guardrail_secret_hit',
  'guardrail_overridden',
  // An admin read another person's chat or run (`services/run/adminReadAudit.js`).
  'admin_content_read'
]);
const SECURITY_SET = new Set(SECURITY_EVENTS);

/** A value from `set`, else `fallback`. */
function inSet(value, set, fallback = 'other') {
  return typeof value === 'string' && set.has(value) ? value : fallback;
}

/** A label value from config (an app id, a tool id, a node type): cut to 64 characters. */
function configLabel(value, fallback = 'unknown') {
  return typeof value === 'string' && value !== '' ? value.slice(0, 64) : fallback;
}

/** Dependency kind → `{ up, at }` of its last outbound request. */
const dependencyStates = new Map();

function initializeOperationsInstruments(meter) {
  timeToFirstChunkHistogram = meter.createHistogram('gen_ai.client.inference.time_to_first_chunk', {
    description:
      'Time from the start of a logical inference operation to the first chunk in its streaming response',
    unit: 's',
    advice: { explicitBucketBoundaries: INFERENCE_DURATION_BUCKETS }
  });
  turnDurationHistogram = meter.createHistogram('ihub.turn.duration', {
    description: 'Duration of a whole turn: every model call and tool round until the answer',
    unit: 's',
    advice: { explicitBucketBoundaries: TURN_DURATION_BUCKETS }
  });
  turnsCounter = meter.createCounter('ihub.turns', {
    description: 'Turns by how they ended for the user (ihub.turn.outcome)',
    unit: '{turn}'
  });
  toolDurationHistogram = meter.createHistogram('ihub.tool.duration', {
    description: 'Duration of a tool call in the agent loop',
    unit: 's',
    advice: { explicitBucketBoundaries: OPERATION_DURATION_BUCKETS }
  });
  workflowExecutionsCounter = meter.createCounter('ihub.workflow.executions', {
    description: 'Workflow execution segments by how they ended (paused = waits for a human)',
    unit: '{execution}'
  });
  userCleanupsCounter = meter.createCounter('ihub.user_cleanup.runs', {
    description:
      'Cleanups after a deleted user by how they ended (failed = a step failed and runs again at the next start)',
    unit: '{cleanup}'
  });
  userCleanupDurationHistogram = meter.createHistogram('ihub.user_cleanup.duration', {
    description: 'Duration of a cleanup after a deleted user, every step',
    unit: 's',
    advice: { explicitBucketBoundaries: TURN_DURATION_BUCKETS }
  });
  notificationsCounter = meter.createCounter('ihub.notifications', {
    description:
      'Notifications of the notification center, by kind and outcome (created, duplicate, muted, disabled, invalid, error)',
    unit: '{notification}'
  });
  notificationSourceErrorsCounter = meter.createCounter('ihub.notifications.source.errors', {
    description:
      'Reads of another system for the notification center that failed, by source and reason',
    unit: '{error}'
  });
  translationDurationHistogram = meter.createHistogram('ihub.translation.duration', {
    description: 'How long one run of a document translation took, by file type and how it ended',
    unit: 's',
    advice: { explicitBucketBoundaries: [5, 15, 30, 60, 120, 300, 600, 1200, 2400, 4800, 7200] }
  });
  chatExportDurationHistogram = meter.createHistogram('ihub.chat_export.duration', {
    description: 'How long an export of chats took, by what it holds and how it ended',
    unit: 's',
    advice: { explicitBucketBoundaries: [5, 30, 60, 300, 900, 1800, 3600, 7200, 14400, 43200] }
  });
  chatExportDownloadsCounter = meter.createCounter('ihub.chat_export.downloads', {
    description: 'Downloads of a file of an export of chats, by what the export holds',
    unit: '{download}'
  });
  governanceAccessesCounter = meter.createCounter('ihub.governance.accesses', {
    description: "Accesses of members of Governance to a person's chats: opened, ended, expired",
    unit: '{access}'
  });
  translationSegmentsCounter = meter.createCounter('ihub.translation.segments', {
    description: 'Texts of the documents that were translated, by file type',
    unit: '{segment}'
  });
  translationFindingsCounter = meter.createCounter('ihub.translation.findings', {
    description: 'What the checks of a finished translation found, by finding',
    unit: '{finding}'
  });
  chatEventsCounter = meter.createCounter('ihub.chat_events', {
    description:
      'The events that wait for a chat, by type and what became of them (created, apply, fire, cancel, drop, lost, integrity)',
    unit: '{event}'
  });
  runJobEventsCounter = meter.createCounter('ihub.run_job.events', {
    description:
      'What the run executor did with runs, by event (admitted, refused, claimed, ended, waiting, interrupted, recovered)',
    unit: '{event}'
  });
  runJobSweepHistogram = meter.createHistogram('ihub.run_job.sweep.duration', {
    description: 'Duration of one sweep of the run executor over the admission records',
    unit: 's',
    advice: { explicitBucketBoundaries: OPERATION_DURATION_BUCKETS }
  });
  runJobQueuedHistogram = meter.createHistogram('ihub.run_job.queued.duration', {
    description:
      'How long a run waited in the queue before a process claimed it (from its admission, its wake, or when it was put back)',
    unit: 's',
    advice: { explicitBucketBoundaries: TURN_DURATION_BUCKETS }
  });
  runJobStuckGauge = meter.createObservableGauge('ihub.run_job.stuck', {
    description:
      'Running runs whose holder showed no sign of life for the takeover time, as the last sweep of this process saw them (per process: max across workers)',
    unit: '{run}'
  });
  runJobStuckGauge.addCallback(result => {
    result.observe(runJobsStuck);
  });
  runJobPausedGauge = meter.createObservableGauge('ihub.run_job.unattended_paused', {
    description:
      'Whether unattended runs are paused (1) or not (0), as this process last read the pause',
    unit: '1'
  });
  runJobPausedGauge.addCallback(result => {
    result.observe(unattendedPaused);
  });
  workflowDurationHistogram = meter.createHistogram('ihub.workflow.duration', {
    description: 'Duration of a workflow execution segment',
    unit: 's',
    advice: { explicitBucketBoundaries: TURN_DURATION_BUCKETS }
  });
  workflowNodeDurationHistogram = meter.createHistogram('ihub.workflow.node.duration', {
    description: 'Duration of one workflow node attempt',
    unit: 's',
    advice: { explicitBucketBoundaries: OPERATION_DURATION_BUCKETS }
  });
  hitlWaitHistogram = meter.createHistogram('ihub.hitl.wait.duration', {
    description: 'Time a workflow waited for a human decision before it resumed',
    unit: 's',
    advice: { explicitBucketBoundaries: HITL_WAIT_BUCKETS }
  });
  llmInflightCounter = meter.createUpDownCounter('ihub.llm.requests.inflight', {
    description: 'Model calls in progress (per process: sum across workers)',
    unit: '{request}'
  });
  llmQueuedCounter = meter.createUpDownCounter('ihub.llm.requests.queued', {
    description:
      'Model calls waiting for a concurrency slot of their model (per process: sum across workers)',
    unit: '{request}'
  });
  outboundDurationHistogram = meter.createHistogram('ihub.outbound.request.duration', {
    description: 'Outbound HTTP requests through httpFetch, until the response headers',
    unit: 's',
    advice: { explicitBucketBoundaries: OPERATION_DURATION_BUCKETS }
  });
  outboundTlsErrorsCounter = meter.createCounter('ihub.outbound.tls.errors', {
    description: 'Outbound requests that failed on the TLS handshake (certificate, protocol)',
    unit: '{request}'
  });
  dependencyUpGauge = meter.createObservableGauge('ihub.dependency.up', {
    description:
      '1 when the last outbound request to a dependency kind got a response below 500, 0 when it failed (per process: min across workers)',
    unit: '1'
  });
  dependencyUpGauge.addCallback(result => {
    for (const [kind, state] of dependencyStates) {
      result.observe(state.up ? 1 : 0, { 'ihub.dependency.kind': kind });
    }
  });
  filesystemUsageGauge = meter.createObservableGauge('ihub.storage.filesystem.usage', {
    description: 'Bytes used on the volume of a storage location (same on every worker: max)',
    unit: 'By'
  });
  filesystemLimitGauge = meter.createObservableGauge('ihub.storage.filesystem.limit', {
    description: 'Size of the volume of a storage location (same on every worker: max)',
    unit: 'By'
  });
  lockWaitHistogram = meter.createHistogram('ihub.lock.wait.duration', {
    description: 'Time spent waiting for a file lock before a write',
    unit: 's',
    advice: { explicitBucketBoundaries: SHORT_DURATION_BUCKETS }
  });
  clusterBusTimeoutsCounter = meter.createCounter('ihub.clusterbus.timeouts', {
    description: 'Cross-worker requests that got no answer in time',
    unit: '{request}'
  });
  securityEventsCounter = meter.createCounter('ihub.security.events', {
    description: 'Security-relevant events by kind; who and what is in the audit log',
    unit: '{event}'
  });
  guardrailChecksCounter = meter.createCounter('ihub.guardrail.checks', {
    description:
      'Content guardrail checks by stage, detector, outcome and the action taken (per process: sum across workers)',
    unit: '{check}'
  });
  guardrailDurationHistogram = meter.createHistogram('ihub.guardrail.duration', {
    description: 'Time one content guardrail took to check a request or an answer',
    unit: 's',
    advice: { explicitBucketBoundaries: SHORT_DURATION_BUCKETS }
  });
  guardrailThreadJobsCounter = meter.createCounter('ihub.guardrail.thread.jobs', {
    description:
      'Long requests checked in the guardrail check thread, by outcome; cancelled means the caller gave up, any other outcome but ok was checked on the event loop instead (per process: sum across workers)',
    unit: '{job}'
  });
  guardrailThreadDurationHistogram = meter.createHistogram('ihub.guardrail.thread.duration', {
    description:
      'Time from handing a long request to the guardrail check thread until it settled (answer, failure or cancellation), waiting included, by outcome',
    unit: 's',
    advice: { explicitBucketBoundaries: SHORT_DURATION_BUCKETS }
  });
  guardrailBrowserEventsCounter = meter.createCounter('ihub.guardrail.browser.events', {
    description:
      'What the browser check of the content guardrails reported: a warning in test mode, a message masked or edited after a warning, by event and the guardrail action',
    unit: '{event}'
  });
  guardrailBrowserModelCounter = meter.createCounter('ihub.guardrail.browser.model.reports', {
    description:
      'Whether the entity model of the browser check ran in a browser, as browsers report it: loaded, failed or skipped, with the reason; late counts messages sent before it had read them',
    unit: '{report}'
  });
  guardrailBrowserModelLoadHistogram = meter.createHistogram(
    'ihub.guardrail.browser.model.load_duration',
    {
      description:
        'Time a browser took to load the entity model of the browser check, download included, as browsers report it',
      unit: 's'
    }
  );
  guardrailMaskedCounter = meter.createCounter('ihub.guardrail.masked', {
    description:
      'Values sent to a model as placeholders by a guardrail that masks, counted once per model call, by stage',
    unit: '{value}'
  });
  guardrailWebhookCounter = meter.createCounter('ihub.guardrail.webhook.calls', {
    description:
      'Calls of a check service a guardrail asks, by outcome: allow, flag, error, timeout, or circuit_open when skipped after repeated failures',
    unit: '{call}'
  });
  guardrailModelCheckCounter = meter.createCounter('ihub.guardrail.model_check.calls', {
    description:
      'Model checks of a guardrail (#4435), by stage and outcome: allow, flag, timeout, unparseable (no valid verdict), unavailable (no such model), refused (a guardrail of the checking model refused) or error',
    unit: '{check}'
  });
  guardrailModelCheckDurationHistogram = meter.createHistogram(
    'ihub.guardrail.model_check.duration',
    {
      description:
        'Time from the start of a model check to its verdict, by stage and outcome. In parallel with the model call on input; a tool result waits for it.',
      unit: 's',
      advice: { explicitBucketBoundaries: SHORT_DURATION_BUCKETS }
    }
  );
  guardrailModelCheckWaitHistogram = meter.createHistogram('ihub.guardrail.model_check.wait', {
    description:
      'Time an answer was held back for a model check of a guardrail: what the reader waits (#4435)',
    unit: 's',
    advice: { explicitBucketBoundaries: SHORT_DURATION_BUCKETS }
  });
  guardrailEntityDetectionsCounter = meter.createCounter('ihub.guardrail.entities.detections', {
    description:
      'Texts a guardrail had an entity model read, by outcome: ok, cached (answered from the cache), error, timeout or unavailable (no such model)',
    unit: '{text}'
  });
  guardrailEntityWaitHistogram = meter.createHistogram('ihub.guardrail.entities.wait', {
    description:
      'Time a text waited for the entity model thread before it was read, by priority (interactive: chats and tools; batch: evaluation and warm-up)',
    unit: 's',
    advice: { explicitBucketBoundaries: SHORT_DURATION_BUCKETS }
  });
  guardrailEntityLoadHistogram = meter.createHistogram('ihub.guardrail.entities.load', {
    description:
      'Time to load an entity model into the model thread, with error.type when it failed',
    unit: 's',
    advice: { explicitBucketBoundaries: WORK_DURATION_BUCKETS }
  });
  guardrailEntityQueueGauge = meter.createObservableGauge('ihub.guardrail.entities.queue', {
    description: 'Texts waiting for the entity model thread (per process)',
    unit: '{text}'
  });
  attachEntityQueueObserver();
  guardrailEntityInstallHistogram = meter.createHistogram('ihub.guardrail.entities.install', {
    description:
      'Time to download and check an entity model from the catalogue, with error.type when it failed',
    unit: 's',
    advice: { explicitBucketBoundaries: WORK_DURATION_BUCKETS }
  });
  routingDecisionsCounter = meter.createCounter('ihub.routing.decisions', {
    description:
      "Model routing decisions by rollout mode, outcome and the rank of the turn's sensitivity level (per process: sum across workers)",
    unit: '{decision}'
  });
  routingDurationHistogram = meter.createHistogram('ihub.routing.duration', {
    description: 'Time one stage of model routing took for a turn',
    unit: 's',
    advice: { explicitBucketBoundaries: SHORT_DURATION_BUCKETS }
  });
  routingRoutesCounter = meter.createCounter('ihub.routing.routes', {
    description:
      'Routed turns by where their route came from: a pattern, the judge, or the default route (per process: sum across workers)',
    unit: '{turn}'
  });
  routingJudgeCounter = meter.createCounter('ihub.routing.judge.calls', {
    description:
      'Calls of the routing judge by result: a route, other, timeout, error, or skipped because its model is missing or not cleared',
    unit: '{call}'
  });
  routingReviewsCounter = meter.createCounter('ihub.routing.reviews', {
    description:
      'Approval requests of automatic model routing by what came of them: requested, approved, rejected or withdrawn (per process: sum across workers)',
    unit: '{request}'
  });
  modelFailoversCounter = meter.createCounter('ihub.model.failovers', {
    description:
      'Model calls that failed for load or an outage and what came of it: switched to another model, offered to the person, or no model could take over (per process: sum across workers)',
    unit: '{failover}'
  });
  modelEndpointCallsCounter = meter.createCounter('ihub.model.endpoint.calls', {
    description:
      'Calls sent to each endpoint of a model with several, by whether the endpoint answered, failed, or neither, such as a stop or a bad request (per process: sum across workers)',
    unit: '{call}'
  });
  modelEndpointDownCounter = meter.createCounter('ihub.model.endpoint.down_marks', {
    description:
      'Times a worker started to skip an endpoint of a model because it failed (per process: sum across workers)',
    unit: '{mark}'
  });
  lookupDecisionsCounter = meter.createCounter('ihub.model.lookup_decisions', {
    description:
      'Decisions of a model whether to search the web before it answers (per process: sum across workers)',
    unit: '{decision}'
  });
  modelCircuitOpenGauge = meter.createObservableGauge('ihub.model.circuit_open', {
    description:
      'Models that failed several times within the window and are skipped for a short while (1 while skipped; every worker reports the same state: max across workers per model)',
    unit: '{model}'
  });
  modelCircuitOpenGauge.addCallback(observableResult => {
    safely('model circuit gauge', () => {
      for (const modelId of circuitOpenSource()) {
        observableResult.observe(1, { 'gen_ai.request.model': String(modelId) });
      }
    });
  });
  routingDetectorErrorsCounter = meter.createCounter('ihub.routing.detector_errors', {
    description:
      "Turns whose sensitivity check failed and were treated as the policy's detector-error level",
    unit: '{turn}'
  });
  guardrailEvalRunsCounter = meter.createCounter('ihub.guardrail_eval.runs', {
    description:
      'Guardrail evaluation runs an admin started, by how they ended (per process: sum across workers)',
    unit: '{run}'
  });
  guardrailEvalDurationHistogram = meter.createHistogram('ihub.guardrail_eval.duration', {
    description: 'Time one guardrail evaluation run took, from start to end, by how it ended',
    unit: 's',
    advice: { explicitBucketBoundaries: GUARDRAIL_EVAL_DURATION_BUCKETS }
  });
  redactionJobsCounter = meter.createCounter('ihub.redaction.jobs', {
    description:
      'Redaction jobs by how they ended (ready, failed, rejected at upload, deleted, expired) and format',
    unit: '{job}'
  });
  redactionDurationHistogram = meter.createHistogram('ihub.redaction.duration', {
    description: 'Time one stage of a redaction job took (analyse, apply), by format',
    unit: 's',
    advice: { explicitBucketBoundaries: GUARDRAIL_EVAL_DURATION_BUCKETS }
  });
  guardrailEvalDetectorDurationHistogram = meter.createHistogram(
    'ihub.guardrail_eval.detector.duration',
    {
      description:
        'Time one detector or guardrail took over all texts of an evaluation set, by detector type',
      unit: 's',
      advice: { explicitBucketBoundaries: GUARDRAIL_EVAL_DURATION_BUCKETS }
    }
  );
  ifinderBrowserRequestsCounter = meter.createCounter('ihub.ifinder.browser.requests', {
    description:
      'Interactive iFinder requests of the project picker and browser, by operation and outcome (per process: sum across workers)',
    unit: '{request}'
  });
  ifinderBrowserDurationHistogram = meter.createHistogram('ihub.ifinder.browser.duration', {
    description:
      'Duration of interactive iFinder requests until the answer; requests the client left are not recorded',
    unit: 's',
    advice: { explicitBucketBoundaries: SHORT_DURATION_BUCKETS }
  });
  ifinderProfileConfigFallbacksCounter = meter.createCounter(
    'ihub.ifinder.profile_config.fallbacks',
    {
      description:
        'iFinder profile configurations answered with the fallback facets, by reason (per process: sum across workers)',
      unit: '{request}'
    }
  );
  ifinderAddedFiltersCounter = meter.createCounter('ihub.ifinder.browser.added_filters', {
    description:
      'Filters on fields beyond the search profile own facets ("+ Add filter") in iFinder browser searches, by kind (per process: sum across workers)',
    unit: '{filter}'
  });
  projectItemsLinkedCounter = meter.createCounter('ihub.projects.items.linked', {
    description:
      'Items added to projects by kind, origin and outcome (per process: sum across workers)',
    unit: '{item}'
  });
  retentionDeletedCounter = meter.createCounter('ihub.retention.deleted', {
    description:
      'What the retention sweeps deleted, by kind and rule (per process: sum across workers)',
    unit: '{item}'
  });
  goalChecksCounter = meter.createCounter('ihub.agents.goal.checks', {
    description:
      'Goal checks of agent runs that work until done, by verdict (per process: sum across workers)',
    unit: '{check}'
  });
  agentEndQuestionsCounter = meter.createCounter('ihub.agents.end_questions', {
    description:
      'Questions how the task of an agent ended, by end state (per process: sum across workers)',
    unit: '{question}'
  });
  caseFilesCounter = meter.createCounter('ihub.case_files', {
    description: 'Case files made of a run, by level and reader (per process: sum across workers)',
    unit: '{file}'
  });
  goalRunsCounter = meter.createCounter('ihub.agents.goal.runs', {
    description:
      'Agent runs that worked until done, by how the goal ended (per process: sum across workers)',
    unit: '{run}'
  });
  planAmendsCounter = meter.createCounter('ihub.workflow.plan.amends', {
    description:
      'Changes of the plan of planned runs, by outcome (per process: sum across workers)',
    unit: '{change}'
  });
  projectItemsUnreadableCounter = meter.createCounter('ihub.projects.items.unreadable', {
    description:
      'Reads of linked project items that could not be served, by kind and reason (per process: sum across workers)',
    unit: '{item}'
  });
  workflowInputSourcesCounter = meter.createCounter('ihub.workflow.input_sources', {
    description:
      'Files of workflow file inputs read from a source at the start of a run, by source and outcome (per process: sum across workers)',
    unit: '{source}'
  });
  workflowSavesCounter = meter.createCounter('ihub.workflow.saves', {
    description:
      'Workflows created or changed, by scope and by how they were built (per process: sum across workers)',
    unit: '{workflow}'
  });
  workflowStartsCounter = meter.createCounter('ihub.workflow.starts', {
    description:
      'Workflow runs started, by what started them; a test run counts as test (per process: sum across workers)',
    unit: '{run}'
  });
  workflowAbandonedCounter = meter.createCounter('ihub.workflow.abandoned', {
    description:
      'Workflow runs that ended while they waited for a person, by what started them (per process: sum across workers)',
    unit: '{run}'
  });
  workflowTriggerFiresCounter = meter.createCounter('ihub.workflow.trigger.fires', {
    description:
      'Workflow triggers that came due or were called, by kind and outcome (per process: sum across workers)',
    unit: '{fire}'
  });
  workflowMailCheckHistogram = meter.createHistogram('ihub.workflow.mail_check.duration', {
    description:
      'Looks into a mailbox for new mail that starts a workflow, by outcome (per process: sum across workers)',
    unit: 's'
  });
  workflowWebhookRejectionsCounter = meter.createCounter('ihub.workflow.webhook.rejections', {
    description:
      'Calls of a workflow webhook that started nothing, by reason (per process: sum across workers)',
    unit: '{request}'
  });
  taskWebhookCallsCounter = meter.createCounter('ihub.task.webhook.calls', {
    description:
      'Calls of the webhook of a scheduled task that runs as an agent, by outcome (per process: sum across workers)',
    unit: '{request}'
  });
  agentLearningPassesCounter = meter.createCounter('ihub.agent.learning.passes', {
    description:
      'Passes of the learning job over the runs of an agent, by outcome and trigger (per process: sum across workers)',
    unit: '{pass}'
  });
  agentLearningDurationHistogram = meter.createHistogram('ihub.agent.learning.duration', {
    description: 'How long one pass of the learning job of an agent took, by outcome and trigger',
    unit: 's',
    advice: { explicitBucketBoundaries: TURN_DURATION_BUCKETS }
  });
  agentLessonChecksCounter = meter.createCounter('ihub.agent.learning.checks', {
    description:
      'Checks of a proposed lesson of an agent against its earlier runs, by outcome and trigger (per process: sum across workers)',
    unit: '{check}'
  });
  agentLessonCheckDurationHistogram = meter.createHistogram('ihub.agent.learning.check_duration', {
    description: 'How long the check of a proposed lesson of an agent took, by outcome and trigger',
    unit: 's',
    advice: { explicitBucketBoundaries: TURN_DURATION_BUCKETS }
  });
  agentChangesCounter = meter.createCounter('ihub.agent.changes', {
    description:
      'Entries of the change record of agents, by whether they were written (per process: sum across workers)',
    unit: '{entry}'
  });
  agentProblemsCounter = meter.createCounter('ihub.agent.problems', {
    description:
      'Problems of agents that began, by kind (per process: sum across workers). One count per agent and kind until it is solved',
    unit: '{problem}'
  });
  agentOwnerChangesCounter = meter.createCounter('ihub.agent.owner_changes', {
    description:
      'Agents that lost their owner or got a new one, by what happened (per process: sum across workers)',
    unit: '{agent}'
  });
  modelWaitsCounter = meter.createCounter('ihub.scheduled_task.model_waits', {
    description:
      'Scheduled runs that wait because their model does not answer, by what came of the wait (per process: sum across workers)',
    unit: '{run}'
  });
  outageRestartsCounter = meter.createCounter('ihub.scheduled_task.outage_restarts', {
    description:
      'Runs an administrator started again after a model outage, and the runs left out, by outcome (per process: sum across workers)',
    unit: '{run}'
  });
  agentWaitingRunsGauge = meter.createObservableGauge('ihub.agent.runs.waiting', {
    description:
      'Runs of agents that wait for a person, by whether they wait longer than allowed (reported by the process that holds the scheduler lock: max across workers)',
    unit: '{run}'
  });
  agentWaitingRunsGauge.addCallback(result => {
    if (!agentWaitingRuns) return;
    for (const state of AGENT_WAITS) {
      result.observe(agentWaitingRuns[state], { 'ihub.agent_wait.state': state });
    }
  });
  agentChangesCleanupHistogram = meter.createHistogram('ihub.agent.changes.cleanup.duration', {
    description:
      'How long one daily cleanup of the change record of agents took, by whether it worked',
    unit: 's',
    advice: { explicitBucketBoundaries: TURN_DURATION_BUCKETS }
  });
  agentChatIndexCompletionsCounter = meter.createCounter('ihub.agent.chat_index.completions', {
    description:
      'Completions of the per-person copy of an agent chat index, by outcome (per process: sum across workers)',
    unit: '{completion}'
  });
  tableQueryQueuedCounter = meter.createUpDownCounter('ihub.table_query.queued', {
    description:
      'Queries over uploaded tables waiting for a place (per process: sum across workers)',
    unit: '{query}'
  });
  tableQueryWaitHistogram = meter.createHistogram('ihub.table_query.wait.duration', {
    description: 'Time a query over uploaded tables waited for a place, by how the wait ended',
    unit: 's',
    advice: { explicitBucketBoundaries: WORK_DURATION_BUCKETS }
  });
  pdfConversionQueuedCounter = meter.createUpDownCounter('ihub.pdf_conversion.queued', {
    description: 'PDF conversions waiting for a place (per process: sum across workers)',
    unit: '{conversion}'
  });
  pdfConversionWaitHistogram = meter.createHistogram('ihub.pdf_conversion.wait.duration', {
    description: 'Time a PDF conversion waited for a place, by how the wait ended',
    unit: 's',
    advice: { explicitBucketBoundaries: WORK_DURATION_BUCKETS }
  });
  agentChatIndexDurationHistogram = meter.createHistogram('ihub.agent.chat_index.duration', {
    description: 'How long one completion of the per-person copy of an agent chat index took',
    unit: 's',
    advice: { explicitBucketBoundaries: TURN_DURATION_BUCKETS }
  });
}

function safely(name, fn) {
  try {
    fn();
  } catch (error) {
    logger.warn(`Failed to record ${name}`, { component: 'Telemetry', error: error.message });
  }
}

/**
 * Record the time to the first output chunk of a streamed model call.
 *
 * @param {number} seconds
 * @param {Object} labels - The call's metric labels (operation, provider, model, surface)
 */
export function recordTimeToFirstChunk(seconds, labels) {
  if (!timeToFirstChunkHistogram || !Number.isFinite(seconds) || seconds < 0) return;
  safely('time to first chunk', () =>
    timeToFirstChunkHistogram.record(seconds, filterMetricLabels(labels))
  );
}

/**
 * Record a finished turn: `ihub.turn.duration` and `ihub.turns`.
 *
 * @param {Object} turn
 * @param {number} turn.seconds
 * @param {string} turn.outcome - One of {@link TURN_OUTCOMES}
 * @param {string} [turn.surface] - One of `SURFACES`
 * @param {string} [turn.channel] - One of `CLIENT_CHANNELS`
 * @param {string} [turn.appId]
 */
export function recordTurn({ seconds, outcome, surface, channel, appId }) {
  if (!turnsCounter) return;
  const labels = {
    'ihub.surface': inSet(surface, SURFACE_SET, 'system'),
    'ihub.client.channel': inSet(channel, CHANNEL_SET, 'system'),
    'ihub.turn.outcome': inSet(outcome, TURN_OUTCOME_SET, 'error'),
    ...(appId ? { 'app.id': configLabel(appId) } : {})
  };
  safely('turn', () => {
    turnsCounter.add(1, labels);
    if (Number.isFinite(seconds) && seconds >= 0) turnDurationHistogram.record(seconds, labels);
  });
}

/**
 * Record one tool call's duration.
 *
 * @param {Object} call
 * @param {number} call.seconds
 * @param {string} call.toolName - Bounded: a configured tool id, `mcp`, `a2a` or `unknown`
 * @param {string} [call.origin] - `web`, `project`, …
 * @param {string} [call.outcome] - `results`, `empty`, `error`, `unknown`
 */
export function recordToolDuration({ seconds, toolName, origin, outcome }) {
  if (!toolDurationHistogram || !Number.isFinite(seconds)) return;
  safely('tool duration', () =>
    toolDurationHistogram.record(seconds, {
      'tool.name': configLabel(toolName),
      'tool.origin': inSet(origin, TOOL_ORIGINS, 'none'),
      'tool.outcome': inSet(outcome, TOOL_OUTCOMES, 'unknown')
    })
  );
}

/**
 * Record a workflow execution segment that ended (or paused).
 *
 * @param {string} outcome - `completed`, `failed`, `cancelled`, `paused`, `interrupted`
 * @param {number} [seconds] - Left out for a run that ended while no segment ran (a run that
 *   was cancelled while it waited): it counts, and has no duration
 * @param {Object} [options]
 * @param {string} [options.startedBy] - One of {@link WORKFLOW_STARTS}
 */
export function recordWorkflowExecution(outcome, seconds, { startedBy } = {}) {
  if (!workflowExecutionsCounter) return;
  const labels = {
    'ihub.workflow.outcome': inSet(outcome, WORKFLOW_OUTCOMES),
    ...(startedBy === undefined
      ? {}
      : { 'ihub.workflow.started_by': inSet(startedBy, WORKFLOW_START_SET) })
  };
  safely('workflow execution', () => {
    workflowExecutionsCounter.add(1, labels);
    if (Number.isFinite(seconds) && seconds >= 0) workflowDurationHistogram.record(seconds, labels);
  });
}

/**
 * Record a cleanup after a deleted user that ended.
 *
 * @param {Object} input
 * @param {string} input.outcome - `completed`, `failed` (a step failed), `skipped` (the user exists again)
 * @param {string} input.trigger - `delete` (the delete request) or `retry` (at a start)
 * @param {number} [input.seconds]
 */
export function recordUserCleanup({ outcome, trigger, seconds }) {
  if (!userCleanupsCounter) return;
  const labels = {
    'ihub.user_cleanup.outcome': inSet(outcome, USER_CLEANUP_OUTCOME_SET),
    'ihub.user_cleanup.trigger': inSet(trigger, USER_CLEANUP_TRIGGER_SET)
  };
  safely('user cleanup', () => {
    userCleanupsCounter.add(1, labels);
    if (Number.isFinite(seconds) && seconds >= 0) {
      userCleanupDurationHistogram.record(seconds, labels);
    }
  });
}

/**
 * Record what the run executor did with a run.
 *
 * @param {string} event - One of {@link RUN_JOB_EVENTS}; anything else is `other`
 * @param {string} [kind] - The job's kind (`scheduled`); anything else is `other`
 */
export function recordRunJobEvent(event, kind) {
  if (!runJobEventsCounter) return;
  const labels = {
    'ihub.run_job.event': inSet(event, RUN_JOB_EVENT_SET),
    'run.kind': inSet(kind, RUN_JOB_KIND_SET)
  };
  safely('run job event', () => runJobEventsCounter.add(1, labels));
}

/** What became of a notification `notify()` was asked for (`ihub.notification.outcome`). */
export const NOTIFICATION_OUTCOMES = Object.freeze([
  'created',
  'duplicate',
  'muted',
  'disabled',
  'invalid',
  'error'
]);
const NOTIFICATION_OUTCOME_SET = new Set(NOTIFICATION_OUTCOMES);
const NOTIFICATION_KIND_SET = new Set(NOTIFICATION_KINDS);

/**
 * Record what became of a notification.
 *
 * @param {string} kind - One of `NOTIFICATION_KINDS`; anything else is `other`
 * @param {string} outcome - One of {@link NOTIFICATION_OUTCOMES}; anything else is `other`
 */
export function recordNotification(kind, outcome) {
  if (!notificationsCounter) return;
  const labels = {
    'ihub.notification.kind': inSet(kind, NOTIFICATION_KIND_SET),
    'ihub.notification.outcome': inSet(outcome, NOTIFICATION_OUTCOME_SET)
  };
  safely('notification', () => notificationsCounter.add(1, labels));
}

/** The other systems the notification center reads (`ihub.notification.source`). */
export const NOTIFICATION_SOURCES = Object.freeze(['ifinder']);
const NOTIFICATION_SOURCE_SET = new Set(NOTIFICATION_SOURCES);

/** Why a read of another system failed (`ihub.notification.reason`). */
export const NOTIFICATION_SOURCE_REASONS = Object.freeze([
  'timeout',
  'network',
  'unauthorized',
  'status',
  'invalid_body',
  'no_token'
]);
const NOTIFICATION_SOURCE_REASON_SET = new Set(NOTIFICATION_SOURCE_REASONS);

/**
 * Record a failed read of another system for the notification center: the
 * list goes on without it.
 *
 * @param {string} source - One of {@link NOTIFICATION_SOURCES}
 * @param {string} reason - One of {@link NOTIFICATION_SOURCE_REASONS}
 */
export function recordNotificationSourceError(source, reason) {
  if (!notificationSourceErrorsCounter) return;
  const labels = {
    'ihub.notification.source': inSet(source, NOTIFICATION_SOURCE_SET),
    'ihub.notification.reason': inSet(reason, NOTIFICATION_SOURCE_REASON_SET)
  };
  safely('notification source error', () => notificationSourceErrorsCounter.add(1, labels));
}

/** The types of event that wait for a chat (`ihub.chat_event.type`). */
export const CHAT_EVENT_TYPES = Object.freeze([
  'steer',
  'followup',
  'delegate.report',
  'goal.continue',
  'trigger',
  'handoff',
  'notice'
]);
const CHAT_EVENT_TYPE_SET = new Set(CHAT_EVENT_TYPES);
/**
 * What happened to an event that waits for a chat: stored (`created`), decided
 * (`apply`, `fire`, `cancel`, `drop`), a decision that lost to an earlier one
 * (`lost`), or a record that did not verify (`integrity`).
 */
export const CHAT_EVENT_OUTCOMES = Object.freeze([
  'created',
  'apply',
  'fire',
  'cancel',
  'drop',
  'lost',
  'integrity'
]);
const CHAT_EVENT_OUTCOME_SET = new Set(CHAT_EVENT_OUTCOMES);

/**
 * Record what happened to an event that waits for a chat.
 *
 * @param {string} type - One of {@link CHAT_EVENT_TYPES}; anything else is `other`
 * @param {string} outcome - One of {@link CHAT_EVENT_OUTCOMES}; anything else is `other`
 */
export function recordChatEvent(type, outcome) {
  if (!chatEventsCounter) return;
  const labels = {
    'ihub.chat_event.type': inSet(type, CHAT_EVENT_TYPE_SET),
    'ihub.chat_event.outcome': inSet(outcome, CHAT_EVENT_OUTCOME_SET)
  };
  safely('chat event', () => chatEventsCounter.add(1, labels));
}

const TRANSLATION_FORMAT_SET = new Set(Object.keys(TRANSLATION_FORMATS));
const TRANSLATION_OUTCOME_SET = new Set(['done', 'failed', 'cancelled', 'paused']);
const TRANSLATION_FINDING_SET = new Set([...OPEN_FINDINGS, ...FACTS]);

/**
 * Count one run of a document translation.
 *
 * @param {Object} run
 * @param {string} run.format
 * @param {'done'|'failed'|'cancelled'|'paused'} run.outcome
 * @param {number} run.seconds
 * @param {number} [run.segments] - Texts of the document.
 * @param {Object<string, number>} [run.findings] - How often each finding occurs.
 */
export function recordTranslation({ format, outcome, seconds, segments = 0, findings = {} }) {
  const type = { 'ihub.translation.format': inSet(format, TRANSLATION_FORMAT_SET) };
  safely('document translation', () => {
    translationDurationHistogram?.record(seconds, {
      ...type,
      'ihub.translation.outcome': inSet(outcome, TRANSLATION_OUTCOME_SET)
    });
    if (outcome !== 'done') return;
    translationSegmentsCounter?.add(segments, type);
    for (const [code, count] of Object.entries(findings)) {
      translationFindingsCounter?.add(count, {
        ...type,
        'ihub.translation.finding': inSet(code, TRANSLATION_FINDING_SET)
      });
    }
  });
}

const CHAT_EXPORT_SCOPE_SET = new Set(['all', 'person', 'own']);
const CHAT_EXPORT_OUTCOME_SET = new Set(['done', 'failed', 'cancelled']);

/**
 * Count one run of an export of chats.
 *
 * @param {Object} run
 * @param {'all'|'person'} run.scope
 * @param {'done'|'failed'|'cancelled'} run.outcome
 * @param {number} run.seconds
 */
export function recordChatExport({ scope, outcome, seconds }) {
  safely('chat export', () =>
    chatExportDurationHistogram?.record(seconds, {
      'ihub.chat_export.scope': inSet(scope, CHAT_EXPORT_SCOPE_SET),
      'ihub.chat_export.outcome': inSet(outcome, CHAT_EXPORT_OUTCOME_SET)
    })
  );
}

/** Count the download of one file of an export of chats. */
export function recordChatExportDownload(scope) {
  safely('chat export download', () =>
    chatExportDownloadsCounter?.add(1, {
      'ihub.chat_export.scope': inSet(scope, CHAT_EXPORT_SCOPE_SET)
    })
  );
}

const GOVERNANCE_ACCESS_EVENT_SET = new Set(['opened', 'ended', 'expired']);

/**
 * Count what happened to an access of a member of Governance.
 *
 * @param {'opened'|'ended'|'expired'} event
 */
export function recordGovernanceAccess(event) {
  safely('governance access', () =>
    governanceAccessesCounter?.add(1, {
      'ihub.governance.access.event': inSet(event, GOVERNANCE_ACCESS_EVENT_SET)
    })
  );
}

/**
 * Record how long a run waited in the queue before it was claimed.
 *
 * @param {string} [kind] - The job's kind; anything else is `other`
 * @param {number} seconds
 */
export function recordRunQueued(kind, seconds) {
  if (!runJobQueuedHistogram || !Number.isFinite(seconds) || seconds < 0) return;
  const labels = { 'run.kind': inSet(kind, RUN_JOB_KIND_SET) };
  safely('run job queued', () => runJobQueuedHistogram.record(seconds, labels));
}

/**
 * The running runs of other holders this process's sweep found silent past
 * the takeover time (they are taken over). A gauge: the last sweep's count.
 *
 * @param {number} count
 */
export function setRunsStuck(count) {
  runJobsStuck = Number.isFinite(count) && count >= 0 ? Math.floor(count) : 0;
}

/**
 * Whether unattended runs are paused, as this process last read the pause
 * (`services/run/unattendedPause.js`). A gauge, so a pause left on after an
 * upgrade shows on a dashboard.
 *
 * @param {boolean} paused
 */
export function setUnattendedPaused(paused) {
  unattendedPaused = paused === true ? 1 : 0;
}

/** Tests: the value {@link setUnattendedPaused} keeps. */
export function unattendedPausedForTests() {
  return unattendedPaused;
}

/** Tests: the count {@link setRunsStuck} keeps. */
export function runsStuckForTests() {
  return runJobsStuck;
}

/**
 * Record one sweep of the run executor.
 *
 * @param {'ok'|'failed'} outcome
 * @param {number} seconds
 */
export function recordRunJobSweep(outcome, seconds) {
  if (!runJobSweepHistogram || !Number.isFinite(seconds) || seconds < 0) return;
  const labels = { 'ihub.run_job.sweep.outcome': inSet(outcome, SWEEP_OUTCOME_SET) };
  safely('run job sweep', () => runJobSweepHistogram.record(seconds, labels));
}

/**
 * Record one workflow node attempt.
 *
 * @param {string} nodeType - From the node registry
 * @param {number} seconds
 * @param {'ok'|'error'|'cancelled'} outcome
 */
export function recordWorkflowNode(nodeType, seconds, outcome) {
  if (!workflowNodeDurationHistogram || !Number.isFinite(seconds)) return;
  safely('workflow node', () =>
    workflowNodeDurationHistogram.record(seconds, {
      'ihub.workflow.node.type': configLabel(nodeType),
      'ihub.workflow.outcome': inSet(outcome, NODE_OUTCOMES, 'error')
    })
  );
}

/**
 * Record how long a workflow waited for a human decision.
 *
 * @param {number} seconds
 */
export function recordHitlWait(seconds) {
  if (!hitlWaitHistogram || !Number.isFinite(seconds) || seconds < 0) return;
  safely('human-in-the-loop wait', () => hitlWaitHistogram.record(seconds));
}

/**
 * A model call started (+1) or ended (-1).
 *
 * @param {number} delta
 * @param {string} provider - `gen_ai.provider.name`
 */
export function recordLlmInflight(delta, provider) {
  if (!llmInflightCounter) return;
  safely('in-flight model calls', () =>
    llmInflightCounter.add(delta, { 'gen_ai.provider.name': configLabel(provider) })
  );
}

/**
 * A model call started (+1) or stopped (-1) waiting for a concurrency slot.
 *
 * @param {number} delta
 * @param {string} modelId - The throttled model's id (from config)
 */
export function recordLlmQueued(delta, modelId) {
  if (!llmQueuedCounter) return;
  safely('queued model calls', () =>
    llmQueuedCounter.add(delta, { 'gen_ai.request.model': configLabel(modelId) })
  );
}

/**
 * Record one outbound HTTP request: duration with `error.type`, TLS failures,
 * and the dependency's up state.
 *
 * @param {Object} request
 * @param {string} [request.kind] - One of {@link DEPENDENCY_KINDS}
 * @param {number} request.seconds
 * @param {number} [request.status] - HTTP status, when a response came
 * @param {string} [request.errorType] - Closed network error class, when it failed
 * @param {boolean} [request.tls] - The failure was a TLS one
 */
export function recordOutboundRequest({ kind, seconds, status, errorType, tls = false }) {
  const dependency = inSet(kind, DEPENDENCY_SET);
  const up = !errorType && Number.isInteger(status) && status < 500;
  dependencyStates.set(dependency, { up, at: Date.now() });
  if (!outboundDurationHistogram) return;
  safely('outbound request', () => {
    const failure =
      errorType || (Number.isInteger(status) && status >= 400 ? `http_${status}` : undefined);
    outboundDurationHistogram.record(seconds, {
      'ihub.dependency.kind': dependency,
      ...(failure ? { 'error.type': failure.slice(0, 32) } : {})
    });
    if (tls) {
      outboundTlsErrorsCounter.add(1, {
        'ihub.dependency.kind': dependency,
        'error.type': (errorType || 'tls').slice(0, 32)
      });
    }
  });
}

/**
 * Register the source of the filesystem gauges: a synchronous function that
 * returns the last measured volumes (`[{ mount, used, total }]`).
 *
 * @param {() => Array<{mount: string, used: number, total: number}>} provider
 */
export function registerFilesystemObservers(provider) {
  pendingFilesystemProvider = provider;
  attachFilesystemObservers();
}

function attachFilesystemObservers() {
  const provider = pendingFilesystemProvider;
  if (!provider || !filesystemUsageGauge || !filesystemLimitGauge) return;
  const observe = (gauge, field) =>
    gauge.addCallback(result => {
      try {
        for (const volume of provider() || []) {
          if (!MOUNT_SET.has(volume.mount) || !Number.isFinite(volume[field])) continue;
          result.observe(volume[field], { 'ihub.storage.mount': volume.mount });
        }
      } catch (error) {
        logger.warn('Failed to observe filesystem usage', {
          component: 'Telemetry',
          error: error.message
        });
      }
    });
  observe(filesystemUsageGauge, 'used');
  observe(filesystemLimitGauge, 'total');
}

/**
 * Record the wait for a file lock.
 *
 * @param {number} seconds
 */
export function recordLockWait(seconds) {
  if (!lockWaitHistogram || !Number.isFinite(seconds) || seconds < 0) return;
  safely('lock wait', () => lockWaitHistogram.record(seconds));
}

/**
 * Record a cross-worker request that got no answer in time.
 *
 * @param {'request'|'gather'} operation
 */
export function recordClusterBusTimeout(operation) {
  if (!clusterBusTimeoutsCounter) return;
  safely('cluster bus timeout', () =>
    clusterBusTimeoutsCounter.add(1, {
      'clusterbus.operation': operation === 'gather' ? 'gather' : 'request'
    })
  );
}

/** Where a tool policy decision came from (#3195). */
export const TOOL_POLICY_SOURCES = Object.freeze([
  'rule',
  'pre_tool_hook',
  'post_tool_hook',
  // the admin's review model before a person is asked (#4485)
  'review'
]);
const TOOL_POLICY_SOURCE_SET = new Set(TOOL_POLICY_SOURCES);

/**
 * What a rule or hook decided: `deny`, `ask`, `allow` (a hook had no
 * objection), `replace` (a post hook changed the result), `pass` (it left the
 * result), `withheld` (a failed post hook with `failMode: closed`), `error`
 * and `timeout` (the hook failed; its `failMode` decided).
 */
export const TOOL_POLICY_OUTCOMES = Object.freeze([
  'deny',
  'ask',
  'allow',
  'replace',
  'pass',
  'withheld',
  'error',
  'timeout'
]);
const TOOL_POLICY_OUTCOME_SET = new Set(TOOL_POLICY_OUTCOMES);

/**
 * Count one tool policy decision. Which tool, user and hook is in the audit
 * log, never here.
 *
 * @param {string} source - One of {@link TOOL_POLICY_SOURCES}
 * @param {string} outcome - One of {@link TOOL_POLICY_OUTCOMES}
 */
export function recordToolPolicyDecision(source, outcome) {
  if (!toolPolicyDecisionsCounter) return;
  if (!TOOL_POLICY_SOURCE_SET.has(source) || !TOOL_POLICY_OUTCOME_SET.has(outcome)) return;
  safely('tool policy decision', () =>
    toolPolicyDecisionsCounter.add(1, {
      'ihub.tool_policy.source': source,
      'ihub.tool_policy.outcome': outcome
    })
  );
}

/**
 * Count a security event. Who and what goes to the audit log, never here.
 *
 * @param {string} event - One of {@link SECURITY_EVENTS}
 */
export function recordSecurityEvent(event) {
  if (!securityEventsCounter || !SECURITY_SET.has(event)) return;
  safely('security event', () => securityEventsCounter.add(1, { 'security.event': event }));
}

/** The operations of `ihub.ifinder.browser.*`: the routes of the iFinder browser. */
export const IFINDER_BROWSER_OPERATIONS = Object.freeze([
  'profiles',
  'profile_config',
  'search',
  'facet_values',
  'folder_children',
  'fields'
]);
const IFINDER_OPERATION_SET = new Set(IFINDER_BROWSER_OPERATIONS);

/**
 * The outcomes of `ihub.ifinder.browser.requests` (plan 4.8). Any other value
 * is recorded as `other`, which is also the outcome of a failure that is not
 * iFinder's (a fault of iHub's own, answered 500).
 */
export const IFINDER_BROWSER_OUTCOMES = Object.freeze([
  'ok',
  'empty',
  'fallback',
  'invalid_query',
  'invalid_request',
  'forbidden',
  'not_granted',
  'not_configured',
  'scope_denied',
  'rate_limited',
  'timeout',
  'upstream_error',
  'unreadable',
  'aborted'
]);
const IFINDER_OUTCOME_SET = new Set(IFINDER_BROWSER_OUTCOMES);

/**
 * The `ihub.ifinder.search_kind` of a browser search (E3, operation `search`):
 * `search` for a query or a browse, `restore` for the lookup of a stored
 * selection (`documentIds`). Any other value is recorded as `other`. The old
 * picker search names none and carries no such label.
 */
export const IFINDER_SEARCH_KINDS = Object.freeze(['search', 'restore']);
const IFINDER_SEARCH_KIND_SET = new Set(IFINDER_SEARCH_KINDS);

/** The kinds `ihub.item.kind` tells apart; every other kind is `other`. */
export const PROJECT_ITEM_KINDS = Object.freeze([
  'ifinder-document',
  'ifinder-query',
  'page',
  'other'
]);
const ITEM_KIND_SET = new Set(PROJECT_ITEM_KINDS);

/** Where an added item came from (`ihub.item.origin`). */
export const PROJECT_ITEM_ORIGINS = Object.freeze([
  'single',
  'batch',
  'admin',
  'empty_state',
  'edit_search'
]);
const ITEM_ORIGIN_SET = new Set(PROJECT_ITEM_ORIGINS);

/** What became of an item to add (`ihub.item.outcome`). */
export const PROJECT_ITEM_LINK_OUTCOMES = Object.freeze([
  'added',
  'already_member',
  'skipped_quota',
  'skipped_scope',
  'skipped_not_found',
  'invalid'
]);
const ITEM_LINK_OUTCOME_SET = new Set(PROJECT_ITEM_LINK_OUTCOMES);

/** Why a linked item could not be read (`ihub.item.unreadable_reason`). */
export const PROJECT_ITEM_UNREADABLE_REASONS = Object.freeze([
  'forbidden',
  'gone',
  'scope',
  'not_granted',
  'timeout',
  'failed'
]);
const ITEM_UNREADABLE_SET = new Set(PROJECT_ITEM_UNREADABLE_REASONS);

/** The `ihub.item.count_bucket` of a number of items in one add. */
function countBucketOf(count) {
  if (!Number.isFinite(count) || count <= 1) return '1';
  if (count <= 5) return '2-5';
  if (count <= 20) return '6-20';
  return '21+';
}

/**
 * Count one interactive iFinder request (`ihub.ifinder.browser.requests`) and
 * record its duration (`ihub.ifinder.browser.duration`). A request the client
 * left (`aborted`) is counted but its duration is not recorded: it says
 * nothing about iFinder. Never a query, profile, document, user or URL.
 *
 * @param {Object} request
 * @param {string} request.operation - One of {@link IFINDER_BROWSER_OPERATIONS}; else `other`
 * @param {string} request.outcome - One of {@link IFINDER_BROWSER_OUTCOMES}; else `other`
 * @param {number} [request.seconds] - How long the request took
 * @param {string} [request.searchKind] - One of {@link IFINDER_SEARCH_KINDS}, else `other`;
 *   left out, the request carries no `ihub.ifinder.search_kind` label
 *
 * @example
 * recordIFinderBrowserRequest({ operation: 'search', outcome: 'timeout', seconds: 10.02 });
 * recordIFinderBrowserRequest({ operation: 'search', outcome: 'ok', seconds: 0.4, searchKind: 'restore' });
 */
export function recordIFinderBrowserRequest({ operation, outcome, seconds, searchKind }) {
  if (!ifinderBrowserRequestsCounter) return;
  const op = inSet(operation, IFINDER_OPERATION_SET);
  const result = inSet(outcome, IFINDER_OUTCOME_SET);
  const kind =
    searchKind === undefined
      ? {}
      : { 'ihub.ifinder.search_kind': inSet(searchKind, IFINDER_SEARCH_KIND_SET) };
  safely('iFinder browser request', () => {
    ifinderBrowserRequestsCounter.add(1, {
      'ihub.ifinder.operation': op,
      'ihub.ifinder.outcome': result,
      ...kind
    });
    if (result === 'aborted' || !Number.isFinite(seconds) || seconds < 0) return;
    const failed = result !== 'ok' && result !== 'empty' && result !== 'fallback';
    ifinderBrowserDurationHistogram.record(seconds, {
      'ihub.ifinder.operation': op,
      ...kind,
      ...(failed ? { 'error.type': result } : {})
    });
  });
}

/**
 * Why an iFinder profile configuration was answered with the fallback facets
 * (`ihub.ifinder.fallback_reason`, plan 4.8):
 *
 * - `forbidden`: iFinder refused the configuration (403, a user without `fi_ifinder_allow`);
 * - `unavailable`: iFinder could not be asked, or did not describe the profile's facets;
 * - `unreadable`: iFinder described them in a form iHub cannot read;
 * - `legacy_facets`: the profile names `_facet.*` fields, which the public API cannot filter on.
 */
export const IFINDER_FALLBACK_REASONS = Object.freeze([
  'forbidden',
  'unavailable',
  'unreadable',
  'legacy_facets'
]);
const IFINDER_FALLBACK_REASON_SET = new Set(IFINDER_FALLBACK_REASONS);

/**
 * Count one profile configuration answered with the fallback facets
 * (`ihub.ifinder.profile_config.fallbacks`). Never the profile, the user or
 * the language: the reason is the only label.
 *
 * @param {string} reason - One of {@link IFINDER_FALLBACK_REASONS}; else `other`
 *
 * @example
 * recordIFinderProfileConfigFallback('legacy_facets');
 */
export function recordIFinderProfileConfigFallback(reason) {
  if (!ifinderProfileConfigFallbacksCounter) return;
  safely('iFinder profile config fallback', () =>
    ifinderProfileConfigFallbacksCounter.add(1, {
      'ihub.ifinder.fallback_reason': inSet(reason, IFINDER_FALLBACK_REASON_SET)
    })
  );
}

/**
 * The kinds of a field added to the iFinder browser's filters through
 * "+ Add filter" (`ihub.ifinder.field_kind`, plan S14): a value list or a date
 * range. Any other value is recorded as `other`.
 */
export const IFINDER_ADDED_FILTER_KINDS = Object.freeze(['terms', 'date']);
const IFINDER_ADDED_FILTER_KIND_SET = new Set(IFINDER_ADDED_FILTER_KINDS);

/**
 * Count the added filters of one browser search
 * (`ihub.ifinder.browser.added_filters`): one per filter on a field beyond
 * the profile's own facets ("+ Add filter", plan S14), by its kind. Called
 * once per search, on its first page. Never the field, a value, the profile
 * or the user: the kind is the only label.
 *
 * @param {Array<{kind: string}>} filters - The search's added filters (`resolveSearchFilters`
 *   entries with `added: true`); an empty list records nothing.
 *
 * @example
 * recordIFinderAddedFilters([{ kind: 'terms' }, { kind: 'date' }]);
 */
export function recordIFinderAddedFilters(filters) {
  if (!ifinderAddedFiltersCounter || !Array.isArray(filters)) return;
  safely('iFinder added filters', () => {
    for (const filter of filters) {
      ifinderAddedFiltersCounter.add(1, {
        'ihub.ifinder.field_kind': inSet(filter?.kind, IFINDER_ADDED_FILTER_KIND_SET)
      });
    }
  });
}

/** The `ihub.item.kind` of an item kind id. */
function itemKindLabel(kind) {
  return inSet(kind, ITEM_KIND_SET);
}

/**
 * Count items added to a project, or refused (`ihub.projects.items.linked`).
 *
 * @param {Object} link
 * @param {string} link.kind - The item kind id; outside {@link PROJECT_ITEM_KINDS} `other`
 * @param {string} link.origin - One of {@link PROJECT_ITEM_ORIGINS}; else `other`
 * @param {string} link.outcome - One of {@link PROJECT_ITEM_LINK_OUTCOMES}; else `other`
 * @param {number} [link.count] - How many entries the add carried (bucketed as
 *   `ihub.item.count_bucket`), 1 by default
 * @param {number} [link.items] - How many items had this outcome, added to the
 *   counter, 1 by default; a batch counts each outcome once with its number
 *
 * @example
 * recordProjectItemLinked({ kind: 'ifinder-document', origin: 'single', outcome: 'added' });
 * recordProjectItemLinked({ kind: 'ifinder-document', origin: 'batch', outcome: 'added', count: 40, items: 37 });
 */
export function recordProjectItemLinked({ kind, origin, outcome, count = 1, items = 1 }) {
  if (!projectItemsLinkedCounter) return;
  if (!Number.isInteger(items) || items < 1) return;
  safely('project item linked', () =>
    projectItemsLinkedCounter.add(items, {
      'ihub.item.kind': itemKindLabel(kind),
      'ihub.item.origin': inSet(origin, ITEM_ORIGIN_SET),
      'ihub.item.outcome': inSet(outcome, ITEM_LINK_OUTCOME_SET),
      'ihub.item.count_bucket': countBucketOf(count)
    })
  );
}

/**
 * Count a read of a linked project item that could not be served
 * (`ihub.projects.items.unreadable`).
 *
 * @param {string} kind - The item kind id; outside {@link PROJECT_ITEM_KINDS} `other`
 * @param {string} reason - One of {@link PROJECT_ITEM_UNREADABLE_REASONS}; else `failed`
 *
 * @example
 * recordProjectItemUnreadable('ifinder-document', 'not_granted');
 */
export function recordProjectItemUnreadable(kind, reason) {
  if (!projectItemsUnreadableCounter) return;
  safely('project item unreadable', () =>
    projectItemsUnreadableCounter.add(1, {
      'ihub.item.kind': itemKindLabel(kind),
      'ihub.item.unreadable_reason': inSet(reason, ITEM_UNREADABLE_SET, 'failed')
    })
  );
}

// ---- Workflow file input sources (69q) --------------------------------------

/** Where a file input's files come from (`ihub.workflow.input_source`); else `other`. */
export const WORKFLOW_INPUT_SOURCE_KINDS = Object.freeze([
  'nextcloud',
  'office365',
  'google-drive',
  'ifinder-document',
  'project-item',
  'project',
  'other'
]);
const WORKFLOW_INPUT_SOURCE_SET = new Set(WORKFLOW_INPUT_SOURCE_KINDS);

/** What became of one reference (`ihub.workflow.input_outcome`); else `failed`. */
export const WORKFLOW_INPUT_OUTCOMES = Object.freeze([
  'read',
  'forbidden',
  'gone',
  'invalid',
  'failed'
]);
const WORKFLOW_INPUT_OUTCOME_SET = new Set(WORKFLOW_INPUT_OUTCOMES);

/**
 * One reference of a workflow's file input read at the start of a run
 * (`ihub.workflow.input_sources`). No name, id, query or user: kind and outcome only.
 *
 * @param {{kind: string, outcome: string}} params
 */
export function recordWorkflowInputSource({ kind, outcome } = {}) {
  if (!workflowInputSourcesCounter) return;
  safely('workflow input source', () =>
    workflowInputSourcesCounter.add(1, {
      'ihub.workflow.input_source': inSet(kind, WORKFLOW_INPUT_SOURCE_SET),
      'ihub.workflow.input_outcome': inSet(outcome, WORKFLOW_INPUT_OUTCOME_SET, 'failed')
    })
  );
}

// ---- retention sweeps -------------------------------------------------------

/** What a retention sweep deletes (`ihub.retention.kind`). */
export const RETENTION_KINDS = Object.freeze([
  'chat',
  'original_file',
  'notification',
  'announcement',
  'agent',
  'agent_change',
  'user_workflow'
]);

/** Why it was deleted (`ihub.retention.rule`): too old, over the count, a temporary chat. */
export const RETENTION_RULES = Object.freeze(['age', 'count', 'temporary']);

const RETENTION_KIND_SET = new Set(RETENTION_KINDS);
const RETENTION_RULE_SET = new Set(RETENTION_RULES);

/**
 * Count what a retention sweep deleted (`ihub.retention.deleted`). Nothing is
 * recorded for a count of 0.
 *
 * @param {string} kind - One of {@link RETENTION_KINDS}; else `other`
 * @param {string} rule - One of {@link RETENTION_RULES}; else `other`
 * @param {number} [count=1]
 *
 * @example
 * recordRetentionDeleted('chat', 'age', 12);
 */
export function recordRetentionDeleted(kind, rule, count = 1) {
  if (!retentionDeletedCounter) return;
  if (!Number.isInteger(count) || count < 1) return;
  safely('retention deleted', () =>
    retentionDeletedCounter.add(count, {
      'ihub.retention.kind': inSet(kind, RETENTION_KIND_SET),
      'ihub.retention.rule': inSet(rule, RETENTION_RULE_SET)
    })
  );
}

// ---- how agent tasks ended ---------------------------------------------------

/** What the question found (`ihub.agent.end_state`); `failed`: it got no usable reply. */
export const AGENT_END_ANSWERS = Object.freeze([
  'done',
  'no_change',
  'blocked',
  'needs_attention',
  'failed'
]);

const AGENT_END_SET = new Set(AGENT_END_ANSWERS);

/**
 * Count one question how the task of an agent ended (`ihub.agents.end_questions`).
 *
 * @param {string} endState - One of {@link AGENT_END_ANSWERS}; else `other`
 *
 * @example
 * recordAgentEndQuestion('blocked');
 */
export function recordAgentEndQuestion(endState) {
  if (!agentEndQuestionsCounter) return;
  safely('agent end question', () =>
    agentEndQuestionsCounter.add(1, { 'ihub.agent.end_state': inSet(endState, AGENT_END_SET) })
  );
}

// ---- case files ---------------------------------------------------------------

/** What a case file holds of the texts (`ihub.case_file.content`). */
export const CASE_FILE_LEVELS = Object.freeze(['none', 'masked']);

/** Who made it (`ihub.case_file.reader`). */
export const CASE_FILE_READERS = Object.freeze(['owner', 'admin']);

const CASE_FILE_LEVEL_SET = new Set(CASE_FILE_LEVELS);
const CASE_FILE_READER_SET = new Set(CASE_FILE_READERS);

/**
 * Count one case file (`ihub.case_files`).
 *
 * @param {string} content - One of {@link CASE_FILE_LEVELS}; else `other`
 * @param {string} reader - One of {@link CASE_FILE_READERS}; else `other`
 *
 * @example
 * recordCaseFile('none', 'admin');
 */
export function recordCaseFile(content, reader) {
  if (!caseFilesCounter) return;
  safely('case file', () =>
    caseFilesCounter.add(1, {
      'ihub.case_file.content': inSet(content, CASE_FILE_LEVEL_SET),
      'ihub.case_file.reader': inSet(reader, CASE_FILE_READER_SET)
    })
  );
}

// ---- goal checks of agent runs ("Work until done") --------------------------

/** What a goal check found (`ihub.goal.verdict`); `failed`: the check got no usable verdict. */
export const GOAL_VERDICTS = Object.freeze(['not_met', 'met', 'impossible', 'failed']);

/** How the goal of a run ended (`ihub.goal.outcome`). */
export const GOAL_OUTCOMES = Object.freeze([
  'met',
  'impossible',
  'not_met',
  'no_progress',
  'failed',
  'handed_back',
  'budget_tokens',
  'budget_time',
  'budget_rounds'
]);

const GOAL_VERDICT_SET = new Set(GOAL_VERDICTS);
const GOAL_OUTCOME_SET = new Set(GOAL_OUTCOMES);

/**
 * Count one goal check (`ihub.agents.goal.checks`).
 *
 * @param {string} verdict - One of {@link GOAL_VERDICTS}; else `other`
 *
 * @example
 * recordGoalCheck('not_met');
 */
export function recordGoalCheck(verdict) {
  if (!goalChecksCounter) return;
  safely('goal check', () =>
    goalChecksCounter.add(1, { 'ihub.goal.verdict': inSet(verdict, GOAL_VERDICT_SET) })
  );
}

/**
 * Count how the goal of one run ended (`ihub.agents.goal.runs`).
 *
 * @param {string} outcome - One of {@link GOAL_OUTCOMES}; else `other`
 *
 * @example
 * recordGoalRun('met');
 */
export function recordGoalRun(outcome) {
  if (!goalRunsCounter) return;
  safely('goal run', () =>
    goalRunsCounter.add(1, { 'ihub.goal.outcome': inSet(outcome, GOAL_OUTCOME_SET) })
  );
}

/**
 * How a change of a plan ended (`ihub.plan.outcome`): `stored` (a new
 * revision), `repeated` (the same call again, its revision returned),
 * `unchanged` (the plan equals the last revision), or the refusal: `locked`,
 * `limit`, `invalid`, `immutable`, `conflict`.
 */
export const PLAN_AMEND_OUTCOMES = Object.freeze([
  'stored',
  'repeated',
  'unchanged',
  'locked',
  'limit',
  'invalid',
  'immutable',
  'conflict'
]);

const PLAN_AMEND_OUTCOME_SET = new Set(PLAN_AMEND_OUTCOMES);

/**
 * Count one change of a plan (`ihub.workflow.plan.amends`).
 *
 * @param {string} outcome - One of {@link PLAN_AMEND_OUTCOMES}; else `other`
 *
 * @example
 * recordPlanAmend('stored');
 */
export function recordPlanAmend(outcome) {
  if (!planAmendsCounter) return;
  safely('plan amend', () =>
    planAmendsCounter.add(1, { 'ihub.plan.outcome': inSet(outcome, PLAN_AMEND_OUTCOME_SET) })
  );
}

/** Forget the dependency states (tests only). */
export function resetDependencyStatesForTests() {
  dependencyStates.clear();
}

// ---- UI theme (#4221) ------------------------------------------------------

/** The looks `ui.look` reports (shared/looks.js). */
export const UI_LOOKS = Object.freeze(['intrafind', 'classic']);

/**
 * Where the theme comes from (`ui.theme_source`): the stock values, an admin's
 * own colours or CSS, an imported or synced iFinder theme, or a host page.
 * `host` is reserved: the server cannot see the host theme bridge.
 */
export const UI_THEME_SOURCES = Object.freeze(['default', 'custom', 'imported', 'synced', 'host']);

const UI_LOOK_SET = new Set(UI_LOOKS);
const UI_THEME_SOURCE_SET = new Set(UI_THEME_SOURCES);

/**
 * Register the source of the `ihub.ui.theme` gauge: a synchronous function that
 * returns the current look and theme source. Values outside the closed sets
 * are reported as `classic` and `default`.
 *
 * @param {() => {look: string, source: string}} provider
 * @example
 * registerUiThemeObserver(() => ({ look: 'intrafind', source: 'default' }));
 */
export function registerUiThemeObserver(provider) {
  uiThemeProvider = typeof provider === 'function' ? provider : null;
}

/**
 * The labels of one `ihub.ui.theme` observation, mapped into the closed sets.
 *
 * @param {{look?: string, source?: string}|null|undefined} state
 * @returns {{'ui.look': string, 'ui.theme_source': string}}
 */
export function uiThemeLabels(state) {
  return {
    'ui.look': UI_LOOK_SET.has(state?.look) ? state.look : 'classic',
    'ui.theme_source': UI_THEME_SOURCE_SET.has(state?.source) ? state.source : 'default'
  };
}

function attachUiThemeObserver() {
  if (!uiThemeGauge) return;
  uiThemeGauge.addCallback(result => {
    if (!uiThemeProvider) return;
    try {
      result.observe(1, uiThemeLabels(uiThemeProvider()));
    } catch (error) {
      // The error class only: a message could carry configuration content.
      logger.warn('Failed to observe the UI theme', {
        component: 'Telemetry',
        errorType: error?.name || 'Error'
      });
    }
  });
}

/** What started a run without a person (`ihub.workflow.trigger_kind`); else `other`. */
export const WORKFLOW_TRIGGER_KINDS = Object.freeze(['schedule', 'webhook', 'mail', 'other']);
const WORKFLOW_TRIGGER_KIND_SET = new Set(WORKFLOW_TRIGGER_KINDS);

/**
 * What came of a trigger (`ihub.workflow.trigger_outcome`); else `failed`.
 * `started`: a run started; `held`: unattended runs are paused by an admin;
 * `paused`: the trigger itself is paused (by an admin, or because its owner
 * may no longer run the workflow); `skipped`: nothing to start (the workflow
 * or the trigger is gone); `failed`: the start failed.
 */
export const WORKFLOW_TRIGGER_OUTCOMES = Object.freeze([
  'started',
  'held',
  'paused',
  'skipped',
  'failed'
]);
const WORKFLOW_TRIGGER_OUTCOME_SET = new Set(WORKFLOW_TRIGGER_OUTCOMES);

/**
 * What a look into a mailbox came to (`ihub.workflow.mail_check_outcome`); else `unavailable`.
 * `skipped`: the trigger or unattended runs are paused, or the trigger is gone.
 */
export const WORKFLOW_MAIL_CHECK_OUTCOMES = Object.freeze([
  'ok',
  'skipped',
  'not_connected',
  'no_access',
  'unavailable'
]);
const WORKFLOW_MAIL_CHECK_OUTCOME_SET = new Set(WORKFLOW_MAIL_CHECK_OUTCOMES);

/**
 * One look into a mailbox for new mail (`ihub.workflow.mail_check.duration`).
 * The outcome only: no mailbox, workflow, trigger or owner.
 *
 * @param {{outcome: string, seconds: number}} check
 */
export function recordWorkflowMailCheck({ outcome, seconds } = {}) {
  if (!workflowMailCheckHistogram) return;
  safely('workflow mail check', () =>
    workflowMailCheckHistogram.record(seconds, {
      'ihub.workflow.mail_check_outcome': inSet(
        outcome,
        WORKFLOW_MAIL_CHECK_OUTCOME_SET,
        'unavailable'
      )
    })
  );
}

/** Why a webhook call started nothing (`ihub.workflow.webhook_rejection`); else `other`. */
export const WEBHOOK_REJECTION_REASONS = Object.freeze([
  'not_found',
  'no_secret',
  'malformed',
  'stale',
  'bad_signature',
  'bad_body',
  'too_large',
  'replayed',
  'busy',
  'rate_limited',
  'paused',
  'other'
]);
const WEBHOOK_REJECTION_SET = new Set(WEBHOOK_REJECTION_REASONS);

/**
 * One workflow somebody created or changed (`ihub.workflow.saves`). No
 * workflow, name or person.
 *
 * @param {{scope: string, save: string, builtBy: string}} saved - One of
 *   {@link WORKFLOW_SCOPES}, {@link WORKFLOW_SAVES} and {@link WORKFLOW_BUILDERS}
 */
export function recordWorkflowSave({ scope, save, builtBy } = {}) {
  if (!workflowSavesCounter) return;
  safely('workflow save', () =>
    workflowSavesCounter.add(1, {
      'ihub.workflow.scope': inSet(scope, WORKFLOW_SCOPE_SET),
      'ihub.workflow.save': inSet(save, WORKFLOW_SAVE_SET),
      'ihub.workflow.built_by': inSet(builtBy, WORKFLOW_BUILDER_SET)
    })
  );
}

/**
 * One workflow run that started (`ihub.workflow.starts`), counted once however
 * often it pauses and goes on.
 *
 * @param {string} startedBy - One of {@link WORKFLOW_STARTS}
 */
export function recordWorkflowStart(startedBy) {
  if (!workflowStartsCounter) return;
  safely('workflow start', () =>
    workflowStartsCounter.add(1, {
      'ihub.workflow.started_by': inSet(startedBy, WORKFLOW_START_SET)
    })
  );
}

/**
 * One workflow run that ended while it waited for a person
 * (`ihub.workflow.abandoned`): nobody answered before it was stopped or gave up.
 *
 * @param {string} startedBy - One of {@link WORKFLOW_STARTS}
 */
export function recordWorkflowAbandoned(startedBy) {
  if (!workflowAbandonedCounter) return;
  safely('workflow abandoned', () =>
    workflowAbandonedCounter.add(1, {
      'ihub.workflow.started_by': inSet(startedBy, WORKFLOW_START_SET)
    })
  );
}

/**
 * One trigger of a workflow that came due or was called
 * (`ihub.workflow.trigger.fires`). Kind and outcome only: no workflow, trigger or owner.
 *
 * @param {{kind: string, outcome: string}} fire
 */
export function recordWorkflowTriggerFire({ kind, outcome } = {}) {
  if (!workflowTriggerFiresCounter) return;
  safely('workflow trigger fire', () =>
    workflowTriggerFiresCounter.add(1, {
      'ihub.workflow.trigger_kind': inSet(kind, WORKFLOW_TRIGGER_KIND_SET),
      'ihub.workflow.trigger_outcome': inSet(outcome, WORKFLOW_TRIGGER_OUTCOME_SET, 'failed')
    })
  );
}

/**
 * One call of a workflow webhook that started nothing (`ihub.workflow.webhook.rejections`).
 *
 * @param {string} reason - One of {@link WEBHOOK_REJECTION_REASONS}.
 */
export function recordWorkflowWebhookRejection(reason) {
  if (!workflowWebhookRejectionsCounter) return;
  safely('workflow webhook rejection', () =>
    workflowWebhookRejectionsCounter.add(1, {
      'ihub.workflow.webhook_rejection': inSet(reason, WEBHOOK_REJECTION_SET)
    })
  );
}

/**
 * What came of a call of a scheduled task's webhook (`ihub.task_webhook.outcome`):
 * `accepted` started a run, `completed` finished an earlier delivery of the
 * same call; the others started nothing. Else `other`.
 */
export const TASK_WEBHOOK_OUTCOMES = Object.freeze([
  'accepted',
  'completed',
  'malformed',
  'bad_signature',
  'stale',
  'replayed',
  'not_found',
  'inactive',
  'busy',
  'too_large',
  'rate_limited',
  'other'
]);
const TASK_WEBHOOK_OUTCOME_SET = new Set(TASK_WEBHOOK_OUTCOMES);

/**
 * One call of a scheduled task's webhook (`ihub.task.webhook.calls`). The
 * outcome only: no task, webhook, agent or caller.
 *
 * @param {string} outcome - One of {@link TASK_WEBHOOK_OUTCOMES}.
 */
export function recordTaskWebhookCall(outcome) {
  if (!taskWebhookCallsCounter) return;
  safely('task webhook call', () =>
    taskWebhookCallsCounter.add(1, {
      'ihub.task_webhook.outcome': inSet(outcome, TASK_WEBHOOK_OUTCOME_SET)
    })
  );
}

/**
 * What a pass of an agent's learning job came to (`ihub.agent_learning.outcome`):
 * `proposed` (at least one new proposal), `nothing_found`, `no_runs` (no new
 * run to read), `failed`. Else `other`.
 */
export const AGENT_LEARNING_OUTCOMES = Object.freeze([
  'proposed',
  'nothing_found',
  'no_runs',
  'failed',
  'other'
]);
const AGENT_LEARNING_OUTCOME_SET = new Set(AGENT_LEARNING_OUTCOMES);

/** What started a pass (`ihub.agent_learning.trigger`): the nightly job or the owner. */
export const AGENT_LEARNING_TRIGGERS = Object.freeze(['schedule', 'owner', 'other']);
const AGENT_LEARNING_TRIGGER_SET = new Set(AGENT_LEARNING_TRIGGERS);

/**
 * One pass of an agent's learning job (`ihub.agent.learning.passes`,
 * `ihub.agent.learning.duration`). Outcome and trigger only: no agent, person
 * or lesson text.
 *
 * @param {string} outcome - One of {@link AGENT_LEARNING_OUTCOMES}.
 * @param {string} trigger - One of {@link AGENT_LEARNING_TRIGGERS}.
 * @param {number} seconds
 */
export function recordAgentLearningPass(outcome, trigger, seconds) {
  const labels = {
    'ihub.agent_learning.outcome': inSet(outcome, AGENT_LEARNING_OUTCOME_SET),
    'ihub.agent_learning.trigger': inSet(trigger, AGENT_LEARNING_TRIGGER_SET)
  };
  if (agentLearningPassesCounter) {
    safely('agent learning pass', () => agentLearningPassesCounter.add(1, labels));
  }
  if (agentLearningDurationHistogram && Number.isFinite(seconds) && seconds >= 0) {
    safely('agent learning duration', () => agentLearningDurationHistogram.record(seconds, labels));
  }
}

/**
 * What the check of a proposed lesson came to (`ihub.agent_learning.check_outcome`):
 * `better`, `same` or `worse` with the lesson, `not_possible` (no run of the
 * owner to answer again), `failed`. Else `other`.
 */
export const AGENT_LESSON_CHECK_OUTCOMES = Object.freeze([
  'better',
  'same',
  'worse',
  'not_possible',
  'failed',
  'other'
]);
const AGENT_LESSON_CHECK_OUTCOME_SET = new Set(AGENT_LESSON_CHECK_OUTCOMES);

/**
 * What started the check of a lesson (`ihub.agent_learning.check_trigger`): the
 * learning job when it proposed the lesson, or the owner.
 */
export const AGENT_LESSON_CHECK_TRIGGERS = Object.freeze(['proposal', 'owner', 'other']);
const AGENT_LESSON_CHECK_TRIGGER_SET = new Set(AGENT_LESSON_CHECK_TRIGGERS);

/**
 * One check of a proposed lesson (`ihub.agent.learning.checks`,
 * `ihub.agent.learning.check_duration`). Outcome and trigger only: no agent,
 * person, lesson text, request or answer.
 *
 * @param {string} outcome - One of {@link AGENT_LESSON_CHECK_OUTCOMES}.
 * @param {string} trigger - One of {@link AGENT_LESSON_CHECK_TRIGGERS}.
 * @param {number} seconds
 */
export function recordAgentLessonCheck(outcome, trigger, seconds) {
  const labels = {
    'ihub.agent_learning.check_outcome': inSet(outcome, AGENT_LESSON_CHECK_OUTCOME_SET),
    'ihub.agent_learning.check_trigger': inSet(trigger, AGENT_LESSON_CHECK_TRIGGER_SET)
  };
  if (agentLessonChecksCounter) {
    safely('agent lesson check', () => agentLessonChecksCounter.add(1, labels));
  }
  if (agentLessonCheckDurationHistogram && Number.isFinite(seconds) && seconds >= 0) {
    safely('agent lesson check duration', () =>
      agentLessonCheckDurationHistogram.record(seconds, labels)
    );
  }
}

/**
 * What a completion of an agent's per-person chat index came to
 * (`ihub.agent_chat_index.outcome`): `incomplete` when a document was
 * unreadable or a copy failed meanwhile, so the copy is not marked complete.
 */
export const AGENT_CHAT_INDEX_OUTCOMES = Object.freeze([
  'completed',
  'incomplete',
  'failed',
  'other'
]);
const AGENT_CHAT_INDEX_OUTCOME_SET = new Set(AGENT_CHAT_INDEX_OUTCOMES);

/**
 * One completion of an agent's per-person chat index
 * (`ihub.agent.chat_index.completions`, `ihub.agent.chat_index.duration`).
 * The outcome only: no agent, person or chat.
 *
 * @param {string} outcome - One of {@link AGENT_CHAT_INDEX_OUTCOMES}.
 * @param {number} seconds
 */
export function recordAgentChatIndexCompletion(outcome, seconds) {
  const labels = {
    'ihub.agent_chat_index.outcome': inSet(outcome, AGENT_CHAT_INDEX_OUTCOME_SET)
  };
  if (agentChatIndexCompletionsCounter) {
    safely('agent chat index completion', () => agentChatIndexCompletionsCounter.add(1, labels));
  }
  if (agentChatIndexDurationHistogram && Number.isFinite(seconds) && seconds >= 0) {
    safely('agent chat index duration', () =>
      agentChatIndexDurationHistogram.record(seconds, labels)
    );
  }
}

/** Whether an entry of the change record was written (`ihub.agent_change.outcome`). */
export const AGENT_CHANGE_OUTCOMES = Object.freeze(['recorded', 'failed']);
const AGENT_CHANGE_OUTCOME_SET = new Set(AGENT_CHANGE_OUTCOMES);

/**
 * One entry of the change record of agents (`ihub.agent.changes`). A `failed`
 * one is a change an admin will not find: which agent and tool is in the log.
 *
 * @param {string} outcome - One of {@link AGENT_CHANGE_OUTCOMES}.
 */
export function recordAgentChangeEntry(outcome) {
  if (!agentChangesCounter || !AGENT_CHANGE_OUTCOME_SET.has(outcome)) return;
  safely('agent change entry', () =>
    agentChangesCounter.add(1, { 'ihub.agent_change.outcome': outcome })
  );
}

/** What can be wrong with an agent (`ihub.agent_problem.kind`; `agents/agentProblems.js`). */
export const AGENT_PROBLEM_KINDS = Object.freeze([
  'not_moving',
  'blocked',
  'failing',
  'circling',
  'waiting',
  'silent'
]);
const AGENT_PROBLEM_KIND_SET = new Set(AGENT_PROBLEM_KINDS);

/**
 * What happened to the owner of an agent (`ihub.agent_owner.change`;
 * `agents/agentOwnership.js`): their account was deleted (`left`), an
 * administrator found a new owner (`transferred`), the owner gave it away
 * (`handed_over`), or it became a provided agent (`provided`).
 */
export const AGENT_OWNER_CHANGES = Object.freeze([
  'left',
  'transferred',
  'handed_over',
  'provided'
]);
const AGENT_OWNER_CHANGE_SET = new Set(AGENT_OWNER_CHANGES);

/**
 * Count a change of an agent's owner.
 *
 * @param {string} change - One of {@link AGENT_OWNER_CHANGES}.
 */
export function recordAgentOwnerChange(change) {
  if (!agentOwnerChangesCounter || !AGENT_OWNER_CHANGE_SET.has(change)) return;
  safely('agent owner change', () =>
    agentOwnerChangesCounter.add(1, { 'ihub.agent_owner.change': change })
  );
}

/**
 * What came of a scheduled run whose model does not answer
 * (`ihub.model_wait.outcome`; `scheduler/tasks/modelWait.js`): it began to wait
 * (`waiting`), its model answered and it started (`started`), the time ran out
 * (`expired`), or a newer run of the task took its place (`superseded`).
 */
export const MODEL_WAIT_OUTCOMES = Object.freeze(['waiting', 'started', 'expired', 'superseded']);
const MODEL_WAIT_OUTCOME_SET = new Set(MODEL_WAIT_OUTCOMES);

/**
 * What a restart after a model outage did with a run
 * (`ihub.outage_restart.outcome`; `scheduler/tasks/modelOutages.js`): started it,
 * or why it was left out.
 */
export const OUTAGE_RESTART_OUTCOMES = Object.freeze([
  'started',
  'may_have_changed',
  'newer_run',
  'later_success',
  'already_restarted',
  'not_active',
  'busy'
]);
const OUTAGE_RESTART_OUTCOME_SET = new Set(OUTAGE_RESTART_OUTCOMES);

/**
 * Count a step of a run that waits for its model.
 *
 * @param {string} outcome - One of {@link MODEL_WAIT_OUTCOMES}.
 */
export function recordModelWait(outcome) {
  if (!modelWaitsCounter || !MODEL_WAIT_OUTCOME_SET.has(outcome)) return;
  safely('model wait', () => modelWaitsCounter.add(1, { 'ihub.model_wait.outcome': outcome }));
}

/**
 * Count what a restart after an outage did with runs.
 *
 * @param {string} outcome - One of {@link OUTAGE_RESTART_OUTCOMES}.
 * @param {number} count
 */
export function recordOutageRestart(outcome, count) {
  if (!outageRestartsCounter || !OUTAGE_RESTART_OUTCOME_SET.has(outcome) || !(count > 0)) return;
  safely('outage restart', () =>
    outageRestartsCounter.add(count, { 'ihub.outage_restart.outcome': outcome })
  );
}

/** How long a run waits for a person (`ihub.agent_wait.state`): as allowed, or longer. */
export const AGENT_WAITS = Object.freeze(['within', 'overdue']);

/**
 * Count a problem of an agent that began.
 *
 * @param {string} kind - One of {@link AGENT_PROBLEM_KINDS}.
 */
export function recordAgentProblem(kind) {
  if (!agentProblemsCounter || !AGENT_PROBLEM_KIND_SET.has(kind)) return;
  safely('agent problem', () => agentProblemsCounter.add(1, { 'ihub.agent_problem.kind': kind }));
}

/**
 * Set how many runs of agents wait for a person.
 *
 * @param {{within: number, overdue: number}|null} runs - null: this process no longer counts them.
 */
export function setAgentWaitingRuns(runs) {
  agentWaitingRuns = runs;
}

/**
 * One daily cleanup of the change record of agents
 * (`ihub.agent.changes.cleanup.duration`). While it fails, entries stay past
 * their retention.
 *
 * @param {'ok'|'failed'} outcome
 * @param {number} seconds
 */
export function recordAgentChangesCleanup(outcome, seconds) {
  if (!agentChangesCleanupHistogram || !Number.isFinite(seconds) || seconds < 0) return;
  const labels = { 'ihub.agent_change.cleanup_outcome': inSet(outcome, SWEEP_OUTCOME_SET) };
  safely('agent changes cleanup', () => agentChangesCleanupHistogram.record(seconds, labels));
}

/** The stages of `ihub.guardrail.*`. */
export const GUARDRAIL_STAGES = Object.freeze(['input', 'output', 'toolArguments', 'toolResult']);
const GUARDRAIL_STAGE_SET = new Set(GUARDRAIL_STAGES);

/** The detector types of `ihub.guardrail.*`; `none` when nothing fired. */
export const GUARDRAIL_DETECTORS = Object.freeze([
  'builtin',
  'regex',
  'wordlist',
  'secrets',
  'webhook',
  'entities',
  'modelCheck',
  'mixed',
  'none'
]);
const GUARDRAIL_DETECTOR_SET = new Set(GUARDRAIL_DETECTORS);

/** What one guardrail check came to. */
export const GUARDRAIL_OUTCOMES = Object.freeze(['pass', 'hit', 'error', 'timeout']);
const GUARDRAIL_OUTCOME_SET = new Set(GUARDRAIL_OUTCOMES);

/**
 * What one job of the guardrail check thread came to. Anything but `ok` is
 * checked on the event loop by the caller, except `cancelled` (the caller gave up).
 */
export const GUARDRAIL_THREAD_OUTCOMES = Object.freeze([
  'ok',
  'error',
  'thread_ended',
  'timeout',
  'queue_full',
  'cancelled'
]);
const GUARDRAIL_THREAD_OUTCOME_SET = new Set(GUARDRAIL_THREAD_OUTCOMES);

/**
 * Record one job of the guardrail check thread (`ihub.guardrail.thread.jobs`,
 * `ihub.guardrail.thread.duration`).
 *
 * @param {string} outcome - One of {@link GUARDRAIL_THREAD_OUTCOMES}
 * @param {number} [seconds] - From hand-over to answer, waiting included
 *
 * @example
 * recordGuardrailThreadJob('ok', 0.41);
 */
export function recordGuardrailThreadJob(outcome, seconds) {
  if (!guardrailThreadJobsCounter) return;
  const value = inSet(outcome, GUARDRAIL_THREAD_OUTCOME_SET);
  safely('guardrail thread job', () => {
    guardrailThreadJobsCounter.add(1, { 'guardrail.thread_outcome': value });
    if (!Number.isFinite(seconds) || seconds < 0) return;
    guardrailThreadDurationHistogram.record(seconds, {
      'guardrail.thread_outcome': value,
      ...(value === 'ok' || value === 'cancelled' ? {} : { 'error.type': value })
    });
  });
}

/** How a redaction job ended, or what happened to it (#4436). */
export const REDACTION_JOB_OUTCOMES = Object.freeze([
  'ready',
  'failed',
  'rejected',
  'deleted',
  'expired'
]);
const REDACTION_JOB_OUTCOME_SET = new Set(REDACTION_JOB_OUTCOMES);

/** The formats a redaction job has; `other` for an upload refused before it had one. */
export const REDACTION_METRIC_FORMATS = Object.freeze(['text', 'pdf', 'docx', 'other']);
const REDACTION_FORMAT_SET = new Set(REDACTION_METRIC_FORMATS);

/** The stages of a redaction job that are timed. */
export const REDACTION_STAGES = Object.freeze(['analyse', 'apply']);
const REDACTION_STAGE_SET = new Set(REDACTION_STAGES);

/**
 * Count a redaction job by how it ended (`ihub.redaction.jobs`). Never the
 * app, the person or the file.
 *
 * @param {string} outcome - One of {@link REDACTION_JOB_OUTCOMES}
 * @param {string} format - One of {@link REDACTION_METRIC_FORMATS}
 *
 * @example
 * recordRedactionJob('ready', 'text');
 */
export function recordRedactionJob(outcome, format) {
  if (!redactionJobsCounter) return;
  safely('redaction job', () => {
    redactionJobsCounter.add(1, {
      'redaction.outcome': inSet(outcome, REDACTION_JOB_OUTCOME_SET),
      'redaction.format': inSet(format, REDACTION_FORMAT_SET)
    });
  });
}

/**
 * Record the time one stage of a redaction job took (`ihub.redaction.duration`).
 *
 * @param {string} stage - One of {@link REDACTION_STAGES}
 * @param {string} format - One of {@link REDACTION_METRIC_FORMATS}
 * @param {number} seconds
 * @param {string} [errorType] - `verify_failed` or `error` when the stage failed
 *
 * @example
 * recordRedactionStage('apply', 'text', 0.02);
 */
export function recordRedactionStage(stage, format, seconds, errorType) {
  if (!redactionDurationHistogram || !Number.isFinite(seconds) || seconds < 0) return;
  safely('redaction stage', () => {
    redactionDurationHistogram.record(seconds, {
      'redaction.stage': inSet(stage, REDACTION_STAGE_SET),
      'redaction.format': inSet(format, REDACTION_FORMAT_SET),
      ...(errorType
        ? { 'error.type': errorType === 'verify_failed' ? 'verify_failed' : 'error' }
        : {})
    });
  });
}

/** How a guardrail evaluation run ended (#4433). */
export const GUARDRAIL_EVAL_OUTCOMES = Object.freeze([
  'done',
  'failed',
  'cancelled',
  'interrupted'
]);
const GUARDRAIL_EVAL_OUTCOME_SET = new Set(GUARDRAIL_EVAL_OUTCOMES);

/** What an evaluation run measures: one detector type, or a whole guardrail. */
export const GUARDRAIL_EVAL_DETECTORS = Object.freeze([
  'builtin',
  'regex',
  'wordlist',
  'guardrail',
  'entities'
]);
const GUARDRAIL_EVAL_DETECTOR_SET = new Set(GUARDRAIL_EVAL_DETECTORS);

/**
 * Record how one guardrail evaluation run ended (`ihub.guardrail_eval.runs`,
 * `ihub.guardrail_eval.duration`). Never a set or guardrail id: admins name those.
 *
 * @param {string} outcome - One of {@link GUARDRAIL_EVAL_OUTCOMES}
 * @param {number} [seconds]
 *
 * @example
 * recordGuardrailEvalRun('done', 0.42);
 */
export function recordGuardrailEvalRun(outcome, seconds) {
  if (!guardrailEvalRunsCounter) return;
  const value = inSet(outcome, GUARDRAIL_EVAL_OUTCOME_SET);
  safely('guardrail evaluation run', () => {
    guardrailEvalRunsCounter.add(1, { 'guardrail_eval.outcome': value });
    if (!Number.isFinite(seconds) || seconds < 0) return;
    guardrailEvalDurationHistogram.record(seconds, { 'guardrail_eval.outcome': value });
  });
}

/**
 * Record the time one detector of an evaluation run took over the whole set
 * (`ihub.guardrail_eval.detector.duration`).
 *
 * @param {string} detector - One of {@link GUARDRAIL_EVAL_DETECTORS}
 * @param {number} seconds
 * @param {string} [errorType] - Set when the detector failed on some texts
 *
 * @example
 * recordGuardrailEvalDetector('builtin', 0.004);
 */
export function recordGuardrailEvalDetector(detector, seconds, errorType) {
  if (!guardrailEvalDetectorDurationHistogram) return;
  if (!Number.isFinite(seconds) || seconds < 0) return;
  safely('guardrail evaluation detector', () =>
    guardrailEvalDetectorDurationHistogram.record(seconds, {
      'guardrail.detector': inSet(detector, GUARDRAIL_EVAL_DETECTOR_SET),
      ...(errorType ? { 'error.type': inSet(errorType, new Set(['error', 'timeout'])) } : {})
    })
  );
}

/** The action a guardrail took on the call (`pass` when it took none). */
export const GUARDRAIL_ACTIONS = Object.freeze(['pass', 'observe', 'mask', 'warn', 'block']);
const GUARDRAIL_ACTION_SET = new Set(GUARDRAIL_ACTIONS);

/**
 * Record the values one model call sent as placeholders (`ihub.guardrail.masked`).
 * Never a kind or a value: only how many.
 *
 * @param {number} count - Distinct values masked in the call
 * @param {string} [stage='input'] - One of {@link GUARDRAIL_STAGES}
 *
 * @example
 * recordGuardrailMasked(2);
 */
export function recordGuardrailMasked(count, stage = 'input') {
  if (!guardrailMaskedCounter) return;
  if (!Number.isInteger(count) || count <= 0) return;
  safely('guardrail masked', () =>
    guardrailMaskedCounter.add(count, { 'guardrail.stage': inSet(stage, GUARDRAIL_STAGE_SET) })
  );
}

/** What one call of a guardrail's check service came to. */
export const GUARDRAIL_WEBHOOK_OUTCOMES = Object.freeze([
  'allow',
  'flag',
  'error',
  'timeout',
  'circuit_open'
]);
const GUARDRAIL_WEBHOOK_OUTCOME_SET = new Set(GUARDRAIL_WEBHOOK_OUTCOMES);

/**
 * Record one call of a guardrail's check service (`ihub.guardrail.webhook.calls`).
 * Its duration is `ihub.outbound.request.duration` with `kind=guardrail`.
 *
 * @param {string} outcome - One of {@link GUARDRAIL_WEBHOOK_OUTCOMES}
 *
 * @example
 * recordGuardrailWebhook('flag');
 */
export function recordGuardrailWebhook(outcome) {
  if (!guardrailWebhookCounter) return;
  safely('guardrail webhook', () =>
    guardrailWebhookCounter.add(1, {
      'guardrail.webhook_outcome': inSet(outcome, GUARDRAIL_WEBHOOK_OUTCOME_SET)
    })
  );
}

/** What one model check came to (#4435). */
export const GUARDRAIL_MODEL_CHECK_OUTCOMES = Object.freeze([
  'allow',
  'flag',
  'timeout',
  'unparseable',
  'unavailable',
  'refused',
  'error'
]);
const GUARDRAIL_MODEL_CHECK_OUTCOME_SET = new Set(GUARDRAIL_MODEL_CHECK_OUTCOMES);

/**
 * Record one model check of a guardrail (`ihub.guardrail.model_check.calls`,
 * `ihub.guardrail.model_check.duration`). The checking model's own call is
 * an ordinary model call with surface `guardrail`.
 *
 * @param {Object} check
 * @param {string} check.stage - One of {@link GUARDRAIL_STAGES}
 * @param {string} check.outcome - One of {@link GUARDRAIL_MODEL_CHECK_OUTCOMES}
 * @param {number} [check.seconds]
 *
 * @example
 * recordGuardrailModelCheck({ stage: 'input', outcome: 'allow', seconds: 0.64 });
 */
export function recordGuardrailModelCheck({ stage, outcome, seconds }) {
  if (!guardrailModelCheckCounter) return;
  const labels = {
    'guardrail.stage': inSet(stage, GUARDRAIL_STAGE_SET),
    'guardrail.model_check_outcome': inSet(outcome, GUARDRAIL_MODEL_CHECK_OUTCOME_SET)
  };
  safely('guardrail model check', () => {
    guardrailModelCheckCounter.add(1, labels);
    if (Number.isFinite(seconds) && seconds >= 0) {
      guardrailModelCheckDurationHistogram.record(seconds, labels);
    }
  });
}

/** How an answer waits for a model check that may refuse it (#4435). */
export const GUARDRAIL_MODEL_CHECK_TIMINGS = Object.freeze(['interrupt', 'hold']);
const GUARDRAIL_MODEL_CHECK_TIMING_SET = new Set(GUARDRAIL_MODEL_CHECK_TIMINGS);

/**
 * Record how long an answer was held back for a model check (#4435): with
 * `hold`, from the first chunk held to the verdict; with `interrupt`, how
 * long the end of the answer (or a tool call) waited.
 *
 * @param {Object} wait
 * @param {string} wait.stage - `input` or `output`
 * @param {string} wait.timing - GUARDRAIL_MODEL_CHECK_TIMINGS
 * @param {number} wait.seconds
 *
 * @example
 * recordGuardrailModelCheckWait({ stage: 'input', timing: 'hold', seconds: 0.4 });
 */
export function recordGuardrailModelCheckWait({ stage, timing, seconds }) {
  if (!guardrailModelCheckWaitHistogram) return;
  if (!(Number.isFinite(seconds) && seconds >= 0)) return;
  const labels = {
    'guardrail.stage': inSet(stage, GUARDRAIL_STAGE_SET),
    'guardrail.timing': inSet(timing, GUARDRAIL_MODEL_CHECK_TIMING_SET)
  };
  safely('guardrail model check wait', () =>
    guardrailModelCheckWaitHistogram.record(seconds, labels)
  );
}

/** How reading a text with an entity model for a guardrail ended (#4434). */
export const GUARDRAIL_ENTITY_OUTCOMES = Object.freeze([
  'ok',
  'cached',
  'error',
  'timeout',
  'unavailable'
]);
const GUARDRAIL_ENTITY_OUTCOME_SET = new Set(GUARDRAIL_ENTITY_OUTCOMES);

/** Who waits for the entity model thread: chats and tools first, then the rest. */
export const GUARDRAIL_ENTITY_PRIORITIES = Object.freeze(['interactive', 'batch']);
const GUARDRAIL_ENTITY_PRIORITY_SET = new Set(GUARDRAIL_ENTITY_PRIORITIES);

/** Closed codes an entity model load fails with (`entityPool.js`). */
const GUARDRAIL_ENTITY_LOAD_ERRORS = new Set([
  'MODEL_INVALID',
  'MODEL_CHANGED',
  'DETECT_FAILED',
  'THREAD_TIMEOUT',
  'THREAD_ERROR',
  'THREAD_EXIT'
]);

/**
 * Record one text a guardrail had an entity model read
 * (`ihub.guardrail.entities.detections`).
 *
 * @param {string} outcome - One of {@link GUARDRAIL_ENTITY_OUTCOMES}
 *
 * @example
 * recordGuardrailEntityDetection('cached');
 */
export function recordGuardrailEntityDetection(outcome) {
  if (!guardrailEntityDetectionsCounter) return;
  safely('guardrail entity detection', () =>
    guardrailEntityDetectionsCounter.add(1, {
      'guardrail.entity_outcome': inSet(outcome, GUARDRAIL_ENTITY_OUTCOME_SET)
    })
  );
}

/**
 * Record how long a text waited for the entity model thread
 * (`ihub.guardrail.entities.wait`).
 *
 * @param {string} priority - One of {@link GUARDRAIL_ENTITY_PRIORITIES}
 * @param {number} seconds
 *
 * @example
 * recordGuardrailEntityWait('interactive', 0.004);
 */
export function recordGuardrailEntityWait(priority, seconds) {
  if (!guardrailEntityWaitHistogram || !Number.isFinite(seconds) || seconds < 0) return;
  safely('guardrail entity wait', () =>
    guardrailEntityWaitHistogram.record(seconds, {
      'guardrail.entity_priority': inSet(priority, GUARDRAIL_ENTITY_PRIORITY_SET)
    })
  );
}

/**
 * Record one load of an entity model (`ihub.guardrail.entities.load`).
 *
 * @param {number} seconds
 * @param {string} [errorCode] - The pool's closed code when the load failed
 *
 * @example
 * recordGuardrailEntityLoad(3.2);
 */
export function recordGuardrailEntityLoad(seconds, errorCode) {
  if (!guardrailEntityLoadHistogram || !Number.isFinite(seconds) || seconds < 0) return;
  safely('guardrail entity load', () =>
    guardrailEntityLoadHistogram.record(
      seconds,
      errorCode
        ? { 'error.type': GUARDRAIL_ENTITY_LOAD_ERRORS.has(errorCode) ? errorCode : 'other' }
        : {}
    )
  );
}

/** Closed codes an entity model install fails with (`entityModelStore.js`). */
export const GUARDRAIL_ENTITY_INSTALL_ERRORS = Object.freeze([
  'CHECKSUM_MISMATCH',
  'SIZE_MISMATCH',
  'DOWNLOAD_FAILED',
  'WRITE_FAILED'
]);
const GUARDRAIL_ENTITY_INSTALL_ERROR_SET = new Set(GUARDRAIL_ENTITY_INSTALL_ERRORS);

/**
 * Record one install of an entity model from the catalogue
 * (`ihub.guardrail.entities.install`).
 *
 * @param {number} seconds
 * @param {string} [errorCode] - One of {@link GUARDRAIL_ENTITY_INSTALL_ERRORS} when it failed
 *
 * @example
 * recordGuardrailEntityInstall(42.5);
 */
export function recordGuardrailEntityInstall(seconds, errorCode) {
  if (!guardrailEntityInstallHistogram || !Number.isFinite(seconds) || seconds < 0) return;
  safely('guardrail entity install', () =>
    guardrailEntityInstallHistogram.record(
      seconds,
      errorCode ? { 'error.type': inSet(errorCode, GUARDRAIL_ENTITY_INSTALL_ERROR_SET) } : {}
    )
  );
}

/**
 * Register the provider of `ihub.guardrail.entities.queue`: a function that
 * returns how many texts wait for the entity model thread.
 *
 * @param {() => number} provider
 */
export function registerEntityQueueObserver(provider) {
  pendingEntityQueueProvider = provider;
  attachEntityQueueObserver();
}

function attachEntityQueueObserver() {
  const provider = pendingEntityQueueProvider;
  if (!provider || !guardrailEntityQueueGauge) return;
  pendingEntityQueueProvider = null;
  guardrailEntityQueueGauge.addCallback(result => result.observe(provider()));
}

/** What the browser check reports (`POST /api/guardrails/browser-events`). */
export const GUARDRAIL_BROWSER_EVENTS = Object.freeze([
  'browser_would_warn',
  'masked_in_browser',
  'edited'
]);
const GUARDRAIL_BROWSER_EVENT_SET = new Set(GUARDRAIL_BROWSER_EVENTS);

/**
 * Record one report of the browser check (`ihub.guardrail.browser.events`).
 *
 * @param {string} event - One of {@link GUARDRAIL_BROWSER_EVENTS}
 * @param {string} action - The guardrail's action, one of {@link GUARDRAIL_ACTIONS}
 *
 * @example
 * recordGuardrailBrowserEvent('masked_in_browser', 'warn');
 */
export function recordGuardrailBrowserEvent(event, action) {
  if (!guardrailBrowserEventsCounter) return;
  safely('guardrail browser event', () =>
    guardrailBrowserEventsCounter.add(1, {
      'guardrail.browser_event': inSet(event, GUARDRAIL_BROWSER_EVENT_SET),
      'guardrail.action': inSet(action, GUARDRAIL_ACTION_SET)
    })
  );
}

/** What became of the model of the browser check in one browser (#4437). */
export const GUARDRAIL_BROWSER_MODEL_OUTCOMES = Object.freeze([
  'loaded',
  'failed',
  'skipped',
  'late'
]);
/** Why it did not run: `none` for a model that loaded. */
export const GUARDRAIL_BROWSER_MODEL_REASONS = Object.freeze([
  'none',
  'unsupported',
  'device',
  'save_data',
  'network',
  'integrity',
  'runtime'
]);
const GUARDRAIL_BROWSER_MODEL_OUTCOME_SET = new Set(GUARDRAIL_BROWSER_MODEL_OUTCOMES);
const GUARDRAIL_BROWSER_MODEL_REASON_SET = new Set(GUARDRAIL_BROWSER_MODEL_REASONS);

/**
 * Record whether the model of the browser check ran in one browser
 * (`ihub.guardrail.browser.model.reports`, `ihub.guardrail.browser.model.load_duration`).
 *
 * @param {Object} report
 * @param {string} report.outcome - One of {@link GUARDRAIL_BROWSER_MODEL_OUTCOMES}
 * @param {string} [report.reason] - One of {@link GUARDRAIL_BROWSER_MODEL_REASONS}
 * @param {number} [report.seconds] - How long the load took
 *
 * @example
 * recordGuardrailBrowserModel({ outcome: 'loaded', seconds: 2.4 });
 */
export function recordGuardrailBrowserModel({ outcome, reason = 'none', seconds }) {
  if (guardrailBrowserModelCounter) {
    safely('guardrail browser model', () =>
      guardrailBrowserModelCounter.add(1, {
        'guardrail.browser_model_outcome': inSet(outcome, GUARDRAIL_BROWSER_MODEL_OUTCOME_SET),
        'guardrail.browser_model_reason': inSet(reason, GUARDRAIL_BROWSER_MODEL_REASON_SET)
      })
    );
  }
  if (guardrailBrowserModelLoadHistogram && outcome === 'loaded' && seconds >= 0) {
    safely('guardrail browser model load', () =>
      guardrailBrowserModelLoadHistogram.record(seconds, {})
    );
  }
}

/**
 * Record one guardrail check (`ihub.guardrail.checks`, `ihub.guardrail.duration`).
 * Labels are closed sets; the guardrail id goes on the span, never here.
 *
 * @param {Object} check
 * @param {string} check.stage - One of {@link GUARDRAIL_STAGES}
 * @param {string} check.detector - One of {@link GUARDRAIL_DETECTORS}
 * @param {string} check.outcome - One of {@link GUARDRAIL_OUTCOMES}
 * @param {string} check.action - One of {@link GUARDRAIL_ACTIONS}
 * @param {number} [check.seconds]
 *
 * @example
 * recordGuardrailCheck({ stage: 'input', detector: 'builtin', outcome: 'hit', action: 'observe', seconds: 0.0008 });
 */
export function recordGuardrailCheck({ stage, detector, outcome, action, seconds }) {
  if (!guardrailChecksCounter) return;
  const labels = {
    'guardrail.stage': inSet(stage, GUARDRAIL_STAGE_SET),
    'guardrail.detector': inSet(detector, GUARDRAIL_DETECTOR_SET),
    'guardrail.outcome': inSet(outcome, GUARDRAIL_OUTCOME_SET),
    'guardrail.action': inSet(action, GUARDRAIL_ACTION_SET)
  };
  safely('guardrail check', () => {
    guardrailChecksCounter.add(1, labels);
    if (!Number.isFinite(seconds) || seconds < 0) return;
    guardrailDurationHistogram.record(seconds, {
      'guardrail.stage': labels['guardrail.stage'],
      ...(labels['guardrail.outcome'] === 'error' || labels['guardrail.outcome'] === 'timeout'
        ? { 'error.type': labels['guardrail.outcome'] }
        : {})
    });
  });
}

/** Why a model call failed over (`ihub.model.failovers`). */
export const FAILOVER_METRIC_REASONS = Object.freeze([
  'rate_limit',
  'overloaded',
  'unavailable',
  'timeout',
  'circuit'
]);
const FAILOVER_REASON_SET = new Set(FAILOVER_METRIC_REASONS);

/** What came of a failover (`ihub.model.failovers`). */
export const FAILOVER_METRIC_OUTCOMES = Object.freeze(['switched', 'offered', 'no_candidate']);
const FAILOVER_OUTCOME_SET = new Set(FAILOVER_METRIC_OUTCOMES);

/**
 * Record one failover of a model call (`ihub.model.failovers`). The model is
 * the one that failed: a configured model id, so the label set stays closed.
 *
 * @param {Object} input
 * @param {string} input.modelId - The model that failed
 * @param {string} input.reason - One of {@link FAILOVER_METRIC_REASONS}
 * @param {string} input.outcome - One of {@link FAILOVER_METRIC_OUTCOMES}
 * @example
 * recordModelFailover({ modelId: 'eu-gpt', reason: 'overloaded', outcome: 'switched' });
 */
export function recordModelFailover({ modelId, reason, outcome }) {
  if (!modelFailoversCounter) return;
  safely('model failover', () => {
    modelFailoversCounter.add(1, {
      'gen_ai.request.model': String(modelId || 'unknown'),
      'failover.reason': inSet(reason, FAILOVER_REASON_SET),
      'failover.outcome': inSet(outcome, FAILOVER_OUTCOME_SET)
    });
  });
}

/** What came of one call to one endpoint (`ihub.model.endpoint.calls`). */
export const ENDPOINT_CALL_OUTCOMES = Object.freeze(['answered', 'failed', 'other']);
const ENDPOINT_OUTCOME_SET = new Set(ENDPOINT_CALL_OUTCOMES);

/** The labels of an endpoint: its model and its position in the model's list, both from config. */
function endpointLabels(modelId, index) {
  const known = Number.isInteger(index) && index >= 0 && index < MAX_MODEL_ENDPOINTS;
  return {
    'gen_ai.request.model': configLabel(modelId),
    'model.endpoint': known ? String(index) : 'unknown'
  };
}

/**
 * Record one call sent to an endpoint of a model with several (`ihub.model.endpoint.calls`).
 *
 * @param {Object} input
 * @param {string} input.modelId
 * @param {number} input.index - Position of the endpoint in the model's list
 * @param {string} input.outcome - One of {@link ENDPOINT_CALL_OUTCOMES}
 */
export function recordEndpointCall({ modelId, index, outcome }) {
  if (!modelEndpointCallsCounter) return;
  safely('model endpoint call', () => {
    modelEndpointCallsCounter.add(1, {
      ...endpointLabels(modelId, index),
      'endpoint.outcome': inSet(outcome, ENDPOINT_OUTCOME_SET)
    });
  });
}

/**
 * Record that this worker skips an endpoint for a while (`ihub.model.endpoint.down_marks`).
 *
 * @param {Object} input
 * @param {string} input.modelId
 * @param {number} input.index - Position of the endpoint in the model's list
 * @param {string} input.reason - One of {@link FAILOVER_METRIC_REASONS}
 */
export function recordEndpointDown({ modelId, index, reason }) {
  if (!modelEndpointDownCounter) return;
  safely('model endpoint down', () => {
    modelEndpointDownCounter.add(1, {
      ...endpointLabels(modelId, index),
      'failover.reason': inSet(reason, FAILOVER_REASON_SET)
    });
  });
}

/** What a model decided at the start of an answer (`ihub.model.lookup_decisions`). */
export const LOOKUP_DECISIONS = Object.freeze(['search', 'direct', 'failed']);
const LOOKUP_DECISION_SET = new Set(LOOKUP_DECISIONS);

/**
 * Count one decision of a model whether to search the web before it answers.
 *
 * @param {string} modelId - A configured model id
 * @param {'search'|'direct'|'failed'} decision - `failed`: no decision, the answer goes on without
 * @example
 * recordLookupDecision('local-qwen', 'search');
 */
export function recordLookupDecision(modelId, decision) {
  if (!lookupDecisionsCounter) return;
  safely('lookup decision', () => {
    lookupDecisionsCounter.add(1, {
      'gen_ai.request.model': String(modelId || 'unknown'),
      'lookup.decision': inSet(decision, LOOKUP_DECISION_SET)
    });
  });
}

/**
 * Tell the `ihub.model.circuit_open` gauge where to read the models that are
 * skipped now.
 *
 * @param {() => string[]} source
 */
export function setCircuitOpenSource(source) {
  circuitOpenSource = typeof source === 'function' ? source : () => [];
}

/** The rollout modes of `ihub.routing.*`. */
export const ROUTING_METRIC_MODES = Object.freeze(['off', 'observe', 'route', 'enforce']);
const ROUTING_MODE_SET = new Set(ROUTING_METRIC_MODES);

/** What a routing decision came to. Observe mode reports what routing would have done. */
export const ROUTING_METRIC_OUTCOMES = Object.freeze([
  'would_pass',
  'would_reroute',
  'would_refuse',
  // Route mode: a model was picked, the turn kept its model of the last turn, or
  // nothing cleared could take it.
  'routed',
  'kept',
  'refused',
  // Enforce mode, a model picked by hand: cleared, sent anyway by an expert,
  // soft rules set aside, confirmed, answered by a cleared model instead, or blocked.
  'passed',
  'overridden',
  'dismissed',
  'confirmed',
  'rerouted',
  'blocked',
  // ... or sent because an admin approved the model for the chat.
  'approved'
]);
const ROUTING_OUTCOME_SET = new Set(ROUTING_METRIC_OUTCOMES);

/** The stages of `ihub.routing.duration`. */
export const ROUTING_METRIC_STAGES = Object.freeze(['sensitivity', 'judge']);
const ROUTING_STAGE_SET = new Set(ROUTING_METRIC_STAGES);

/** Where the route of a routed turn came from (`ihub.routing.routes`). */
export const ROUTING_ROUTE_SOURCES = Object.freeze(['pattern', 'judge', 'default']);
const ROUTING_ROUTE_SOURCE_SET = new Set(ROUTING_ROUTE_SOURCES);

/** What the routing judge came to (`ihub.routing.judge.calls`). */
export const ROUTING_JUDGE_STATUSES = Object.freeze(['ok', 'other', 'timeout', 'error', 'skipped']);
const ROUTING_JUDGE_STATUS_SET = new Set(ROUTING_JUDGE_STATUSES);

/**
 * Count the route of one routed turn (`ihub.routing.routes`). The route's id
 * is the admin's and never a label.
 *
 * @param {{source: string}} input
 */
export function recordRoutingRoute({ source }) {
  if (!routingRoutesCounter) return;
  safely('routing route', () => {
    routingRoutesCounter.add(1, {
      'routing.route_source': inSet(source, ROUTING_ROUTE_SOURCE_SET)
    });
  });
}

/**
 * Count one call of the routing judge (`ihub.routing.judge.calls`) and its
 * time (`ihub.routing.duration`, stage `judge`).
 *
 * @param {{status: string, seconds?: number}} input
 */
export function recordRoutingJudge({ status, seconds }) {
  if (!routingJudgeCounter) return;
  safely('routing judge', () => {
    routingJudgeCounter.add(1, { 'routing.judge_status': inSet(status, ROUTING_JUDGE_STATUS_SET) });
    if (Number.isFinite(seconds) && seconds >= 0) {
      routingDurationHistogram.record(seconds, {
        'routing.stage': inSet('judge', ROUTING_STAGE_SET)
      });
    }
  });
}

/** What became of an approval request (`ihub.routing.reviews`). */
export const ROUTING_REVIEW_OUTCOMES = Object.freeze([
  'requested',
  'approved',
  'rejected',
  'withdrawn'
]);
const ROUTING_REVIEW_OUTCOME_SET = new Set(ROUTING_REVIEW_OUTCOMES);

/** Who decided an approval request: an administrator or a member of a reviewer group. */
export const ROUTING_REVIEW_DECIDERS = Object.freeze(['admin', 'reviewer']);
const ROUTING_REVIEW_DECIDER_SET = new Set(ROUTING_REVIEW_DECIDERS);

/**
 * Count one step of an approval request (`ihub.routing.reviews`).
 *
 * @param {{outcome: string, decidedAs?: string}} input - `decidedAs` only on
 *   `approved` and `rejected`.
 */
export function recordRoutingReview({ outcome, decidedAs }) {
  if (!routingReviewsCounter) return;
  safely('routing review', () => {
    const labels = { 'routing.review_outcome': inSet(outcome, ROUTING_REVIEW_OUTCOME_SET) };
    if (decidedAs) labels['routing.decided_as'] = inSet(decidedAs, ROUTING_REVIEW_DECIDER_SET);
    routingReviewsCounter.add(1, labels);
  });
}

/**
 * Record one model routing decision (`ihub.routing.decisions`,
 * `ihub.routing.duration`, `ihub.routing.detector_errors`). The level is its
 * rank in the policy's list (0 = lowest), so the label set stays closed
 * however an admin names levels.
 *
 * @param {Object} input
 * @param {string} input.mode - One of {@link ROUTING_METRIC_MODES}
 * @param {string} input.outcome - One of {@link ROUTING_METRIC_OUTCOMES}
 * @param {number} input.levelRank - 0 to 7
 * @param {boolean} [input.detectorError]
 * @param {number} [input.seconds] - Time of the sensitivity stage
 * @example
 * recordRoutingAssessment({ mode: 'observe', outcome: 'would_reroute', levelRank: 2, seconds: 0.004 });
 */
export function recordRoutingAssessment({ mode, outcome, levelRank, detectorError, seconds }) {
  if (!routingDecisionsCounter) return;
  const rank =
    Number.isInteger(levelRank) && levelRank >= 0 && levelRank < 8 ? String(levelRank) : 'other';
  safely('routing decision', () => {
    routingDecisionsCounter.add(1, {
      'routing.mode': inSet(mode, ROUTING_MODE_SET),
      'routing.outcome': inSet(outcome, ROUTING_OUTCOME_SET),
      'routing.level_rank': rank
    });
    if (detectorError === true) routingDetectorErrorsCounter.add(1, {});
    if (Number.isFinite(seconds) && seconds >= 0) {
      routingDurationHistogram.record(seconds, {
        'routing.stage': inSet('sensitivity', ROUTING_STAGE_SET)
      });
    }
  });
}

/**
 * A query over uploaded tables began (+1) or stopped (-1) waiting for a place.
 *
 * @param {number} delta
 */
export function recordTableQueryQueued(delta) {
  if (!tableQueryQueuedCounter) return;
  safely('queued table queries', () => tableQueryQueuedCounter.add(delta));
}

/** How the wait of a table query ended: it started, too many waited, or its turn was stopped. */
export const TABLE_QUERY_WAIT_OUTCOMES = Object.freeze([
  'started',
  'refused',
  'cancelled',
  'other'
]);
const TABLE_QUERY_WAIT_OUTCOME_SET = new Set(TABLE_QUERY_WAIT_OUTCOMES);

/**
 * @param {'started'|'refused'|'cancelled'} outcome
 * @param {number} seconds
 */
export function recordTableQueryWait(outcome, seconds) {
  if (!tableQueryWaitHistogram || !Number.isFinite(seconds) || seconds < 0) return;
  safely('table query wait', () =>
    tableQueryWaitHistogram.record(seconds, {
      'ihub.table_query.wait_outcome': inSet(outcome, TABLE_QUERY_WAIT_OUTCOME_SET)
    })
  );
}

/**
 * A PDF conversion started (+1) or stopped (-1) waiting for a place
 * (`services/pdfConversion/conversionSlots.js`).
 *
 * @param {number} delta
 */
export function recordPdfConversionQueued(delta) {
  if (!pdfConversionQueuedCounter) return;
  safely('queued PDF conversions', () => pdfConversionQueuedCounter.add(delta));
}

/**
 * How the wait of a PDF conversion for a place ended: it started, was refused
 * because no place got free in time, or nobody waited for the PDF any more.
 */
export const PDF_CONVERSION_WAIT_OUTCOMES = Object.freeze([
  'started',
  'refused',
  'cancelled',
  'other'
]);
const PDF_CONVERSION_WAIT_OUTCOME_SET = new Set(PDF_CONVERSION_WAIT_OUTCOMES);

/**
 * Record how long a PDF conversion waited for a place.
 *
 * @param {string} outcome - One of {@link PDF_CONVERSION_WAIT_OUTCOMES}
 * @param {number} seconds
 */
export function recordPdfConversionWait(outcome, seconds) {
  if (!pdfConversionWaitHistogram || !Number.isFinite(seconds) || seconds < 0) return;
  safely('PDF conversion wait', () =>
    pdfConversionWaitHistogram.record(seconds, {
      'ihub.pdf_conversion.wait_outcome': inSet(outcome, PDF_CONVERSION_WAIT_OUTCOME_SET)
    })
  );
}
