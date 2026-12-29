// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Importing assistants of a switch-over: for each, its connections as custom
 * integrations, its files and web pages as an admin project, then the app,
 * switched off. The report is corrected by what really happened. An assistant
 * that fails takes back what was made for it and does not stop the others.
 *
 * @module services/switchOver/importer
 */
import configCache from '../../configCache.js';
import { slugifyAppId, uniqueAppId } from '../../../shared/appId.js';
import { withoutReferencesIn } from '../../../shared/switchover/environment.js';
import { corrected, say } from '../../../shared/switchover/messages.js';
import { isFeatureEnabled } from '../../featureRegistry.js';
import { isAdmin } from '../../utils/authorization.js';
import { ServiceError } from '../../utils/ServiceError.js';
import logger from '../../utils/logger.js';
import { recordSwitchOver } from '../../telemetry/metrics.js';
import { createAdminApp, removeCreatedApp } from '../adminApps.js';
import { logAudit } from '../AuditLogService.js';
import integrationBuilderService from '../integrations/builder/IntegrationBuilderService.js';
import integrationRegistry from '../integrations/definitions/IntegrationRegistry.js';
import installedIntegrationService from '../integrations/InstalledIntegrationService.js';
import { getProjectRepository } from '../projects/ProjectRepository.js';
import { getProjectService } from '../projects/ProjectService.js';
import { SECRET_FIELD } from '../integrations/builder/builderPackage.js';
import { jobStore, switchOverStore } from './store.js';
import { countOutcomes } from './convert.js';

const COMPONENT = 'SwitchOverImport';
const PROJECT_ID_LENGTH = 50;
const INTEGRATION_ID_LENGTH = 48;
const NAME_LENGTH = 200;
const INTERRUPTED = 'The server stopped during the import. Nothing of this assistant was kept.';

/** Why iHub refused something, in words an admin may read. A refusal of a service is English. */
function reasonOf(error) {
  if (!(error instanceof ServiceError)) {
    return say`iHub could not store it. The server log says more.`;
  }
  const issues = error.details?.issues;
  const more = Array.isArray(issues) ? issues.map(issue => issue.message).filter(Boolean) : [];
  return [error.message, ...more.filter(text => !error.message.includes(text))].join(': ');
}

/** `base`, or `base-2` and so on until it is free; at most `max` characters. */
export function freeId(base, isTaken, max) {
  const cut = length => base.slice(0, length).replace(/[^a-z0-9]+$/i, '');
  let id = cut(max);
  for (let n = 2; isTaken(id.toLowerCase()); n += 1) id = `${cut(max - `-${n}`.length)}-${n}`;
  return id;
}

/**
 * The texts of an app or a name under another language: every object whose only
 * key is `from` is a localized text. `integrations` is keyed by IDs and left alone.
 */
export function relabelLanguage(value, from, to) {
  if (from === to || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(entry => relabelLanguage(entry, from, to));
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === from) return { [to]: value[from] };
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      key === 'integrations' ? entry : relabelLanguage(entry, from, to)
    ])
  );
}

const connectionPath = id => say`Admin → Integrations → ${id}`;

/** What an admin has to do before a connection that was created switched off works. */
function signInTask(integration) {
  if (integration.source === 'mcp') {
    return say`The connection is there but switched off. Open it, choose the sign-in, test it and switch it on.`;
  }
  return integration.auth.mode === 'service-account'
    ? say`The connection is there but switched off. Open it, enter the key and switch it on.`
    : say`The connection is there but switched off, without a sign-in. Choose one that works for everyone, then switch it on.`;
}

/** Takes back what was made for an assistant, last first. */
export async function undoParts(parts) {
  for (const { type, id } of [...parts].reverse()) {
    try {
      if (type === 'app') await removeCreatedApp(id);
      if (type === 'project') await getProjectService().deleteProject(id);
      if (type === 'integration') await integrationBuilderService.remove(id);
    } catch (error) {
      logger.error('A part of a failed import could not be removed', {
        component: COMPONENT,
        type,
        id,
        errorType: error?.code || error?.name
      });
    }
  }
}

/** The import of one assistant. */
class AssistantImport {
  constructor({ run, assistant, job, req, onPart }) {
    this.run = run;
    this.assistant = assistant;
    this.job = job;
    this.req = req;
    this.onPart = onPart;
    this.parts = [];
    this.changes = [];
    this.app = {
      // The converter did this too, but an app reads the server's environment: once more is safe.
      ...withoutReferencesIn(relabelLanguage(assistant.app, run.language, job.language)),
      enabled: false
    };
    delete this.app.projects;
    this.app.integrations = {};
  }

  /**
   * Make a part, noted before it is made: a server that stops in between knows
   * what to look for.
   *
   * @param {(error: Error) => boolean} [mayExist] - Whether a failed `create` can leave the part
   */
  async make(type, id, create, mayExist = () => false) {
    const part = { type, id };
    this.parts.push(part);
    await this.onPart([...this.parts]);
    try {
      return await create();
    } catch (error) {
      if (!mayExist(error)) await this.forget(part);
      throw error;
    }
  }

  async forget(part) {
    this.parts = this.parts.filter(other => other !== part);
    await this.onPart([...this.parts]);
  }

  /**
   * Correct the report lines of a slot; `why` and `to` are messages (`say`). Applied only when
   * the whole import worked.
   */
  correct(slot, change) {
    this.changes.push({ slot, change });
  }

  /**
   * The report with what really happened to this assistant.
   *
   * @param {object[]} report - The report as it is
   * @param {object[]} planned - The report as the conversion wrote it: an assistant imported
   *   again starts from it
   */
  correctedReport(report, planned) {
    return report.map((current, index) => {
      if (current.assistant !== this.assistant.key) return current;
      const line = planned[index];
      // A field the export left empty has no fate to correct.
      if (line.outcome === 'info') return line;
      return this.changes
        .filter(({ slot }) => slot === line.slot)
        .reduce((now, { change }) => corrected(now, change), line);
    });
  }

  audit(resource, resourceId, summary) {
    logAudit({
      req: this.req,
      action: 'create',
      resource,
      resourceId,
      summary,
      details: { switchOverId: this.run.id }
    });
  }

  async perform() {
    const taken = new Set((configCache.getApps(true)?.data || []).map(app => app.id.toLowerCase()));
    const planned = this.app.id;
    this.app.id = uniqueAppId(planned, taken);
    this.applyModel();
    for (const integration of this.assistant.integrations) {
      await this.importIntegration(integration);
    }
    if (this.assistant.project) await this.importProject(this.assistant.project);
    if (Object.keys(this.app.integrations).length === 0) delete this.app.integrations;
    await this.make(
      'app',
      this.app.id,
      () => createAdminApp(this.req, this.app, { details: { switchOverId: this.run.id } }),
      // A step after the write (the audit entry, the group grant) can fail too; on a conflict
      // the app is someone else's.
      error => error?.code !== 'CONFLICT'
    );
  }

  applyModel() {
    const model = this.job.models[this.assistant.model];
    if (!model) return;
    this.app.preferredModel = model;
    this.correct('model', {
      outcome: 'changed',
      to: say`app › preferredModel`,
      why: say`Runs on ${model} in iHub.`
    });
  }

  holdBack(slot, outcome, why) {
    this.correct(slot, { outcome, to: '', why });
    this.correct(`${slot}:auth`, { outcome, to: '', why });
  }

  async importIntegration({ slot, signIn, ...draft }) {
    if (!isAdmin(this.req.user)) {
      this.holdBack(
        slot,
        'manual',
        say`Only a full administrator can create connections. Ask one to import this assistant, or to add the connection by hand.`
      );
      return;
    }
    if (!isFeatureEnabled('integrations', configCache.getFeatures())) {
      this.holdBack(slot, 'manual', say`Integrations are switched off on this installation.`);
      return;
    }
    await integrationRegistry.ensureLoaded();
    const id = freeId(
      draft.instanceId,
      candidate =>
        Boolean(installedIntegrationService.get(candidate)) ||
        Boolean(integrationRegistry.get(`custom/${candidate}`)),
      INTEGRATION_ID_LENGTH
    );
    const credential = this.job.credentials[draft.instanceId];
    // The actions of an MCP server are its own: an admin looks at them before anyone uses them.
    const ready = Boolean(credential) || (draft.source === 'openapi' && signIn?.type === 'none');
    let { auth } = draft;
    if (credential) {
      auth = { kind: 'credential', ...auth, mode: 'service-account', credentialRef: credential };
    } else if (auth.mode === 'service-account') {
      // Where the installation page keeps the key once an admin enters it.
      auth = { ...auth, credentialRef: `integration-${id}-${SECRET_FIELD}` };
    }
    try {
      if (draft.source === 'openapi') {
        await integrationBuilderService.importActions({
          kind: 'openapi',
          source: { type: 'inline', spec: draft.openapi.document }
        });
      }
      await this.make('integration', id, () =>
        integrationBuilderService.create(
          {
            ...draft,
            name: relabelLanguage(draft.name, this.run.language, this.job.language),
            actions: relabelLanguage(draft.actions, this.run.language, this.job.language),
            instanceId: id,
            auth
          },
          { language: this.job.language, enabled: ready }
        )
      );
    } catch (error) {
      this.holdBack(slot, 'lost', say`iHub refused the connection: ${reasonOf(error)}`);
      return;
    }
    this.audit('integration', id, `Built custom integration "${id}" (${draft.source})`);
    this.app.integrations[id] = this.assistant.app.integrations[draft.instanceId];
    this.correct(slot, { to: say`integration › ${id}` });
    if (credential) {
      this.correct(`${slot}:auth`, {
        outcome: 'changed',
        to: say`integration › sign-in`,
        why: say`Signs in with the credential "${credential}" of iHub.`
      });
      if (draft.source === 'mcp') {
        this.correct(slot, {
          outcome: 'changed',
          why: say`Connected with the credential you chose. Its actions come from the server.`
        });
      }
    } else if (!ready) {
      const task = { outcome: 'manual', to: connectionPath(id), why: signInTask(draft) };
      this.correct(`${slot}:auth`, task);
      if (draft.source === 'mcp') this.correct(slot, task);
    }
  }

  async importProject({ name, files, links }) {
    const slots = [...files, ...links].map(item => item.slot);
    const loseAll = why => {
      for (const slot of slots) this.correct(slot, { outcome: 'lost', to: '', why });
    };
    if (!isFeatureEnabled('projects', configCache.getFeatures())) {
      loseAll(say`Projects are switched off on this installation, so there is no place for files.`);
      return;
    }
    const existing = await getProjectRepository().listAdmin({ includeDisabled: true });
    const taken = new Set(existing.map(project => project.id.toLowerCase()));
    const base = `${slugifyAppId(this.app.id).slice(0, PROJECT_ID_LENGTH - 9)}-files`;
    const id = freeId(base, candidate => taken.has(candidate), PROJECT_ID_LENGTH);
    const service = getProjectService();
    await this.make('project', id, () =>
      service.createAdminProject(
        {
          id,
          name: { [this.job.language]: withoutReferencesIn(name.slice(0, NAME_LENGTH)) },
          items: []
        },
        { actor: this.req.user }
      )
    );

    let kept = 0;
    const add = async (item, input, origin) => {
      try {
        const { item: stored } = await service.addItem(id, input, {
          user: this.req.user,
          origin,
          wait: true
        });
        if (stored.status !== 'ready') {
          throw new ServiceError('UPSTREAM_ERROR', stored.error?.message || 'It could not be read');
        }
        kept += 1;
        return stored;
      } catch (error) {
        this.correct(item.slot, {
          outcome: 'lost',
          to: '',
          why: say`iHub could not add it: ${reasonOf(error)}`
        });
        return null;
      }
    };
    for (const file of files) {
      const buffer = await switchOverStore.file(this.run, file.blob);
      const stored = await add(
        file,
        { kind: 'upload', name: file.name, file: { buffer, name: file.name } },
        'imported'
      );
      if (stored?.text?.truncated) {
        this.correct(file.slot, {
          outcome: 'changed',
          why: say`The text is longer than iHub keeps of one file. Its end was cut.`
        });
      }
    }
    for (const link of links) {
      const stored = await add(
        link,
        { kind: 'url', ref: { url: link.url }, ...(link.title && { name: link.title }) },
        undefined
      );
      if (stored) {
        this.correct(link.slot, {
          outcome: 'changed',
          to: say`project › ${stored.name}`,
          why: say`iHub read this page now and keeps its text. It reads the page again when it is outdated.`
        });
      }
    }
    if (kept === 0) {
      const part = this.parts.find(({ type }) => type === 'project');
      await undoParts([part]);
      await this.forget(part);
      return;
    }
    this.audit('project', id, `Created admin project "${id}"`);
    this.app.projects = [{ ...this.assistant.app.projects?.[0], id }];
  }

  idOf(type) {
    return this.parts.filter(part => part.type === type).map(part => part.id);
  }
}

/**
 * The work of an import job (`JobRunner.start`).
 *
 * @param {object} run - The switch-over
 * @param {import('express').Request} req - Who imports: rights, audit and content grants
 */
export function importWork(run, req) {
  return async step => {
    let job = await step();
    const content = await switchOverStore.content(run);
    content.planned ??= content.report;
    for (const { key } of job.assistants) {
      const assistant = content.assistants.find(candidate => candidate.key === key);
      const change = fields => current => ({
        ...current,
        assistants: current.assistants.map(entry =>
          entry.key === key ? { ...entry, ...fields } : entry
        )
      });
      // A step keeps its change even when the job stops there; this assistant then never began.
      job = await step(current =>
        current.cancelRequested ? current : change({ state: 'running' })(current)
      );
      const started = performance.now();
      const one = new AssistantImport({
        run,
        assistant,
        job,
        req,
        // Kept on the job, so that a worker that stops leaves a list of what to take back.
        onPart: parts => jobStore.update(job, current => ({ ...current, parts }))
      });
      let result;
      try {
        await one.perform();
        const report = one.correctedReport(content.report, content.planned);
        await switchOverStore.putContent(run, { ...content, report });
        content.report = report;
        result = {
          state: 'done',
          appId: one.app.id,
          projectId: one.idOf('project')[0] || null,
          integrationIds: one.idOf('integration')
        };
        const lines = report.filter(line => line.assistant === key);
        await switchOverStore.update(run.id, current => ({
          ...current,
          updatedAt: new Date().toISOString(),
          totals: { ...current.totals, byOutcome: countOutcomes(report) },
          assistants: current.assistants.map(entry =>
            entry.key === key
              ? {
                  ...entry,
                  outcomes: countOutcomes(lines),
                  imported: {
                    at: new Date().toISOString(),
                    language: job.language,
                    appId: result.appId,
                    projectId: result.projectId,
                    integrationIds: result.integrationIds
                  }
                }
              : entry
          )
        }));
      } catch (error) {
        logger.warn('An assistant could not be imported', {
          component: COMPONENT,
          switchOverId: run.id,
          errorType: error?.code || error?.name
        });
        await undoParts(one.parts);
        result = { state: 'failed', error: String(reasonOf(error)) };
      }
      recordSwitchOver(
        'import_assistant',
        run.product,
        result.state,
        (performance.now() - started) / 1000
      );
      await step(current => ({
        ...change(result)(current),
        parts: [],
        progress: { ...current.progress, done: current.progress.done + 1 }
      }));
    }
  };
}

/** After a worker stopped in the middle of an import: take back the half-made assistant. */
export async function cleanUpInterruptedImport(job) {
  if (job.kind !== 'import') return;
  // An assistant whose app is recorded on the switch-over was finished.
  const run = await switchOverStore.get(job.switchOverId).catch(() => null);
  const app = job.parts.find(part => part.type === 'app');
  const finished = Boolean(
    app && run?.assistants.some(assistant => assistant.imported?.appId === app.id)
  );
  if (!finished) await undoParts(job.parts);
  await jobStore.update(job, current => ({
    ...current,
    parts: [],
    assistants: current.assistants.map(entry =>
      entry.state === 'running'
        ? finished
          ? { ...entry, state: 'done', appId: app.id }
          : { ...entry, state: 'failed', error: INTERRUPTED }
        : entry
    )
  }));
}
