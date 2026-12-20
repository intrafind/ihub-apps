// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Claiming a job to run it: the one place a stored job becomes a run again.
 *
 * A job record never grants a right. Every claim that runs a job (`start`,
 * `wake`, `pickup`, `takeover`) does all of this before the job's epoch is
 * created:
 *
 * 1. The records verify (`jobSeal.js`); otherwise the job ends as failed with
 *    `JOB_INTEGRITY`, audited, and is never retried.
 * 2. The principal was not deleted after the job was created (the
 *    deleted-principal record, `deletedPrincipals.js`): a job queued before the
 *    deletion is refused, one created after it (a user who came back under the
 *    same id) runs.
 * 3. The principal is rebuilt from the job's reference through the principal
 *    resolver, against today's groups and today's user record: a deleted or
 *    deactivated owner is refused. A service account is an agent's: its
 *    groups are read from the agent profile the recipe names, as it is today
 *    (`serviceAccount.groups`); a profile that was deleted or disabled is
 *    refused, and the groups stored at submit are not used.
 * 4. An unattended job of a single-sign-on user whose groups were taken longer
 *    than `principalMaxAgeDays` ago is paused (it waits, with the reason 'sign
 *    in again') instead of running on old groups. When the user signs in
 *    again, the wake hands over the groups taken then (`principalRefresh`);
 *    the epoch it creates carries them, and the job continues on them.
 * 5. The recipe is re-authorised: the principal owns the chat, and may use the
 *    app, the model and the integrations it names.
 *
 * A job that waited is claimed again by a `wake` with all of the above, so a
 * run that waited for days does not continue on the rights it had when it
 * started. A refusal ends the job as failed with a code and a text a person
 * can read ({@link END_REASONS}), and nothing runs: no model call follows a
 * refused claim. The deleted-principal record is read again after the epoch
 * was created, so a deletion that began while the claim was re-authorising
 * ends the job instead of letting it run.
 *
 * No caller in the product yet; the run executor is the first.
 *
 * @module services/run/jobs/claim
 */
import configCache from '../../../configCache.js';
import { buildAgentPrincipal, canUserAccessResource } from '../../../utils/authorization.js';
import logger from '../../../utils/logger.js';
import { resolvePrincipal } from '../principalResolver.js';
import { runLimitSettings } from '../limits.js';
import { getJobStore, JobGoneError, principalSnapshotOf } from './JobStore.js';
import { JOB_INTEGRITY, JobIntegrityError } from './jobSeal.js';
import { deletedSince } from './deletedPrincipals.js';

const COMPONENT = 'JobClaim';

/** The claims that run a job, and so re-authorise it. */
export const RUN_CLAIM_REASONS = Object.freeze(['start', 'wake', 'pickup', 'takeover']);

/** What the job waits on while it is paused for a sign-in. */
export const SIGN_IN_WAIT = Object.freeze({ kind: 'signIn' });

/**
 * Why a claim refused a job, and the text a person reads (English; the client
 * translates by the code).
 */
export const END_REASONS = Object.freeze({
  [JOB_INTEGRITY]: 'A record of this run was changed outside iHub, so the run was ended.',
  PRINCIPAL_DELETED: 'The user this run acts for was deleted after the run was queued.',
  PRINCIPAL_UNRESOLVED: 'Whom this run acts for cannot be resolved any more.',
  AGENT_PROFILE_MISSING: 'The agent this run acts for no longer exists.',
  AGENT_PROFILE_DISABLED: 'The agent this run acts for has been disabled.',
  PRINCIPAL_STALE:
    'Sign in again: the groups of the user this run acts for are older than this server allows.',
  OWNER_MISSING: 'The run has no owner.',
  OWNER_DELETED: 'The user this run acts for no longer exists.',
  OWNER_DEACTIVATED: 'The user this run acts for has been deactivated.',
  CHAT_ACCESS_DENIED: 'The chat of this run no longer exists or belongs to someone else.',
  APP_ACCESS_DENIED: 'The user this run acts for may no longer use its app.',
  MODEL_ACCESS_DENIED: 'The user this run acts for may no longer use its model.',
  INTEGRATION_ACCESS_DENIED:
    'The user this run acts for may no longer use one of its integrations.',
  RUN_QUEUE_FULL: 'The run was not in the queue of the user it acts for, so it was not started.',
  INTERRUPTED: 'The server stopped while the run was in progress.',
  PICKUP_LIMIT:
    'The server stopped while the run was in progress more often than this server allows, so the run was ended.',
  RESUME_EXPIRED:
    'The server stopped while the run was in progress and was not back in time for the run to continue.',
  RESUME_FORMAT_OUTDATED:
    'The server stopped while the run was in progress, and the run was recorded by an earlier version that cannot continue it.',
  RESUME_TRANSCRIPT_CHANGED:
    'The run could not continue after the server restarted: what it had done so far could not be read back unchanged.',
  RESUME_FILE_MISSING:
    'The run could not continue after the server restarted: a file it used was deleted or changed.',
  UNKNOWN_OUTCOME:
    'The server stopped while an action of the run was in progress. Whether the action took effect is not known, so it was not repeated. Check the target before you run it again.'
});

/** The text of an end code, or a general one for a code this module does not know. */
export function describeEndState(code) {
  return END_REASONS[code] || 'The run ended.';
}

const refusal = (code, extra = {}) => ({
  ok: false,
  code,
  message: describeEndState(code),
  ...extra
});

/** The lookups the re-authorisation reads; tests replace them. */
export const defaultAccess = Object.freeze({
  /** The stored chat, or null. */
  async getChat(chatId) {
    const { getChatRepository } = await import('../../chat/ChatRepository.js');
    return getChatRepository().getChat(chatId);
  },
  /** The id the principal owns chats under in an identity mode. */
  async chatOwnerId(principal, mode) {
    const { resolveChatOwner } = await import('../../chat/chatOwner.js');
    return (await resolveChatOwner(principal, { mode }))?.id ?? null;
  },
  /** Whether the principal may run the app (an admin app by group, a personal one by its shares). */
  async mayUseApp(appId, principal) {
    const { isStoreGrantedApp, resolveAppForChat } = await import('../../userApps/resolveApp.js');
    const found = await resolveAppForChat(appId, principal);
    if (!found?.app) return false;
    return isStoreGrantedApp(found) || canUserAccessResource(principal, 'apps', found.app.id);
  },
  /** Whether the principal may use the model. */
  async mayUseModel(modelId, principal) {
    return canUserAccessResource(principal, 'models', modelId);
  },
  /** Whether the principal may use the installed, enabled integration. */
  async mayUseIntegration(integrationId, principal) {
    const { mayUseIntegration } = await import('../../integrations/integrationAccess.js');
    const installed = configCache.getIntegrations?.()?.data?.installed;
    const instance = Array.isArray(installed)
      ? installed.find(entry => entry?.id === integrationId)
      : null;
    if (!instance || instance.enabled === false) return false;
    return mayUseIntegration(instance, principal);
  }
});

/**
 * The agent profiles as configured now, disabled ones included, or null when
 * they are not loaded (then nothing is decided). A load that failed leaves an
 * empty list in the cache, which must not read as "every profile deleted".
 */
function currentAgentProfiles() {
  if (configCache.loadFailed?.('config/agents.json')) return null;
  const data = configCache.get?.('config/agents.json')?.data;
  return Array.isArray(data) ? data : null;
}

/**
 * The service account of the agent a job names, as configured now.
 *
 * @param {Object} ref - The job's `principalRef` (type `service`)
 * @param {string|undefined} agentProfileId - The recipe's agent profile
 * @param {() => Object[]|null} agentProfiles
 * @returns {{ok: true, account: Object} | {ok: false, code: string, message: string,
 *   action?: string}}
 */
function agentServiceAccount(ref, agentProfileId, agentProfiles) {
  // The account is `agent:<profileId>` (`buildAgentPrincipal`); a record that
  // names another one, or no profile, is not rebuilt.
  if (!agentProfileId || ref.id !== `agent:${agentProfileId}`) {
    return refusal('PRINCIPAL_UNRESOLVED');
  }
  const profiles = agentProfiles();
  if (!profiles) return refusal('PRINCIPAL_UNRESOLVED', { action: 'retry' });
  const profile = profiles.find(entry => entry?.id === agentProfileId);
  if (!profile) return refusal('AGENT_PROFILE_MISSING');
  if (profile.enabled === false) return refusal('AGENT_PROFILE_DISABLED');
  const { id, groups } = buildAgentPrincipal(profile);
  return { ok: true, account: { id, groups } };
}

/** The auth modes whose groups iHub reads itself at every run (`ownerPrincipal.js`). */
const SELF_RESOLVED_AUTH_MODES = new Set(['local']);

/**
 * Rebuild the principal a job runs as, against today's groups and user record.
 *
 * @param {Object} ref - The job's `principalRef`
 * @param {Object} options
 * @param {'person'|'schedule'} options.origin
 * @param {Object} [options.platform]
 * @param {Function} [options.lookupUser]
 * @param {Object} [options.recipe] - The job's recipe (a service account's agent profile)
 * @param {() => Object[]|null} [options.agentProfiles] - The agent profiles now (tests)
 * @returns {Promise<{ok: true, principal: Object, principalType: string} |
 *   {ok: false, code: string, message: string, action?: string}>}
 */
export async function resolveJobPrincipal(
  ref,
  { origin, platform, lookupUser, recipe, agentProfiles = currentAgentProfiles } = {}
) {
  if (ref?.type === 'service') {
    // Never the groups stored at submit: an admin who narrows the agent's
    // groups, disables or deletes it, reaches the jobs that wait.
    const found = agentServiceAccount(ref, recipe?.agentProfileId, agentProfiles);
    if (!found.ok) return found;
    return resolvePrincipal({ kind: 'service', account: found.account }, { origin, platform });
  }
  if (ref?.type === 'user') {
    return resolvePrincipal(
      {
        kind: 'owner',
        task: {
          owner: {
            userId: ref.id,
            username: ref.id,
            name: ref.id,
            groups: ref.groups || [],
            authMode: ref.authMode || null,
            provider: ref.provider || null,
            recorded: ref.recorded === true
          }
        }
      },
      { origin, platform, ...(lookupUser ? { lookupUser } : {}) }
    );
  }
  // A program (an OAuth client, a personal API key) is a caller that is
  // there; nothing rebuilds it from a record.
  return refusal('PRINCIPAL_UNRESOLVED');
}

/**
 * Whether a job's groups are too old to run unattended: a single-sign-on
 * user's groups come from the identity provider at sign-in, and nothing
 * refreshes them while the user stays away.
 *
 * @param {Object} head
 * @param {Object} params
 * @param {number} params.now - ms
 * @param {number} params.maxAgeDays - 0 switches the rule off
 * @param {Object} [params.principalRef] - The reference to judge (default the head's)
 * @returns {boolean}
 */
export function isPrincipalStale(head, { now, maxAgeDays, principalRef }) {
  const ref = principalRef ?? head?.principalRef;
  if (head?.origin === 'person') return false;
  if (ref?.type !== 'user' || SELF_RESOLVED_AUTH_MODES.has(ref.authMode)) return false;
  if (!Number.isFinite(maxAgeDays) || maxAgeDays <= 0) return false;
  const captured = Date.parse(ref.capturedAt);
  // A reference without a readable time is as old as can be.
  if (!Number.isFinite(captured)) return true;
  return now - captured > maxAgeDays * 24 * 60 * 60 * 1000;
}

/**
 * Re-authorise a job's recipe for the rebuilt principal.
 *
 * @param {Object} head
 * @param {Object} principal
 * @param {Object} access - See {@link defaultAccess}
 * @returns {Promise<string|null>} The refusal code, or null
 */
export async function reauthoriseRecipe(head, principal, access = defaultAccess) {
  const recipe = head.recipe || {};
  const chatId = recipe.chatId || head.chatId;
  if (chatId) {
    const chat = await access.getChat(chatId);
    if (!chat) return 'CHAT_ACCESS_DENIED';
    const ownerId = await access.chatOwnerId(principal, chat.identityMode || 'default');
    if (!ownerId || ownerId !== chat.ownerId) return 'CHAT_ACCESS_DENIED';
  }
  if (recipe.appId && !(await access.mayUseApp(recipe.appId, principal))) {
    return 'APP_ACCESS_DENIED';
  }
  if (recipe.modelId && !(await access.mayUseModel(recipe.modelId, principal))) {
    return 'MODEL_ACCESS_DENIED';
  }
  for (const integrationId of recipe.integrationIds || []) {
    if (!(await access.mayUseIntegration(integrationId, principal))) {
      return 'INTEGRATION_ACCESS_DENIED';
    }
  }
  return null;
}

/** How far ahead of the clock a sign-in time may be (clock skew between processes). */
const SNAPSHOT_SKEW_MS = 5 * 60 * 1000;

/**
 * The reference a claim works with: the head's, with the newest groups taken
 * again at a sign-in (the one this wake brings, or the one an earlier epoch
 * carries) when they are newer than the head's.
 *
 * @param {Object} ref - The head's `principalRef`
 * @param {Array<Object|undefined>} snapshots - `{ groups, capturedAt }`
 * @param {number} now - ms
 * @returns {{ref: Object, snapshot: Object|null}}
 */
export function currentPrincipalRef(ref, snapshots, now) {
  let newest = null;
  let newestAt = Date.parse(ref.capturedAt);
  for (const candidate of snapshots) {
    if (!candidate) continue;
    const snapshot = principalSnapshotOf(candidate);
    const at = Date.parse(snapshot.capturedAt);
    if (at > now + SNAPSHOT_SKEW_MS) continue;
    if (!Number.isFinite(newestAt) || at > newestAt) {
      newest = snapshot;
      newestAt = at;
    }
  }
  if (!newest) return { ref, snapshot: null };
  return {
    ref: { ...ref, groups: newest.groups, capturedAt: newest.capturedAt },
    snapshot: newest
  };
}

/** End a refused job as failed; a settle that loses (another worker ended it) is fine. */
async function endRefused(store, runId, { workerId, ground, code }) {
  const settled = await store.settle(runId, {
    workerId,
    state: 'failed',
    endState: { code },
    ground
  });
  if (!settled.ok) {
    logger.info('A refused job was not settled by this claim', {
      component: COMPONENT,
      runId,
      code,
      reason: settled.code
    });
  }
  return settled.ok;
}

/**
 * Claim a job to run it, with the full re-authorisation.
 *
 * @param {string} runId
 * @param {Object} params
 * @param {string} params.workerId - The claimer (`<bootId>:<workerIndex>:<pid>`)
 * @param {'start'|'wake'|'pickup'|'takeover'} [params.reason='start']
 * @param {string} [params.ground] - For a pickup or takeover of a job held as running
 * @param {Object} [params.store] - Default: the process-wide job store
 * @param {Object} [params.platform] - Default: the cached platform configuration
 * @param {() => number} [params.now] - The clock (ms)
 * @param {Function} [params.lookupUser] - The user record lookup (tests)
 * @param {Object} [params.access] - See {@link defaultAccess}
 * @param {Object} [params.documents] - For the deleted-principal records
 * @param {() => Object[]|null} [params.agentProfiles] - The agent profiles now (tests)
 * @param {{id: string, groups: string[], capturedAt: string}} [params.principalRefresh] - The
 *   groups the job's user brought along at a sign-in after the job was paused for old groups;
 *   the epoch carries them, and later claims use them while they are the newest
 * @param {(ctx: {plan: Object, head: Object, principal: Object}) => Promise<{ok: boolean,
 *   code?: string, end?: boolean}>} [params.admit] - Called after the re-authorisation and
 *   right before the epoch is created (the run executor takes the run's place in its
 *   principal's record and a pool slot here). A refusal creates nothing; with `end` the job is
 *   settled as failed with `code`, otherwise it stays as it is (`retry`)
 * @returns {Promise<{ok: true, handle: Object, principal: Object, principalType: string,
 *   head: Object} | {ok: false, code: string, message: string, ended?: boolean,
 *   paused?: boolean, retry?: boolean}>} `ended`: the job was settled as failed; `paused`: it
 *   waits for a sign-in; `retry`: nothing was written, try again later
 */
export async function claimJob(
  runId,
  {
    workerId,
    reason = 'start',
    ground,
    store = getJobStore(),
    platform,
    now = Date.now,
    lookupUser,
    access = defaultAccess,
    documents,
    agentProfiles,
    principalRefresh,
    admit
  } = {}
) {
  if (!RUN_CLAIM_REASONS.includes(reason)) {
    throw new TypeError(`claimJob runs a job; ${reason} is not a claim that runs one`);
  }
  let planned;
  try {
    planned = await store.planClaim(runId, { reason, workerId, ground });
  } catch (error) {
    if (!(error instanceof JobIntegrityError)) throw error;
    const ended = await store.failIntegrity(runId, { workerId, record: error.record });
    return refusal(JOB_INTEGRITY, {
      ended: ended.ok,
      ...(ended.stopRequested ? { stopRequested: true } : {})
    });
  }
  if (!planned.ok) return refusal(planned.code);
  const { plan } = planned;
  const head = plan.head;
  if (principalRefresh && principalRefresh.id !== head.principalRef.id) {
    throw new TypeError('A principal refresh names another principal than the job');
  }
  const { ref, snapshot } = currentPrincipalRef(
    head.principalRef,
    [plan.previous?.principal, principalRefresh],
    now()
  );
  const platformConfig = platform || configCache.getPlatform?.() || {};

  // 2. Deleted after the job was created.
  const deleted = await deletedSince([ref.id, plan.ownerId], head.createdAt, { documents });
  if (deleted.refused) {
    const code = 'PRINCIPAL_DELETED';
    return refusal(code, { ended: await endRefused(store, runId, { workerId, ground, code }) });
  }

  // 3. The principal, rebuilt against today's groups and user record.
  const origin = head.origin === 'person' ? 'person' : 'schedule';
  const resolved = await resolveJobPrincipal(ref, {
    origin,
    platform: platformConfig,
    lookupUser,
    recipe: head.recipe,
    ...(agentProfiles ? { agentProfiles } : {})
  });
  if (!resolved.ok) {
    // Cannot tell right now (the users file could not be read): nothing is
    // written, the next claim decides.
    if (resolved.action === 'retry') return refusal(resolved.code, { retry: true });
    const code = resolved.code;
    return refusal(code, { ended: await endRefused(store, runId, { workerId, ground, code }) });
  }

  // 4. Old groups: wait for a sign-in instead of running on them.
  const maxAgeDays = runLimitSettings(platformConfig).principalMaxAgeDays;
  if (isPrincipalStale(head, { now: now(), maxAgeDays, principalRef: ref })) {
    // Already waiting for a sign-in, and none came: nothing new to write.
    if (plan.previous?.state === 'waiting' && plan.previous.waitingOn?.kind === SIGN_IN_WAIT.kind) {
      return refusal('PRINCIPAL_STALE', { paused: true });
    }
    const paused = await store.claim(plan, {
      state: 'waiting',
      waitingOn: SIGN_IN_WAIT,
      ...(snapshot ? { principal: snapshot } : {})
    });
    return refusal('PRINCIPAL_STALE', { paused: paused.ok, ...(paused.ok ? {} : { lost: true }) });
  }

  // 5. The recipe, for that principal.
  const denied = await reauthoriseRecipe(head, resolved.principal, access);
  if (denied) {
    return refusal(denied, {
      ended: await endRefused(store, runId, { workerId, ground, code: denied })
    });
  }

  // 6. The run's place (run executor): the last step before the create, so
  // nothing is taken for a job that a check above refused.
  if (admit) {
    const admitted = await admit({ plan, head, principal: resolved.principal });
    if (!admitted?.ok) {
      const code = admitted?.code || 'RUN_NOT_ADMITTED';
      if (admitted?.end) {
        return refusal(code, { ended: await endRefused(store, runId, { workerId, ground, code }) });
      }
      return refusal(code, { retry: true });
    }
  }

  const claimed = await store.claim(plan, snapshot ? { principal: snapshot } : {});
  if (!claimed.ok) return refusal(claimed.code, { lost: true, epoch: plan.epoch });

  // 2 again: a deletion that began while this claim re-authorised. The user
  // cleanup records the time before it removes the jobs, so a claim that
  // found the head still there sees the record now.
  const deletedMeanwhile = await deletedSince([ref.id, plan.ownerId], head.createdAt, {
    documents
  });
  if (deletedMeanwhile.refused) {
    const code = 'PRINCIPAL_DELETED';
    let ended = false;
    try {
      await store.transition(claimed.handle, 'finish', { state: 'failed', endState: { code } });
      ended = true;
    } catch (error) {
      // The cleanup removed the job already: nothing is left to end.
      if (!(error instanceof JobGoneError)) throw error;
    }
    return refusal(code, { ended });
  }
  return {
    ok: true,
    handle: claimed.handle,
    principal: resolved.principal,
    principalType: resolved.principalType,
    head
  };
}

export default claimJob;
