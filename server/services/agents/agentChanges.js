// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The change record of agents: one entry per tool call of an agent's run that
 * may have changed something (side effect `write`, `destructive` or
 * `unknown`). It says which agent, for whom, where, what kind of action, who
 * allowed it and what came of it, and never what was sent or returned: no
 * arguments, results, titles of documents or file names.
 *
 * The record outlives the chat, the run and the agent. Entries go after
 * `agents.changeRetentionDays` (365 by default, 0 keeps them).
 *
 * ## Where it is
 *
 * `contents/data/agent-changes/<agentId>/YYYY-MM-DD.jsonl`, one JSON object
 * per line, as the audit log keeps its entries. One directory per agent, so
 * reading one agent never reads another's; one file per day, so the retention
 * deletes whole files. A line is appended at once, not buffered: a server that
 * stops right after a change still has its entry, and every process reads it.
 *
 * ## The person
 *
 * An entry names the person a run acted for by a random reference. The
 * document `agent-change-people/<reference>` says whose it is and is filed
 * under that person. Deleting the person deletes the document, so the entries
 * stay and name nobody, without a rewrite of files other processes append to.
 *
 * Written through `services/run/runAudit.js` (`auditAgentToolCall`) only.
 *
 * @module services/agents/agentChanges
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import { getContentsPath, localUsersFile } from '../../utils/contentsPath.js';
import { loadUsers } from '../../utils/userManager.js';
import { isAgentId } from '../../../shared/agentDefinition.js';
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { recordAgentChangesCleanup, recordRetentionDeleted } from '../../telemetry/metrics.js';
import { withSpan } from '../../telemetry/spans.js';
import { currentAgentSettings } from './agentSettings.js';

const COMPONENT = 'AgentChanges';
const CHANGES_DIR = 'data/agent-changes';
const PEOPLE_NS = RUNTIME_NAMESPACES.agentChangePeople;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

/** What came of a call. `held`: a person was asked first, and the call did not run. */
export const CHANGE_RESULTS = Object.freeze(['succeeded', 'failed', 'held', 'refused', 'unknown']);

/**
 * Who allowed a call that ran: a person approved it (`approved`), an admin's
 * rule did (`rule`), someone switched asking off beforehand
 * (`without_asking`), or the action asks nobody (`not_needed`).
 */
export const CHANGE_ALLOWED_BY = Object.freeze([
  'approved',
  'rule',
  'without_asking',
  'not_needed'
]);

/** The references this process looked up, by person; bounded. */
const refsByPerson = new Map();
const MAX_REFS = 5000;

function people() {
  return readFacet(getStorage(), 'documents');
}

/**
 * The reference of a person in the change record; made on their first change.
 * Two processes may each make one, which does no harm: both name the person.
 *
 * @param {string} personId
 * @returns {Promise<string|null>} null when it could not be stored: an entry
 *   then names nobody rather than an id nothing would remove
 */
async function personRefOf(personId) {
  const id = String(personId || '');
  if (!id) return null;
  const documents = people();
  if (!documents) return null;
  const known = refsByPerson.get(id);
  // Another process may have made the record forget the person meanwhile.
  if (known && (await documents.get(PEOPLE_NS, known))) return known;
  const { items } = await documents.list(PEOPLE_NS, {
    ownerId: id,
    includeData: false,
    limit: 1
  });
  let ref = items[0]?.key;
  if (!ref) {
    ref = `person-${randomUUID()}`;
    await documents.put(PEOPLE_NS, ref, { userId: id }, { ownerId: id });
  }
  if (refsByPerson.size >= MAX_REFS) refsByPerson.delete(refsByPerson.keys().next().value);
  refsByPerson.set(id, ref);
  return ref;
}

/**
 * Append one entry.
 *
 * @param {Object} change
 * @param {string} change.agentId
 * @param {string|number|null} [change.agentVersion]
 * @param {string|null} [change.agentName] - The agent's name now; kept, as the agent may go
 * @param {'person'|'agent'} change.actsAs
 * @param {string|null} [change.personId] - Whom the run acts for, when it acts as a person
 * @param {{id: string, name: string}|null} [change.integration]
 * @param {{id: string, name: string}} change.tool
 * @param {'write'|'destructive'|'unknown'} change.sideEffect
 * @param {string|null} [change.allowedBy] - One of {@link CHANGE_ALLOWED_BY}; null for a call that did not run
 * @param {string} change.result - One of {@link CHANGE_RESULTS}
 * @param {string|null} [change.runId]
 * @param {string|null} [change.parentRunId]
 * @param {string|null} [change.origin] - What started the run
 * @param {string} [change.at] - When the call ended (ISO time); default now
 * @returns {Promise<Object>} the entry as stored
 */
export async function appendAgentChange({
  agentId,
  agentVersion = null,
  agentName = null,
  actsAs,
  personId = null,
  integration = null,
  tool,
  sideEffect,
  allowedBy = null,
  result,
  runId = null,
  parentRunId = null,
  origin = null,
  at = new Date().toISOString()
}) {
  if (!isAgentId(agentId)) throw new TypeError('An agent change needs an agent id');
  const person = actsAs === 'person' ? await personRefOf(personId) : null;
  const entry = {
    id: randomUUID(),
    ts: at,
    agentId,
    agentVersion,
    agentName,
    actsAs: { kind: actsAs, ...(person ? { person } : {}) },
    integration,
    tool,
    sideEffect,
    allowedBy: CHANGE_ALLOWED_BY.includes(allowedBy) ? allowedBy : null,
    result: CHANGE_RESULTS.includes(result) ? result : 'unknown',
    runId,
    parentRunId,
    origin
  };
  const dir = getContentsPath(CHANGES_DIR, agentId);
  await fs.mkdir(dir, { recursive: true });
  // The leading line break keeps this entry whole behind a line that a
  // process killed while writing left without its end.
  await fs.appendFile(path.join(dir, `${at.slice(0, 10)}.jsonl`), `\n${JSON.stringify(entry)}\n`);
  return entry;
}

/** The day files of an agent, newest first, within `from` and `to` (ISO times, inclusive). */
async function dayFilesOf(agentId, { from, to } = {}) {
  let names;
  try {
    names = await fs.readdir(getContentsPath(CHANGES_DIR, agentId));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return names
    .filter(name => {
      const day = DAY_FILE.exec(name)?.[1];
      return day && (!from || day >= from.slice(0, 10)) && (!to || day <= to.slice(0, 10));
    })
    .sort()
    .reverse();
}

/** The entries of one day, newest first. */
async function entriesOfDay(agentId, file) {
  let body;
  try {
    body = await fs.readFile(getContentsPath(CHANGES_DIR, agentId, file), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const entries = [];
  for (const line of body.split('\n')) {
    if (!line) continue;
    try {
      const entry = JSON.parse(line);
      if (entry?.id && entry.ts) entries.push(entry);
    } catch {
      // The torn line of a process that was killed while it wrote.
    }
  }
  return entries.sort(newestFirst);
}

function newestFirst(a, b) {
  if (a.ts !== b.ts) return a.ts < b.ts ? 1 : -1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

/**
 * Whether an agent has a change record: true also for a deleted agent.
 *
 * @param {string} agentId
 * @returns {Promise<boolean>}
 */
export async function hasAgentChanges(agentId) {
  return isAgentId(agentId) && (await dayFilesOf(agentId)).length > 0;
}

/**
 * The newest entries of one agent, as the admin page and the export show
 * them: the person by name.
 *
 * @param {string} agentId
 * @param {Object} [options]
 * @param {string} [options.from] - Not older than this (ISO time, UTC)
 * @param {string} [options.to] - Not newer than this (ISO time, UTC)
 * @param {string[]} [options.integrations] - Installation ids
 * @param {string[]} [options.results] - Of {@link CHANGE_RESULTS}
 * @param {{ts: string, id: string}|null} [options.after] - Only entries older than this one
 * @param {number} [options.limit=50]
 * @returns {Promise<{items: Object[], next: {ts: string, id: string}|null}>} `next`: the
 *   last entry given, when there are more
 */
export async function listAgentChanges(
  agentId,
  { from, to, integrations, results, after = null, limit = 50 } = {}
) {
  if (!isAgentId(agentId)) return { items: [], next: null };
  const found = [];
  const lastDay = after ? after.ts.slice(0, 10) : null;
  for (const file of await dayFilesOf(agentId, { from, to })) {
    if (lastDay && file.slice(0, 10) > lastDay) continue;
    for (const entry of await entriesOfDay(agentId, file)) {
      if (after && newestFirst(entry, after) <= 0) continue;
      if ((from && entry.ts < from) || (to && entry.ts > to)) continue;
      if (integrations?.length && !integrations.includes(entry.integration?.id)) continue;
      if (results?.length && !results.includes(entry.result)) continue;
      found.push(entry);
      if (found.length > limit) break;
    }
    if (found.length > limit) break;
  }
  const items = found.slice(0, limit);
  const last = items.at(-1);
  const names = await personNamesOf(items);
  return {
    items: items.map(entry => ({
      ...entry,
      actsAs: {
        kind: entry.actsAs?.kind === 'agent' ? 'agent' : 'person',
        name: names.get(entry.actsAs?.person) ?? null
      }
    })),
    next: found.length > limit && last ? { ts: last.ts, id: last.id } : null
  };
}

/** The current name of every person the entries refer to; none for a deleted one. */
async function personNamesOf(entries) {
  const refs = [...new Set(entries.map(entry => entry.actsAs?.person).filter(Boolean))];
  const names = new Map();
  const documents = people();
  if (refs.length === 0 || !documents) return names;
  const byId = new Map();
  try {
    const platform = configCache.getPlatform?.() || {};
    const users = loadUsers(localUsersFile(platform.localAuth))?.users || {};
    for (const [key, user] of Object.entries(users)) {
      byId.set(String(user?.id || key), user?.name || user?.username || null);
    }
  } catch {
    // Without the user file the ids are shown.
  }
  await Promise.all(
    refs.map(async ref => {
      const id = (await documents.get(PEOPLE_NS, ref))?.data?.userId;
      if (id) names.set(ref, byId.get(String(id)) || String(id));
    })
  );
  return names;
}

/**
 * Make the record forget a person: their entries stay and name nobody.
 *
 * @param {string[]} personIds - The ids the person has
 * @returns {Promise<number>} how many references went
 */
export async function forgetPersonInAgentChanges(personIds) {
  const documents = people();
  if (!documents) return 0;
  let removed = 0;
  for (const id of personIds.map(String)) {
    refsByPerson.delete(id);
    for (;;) {
      const { items } = await documents.list(PEOPLE_NS, {
        ownerId: id,
        includeData: false,
        limit: 200
      });
      let gone = 0;
      for (const { key } of items) if (await documents.delete(PEOPLE_NS, key)) gone += 1;
      removed += gone;
      if (gone === 0) break;
    }
  }
  return removed;
}

/**
 * Delete the days older than the retention, and the directory of an agent
 * that has none left.
 *
 * @param {number} retentionDays - 0 keeps everything
 * @param {Object} [options]
 * @param {number} [options.now]
 * @returns {Promise<number>} how many day files were deleted
 */
export async function cleanupAgentChanges(retentionDays, { now = Date.now() } = {}) {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) return 0;
  const cutoff = new Date(now - retentionDays * DAY_MS).toISOString().slice(0, 10);
  let agentIds;
  try {
    agentIds = (await fs.readdir(getContentsPath(CHANGES_DIR))).filter(isAgentId);
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
  let deleted = 0;
  for (const agentId of agentIds) {
    const files = await dayFilesOf(agentId);
    const old = files.filter(file => file.slice(0, 10) < cutoff);
    for (const file of old) {
      await fs.rm(getContentsPath(CHANGES_DIR, agentId, file), { force: true });
      deleted += 1;
    }
    // Refused while a file is in it, so a change recorded meanwhile stays.
    if (old.length === files.length) {
      await fs.rmdir(getContentsPath(CHANGES_DIR, agentId)).catch(() => {});
    }
  }
  return deleted;
}

let cleanupTimer = null;

/** One cleanup with a span, its outcome and duration; never rejects. */
export async function runAgentChangesCleanup() {
  const started = Date.now();
  let outcome = 'failed';
  try {
    const deleted = await withSpan('agent_changes.cleanup', { root: true }, () =>
      cleanupAgentChanges(currentAgentSettings().changeRetentionDays)
    );
    outcome = 'ok';
    recordRetentionDeleted('agent_change', 'age', deleted);
    if (deleted > 0) {
      logger.info('Removed old days of the agent change record', {
        component: COMPONENT,
        removed: deleted
      });
    }
  } catch (error) {
    logger.error('The agent change record could not be cleaned up', {
      component: COMPONENT,
      error: error.message
    });
  } finally {
    recordAgentChangesCleanup(outcome, (Date.now() - started) / 1000);
  }
}

/**
 * Apply the retention now and once a day. The period is read each time, so a
 * change by an admin applies without a restart. One process runs it.
 */
export function startAgentChangesCleanup() {
  if (cleanupTimer) return;
  void runAgentChangesCleanup();
  cleanupTimer = setInterval(() => void runAgentChangesCleanup(), DAY_MS);
  cleanupTimer.unref?.();
}

/** Stop the daily cleanup (tests, shutdown). */
export function stopAgentChangesCleanup() {
  clearInterval(cleanupTimer);
  cleanupTimer = null;
}

/** Test hook: forget the references this process looked up. */
export function _resetAgentChangePeople() {
  refsByPerson.clear();
}
