// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Personal workflows API — `/api/user-workflows`: step-by-step workflows
 * users build, share and run themselves (feature `userWorkflows`).
 *
 * A personal workflow is private to its owner until it is shared with users,
 * groups or everyone signed in, as *Can use* (see and run) or *Can edit*.
 * Owners delete it and hand it to someone else; full admins may too. Every
 * change is a revision. A run starts here and is then followed, answered and
 * stopped through the execution routes of every workflow
 * (`/api/workflows/executions/...`), which check the execution's owner: the
 * person who started it.
 *
 * What the steps may use is checked at every save and at every run start
 * (`services/userWorkflows/userWorkflowCapabilities.js`). A run acts for the
 * person who starts it, with their rights, and never with more than the
 * owner may use.
 *
 * Every check runs here; the client only uses the returned `permissions` to
 * show or hide actions.
 *
 * @module routes/userWorkflowRoutes
 */
import configCache from '../configCache.js';
import { isFeatureEnabled, requireFeature } from '../featureRegistry.js';
import { aiAcknowledgementRequired } from '../middleware/aiAcknowledgementRequired.js';
import { appReviseLimiter } from '../middleware/rateLimiting.js';
import {
  CONVERSATION_MAX,
  DRAFT_TEXT_MAX,
  draftSteps,
  draftWorkflow
} from '../services/userWorkflows/workflowDrafter.js';
import { LANGUAGE_CODE_PATTERN } from '../../shared/validationPatterns.js';
import { buildServerPath } from '../utils/basePath.js';
import { assertValidId } from '../utils/pathSecurity.js';
import {
  enhanceUserWithPermissions,
  isAdmin,
  loadGroupsConfiguration
} from '../utils/authorization.js';
import { ServiceError } from '../utils/ServiceError.js';
import { logAudit } from '../services/AuditLogService.js';
import { loadUsers } from '../utils/userManager.js';
import { localUsersFile } from '../utils/contentsPath.js';
import logger from '../utils/logger.js';
import { sendCreated, segment } from '../utils/created.js';
import {
  UNSHAREABLE_GROUPS,
  effectiveGroups,
  principalShareKeys
} from '../services/prompts/userPromptAccess.js';
import {
  ownerSnapshotNeedsRefresh,
  userAppOwnerSnapshot
} from '../services/userApps/userAppAccess.js';
import { documentPlaces } from '../services/userWorkflows/documentPlaces.js';
import { draftCapabilitiesFor } from '../services/userWorkflows/draftCapabilities.js';
import {
  getUserWorkflowRepository,
  isUserWorkflowId,
  pickContent
} from '../services/userWorkflows/UserWorkflowRepository.js';
import {
  canHoldUserWorkflows,
  lookupUserWorkflowOwner,
  mayCreateUserWorkflows,
  ownerLookupFromRequest,
  userWorkflowDeletionTime,
  userWorkflowPermissions
} from '../services/userWorkflows/userWorkflowAccess.js';
import {
  USER_WORKFLOWS_FEATURE,
  WORKFLOWS_FEATURE,
  allowedUserWorkflowShareTargets,
  currentUserWorkflowSettings,
  userWorkflowsClientSettings
} from '../services/userWorkflows/userWorkflowSettings.js';
import {
  actionToolsFor,
  deniedCapabilities,
  structuralProblems,
  userWorkflowCatalog,
  webSearchEnginesFor
} from '../services/userWorkflows/userWorkflowCapabilities.js';
import {
  contentFromWorkflow,
  engineWorkflowOf,
  validateContent
} from '../services/userWorkflows/userWorkflowDefinition.js';
import { startWorkflow } from '../services/workflow/startWorkflow.js';
import { getWorkflowEngineV2, isV2State } from '../services/workflow/v2/engine.js';
import { getDefinitionStore } from '../services/workflow/v2/DefinitionStore.js';
import { planSearchesTheWeb, workflowOfPlan } from '../services/agents/planToWorkflow.js';
import { resolveWebSearchEngine } from '../services/tools/webSearchResolver.js';
import { loadTools } from '../services/tools/catalog.js';
import { toolCatalogEntry } from '../services/tools/toolCatalogEntry.js';
import { isInteractiveTool } from '../utils/toolSelection.js';
import { AUTO_ENGINE } from '../services/search/webSearchEngines.js';
import { getExecutionRegistry } from '../services/workflow/ExecutionRegistry.js';
import {
  UNSAVED_WORKFLOW_ID,
  startTestRun,
  stepModelsOf,
  workflowTestSchema
} from '../services/workflow/workflowTestRun.js';
import {
  userWorkflowBodySchema,
  userWorkflowDuplicateSchema,
  userWorkflowFromPlanSchema,
  userWorkflowRunSchema,
  userWorkflowSharesSchema,
  userWorkflowTransferSchema
} from '../validators/userWorkflowSchema.js';
import { resolveShares, shareRefusal } from './promptRoutes.js';
import { sealWebhookSecret } from '../services/workflow/triggers/webhookSecrets.js';
import {
  assertTriggersValid,
  forgetWorkflowTriggers,
  recordSavedTriggers,
  syncSavedTriggers
} from '../services/workflow/triggers/adminTriggers.js';
import {
  mintWebhookSecret,
  personalTriggersToStore,
  triggerView
} from '../services/workflow/triggers/workflowTriggers.js';
import { recordWorkflowSave } from '../telemetry/metrics.js';
import { getTriggerManager } from '../services/workflow/triggers/TriggerManager.js';

/** Scopes `GET /api/user-workflows?scope=` accepts. */
export const LIST_SCOPES = Object.freeze(['all', 'mine', 'shared']);

const NOT_FOUND = 'Workflow not found';

/** Users one share-target lookup returns, and the query length it needs. */
const LOOKUP_LIMIT = 10;
const LOOKUP_MIN_CHARS = 2;
const LOOKUP_MAX_CHARS = 100;

function groupsConfig() {
  try {
    return loadGroupsConfiguration();
  } catch {
    return { groups: {} };
  }
}

function usersDb() {
  const platform = configCache.getPlatform() || {};
  return loadUsers(localUsersFile(platform.localAuth)).users || {};
}

function displayName(user) {
  return String(user?.name || user?.displayName || user?.username || user?.id || '');
}

function actorOf(user) {
  return { id: String(user.id), name: displayName(user) };
}

/**
 * Gate for every route. Anonymous callers, OAuth clients, agents and
 * third-party apps get a 403, whatever the route.
 *
 * @throws {ServiceError} `USER_WORKFLOWS_NOT_ALLOWED`, `USER_WORKFLOWS_UNAVAILABLE`
 */
function requireUserWorkflows(req) {
  if (!canHoldUserWorkflows(req.user)) {
    throw new ServiceError('USER_WORKFLOWS_NOT_ALLOWED', 'This sign-in cannot hold workflows');
  }
  const platformConfig = configCache.getPlatform() || {};
  if (!req.user.permissions) {
    req.user = enhanceUserWithPermissions(req.user, platformConfig.auth || {}, platformConfig);
  }
  const repo = getUserWorkflowRepository();
  if (!repo.isAvailable()) {
    throw new ServiceError('USER_WORKFLOWS_UNAVAILABLE', 'Personal workflows are unavailable');
  }
  const config = groupsConfig();
  return {
    repo,
    settings: currentUserWorkflowSettings(),
    config,
    groups: effectiveGroups(req.user, config),
    isAdmin: isAdmin(req.user)
  };
}

function refusal(message, code = 'USER_WORKFLOW_FORBIDDEN', details = null) {
  return new ServiceError(code, message, details ? { details } : undefined);
}

function ownerOf(record, req, deps) {
  return String(record.ownerId) === String(req.user.id)
    ? ownerLookupFromRequest(req.user)
    : lookupUserWorkflowOwner(record, { settings: deps.settings });
}

function permissionsOf(record, req, deps, owner = ownerOf(record, req, deps)) {
  return userWorkflowPermissions(record, req.user, {
    groups: deps.groups,
    isAdmin: deps.isAdmin,
    owner
  });
}

/** The check again, for the repository to run under its lock. */
function stillAllowed(req, deps, permission) {
  return record => Boolean(permissionsOf(record, req, deps)[permission]);
}

/**
 * One workflow and what the caller may do with it; a 404, never a 403, when
 * the caller may not see it, so an id nobody shared confirms nothing.
 */
async function loadWorkflow(req, deps, workflowId = req.params.workflowId) {
  assertValidId(workflowId, 'workflow');
  if (!isUserWorkflowId(workflowId)) throw new ServiceError('NOT_FOUND', NOT_FOUND);
  let record = await deps.repo.get(workflowId);
  if (!record) throw new ServiceError('NOT_FOUND', NOT_FOUND);
  const owner = ownerOf(record, req, deps);
  const permissions = permissionsOf(record, req, deps, owner);
  if (!permissions.canView) throw new ServiceError('NOT_FOUND', NOT_FOUND);
  // The owner's own request keeps the stored snapshot of their groups fresh:
  // what a run by someone else is held to.
  if (permissions.isOwner && ownerSnapshotNeedsRefresh(record, req.user)) {
    record =
      (await deps.repo.refreshOwnerSnapshot(workflowId, userAppOwnerSnapshot(req.user))) || record;
  }
  return { record, owner, permissions };
}

function view(record, permissions, { includeWorkflow = false } = {}) {
  const steps = Array.isArray(record.definition?.steps) ? record.definition.steps : [];
  return {
    id: record.id,
    name: record.name,
    description: record.description,
    ownerId: record.ownerId,
    ownerName: record.ownerName,
    scope: permissions.isOwner ? 'mine' : 'shared',
    revision: record.revision,
    stepCount: steps.length,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    updatedBy: record.updatedBy,
    ...(permissions.canShare || permissions.isOwner ? { shares: record.shares || [] } : {}),
    permissions,
    ...(record.ownerLeft ? { deletesAt: userWorkflowDeletionTime(record) } : {}),
    ...(includeWorkflow ? { workflow: engineWorkflowOf(record.id, record) } : {})
  };
}

/** The content of a body, checked for shape and for what a personal workflow may hold. */
function checkedContent(workflowId, body) {
  const { content, refused } = contentFromWorkflow(body.workflow);
  if (!content) {
    throw refusal(
      `A personal workflow cannot set ${refused.join(', ')}`,
      'USER_WORKFLOW_STEP_NOT_ALLOWED',
      { problems: refused.map(key => ({ field: key, message: `Only admins set ${key}` })) }
    );
  }
  const validation = validateContent(workflowId, content);
  if (!validation.ok) {
    throw new ServiceError('VALIDATION_FAILED', 'Invalid workflow definition', {
      details: { issues: validation.errors }
    });
  }
  const problems = structuralProblems(content.definition, userWorkflowCatalog());
  if (problems.length) {
    throw refusal(problems[0].message, 'USER_WORKFLOW_STEP_NOT_ALLOWED', { problems });
  }
  return content;
}

/** Throw `USER_WORKFLOW_CAPABILITY_DENIED` for a capability the owner or `runner` may not use. */
function assertCapabilities(definition, { owner, runner, settings }) {
  const denied = deniedCapabilities(definition, {
    owner: owner.principal,
    ownerStale: owner.stale === true,
    runner,
    settings,
    catalog: userWorkflowCatalog()
  });
  if (denied.length === 0) return;
  throw refusal(denied[0].message, 'USER_WORKFLOW_CAPABILITY_DENIED', {
    denied: denied.map(({ capability, kind, reason, steps, message }) => ({
      capability,
      kind,
      reason,
      steps,
      message
    }))
  });
}

async function assertUnderLimit(repo, settings, ownerId, message) {
  const limit = settings.limits.maxWorkflowsPerUser;
  if (limit <= 0 || (await repo.countOwned(ownerId)) < limit) return;
  throw new ServiceError(
    'QUOTA_USER_WORKFLOWS',
    message || `You can keep at most ${limit} workflows. Delete one to make room.`,
    { details: { limit } }
  );
}

/**
 * Create a workflow owned by the caller and send it; the content is already
 * checked. `builtBy` is how it was built (`metrics.js#WORKFLOW_BUILDERS`).
 */
async function createOwned(req, res, deps, content, copiedFrom, summary, builtBy) {
  assertCapabilities(content.definition, {
    owner: ownerLookupFromRequest(req.user),
    runner: req.user,
    settings: deps.settings
  });
  await assertUnderLimit(deps.repo, deps.settings, String(req.user.id));
  const record = await deps.repo.create({
    owner: actorOf(req.user),
    ownerPrincipal: userAppOwnerSnapshot(req.user),
    content,
    copiedFrom,
    maxVersions: deps.settings.limits.maxVersions
  });
  if (!record) {
    throw new ServiceError('USER_WORKFLOWS_UNAVAILABLE', 'Personal workflows are unavailable');
  }
  logAudit({
    req,
    action: 'create',
    resource: 'userWorkflow',
    resourceId: record.id,
    summary: summary(record)
  });
  recordWorkflowSave({ scope: 'personal', save: 'created', builtBy });
  sendCreated(
    res,
    `/api/user-workflows/${segment(record.id)}`,
    view(record, permissionsOf(record, req, deps), { includeWorkflow: true })
  );
}

async function listFor(req, deps) {
  // The owner's list keeps the stored snapshots of their groups fresh, as
  // opening one does: a workflow they only see in the list stays runnable
  // for those it is shared with.
  const owned = await Promise.all(
    (await deps.repo.listOwned(String(req.user.id))).map(async record =>
      ownerSnapshotNeedsRefresh(record, req.user)
        ? (await deps.repo.refreshOwnerSnapshot(record.id, userAppOwnerSnapshot(req.user))) ||
          record
        : record
    )
  );
  const ownedIds = new Set(owned.map(record => record.id));
  const items = owned.map(record => view(record, permissionsOf(record, req, deps)));
  for (const record of await deps.repo.listSharedWith(principalShareKeys(req.user, deps.groups))) {
    if (ownedIds.has(record.id)) continue;
    const permissions = permissionsOf(record, req, deps);
    if (permissions.canView && permissions.access !== 'admin') {
      items.push(view(record, permissions));
    }
  }
  return items.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

function shareTargets(req, deps) {
  // Only someone who may share looks up users and groups.
  if (req.user.permissions?.userWorkflowSharing !== true) {
    throw refusal('You cannot share workflows');
  }
  const allowed = allowedUserWorkflowShareTargets(deps.settings);
  const raw = typeof req.query.q === 'string' ? req.query.q : '';
  const q = raw.trim().slice(0, LOOKUP_MAX_CHARS).toLowerCase();
  let users = [];
  if (allowed.user && q.length >= LOOKUP_MIN_CHARS) {
    const me = String(req.user.id);
    users = Object.entries(usersDb())
      .map(([id, user]) => ({ ...user, id: String(user?.id ?? id) }))
      .filter(user => user.active !== false && user.id !== me)
      .filter(user =>
        [user.name, user.username, user.email].some(
          field => typeof field === 'string' && field.toLowerCase().includes(q)
        )
      )
      .map(user => ({ id: user.id, name: displayName(user) }))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, LOOKUP_LIMIT);
  }
  let groups = [];
  if (allowed.group) {
    groups = Object.entries(deps.config.groups || {})
      .filter(([id]) => !UNSHAREABLE_GROUPS.includes(id))
      .map(([id, group]) => ({ id, name: String(group?.name || id) }))
      .filter(
        group => !q || group.name.toLowerCase().includes(q) || group.id.toLowerCase().includes(q)
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  return { allowed, users, groups };
}

/**
 * A schedule or webhook runs the steps as the workflow's owner. Steps that
 * someone the owner shared the workflow with changed pause the triggers until
 * the owner saves the workflow or its triggers (`changed_by_editor`); a save
 * by the owner lifts that pause. Never fails the save.
 *
 * @param {Object} req
 * @param {Object} before - The record before the save.
 * @param {Object} after - The record as saved.
 */
async function noteStepsSaved(req, before, after) {
  const store = getTriggerManager().triggerStore();
  try {
    if (String(after.ownerId) === String(req.user?.id)) {
      await store.clearEditorPause(after.id);
      return;
    }
    const triggers = Array.isArray(after.triggers) ? after.triggers : [];
    if (triggers.length === 0) return;
    if (JSON.stringify(before.definition ?? null) === JSON.stringify(after.definition ?? null)) {
      return;
    }
    const paused = await store.pauseForEditorChange(after.id, actorOf(req.user));
    if (paused > 0) {
      logAudit({
        req,
        action: 'update',
        resource: 'workflowTrigger',
        resourceId: after.id,
        summary: `Paused ${paused} trigger(s) of personal workflow ${after.id}: its steps were changed by someone other than its owner`
      });
    }
  } catch (error) {
    logger.warn('The triggers of a changed personal workflow could not be updated', {
      component: 'UserWorkflowRoutes',
      error: error.message
    });
  }
}

/** Start a run of a personal workflow for the caller; the run acts for them. */
async function startRun(req, deps, record, owner, initialData) {
  const workflow = engineWorkflowOf(record.id, record);
  const problems = structuralProblems(record.definition, userWorkflowCatalog());
  if (problems.length) {
    throw refusal(problems[0].message, 'USER_WORKFLOW_STEP_NOT_ALLOWED', { problems });
  }
  assertCapabilities(record.definition, { owner, runner: req.user, settings: deps.settings });
  const state = await startWorkflow(workflow, initialData, { user: req.user });
  getExecutionRegistry().register(state.executionId, {
    userId: String(req.user.id),
    workflowId: workflow.id,
    workflowName: workflow.name,
    status: state.status,
    engine: state.engine,
    startedAt: state.createdAt,
    models: stepModelsOf(workflow)
  });
  logger.info('Personal workflow execution started', {
    component: 'UserWorkflowRoutes',
    workflowId: workflow.id,
    executionId: state.executionId
  });
  return { state, workflow };
}

/**
 * Before a run of a personal workflow starts again: the caller may still run
 * the workflow, and what the run's stored definition uses is checked again,
 * as at every start. A run of any other workflow passes.
 *
 * @param {Object} req - The request; `req.user` is the caller.
 * @param {string} workflowId - The workflow the run belongs to.
 * @param {Object} definition - The definition the run continues on.
 * @throws {ServiceError} `FEATURE_DISABLED`, `USER_WORKFLOW_FORBIDDEN`,
 *   `USER_WORKFLOW_STEP_NOT_ALLOWED`, `USER_WORKFLOW_CAPABILITY_DENIED`
 */
export async function assertPersonalRestartAllowed(req, workflowId, definition) {
  if (!isUserWorkflowId(workflowId)) return;
  if (!isFeatureEnabled(USER_WORKFLOWS_FEATURE, configCache.getFeatures())) {
    throw new ServiceError(
      'FEATURE_DISABLED',
      `Feature '${USER_WORKFLOWS_FEATURE}' is not enabled`
    );
  }
  const deps = requireUserWorkflows(req);
  const record = await deps.repo.get(workflowId);
  if (!record) throw refusal('This workflow was deleted; its run cannot start again');
  const owner = ownerOf(record, req, deps);
  if (!permissionsOf(record, req, deps, owner).canRun) {
    throw refusal('You cannot run this workflow');
  }
  const problems = structuralProblems(definition, userWorkflowCatalog());
  if (problems.length) {
    throw refusal(problems[0].message, 'USER_WORKFLOW_STEP_NOT_ALLOWED', { problems });
  }
  assertCapabilities(definition, { owner, runner: req.user, settings: deps.settings });
}

/**
 * Start a personal workflow for the caller by its id, after the checks every
 * start of one makes ("Run again" on the page of an earlier run).
 *
 * @param {Object} req - The request; `req.user` is the caller.
 * @param {string} workflowId - `uwf_…`
 * @param {Object} initialData
 * @returns {Promise<{state: Object, workflow: Object}>}
 * @throws {ServiceError}
 */
export async function startPersonalRun(req, workflowId, initialData) {
  if (!isFeatureEnabled(USER_WORKFLOWS_FEATURE, configCache.getFeatures())) {
    throw new ServiceError(
      'FEATURE_DISABLED',
      `Feature '${USER_WORKFLOWS_FEATURE}' is not enabled`
    );
  }
  const deps = requireUserWorkflows(req);
  const { record, owner, permissions } = await loadWorkflow(req, deps, workflowId);
  if (!permissions.canRun) throw refusal('You cannot run this workflow');
  return startRun(req, deps, record, owner, initialData);
}

/**
 * The personal workflow `workflowId` as a run from a chat starts it, after
 * the checks every start of it makes: the caller may run it, its steps are
 * ones personal workflows may use, and the owner and the caller may use what
 * they need. Used by the chat's `@mention` and by the workflow runner.
 *
 * A fixed agent (`agents`, mode `fixed`) names the `revision` its owner
 * pinned: the run follows that saved revision, checked like the current one,
 * while the access is the workflow's as it is now.
 *
 * @param {Object} user - The person who chats; the run acts for them.
 * @param {string} workflowId - `uwf_…`
 * @param {Object} [options]
 * @param {number} [options.revision] - The saved revision to run instead of the current one.
 * @param {boolean} [options.pinning] - The caller pins `revision` now (sets or changes
 *   an agent's procedure): only someone who may edit the workflow may pin one
 *   other than the current; a share to use sees no history.
 * @returns {Promise<{workflow: Object, record: Object}|null>} null when the
 *   feature is off, the caller cannot hold personal workflows, or the
 *   workflow does not exist for them (nothing confirms that it does).
 * @throws {ServiceError} With a message for the person when they may see the
 *   workflow but not run it, or a step needs what they may not use.
 */
export async function personalWorkflowForChat(
  user,
  workflowId,
  { revision = null, pinning = false } = {}
) {
  if (!isUserWorkflowId(workflowId)) return null;
  const features = configCache.getFeatures();
  if (
    !isFeatureEnabled(WORKFLOWS_FEATURE, features) ||
    !isFeatureEnabled(USER_WORKFLOWS_FEATURE, features) ||
    !canHoldUserWorkflows(user)
  ) {
    return null;
  }
  const req = { user: { ...user } };
  const deps = requireUserWorkflows(req);
  let loaded;
  try {
    loaded = await loadWorkflow(req, deps, workflowId);
  } catch (error) {
    if (error?.code === 'NOT_FOUND') return null;
    throw error;
  }
  const { owner, permissions } = loaded;
  if (!permissions.canRun) throw refusal('You cannot run this workflow');
  let record = loaded.record;
  if (Number.isInteger(revision) && revision !== record.revision) {
    if (pinning && !permissions.canEdit) {
      throw refusal('You can use only the current version of a workflow shared with you');
    }
    // The revision runs with the workflow's access and owner as they are now.
    const version = await deps.repo.getVersion(workflowId, revision);
    if (!version) {
      throw refusal(
        `Version ${revision} of this workflow is no longer kept`,
        'USER_WORKFLOW_VERSION_GONE'
      );
    }
    record = { ...record, ...pickContent(version), revision };
  }
  const problems = structuralProblems(record.definition, userWorkflowCatalog());
  if (problems.length) {
    throw refusal(problems[0].message, 'USER_WORKFLOW_STEP_NOT_ALLOWED', { problems });
  }
  assertCapabilities(record.definition, { owner, runner: req.user, settings: deps.settings });
  return { workflow: engineWorkflowOf(record.id, record), record };
}

/** Whether the caller may let personal workflows run by themselves. */
function maySetTriggers(user) {
  return user?.permissions?.userWorkflowTriggers === true;
}

/** The owner of a personal workflow's triggers: the workflow's owner. */
function triggerOwnerOf(record) {
  return () => ({ id: String(record.ownerId), name: String(record.ownerName || record.ownerId) });
}

/** The triggers of a personal workflow with what came of each, for its owner. */
async function triggerItems(record) {
  const states = await getTriggerManager()
    .triggerStore()
    .list({ workflowId: record.id })
    .catch(() => []);
  const byId = new Map(states.map(state => [state.triggerId, state]));
  return (record.triggers || []).map(trigger => {
    const state = byId.get(trigger.id);
    return {
      ...triggerView(trigger),
      owner: { id: String(record.ownerId), name: String(record.ownerName || record.ownerId) },
      ...(trigger.type === 'mail' ? { mailProblem: state?.mailCheck?.problem || null } : {}),
      paused: state?.paused || null,
      lastFiredAt: state?.lastFiredAt || null,
      lastOutcome: state?.lastOutcome || null,
      lastRunId: state?.lastRunId || null
    };
  });
}

/** Only the owner sets a personal workflow's triggers: a run acts as the owner. */
function assertTriggerOwner(loaded) {
  if (!loaded.permissions.isOwner) {
    throw refusal(
      'Only the owner sets when this workflow runs by itself',
      'WORKFLOW_TRIGGER_NOT_ALLOWED'
    );
  }
}

/** Refuse, before anything else is asked, a caller who can never hold a personal workflow. */
function holdersOnly(req, _res, next) {
  if (!canHoldUserWorkflows(req.user)) {
    throw new ServiceError('USER_WORKFLOWS_NOT_ALLOWED', 'This sign-in cannot hold workflows');
  }
  next();
}

/** A refused draft request: 400 `VALIDATION_FAILED` that names the member. */
function invalidDraft(path, message) {
  return new ServiceError('VALIDATION_FAILED', message, {
    details: [{ path, code: 'INVALID', message }]
  });
}

/**
 * The members of a step draft request, checked: `text` (1 to 2,000
 * characters), `workflow` (the editor's workflow as it stands, unsaved: only
 * its steps are read, as context), `parent` (a For each step id, optional) and
 * `language` (optional).
 *
 * @param {Object} body
 * @returns {{text: string, workflow: {steps: Object[]}, parent: string|null, language: string}}
 */
export function parseStepDraftRequest(body) {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (!text) throw invalidDraft('text', 'text must be a text that is not empty');
  if (text.length > DRAFT_TEXT_MAX) {
    throw invalidDraft('text', `text must have at most ${DRAFT_TEXT_MAX} characters`);
  }
  const steps = input.workflow?.steps;
  if (!Array.isArray(steps) || steps.length > 200) {
    throw invalidDraft('workflow.steps', 'workflow.steps must be a list of at most 200 steps');
  }
  const workflowId =
    input.workflowId === undefined || input.workflowId === null ? null : input.workflowId;
  if (workflowId !== null && (typeof workflowId !== 'string' || workflowId.length > 100)) {
    throw invalidDraft('workflowId', 'workflowId must be the id of a workflow');
  }
  const parent = input.parent === undefined || input.parent === null ? null : input.parent;
  if (parent !== null && (typeof parent !== 'string' || parent.length > 100)) {
    throw invalidDraft('parent', 'parent must be a step id');
  }
  const language = draftLanguage(input.language);
  return {
    text,
    workflow: { steps: steps.filter(step => step && typeof step === 'object') },
    workflowId,
    parent,
    language
  };
}

/** The language of a draft request: the one given, or the installation's. */
function draftLanguage(value) {
  const language =
    value === undefined || value === null
      ? configCache.getPlatform()?.defaultLanguage || 'en'
      : value;
  if (typeof language !== 'string' || !LANGUAGE_CODE_PATTERN.test(language)) {
    throw invalidDraft('language', 'language must be a language code such as "en"');
  }
  return language;
}

/**
 * The members of a whole-workflow draft request, checked: `messages` (1 to
 * 20 turns `{ role: 'user'|'assistant', text }`, oldest first, the last one
 * the caller's, each 1 to 2,000 characters), `workflow` (the editor's
 * workflow as it stands, unsaved: its name and steps are read), `workflowId`
 * (optional) and `language` (optional).
 *
 * @param {Object} body
 * @returns {{messages: Array<{role: string, text: string}>, workflow: Object,
 *   workflowId: string|null, language: string}}
 */
export function parseWorkflowDraftRequest(body) {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const list = input.messages;
  if (!Array.isArray(list) || list.length === 0 || list.length > CONVERSATION_MAX) {
    throw invalidDraft(
      'messages',
      `messages must be a list of 1 to ${CONVERSATION_MAX} messages, the last one yours`
    );
  }
  const messages = list.map((message, index) => {
    const role = message?.role;
    const text = typeof message?.text === 'string' ? message.text.trim() : '';
    if ((role !== 'user' && role !== 'assistant') || !text || text.length > DRAFT_TEXT_MAX) {
      throw invalidDraft(
        `messages[${index}]`,
        `each message needs a role "user" or "assistant" and a text of 1 to ${DRAFT_TEXT_MAX} characters`
      );
    }
    return { role, text };
  });
  if (messages.at(-1).role !== 'user') {
    throw invalidDraft('messages', 'the last message must be yours (role "user")');
  }
  const steps = input.workflow?.steps;
  if (!Array.isArray(steps) || steps.length > 200) {
    throw invalidDraft('workflow.steps', 'workflow.steps must be a list of at most 200 steps');
  }
  const workflowId =
    input.workflowId === undefined || input.workflowId === null ? null : input.workflowId;
  if (workflowId !== null && (typeof workflowId !== 'string' || workflowId.length > 100)) {
    throw invalidDraft('workflowId', 'workflowId must be the id of a workflow');
  }
  const results = input.workflow?.results;
  const name = input.workflow?.name;
  return {
    messages,
    workflow: {
      ...(name && typeof name === 'object' && !Array.isArray(name) ? { name } : {}),
      ...(typeof name === 'string' ? { name } : {}),
      steps: steps.filter(step => step && typeof step === 'object'),
      ...(results && typeof results === 'object' && !Array.isArray(results) ? { results } : {})
    },
    workflowId,
    language: draftLanguage(input.language)
  };
}

/**
 * @param {import('express').Express} app
 * @param {Object} [dependencies]
 * @param {{complete: Function}} [dependencies.llmClient] - The model client of the step draft.
 * @param {Object} [dependencies.workflowEngineV2] - Tests: the engine a saved plan is read from.
 * @param {Object} [dependencies.workflowDefinitions] - Tests: the store of the run's plan.
 */
export default function registerUserWorkflowRoutes(
  app,
  { llmClient = null, workflowEngineV2 = null, workflowDefinitions = null } = {}
) {
  const gate = [
    requireFeature(WORKFLOWS_FEATURE),
    requireFeature(USER_WORKFLOWS_FEATURE),
    holdersOnly
  ];
  const base = '/api/user-workflows';

  /**
   * @swagger
   * /api/user-workflows:
   *   get:
   *     summary: The caller's own personal workflows and those shared with them
   *     tags:
   *       - Workflows
   *     parameters:
   *       - in: query
   *         name: scope
   *         schema:
   *           type: string
   *           enum: [all, mine, shared]
   *   post:
   *     summary: Create a personal workflow
   *     description: |
   *       Body `{ workflow }`, a version 2 workflow: `name`, `description`,
   *       `steps`, optional `results`, `config` and `delegation`. Answers 201
   *       with the workflow and its `Location`.
   *     parameters:
   *       - in: query
   *         name: builtBy
   *         description: |
   *           How the workflow was built, for the usage numbers only: `chat`, `list` or
   *           `converted`. Anything else counts as `other`.
   *         schema:
   *           type: string
   *     tags:
   *       - Workflows
   */
  app.get(buildServerPath(base), ...gate, async (req, res) => {
    const deps = requireUserWorkflows(req);
    const scope = LIST_SCOPES.includes(req.query.scope) ? req.query.scope : 'all';
    const items = await listFor(req, deps);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      items: scope === 'all' ? items : items.filter(item => item.scope === scope),
      nextCursor: null
    });
  });

  app.post(buildServerPath(base), ...gate, async (req, res) => {
    const deps = requireUserWorkflows(req);
    if (!mayCreateUserWorkflows(req.user)) {
      throw refusal('You cannot create workflows');
    }
    const body = userWorkflowBodySchema.parse(req.body || {});
    const content = checkedContent('uwf_new', body);
    await createOwned(
      req,
      res,
      deps,
      content,
      null,
      record => `Created personal workflow ${record.id}`,
      req.query.builtBy
    );
  });

  /**
   * @swagger
   * /api/user-workflows/_draft-steps:
   *   post:
   *     summary: Draft workflow steps from what the caller describes in words
   *     description: |
   *       Body `{ text, workflow, workflowId?, parent?, language? }`: what the caller
   *       wants next, the workflow as it stands in the editor (unsaved; only its steps
   *       are read), the id of the stored workflow it edits, and, to add inside a For
   *       each, that step's id. A caller who may create workflows may draft; so may one
   *       who may edit the workflow `workflowId` names (an editor through sharing).
   *       The request is checked before it counts against the budget. A model answers with
   *       simple steps (`find`, `forEach`, `assistant`, `report`) in plain words:
   *       `{ steps, note }`, `note` saying in one sentence what could not be done.
   *       Nothing is stored. Counts against the caller's budget of drafting turns
   *       (shared with `POST /api/apps/_revise`). `WORKFLOW_DRAFT_INVALID_ANSWER`
   *       (502) when the answer held no usable steps.
   *     tags:
   *       - Workflows
   */
  app.post(
    buildServerPath(`${base}/_draft-steps`),
    ...gate,
    aiAcknowledgementRequired,
    // Checked before the limiter, so a refused or invalid request uses up no turn.
    async (req, res, next) => {
      const deps = requireUserWorkflows(req);
      req.stepDraft = parseStepDraftRequest(req.body);
      if (!mayCreateUserWorkflows(req.user)) {
        const { workflowId } = req.stepDraft;
        if (!workflowId) throw refusal('You cannot create workflows');
        const { permissions } = await loadWorkflow(req, deps, workflowId);
        if (!permissions.canEdit) throw refusal('You cannot change this workflow');
      }
      next();
    },
    appReviseLimiter(configCache.getPlatform() || {}),
    async (req, res) => {
      const { workflowId: _workflowId, ...request } = req.stepDraft;
      // A closed request stops the paid model call with it.
      const controller = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });
      const draft = await draftSteps({
        ...request,
        user: req.user,
        signal: controller.signal,
        ...(llmClient ? { llmClient } : {})
      });
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(draft);
    }
  );

  /**
   * @swagger
   * /api/user-workflows/_draft:
   *   post:
   *     summary: Revise a whole workflow from a conversation with the caller
   *     description: |
   *       Body `{ messages, workflow, workflowId?, language? }`: the conversation so far
   *       (`{ role: 'user'|'assistant', text }`, oldest first, the last one the caller's),
   *       the workflow as it stands in the editor (unsaved, with the caller's own changes;
   *       its name, steps and results are read), the id of the stored workflow it edits,
   *       and the language. Who may draft is as for `_draft-steps`. A model answers with the
   *       whole list of steps in order: `{ name, description, inputs, steps, reply, leftOut }`.
   *       An entry `{ id }` keeps that step of the workflow (with the `title`, the words and the
   *       settings it changes, for a For each the `inside` and for a Branch the `yes` and `no` it
   *       changes); an entry with `kind` (`find`, `forEach`, `assistant`, `report`, `extract`,
   *       `check`, `ask`, `branch`, `action`) is a new step; a step left out is removed. What a
   *       step reads is named by the id or title of a step above or by a Start input
   *       (`{ from, field }`), never by a reference. `inputs` are the Start inputs to add or
   *       change. `leftOut` names what the answer held and the draft does not:
   *       `{ name, reason }`, `reason` one of `kind`, `place`, `search`, `limit`, `noWords`,
   *       `webSearch`, `action`, `skill`, `input`, `inputType`, `byHand`. Only web search, actions
   *       and skills that are set up and that the caller may use are offered to the model.
   *       `steps` is null when the answer keeps the steps
   *       (a question back to the caller in `reply`). Nothing is stored. Counts against the
   *       caller's budget of drafting turns. `WORKFLOW_DRAFT_INVALID_ANSWER` (502) when the
   *       answer held neither steps nor a reply.
   *     tags:
   *       - Workflows
   */
  app.post(
    buildServerPath(`${base}/_draft`),
    ...gate,
    aiAcknowledgementRequired,
    // Checked before the limiter, so a refused or invalid request uses up no turn.
    async (req, res, next) => {
      const deps = requireUserWorkflows(req);
      req.workflowDraft = parseWorkflowDraftRequest(req.body);
      if (!mayCreateUserWorkflows(req.user)) {
        const { workflowId } = req.workflowDraft;
        if (!workflowId) throw refusal('You cannot create workflows');
        const { permissions } = await loadWorkflow(req, deps, workflowId);
        if (!permissions.canEdit) throw refusal('You cannot change this workflow');
      }
      next();
    },
    appReviseLimiter(configCache.getPlatform() || {}),
    async (req, res) => {
      const { workflowId: _workflowId, ...request } = req.workflowDraft;
      // A closed request stops the paid model call with it.
      const controller = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });
      const draft = await draftWorkflow({
        ...request,
        user: req.user,
        capabilities: await draftCapabilitiesFor({
          user: req.user,
          language: request.language,
          settings: requireUserWorkflows(req).settings
        }),
        signal: controller.signal,
        ...(llmClient ? { llmClient } : {})
      });
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(draft);
    }
  );

  /**
   * @swagger
   * /api/user-workflows/_test:
   *   post:
   *     summary: Start a test run of a personal workflow as it stands in the editor
   *     description: |
   *       Body `{ workflow, workflowId?, initialData?, language? }`: the workflow with its
   *       unsaved changes, the id of the stored workflow it edits, and the values of the Start
   *       step. Who may test is as for `_draft`. The steps are checked as at a save and as at
   *       the start of a run (`USER_WORKFLOW_STEP_NOT_ALLOWED`,
   *       `USER_WORKFLOW_CAPABILITY_DENIED`). Nothing is saved as a workflow. The run is real
   *       and acts for the caller; before an Action step calls anything that is not a trusted
   *       read, the run asks the caller. Answers 201 with the `Location` of the execution.
   *     tags:
   *       - Workflows
   */
  app.post(
    buildServerPath(`${base}/_test`),
    ...gate,
    aiAcknowledgementRequired,
    async (req, res) => {
      const deps = requireUserWorkflows(req);
      const body = workflowTestSchema.parse(req.body || {});
      const loaded = body.workflowId ? await loadWorkflow(req, deps, body.workflowId) : null;
      if (loaded && !loaded.permissions.canEdit) {
        throw refusal('You cannot change this workflow');
      }
      if (!loaded && !mayCreateUserWorkflows(req.user))
        throw refusal('You cannot create workflows');
      const id = loaded?.record.id ?? UNSAVED_WORKFLOW_ID;
      const content = checkedContent(id, { workflow: body.workflow });
      assertCapabilities(content.definition, {
        // A new workflow would belong to the caller.
        owner: loaded?.owner ?? ownerLookupFromRequest(req.user),
        runner: req.user,
        settings: deps.settings
      });
      const run = await startTestRun({
        workflow: engineWorkflowOf(id, content),
        initialData: body.initialData,
        language: body.language,
        user: req.user
      });
      logger.info('Personal workflow test run started', {
        component: 'UserWorkflowRoutes',
        executionId: run.executionId
      });
      sendCreated(res, `/api/workflows/executions/${segment(run.executionId)}`, run);
    }
  );

  /**
   * @swagger
   * /api/user-workflows/_from-plan:
   *   post:
   *     summary: Save the finished plan of a planned agent's run as a personal workflow
   *     description: |
   *       Body `{ runId, name? }`: a completed run of the caller that wrote its own plan.
   *       The new workflow has the plan's steps in their order and its done criteria as
   *       the Check step. The approvals of the plan and the agent's own prompt are left
   *       out; web search becomes the first web search engine the caller may use. Answers 201
   *       with the workflow and its `Location`. 404 `NOT_FOUND` for a run that is not the
   *       caller's; 400 `VALIDATION_FAILED` for a run that is not a finished plan.
   *     tags:
   *       - Workflows
   */
  app.post(buildServerPath(`${base}/_from-plan`), ...gate, async (req, res) => {
    const deps = requireUserWorkflows(req);
    if (!mayCreateUserWorkflows(req.user)) {
      throw refusal('You cannot create workflows');
    }
    const body = userWorkflowFromPlanSchema.parse(req.body || {});
    assertValidId(body.runId, 'run');
    const engine = workflowEngineV2 || getWorkflowEngineV2();
    const state = await engine.getState(body.runId);
    // Only the person who ran it keeps a plan: anyone else learns nothing of the run.
    const startedBy = state?.data?._workflow?.startedBy;
    if (!isV2State(state) || !startedBy || String(startedBy) !== String(req.user.id)) {
      throw new ServiceError('NOT_FOUND', 'Run not found');
    }
    const definitions = workflowDefinitions || getDefinitionStore();
    let record;
    try {
      record = await definitions.get(body.runId, { cache: false });
    } catch (error) {
      if (error.code === 'WORKFLOW_DEFINITION_MISSING') {
        throw new ServiceError(
          'WORKFLOW_DEFINITION_MISSING',
          'The plan of this run is no longer kept'
        );
      }
      throw error;
    }
    if (record.source?.locked !== false) {
      throw new ServiceError(
        'VALIDATION_FAILED',
        'This run follows a workflow, not a plan of its own'
      );
    }
    if (state.status !== 'completed') {
      throw new ServiceError('VALIDATION_FAILED', 'Only a plan that finished can be saved');
    }
    // The engine the plan's own web search took for this person (`auto`).
    const searchEngine = planSearchesTheWeb(record.definition)
      ? (resolveWebSearchEngine(AUTO_ENGINE, { user: req.user, tools: await loadTools() })?.id ??
        null)
      : null;
    const built = workflowOfPlan(record.definition, { name: body.name, engine: searchEngine });
    if (built.error) throw refusal(built.error, 'USER_WORKFLOW_STEP_NOT_ALLOWED');
    const content = checkedContent('uwf_new', { workflow: built.workflow });
    await createOwned(
      req,
      res,
      deps,
      content,
      { scope: 'run', id: body.runId },
      copy => `Saved the plan of run ${body.runId} as personal workflow ${copy.id}`,
      'plan'
    );
  });

  /**
   * @swagger
   * /api/user-workflows/settings:
   *   get:
   *     summary: What personal workflows may use here, and the caller's own rights
   *     tags:
   *       - Workflows
   */
  app.get(buildServerPath(`${base}/settings`), ...gate, (req, res) => {
    const deps = requireUserWorkflows(req);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      ...userWorkflowsClientSettings(deps.settings),
      canCreate: mayCreateUserWorkflows(req.user),
      canShare: req.user.permissions?.userWorkflowSharing === true,
      canSetTriggers: maySetTriggers(req.user),
      documentPlaces: documentPlaces()
    });
  });

  /**
   * @swagger
   * /api/user-workflows/actions:
   *   get:
   *     summary: The actions and web search engines the caller may name in a personal workflow
   *     description: |
   *       The actions of connected systems that the administrator allows for personal
   *       workflows and the caller's groups grant, each with `parameters`, the JSON schema
   *       of what it takes. `webSearchEngines` (`id`, `name`) lists the search engines the
   *       tools of an Agent step may name; empty when web search is not allowed there.
   *       Returns `{ items, nextCursor, webSearchEngines }`; the lists are always complete.
   *     tags:
   *       - Workflows
   *     parameters:
   *       - in: query
   *         name: lang
   *         description: The language of the names, such as `de`.
   *         schema:
   *           type: string
   */
  app.get(buildServerPath(`${base}/actions`), ...gate, async (req, res) => {
    const deps = requireUserWorkflows(req);
    const lang = LANGUAGE_CODE_PATTERN.test(req.query.lang || '') ? req.query.lang : 'en';
    const loaded = await loadTools(lang);
    const who = { user: req.user, settings: deps.settings, catalog: userWorkflowCatalog() };
    const tools = actionToolsFor(loaded, who);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      items: tools
        // Nobody can answer a tool that asks the person while a step runs.
        .filter(tool => !isInteractiveTool(tool))
        .map(tool => toolCatalogEntry(tool, { withParameters: true })),
      nextCursor: null,
      webSearchEngines: webSearchEnginesFor(loaded, who)
    });
  });

  /**
   * @swagger
   * /api/user-workflows/share-targets:
   *   get:
   *     summary: Users and groups the caller may share a workflow with
   *     description: Needs the permission `userWorkflowSharing`; otherwise 403 `USER_WORKFLOW_FORBIDDEN`.
   *     tags:
   *       - Workflows
   */
  app.get(buildServerPath(`${base}/share-targets`), ...gate, (req, res) => {
    const deps = requireUserWorkflows(req);
    res.json(shareTargets(req, deps));
  });

  /**
   * @swagger
   * /api/user-workflows/{workflowId}:
   *   get:
   *     summary: One personal workflow with its steps
   *     tags:
   *       - Workflows
   *   put:
   *     summary: Save a personal workflow as a new revision
   *     description: Body `{ workflow, expectedRevision? }`.
   *     tags:
   *       - Workflows
   *   delete:
   *     summary: Delete a personal workflow (owner or admin)
   *     tags:
   *       - Workflows
   */
  app.get(buildServerPath(`${base}/:workflowId`), ...gate, async (req, res) => {
    const deps = requireUserWorkflows(req);
    const { record, permissions } = await loadWorkflow(req, deps);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(view(record, permissions, { includeWorkflow: true }));
  });

  app.put(buildServerPath(`${base}/:workflowId`), ...gate, async (req, res) => {
    const deps = requireUserWorkflows(req);
    const loaded = await loadWorkflow(req, deps);
    if (!loaded.permissions.canEdit) throw refusal('You cannot change this workflow');
    const body = userWorkflowBodySchema.parse(req.body || {});
    const content = checkedContent(loaded.record.id, body);
    assertCapabilities(content.definition, {
      owner: loaded.owner,
      runner: req.user,
      settings: deps.settings
    });
    const record = await deps.repo.update(loaded.record.id, content, {
      actor: actorOf(req.user),
      expectedRevision: body.expectedRevision,
      maxVersions: deps.settings.limits.maxVersions,
      authorize: stillAllowed(req, deps, 'canEdit')
    });
    if (!record) throw new ServiceError('NOT_FOUND', NOT_FOUND);
    if (record.revision !== loaded.record.revision) {
      logAudit({
        req,
        action: 'update',
        resource: 'userWorkflow',
        resourceId: record.id,
        summary: `Updated personal workflow ${record.id} (revision ${record.revision})`
      });
      recordWorkflowSave({ scope: 'personal', save: 'changed', builtBy: req.query.builtBy });
    }
    await noteStepsSaved(req, loaded.record, record);
    res.json(view(record, permissionsOf(record, req, deps), { includeWorkflow: true }));
  });

  app.delete(buildServerPath(`${base}/:workflowId`), ...gate, async (req, res) => {
    const deps = requireUserWorkflows(req);
    const loaded = await loadWorkflow(req, deps);
    if (!loaded.permissions.canDelete) throw refusal('You cannot delete this workflow');
    const removed = await deps.repo.delete(loaded.record.id, {
      authorize: stillAllowed(req, deps, 'canDelete')
    });
    if (!removed) throw new ServiceError('NOT_FOUND', NOT_FOUND);
    await forgetWorkflowTriggers(removed.id, { personal: true });
    logAudit({
      req,
      action: 'delete',
      resource: 'userWorkflow',
      resourceId: removed.id,
      summary: `Deleted personal workflow ${removed.id}`
    });
    res.status(204).end();
  });

  /**
   * @swagger
   * /api/user-workflows/{workflowId}/shares:
   *   put:
   *     summary: Replace who a personal workflow is shared with
   *     description: |
   *       Each entry is `{ type: user|group|everyone, id, permission: use|edit }`.
   *       Needs the permission `userWorkflowSharing`. Revoking takes effect
   *       immediately.
   *     tags:
   *       - Workflows
   */
  app.put(buildServerPath(`${base}/:workflowId/shares`), ...gate, async (req, res) => {
    const deps = requireUserWorkflows(req);
    const loaded = await loadWorkflow(req, deps);
    if (!loaded.permissions.canShare) {
      throw refusal('You cannot change who this workflow is shared with');
    }
    const body = userWorkflowSharesSchema.parse(req.body || {});
    const resolved = resolveShares(body.shares, {
      prompt: loaded.record,
      allowed: allowedUserWorkflowShareTargets(deps.settings),
      users: usersDb(),
      groups: deps.config.groups || {},
      noun: 'workflows'
    });
    if (!resolved.ok) throw shareRefusal(resolved);
    const result = await deps.repo.setShares(loaded.record.id, resolved.shares, {
      actor: actorOf(req.user),
      authorize: stillAllowed(req, deps, 'canShare')
    });
    if (!result) throw new ServiceError('NOT_FOUND', NOT_FOUND);
    if (result.added.length || result.removed.length) {
      logAudit({
        req,
        action: 'update',
        resource: 'userWorkflowShare',
        resourceId: result.workflow.id,
        summary:
          `Changed sharing of personal workflow ${result.workflow.id}: ` +
          `${result.added.length} added, ${result.removed.length} removed`
      });
    }
    res.json(view(result.workflow, permissionsOf(result.workflow, req, deps)));
  });

  /**
   * @swagger
   * /api/user-workflows/{workflowId}/owner:
   *   put:
   *     summary: Hand a personal workflow to another user (owner or admin)
   *     description: Body `{ ownerId }`.
   *     tags:
   *       - Workflows
   */
  app.put(buildServerPath(`${base}/:workflowId/owner`), ...gate, async (req, res) => {
    const deps = requireUserWorkflows(req);
    const loaded = await loadWorkflow(req, deps);
    if (!loaded.permissions.canTransfer) {
      throw refusal('You cannot hand this workflow to someone else');
    }
    const body = userWorkflowTransferSchema.parse(req.body || {});
    const users = usersDb();
    const target = Object.hasOwn(users, body.ownerId) ? users[body.ownerId] : null;
    if (!target || target.active === false) {
      throw new ServiceError('BAD_REQUEST', 'The new owner must be an active user');
    }
    if (String(body.ownerId) === String(loaded.record.ownerId)) {
      return res.json(view(loaded.record, loaded.permissions));
    }
    await assertUnderLimit(
      deps.repo,
      deps.settings,
      String(body.ownerId),
      'The new owner already keeps the most workflows allowed'
    );
    const record = await deps.repo.transfer(
      loaded.record.id,
      { id: String(body.ownerId), name: displayName({ ...target, id: body.ownerId }) },
      { actor: actorOf(req.user), authorize: stillAllowed(req, deps, 'canTransfer') }
    );
    if (!record) throw new ServiceError('NOT_FOUND', NOT_FOUND);
    // The triggers ran as the old owner: they go with the hand-over.
    await forgetWorkflowTriggers(record.id, { personal: true });
    logAudit({
      req,
      action: 'update',
      resource: 'userWorkflow',
      resourceId: record.id,
      summary: `Handed personal workflow ${record.id} to another user`
    });
    res.json(view(record, permissionsOf(record, req, deps)));
  });

  /**
   * @swagger
   * /api/user-workflows/{workflowId}/_duplicate:
   *   post:
   *     summary: Copy a personal workflow into the caller's own workflows
   *     description: Body `{ name? }`, the name of the copy.
   *     tags:
   *       - Workflows
   */
  app.post(buildServerPath(`${base}/:workflowId/_duplicate`), ...gate, async (req, res) => {
    const deps = requireUserWorkflows(req);
    const loaded = await loadWorkflow(req, deps);
    if (!loaded.permissions.canDuplicate) throw refusal('You cannot copy this workflow');
    const body = userWorkflowDuplicateSchema.parse(req.body || {});
    const source = loaded.record;
    const content = checkedContent('uwf_new', {
      workflow: {
        ...source.definition,
        name: body.name ? { en: body.name } : source.name,
        description: source.description
      }
    });
    await createOwned(
      req,
      res,
      deps,
      content,
      { scope: 'user', id: source.id },
      copy => `Copied personal workflow ${source.id} to ${copy.id}`,
      'copy'
    );
  });

  /**
   * @swagger
   * /api/user-workflows/{workflowId}/triggers:
   *   get:
   *     summary: When a personal workflow runs by itself (owner only)
   *     description: |
   *       `{ items }`: each schedule and webhook trigger, without a secret
   *       (`hasSecret` instead), with whom it runs as (`owner`), whether it is
   *       paused and why (`paused: { reason, at }`), and what came of its last
   *       fire (`lastFiredAt`, `lastOutcome`, `lastRunId`).
   *     tags:
   *       - Workflows
   *   put:
   *     summary: Replace when a personal workflow runs by itself (owner only)
   *     description: |
   *       Body `{ triggers }`: `[{ id, type: schedule|webhook|mail, cron?, timezone?, integration?, mailbox? }]`.
   *       Needs the permission `userWorkflowTriggers` unless the list is empty
   *       (403 `WORKFLOW_TRIGGER_NOT_ALLOWED`). A schedule runs at most once every
   *       `userWorkflows.triggers.minIntervalMinutes` (400 `WORKFLOW_TRIGGER_TOO_OFTEN`).
   *       A webhook keeps its secret; a new one has none until
   *       `…/triggers/{triggerId}/_new-secret`. Runs act as the owner. Not a revision.
   *     tags:
   *       - Workflows
   */
  app.get(buildServerPath(`${base}/:workflowId/triggers`), ...gate, async (req, res) => {
    const deps = requireUserWorkflows(req);
    const loaded = await loadWorkflow(req, deps);
    assertTriggerOwner(loaded);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ items: await triggerItems(loaded.record) });
  });

  app.put(buildServerPath(`${base}/:workflowId/triggers`), ...gate, async (req, res) => {
    const deps = requireUserWorkflows(req);
    const loaded = await loadWorkflow(req, deps);
    assertTriggerOwner(loaded);
    const triggers = req.body?.triggers;
    if (!Array.isArray(triggers)) {
      throw new ServiceError('VALIDATION_FAILED', 'triggers must be a list', {
        details: [{ path: 'triggers', code: 'INVALID', message: 'triggers must be a list' }]
      });
    }
    if (triggers.length > 0 && !maySetTriggers(req.user)) {
      throw refusal('You cannot let workflows run by themselves', 'WORKFLOW_TRIGGER_NOT_ALLOWED');
    }
    assertTriggersValid(triggers, {
      minIntervalMinutes: deps.settings.triggers.minIntervalMinutes
    });
    const result = await deps.repo.setTriggers(loaded.record.id, null, {
      actor: actorOf(req.user),
      authorize: record => String(record.ownerId) === String(req.user.id),
      merge: stored => personalTriggersToStore(triggers, stored),
      // Under the workflow's lock, so two saves bring the scheduler in step
      // in the order they wrote.
      afterWrite: stored =>
        syncSavedTriggers(stored, { personal: true, ownerOf: triggerOwnerOf(stored) })
    });
    if (!result) throw new ServiceError('NOT_FOUND', NOT_FOUND);
    await recordSavedTriggers(req, result.workflow, result.before, {
      personal: true,
      ownerOf: triggerOwnerOf(result.workflow),
      synced: true
    });
    // The owner saw the steps as they are now: steps an editor changed run again.
    await getTriggerManager()
      .triggerStore()
      .clearEditorPause(result.workflow.id)
      .catch(error =>
        logger.warn('The pause of a personal workflow could not be lifted', {
          component: 'UserWorkflowRoutes',
          error: error.message
        })
      );
    res.json({ items: await triggerItems(result.workflow) });
  });

  /**
   * @swagger
   * /api/user-workflows/{workflowId}/triggers/{triggerId}/_new-secret:
   *   post:
   *     summary: Make a new secret for a personal workflow's webhook (owner only)
   *     description: |
   *       Answers `{ secret }` once: it is never shown again. The old secret
   *       stops working at once.
   *     tags:
   *       - Workflows
   */
  app.post(
    buildServerPath(`${base}/:workflowId/triggers/:triggerId/_new-secret`),
    ...gate,
    async (req, res) => {
      const deps = requireUserWorkflows(req);
      const loaded = await loadWorkflow(req, deps);
      assertTriggerOwner(loaded);
      assertValidId(req.params.triggerId, 'trigger');
      if (!maySetTriggers(req.user)) {
        throw refusal('You cannot let workflows run by themselves', 'WORKFLOW_TRIGGER_NOT_ALLOWED');
      }
      const target = (loaded.record.triggers || []).find(
        trigger => trigger.id === req.params.triggerId && trigger.type === 'webhook'
      );
      if (!target) throw new ServiceError('NOT_FOUND', 'Webhook trigger not found');
      const secret = mintWebhookSecret();
      const result = await deps.repo.setTriggers(loaded.record.id, null, {
        actor: actorOf(req.user),
        authorize: record => String(record.ownerId) === String(req.user.id),
        merge: stored =>
          stored.map(trigger =>
            trigger.id === target.id && trigger.type === 'webhook'
              ? { ...trigger, secret: sealWebhookSecret(secret) }
              : trigger
          )
      });
      if (!result) throw new ServiceError('NOT_FOUND', NOT_FOUND);
      logAudit({
        req,
        action: 'update',
        resource: 'workflowTrigger',
        resourceId: `${loaded.record.id}/${target.id}`,
        summary: `Made a new secret for the webhook ${target.id} of workflow ${loaded.record.id}`
      });
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({ secret });
    }
  );

  /**
   * @swagger
   * /api/user-workflows/{workflowId}/versions:
   *   get:
   *     summary: Saved revisions of a personal workflow, newest first
   *     tags:
   *       - Workflows
   */
  app.get(buildServerPath(`${base}/:workflowId/versions`), ...gate, async (req, res) => {
    const deps = requireUserWorkflows(req);
    const loaded = await loadWorkflow(req, deps);
    if (!loaded.permissions.canEdit && !loaded.permissions.isOwner) {
      throw refusal('You cannot see the history of this workflow');
    }
    const versions = await deps.repo.listVersions(loaded.record.id);
    res.json({
      items: versions.map(version => ({
        revision: version.revision,
        name: version.name,
        savedAt: version.savedAt,
        savedBy: version.savedBy
      })),
      nextCursor: null
    });
  });

  /**
   * @swagger
   * /api/user-workflows/{workflowId}/executions:
   *   post:
   *     summary: Start a run of a personal workflow
   *     description: |
   *       Body `{ initialData? }`, the values of the Start step. The run acts
   *       for the caller. What its steps use is checked first: a step that
   *       would use what the installation, the owner or the caller may not use
   *       refuses the start with `USER_WORKFLOW_CAPABILITY_DENIED`, and
   *       nothing runs. Answers 201 with the `Location` of the execution.
   *     tags:
   *       - Workflows
   */
  app.post(
    buildServerPath(`${base}/:workflowId/executions`),
    ...gate,
    aiAcknowledgementRequired,
    async (req, res) => {
      const deps = requireUserWorkflows(req);
      const loaded = await loadWorkflow(req, deps);
      if (!loaded.permissions.canRun) throw refusal('You cannot run this workflow');
      const body = userWorkflowRunSchema.parse(req.body || {});
      const { state, workflow } = await startRun(
        req,
        deps,
        loaded.record,
        loaded.owner,
        body.initialData || {}
      );
      sendCreated(res, `/api/workflows/executions/${segment(state.executionId)}`, {
        executionId: state.executionId,
        status: state.status,
        workflowId: workflow.id,
        startedAt: state.createdAt
      });
    }
  );
}
