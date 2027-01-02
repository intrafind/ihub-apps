#!/usr/bin/env node
// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * iHub load test runner.
 *
 *   node tests/load/run.mjs --profile smoke
 *   LT_BASE_URL=https://ihub.example.com LT_PROFILE=capacity-stub node tests/load/run.mjs
 *
 * Prerequisite: `node tests/load/setup.mjs` (users, projects, models, flags).
 * One process is one shard; in Kubernetes an Indexed Job runs N shards that
 * together produce the profile's VU counts (LT_SHARD_COUNT, JOB_COMPLETION_INDEX).
 * Results: <results.dir>/<runId>/shard-<k>.json, plus report.md when 1 shard.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { performance } from 'node:perf_hooks';
import { loadConfig, userName, publicConfig, modelForVu } from './lib/config.mjs';
import { Metrics } from './lib/metrics.mjs';
import { Client, login, ensureAiAcknowledged } from './lib/http.mjs';
import { loadFixtures } from './lib/fixtures.mjs';
import { listProjects } from './lib/projects.mjs';
import { runSchedule, buildTimeline } from './lib/scheduler.mjs';
import { startSamplers } from './lib/sampler.mjs';
import { renderMarkdown, timelineCsv, stageStats, checkSlo } from './lib/report.mjs';
import { RateTracker } from './lib/ratelimits.mjs';
import { pageLoad } from './scenarios/pageLoad.mjs';
import {
  between,
  pick,
  pickWeighted,
  sleep,
  mapLimit,
  withRetry,
  log,
  Semaphore,
  random,
  withSeed,
  sessionSeed
} from './lib/util.mjs';
import chat from './scenarios/chat.mjs';
import chatFile from './scenarios/chatFile.mjs';
import projectChat from './scenarios/projectChat.mjs';
import projectBuild from './scenarios/projectBuild.mjs';
import browse from './scenarios/browse.mjs';
import inference from './scenarios/inference.mjs';
import agentTurn from './scenarios/agentTurn.mjs';
import { CHAT_LABELS } from './lib/report.mjs';

const SCENARIOS = { chat, chatFile, projectChat, projectBuild, browse, inference, agentTurn };

const cfg = loadConfig();
const { index: shardIndex, count: shardCount } = cfg.shard;
const metrics = new Metrics();
const outDir = path.join(cfg.results.dir, cfg.runId);
const rateTracker = new RateTracker(metrics, new URL(cfg.baseUrl).pathname);

for (const name of Object.keys(cfg.mix)) {
  if (cfg.mix[name] > 0 && !SCENARIOS[name]) throw new Error(`Unknown scenario in mix: ${name}`);
}

log(
  `profile ${cfg.name} · shard ${shardIndex + 1}/${shardCount} · target ${cfg.baseUrl} · app ${cfg.appId} · model ${cfg.vuModelIds ? `${cfg.vuModelIds.join(' | ')} (round robin per VU)` : cfg.modelId || '(app default)'}`
);
const timelinePreview = buildTimeline(cfg.stages);
const totalSec = Math.round(timelinePreview.at(-1).hold.end / 1000);
log(
  `stages: ${cfg.stages.map(s => `${s.vus}VU`).join(' → ')} · ${Math.round(totalSec / 60)} min · mix ${JSON.stringify(cfg.mix)}`
);

// --- preflight -----------------------------------------------------------
const probe = new Client({ baseUrl: cfg.baseUrl });
const health = await probe
  .get('/api/health', { timeoutMs: 15_000 })
  .catch(err => ({ status: 0, body: err.message }));
if (health.status !== 200) {
  console.error(`Health check failed (${health.status}): ${JSON.stringify(health.body)}`);
  process.exit(2);
}
log(`server ${health.body?.version || '?'} healthy`);

const fixtures = loadFixtures(cfg.fixtures.dir);
log(
  `fixtures: ${fixtures.length} files, ${(fixtures.reduce((a, f) => a + f.buffer.length, 0) / 1048576).toFixed(1)} MB (${fixtures.source})`
);

// --- log in this shard's users before the clock starts -------------------
const ownedVus = [];
for (let i = shardIndex; i < cfg.maxVus; i += shardCount) ownedVus.push(i);
const userIndexes = [...new Set(ownedVus.map(i => i % cfg.users.count))];
if (cfg.users.count < cfg.maxVus) {
  log(
    `note: ${cfg.maxVus} VUs share ${cfg.users.count} users — VUs of the same user run concurrently`
  );
}

// Fail fast when setup created fewer users than this shard logs in, instead of 401s mid-run.
if (userIndexes.length) {
  const lastUser = userName(cfg, Math.max(...userIndexes));
  const check = await login({
    baseUrl: cfg.baseUrl,
    username: lastUser,
    password: cfg.users.password
  }).catch(err => err);
  if (check?.status === 401) {
    console.error(
      `User ${lastUser} cannot log in (401): this run uses ${cfg.users.count} users (${userName(cfg, 0)} … ${userName(cfg, cfg.users.count - 1)}). ` +
        `Create them with LT_USER_COUNT=${cfg.users.count} node tests/load/setup.mjs --profile ${cfg.name}, ` +
        'or set LT_USER_COUNT lower so VUs share the users that exist (or check LT_USER_PASSWORD).'
    );
    process.exit(2);
  }
}

let aiAcknowledged = 0;
async function loginUser(idx) {
  const username = userName(cfg, idx);
  const { client } = await withRetry(
    () => login({ baseUrl: cfg.baseUrl, username, password: cfg.users.password }),
    { label: `login ${username}` }
  );
  // A restored state may have no acknowledgements: confirm before the clock starts,
  // or the enforced 428 guard blocks every chat of this user.
  // A real user whose confirmation failed (503 lock timeout, 409) clicks again:
  // retry; each retry prints "[retry] ai-ack …" to the shard log.
  if (
    await withRetry(() => ensureAiAcknowledged(client), {
      label: `ai-ack ${username}`,
      retryStatuses: [409, 429, 503]
    })
  )
    aiAcknowledged += 1;
  client.metrics = metrics;
  client.rate = { tracker: rateTracker, user: username };
  let projects = { own: [], shared: [] };
  try {
    const items = (await listProjects(client)).filter(p => String(p.name).startsWith('LT-chat'));
    const own = items.filter(p => p.permissions?.isOwner === true);
    projects = { own, shared: items.filter(p => !own.includes(p)) };
  } catch (err) {
    log(`warning: cannot list projects for ${username}: ${err.message}`);
  }
  return { idx, username, client, projects };
}

const t0Login = performance.now();
const sessions = new Map();
await mapLimit(userIndexes, cfg.loginConcurrency, async idx => {
  sessions.set(idx, await loginUser(idx));
});
const withProjects = [...sessions.values()].filter(
  s => s.projects.own.length + s.projects.shared.length > 0
).length;
log(
  `logged in ${sessions.size} users in ${((performance.now() - t0Login) / 1000).toFixed(1)} s · ${withProjects} see LT-chat projects · ${aiAcknowledged} confirmed the AI-use notice`
);
if (cfg.mix.projectChat > 0 && withProjects === 0) {
  console.error(
    'projectChat is in the mix but no user sees an LT-chat project. Run setup.mjs first.'
  );
  process.exit(2);
}

// --- samplers (only shard 0 polls the server) ----------------------------
let adminClient = null;
if (shardIndex === 0 && cfg.sampling.server) {
  try {
    ({ client: adminClient } = await login({
      baseUrl: cfg.baseUrl,
      username: cfg.admin.username,
      password: cfg.admin.password
    }));
  } catch (err) {
    log(`warning: admin login failed (${err.message}); no server resource samples`);
  }
}
const samplers = startSamplers({ cfg, metrics, adminClient });

// Configured limits and proxy trust, for the rate-limit section of the report.
const serverLimits = {};
if (adminClient) {
  const rl = await adminClient.get('/api/admin/rate-limits').catch(() => null);
  if (rl?.status === 200) serverLimits.rateLimits = rl.body.running || rl.body.limiters;
  const pc = await adminClient.get('/api/admin/configs/platform').catch(() => null);
  if (pc?.status === 200) serverLimits.trustProxy = pc.body.trustProxy ?? null;
}

// --- virtual users --------------------------------------------------------
const crawlGate = new Semaphore(cfg.scenarios.projectBuild?.crawl?.maxConcurrent || 2);

async function runVu(vuIndex, isActive) {
  const session = sessions.get(vuIndex % cfg.users.count);
  const ctx = {
    // Sticky per VU: a user keeps the model it picked for every turn.
    config: { ...cfg, modelId: modelForVu(cfg, vuIndex) },
    client: session.client,
    metrics,
    fixtures,
    projects: session.projects,
    user: { username: session.username, index: session.idx },
    crawlGate,
    isActive,
    sleep,
    between,
    pick,
    random,
    think: () => sleep(between(cfg.thinkTimeSec) * 1000)
  };
  const seeded = (no, fn) =>
    cfg.seed === null ? fn() : withSeed(sessionSeed(cfg.seed, vuIndex, no), fn);
  await seeded(0, () => sleep(random() * 3000));
  const oneSession = async () => {
    const name = pickWeighted(cfg.mix);
    const t0 = performance.now();
    try {
      // Opening iHub in a tab or navigating loads config, apps, models … first.
      if (random() < cfg.pageLoadProbability) await pageLoad(ctx);
      await SCENARIOS[name](ctx);
      metrics.count(`session.${name}.ok`);
      metrics.trend(`session.${name}.duration`, performance.now() - t0);
    } catch (err) {
      metrics.count(`session.${name}.error`);
      metrics.error(`session.${name}`, err.code || (err.status ? `HTTP_${err.status}` : err.name));
      if (err.status === 401) {
        const fresh = await loginUser(session.idx).catch(() => null);
        if (fresh) {
          session.client = fresh.client;
          ctx.client = fresh.client;
        }
      }
      await sleep(5000);
    }
    await sleep(between(cfg.sessionPauseSec) * 1000);
  };
  for (let no = 1; isActive(); no++) await seeded(no, oneSession);
}

let lastLog = 0;
// Open-ended capacity runs: evaluate the level that just finished and stop
// after the first one that broke an SLO. A shard without server samples judges
// by latency and errors only.
async function shouldStop(stageIndex) {
  if (!cfg.stopOnFailure) return false;
  const view = {
    meta: { config: publicConfig(cfg), timeline: buildTimeline(cfg.stages) },
    metrics: metrics.toJSON()
  };
  const stat = stageStats(view)[stageIndex];
  const violations = stat ? checkSlo(stat, cfg.slo) : [];
  if (violations.length) {
    log(`stage ${stat.name} (${stat.vus} VUs) broke the SLOs: ${violations.join('; ')}`);
    failedStages += 1;
    if (failedStages >= (cfg.failuresBeforeStop || 1)) {
      log('stopping the ramp here — the previous level is the capacity');
      return true;
    }
  }
  return false;
}
let failedStages = 0;

const result = await runSchedule({
  shouldStop,
  stages: cfg.stages,
  shardIndex,
  shardCount,
  metrics,
  runVu,
  gracefulStopSec: cfg.gracefulStopSec,
  onTick: ({ elapsed, target, stage, active }) => {
    if (elapsed - lastLog < 30_000) return;
    lastLog = elapsed;
    const c = metrics.counts;
    const total = name => Object.values(c[name] || {}).reduce((a, b) => a + b, 0);
    const ok = CHAT_LABELS.reduce((a, l) => a + total(`${l}.turn.ok`), 0);
    const err = CHAT_LABELS.reduce((a, l) => a + total(`${l}.turn.error`), 0);
    log(
      `t=${Math.round(elapsed / 1000)}s/${totalSec}s stage ${stage} · target ${target} VUs (this shard ${active}) · turns ok ${ok} err ${err}`
    );
  }
});
samplers.stop();
// Every user confirmed the notice before the clock started, so this has to be 0.
const ack428 = Object.values(metrics.counts['chat.ack428'] || {}).reduce((a, b) => a + b, 0);
log(`chat turns refused with 428 (AI acknowledgement): ${ack428}`);
rateTracker.flush();
rateTracker.stop();
if (result.abandonedVus)
  log(`warning: ${result.abandonedVus} VUs still busy after the graceful stop`);

// --- results --------------------------------------------------------------
const shardResult = {
  meta: {
    config: publicConfig(cfg),
    shardIndex,
    shardCount,
    shards: shardCount,
    startedAt: result.startedAt,
    endedAt: result.endedAt,
    timeline: result.timeline,
    stoppedAfterStage: result.stoppedAfter,
    serverInfo: samplers.serverInfo,
    serverLimits
  },
  metrics: metrics.toJSON()
};
fs.mkdirSync(outDir, { recursive: true });
const shardFile = path.join(outDir, `shard-${shardIndex}.json`);
fs.writeFileSync(shardFile, JSON.stringify(shardResult));
log(`wrote ${shardFile}`);

if (cfg.results.toStdout) {
  // For Kubernetes: `kubectl logs` is the collection channel (see k8s/collect.sh).
  const b64 = zlib.gzipSync(JSON.stringify(shardResult)).toString('base64');
  const size = 60_000;
  // Synchronous: on a pipe (kubectl logs) console.log is asynchronous, and the process exits
  // before the last 64 KB line is flushed, which truncated larger shard results.
  for (let i = 0; i * size < b64.length; i++) {
    fs.writeSync(
      1,
      `##LT-RESULT## ${cfg.runId} ${shardIndex} ${i} ${Math.ceil(b64.length / size)} ${b64.slice(i * size, (i + 1) * size)}\n`
    );
  }
}

if (shardCount === 1) {
  const { markdown } = renderMarkdown(shardResult);
  fs.writeFileSync(path.join(outDir, 'report.md'), markdown);
  fs.writeFileSync(path.join(outDir, 'timeline.csv'), timelineCsv(shardResult));
  console.log(`\n${markdown}`);
  log(`report: ${path.join(outDir, 'report.md')}`);
} else {
  log(`merge all shards with: node tests/load/report.mjs ${outDir}`);
}
process.exit(0);
