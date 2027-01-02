#!/usr/bin/env node
// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Records the prompts iHub sends for the scenarios of the load test: starts a
 * real iHub server of any checkout, the synthetic website and a recording fake
 * vLLM, then runs the unmodified `setup.mjs` and `run.mjs`, one scenario at a time.
 *
 *   node tests/load/gpu-sim/record.mjs --repo /path/to/checkout --out /tmp/traces/baseline
 *
 *   --repo      iHub checkout whose server is recorded (default: this one)
 *   --out       directory for the traces (emptied first)
 *   --runs      name=scenario:VUs:seconds[:preferShared:hotShare], comma-separated
 *   --platform  JSON file merged into contents/config/platform.json before the load
 *   --chat      JSON file `{ "topic", "questions": [] }`: one chat with these questions in a
 *               shared project of that topic, recorded first as `scripted.jsonl`. The fake
 *               answers are the same every time, so two iHub versions can be compared.
 *   --keep      keep the contents directory
 *
 * Users do not think during a recording: the replay draws think times itself.
 * Sessions are only used when they started 15 s before the end of their run, so
 * the end of a run does not cut chats short (`prepare.py`).
 */

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import '../../config/demo-credentials.mjs';
import { ChatSession } from '../lib/chat.mjs';
import { DEFAULTS, deepMerge, userName } from '../lib/config.mjs';
import { ensureAiAcknowledged, login } from '../lib/http.mjs';
import { listProjects } from '../lib/projects.mjs';
import { createRecorder } from './recorder.mjs';
import { random as seeded } from './replay.mjs';

const LOAD_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HARNESS_ROOT = path.resolve(LOAD_DIR, '..', '..');
export const MODEL_NAME = 'Qwen/Qwen3.6-35B-A3B-FP8';
export const MAX_MODEL_LEN = 173_184;

/** `projectChat` differs between the mixes in which project a chat picks. */
const DEFAULT_RUNS = [
  'chat=chat:8:45',
  'chatFile=chatFile:4:75',
  'projectChat=projectChat:10:90:0.5:0',
  'projectChatCompany=projectChat:10:90:0.8:0.6',
  'projectBuild=projectBuild:3:150'
].join(',');

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}
const repo = path.resolve(option('repo', HARNESS_ROOT));
const out = path.resolve(option('out', path.join(os.tmpdir(), 'gpu-sim-traces')));
const platformFile = option('platform');
const chatFile = option('chat');
const keep = process.argv.includes('--keep');
const runs = option('runs', DEFAULT_RUNS)
  .split(',')
  .filter(Boolean)
  .map(spec => {
    const [name, rest] = spec.split('=');
    const [scenario, vus, seconds, preferShared, hotShare] = rest.split(':');
    return {
      name,
      scenario,
      vus: Number(vus),
      seconds: Number(seconds),
      preferShared: preferShared === undefined ? undefined : Number(preferShared),
      hotShare: hotShare === undefined ? undefined : Number(hotShare)
    };
  });

const log = message => console.log(`[record] ${message}`);
const loopback = port => `http://127.0.0.1:${port}`;

const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

const children = [];
function start(name, args, { cwd, env }) {
  const logFile = fs.openSync(path.join(out, `${name}.log`), 'w');
  const child = spawn(process.execPath, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', logFile, logFile]
  });
  child.on('exit', code => {
    if (!child.expected) log(`${name} ended by itself (code ${code}), see ${out}/${name}.log`);
  });
  children.push(child);
  return child;
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.expected = true;
  const ended = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
  await ended;
  clearTimeout(timer);
}

async function until(url, what) {
  const deadline = Date.now() + 180_000;
  for (;;) {
    const ok = await fetch(url, { signal: AbortSignal.timeout(2000) })
      .then(r => r.ok)
      .catch(() => false);
    if (ok) return;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

function harness(script, profile, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(LOAD_DIR, script), '--profile', profile], {
      cwd: HARNESS_ROOT,
      env: { ...process.env, ...env },
      stdio: ['ignore', fs.openSync(path.join(out, 'harness.log'), 'a'), 'inherit']
    });
    child.on('exit', code =>
      code === 0 ? resolve() : reject(new Error(`${script} ended with ${code}`))
    );
  });
}

/** The capacity-gpu profile with one scenario, few users and no think time. */
function profileFor(run, vus) {
  const base = JSON.parse(fs.readFileSync(path.join(LOAD_DIR, 'profiles/capacity-gpu.json')));
  const scenarios =
    run.preferShared === undefined
      ? {}
      : { projectChat: { preferShared: run.preferShared, hotShare: run.hotShare ?? 0 } };
  const profile = {
    ...base,
    name: `record-${run.name}`,
    stages: [{ name: run.name, vus: run.vus, rampSec: 1, holdSec: run.seconds }],
    thinkTimeSec: [0, 0],
    sessionPauseSec: [0, 0],
    pageLoadProbability: 0,
    gracefulStopSec: 60,
    stopOnFailure: false,
    mix: { [run.scenario]: 100 },
    scenarios,
    users: { count: vus },
    setup: { ...base.setup, ownProjectsMax: vus }
  };
  const file = path.join(out, `${run.name}.profile.json`);
  fs.writeFileSync(file, JSON.stringify(profile, null, 2));
  return file;
}

/** One user asks fixed questions in a shared project. */
async function scriptedChat(baseUrl, { topic, questions }) {
  const nothing = () => {};
  const metrics = { trend: nothing, count: nothing, error: nothing };
  const { client } = await login({
    baseUrl,
    username: userName(DEFAULTS, 0),
    password: DEFAULTS.users.password,
    metrics
  });
  await ensureAiAcknowledged(client);
  const project = (await listProjects(client))
    .filter(p => `${p.name}`.startsWith(`LT-chat ${topic} shared-`))
    .sort((a, b) => a.name.localeCompare(b.name))[0];
  if (!project) throw new Error(`no shared LT-chat project about ${topic}`);
  const config = { ...DEFAULTS, modelId: 'loadtest-gpu', thinking: false };
  const session = new ChatSession(
    { client, metrics, config },
    { appId: DEFAULTS.appId, label: 'scripted' }
  );
  await session.open();
  for (const content of questions) await session.turn({ content, body: { projectId: project.id } });
  session.close();
}

async function main() {
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const contentsName = `contents-e2e-gpusim-${process.pid}`;
  const contents = path.join(repo, contentsName);
  const [llmPort, stubPort, sitePort, serverPort] = [
    await freePort(),
    await freePort(),
    await freePort(),
    await freePort()
  ];
  let recorder = null;
  const listen = async (file, random) => {
    if (recorder) {
      recorder.server.closeAllConnections();
      await recorder.close();
    }
    recorder = createRecorder({
      file,
      modelName: MODEL_NAME,
      maxModelLen: MAX_MODEL_LEN,
      random
    });
    await new Promise(resolve => recorder.server.listen(llmPort, '127.0.0.1', resolve));
  };
  try {
    await listen(path.join(out, 'setup.jsonl'));
    start('site', [path.join(LOAD_DIR, 'stub/server.mjs')], {
      cwd: HARNESS_ROOT,
      env: { STUB_HOST: '127.0.0.1', STUB_LLM_PORT: `${stubPort}`, STUB_SITE_PORT: `${sitePort}` }
    });
    const serverEnv = {
      NODE_ENV: 'development',
      WORKERS: '1',
      CONTENTS_DIR: contentsName,
      HOST: '127.0.0.1',
      PORT: `${serverPort}`,
      IHUB_PLATFORM__RATE_LIMIT__AUTH_API__LIMIT: '100000',
      IHUB_PLATFORM__RATE_LIMIT__PUBLIC_API__LIMIT: '1000000',
      IHUB_PLATFORM__RATE_LIMIT__ADMIN_API__LIMIT: '100000',
      IHUB_PLATFORM__SSRF__ALLOWED_HOSTS: '["127.0.0.1"]',
      IHUB_PLATFORM__PROJECTS__LIMITS__MAX_PROJECTS_PER_USER: '50'
    };
    const server = { cwd: path.join(repo, 'server'), env: serverEnv };
    const baseUrl = loopback(serverPort);
    let ihub = start('ihub', ['server.js'], server);
    await until(`${baseUrl}/api/health`, 'iHub');
    if (platformFile) {
      await stop(ihub);
      const target = path.join(contents, 'config/platform.json');
      const merged = deepMerge(
        JSON.parse(fs.readFileSync(target)),
        JSON.parse(fs.readFileSync(platformFile))
      );
      fs.writeFileSync(target, JSON.stringify(merged, null, 2));
      ihub = start('ihub', ['server.js'], server);
      await until(`${baseUrl}/api/health`, 'iHub');
    }
    const env = {
      LT_BASE_URL: baseUrl,
      LT_LLM_URL: loopback(llmPort),
      LT_THINKING: 'off',
      LT_VLLM_METRICS_URL: 'none',
      LT_CRAWL_URL: `${loopback(sitePort)}/docs/`,
      LT_RESULTS_DIR: path.join(out, 'results')
    };
    const maxVus = Math.max(1, ...runs.map(run => run.vus));
    const t0 = Date.now();
    const seedRun = runs.find(run => run.scenario === 'projectChat') ??
      runs[0] ?? { name: 'setup', scenario: 'projectChat', vus: 1, seconds: 1 };
    await harness('setup.mjs', profileFor(seedRun, maxVus), env);
    log(`setup done in ${Math.round((Date.now() - t0) / 1000)} s`);
    if (chatFile) {
      await listen(path.join(out, 'scripted.jsonl'), seeded(1));
      await scriptedChat(baseUrl, JSON.parse(fs.readFileSync(chatFile, 'utf8')));
      log(`scripted chat: ${recorder.count()} model calls`);
    }
    for (const run of runs) {
      await listen(path.join(out, `${run.name}.jsonl`));
      await harness('run.mjs', profileFor(run, maxVus), { ...env, LT_RUN_ID: run.name });
      const result = JSON.parse(
        fs.readFileSync(path.join(out, 'results', run.name, 'shard-0.json'), 'utf8')
      );
      const failed = Object.entries(result.metrics.counts)
        // `model.<id>.turn.error` counts the same turns once more.
        .filter(([name]) => name.endsWith('.turn.error') && !name.startsWith('model.'))
        .flatMap(([, stages]) => Object.values(stages))
        .reduce((a, b) => a + b, 0);
      log(`${run.name}: ${recorder.count()} model calls, ${failed} failed turns`);
    }
  } finally {
    for (const child of children) await stop(child);
    recorder?.server.closeAllConnections();
    await recorder?.close();
    if (!keep) fs.rmSync(contents, { recursive: true, force: true });
  }
}

main().then(
  () => process.exit(0),
  error => {
    console.error(`[record] ${error.stack}`);
    process.exit(1);
  }
);
