// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Exports of chats (`docs/chat-export.md`), in two services that do not see each other's:
 *
 * - For members of Governance: of one person, or of everybody. The routes check the right;
 *   every member sees every export, and only the one who started it downloads the files.
 * - For everybody: of the chats of their own, while **Admin → Governance** allows it. Nobody
 *   else sees them, and there is one at most: a new one replaces it.
 *
 * @module services/chatExport/ChatExportService
 */
import { randomInt, randomUUID } from 'node:crypto';
import configCache from '../../configCache.js';
import { isActiveChatExport } from '../../../shared/chatExport.js';
import { isGovernanceMember } from '../../../shared/governance.js';
import { isStorageReady } from '../../storage/bootstrap.js';
import { recordChatExportDownload } from '../../telemetry/metrics.js';
import { localUsersFile } from '../../utils/contentsPath.js';
import logger from '../../utils/logger.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { loadUsersFresh } from '../../utils/userManager.js';
import { logAudit } from '../AuditLogService.js';
import tokenStorageService from '../TokenStorageService.js';
import { isOwnChatExportAllowed } from '../chat/chatPersistence.js';
import { periodFrom, periodText } from '../chat/chatPeriod.js';
import { notifyChatExportStarted } from '../notifications/producers.js';
import { personPrincipalRefOf } from '../run/jobs/JobStore.js';
import { getChatExportRepository } from './ChatExportRepository.js';
import {
  CHAT_EXPORT_JOB_KIND,
  CHAT_EXPORT_POOL,
  CHAT_EXPORT_SILENT_MS,
  CHAT_EXPORT_SOURCE
} from './chatExportSettings.js';

const COMPONENT = 'ChatExport';
const HOUR_MS = 60 * 60 * 1000;

/** Letters and digits nobody confuses when they type them from a note. */
const READABLE_CHARACTERS = 'abcdefghjkmnpqrstuvwxyz23456789';
const PASSWORD_GROUPS = 6;
const PASSWORD_GROUP_LENGTH = 4;

/** Six groups of four characters: about 118 bits. */
function newPassword() {
  const group = () =>
    Array.from(
      { length: PASSWORD_GROUP_LENGTH },
      () => READABLE_CHARACTERS[randomInt(READABLE_CHARACTERS.length)]
    ).join('');
  return Array.from({ length: PASSWORD_GROUPS }, group).join('-');
}

const nameOf = (id, user) => user?.name || user?.username || id;

/** An export as the API shows it: never the password, never how its files are stored. */
function viewOf(record, user) {
  return {
    id: record.id,
    scope: record.scope,
    person: record.scope === 'all' ? null : { id: record.userId, name: record.personName },
    from: record.from,
    to: record.to,
    status: record.status,
    error: record.error,
    progress: record.progress,
    counts: record.counts,
    files: record.status === 'done' ? record.parts.map(({ bytes }) => ({ bytes })) : [],
    startedBy: { id: record.ownerId, name: record.ownerName },
    isOwn: record.ownerId === String(user.id),
    createdAt: record.createdAt,
    finishedAt: record.finishedAt,
    expiresAt: record.expiresAt
  };
}

const isExpired = ({ expiresAt }, now = Date.now()) =>
  Boolean(expiresAt) && Date.parse(expiresAt) <= now;

export class ChatExportService {
  /**
   * @param {{ isOwn?: boolean, repository?: Object, executor?: Object }} [options] - `isOwn`: for
   *   the exports people make of the chats of their own. The rest is for tests.
   */
  constructor({ isOwn = false, repository, executor } = {}) {
    this.isOwn = isOwn;
    this.deps = { repository, executor };
  }

  /** Whether this service shows the export to the user. */
  _shows(record, user) {
    if (isExpired(record)) return false;
    if (!this.isOwn) return record.scope !== 'own';
    return record.scope === 'own' && record.ownerId === String(user.id);
  }

  /** Whether people may export the chats of their own; members of Governance always may export. */
  _requireAllowed() {
    if (this.isOwn && !isOwnChatExportAllowed(configCache.getPlatform())) {
      throw new ServiceError(
        'CHAT_EXPORT_NOT_ALLOWED',
        'Exports of your own chats are switched off'
      );
    }
  }

  get repository() {
    const repository = this.deps.repository || getChatExportRepository();
    if (!repository.isAvailable()) {
      throw new ServiceError('SERVICE_UNAVAILABLE', 'No storage is available');
    }
    return repository;
  }

  async _executor() {
    return this.deps.executor || (await import('../run/jobs/RunExecutor.js')).getRunExecutor();
  }

  async _record(id, user) {
    const record = await this.repository.get(id);
    if (!record || !this._shows(record, user)) {
      throw new ServiceError('CHAT_EXPORT_NOT_FOUND', 'There is no such export');
    }
    return record;
  }

  async list(user) {
    const records = await this.repository.list(this.isOwn ? String(user.id) : undefined);
    return records.filter(record => this._shows(record, user)).map(record => viewOf(record, user));
  }

  async get(user, id) {
    return viewOf(await this._record(id, user), user);
  }

  /**
   * Start an export.
   *
   * @param {import('express').Request} req - Of the person who starts it
   * @param {{ userId?: string, from?: string, to?: string }} what - `userId` is for members of
   *   Governance only; without it, their export holds the chats of everybody
   * @returns {Promise<Object>} The export and, only here, its `password`. An export of the own
   *   chats has none: every ZIP program opens it.
   */
  async start(req, { userId, from, to } = {}) {
    this._requireAllowed();
    const { user } = req;
    const ownerId = String(user.id);
    const period = periodFrom({ from, to });
    const { users = {} } = await loadUsersFresh(
      localUsersFile(configCache.getPlatform()?.localAuth)
    );
    // Only a request of a member that names nobody means everybody: a wrong value must not.
    const isForPerson = !this.isOwn && userId !== undefined;
    if (isForPerson && (typeof userId !== 'string' || !Object.hasOwn(users, userId))) {
      throw new ServiceError('NOT_FOUND', 'There is no such user');
    }

    const ownerName = nameOf(ownerId, users[ownerId] || user);
    const what = this.isOwn
      ? { scope: 'own', userId: ownerId, personName: ownerName }
      : isForPerson
        ? { scope: 'person', userId, personName: nameOf(userId, users[userId]) }
        : { scope: 'all' };
    const password = this.isOwn ? null : newPassword();
    let earlier = [];
    const record = await this.repository.withOwner(ownerId, async () => {
      earlier = (await this.repository.list(ownerId)).filter(
        other => (other.scope === 'own') === this.isOwn
      );
      if (earlier.some(({ status }) => isActiveChatExport(status))) {
        throw new ServiceError('CHAT_EXPORT_RUNNING', 'Your earlier export is not finished yet');
      }
      return this.repository.create(ownerId, {
        ownerName,
        ...what,
        ...period,
        status: 'queued',
        error: null,
        jobRunId: `chat-export-${randomUUID()}`,
        // The job needs it, also after a restart. It is removed when the export ended.
        password: password && tokenStorageService.encryptString(password),
        progress: null,
        counts: null,
        lastChatId: null,
        parts: [],
        finishedAt: null,
        expiresAt: null
      });
    });
    try {
      await (
        await this._executor()
      ).submit({
        runId: record.jobRunId,
        kind: CHAT_EXPORT_JOB_KIND,
        origin: 'person',
        recipe: { source: CHAT_EXPORT_SOURCE, exportId: record.id },
        principalRef: personPrincipalRefOf(user),
        principal: user,
        pool: CHAT_EXPORT_POOL,
        resumable: true
      });
    } catch (error) {
      await this.repository.remove(record.id);
      throw error;
    }

    if (this.isOwn) for (const { id } of earlier) await this.repository.remove(id);

    const days = periodText(period);
    const whose = {
      own: () => 'the chats of their own',
      person: () => `the chats of ${users[userId].username || userId}`,
      all: () => 'all chats'
    }[what.scope]();
    logAudit({
      req,
      action: 'create',
      resource: 'chatExport',
      resourceId: record.id,
      summary: ['Started an export of', whose, days].filter(Boolean).join(' '),
      details: { scope: record.scope, ...(isForPerson ? { userId } : {}), ...period }
    });
    if (what.scope === 'all') {
      const recipients = Object.keys(users).filter(
        id => id !== ownerId && isGovernanceMember(users[id]) && users[id].active !== false
      );
      void notifyChatExportStarted({ record, recipients });
    }
    return { ...viewOf(record, user), ...(password ? { password } : {}) };
  }

  /**
   * One file of an export, for the person who started it.
   *
   * @param {import('express').Request} req
   * @param {string} id
   * @param {number} number - From 1
   * @returns {Promise<{ name: string, bytes: number, content: AsyncIterable<Buffer> }>}
   */
  async download(req, id, number) {
    this._requireAllowed();
    const record = await this._record(id, req.user);
    if (record.ownerId !== String(req.user.id)) {
      throw new ServiceError(
        'CHAT_EXPORT_NOT_YOURS',
        'Only the person who started this export can download it'
      );
    }
    const part = record.status === 'done' ? record.parts[number - 1] : null;
    if (!part) throw new ServiceError('CHAT_EXPORT_NOT_FOUND', 'There is no such file');
    const total = record.parts.length;
    logAudit({
      req,
      action: 'export',
      resource: 'chatExport',
      resourceId: id,
      summary: `Downloaded file ${number} of ${total} of an export of chats`
    });
    recordChatExportDownload(record.scope);
    const day = record.createdAt.slice(0, 10);
    return {
      name: `ihub-chats-${day}-${String(number).padStart(2, '0')}-of-${String(total).padStart(2, '0')}.zip`,
      bytes: part.bytes,
      content: this.repository.readPart(id, part)
    };
  }

  /**
   * Stop an export and delete it with its files. Every member may, also one of another member:
   * an export nobody expected can be stopped.
   */
  async remove(req, id) {
    const record = await this._record(id, req.user);
    await this.repository.remove(id);
    if (isActiveChatExport(record.status)) {
      await (await this._executor()).cancel(record.jobRunId, { by: 'owner' });
    }
    logAudit({
      req,
      action: 'delete',
      resource: 'chatExport',
      resourceId: id,
      summary: isActiveChatExport(record.status)
        ? `Stopped an export of chats that ${record.ownerName} started`
        : `Deleted an export of chats that ${record.ownerName} started`
    });
  }
}

/** The exports people make of the chats of their own. */
export const ownChatExports = new ChatExportService({ isOwn: true });

/** The exports of the members of Governance. */
const service = new ChatExportService();
export default service;

/**
 * Remove the exports whose time is over.
 *
 * @returns {Promise<number>} How many
 */
export async function sweepChatExports({
  repository = getChatExportRepository(),
  now = Date.now()
} = {}) {
  if (!repository.isAvailable()) return 0;
  const over = (await repository.list()).filter(
    record => isExpired(record, now) || now - Date.parse(record.updatedAt) > CHAT_EXPORT_SILENT_MS
  );
  for (const { id } of over) await repository.remove(id);
  await repository.removeOrphans();
  if (over.length) {
    logger.info('Removed exports of chats whose time is over', {
      component: COMPONENT,
      deleted: over.length
    });
  }
  return over.length;
}

let timer = null;

/** Look every hour, and once shortly after the start. */
export function startChatExportSweep() {
  if (timer) return;
  const tick = () => {
    if (!isStorageReady()) return;
    sweepChatExports().catch(error =>
      logger.error('The sweep of old exports of chats failed', {
        component: COMPONENT,
        error: error.message
      })
    );
  };
  timer = setInterval(tick, HOUR_MS);
  timer.unref?.();
  setTimeout(tick, 10_000).unref?.();
}
