// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { buildServerPath } from '../../utils/basePath.js';
import { adminAuth } from '../../middleware/adminAuth.js';
import { assertValidId } from '../../utils/pathSecurity.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { logAudit } from '../../services/AuditLogService.js';
import integrationRegistry from '../../services/integrations/definitions/IntegrationRegistry.js';
import installedIntegrationService, {
  IntegrationError
} from '../../services/integrations/InstalledIntegrationService.js';
import {
  getProtocolAdapter,
  supportedAuthModesOf,
  supportedProtocols
} from '../../services/integrations/protocols/index.js';
import { INTEGRATION_ID_PATTERN } from '../../validators/integrationDefinitionSchema.js';
import { localized } from '../../services/integrations/definitions/installedValues.js';
import { findDefinitionUpdates } from '../../services/integrations/definitions/definitionUpdates.js';
import { findMarketplaceDefinitions } from '../../services/integrations/definitions/marketplaceDefinitions.js';
import { serverVersion } from '../../services/integrations/definitions/compatibility.js';
import definitionMigrationRunner from '../../services/integrations/definitions/DefinitionMigrationRunner.js';
import { describeStep } from '../../services/integrations/definitions/migrationPlanner.js';
import logger from '../../utils/logger.js';
import {
  currentActionsOf,
  observeActionFingerprints,
  reviewStatesOf
} from '../../services/integrations/actionReview.js';
import { installApprovalPreset } from '../../../shared/toolApproval.js';
import configCache from '../../configCache.js';
import {
  integrationInstructionsOf,
  withActionOverrides
} from '../../services/integrations/actionGuidance.js';
import { describeAction } from '../../services/integrations/actionDetail.js';
import {
  approveInstallationSkill,
  listInstallationSkills,
  readInstallationSkillFile,
  revokeInstallationSkill
} from '../../services/mcp/mcpSkills.js';
import { SKILL_NAME_PATTERN } from '../../validators/integrationsConfigSchema.js';
import {
  ActionTestError,
  auditArgs,
  testAction
} from '../../services/integrations/tester/ActionTester.js';
import {
  listInstallationProjects,
  requireJiraInstallation
} from '../../services/integrations/jiraProjectsAdmin.js';
import { closeRequestsFor } from './integrationRequests.js';
import { sendCreated, segment } from '../../utils/created.js';

/** An action name in a route: what MCP tools, OpenAPI operations and connectors use. */
const ACTION_NAME_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;

/**
 * Admin API of the integrations platform (#3061):
 *
 *   GET  /api/admin/integrations/catalog                      definitions (shipped + installed from registries)
 *                                                             and the marketplace's integrations not installed yet
 *   GET  /api/admin/integrations/catalog/:definitionId         one definition with its install fields, actions and releases
 *   GET  /api/admin/integrations/catalog/:definitionId/_file?path=  a Markdown companion file (release notes) of a definition
 *   POST /api/admin/integrations/catalog/:definitionId/_test   test an unsaved instance
 *   GET  /api/admin/integrations/updates                       installations whose definition has a newer catalog version
 *   GET  /api/admin/integrations/installed                     installed instances
 *   POST /api/admin/integrations/installed                     install (create an instance)
 *   GET  /api/admin/integrations/installed/:id                 instance with its live actions
 *   PUT  /api/admin/integrations/installed/:id                 update
 *   DELETE /api/admin/integrations/installed/:id               uninstall the instance
 *   POST /api/admin/integrations/installed/:id/_test           test the saved instance
 *   POST /api/admin/integrations/installed/:id/_enable|_disable
 *   POST /api/admin/integrations/installed/:id/_migrate        run (or re-run) the definition migration
 *   POST /api/admin/integrations/installed/:id/_restore        restore a backup (body `{ backup? }`)
 *   POST /api/admin/integrations/installed/:id/_revert         revert to a backup the admin picked (body `{ backup }`)
 *   POST /api/admin/integrations/installed/:id/_adopt          adopt the loaded definition version (needsReview)
 *   GET  /api/admin/integrations/installed/:id/actions/:action  action detail (#2974)
 *   PUT  /api/admin/integrations/installed/:id/actions/:action  the action's admin override (texts, side effect, data flow)
 *   POST /api/admin/integrations/installed/:id/actions/:action/_test  run the action without a model
 *   PUT  /api/admin/integrations/installed/:id/instructions     the installation's own model guidance
 *   GET  /api/admin/integrations/installed/:id/skills           an MCP server's skills and their approval
 *   GET  /api/admin/integrations/installed/:id/skill-files?skillName=&path=  one skill file, to review it
 *   PUT  /api/admin/integrations/installed/:id/skill-approvals/:skillName   approve a server skill
 *   DELETE /api/admin/integrations/installed/:id/skill-approvals/:skillName withdraw the approval
 *
 * The `catalog` and `installed` segments keep these routes apart from the
 * older `/api/admin/integrations/ifinder/*` and `.../iassistant/*` endpoints.
 */

const COMPONENT = 'AdminIntegrationsRoutes';

function languageOf(req) {
  const raw =
    req.query.lang || req.headers['accept-language']?.split(',')[0]?.split(';')[0] || 'en';
  return /^[a-z]{2}(-[A-Z]{2})?$/.test(raw) ? raw : 'en';
}

/**
 * Compare an installation's current action fingerprints with the accepted
 * ones and take the baseline when there is none (#2916). A failure is logged
 * and never fails the admin request it rides on.
 * @param {string} instanceId
 * @param {Object<string,string>} fingerprints - from a complete action list
 */
async function observeFingerprints(instanceId, fingerprints) {
  try {
    await observeActionFingerprints(instanceId, fingerprints, { complete: true });
  } catch (error) {
    logger.warn('Could not compare the action fingerprints of an installed integration', {
      component: COMPONENT,
      instanceId,
      error: error.message
    });
  }
}

/**
 * The integration-level model guidance as the installation page shows it:
 * the text that applies, where it comes from, and the stored override.
 * @param {Object} resolved
 * @param {Object} instance - the stored installation
 * @param {string} language
 * @returns {{text: string, source: string|null, own: Object|string|null}}
 */
function instructionsView(resolved, instance, language) {
  if (!resolved?.definition) return { text: '', source: null, own: instance?.instructions ?? null };
  const adapter = getProtocolAdapter(resolved.definition.protocol.type);
  let fromSystem = null;
  try {
    fromSystem = adapter?.serverInstructions?.(instance) || null;
  } catch {
    fromSystem = null;
  }
  return {
    ...integrationInstructionsOf(resolved.definition, instance, language, fromSystem),
    own: instance?.instructions ?? null
  };
}

function definitionIdOf(req) {
  // Definition ids may carry one "/", so they travel URL-encoded.
  const id = req.params.definitionId || '';
  if (!INTEGRATION_ID_PATTERN.test(id))
    throw new ServiceError('BAD_REQUEST', 'Invalid definition id');
  return id;
}

/** The release history as the UI lists it: one summary line per version plus the note paths. */
function releasesView(def, language) {
  return (def.releases || []).map(release => ({
    version: release.version,
    date: release.date,
    summary: localized(release.summary, language),
    notes: release.notes || {},
    migration: release.migration || null
  }));
}

function catalogEntryView(entry, language, instances, updates) {
  const def = entry.definition;
  const update = updates?.get(def.id) || null;
  return {
    id: def.id,
    version: def.version,
    compatibility: def.compatibility,
    /** `ok`, or `incompatible` when this server version does not satisfy `compatibility.ihub`. */
    status: entry.status || 'ok',
    statusReason: entry.statusReason || null,
    compatible: entry.status !== 'incompatible',
    requires: entry.compatibility?.requires || null,
    releaseCount: def.releases?.length || 0,
    /** A newer version in the marketplace catalog this definition was installed from. */
    update,
    name: localized(def.name, language, def.id),
    description: localized(def.description, language),
    publisher: def.publisher,
    categories: def.categories,
    /** The type the definition fulfils (`people-directory`, `web-search`, `storage`), or null. */
    type: def.type || null,
    /** Ships with iHub (iFinder, web search, the directories, …). */
    builtIn: def.builtIn === true,
    docsUrl: def.docsUrl,
    icon: def.icon,
    runs: def.runs,
    protocol: def.protocol.type,
    supported: Boolean(getProtocolAdapter(def.protocol.type)),
    /** The actions are asked from the system (MCP), not listed in the definition. */
    dynamicActions: Boolean(getProtocolAdapter(def.protocol.type)?.dynamicActions),
    /** The definition brings a connector module that runs in the server process. */
    runsCode: def.protocol.type === 'script',
    /**
     * MCP servers: whether the server may ask the chat user questions mid-call
     * when the installation does not say (the definition's choice, else on).
     */
    ...(def.protocol.type === 'mcp'
      ? { elicitationDefault: def.protocol.elicitation?.enabled !== false }
      : {}),
    /**
     * MCP servers: whether the server's interactive views (MCP Apps) render
     * when the installation does not say (the definition's choice, else on).
     * Absent for a definition with its own `appsEnabled` install field (the
     * generic MCP server), which the admin sets there instead.
     */
    ...(def.protocol.type === 'mcp' &&
    !(def.install || []).some(field => field?.key === 'appsEnabled')
      ? { appsDefault: def.protocol.apps?.enabled !== false }
      : {}),
    /** Whose content the system holds when the installation does not say, or null. */
    contentDefault: def.content || null,
    /** Installed at all times (iHub's own tools): no enable switch, no remove. */
    alwaysInstalled: def.alwaysInstalled === true,
    /**
     * Installed once, under a fixed id (`{ instanceId }`), or null: the install
     * form proposes that id and locks it (IN-B2).
     */
    singleton: def.singleton?.instanceId ? { instanceId: def.singleton.instanceId } : null,
    authModes: def.auth.modes,
    /** Sign-in modes the adapter can run in this release (all declared ones when absent). */
    supportedAuthModes: supportedAuthModesOf(def),
    defaultAuthMode: def.auth.default,
    capabilities: def.capabilities,
    actionCount: def.actions.length,
    /** Example apps the definition ships (`exampleApps`), created from the installation page. */
    exampleAppCount: def.exampleApps?.length || 0,
    source: entry.source,
    installedInstances: instances.filter(i => i.definition === def.id).map(i => i.id)
  };
}

function definitionDetailView(entry, language, instances, updates) {
  const def = entry.definition;
  return {
    ...catalogEntryView(entry, language, instances, updates),
    nameLocalized: def.name,
    descriptionLocalized: def.description,
    license: def.license || null,
    releases: releasesView(def, language),
    /** The definition migrations, each with its steps as one readable line each. */
    migrations: (def.migrations || []).map(migration => ({
      id: migration.id,
      steps: migration.steps.map(step => describeStep(migration.id, step))
    })),
    auth: def.auth,
    install: def.install,
    scopes: def.scopes
      ? {
          label: localized(def.scopes.label, language),
          action: def.scopes.action,
          strict: def.scopes.strict
        }
      : null,
    health: def.health || null,
    /** The free-text input the installation test takes besides the settings, when the definition has one. */
    test: def.test?.input
      ? {
          input: {
            key: def.test.input.key,
            title: localized(def.test.input.title, language, def.test.input.key),
            description: localized(def.test.input.description, language)
          }
        }
      : null,
    instructions: localized(def.instructions, language),
    /**
     * The approval default the install form preselects for a new installation
     * (#2916): `always` for an external integration without trusted side
     * effects (MCP, A2A, undeclared), else `writes`.
     */
    approvalPreset: installApprovalPreset({
      dynamicActions: Boolean(getProtocolAdapter(def.protocol.type)?.dynamicActions),
      actions: def.actions
    }),
    actions: def.actions.map(a => ({
      name: a.name,
      operationId: a.operationId,
      title: localized(a.title, language, a.name),
      description: localized(a.description, language),
      sideEffect: a.sideEffect,
      dataFlow: a.dataFlow,
      enabledByDefault: a.enabledByDefault,
      bindExplicitly: a.bindExplicitly === true,
      connection: a.connection,
      requires: a.requires,
      guidance: localized(a.guidance, language),
      examples: (a.examples || []).map(e => localized(e, language)).filter(Boolean),
      hasSources: Boolean(def.sources?.[a.name])
    }))
  };
}

function instanceView(instance, resolved, language, updates, migration = null) {
  const adapter = resolved?.definition
    ? getProtocolAdapter(resolved.definition.protocol.type)
    : null;
  let liveStatus = null;
  try {
    liveStatus = adapter?.status && !resolved?.incompatible ? adapter.status(instance) : null;
  } catch {
    liveStatus = null;
  }
  const update = resolved?.definition ? updates?.get(resolved.definition.id) || null : null;
  const state = resolved?.migration || null;
  return {
    ...instance,
    /**
     * The migration state (versioning concept §3): `migrationPending`,
     * `migrationFailed`, `needsReview`, or null. Derived from the stored
     * state and the loaded definition; `statusReason` says why.
     */
    status: state?.status || null,
    statusReason: state?.statusReason || null,
    definitionVersion: instance.definitionVersion || null,
    migrationLog: instance.migrationLog || [],
    /** Pending migrations, their planned changes, warnings and the backups (null when nothing applies). */
    migration,
    label: resolved?.label || instance.id,
    /**
     * The stored label (`{ en, de }`, or null when the installation has none):
     * `label` is the one language the request asked for, so an editor sends
     * this one back with its own language changed and keeps the others.
     */
    labelLocalized: instance.label ?? null,
    definitionName: resolved?.definition ? localized(resolved.definition.name, language) : null,
    definitionMissing: !resolved?.definition,
    protocol: resolved?.definition?.protocol?.type || null,
    /** The type of the definition (`people-directory`, `web-search`, `storage`), or null. */
    type: resolved?.definition?.type || null,
    builtIn: resolved?.definition?.builtIn === true,
    /** Live connection health, for adapters that keep connections (MCP). */
    liveStatus,
    /** Whether the installation signs every user in (per-user connections to manage). */
    perUser: instance.auth?.mode === 'oauth-user',
    /** The version of the definition on disk (`definitionVersion` is what the values were written for). */
    currentVersion: resolved?.definition?.version || null,
    /** The definition loaded but cannot run on this server version; the reason says why. */
    incompatible: Boolean(resolved?.incompatible),
    incompatibleReason: resolved?.incompatible ? resolved.statusReason : null,
    /** A newer, compatible version waits in the marketplace catalog (registry-installed definitions only). */
    updateAvailable: Boolean(update?.compatible),
    latestVersion: update?.latestVersion || null,
    update,
    /** An always-installed built-in (iHub's own tools): never removed or disabled. */
    locked: Boolean(resolved?.definition?.alwaysInstalled)
  };
}

/** The newer catalog versions of the loaded definitions, or an empty map when the lookup fails. */
async function definitionUpdates() {
  try {
    return await findDefinitionUpdates(integrationRegistry.list());
  } catch (error) {
    logger.warn('Could not check the marketplace catalogs for integration updates', {
      component: COMPONENT,
      error: error.message
    });
    return new Map();
  }
}

/**
 * The marketplace's integrations that are not on this server yet
 * (`marketplaceDefinitions.js`); none when the catalogs cannot be read: the
 * catalog must not fail because a registry cache is broken.
 */
async function marketplaceDefinitions(entries, language) {
  try {
    return await findMarketplaceDefinitions(entries, language);
  } catch (error) {
    logger.warn('Could not list the marketplace integrations for the catalog', {
      component: COMPONENT,
      error: error.message
    });
    return { enabled: false, registries: [], items: [] };
  }
}

/**
 * The migration view of installations (`DefinitionMigrationRunner.describe`),
 * or an empty map when it cannot be built: the list must not fail because a
 * backup folder is unreadable.
 */
async function migrationViews(instances) {
  try {
    return await definitionMigrationRunner.describe(instances);
  } catch (error) {
    logger.warn('Could not describe the migration state of the installations', {
      component: COMPONENT,
      error: error.message
    });
    return new Map();
  }
}

/** A companion path from the query string, or null when it is not one. */
function companionPathOf(req) {
  const relPath = typeof req.query.path === 'string' ? req.query.path : '';
  if (!relPath || relPath.length > 255) {
    throw new ServiceError('BAD_REQUEST', 'Missing or invalid path');
  }
  return relPath;
}

async function adapterFor(id) {
  const resolved = await installedIntegrationService.resolve(id);
  if (!resolved) throw new ServiceError('NOT_FOUND', 'Integration not found');
  const adapter = resolved.definition
    ? getProtocolAdapter(resolved.definition.protocol.type)
    : null;
  return { resolved, adapter };
}

function adminName(req) {
  return req.user?.username ?? req.user?.name ?? req.user?.id ?? 'unknown';
}

/**
 * The installation as the migration actions answer with it: the admin
 * view, its migration state and its backups.
 */
async function migratedView(id, req) {
  const language = languageOf(req);
  const resolved = await installedIntegrationService.resolve(id, language);
  if (!resolved) return null;
  const migrations = await migrationViews([resolved.instance]);
  return instanceView(
    resolved.instance,
    resolved,
    language,
    await definitionUpdates(),
    migrations.get(resolved.instance.id) || null
  );
}

/**
 * A failed migration answers 422 `MIGRATION_FAILED` with the reason, the log entry of the failed
 * run and the state it left the installation in, all in `details`; every other error passes
 * through.
 *
 * @param {unknown} error
 * @param {string} id - The installation the action ran on
 * @param {import('express').Request} req
 * @returns {Promise<unknown>}
 */
async function migrationFailure(error, id, req) {
  if (!(error instanceof IntegrationError) || error.code !== 'MIGRATION_FAILED') return error;
  let instance = null;
  try {
    instance = await migratedView(id, req);
  } catch {
    instance = null;
  }
  return new IntegrationError(error.message, {
    status: 422,
    code: 'MIGRATION_FAILED',
    details: {
      ...error.details,
      reason: error.details?.reason || error.message,
      logEntry: error.details?.logEntry || null,
      instance
    }
  });
}

export default function registerAdminIntegrationsRoutes(app) {
  // --- Catalog ------------------------------------------------------------

  app.get(buildServerPath('/api/admin/integrations/catalog'), adminAuth, async (req, res) => {
    await integrationRegistry.ensureLoaded();
    const language = languageOf(req);
    const instances = installedIntegrationService.list();
    const updates = await definitionUpdates();
    const entries = integrationRegistry.list();
    const marketplace = await marketplaceDefinitions(entries, language);
    const items = [
      ...entries.map(entry => catalogEntryView(entry, language, instances, updates)),
      ...marketplace.items
    ].sort((a, b) => a.name.localeCompare(b.name));
    res.json({
      items,
      /** Whether the marketplace feeds the catalog, and which registries' catalogs are cached. */
      marketplace: { enabled: marketplace.enabled, registries: marketplace.registries },
      supportedProtocols: supportedProtocols(),
      serverVersion: serverVersion()
    });
  });

  app.post(
    buildServerPath('/api/admin/integrations/catalog/_reload'),
    adminAuth,
    async (req, res) => {
      await integrationRegistry.reload();
      res.json({ count: integrationRegistry.list().length });
    }
  );

  app.get(
    buildServerPath('/api/admin/integrations/catalog/:definitionId'),
    adminAuth,
    async (req, res) => {
      const id = definitionIdOf(req);
      await integrationRegistry.ensureLoaded();
      const entry = integrationRegistry.get(id);
      if (!entry) throw new ServiceError('NOT_FOUND', 'Integration definition not found');
      res.json(
        definitionDetailView(
          entry,
          languageOf(req),
          installedIntegrationService.list(),
          await definitionUpdates()
        )
      );
    }
  );

  // A Markdown companion file of a loaded definition (release notes, README),
  // served from its folder. The registry checks the path grammar and keeps
  // the read inside the folder; a path it does not accept is a 404 like a
  // missing file, so the response never says which paths exist.
  app.get(
    buildServerPath('/api/admin/integrations/catalog/:definitionId/_file'),
    adminAuth,
    async (req, res) => {
      const id = definitionIdOf(req);
      const relPath = companionPathOf(req);
      await integrationRegistry.ensureLoaded();
      if (!integrationRegistry.get(id))
        throw new ServiceError('NOT_FOUND', 'Integration definition not found');
      const text = await integrationRegistry.readCompanion(id, relPath);
      if (text === null) throw new ServiceError('NOT_FOUND', 'Companion file not found');
      res.type('text/markdown; charset=utf-8').send(text);
    }
  );

  // Installations whose definition has a newer version in the marketplace
  // catalog it came from (the dashboard counter and the badges).
  app.get(buildServerPath('/api/admin/integrations/updates'), adminAuth, async (req, res) => {
    await integrationRegistry.ensureLoaded();
    const updates = await definitionUpdates();
    const definitions = [...updates.entries()].map(([id, update]) => ({ id, ...update }));
    const installations = installedIntegrationService
      .list()
      .filter(instance => updates.get(instance.definition)?.compatible)
      .map(instance => ({
        id: instance.id,
        definition: instance.definition,
        definitionVersion: instance.definitionVersion || null,
        latestVersion: updates.get(instance.definition).latestVersion
      }));
    res.json({ definitions, installations, count: installations.length });
  });

  app.post(
    buildServerPath('/api/admin/integrations/catalog/:definitionId/_test'),
    adminAuth,
    async (req, res) => {
      const id = definitionIdOf(req);
      const { testInput, ...body } = req.body || {};
      const payload = { ...body, definition: id, id: body.id || 'draft' };
      const result = await installedIntegrationService.test(payload, {
        language: languageOf(req),
        user: req.user,
        req,
        testInput
      });
      logAudit({
        req,
        action: 'execute',
        resource: 'integration',
        resourceId: payload.id,
        summary: `Tested integration draft of ${id} (${result.success ? 'ok' : 'failed'})`,
        result: result.success ? 'success' : 'failure'
      });
      res.json(result);
    }
  );

  // --- Installed instances -------------------------------------------------

  app.get(buildServerPath('/api/admin/integrations/installed'), adminAuth, async (req, res) => {
    const language = languageOf(req);
    await integrationRegistry.ensureLoaded();
    const updates = await definitionUpdates();
    const instances = installedIntegrationService.list();
    const migrations = await migrationViews(instances);
    const items = [];
    for (const instance of instances) {
      const resolved = await installedIntegrationService.resolve(instance, language);
      items.push(
        instanceView(instance, resolved, language, updates, migrations.get(instance.id) || null)
      );
    }
    res.json({
      items,
      security: installedIntegrationService.security(),
      updatesAvailable: items.filter(item => item.updateAvailable).length
    });
  });

  app.post(buildServerPath('/api/admin/integrations/installed'), adminAuth, async (req, res) => {
    const instance = await installedIntegrationService.create(req.body, {
      language: languageOf(req)
    });
    logAudit({
      req,
      action: 'create',
      resource: 'integration',
      resourceId: instance.id,
      summary: `Installed integration "${instance.id}" from ${instance.definition}`
    });
    logger.info('Integration installed', {
      component: COMPONENT,
      instanceId: instance.id,
      definition: instance.definition,
      admin: adminName(req)
    });
    // Users who asked for this definition and whose groups now allow it.
    await closeRequestsFor(req, instance.definition);
    sendCreated(res, `/api/admin/integrations/installed/${segment(instance.id)}`, instance);
  });

  app.get(buildServerPath('/api/admin/integrations/installed/:id'), adminAuth, async (req, res) => {
    const id = req.params.id;
    assertValidId(id, 'integration');
    const language = languageOf(req);
    const resolved = await installedIntegrationService.resolve(id, language);
    if (!resolved) throw new ServiceError('NOT_FOUND', 'Integration not found');
    // An incompatible definition offers no tools; asking its adapter for
    // actions would run it. Neither does an installation whose migration
    // state withholds them: its values are not for the loaded definition.
    // (`currentActionsOf` lists nothing for those.)
    const { actions, fingerprints } = await currentActionsOf(resolved, language);
    // The complete list: takes the fingerprint baseline once (#2916).
    await observeFingerprints(id, fingerprints);
    const instance = installedIntegrationService.get(id) || resolved.instance;
    const review = reviewStatesOf(instance, fingerprints);
    const updates = await definitionUpdates();
    const migrations = await migrationViews([instance]);
    res.json({
      instance: instanceView(
        instance,
        resolved,
        language,
        updates,
        migrations.get(instance.id) || null
      ),
      values: resolved.values,
      // The model guidance of the installation (#2974): the admin's own, the
      // definition's or what the system sent (MCP `instructions`).
      instructions: instructionsView(resolved, instance, language),
      actions: actions.map(a => ({
        // The admin's texts (#2974): the description the model reads.
        ...withActionOverrides(a, instance, language),
        defaults: undefined,
        parameters: a.parameters,
        sources: undefined,
        // `new` or `changed` since the last admin review, else null (#2916).
        review: review[a.name] || null
      })),
      definition: resolved.definition
        ? definitionDetailView(
            integrationRegistry.get(resolved.definition.id),
            language,
            installedIntegrationService.list(),
            updates
          )
        : null
    });
  });

  app.put(buildServerPath('/api/admin/integrations/installed/:id'), adminAuth, async (req, res) => {
    const id = req.params.id;
    assertValidId(id, 'integration');
    const instance = await installedIntegrationService.update(id, req.body, {
      language: languageOf(req)
    });
    logAudit({
      req,
      action: 'update',
      resource: 'integration',
      resourceId: id,
      summary: `Updated installed integration "${id}"`
    });
    await closeRequestsFor(req, instance.definition);
    res.json(instance);
  });

  /**
   * Tool approval of an installation (#2945): `{ approval: { default?, actions? } | null }`.
   * Changes only this field (the Overview's approval controls).
   */
  app.put(
    buildServerPath('/api/admin/integrations/installed/:id/approval'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      // A body without `approval` is a mistake, not "remove it": only an
      // explicit `null` clears the gate.
      if (!req.body || typeof req.body !== 'object' || !Object.hasOwn(req.body, 'approval')) {
        throw new ServiceError(
          'APPROVAL_REQUIRED_FIELD',
          'The body needs "approval": { default?, actions?, newOrChanged?, content? } or null'
        );
      }
      let instance = await installedIntegrationService.setApproval(id, req.body.approval);
      // Turning approval on takes the fingerprint baseline when there is none
      // yet (#2916): the actions the admin sees now count as reviewed.
      if (instance.approval && !instance.actions?.fingerprints) {
        const language = languageOf(req);
        const resolved = await installedIntegrationService.resolve(id, language);
        const { fingerprints } = await currentActionsOf(resolved, language).catch(() => ({
          fingerprints: {}
        }));
        await observeFingerprints(id, fingerprints);
        instance = installedIntegrationService.get(id) || instance;
      }
      logAudit({
        req,
        action: 'update',
        resource: 'integration',
        resourceId: id,
        summary: `Updated the tool approval of integration "${id}"`
      });
      res.json(instance);
    }
  );

  /**
   * @swagger
   * /api/admin/integrations/installed/{id}/projects:
   *   get:
   *     summary: The projects of a Jira installation the admin's own account can see
   *     description: |
   *       Everybody signs in to Jira with their own account, so the list is the admin's.
   *       What is set per project is `projectSettings` of the installation.
   *     tags:
   *       - Admin
   *       - Integrations
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: "`{ items: [{ key, name, type }], nextCursor, truncated }`"
   *       404:
   *         description: "`INTEGRATION_NOT_FOUND`"
   *       409:
   *         description: "`PROJECTS_NOT_SUPPORTED` (not Jira), `INTEGRATION_AUTH_REQUIRED` (the admin is not connected)"
   *       502:
   *         description: "`UPSTREAM_ERROR`: Jira could not be asked"
   */
  app.get(
    buildServerPath('/api/admin/integrations/installed/:id/projects'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      res.json(await listInstallationProjects(id, req.user));
    }
  );

  /**
   * @swagger
   * /api/admin/integrations/installed/{id}/project-settings:
   *   put:
   *     summary: Set what iHub may do per Jira project
   *     description: |
   *       `{ settings: { defaultAccess?, projects?: { <KEY>: { name?, access?, content? } } } | null }`.
   *       `access` is `write`, `read` or `none`; `content` is `company` or `outside`.
   *       Changes only this field; `null` removes every setting.
   *     tags:
   *       - Admin
   *       - Integrations
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: The stored installation
   *       400:
   *         description: "`INVALID_PROJECT_SETTINGS`"
   *       409:
   *         description: "`PROJECTS_NOT_SUPPORTED`: not a Jira installation"
   */
  app.put(
    buildServerPath('/api/admin/integrations/installed/:id/project-settings'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      if (!req.body || typeof req.body !== 'object' || !Object.hasOwn(req.body, 'settings')) {
        throw new ServiceError(
          'INVALID_PROJECT_SETTINGS',
          'The body needs "settings": { defaultAccess?, projects? } or null'
        );
      }
      requireJiraInstallation(id);
      const instance = await installedIntegrationService.setProjectSettings(id, req.body.settings);
      logAudit({
        req,
        action: 'update',
        resource: 'integration',
        resourceId: id,
        summary: `Updated the project settings of integration "${id}"`
      });
      res.json(instance);
    }
  );

  /**
   * Mark actions as reviewed (#2916): `{ actions?: string[] }`, every current
   * action when absent. Their current fingerprints become the accepted ones,
   * so they are no longer new or changed and `approval.newOrChanged` stops
   * applying to them.
   */
  app.post(
    buildServerPath('/api/admin/integrations/installed/:id/actions/review'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      const names = req.body?.actions;
      if (
        names !== undefined &&
        names !== null &&
        (!Array.isArray(names) ||
          names.length === 0 ||
          names.some(n => typeof n !== 'string' || !n || n.length > 128))
      ) {
        throw new ServiceError('BAD_REQUEST', 'actions must be a non-empty list of action names');
      }
      const language = languageOf(req);
      const resolved = await installedIntegrationService.resolve(id, language);
      if (!resolved) throw new ServiceError('NOT_FOUND', 'Integration not found');
      const { fingerprints } = await currentActionsOf(resolved, language);
      const { instance, reviewed } = await installedIntegrationService.markActionsReviewed(
        id,
        fingerprints,
        Array.isArray(names) ? names : null
      );
      logAudit({
        req,
        action: 'update',
        resource: 'integration',
        resourceId: id,
        summary: `Marked ${Array.isArray(names) ? 'actions' : 'all actions'} of integration "${id}" as reviewed: ${reviewed.join(', ') || '(none listed)'}`
      });
      res.json({ instance, reviewed });
    }
  );

  // --- Action detail, guidance and the test runner (#2974) -----------------

  /** The action name of the route; throws a 400 for an invalid one. */
  function actionNameOf(req) {
    const name = String(req.params.action || '');
    if (!ACTION_NAME_PATTERN.test(name)) {
      throw new ServiceError('BAD_REQUEST', 'Invalid action name');
    }
    return name;
  }

  /**
   * @swagger
   * /api/admin/integrations/installed/{id}/actions/{action}:
   *   get:
   *     summary: Detail of one action of an installed integration
   *     description: |
   *       What the model sees (the tool description and the parameter schema as sent),
   *       the side effect, data flow and approval mode with the source of each (admin
   *       override, definition, MCP annotation, OpenAPI method hint), the model guidance
   *       and example prompts, the apps, workflows and scheduled tasks that bind the
   *       action, its usage in the last 7 days, and the connections a test can run with.
   *     tags:
   *       - Admin
   *       - Integrations
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *         description: Installation id
   *       - in: path
   *         name: action
   *         required: true
   *         schema:
   *           type: string
   *         description: "The action's own name (not the prefixed tool id)"
   *     responses:
   *       200:
   *         description: "`{ success, detail }`"
   *       400:
   *         description: Invalid id or action name
   *       404:
   *         description: Installation or action not found
   */
  app.get(
    buildServerPath('/api/admin/integrations/installed/:id/actions/:action'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      const actionName = actionNameOf(req);
      const language = languageOf(req);
      const resolved = await installedIntegrationService.resolve(id, language);
      if (!resolved) throw new ServiceError('NOT_FOUND', 'Integration not found');
      if (!resolved.definition)
        throw new ServiceError('NOT_FOUND', 'Integration definition not found');
      const detail = await describeAction(resolved, actionName, {
        language,
        platform: configCache.getPlatform() || {}
      });
      if (!detail) throw new ServiceError('NOT_FOUND', 'Action not found');
      res.json(detail);
    }
  );

  /**
   * @swagger
   * /api/admin/integrations/installed/{id}/actions/{action}:
   *   put:
   *     summary: Change the admin override of one action
   *     description: |
   *       Any of `description` (the tool description the model reads), `guidance` (added
   *       to the system prompt while the integration is active), `examples` (example
   *       prompts), each `{ en, de }` or a string, and `sideEffect` / `dataFlow` (trusted
   *       by the approval resolver). A key set to null removes that part of the override;
   *       a key left out keeps it. Audited as an action policy change.
   *     tags:
   *       - Admin
   *       - Integrations
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *       - in: path
   *         name: action
   *         required: true
   *         schema:
   *           type: string
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               description:
   *                 oneOf:
   *                   - type: string
   *                   - type: object
   *               guidance:
   *                 oneOf:
   *                   - type: string
   *                   - type: object
   *               examples:
   *                 type: array
   *               sideEffect:
   *                 type: string
   *                 enum: [read, write, destructive, unknown]
   *               dataFlow:
   *                 type: string
   *                 enum: [internal, external]
   *               activity:
   *                 type: object
   *                 description: >
   *                   What the tool is in the chat and where it looks, for an MCP or
   *                   custom tool that is mislabelled (`null` removes it).
   *                 required: [kind]
   *                 properties:
   *                   kind:
   *                     type: string
   *                     enum: [search, fetch, tool]
   *                   origin:
   *                     type: string
   *                     enum: [project, web, ifinder, iassistant, documents, integration]
   *                   place:
   *                     type: string
   *               untrustedInput:
   *                 type: boolean
   *                 enum: [true]
   *                 description: >
   *                   The action returns content from outside iHub. Only `true` is
   *                   accepted (`null` removes the admin's own mark); it never takes
   *                   away what the tool's data flow or kind already says.
   *     responses:
   *       200:
   *         description: "`{ success, override, detail }`"
   *       400:
   *         description: "`INVALID_OVERRIDE`, an invalid id or action name"
   *       404:
   *         description: Installation or action not found
   */
  app.put(
    buildServerPath('/api/admin/integrations/installed/:id/actions/:action'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      const actionName = actionNameOf(req);
      const language = languageOf(req);
      const resolved = await installedIntegrationService.resolve(id, language);
      if (!resolved) throw new ServiceError('NOT_FOUND', 'Integration not found');
      // Only an action the installation lists can carry an override.
      const before = resolved.definition
        ? await describeAction(resolved, actionName, { language })
        : null;
      if (!before) throw new ServiceError('NOT_FOUND', 'Action not found');
      const { override } = await installedIntegrationService.setActionOverride(
        id,
        actionName,
        req.body || {}
      );
      logAudit({
        req,
        action: 'update',
        resource: 'integration',
        resourceId: id,
        summary: `action.policyChange: override of action "${actionName}" of integration "${id}" set to ${Object.keys(override || {}).join(', ') || '(none)'}`
      });
      const after = await installedIntegrationService.resolve(id, language);
      const detail = await describeAction(after, actionName, {
        language,
        platform: configCache.getPlatform() || {}
      });
      res.json({ override, detail });
    }
  );

  /**
   * @swagger
   * /api/admin/integrations/installed/{id}/actions/{action}/_test:
   *   post:
   *     summary: Run one action without a model (admin test)
   *     description: |
   *       Runs the action through its protocol adapter with the given arguments, as the
   *       acting admin (`connection: me`) or with the installation's shared credential
   *       (`connection: shared`). Answers with the status, the duration, the request as
   *       sent (credential headers, secret keys and resolved secrets redacted), the raw
   *       response (redacted, capped) and the Answer Sources the result produced. An
   *       action that is not a trusted read (write, destructive, unknown, or a read the
   *       MCP server only claims) is refused with 409 `CONFIRMATION_REQUIRED` unless the
   *       body has `confirm: true`. Every run is audited (`action.test`, arguments
   *       redacted). A failed call is a 200 with `result.status` `error` or `timeout`.
   *     tags:
   *       - Admin
   *       - Integrations
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *       - in: path
   *         name: action
   *         required: true
   *         schema:
   *           type: string
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               args:
   *                 type: object
   *                 description: The action's arguments, as the model would send them
   *               connection:
   *                 type: string
   *                 enum: [me, shared]
   *               confirm:
   *                 type: boolean
   *                 description: Required for an action that is not a trusted read
   *     responses:
   *       200:
   *         description: "`{ success, result }`"
   *       400:
   *         description: "`INVALID_ARGUMENTS`, `INVALID_CONNECTION`, an invalid id or action name"
   *       404:
   *         description: "`ACTION_NOT_FOUND`, or the installation is not found"
   *       409:
   *         description: "`CONFIRMATION_REQUIRED`, `ACTION_UNAVAILABLE` or `NOT_RUNNABLE`"
   *       422:
   *         description: "`DEFINITION_MISSING`"
   */
  app.post(
    buildServerPath('/api/admin/integrations/installed/:id/actions/:action/_test'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      const actionName = actionNameOf(req);
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const args = body.args === undefined ? {} : body.args;
      const connection = typeof body.connection === 'string' ? body.connection : undefined;
      try {
        const language = languageOf(req);
        const resolved = await installedIntegrationService.resolve(id, language);
        if (!resolved) throw new ServiceError('NOT_FOUND', 'Integration not found');
        const result = await testAction({
          resolved,
          actionName,
          args,
          connection,
          confirm: body.confirm === true,
          user: req.user,
          language,
          platform: configCache.getPlatform() || {}
        });
        logAudit({
          req,
          action: 'execute',
          resource: 'integration',
          resourceId: id,
          summary: `action.test: "${actionName}" of integration "${id}" as ${result.connection}${result.confirmed ? ' (confirmed ' + result.sideEffect + ')' : ''}: ${result.status} in ${result.durationMs} ms; args ${auditArgs(args)}`,
          result: result.status === 'ok' ? 'success' : 'failure'
        });
        res.json(result);
      } catch (error) {
        if (error instanceof ActionTestError) {
          // A refused test is audited too: an admin tried to run the action.
          logAudit({
            req,
            action: 'execute',
            resource: 'integration',
            resourceId: id,
            summary: `action.test: "${actionName}" of integration "${id}" refused (${error.code}); args ${auditArgs(args)}`,
            result: 'failure'
          });
        }
        throw error;
      }
    }
  );

  /**
   * @swagger
   * /api/admin/integrations/installed/{id}/instructions:
   *   put:
   *     summary: Set the installation's own model guidance
   *     description: |
   *       `{ instructions }` (`{ en, de }` or a string) replaces the definition's
   *       instructions (an MCP server's own, or the connector's guidance) in the system
   *       prompt while the integration is active in a chat. Null or an empty text removes
   *       it, so the definition's apply again.
   *     tags:
   *       - Admin
   *       - Integrations
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               instructions:
   *                 oneOf:
   *                   - type: string
   *                   - type: object
   *     responses:
   *       200:
   *         description: "`{ success, instance }`"
   *       400:
   *         description: "`INVALID_INSTRUCTIONS` or an invalid id"
   *       404:
   *         description: Installation not found
   */
  app.put(
    buildServerPath('/api/admin/integrations/installed/:id/instructions'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      const instance = await installedIntegrationService.setInstructions(
        id,
        req.body?.instructions ?? null
      );
      logAudit({
        req,
        action: 'update',
        resource: 'integration',
        resourceId: id,
        summary: `${instance.instructions ? 'Set' : 'Removed'} the model instructions of integration "${id}"`
      });
      res.json(instance);
    }
  );

  /**
   * @swagger
   * /api/admin/integrations/installed/{id}/skills:
   *   get:
   *     summary: The skills an MCP server offers, with their approval
   *     description: |
   *       Lists the server's skills (MCP Skills extension) through the admin's own
   *       connection, with the status of each: `available`, `approved`, `changed` (the
   *       server serves something else than was approved; it is not loaded until approved
   *       again), `missing` (approved, no longer offered) or `not_approvable` (with a
   *       `reason`: `invalid_name`, `duplicate_name`, `dynamic`).
   *     tags:
   *       - Admin
   *       - Integrations
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: "`{ items: [{ name, description, uri, status, reason?, files?, size?, approvedAt?, approvedBy? }] }`"
   *       404:
   *         description: "`INTEGRATION_NOT_FOUND`"
   *       409:
   *         description: "`SKILLS_NOT_SUPPORTED` (no MCP server, or no skills extension), `INTEGRATION_AUTH_REQUIRED` (a per-user server the admin is not connected to)"
   *       502:
   *         description: "`UPSTREAM_ERROR`: the server could not be asked"
   */
  app.get(
    buildServerPath('/api/admin/integrations/installed/:id/skills'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      res.json(await listInstallationSkills(id, req.user));
    }
  );

  /**
   * @swagger
   * /api/admin/integrations/installed/{id}/skill-files:
   *   get:
   *     summary: One file of a server skill, to review it before approving
   *     description: |
   *       Reads the file through the admin's own connection, verified against the server's
   *       current listing and never cached. A file the server sends as bytes only has no
   *       `text`; a text longer than 512 KB is cut and marked `truncated`.
   *     tags:
   *       - Admin
   *       - Integrations
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *       - in: query
   *         name: skillName
   *         required: true
   *         schema:
   *           type: string
   *       - in: query
   *         name: path
   *         required: true
   *         schema:
   *           type: string
   *         description: "Path relative to the skill root, e.g. `SKILL.md`"
   *       - in: query
   *         name: digest
   *         required: true
   *         schema:
   *           type: string
   *         description: "The skill's `digest` from the listing the admin is reviewing"
   *     responses:
   *       200:
   *         description: "`{ path, size, text?, truncated? }`"
   *       400:
   *         description: "`BAD_REQUEST`: no skill name, path or digest"
   *       404:
   *         description: "`INTEGRATION_NOT_FOUND`, `SERVER_SKILL_NOT_FOUND`"
   *       409:
   *         description: "`SKILL_LISTING_CHANGED`, `SKILLS_NOT_SUPPORTED`, `INTEGRATION_AUTH_REQUIRED`"
   *       502:
   *         description: "`SKILL_UNREADABLE`, `UPSTREAM_ERROR`"
   */
  app.get(
    buildServerPath('/api/admin/integrations/installed/:id/skill-files'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      const { skillName, path: filePath, digest } = req.query;
      if (typeof skillName !== 'string' || !SKILL_NAME_PATTERN.test(skillName)) {
        throw new ServiceError('BAD_REQUEST', 'Invalid skill name', { details: { skillName } });
      }
      if (typeof filePath !== 'string' || !filePath || filePath.length > 2048) {
        throw new ServiceError('BAD_REQUEST', 'A file path is required', {
          details: { path: filePath ?? null }
        });
      }
      if (typeof digest !== 'string' || !digest || digest.length > 256) {
        throw new ServiceError('BAD_REQUEST', 'The digest of the listed skill is required', {
          details: { digest: digest ?? null }
        });
      }
      // The path only selects a file the server's listing names; nothing is read from disk.
      res.json(
        await readInstallationSkillFile(id, skillName, filePath, req.user, undefined, { digest })
      );
    }
  );

  /** The skill name of a path, refused unless it is one. */
  const skillNameParam = req => {
    const name = req.params.skillName;
    if (!SKILL_NAME_PATTERN.test(name)) {
      throw new ServiceError('BAD_REQUEST', 'Invalid skill name', { details: { skillName: name } });
    }
    return name;
  };

  /**
   * @swagger
   * /api/admin/integrations/installed/{id}/skill-approvals/{skillName}:
   *   put:
   *     summary: Approve a skill of an MCP server
   *     description: |
   *       Approves the skill the admin reviewed: the body names the `digest` of its item
   *       in the listing, and a skill the server changed since is refused
   *       (`SKILL_LISTING_CHANGED`). Each file is read and verified first. A chat loads the
   *       skill only while the server serves exactly what was approved.
   *     tags:
   *       - Admin
   *       - Integrations
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *       - in: path
   *         name: skillName
   *         required: true
   *         schema:
   *           type: string
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [digest]
   *             properties:
   *               digest:
   *                 type: string
   *                 description: "The `digest` of the skill's item the admin reviewed"
   *     responses:
   *       200:
   *         description: "The skill's item, `status: approved`"
   *       400:
   *         description: "`BAD_REQUEST`: not a skill name"
   *       404:
   *         description: "`INTEGRATION_NOT_FOUND`, `SERVER_SKILL_NOT_FOUND`"
   *       409:
   *         description: "`SKILLS_NOT_SUPPORTED`, `SKILL_NOT_APPROVABLE`, `SKILL_LISTING_CHANGED`, `INTEGRATION_AUTH_REQUIRED`"
   *       502:
   *         description: "`SKILL_UNREADABLE`, `UPSTREAM_ERROR`"
   *   delete:
   *     summary: Withdraw the approval of a server skill
   *     tags:
   *       - Admin
   *       - Integrations
   *     security:
   *       - adminAuth: []
   *     responses:
   *       204:
   *         description: Withdrawn
   *       404:
   *         description: "`INTEGRATION_NOT_FOUND`, `SERVER_SKILL_NOT_FOUND` (not approved)"
   */
  app.put(
    buildServerPath('/api/admin/integrations/installed/:id/skill-approvals/:skillName'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      const name = skillNameParam(req);
      const digest = req.body?.digest;
      if (typeof digest !== 'string' || !digest) {
        throw new ServiceError('VALIDATION_FAILED', 'The body needs the reviewed "digest"', {
          details: { field: 'digest' }
        });
      }
      const item = await approveInstallationSkill(id, name, req.user, {}, { digest });
      logAudit({
        req,
        action: 'update',
        resource: 'integration',
        resourceId: id,
        summary: `Approved the skill "${name}" of integration "${id}"`
      });
      res.json(item);
    }
  );

  app.delete(
    buildServerPath('/api/admin/integrations/installed/:id/skill-approvals/:skillName'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      const name = skillNameParam(req);
      await revokeInstallationSkill(id, name);
      logAudit({
        req,
        action: 'update',
        resource: 'integration',
        resourceId: id,
        summary: `Withdrew the approval of the skill "${name}" of integration "${id}"`
      });
      res.status(204).end();
    }
  );

  app.delete(
    buildServerPath('/api/admin/integrations/installed/:id'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      await installedIntegrationService.remove(id);
      logAudit({
        req,
        action: 'delete',
        resource: 'integration',
        resourceId: id,
        summary: `Uninstalled integration "${id}"`
      });
      res.status(204).end();
    }
  );

  for (const [suffix, enabled] of [
    ['_enable', true],
    ['_disable', false]
  ]) {
    app.post(
      buildServerPath(`/api/admin/integrations/installed/:id/${suffix}`),
      adminAuth,
      async (req, res) => {
        const id = req.params.id;
        assertValidId(id, 'integration');
        const instance = await installedIntegrationService.setEnabled(id, enabled);
        logAudit({
          req,
          action: 'toggle',
          resource: 'integration',
          resourceId: id,
          summary: `${enabled ? 'Enabled' : 'Disabled'} integration "${id}"`
        });
        if (enabled) await closeRequestsFor(req, instance.definition);
        res.json(instance);
      }
    );
  }

  // --- Definition migrations (versioning concept §3) -----------------------

  /**
   * @swagger
   * /api/admin/integrations/installed/{id}/_migrate:
   *   post:
   *     summary: Run the definition migration of an installation
   *     description: |
   *       Brings the installation (install values, action policy, the bindings of the apps
   *       that bind it) from its `definitionVersion` to the loaded definition with the
   *       definition's declarative migrations, after taking a backup. Also re-runs a
   *       migration that failed. A pending installation with no migration between the
   *       versions only gets the new version stamped.
   *     tags:
   *       - Admin
   *       - Integrations
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *         description: Installation id
   *     responses:
   *       200:
   *         description: Migrated, stamped or already current; `logEntry` is null when nothing ran
   *       404:
   *         description: Installation not found (`NOT_FOUND`)
   *       409:
   *         description: >
   *           `MIGRATION_LOCKED` (another migration of the installation runs),
   *           `MIGRATION_NOT_APPLICABLE` (needs a review, or a downgrade),
   *           `MIGRATION_LOCK_LOST` or `MIGRATION_CONFLICT` (try again)
   *       422:
   *         description: >
   *           `MIGRATION_FAILED` with `reason`, `logEntry` and the installation now
   *           `migrationFailed`; `DEFINITION_MISSING`; `INCOMPATIBLE_DEFINITION`
   */
  app.post(
    buildServerPath('/api/admin/integrations/installed/:id/_migrate'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      try {
        const outcome = await definitionMigrationRunner.migrate(id, {
          by: adminName(req),
          trigger: 'manual'
        });
        logAudit({
          req,
          action: 'update',
          resource: 'integration',
          resourceId: id,
          summary: `Migrated integration "${id}" (${outcome.result})`
        });
        res.json({
          result: outcome.result,
          logEntry: outcome.logEntry,
          instance: await migratedView(id, req)
        });
      } catch (error) {
        if (error instanceof IntegrationError && error.code === 'MIGRATION_FAILED') {
          logAudit({
            req,
            action: 'update',
            resource: 'integration',
            resourceId: id,
            summary: `Migration of integration "${id}" failed`,
            result: 'failure'
          });
        }
        throw await migrationFailure(error, id, req);
      }
    }
  );

  /**
   * @swagger
   * /api/admin/integrations/installed/{id}/_restore:
   *   post:
   *     summary: Restore a backup of an installation
   *     description: |
   *       For an installation whose migration failed or that needs a review. Without
   *       `backup`, takes the newest backup of the loaded definition's version
   *       (`needsReview`) or the newest backup taken before a migration
   *       (`migrationFailed`). Restores the installation's entry, the bindings of its
   *       apps and, when the backup holds the definition folder of another version, the
   *       definition and its marketplace manifest entry.
   *     tags:
   *       - Admin
   *       - Integrations
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *     requestBody:
   *       required: false
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               backup:
   *                 type: string
   *                 description: A backup id from `migration.backups`
   *     responses:
   *       200:
   *         description: Restored; `backup` names the backup, `logEntry` the log entry
   *       400:
   *         description: Invalid id or backup id
   *       404:
   *         description: "`NOT_FOUND` or `BACKUP_NOT_FOUND`"
   *       409:
   *         description: "`RESTORE_NOT_APPLICABLE` or `MIGRATION_LOCKED`"
   *       422:
   *         description: "`BACKUP_INVALID` or `DEFINITION_MISSING`"
   */
  app.post(
    buildServerPath('/api/admin/integrations/installed/:id/_restore'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      const backup = req.body?.backup;
      if (backup !== undefined && backup !== null) assertValidId(backup, 'backup');
      try {
        const outcome = await definitionMigrationRunner.restore(id, {
          backup: backup || undefined,
          by: adminName(req)
        });
        logAudit({
          req,
          action: 'update',
          resource: 'integration',
          resourceId: id,
          summary: `Restored backup ${outcome.backup.id} of integration "${id}"`
        });
        res.json({
          backup: outcome.backup,
          logEntry: outcome.logEntry,
          instance: await migratedView(id, req)
        });
      } catch (error) {
        throw await migrationFailure(error, id, req);
      }
    }
  );

  /**
   * @swagger
   * /api/admin/integrations/installed/{id}/_revert:
   *   post:
   *     summary: Revert an installation to a backup the admin picked
   *     description: |
   *       Offered in every state, to any backup of the installation listed in
   *       `migration.backups` (including the ones kept at each migration boundary of a
   *       multi-step update). Puts back, together and under the installation's lock,
   *       the definition folder of the backup's version (when it is not the loaded
   *       one), the installation's entry, the binding keys of its apps and the
   *       definition's marketplace manifest entry; the files are merged, so unrelated
   *       changes made since stay. The current state is backed up first (`pre-restore`).
   *       Other installations of the definition follow a changed folder like after a
   *       restore. Credentials are never touched.
   *     tags:
   *       - Admin
   *       - Integrations
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [backup]
   *             properties:
   *               backup:
   *                 type: string
   *                 description: A backup id from `migration.backups`
   *     responses:
   *       200:
   *         description: 'Reverted; `backup` names the backup, `logEntry` the log entry (`result: reverted`)'
   *       400:
   *         description: "Invalid id, or no backup named (`BACKUP_REQUIRED`)"
   *       404:
   *         description: "`NOT_FOUND` or `BACKUP_NOT_FOUND`"
   *       409:
   *         description: "`MIGRATION_LOCKED`, `MIGRATION_LOCK_LOST` or `MIGRATION_CONFLICT`"
   *       422:
   *         description: "`REVERT_DEFINITION_MISSING` (the backup holds no definition of its version and another version is loaded), `BACKUP_INVALID` or `DEFINITION_MISSING`"
   */
  app.post(
    buildServerPath('/api/admin/integrations/installed/:id/_revert'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      const backup = req.body?.backup;
      if (backup === undefined || backup === null || backup === '') {
        throw new ServiceError('BACKUP_REQUIRED', 'A revert names the backup to go back to');
      }
      assertValidId(backup, 'backup');
      try {
        const outcome = await definitionMigrationRunner.revert(id, {
          backup,
          by: adminName(req)
        });
        logAudit({
          req,
          action: 'update',
          resource: 'integration',
          resourceId: id,
          summary: `Reverted integration "${id}" to backup ${outcome.backup.id} (v${outcome.backup.representedVersion})`
        });
        res.json({
          backup: outcome.backup,
          logEntry: outcome.logEntry,
          instance: await migratedView(id, req)
        });
      } catch (error) {
        throw await migrationFailure(error, id, req);
      }
    }
  );

  /**
   * @swagger
   * /api/admin/integrations/installed/{id}/_adopt:
   *   post:
   *     summary: Adopt the loaded definition version for an installation that needs a review
   *     description: |
   *       The admin asserts that the stored values fit the loaded definition. They are
   *       validated like the result of a migration (install values with the definition's
   *       defaults, action names of the policy and the app bindings, scopes); only then
   *       is `definitionVersion` stamped and the state cleared.
   *     tags:
   *       - Admin
   *       - Integrations
   *     security:
   *       - adminAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: Adopted
   *       404:
   *         description: Installation not found (`NOT_FOUND`)
   *       409:
   *         description: "`ADOPT_NOT_APPLICABLE` (not `needsReview`) or `MIGRATION_LOCKED`"
   *       422:
   *         description: "`ADOPT_INVALID` (`details` lists the problems), `DEFINITION_MISSING` or `INCOMPATIBLE_DEFINITION`"
   */
  app.post(
    buildServerPath('/api/admin/integrations/installed/:id/_adopt'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      try {
        const outcome = await definitionMigrationRunner.adopt(id, { by: adminName(req) });
        logAudit({
          req,
          action: 'update',
          resource: 'integration',
          resourceId: id,
          summary: `Adopted definition version ${outcome.instance.definitionVersion} for integration "${id}"`
        });
        res.json({ logEntry: outcome.logEntry, instance: await migratedView(id, req) });
      } catch (error) {
        throw await migrationFailure(error, id, req);
      }
    }
  );

  // --- Per-user connections (installations that sign every user in) --------

  app.get(
    buildServerPath('/api/admin/integrations/installed/:id/connections'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      const found = await adapterFor(id);
      const connections = found.adapter?.listConnections
        ? await found.adapter.listConnections(found.resolved.instance)
        : [];
      res.json({ items: connections });
    }
  );

  app.delete(
    buildServerPath('/api/admin/integrations/installed/:id/connections/:userId'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      // A store key, never a path: the token store maps ids outside its
      // file-name allowlist to a hashed storage id itself.
      const userId = String(req.params.userId || '');
      if (!userId || userId.length > 256) throw new ServiceError('BAD_REQUEST', 'Invalid userId');
      const found = await adapterFor(id);
      if (!found.adapter?.disconnectUser) {
        throw new ServiceError('BAD_REQUEST', 'This integration has no per-user connections');
      }
      const result = await found.adapter.disconnectUser(found.resolved.instance, userId, {
        req
      });
      if (!result?.removed) throw new ServiceError('NOT_FOUND', 'Connection not found');
      logAudit({
        req,
        action: 'delete',
        resource: 'integration',
        resourceId: id,
        summary: `Disconnected user "${userId}" from integration "${id}"`
      });
      res.json({ ...result });
    }
  );

  // Forget iHub's OAuth client registration at the authorization server, so
  // the next sign-in registers afresh (the recovery path when the server no
  // longer knows the client). Users' tokens stay; a refresh with the old
  // client fails and asks them to connect again.
  app.post(
    buildServerPath('/api/admin/integrations/installed/:id/registration/_reset'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      const found = await adapterFor(id);
      const done = found.adapter?.resetRegistration
        ? await found.adapter.resetRegistration(found.resolved.instance)
        : false;
      if (!done)
        throw new ServiceError('BAD_REQUEST', 'This integration has no OAuth client registration');
      logAudit({
        req,
        action: 'update',
        resource: 'integration',
        resourceId: id,
        summary: `Reset the OAuth client registration of integration "${id}"`
      });
      res.status(204).end();
    }
  );

  app.post(
    buildServerPath('/api/admin/integrations/installed/:id/_test'),
    adminAuth,
    async (req, res) => {
      const id = req.params.id;
      assertValidId(id, 'integration');
      const existing = installedIntegrationService.get(id);
      if (!existing) throw new ServiceError('NOT_FOUND', 'Integration not found');
      const { testInput, ...body } = req.body || {};
      const payload = Object.keys(body).length ? { ...body, id } : existing;
      const result = await installedIntegrationService.test(payload, {
        language: languageOf(req),
        user: req.user,
        req,
        testInput
      });
      logAudit({
        req,
        action: 'execute',
        resource: 'integration',
        resourceId: id,
        summary: `Tested integration "${id}" (${result.success ? 'ok' : 'failed'})`,
        result: result.success ? 'success' : 'failure'
      });
      res.json(result);
    }
  );
}
