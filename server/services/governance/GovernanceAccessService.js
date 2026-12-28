// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the Governance page does with accesses (`docs/governance.md`): a member opens one to a
 * person with a reason, lists the chats it covers, and ends it. Every member sees and can end
 * every access; only the one who opened it reads through it.
 *
 * @module services/governance/GovernanceAccessService
 */
import configCache from '../../configCache.js';
import { getStorage, isStorageReady, readFacet } from '../../storage/bootstrap.js';
import { recordGovernanceAccess } from '../../telemetry/metrics.js';
import { localUsersFile } from '../../utils/contentsPath.js';
import logger from '../../utils/logger.js';
import { pageOfList } from '../../utils/pagination.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { loadUsersFresh } from '../../utils/userManager.js';
import { logAudit, logAuditDurably } from '../AuditLogService.js';
import { isDelegateChat } from '../chat/chatKinds.js';
import { isInPeriod, periodFrom, periodText } from '../chat/chatPeriod.js';
import { chatsOfOwners, pseudonymOf } from '../chatExport/chatSelection.js';
import { governanceAccesses, isOpen, newAccessId } from './governanceAccess.js';

const COMPONENT = 'GovernanceAccess';
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const DEFAULT_DAYS = 7;
const MAX_DAYS = 30;
const MIN_REASON = 5;
const MAX_REASON = 500;

const nameOf = (id, user) => user?.name || user?.username || id;

function reasonFrom(value) {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (reason.length < MIN_REASON || reason.length > MAX_REASON) {
    throw new ServiceError(
      'BAD_REQUEST',
      `reason must have ${MIN_REASON} to ${MAX_REASON} characters`
    );
  }
  return reason;
}

function daysFrom(value = DEFAULT_DAYS) {
  if (!Number.isInteger(value) || value < 1 || value > MAX_DAYS) {
    throw new ServiceError('BAD_REQUEST', `days must be a whole number from 1 to ${MAX_DAYS}`);
  }
  return value;
}

const viewOf = (access, user) => ({
  id: access.id,
  person: { id: access.userId, name: access.personName },
  reason: access.reason,
  from: access.from,
  to: access.to,
  openedBy: { id: access.memberId, name: access.memberName },
  isOwn: access.memberId === String(user.id),
  createdAt: access.createdAt,
  expiresAt: access.expiresAt
});

/** What a chat is besides a conversation of its owner. */
function kindOf(chat) {
  if (isDelegateChat(chat)) return 'subAgent';
  return chat.temporary === true ? 'temporary' : 'chat';
}

/** A chat as the list shows it. */
function chatViewOf(chat) {
  const app = (configCache.getApps?.(true)?.data || []).find(({ id }) => id === chat.appId);
  return {
    id: chat.id,
    title: chat.title || null,
    kind: kindOf(chat),
    app: chat.appId ? { id: chat.appId, name: app?.name ?? null } : null,
    messageCount: chat.messageCount || 0,
    createdAt: chat.createdAt ?? null,
    lastMessageAt: chat.lastMessageAt ?? chat.createdAt ?? null
  };
}

function assertStorage() {
  if (!governanceAccesses.isAvailable()) {
    throw new ServiceError('SERVICE_UNAVAILABLE', 'No storage is available');
  }
}

/** @throws {ServiceError} `GOVERNANCE_ACCESS_NOT_FOUND` also for one that is over */
async function openAccess(id) {
  assertStorage();
  const access = await governanceAccesses.get(id);
  if (!access || !isOpen(access)) {
    throw new ServiceError('GOVERNANCE_ACCESS_NOT_FOUND', 'There is no such open access');
  }
  return access;
}

/** The open accesses of all members, the newest first. */
export async function listAccesses(user) {
  assertStorage();
  const accesses = await governanceAccesses.list();
  return accesses.filter(access => isOpen(access)).map(access => viewOf(access, user));
}

/**
 * Open an access. It counts only once who opened it, and why, is in the audit log.
 *
 * @param {import('express').Request} req - Of the member
 * @param {{userId: string, reason: string, from?: string, to?: string, days?: number}} what
 * @returns {Promise<Object>} The access
 */
export async function createAccess(req, { userId, reason: givenReason, from, to, days } = {}) {
  assertStorage();
  const { user } = req;
  const reason = reasonFrom(givenReason);
  const period = periodFrom({ from, to });
  const duration = daysFrom(days);
  const { users = {} } = await loadUsersFresh(localUsersFile(configCache.getPlatform()?.localAuth));
  if (typeof userId !== 'string' || !Object.hasOwn(users, userId)) {
    throw new ServiceError('NOT_FOUND', 'There is no such user');
  }
  const memberId = String(user.id);
  const id = newAccessId();
  const expiresAt = new Date(Date.now() + duration * DAY_MS).toISOString();
  const whose = `the chats of ${users[userId].username || userId}`;
  try {
    await logAuditDurably({
      req,
      action: 'create',
      resource: 'chatAccess',
      resourceId: id,
      summary: ['Opened an access to', whose, periodText(period)].filter(Boolean).join(' '),
      details: { userId, reason, ...period, expiresAt }
    });
  } catch (error) {
    logger.error('No access is opened: it could not be written to the audit log', {
      component: COMPONENT,
      error: error?.code || error?.name
    });
    throw new ServiceError('SERVICE_UNAVAILABLE', 'The access could not be recorded');
  }
  const access = await governanceAccesses.create(memberId, {
    id,
    memberName: nameOf(memberId, users[memberId] || user),
    userId,
    personName: nameOf(userId, users[userId]),
    // Chats can be filed under the id and, after a change of the setting, under the pseudonym.
    ownerIds: [userId, await pseudonymOf(userId)],
    reason,
    ...period,
    expiresAt
  });
  recordGovernanceAccess('opened');
  return viewOf(access, user);
}

/** End an access. Every member may: one nobody expected can be ended. */
export async function endAccess(req, id) {
  const access = await openAccess(id);
  await governanceAccesses.remove(id);
  logAudit({
    req,
    action: 'delete',
    resource: 'chatAccess',
    resourceId: id,
    summary: `Ended an access to chats that ${access.memberName} opened`
  });
  recordGovernanceAccess('ended');
}

/**
 * The chats an access covers, the latest first, for the member who opened it.
 *
 * @returns {Promise<{items: Object[], nextCursor: string|null}>}
 */
export async function chatsOfAccess(user, id, page) {
  const access = await openAccess(id);
  if (access.memberId !== String(user.id)) {
    throw new ServiceError(
      'GOVERNANCE_ACCESS_NOT_YOURS',
      'Only the person who opened this access can read through it'
    );
  }
  const chats = [];
  const documents = readFacet(getStorage(), 'documents');
  for await (const chat of chatsOfOwners(documents, access.ownerIds)) {
    if (isInPeriod(chat, access)) chats.push(chatViewOf(chat));
  }
  chats.sort(
    (a, b) =>
      String(b.lastMessageAt).localeCompare(String(a.lastMessageAt)) || (a.id < b.id ? -1 : 1)
  );
  return pageOfList(chats, page);
}

/** End what somebody opened who is no member any more: joining again must not bring it back. */
export async function endAccessesOfMember(memberId) {
  if (!governanceAccesses.isAvailable()) return;
  for (const { id } of await governanceAccesses.list(memberId)) await governanceAccesses.remove(id);
}

/**
 * Remove the accesses that are over.
 *
 * @returns {Promise<number>} How many
 */
export async function sweepAccesses(now = Date.now()) {
  if (!governanceAccesses.isAvailable()) return 0;
  const over = (await governanceAccesses.list()).filter(access => !isOpen(access, now));
  for (const { id } of over) {
    await governanceAccesses.remove(id);
    recordGovernanceAccess('expired');
  }
  return over.length;
}

let timer = null;

/** Look every hour, and once shortly after the start. */
export function startGovernanceAccessSweep() {
  if (timer) return;
  const tick = () => {
    if (!isStorageReady()) return;
    sweepAccesses().catch(error =>
      logger.error('The removal of ended accesses to chats failed', {
        component: COMPONENT,
        error: error.message
      })
    );
  };
  timer = setInterval(tick, HOUR_MS);
  timer.unref?.();
  setTimeout(tick, 10_000).unref?.();
}
