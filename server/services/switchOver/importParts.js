// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The parts an import makes, and taking them back: an app with the groups it was granted to, a
 * project, a connection, and the lines of the report that say so. What cannot be removed at once
 * stays on the job as `leftovers` of its assistant and is tried again with the recovery of jobs,
 * unless somebody uses it by then.
 *
 * @module services/switchOver/importParts
 */
import { createHash } from 'node:crypto';
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import { removeCreatedApp } from '../adminApps.js';
import configStore from '../config/ConfigStore.js';
import { revokeCreatedContent } from '../contentAdminGrant.js';
import integrationBuilderService from '../integrations/builder/IntegrationBuilderService.js';
import installedIntegrationService from '../integrations/InstalledIntegrationService.js';
import { getProjectRepository } from '../projects/ProjectRepository.js';
import { getProjectService } from '../projects/ProjectService.js';
import { countOutcomes } from './convert.js';
import { isActive } from './JobRunner.js';
import { jobStore, switchOverStore } from './store.js';

const COMPONENT = 'SwitchOverImport';

/**
 * @typedef {Object} ImportPart
 * @property {'app'|'project'|'integration'|'report'} type
 * @property {string} id - Of the app, project or connection; for `report` the key of the assistant
 * @property {string[]} [groups] - `app`: the groups that did not have it before
 * @property {string} [fingerprint] - `app`: of its configuration as it was created
 * @property {string} [switchOverId] - `report`
 * @property {string} [since] - When it could not be removed
 */

export const fingerprintOf = app => createHash('sha256').update(JSON.stringify(app)).digest('hex');

/** The stored counts of an assistant and of the whole export, from a report. */
export const countsFrom = (report, key) => ({
  outcomes: countOutcomes(report.filter(line => line.assistant === key)),
  byOutcome: countOutcomes(report)
});

/**
 * The lines of an assistant as they were before its import.
 *
 * @param {ImportPart} part
 * @param {object[]} [previous] - The report before this import; else the plan
 */
async function restoreReport({ switchOverId, id: key }, previous) {
  const run = await switchOverStore.get(switchOverId);
  const content = await switchOverStore.content(run);
  if (!content.planned) return;
  const report =
    previous ??
    content.report.map((line, index) => (line.assistant === key ? content.planned[index] : line));
  await switchOverStore.putContent(run, { ...content, report });
  const { outcomes, byOutcome } = countsFrom(report, key);
  await switchOverStore.update(run.id, current => ({
    ...current,
    totals: { ...current.totals, byOutcome },
    assistants: current.assistants.map(entry =>
      entry.key === key ? { ...entry, outcomes } : entry
    )
  }));
}

async function undo(part, { req, previous }) {
  const { type, id } = part;
  if (type === 'report') return restoreReport(part, previous);
  if (type === 'project') return getProjectService().deleteProject(id);
  if (type === 'integration') return integrationBuilderService.remove(id);
  await removeCreatedApp(id);
  return revokeCreatedContent('apps', id, part.groups || [], { req });
}

const GONE = new Set(['NOT_FOUND', 'SWITCH_OVER_NOT_FOUND']);

/**
 * Take back what was made for an assistant, last first.
 *
 * @param {ImportPart[]} parts
 * @param {{req?: object, previous?: object[]}} [context] - Who does it, for the audit log, and
 *   the report before the import
 * @returns {Promise<ImportPart[]>} The parts that are still there, in their order
 */
export async function undoParts(parts, context = {}) {
  const left = [];
  for (const part of [...parts].reverse()) {
    try {
      await undo(part, context);
    } catch (error) {
      if (GONE.has(error?.code)) continue;
      logger.error('A part of a failed import could not be removed', {
        component: COMPONENT,
        type: part.type,
        id: part.id,
        errorType: error?.code || error?.name
      });
      left.unshift({ ...part, since: part.since || new Date().toISOString() });
    }
  }
  return left;
}

const appsNow = () => configCache.getApps(true)?.data || [];
const madeBy = {
  app: (imported, id) => imported.appId === id,
  project: (imported, id) => imported.projectId === id,
  integration: (imported, id) => imported.integrationIds.includes(id)
};
const usedBy = {
  project: (app, id) => (app.projects || []).some(project => project.id === id),
  integration: (app, id) => Object.hasOwn(app.integrations || {}, id)
};

/** Whether a leftover is somebody's by now: used, changed, or another thing with this ID. */
async function isTakenOver({ type, id, since, fingerprint }, siblings, runs) {
  const later = runs.flatMap(({ assistants }) =>
    assistants.filter(({ imported }) => imported?.at > since)
  );
  if (type === 'report') return later.some(({ key }) => key === id);
  if (later.some(({ imported }) => madeBy[type](imported, id))) return true;
  if (type === 'app') {
    const file = await configStore.resolveIdToPath('apps', id, { createIfMissing: false });
    return Boolean(file) && fingerprintOf(await configStore.readJson(file)) !== fingerprint;
  }
  const created =
    type === 'project'
      ? (await getProjectRepository().get(id))?.createdAt
      : installedIntegrationService.get(id)?.installedAt;
  if (created > since) return true;
  return appsNow().some(
    app =>
      usedBy[type](app, id) && !siblings.some(other => other.type === 'app' && other.id === app.id)
  );
}

export const leftoversOf = job => (job.assistants || []).flatMap(({ leftovers = [] }) => leftovers);

/**
 * Try once more to remove what a failed import left behind. For one caller at a time, and not
 * while an import runs: it could take the ID of a part that is gone.
 *
 * @param {object} job
 * @returns {Promise<object>} The job as it is stored
 */
async function retryJob(job) {
  const runs = await switchOverStore.list();
  const left = new Map();
  for (const { key, leftovers = [] } of job.assistants) {
    if (leftovers.length === 0) continue;
    const ours = [];
    for (const part of leftovers) {
      if (!(await isTakenOver(part, leftovers, runs))) ours.push(part);
    }
    left.set(key, await undoParts(ours));
  }
  return jobStore.update(job, current => ({
    ...current,
    assistants: current.assistants.map(entry =>
      left.has(entry.key) ? { ...entry, leftovers: left.get(entry.key) } : entry
    )
  }));
}

/** Of one switch-over, or of all without an ID. See {@link retryJob}. */
export async function retryLeftovers(switchOverId) {
  const jobs = (await jobStore.list(switchOverId)).filter(
    job => job.kind === 'import' && !isActive(job) && leftoversOf(job).length > 0
  );
  for (const job of jobs) await retryJob(job);
}

/**
 * What an earlier import of an assistant made and is still there.
 *
 * @param {object|null} imported - `imported` of the assistant
 * @returns {Promise<{projectIds: string[], integrationIds: string[]}>}
 */
export async function stillThere(imported) {
  const { projectId, integrationIds = [], earlier } = imported || {};
  const projectIds = [];
  for (const id of new Set([projectId, ...(earlier?.projectIds || [])].filter(Boolean))) {
    if (await getProjectRepository().get(id)) projectIds.push(id);
  }
  return {
    projectIds,
    integrationIds: [...new Set([...integrationIds, ...(earlier?.integrationIds || [])])].filter(
      id => Boolean(installedIntegrationService.get(id))
    )
  };
}
