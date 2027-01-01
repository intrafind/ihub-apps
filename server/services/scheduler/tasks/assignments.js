// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Schedules an administrator sets up for users ("assigned schedules").
 *
 * An assignment is one definition — name, instructions, app, schedule, … —
 * given to one or many users. Each user gets a scheduled task of their own,
 * owned by them exactly like a task they saved themselves: it runs as them,
 * with their groups and permissions re-resolved at every run
 * (`ownerPrincipal.js`), and its runs, chats and notes are theirs. The task
 * carries `managed`: the assignment it belongs to and the administrators who
 * created and last changed it. The assignment has no document of its own; it
 * is the set of tasks that carry its id, so a user who deletes their task has
 * left it.
 *
 * Rules:
 *   - Every field is validated as each user, never as the administrator: an
 *     assignment cannot give a user an app, a model or a tool their groups do
 *     not grant. The user must also hold the "Scheduled tasks" permission.
 *   - Only users with a record in `users.json` can be picked, and only active
 *     ones. A user of an identity provider is known by the groups assigned in
 *     iHub until their next sign-in, which brings the groups of the provider
 *     (`principalRefresh.js`); a user not seen for
 *     `platform.runs.principalMaxAgeDays` waits for that sign-in.
 *   - The owner can see, run, pause, resume and delete the task, but not change
 *     what it does (`TASK_MANAGED`). An administrator's resume of the
 *     assignment never resumes a task its owner paused.
 *   - Tasks of an assignment do not count against the user's own task limit.
 *
 * @module services/scheduler/tasks/assignments
 */
import { randomUUID } from 'node:crypto';
import logger from '../../../utils/logger.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import { enhanceUserGroups } from '../../../utils/authorization.js';
import { isUserActive } from '../../../utils/userManager.js';
import runLog from '../../loop/RunLog.js';
import { laterDay, loadActivityDays } from '../../userActivity.js';
import { resolvePrincipal } from '../../loop/runIdentity.js';
import { describeSchedule } from '../schedule.js';
import { getScheduledTaskRepository, newTaskId } from './ScheduledTaskRepository.js';
import { findUserRecord, resolveOwnerPrincipal } from './ownerPrincipal.js';
import { checkTaskPrincipal } from './taskPolicy.js';
import { holdTask, newTaskDocument, reasonOf, resumeTask } from './taskModel.js';
import { announceTaskChanged } from './taskEvents.js';
import { getChatFileRepository } from '../../chatFiles/ChatFileRepository.js';
import { copyTaskFile, copyTaskFiles, taskFileScope } from '../../chatFiles/taskFiles.js';
import {
  adminDeleteTask,
  applyTaskEdit,
  assertAvailable,
  toPublicTask,
  validateTaskFields
} from './taskService.js';

const COMPONENT = 'ScheduleAssignments';

/** Most users one assignment can be given to. */
export const MAX_ASSIGNMENT_USERS = 500;

/** The fields of a task an assignment sets; everything else is the task's own state. */
export const ASSIGNMENT_FIELDS = Object.freeze([
  'name',
  'description',
  'instructions',
  'appId',
  'modelId',
  'variables',
  'enabledTools',
  'websearchEnabled',
  'integrationScopes',
  'projectIds',
  'memory',
  'retention',
  'notify',
  'schedule'
]);

/** Status reason of a task an administrator paused through its assignment. */
export const PAUSED_BY_ADMIN = 'PAUSED_BY_ADMIN';

const ASSIGNMENT_ID = /^sa-[0-9a-f-]{36}$/;
const USER_ID = /^[A-Za-z0-9_.@:|-]{1,200}$/;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const notFound = () => new ServiceError('ASSIGNMENT_NOT_FOUND', 'Assigned schedule not found');

/** A new assignment id: `sa-` plus a UUID. */
export function newAssignmentId() {
  return `sa-${randomUUID()}`;
}

/** Whether `id` has the shape of an assignment id. */
export function isAssignmentId(id) {
  return typeof id === 'string' && ASSIGNMENT_ID.test(id);
}

/** The administrator as a task records them: no email, no groups. */
export function actorOf(admin) {
  const id = String(admin?.id || 'admin');
  return {
    id,
    username: String(admin?.username || id),
    name: String(admin?.name || admin?.username || id)
  };
}

/**
 * The `userIds` of a request: a non-empty list of unique, well-formed ids.
 *
 * @param {unknown} value
 * @returns {string[]}
 * @throws {ServiceError} 400 `INVALID_BODY`
 */
export function parseUserIds(value) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ServiceError('INVALID_BODY', 'Pick at least one user');
  }
  const ids = [...new Set(value)];
  if (ids.length > MAX_ASSIGNMENT_USERS) {
    throw new ServiceError(
      'INVALID_BODY',
      `An assigned schedule can be given to at most ${MAX_ASSIGNMENT_USERS} users`
    );
  }
  for (const id of ids) {
    if (typeof id !== 'string' || !USER_ID.test(id) || DANGEROUS_KEYS.has(id)) {
      throw new ServiceError('INVALID_BODY', 'userIds must be a list of user ids');
    }
  }
  return ids;
}

/** `capturedAt` for a user of an identity provider: their last day of activity. */
function lastSeenAt(record, now, activeDay) {
  const day = laterDay(
    typeof record?.lastActiveDate === 'string' ? record.lastActiveDate : null,
    activeDay
  );
  if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) {
    const at = Date.parse(`${day}T00:00:00.000Z`);
    if (Number.isFinite(at)) return new Date(Math.min(at, now)).toISOString();
  }
  // Never seen: the snapshot is as old as it gets, and the task waits for a sign-in.
  return new Date(0).toISOString();
}

/**
 * The owner snapshot a task for `userId` starts with, built from the user's
 * record in `users.json` rather than from a request of theirs.
 *
 * A local account's groups are read from the record at every run anyway. A
 * user of an identity provider gets the groups assigned in iHub (which every
 * sign-in of theirs adds to the provider's, so this is never more than they
 * have) and `capturedAt` of their last day of activity, so the age rule of
 * `isOwnerSnapshotStale` treats the snapshot as what it is.
 *
 * @param {string} userId
 * @param {Object} options
 * @param {Object} options.platform
 * @param {string} options.identityMode
 * @param {number} options.now
 * @param {string} [options.activeDay] - Their day in `userActivity`, when it has one
 * @param {Function} [options.lookupUser]
 * @returns {{ok: true, owner: Object} | {ok: false, code: string, message: string}}
 */
export function targetOwnerSnapshot(
  userId,
  { platform, identityMode, now, activeDay, lookupUser = findUserRecord }
) {
  const lookup = lookupUser(userId, platform);
  if (lookup.error) {
    throw new ServiceError('STORAGE_UNAVAILABLE', 'The user list could not be read');
  }
  if (!lookup.found) {
    return { ok: false, code: 'USER_NOT_FOUND', message: 'The user does not exist' };
  }
  const record = lookup.record || {};
  if (!isUserActive(record)) {
    return { ok: false, code: 'USER_INACTIVE', message: 'The user account is deactivated' };
  }
  const methods =
    Array.isArray(record.authMethods) && record.authMethods.length > 0
      ? record.authMethods.map(String)
      : ['local'];
  const local = methods.includes('local');
  const authMode = local ? 'local' : methods[0];
  const internal = Array.isArray(record.internalGroups) ? record.internalGroups.map(String) : null;
  const groups = enhanceUserGroups(
    { id: userId, groups: internal ?? (local ? ['users'] : []) },
    platform.auth || {}
  ).groups;
  const provider =
    record.oidcData?.provider ||
    record.proxyData?.provider ||
    record.ldapData?.provider ||
    record.teamsData?.provider ||
    record.ntlmData?.provider ||
    null;
  return {
    ok: true,
    owner: {
      userId,
      username: String(record.username || userId),
      name: String(record.name || record.username || userId),
      email: record.email ? String(record.email) : null,
      groups,
      authMode,
      provider: provider ? String(provider) : null,
      identityMode,
      recorded: true,
      capturedAt: local ? new Date(now).toISOString() : lastSeenAt(record, now, activeDay)
    }
  };
}

/**
 * The principal a task for this owner snapshot runs as, and whether it may
 * have scheduled tasks.
 *
 * @param {Object} owner
 * @param {Object} options
 * @returns {{ok: true, user: Object} | {ok: false, code: string, message: string}}
 */
function principalOf(owner, { platform, lookupUser = findUserRecord }) {
  const resolved = resolveOwnerPrincipal({ owner }, { platform, lookupUser });
  if (!resolved.ok) return { ok: false, code: resolved.code, message: resolved.message };
  const check = checkTaskPrincipal(resolved.user);
  if (!check.ok) {
    return {
      ok: false,
      code: 'PERMISSION_DENIED',
      message: 'None of the user’s groups has the "Scheduled tasks" permission'
    };
  }
  return { ok: true, user: resolved.user };
}

/** The definition fields of a request body; anything else is ignored. */
function definitionOf(body) {
  const source = body && typeof body === 'object' ? body : {};
  const out = {};
  for (const key of ASSIGNMENT_FIELDS) {
    if (Object.hasOwn(source, key) && source[key] !== undefined) out[key] = source[key];
  }
  return out;
}

/** The definition fields of a stored task. */
function definitionOfTask(task) {
  const out = {};
  for (const key of ASSIGNMENT_FIELDS) out[key] = task[key] ?? null;
  return out;
}

/** A user-specific problem, in the shape `INVALID_TASK` lists. */
function userIssue(userId, code, message, field = 'userIds') {
  return { field, code, message, userId };
}

/**
 * Validate a definition for every user, as that user. Never throws for one
 * user: the problems of all users are collected.
 *
 * @returns {Promise<{plans: Object[], issues: Object[]}>}
 */
async function planFor(targets, body, { settings, language, timezone, now, platform, lookupUser }) {
  const plans = [];
  const issues = [];
  for (const target of targets) {
    const principal = principalOf(target.owner, { platform, lookupUser });
    if (!principal.ok) {
      issues.push(userIssue(target.userId, principal.code, principal.message));
      continue;
    }
    // A new user inherits the definition, but nobody checked its projects as them yet.
    const inherited = target.isNew ? target.previous : null;
    const definition = inherited ? { projectIds: inherited.projectIds, ...body } : body;
    const previous = inherited ? { ...inherited, projectIds: null } : target.previous || null;
    try {
      const fields = await validateTaskFields(definition, {
        user: principal.user,
        settings,
        previous,
        language,
        timezone,
        now
      });
      plans.push({ ...target, fields });
    } catch (error) {
      if (error?.code !== 'INVALID_TASK') throw error;
      for (const issue of error.details?.issues || []) {
        issues.push({ ...issue, userId: target.userId });
      }
    }
  }
  return { plans, issues };
}

/**
 * The users who may not open an iHub page a file was read from. An administrator
 * may read more pages than the users a task is set up for, and a copy of a page
 * must not reach someone the page itself is closed to.
 *
 * @param {Object[]} files - Descriptors of the files the users would get.
 * @param {Array<{userId: string, owner: Object}>} targets
 * @param {Object} options
 * @param {Object} options.platform
 * @param {Function} [options.lookupUser]
 * @returns {Promise<Object[]>} One issue per user.
 */
async function pageIssues(files, targets, { platform, lookupUser = findUserRecord }) {
  const pageIds = files
    .filter(file => file?.source?.kind === 'page')
    .map(file => file.source.ref?.pageId);
  if (pageIds.length === 0) return [];
  const { assertPageReadable } = await import('../../knowledge/ItemTextService.js');
  const issues = [];
  for (const { userId, owner } of targets) {
    const principal = principalOf(owner, { platform, lookupUser });
    // Who cannot run the task now (deactivated, no permission) is judged by the groups on record.
    const reader = principal.ok ? principal.user : { id: userId, groups: owner?.groups || [] };
    try {
      for (const pageId of pageIds) assertPageReadable(pageId, reader, {});
    } catch (error) {
      // A page that is gone is closed to nobody; the stored copy stays.
      if (error?.code !== 'SOURCE_FORBIDDEN') continue;
      issues.push(
        userIssue(userId, 'PAGE_NOT_ACCESSIBLE', 'The user may not open one of the iHub pages')
      );
    }
  }
  return issues;
}

function throwIssues(issues) {
  const first = issues[0];
  throw new ServiceError('INVALID_TASK', first.message, { details: { issues } });
}

async function identityOf(userId) {
  const mode = runLog.identityMode();
  const principal = await resolvePrincipal({ id: userId }, { mode });
  return { id: principal.id, mode: principal.mode || mode };
}

/** New-member targets: their owner snapshot from `users.json`. */
async function newTargets(userIds, { platform, now, lookupUser, previous = null }) {
  const targets = [];
  const issues = [];
  const activityDays = userIds.length > 0 ? await loadActivityDays() : new Map();
  for (const userId of userIds) {
    const identity = await identityOf(userId);
    const snapshot = targetOwnerSnapshot(userId, {
      platform,
      identityMode: identity.mode,
      now,
      activeDay: activityDays.get(userId),
      lookupUser
    });
    if (!snapshot.ok) {
      issues.push(userIssue(userId, snapshot.code, snapshot.message));
      continue;
    }
    targets.push({ userId, ownerId: identity.id, owner: snapshot.owner, previous, isNew: true });
  }
  return { targets, issues };
}

async function createMemberTask(target, { assignmentId, managed, settings, now }) {
  const repository = getScheduledTaskRepository();
  const task = newTaskDocument(target.fields, {
    id: newTaskId(),
    ownerId: target.ownerId,
    owner: target.owner,
    now,
    staggerMinutes: settings.staggerMinutes,
    createdVia: 'admin',
    extra: { managed: { ...managed, assignmentId } }
  });
  const stored = await repository.withOwnerLock(target.ownerId, () => repository.createTask(task));
  announceTaskChanged(stored.id);
  return stored;
}

/** Every task of an assignment, oldest member first. */
async function membersOf(assignmentId) {
  const members = [];
  for await (const task of getScheduledTaskRepository().scanTasks()) {
    if (task.managed?.assignmentId === assignmentId) members.push(task);
  }
  members.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return members;
}

/** The task of an assignment an administrator changed last: its definition. */
function latestOf(members) {
  return [...members].sort((a, b) =>
    String(b.managed?.updatedAt || '').localeCompare(String(a.managed?.updatedAt || ''))
  )[0];
}

/**
 * An assignment as the API returns it: the definition (from its most recently
 * changed task), who set it up, and one line per user with their task's state.
 *
 * @param {Object[]} members - Its tasks.
 * @param {Object} options
 * @returns {Object}
 */
export function toPublicAssignment(members, { language = 'en', settings } = {}) {
  const template = latestOf(members);
  const managed = template.managed || {};
  return {
    id: managed.assignmentId,
    ...definitionOfTask(template),
    scheduleDescription: describeSchedule(template.schedule, language),
    createdBy: managed.createdBy || null,
    createdAt: managed.createdAt || null,
    updatedBy: managed.updatedBy || null,
    updatedAt: managed.updatedAt || null,
    users: members.map(task => {
      const view = toPublicTask(task, { language, settings, admin: true });
      return {
        userId: task.owner?.userId || null,
        username: task.owner?.username || null,
        name: task.owner?.name || null,
        taskId: task.id,
        status: task.status,
        statusReason: task.statusReason || null,
        nextRunAt: task.nextRunAt || null,
        lastRun: view.lastRun || null
      };
    })
  };
}

/**
 * Every assignment, most recently changed first.
 *
 * @param {Object} [options]
 * @returns {Promise<Object[]>}
 */
export async function listAssignments({ language = 'en' } = {}) {
  const { settings } = assertAvailable();
  const groups = new Map();
  for await (const task of getScheduledTaskRepository().scanTasks()) {
    const id = task.managed?.assignmentId;
    if (!isAssignmentId(id)) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(task);
  }
  const out = [...groups.values()].map(members => {
    members.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    return toPublicAssignment(members, { language, settings });
  });
  out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return out;
}

/**
 * One assignment.
 *
 * @param {string} assignmentId
 * @param {Object} [options]
 * @returns {Promise<Object>}
 */
export async function getAssignment(assignmentId, { language = 'en' } = {}) {
  const { settings } = assertAvailable();
  if (!isAssignmentId(assignmentId)) throw notFound();
  const members = await membersOf(assignmentId);
  if (members.length === 0) throw notFound();
  return toPublicAssignment(members, { language, settings });
}

/**
 * Create an assignment: one task per user, all or none. Every user is checked
 * before any task is written; the problems of all users come back together.
 *
 * @param {Object} admin - The acting administrator (`req.user`).
 * @param {Object} input - Definition fields plus `userIds`.
 * @param {Object} [options]
 * @returns {Promise<Object>} The assignment.
 * @throws {ServiceError} 400 `INVALID_BODY` / `INVALID_TASK` (`details.issues`, each with `userId`)
 */
export async function createAssignment(
  admin,
  input,
  { language = 'en', timezone, now = Date.now(), lookupUser = findUserRecord } = {}
) {
  const { settings, platform } = assertAvailable();
  const userIds = parseUserIds(input?.userIds);
  const body = definitionOf(input);
  const { targets, issues: targetIssues } = await newTargets(userIds, {
    platform,
    now,
    lookupUser
  });
  const { plans, issues } = await planFor(targets, body, {
    settings,
    language,
    timezone,
    now,
    platform,
    lookupUser
  });
  const allIssues = [...targetIssues, ...issues];
  if (allIssues.length > 0) throwIssues(allIssues);

  const assignmentId = newAssignmentId();
  const at = new Date(now).toISOString();
  const actor = actorOf(admin);
  const managed = { createdBy: actor, createdAt: at, updatedBy: actor, updatedAt: at };
  const created = [];
  try {
    for (const plan of plans) {
      created.push(await createMemberTask(plan, { assignmentId, managed, settings, now }));
    }
  } catch (error) {
    // All or none: a copy that could not be written (storage, a lock) takes the
    // copies already written with it, so a retry does not give users two.
    await undoCreated(created);
    throw error;
  }
  logger.info('Assigned schedule created', {
    component: COMPONENT,
    assignmentId,
    users: created.length,
    appId: created[0]?.appId,
    scheduleType: created[0]?.schedule?.type
  });
  return toPublicAssignment(created, { language, settings });
}

/** Delete the tasks a failed create or update wrote; logs what it cannot delete. */
async function undoCreated(tasks) {
  for (const task of tasks) {
    try {
      await adminDeleteTask(task.id, { deleteChats: false });
    } catch (error) {
      logger.error('A task of a failed assigned schedule could not be removed again', {
        component: COMPONENT,
        taskId: task.id,
        error: error?.code || 'unknown'
      });
    }
  }
}

/**
 * Change an assignment. Fields left out keep their values. `userIds`, when
 * given, is the new set of users: a user added gets a task, a user left out
 * loses theirs (their past run chats stay in their history). Each user's task
 * keeps its own state — its runs, notes, files, and a pause its owner chose.
 *
 * @param {Object} admin
 * @param {string} assignmentId
 * @param {Object} input
 * @param {Object} [options]
 * @returns {Promise<{assignment: Object, added: number, removed: number, updated: number}>}
 */
export async function updateAssignment(
  admin,
  assignmentId,
  input,
  { language = 'en', timezone, now = Date.now(), lookupUser = findUserRecord } = {}
) {
  const { settings, platform } = assertAvailable();
  if (!isAssignmentId(assignmentId)) throw notFound();
  const members = await membersOf(assignmentId);
  if (members.length === 0) throw notFound();
  const userIds =
    input && Object.hasOwn(input, 'userIds')
      ? parseUserIds(input.userIds)
      : members.map(task => task.owner?.userId);
  const body = definitionOf(input);
  const templateTask = latestOf(members);

  const byUser = new Map(members.map(task => [String(task.owner?.userId), task]));
  const keep = members.filter(task => userIds.includes(String(task.owner?.userId)));
  const remove = members.filter(task => !userIds.includes(String(task.owner?.userId)));
  const addIds = userIds.filter(id => !byUser.has(id));

  // A kept user is checked with the groups their task runs with now (which
  // their own sign-ins keep current), and keeps their owner snapshot.
  const kept = keep.map(task => ({
    userId: String(task.owner?.userId),
    ownerId: task.ownerId,
    owner: task.owner,
    previous: task,
    task
  }));
  const added = await newTargets(addIds, {
    platform,
    now,
    lookupUser,
    previous: definitionOfTask(templateTask)
  });
  const { plans, issues } = await planFor([...kept, ...added.targets], body, {
    settings,
    language,
    timezone,
    now,
    platform,
    lookupUser
  });
  // A user added later gets the files the others have.
  const filesFrom = keep[0] || templateTask;
  const files = getChatFileRepository();
  const closedPages =
    added.targets.length > 0 && files?.isAvailable?.()
      ? await pageIssues(await files.list(taskFileScope(filesFrom.id)), added.targets, {
          platform,
          lookupUser
        })
      : [];
  const allIssues = [...added.issues, ...issues, ...closedPages];
  if (allIssues.length > 0) throwIssues(allIssues);
  if (plans.length === 0) {
    throw new ServiceError('INVALID_BODY', 'Pick at least one user');
  }

  const actor = actorOf(admin);
  const at = new Date(now).toISOString();
  const createdBase = {
    createdBy: templateTask.managed?.createdBy || actor,
    createdAt: templateTask.managed?.createdAt || at
  };
  const repository = getScheduledTaskRepository();
  const results = [];
  let updated = 0;
  let created = 0;
  for (const plan of plans) {
    if (plan.isNew) {
      const task = await createMemberTask(plan, {
        assignmentId,
        managed: { ...createdBase, updatedBy: actor, updatedAt: at },
        settings,
        now
      });
      await copyTaskFiles(filesFrom.id, task.id, { ownerId: task.ownerId, keepIds: true });
      results.push(task);
      created += 1;
      continue;
    }
    const { task, changed } = await repository.mutateTask(plan.task.id, stored => {
      if (stored.managed?.assignmentId !== assignmentId) return null;
      applyTaskEdit(stored, plan.fields, { now, settings });
      stored.managed = { ...stored.managed, updatedBy: actor, updatedAt: at };
      return stored;
    });
    if (task && changed) {
      announceTaskChanged(task.id);
      results.push(task);
      updated += 1;
    }
  }
  for (const task of remove) {
    await adminDeleteTask(task.id, { deleteChats: false });
  }
  logger.info('Assigned schedule changed', {
    component: COMPONENT,
    assignmentId,
    updated,
    added: created,
    removed: remove.length
  });
  results.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return {
    assignment: toPublicAssignment(results, { language, settings }),
    added: created,
    removed: remove.length,
    updated
  };
}

/**
 * Pause every active task of an assignment, or resume the ones an
 * administrator paused. A task its owner paused, or one the platform held
 * (failures, a lost permission), is left as it is.
 *
 * @param {Object} admin
 * @param {string} assignmentId
 * @param {'paused'|'active'} status
 * @param {Object} [options]
 * @returns {Promise<{assignment: Object, changed: number}>}
 */
export async function setAssignmentStatus(
  admin,
  assignmentId,
  status,
  { language = 'en', now = Date.now() } = {}
) {
  const { settings } = assertAvailable();
  if (!isAssignmentId(assignmentId)) throw notFound();
  const members = await membersOf(assignmentId);
  if (members.length === 0) throw notFound();
  const actor = actorOf(admin);
  const repository = getScheduledTaskRepository();
  const results = [];
  let changed = 0;
  for (const member of members) {
    const { task, changed: didChange } = await repository.mutateTask(member.id, stored => {
      if (stored.managed?.assignmentId !== assignmentId) return null;
      if (status === 'paused') {
        if (stored.status !== 'active') return null;
        holdTask(
          stored,
          'paused',
          reasonOf(PAUSED_BY_ADMIN, `Paused by an administrator (${actor.name})`, now)
        );
        return stored;
      }
      if (stored.status !== 'paused' || stored.statusReason?.code !== PAUSED_BY_ADMIN) return null;
      return resumeTask(stored, { now, staggerMinutes: settings.staggerMinutes });
    });
    if (didChange) {
      changed += 1;
      announceTaskChanged(member.id);
    }
    results.push(task || member);
  }
  return { assignment: toPublicAssignment(results, { language, settings }), changed };
}

/**
 * Delete an assignment: every user's task goes, with its notes and files. The
 * run chats stay in the users' history unless `deleteChats`.
 *
 * @param {string} assignmentId
 * @param {Object} [options]
 * @param {boolean} [options.deleteChats=false]
 * @returns {Promise<{deleted: number, chatsDeleted: number, name: string}>}
 */
export async function deleteAssignment(assignmentId, { deleteChats = false } = {}) {
  assertAvailable();
  if (!isAssignmentId(assignmentId)) throw notFound();
  const members = await membersOf(assignmentId);
  if (members.length === 0) throw notFound();
  let chatsDeleted = 0;
  for (const task of members) {
    const result = await adminDeleteTask(task.id, { deleteChats });
    chatsDeleted += result.chatsDeleted || 0;
  }
  return { deleted: members.length, chatsDeleted, name: members[0].name };
}

// ── files ────────────────────────────────────────────────────────────────────
// The tasks of an assignment hold the same files under the same ids: a file is
// stored in the oldest user's task and copied to every other one.

/**
 * The tasks of an assignment, oldest first, for its files.
 *
 * @param {string} assignmentId
 * @returns {Promise<Object[]>}
 * @throws {ServiceError} 404 `ASSIGNMENT_NOT_FOUND`
 */
export async function assignmentTasks(assignmentId) {
  assertAvailable();
  if (!isAssignmentId(assignmentId)) throw notFound();
  const members = await membersOf(assignmentId);
  if (members.length === 0) throw notFound();
  return members;
}

/**
 * Give a file stored in the first task of an assignment to every other task,
 * under the same id. All or none: when one copy fails (a user's quota), or the
 * file is an iHub page one of the users may not open, the file is removed from
 * every task again and the error is thrown.
 *
 * @param {Object[]} members - From {@link assignmentTasks}; the file is in the first.
 * @param {string} fileId
 * @param {Object} [options]
 * @param {Object} [options.repository] - The chat-file store.
 * @param {Function} [options.lookupUser]
 * @returns {Promise<number>} The tasks that hold the file.
 * @throws {ServiceError} 403 `PAGE_NOT_ACCESSIBLE` (`details.issues`, each with `userId`)
 */
export async function shareAssignmentFile(
  members,
  fileId,
  { repository = null, lookupUser = findUserRecord } = {}
) {
  const repo = repository || getChatFileRepository();
  const [first, ...rest] = members;
  const done = [first];
  try {
    const { platform } = assertAvailable();
    const file = await repo.getDescriptor(taskFileScope(first.id), fileId);
    const issues = await pageIssues(
      [file],
      members.map(task => ({ userId: task.owner?.userId, owner: task.owner })),
      { platform, lookupUser }
    );
    if (issues.length > 0) {
      throw new ServiceError('PAGE_NOT_ACCESSIBLE', 'Not every user may open this iHub page', {
        details: { issues }
      });
    }
    for (const task of rest) {
      const copy = await copyTaskFile(first.id, task.id, fileId, {
        ownerId: task.ownerId,
        repository: repo
      });
      if (copy) done.push(task);
    }
  } catch (error) {
    for (const task of done) {
      await repo.delete(taskFileScope(task.id), fileId).catch(() => false);
    }
    throw error;
  }
  return done.length;
}

/**
 * Remove a file from every task of an assignment.
 *
 * @param {Object[]} members
 * @param {string} fileId
 * @param {Object} [options]
 * @param {Object} [options.repository]
 * @returns {Promise<number>} The tasks it was removed from.
 */
export async function deleteAssignmentFile(members, fileId, { repository = null } = {}) {
  const repo = repository || getChatFileRepository();
  let removed = 0;
  for (const task of members) {
    if (await repo.delete(taskFileScope(task.id), fileId)) removed += 1;
  }
  return removed;
}
