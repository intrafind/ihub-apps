// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { uvThreadpoolSize } from '../threadpool.js';
import express from 'express';
import http from 'node:http';
import https from 'node:https';
import cluster from 'node:cluster';
import { loadJson } from '../configLoader.js';
import { getRootDir } from '../pathUtils.js';
import configCache from '../configCache.js';
import logger from '../utils/logger.js';
import { attachStickyWorker } from '../clusterSticky.js';
import { initWorkerBus } from '../clusterBus.js';
import { confirmUpdateOnStartup } from '../services/updateService.js';
import { initSystemResources } from '../services/systemResources.js';
import activityTracker from '../telemetry/ActivityTracker.js';
import projectActivityTracker from '../telemetry/ProjectActivityTracker.js';
import { registerConfigReloadHooks } from '../configReloadHooks.js';
import { attachRealtimeTranscription } from '../websocket/realtimeTranscription.js';
import { setDefaultLanguage } from '../../shared/localize.js';
import { initTelemetry } from '../telemetry.js';
import { setupMiddleware } from '../middleware/setup.js';
import errorHandler, { captureRouteMount } from '../middleware/errorHandler.js';
import { validateApiKeys, cleanupInactiveClients } from '../serverHelpers.js';
import {
  getProxyConfig,
  redactUrlSecrets,
  warnSsrfTrustViaTlsWhitelist
} from '../utils/httpConfig.js';
import {
  getBasePath,
  basePathDetectionMiddleware,
  basePathValidationMiddleware
} from '../utils/basePath.js';
import config from '../config.js';
import { describeWorkerSizing } from '../utils/workerSizing.js';
import { registerAllRoutes } from './routes.js';
import { shutdown } from './shutdown.js';
import { buildHttpsOptions, httpsCertificateSource } from './httpsOptions.js';
import { prepareContents, bootstrapStorageOrExit, initMasterKeyOrExit } from './bootstrap.js';

// Enable port reuse to avoid EADDRINUSE errors on quick restarts.
// This allows the server to use a port that is in TIME_WAIT state (which can
// happen if the server is restarted quickly). Only applied when creating
// HTTP/HTTPS servers directly.
const serverOptions = {
  ...(process.platform === 'darwin' ? { reuseAddr: true, reusePort: true } : {})
};

/**
 * Load `platform.json`, bring storage, telemetry, the activity tracker and the
 * encryption keys up. Everything that keeps durable state comes after this.
 *
 * @returns {Promise<Object>} the raw platform config (`{}` when it cannot be read)
 */
async function initFoundations() {
  let platformConfig = {};
  try {
    platformConfig = await loadJson('config/platform.json');
    if (platformConfig?.defaultLanguage) {
      setDefaultLanguage(platformConfig.defaultLanguage);
    }
  } catch (error) {
    logger.error({
      component: 'Server',
      message: 'Failed to load platform configuration',
      error: error.message,
      stack: error.stack
    });
  }

  // Bring the storage provider up in every worker, before anything that keeps
  // durable state can be asked for it. The provider is mandatory (filesystem is
  // the default): a broken `storage` block or a provider that cannot start is a
  // configuration error like an invalid platform.json, and the worker refuses
  // to start instead of serving with state that is lost on restart.
  await bootstrapStorageOrExit(platformConfig);

  // Initialize OpenTelemetry SDK. We do this in its own try/catch because a
  // failure here (e.g. invalid OTLP endpoint, missing exporter package) must
  // not stop the rest of the worker - including the activity tracker - from
  // starting.
  try {
    await initTelemetry(platformConfig?.telemetry || {});
  } catch (error) {
    logger.error({
      component: 'Server',
      message: 'Failed to initialize telemetry',
      error: error.message,
      stack: error.stack
    });
  }

  // Activity tracker drives the active-users / active-chats observable gauges
  // AND the periodic activity-summary log line. The log line works even when
  // OTel itself is broken, so configure it unconditionally and in its own
  // try/catch.
  try {
    const { default: activityTracker } = await import('../telemetry/ActivityTracker.js');
    activityTracker.configure(platformConfig?.telemetry?.activitySummary || {});
  } catch (error) {
    logger.error({
      component: 'Server',
      message: 'Failed to configure activity tracker',
      error: error.message,
      stack: error.stack
    });
  }

  // Log application version information
  const { logVersionInfo } = await import('../utils/versionHelper.js');
  logVersionInfo();

  // Write down which version is running and keep the one it replaced, so What's New can mark
  // every release an upgrade brought in — not just the one being run. Idempotent and never
  // throws, so every worker may call it (see installedVersionStore).
  const { recordInstalledVersion } = await import('../utils/installedVersionStore.js');
  await recordInstalledVersion();

  // The master key comes first and is mandatory: without a key that is still
  // there after a restart, every secret, token and encrypted file saved now
  // would be unreadable later. So the worker refuses to start instead.
  const tokenStorageService = (await import('../services/TokenStorageService.js')).default;
  await initMasterKeyOrExit(tokenStorageService);

  // JWT secret and signing keys for token signing
  try {
    await tokenStorageService.initializeJwtSecret();
    await tokenStorageService.initializeRSAKeyPair();
    // Project text (uploads, picked documents) is encrypted under that key;
    // the pipeline, the reader and the reconciler come up once it exists.
    const { bootstrapProjects } = await import('../services/projects/bootstrap.js');
    await bootstrapProjects();
  } catch (error) {
    logger.error('Failed to initialize the JWT secret, signing keys or projects', {
      component: 'Server',
      error
    });
    logger.warn('Encrypted API keys, tokens, or JWT authentication may not work properly', {
      component: 'Server'
    });
  }
  return platformConfig;
}

/**
 * Load the configuration cache and the installed integrations, and follow config
 * changes other workers announce. Must stay after `bootstrapStorage`: the cache
 * reads through the provider and subscribes to its change stream.
 */
async function initConfigCache() {
  // Initialize configuration cache for optimal performance. This must stay
  // after `bootstrapStorage`: the cache reads every config file through the
  // provider and subscribes to the provider's change stream as it starts, and
  // with no provider up it would fall back to the filesystem for the whole
  // boot and follow nothing afterwards.
  try {
    await configCache.initialize();
    // Set configCache reference in logger after initialization
    logger.setConfigCache(configCache);
    // Reconfigure logger to pick up logging settings from platform config
    logger.reconfigureLogger();
    // Installed integrations (#3061): load the definition catalog and offer
    // their scopes (publishers, search profiles) to the chat from the start.
    try {
      const { default: integrationRegistry, INTEGRATIONS_CONFIG_KEY } =
        await import('../services/integrations/definitions/IntegrationRegistry.js');
      const { syncIntegrationScopeProviders } =
        await import('../services/integrations/integrationTools.js');
      const { registerConfigChangeHook, ALL_ENTRIES } = await import('../configSync.js');
      const { invalidate } =
        await import('../services/integrations/protocols/openapi/OpenApiAdapter.js');
      const { notifyDefinitionsChanged } =
        await import('../services/integrations/protocols/index.js');
      // Another worker installed, changed or removed an integration or a
      // definition: refresh what this worker derives from them — the cached
      // OpenAPI schemas, the MCP client manager's server configs (the MCP
      // adapter's `onChanged`), the scope providers. Registered before the
      // first load, so a load that fails here still leaves this worker
      // following later changes.
      registerConfigChangeHook(async ({ entries }) => {
        if (!entries.includes(INTEGRATIONS_CONFIG_KEY) && !entries.includes(ALL_ENTRIES)) return;
        await integrationRegistry.reload();
        invalidate();
        await notifyDefinitionsChanged();
        await syncIntegrationScopeProviders();
      });
      // The built-in native connectors (iFinder, iAssistant) register
      // themselves on import; definitions that name them load next.
      await import('../services/integrations/protocols/native/connectors/register.js');
      await integrationRegistry.reload();
      await syncIntegrationScopeProviders();
    } catch (error) {
      logger.warn({
        component: 'Server',
        message: 'Installed integrations could not be initialized',
        error: error.message
      });
    }
  } catch (error) {
    logger.error({
      component: 'Server',
      message: 'Failed to initialize configuration cache',
      error: error.message,
      stack: error.stack
    });
    logger.warn({
      component: 'Server',
      message: 'Server will continue with file-based configuration loading'
    });
  }

  // Follow config changes announced by other workers into the subsystems that
  // keep their own derived state (logger, telemetry, MCP clients). Registered
  // after the cache is loaded so each watcher's baseline is the current config.
  registerConfigReloadHooks();

  // Compile the guardrails now: that loads the entity models they read with.
  try {
    const { getCompiledGuardrails } = await import('../services/guardrails/guardrailConfig.js');
    getCompiledGuardrails();
  } catch (error) {
    logger.warn({
      component: 'Server',
      message: 'Guardrails could not be compiled at the start',
      error: error?.code || error?.name
    });
  }
}

/**
 * Log the outbound proxy configuration, with credentials redacted.
 */
function logProxyConfig() {
  // Log proxy configuration if configured
  try {
    const proxyConfig = getProxyConfig();
    if (proxyConfig.enabled && (proxyConfig.http || proxyConfig.https)) {
      logger.info({
        component: 'Server',
        message: '🌐 Proxy configuration active',
        // Redacted: a proxy URL may carry basic-auth credentials.
        http: proxyConfig.http ? redactUrlSecrets(proxyConfig.http) : '(not set)',
        https: proxyConfig.https ? redactUrlSecrets(proxyConfig.https) : '(not set)',
        noProxy: proxyConfig.noProxy.length > 0 ? proxyConfig.noProxy.join(',') : '(not set)',
        urlPatterns:
          proxyConfig.urlPatterns?.length > 0 ? proxyConfig.urlPatterns : '(all URLs proxied)'
      });
    } else if (!proxyConfig.enabled) {
      logger.info({
        component: 'Server',
        message: 'Proxy is explicitly disabled'
      });
    }
  } catch (error) {
    logger.warn({
      component: 'Server',
      message: 'Failed to read proxy configuration',
      error: error.message
    });
  }
}

/**
 * Start what runs beside the HTTP server: disk and usage monitors, the audit
 * cleanup, and the MCP and A2A client managers. The singletons run once per
 * cluster; the client managers run in every worker.
 *
 * @param {boolean} ownsClusterSingletons - whether this worker is the one that owns them
 */
async function startBackgroundServices(ownsClusterSingletons) {
  // Log when a disk iHub writes to runs low. Once per cluster, or every
  // worker would log the same line.
  if (ownsClusterSingletons) {
    try {
      const { startStorageMonitor } = await import('../services/storageMonitor.js');
      const { getStorageSnapshot, getMonitoredPaths, getLogFilePath } =
        await import('../services/systemResources.js');
      startStorageMonitor({
        getSnapshot: () =>
          getStorageSnapshot(
            getMonitoredPaths({ logFile: getLogFilePath(configCache.getPlatform?.() || {}) })
          )
      });
    } catch (error) {
      logger.warn('Failed to start disk space monitor', { component: 'Server', error });
    }
  }

  // Start usage rollup scheduler
  if (ownsClusterSingletons) {
    try {
      const { startRollupScheduler } = await import('../services/UsageAggregator.js');
      startRollupScheduler(() => configCache.getPlatform?.()?.usageTracking || {});
    } catch (error) {
      logger.warn('Failed to start usage rollup scheduler', { component: 'Server', error });
    }
  }

  // Initialise the MCP client manager from the installed MCP integrations.
  // Every worker needs its own initialized manager to serve tool calls it
  // handles, so it always runs; only the eager background `connectAll()` is
  // singleton-gated; workers that skip it still connect lazily on first use
  // (tools/list retries on miss). Failure is non-fatal — the rest of iHub
  // keeps working even if outbound MCP discovery is broken.
  try {
    const { initializeMcpFromInstallations } =
      await import('../services/integrations/protocols/mcp/manager.js');
    await initializeMcpFromInstallations({ connect: ownsClusterSingletons });
  } catch (error) {
    logger.warn('Failed to initialise MCP client manager', { component: 'Server', error });
  }

  // Initialise the A2A client manager (remote A2A agents as tools) from the
  // installed A2A integrations, on every worker; the singleton worker fetches
  // the Agent Cards in the background, the others lazily on first use. Failure
  // is non-fatal.
  try {
    const { initializeA2aFromInstallations } =
      await import('../services/integrations/protocols/a2a/manager.js');
    await initializeA2aFromInstallations({ warmUp: ownsClusterSingletons });
  } catch (error) {
    logger.warn('Failed to initialise A2A client manager', { component: 'Server', error });
  }

  // What a run of an agent says about the agent, on every worker that runs one.
  try {
    const { watchAgentRuns } = await import('../services/agents/agentHealth.js');
    watchAgentRuns();
  } catch (error) {
    logger.warn('The runs of agents are not watched for problems', { component: 'Server', error });
  }

  // Start audit log cleanup scheduler
  if (ownsClusterSingletons) {
    try {
      const { startAuditCleanupScheduler } = await import('../services/AuditLogService.js');
      const platform = configCache.getPlatform ? configCache.getPlatform() : {};
      startAuditCleanupScheduler(platform?.audit || {});
    } catch (error) {
      logger.warn('Failed to start audit log cleanup scheduler', { component: 'Server', error });
    }
    try {
      const { startAgentChangesCleanup } = await import('../services/agents/agentChanges.js');
      startAgentChangesCleanup();
    } catch (error) {
      logger.warn('Failed to start the cleanup of the agent change record', {
        component: 'Server',
        error
      });
    }
  }
}

/**
 * Create the HTTP (or HTTPS, when `SSL_KEY` and `SSL_CERT`, or `SSL_PFX`, are set) server,
 * attach the realtime transcription socket and start listening, or hand
 * connections over from a sticky-routing primary.
 *
 * @param {import('express').Express} app
 * @param {{stickyRouting: boolean}} options
 * @returns {Promise<import('node:http').Server>}
 */
async function createAndListen(app, { stickyRouting }) {
  const PORT = config.PORT;
  const HOST = config.HOST;
  // Check for SSL configuration
  let server;
  if (httpsCertificateSource(config)) {
    try {
      // Import synchronous file system operations for SSL cert loading
      const fsSync = await import('node:fs');

      // PEM files or a PKCS#12 (PFX) bundle, plus the optional CA certificate
      const { options: tlsOptions, certPath } = buildHttpsOptions(config, {
        readFile: path => fsSync.readFileSync(path),
        logger
      });
      const httpsOptions = {
        ...tlsOptions,
        // Add macOS-specific options for socket reuse
        ...(process.platform === 'darwin' ? serverOptions : {})
      };

      // Create HTTPS server
      server = https.createServer(httpsOptions, app);
      logger.info({
        component: 'Server',
        message: 'Starting HTTPS server',
        certPath
      });
    } catch (error) {
      logger.error({
        component: 'Server',
        message: 'Error setting up HTTPS server',
        error: error.message,
        stack: error.stack
      });
      logger.info({
        component: 'Server',
        message: 'Falling back to HTTP server'
      });
      server = http.createServer(serverOptions, app);
    }
  } else {
    // Create regular HTTP server with socket reuse options
    server = http.createServer(serverOptions, app);
    logger.info({
      component: 'Server',
      message: 'Starting HTTP server (no SSL configuration provided)'
    });
  }

  // Attach the realtime speech-to-text WebSocket handler. Works in both
  // single-process and sticky-cluster worker modes — WS upgrades ride the same
  // TCP connection the primary hands to the worker, so no extra coordination is
  // needed.
  attachRealtimeTranscription(server);

  if (cluster.isWorker && stickyRouting) {
    // Inside a sticky cluster the primary owns the public port; this worker
    // only receives already-accepted connections via IPC.
    attachStickyWorker(server);
    logger.info({
      component: 'Server',
      message: 'Worker ready for sticky connections',
      pid: process.pid,
      workerIndex: process.env.WORKER_INDEX ?? 'unknown'
    });
  } else {
    // Single-process mode (WORKERS=1), or a round-robin cluster worker: bind
    // the port directly. In the cluster case `listen` goes through the cluster
    // module, which shares the primary's socket rather than opening a second
    // one, so all workers can use the same port.
    server.listen(PORT, HOST, () => {
      const protocol = server instanceof https.Server ? 'https' : 'http';

      logger.info({
        component: 'Server',
        message: 'Server is listening on all interfaces',
        protocol,
        bindAddress: HOST,
        port: PORT,
        uvThreadpoolSize
      });

      if (HOST === '0.0.0.0' || HOST === '::') {
        logger.info({
          component: 'Server',
          message: 'Access the application at one of these URLs:',
          urls: [
            `${protocol}://localhost:${PORT}`,
            `${protocol}://127.0.0.1:${PORT}`,
            "(or use your machine's hostname/IP address)"
          ]
        });
        logger.warn({
          component: 'Server',
          message: '⚠️  IMPORTANT: Do not access via http://0.0.0.0:* in your browser',
          reason: 'Browsers will reject cookies from 0.0.0.0, causing authentication to fail',
          recommendation: 'Always use localhost, 127.0.0.1, or your actual hostname'
        });
      } else {
        logger.info({
          component: 'Server',
          message: 'Access the application at',
          url: `${protocol}://${HOST}:${PORT}`
        });
      }
      // Single-process mode only; under clustering the primary confirms.
      if (!cluster.isWorker) confirmUpdateOnStartup();
    });
  }
  return server;
}

/**
 * Workflow recovery and trigger initialisation on boot, then the scheduler.
 * Order matters:
 *   1. Attach the engine to the TriggerManager (this acquires the
 *      cross-process scheduler lock).
 *   2. Rescan the execution records: recover anything that exists only as a
 *      checkpoint and mark whatever the previous process left `running` as
 *      failed. Before the resume in step 5, exactly as it has always been —
 *      a run that resumes is set back to `running` by the engine. This used
 *      to run un-gated in every worker, which is safe only while each
 *      worker has its own registry; now the records are shared, so it is
 *      owner-gated like the two steps below.
 *   3. Cancel the unfinished runs of the removed Agent Factory (reason
 *      `AGENT_FACTORY_REMOVED`), so none of them is resumed below (owner-gated).
 *   4. End the other unfinished runs of the removed workflow engine as failed
 *      (reason `WORKFLOW_FORMAT_REMOVED`, owner-gated).
 *   5. Resume runs interrupted by the previous process from their last
 *      checkpoint (only the scheduler-lock owner does this).
 *   6. Orphan-sweep whatever could NOT be resumed, marking it failed. Also
 *      owner-gated: resume + sweep run in the SAME process so the sweeper's
 *      in-memory activeStates guard authoritatively skips just-resumed runs.
 *      A non-owner worker must not sweep — it would clobber the owner's runs.
 *   7. Register schedule/webhook triggers.
 *
 * The scheduler starts after the workflow block, so the engine is attached before
 * the first schedule trigger can fire.
 */
async function recoverWorkflowsAndStartScheduler() {
  try {
    const { loadWorkflows, markInterruptedExecutionsFailed } =
      await import('../routes/workflow/workflowRoutes.js');
    const { getTriggerManager } = await import('../services/workflow/triggers/TriggerManager.js');
    const { getWorkflowEngine } = await import('../services/workflow/WorkflowEngine.js');
    const { getWorkflowEngineV2 } = await import('../services/workflow/v2/engine.js');
    const { createBootResume } = await import('../services/workflow/bootResume.js');
    const { resumeInterruptedRuns } = await import('../services/workflow/resumeManager.js');
    const { sweepOrphanedExecutions } = await import('../services/workflow/orphanSweeper.js');
    const { cancelAgentFactoryExecutions } =
      await import('../services/workflow/agentFactoryRuns.js');
    const { endLegacyExecutions } = await import('../services/workflow/legacyRuns.js');

    const engine = getWorkflowEngine();
    const triggerManager = getTriggerManager();
    triggerManager.setEngine(getWorkflowEngineV2()); // starts the scheduler-lock heartbeat
    triggerManager.setWorkflowLoader(loadWorkflows);

    // Step 2: awaited, so the resume below observes the rescan's writes rather
    // than racing them back to `failed`.
    try {
      await markInterruptedExecutionsFailed({ requireSchedulerOwner: true });
    } catch (error) {
      logger.warn({ component: 'Server', message: `Execution rescan skipped: ${error.message}` });
    }

    // Step 3: the Agent Factory was removed; its unfinished runs are cancelled
    // before the resume, so none of them is picked up below.
    try {
      await cancelAgentFactoryExecutions({ engine });
    } catch (error) {
      logger.warn({
        component: 'Server',
        message: `Cancelling Agent Factory runs skipped: ${error.message}`
      });
    }

    // Step 4: the old workflow engine was removed: its other unfinished runs end as
    // failed, with that reason.
    try {
      await endLegacyExecutions();
    } catch (error) {
      logger.warn({
        component: 'Server',
        message: `Ending runs of the old workflow engine skipped: ${error.message}`
      });
    }

    // The definition each interrupted run continues on.
    const { resolveDefinition, resumingEngine } = createBootResume();

    try {
      const resumeResult = await resumeInterruptedRuns({
        engine: resumingEngine,
        resolveDefinition
      });
      if (resumeResult.resumed.length > 0) {
        logger.info({
          component: 'Server',
          message: `Resumed ${resumeResult.resumed.length} interrupted workflow run(s) from checkpoint`
        });
      }
    } catch (error) {
      logger.warn({ component: 'Server', message: `Run resume skipped: ${error.message}` });
    }

    try {
      await sweepOrphanedExecutions({ requireSchedulerOwner: true });
    } catch (error) {
      logger.warn({ component: 'Server', message: `Orphan sweeper skipped: ${error.message}` });
    }

    const workflows = await loadWorkflows(false);
    workflows.forEach(w => triggerManager.registerWorkflowTriggers(w));
    logger.info({
      component: 'Server',
      message: `Initialized ${triggerManager.getActiveTriggers().length} workflow triggers`
    });

    // Name the workflows that no longer start because the old engine was
    // removed. Once per cluster.
    const ownsClusterSingletons = !cluster.isWorker || process.env.WORKER_INDEX === '0';
    const { isLegacyWorkflow } = await import('../services/workflow/legacyInventory.js');
    const legacyIds = (await loadWorkflows(true))
      .filter(isLegacyWorkflow)
      .map(w => w.id)
      .filter(id => typeof id === 'string')
      .sort((a, b) => a.localeCompare(b));
    // Not while workflows are off: every installation has the shipped ones,
    // and the page the warning names cannot be opened then.
    const { isFeatureEnabled } = await import('../featureRegistry.js');
    const workflowsOn = isFeatureEnabled('workflows', configCache.getFeatures());
    if (ownsClusterSingletons && workflowsOn && legacyIds.length > 0) {
      logger.warn({
        component: 'Server',
        message:
          `${legacyIds.length} workflow(s) use the old node types and no longer start, because ` +
          `the old workflow engine was removed: ${legacyIds.join(', ')}. ` +
          'See Admin → Workflows for the list and what points at them.',
        legacyWorkflowCount: legacyIds.length
      });
    }
  } catch (error) {
    logger.warn({
      component: 'Server',
      message: `Workflow recovery / trigger initialization skipped: ${error.message}`
    });
  }

  // The run executor: admits, claims and runs jobs (scheduled runs today) in
  // this process, and settles what a process that ended left. Before the
  // scheduler, which hands it the runs that are due.
  try {
    const { initRunExecutor } = await import('../services/run/jobs/RunExecutor.js');
    initRunExecutor();
    // How chat turns run (`platform.runs.chatJobs`), said once at start.
    if (!cluster.isWorker || process.env.WORKER_INDEX === '0') {
      const [{ logChatJobSwitches }, { default: runLog }] = await Promise.all([
        import('../services/run/RunService.js'),
        import('../services/loop/RunLog.js')
      ]);
      logChatJobSwitches({ ledgerOn: () => runLog.isEnabled() });
      // A pause of unattended runs outlives a restart: said at every start.
      const { logUnattendedPauseAtBoot } = await import('../services/run/unattendedPause.js');
      await logUnattendedPauseAtBoot();
    }
  } catch (error) {
    logger.error({
      component: 'Server',
      message: `Run executor failed to start: ${error.message}`
    });
  }
  // A start that overrode the check of the boot record (IHUB_FORCE_BOOT=1)
  // is audited once, by the first worker.
  if (
    process.env.IHUB_BOOT_FORCED === '1' &&
    (!cluster.isWorker || process.env.WORKER_INDEX === '0')
  ) {
    try {
      const { logAudit } = await import('../services/AuditLogService.js');
      logAudit({
        action: 'force_boot',
        resource: 'server',
        resourceId: process.env.BOOT_ID || 'unknown',
        summary: 'The server started with IHUB_FORCE_BOOT=1 over the record of another start',
        result: 'success',
        source: 'system',
        actor: { id: 'system', name: 'server start', groups: [], authenticated: false },
        details: { bootId: process.env.BOOT_ID || null }
      });
    } catch (error) {
      logger.warn({
        component: 'Server',
        message: `Could not audit a forced start: ${error.message}`
      });
    }
  }

  // The scheduler: one ticker per worker, acting only on the scheduler-lock
  // owner. It fires workflow schedule triggers (read from the workflow config
  // on every tick, so edits apply without a restart) and users' scheduled
  // tasks. After the workflow block above, so the engine is attached before
  // the first schedule trigger can fire.
  try {
    const { initScheduler } = await import('../services/scheduler/index.js');
    initScheduler();
  } catch (error) {
    logger.error({
      component: 'Server',
      message: `Scheduler failed to start: ${error.message}`
    });
  }
}

/**
 * Start a worker, or the one process when `WORKERS=1`: bring the services up,
 * build the Express app, listen, recover interrupted workflows and start the
 * scheduler.
 *
 * @param {{stickyRouting: boolean}} options
 * @returns {Promise<void>}
 */
export async function startWorker({ stickyRouting }) {
  // The single process logs the sizing decision itself; in a cluster the
  // primary does, once.
  if (!cluster.isWorker) {
    logger[config.WORKER_SIZING.fits === false ? 'warn' : 'info'](
      describeWorkerSizing(config.WORKER_SIZING)
    );
  }
  // Join the cross-worker bus before anything can register per-chat state, so
  // no SSE stream is ever invisible to the rest of the cluster. No-op when this
  // process is not a cluster worker.
  initWorkerBus();
  // Sample this process's CPU and answer the System resources page's
  // cross-worker snapshot requests (a plain sampler when not clustered).
  initSystemResources();

  // Determine if we're running from a packaged binary
  // Either via process.pkg (when using pkg directly) or APP_ROOT_DIR env var (our shell script approach)
  const isPackaged = process.pkg !== undefined || config.APP_ROOT_DIR !== undefined;

  // Resolve the application root directory
  const rootDir = getRootDir();
  if (isPackaged) {
    logger.info({
      component: 'Server',
      message: 'Running in packaged binary mode',
      rootDir
    });
  } else {
    logger.info({
      component: 'Server',
      message: 'Running in normal mode'
    });
  }
  logger.info({
    component: 'Server',
    message: 'Root directory configured',
    rootDir
  });

  // Get the contents directory, either from environment variable or use default 'contents'
  const contentsDir = config.CONTENTS_DIR;
  logger.info({
    component: 'Server',
    message: 'Using contents directory',
    contentsDir
  });

  // Seed contents/ and migrate. A cluster worker skips this: its primary
  // already did it before forking, and running it here would race the siblings.
  if (!cluster.isWorker) {
    await prepareContents();
  }

  const platformConfig = await initFoundations();
  // Share what this worker saw with the others, so the activity and working-set
  // gauges count across the cluster (#3652). After the foundations: the gauges
  // exist only once telemetry is initialised; the worker bus is already up.
  activityTracker.start();
  projectActivityTracker.start();
  await initConfigCache();
  // Stamp the company apps of personal apps published with 5.7.4, once per
  // installation, before any route can release a record for a missing stamp.
  // Never throws: a failure is logged and the pass runs again on next start.
  try {
    const { ensureCompanyAppStamps } = await import('../services/userApps/companyAppStamps.js');
    await ensureCompanyAppStamps();
  } catch (error) {
    logger.error('The upgrade pass of the company app stamps could not start', {
      component: 'Server',
      error: error.message
    });
  }
  logProxyConfig();
  // TLS whitelist hosts are SSRF-trusted too (PL-B12): name them once at boot.
  try {
    warnSsrfTrustViaTlsWhitelist(configCache.getPlatform?.() || {});
  } catch (error) {
    logger.warn('Failed to check SSRF trust of the SSL whitelist', {
      component: 'Server',
      error: error.message
    });
  }

  // Process-wide singletons run once per cluster: on the worker in slot 0
  // (`WORKER_INDEX`, stable across respawns — `cluster.worker.id` is never
  // reused). Computed here (rather than just below, where it originally only
  // gated the sweeps registered after route setup) because the rollup/audit
  // schedulers and the MCP eager-connect below need the same guard: each used
  // to fire its own interval in every worker, so N workers wrote the same
  // usage-rollup/audit-log files independently and opened N times the MCP
  // connections at startup.
  const ownsClusterSingletons = !cluster.isWorker || process.env.WORKER_INDEX === '0';

  await startBackgroundServices(ownsClusterSingletons);

  // Create Express application
  const app = express();

  // Before every route: the error middleware names a failed request by its full route pattern.
  app.use(captureRouteMount);

  // Request timeout, already a number
  const DEFAULT_TIMEOUT = config.REQUEST_TIMEOUT;

  // Middleware
  // Use the resolved platform config from configCache (which applies IHUB_PLATFORM__*
  // env overrides and decrypts secrets) so boot-time middleware (body-size limit,
  // rate limiters, sessions, auth chain) picks up all overrides.  Fall back to
  // the raw JSON value only if configCache failed to initialize.
  setupMiddleware(app, configCache.getPlatform() || platformConfig);

  // Base path middleware chain. The rewrite that strips X-Forwarded-Prefix
  // from req.url runs inside setupMiddleware, ahead of the rate limiters.
  // 1. Detection: stores current request for runtime base path resolution
  // 2. Validation: warns on invalid X-Forwarded-Prefix values
  app.use(basePathDetectionMiddleware);
  app.use(basePathValidationMiddleware);

  // --- API Endpoints handled in separate route modules ---
  // All API routes are registered with base path support
  const basePath = getBasePath();
  await registerAllRoutes(app, {
    ownsClusterSingletons,
    isPackaged,
    rootDir,
    basePath,
    DEFAULT_TIMEOUT
  });

  // The one place an error becomes a response. After every route.
  app.use(errorHandler);

  // Cleanup inactive clients every minute
  cleanupInactiveClients();

  // Validate API keys at startup
  validateApiKeys();

  await createAndListen(app, { stickyRouting });
  await recoverWorkflowsAndStartScheduler();

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
