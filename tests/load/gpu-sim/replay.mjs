#!/usr/bin/env node
// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Replays recorded prompts against the card model in virtual time: any number of
 * users, minutes of load in a second or two. The users behave like those of
 * `run.mjs`: a session of a scenario drawn from the mix, think time between
 * messages, a pause between sessions.
 *
 *   node tests/load/gpu-sim/replay.mjs --traces DIR --mix capacity-gpu --card today --users 10,20,30
 *
 *   --traces  directory with `*.trace.json` (prepare.py)
 *   --mix     capacity-gpu | company | projects
 *   --card    a name in cards.mjs
 *   --set     engine parameters on top, e.g. poolBlocks=400,maxBatchTokens=8192
 *   --users   levels to simulate
 *   --seeds   repetitions per level (default 5)
 *
 * The columns are those of the load test's report. Everything is SIMULATED.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CARDS } from './cards.mjs';
import { Engine } from './engine.mjs';

const PROFILES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'profiles');

/** The workloads: a profile's mix and pauses, and which recording a project chat comes from. */
export const MIXES = {
  'capacity-gpu': { profile: 'capacity-gpu', projectTrace: 'projectChat' },
  company: { profile: 'company', projectTrace: 'projectChatCompany' },
  projects: { profile: 'capacity-gpu', projectTrace: 'projectChat', only: 'projectChat' }
};

export function loadMix(name) {
  const mix = MIXES[name];
  const profile = JSON.parse(fs.readFileSync(path.join(PROFILES, `${mix.profile}.json`), 'utf8'));
  return {
    name,
    weights: mix.only ? { [mix.only]: 100 } : profile.mix,
    thinkSec: profile.thinkTimeSec,
    pauseSec: profile.sessionPauseSec,
    traceOf: scenario => (scenario === 'projectChat' ? mix.projectTrace : scenario)
  };
}

/** Small seeded generator (mulberry32): a level can be repeated exactly. */
export function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Reads the traces of one iHub version. A hash that several chats contain is
 * text they really share (instructions, a document, a repeated question). Any
 * other hash belongs to one chat, and each replay of that chat gets its own.
 */
export function loadTraces(dir, { preserveThinking = false } = {}) {
  const suffix = preserveThinking ? '.preserve.trace.json' : '.trace.json';
  const traces = {};
  const owner = new Map();
  const project = new Map();
  let serial = 0;
  for (const file of fs.readdirSync(dir).sort()) {
    if (!file.endsWith(suffix) || (!preserveThinking && file.includes('.preserve.'))) continue;
    const trace = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    for (const session of trace.sessions) {
      serial += 1;
      for (const call of session.calls) {
        const raw = Buffer.from(call.hashes, 'base64');
        call.hashes = new Float64Array(raw.length / 6);
        for (let i = 0; i < call.hashes.length; i++) {
          const hash = raw.readUIntBE(i * 6, 6);
          call.hashes[i] = hash;
          const seen = owner.get(hash);
          if (seen === undefined) owner.set(hash, serial);
          else if (seen !== serial) owner.set(hash, 0);
          const place = session.project ?? trace.name;
          const known = project.get(hash);
          if (known === undefined) project.set(hash, place);
          else if (known !== place) project.set(hash, null);
        }
      }
    }
    traces[trace.name] = trace;
  }
  if (!Object.keys(traces).length) throw new Error(`no *${suffix} in ${dir}`);
  return {
    traces,
    isShared: hash => owner.get(hash) === 0,
    /** Text of several projects: what a prompt starts with before its project comes. */
    isCommon: hash => project.get(hash) === null,
    unit: 16
  };
}

/** First prompts of a chat by size: the one with a very long file is rare and decides a p95. */
const SIZES = [15_000, 30_000, 60_000, 100_000];
const sizeOf = session => SIZES.filter(least => session.calls[0].prompt >= least).length;

/**
 * Makes recordings of several iHub versions comparable. Which files the users of a
 * recording picked is chance, and a few more long ones change the user limit a lot.
 * Afterwards every recording has the same share of short and long first prompts in
 * its file and new-project chats: that of all recordings together. Throws when one of
 * them has no chat of a size that another has.
 * @param {ReturnType<typeof loadTraces>[]} recordings
 */
export function balance(recordings, names = ['chatFile', 'projectBuild']) {
  for (const name of names) {
    const lists = recordings.map(recording => recording.traces[name].sessions);
    const count = list => {
      const counts = new Array(SIZES.length + 1).fill(0);
      for (const session of list) counts[sizeOf(session)] += 1;
      return counts;
    };
    const all = count(lists.flat());
    // A weight cannot stand in for a size that a recording does not have at all.
    lists.forEach((list, i) => {
      const missing = count(list).findIndex((own, size) => own === 0 && all[size] > 0);
      if (missing < 0) return;
      const from = missing ? SIZES[missing - 1] : 0;
      const to = SIZES[missing] ? `to ${SIZES[missing]}` : 'or more';
      throw new Error(
        `cannot balance ${name}: recording ${i + 1} of ${lists.length} has no chat that starts ` +
          `with ${from} ${to} tokens, another one has. Record more sessions of it.`
      );
    });
    for (const list of lists) {
      const own = count(list);
      for (const session of list) session.weight = all[sizeOf(session)] / own[sizeOf(session)];
    }
  }
  return recordings;
}

/** One session, by weight when `balance` gave them one. */
function pick(sessions, rand) {
  if (sessions[0].weight === undefined) return sessions[Math.floor(rand() * sessions.length)];
  let r = rand() * sessions.reduce((sum, session) => sum + session.weight, 0);
  return sessions.find(session => (r -= session.weight) < 0) ?? sessions.at(-1);
}

const between = (rand, [min, max]) => min + rand() * (max - min);

/** Draws sessions the way the scenarios of the load test pick them. */
export function sessionSource({ traces, isShared, isCommon, unit }, mix, rand) {
  const names = Object.keys(mix.weights).filter(name => mix.weights[name] > 0);
  const total = names.reduce((sum, name) => sum + mix.weights[name], 0);
  let draws = 0;
  const own = {};
  for (const [name, trace] of Object.entries(traces)) {
    const projects = trace.sessions.map(s => s.project).filter(p => p && !/ shared-\d+$/.test(p));
    own[name] = [...new Set(projects)];
  }
  return user => {
    let r = rand() * total;
    const scenario = names.find(name => (r -= mix.weights[name]) < 0) ?? names.at(-1);
    if (scenario === 'browse') return { scenario, calls: [] };
    const name = mix.traceOf(scenario);
    const { sessions } = traces[name];
    let session = pick(sessions, rand);
    let owned = '';
    if (own[name].includes(session.project)) {
      // A project of one user: this user's own one, with the same documents.
      const mine = own[name][user % own[name].length];
      const candidates = sessions.filter(s => s.project === mine);
      session = pick(candidates, rand);
      owned = `@${user}`;
    }
    const draw = (draws += 1);
    return {
      scenario,
      calls: session.calls.map(call => ({
        turn: call.turn,
        prompt: call.prompt,
        output: call.output,
        key: tokens => {
          const hash = call.hashes[tokens / unit - 1];
          if (!isShared(hash)) return `${hash}#${draw}`;
          return owned && !isCommon(hash) ? `${hash}${owned}` : `${hash}`;
        }
      }))
    };
  };
}

/** Events in time order (binary heap). */
class Agenda {
  constructor() {
    this.heap = [];
    this.serial = 0;
  }

  get next() {
    return this.heap[0]?.at ?? Infinity;
  }

  add(at, run) {
    const { heap } = this;
    const item = { at, serial: this.serial++, run };
    let i = heap.push(item) - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (earlier(heap[parent], item)) break;
      heap[i] = heap[parent];
      i = parent;
    }
    heap[i] = item;
  }

  pop() {
    const { heap } = this;
    const top = heap[0];
    const last = heap.pop();
    if (!heap.length) return top;
    let i = 0;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= heap.length) break;
      if (child + 1 < heap.length && earlier(heap[child + 1], heap[child])) child += 1;
      if (earlier(last, heap[child])) break;
      heap[i] = heap[child];
      i = child;
    }
    heap[i] = last;
    return top;
  }
}

function earlier(a, b) {
  return a.at < b.at || (a.at === b.at && a.serial < b.serial);
}

export function percentile(values, p) {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

/** Times of the load test and of iHub in front of the card. */
const TIMES = {
  rampSec: 60,
  settleSec: 120,
  holdSec: 300,
  /** iHub's own time before the model call (measured p95 0.3 s, docs/sizing.md). */
  ihubMs: 200,
  /** Upload, reading, crawl and adding pages before the first question of a new project. */
  buildSec: 15,
  uploadSec: 1,
  browseSec: 1,
  /** The load test reads the gauges this often. */
  sampleSec: 5
};

/**
 * One load level. Turns count when they start in the hold phase.
 * @returns {object} what the load test's report shows for a level, and the turns
 */
export function simulate({ traces, mix, params, users, seed = 1, times = {} }) {
  const t = { ...TIMES, ...times };
  const engine = new Engine(params);
  const rand = random(seed);
  const draw = sessionSource(traces, mix, rand);
  const agenda = new Agenda();
  const from = (t.rampSec + t.settleSec) * 1000;
  const to = from + t.holdSec * 1000;
  const turns = [];
  const samples = [];
  let refused = 0;
  let now = 0;

  const session = (user, at) => {
    if (at > to) return;
    const { scenario, calls } = draw(user);
    const pause = when => {
      const next = when + between(rand, mix.pauseSec) * 1000;
      agenda.add(next, () => session(user, next));
    };
    if (!calls.length) {
      agenda.add(at + t.browseSec * 1000, () => pause(at + t.browseSec * 1000));
      return;
    }
    const turn = (index, sentAt) => {
      if (sentAt > to) return;
      const call = calls[index];
      const record = {
        scenario,
        sentAt,
        turn: call.turn,
        prompt: call.prompt,
        output: call.output
      };
      if (sentAt > from) turns.push(record);
      const onEnd = (endAt, request) => {
        record.firstMs = request.firstTokenAt - sentAt;
        record.hit = request.firstHit;
        record.endMs = endAt - sentAt;
        if (index + 1 >= calls.length) return pause(endAt);
        const next = endAt + between(rand, mix.thinkSec) * 1000;
        agenda.add(next, () => turn(index + 1, next));
      };
      agenda.add(sentAt + t.ihubMs, () => {
        try {
          engine.submit({ ...call, onEnd }, sentAt + t.ihubMs);
        } catch {
          // Larger than the card: the person gets an error, which no first word makes good.
          if (sentAt > from) refused += 1;
          pause(sentAt);
        }
      });
    };
    const lead = { projectBuild: t.buildSec, chatFile: t.uploadSec }[scenario] ?? 0;
    agenda.add(at + lead * 1000, () => turn(0, at + lead * 1000));
  };
  for (let user = 0; user < users; user++) {
    const at = (user / users) * t.rampSec * 1000 + rand() * 3000;
    agenda.add(at, () => session(user, at));
  }
  for (let at = from; at <= to; at += t.sampleSec * 1000) {
    agenda.add(at, () => samples.push({ ...engine.gauges(), totals: { ...engine.totals } }));
  }

  // After the hold phase no new turns start; the ones under way are finished.
  while (agenda.next < Infinity || !engine.idle) {
    while (agenda.next <= now) agenda.pop().run();
    const step = engine.step(now);
    if (step) now += step.ms;
    else {
      const load = Math.min(Infinity, ...engine.loading.map(l => l.readyAt));
      now = Math.max(Math.min(agenda.next, load), now);
      if (now === Infinity) break;
    }
  }

  const done = turns.filter(turn => turn.firstMs !== undefined);
  // A refused message never got a first word: it counts as one that came too late.
  const firstWordsSec = [
    ...done.map(turn => turn.firstMs / 1000),
    ...Array.from({ length: refused }, () => Infinity)
  ];
  const mean = (list, of) => list.reduce((sum, item) => sum + of(item), 0) / (list.length || 1);
  const rate = name => (samples.at(-1).totals[name] - samples[0].totals[name]) / t.holdSec;
  return {
    users,
    turns: done,
    firstWordsSec,
    refused,
    /** Of the whole run, ramp included, like the difference of two /metrics files. */
    engine: { times: engine.times, totals: engine.totals },
    turnsPerMin: done.length / (t.holdSec / 60),
    firstP50: percentile(firstWordsSec, 50),
    firstP95: percentile(firstWordsSec, 95),
    turnP95:
      percentile(
        done.map(d => d.endMs),
        95
      ) / 1000,
    runningAvg: mean(samples, s => s.running),
    runningMax: Math.max(...samples.map(s => s.running)),
    waitingAvg: mean(samples, s => s.waiting),
    waitingMax: Math.max(...samples.map(s => s.waiting)),
    kvMax: Math.max(...samples.map(s => s.kvUsage)),
    generatedPerSec: rate('generatedTokens'),
    promptPerSec: rate('promptTokens'),
    freshPerSec: rate('prefillTokens'),
    preemptionsPerMin: rate('preemptions') * 60,
    busy: rate('busyMs') / 1000,
    promptPerTurn: mean(done, d => d.prompt),
    freshPerTurn: mean(done, d => d.prompt - d.hit),
    outputPerTurn: mean(done, d => d.output)
  };
}

/**
 * Several seeds of one level: the first-word p95 over the messages of all seeds,
 * its range between the seeds (what single runs would show), means of the rest.
 */
export function level(options, seeds = 5) {
  const runs = Array.from({ length: seeds }, (_, i) => simulate({ ...options, seed: 1000 + i }));
  const single = runs.map(run => run.firstP95).sort((a, b) => a - b);
  const first = runs.flatMap(run => run.firstWordsSec);
  const out = {};
  for (const name of Object.keys(runs[0])) {
    if (typeof runs[0][name] !== 'number') continue;
    out[name] = runs.reduce((sum, run) => sum + run[name], 0) / runs.length;
  }
  return { ...out, p95: percentile(first, 95), low: single[0], high: single.at(-1), runs };
}

/**
 * The most users whose first word comes within `limitSec` for 95 of 100 messages
 * (over all seeds), in steps of 1 up to 20 users and of 5 above; 0 = not even 5.
 */
export function capacity(options, { limitSec = 6, seeds = 5, max = 320 } = {}) {
  const passes = users => level({ ...options, users }, seeds).p95 <= limitSec;
  let low = 0;
  let high = Math.min(5, max);
  while (passes(high)) {
    if (high === max) return max;
    low = high;
    high = Math.min(high * 2, max);
  }
  const step = high <= 20 ? 1 : 5;
  while (high - low > step) {
    const middle = Math.round((low + high) / 2 / step) * step;
    if (middle <= low || middle >= high) break;
    if (passes(middle)) low = middle;
    else high = middle;
  }
  return low;
}

/** Card name + `a=1,b=2,list=0.8/0.7` → engine parameters and the trace variant they need. */
export function cardParams(name, extra = '') {
  if (!CARDS[name]) throw new Error(`unknown card ${name}: ${Object.keys(CARDS).join(', ')}`);
  const all = { ...CARDS[name] };
  for (const part of extra.split(',').filter(Boolean)) {
    const [key, value] = part.split('=');
    if (value === 'true' || value === 'false') all[key] = value === 'true';
    else if (/^[\d.]+(\/[\d.]+)+$/.test(value)) all[key] = value.split('/').map(Number);
    else all[key] = Number.isNaN(Number(value)) ? value : Number(value);
  }
  const { preserveThinking = false, ...params } = all;
  return { params, preserveThinking };
}

/** The `--set` text that gives a card these parameters. */
export function setOption(params) {
  return Object.entries(params)
    .map(([key, value]) => `${key}=${Array.isArray(value) ? value.join('/') : value}`)
    .join(',');
}

const COLUMNS = [
  ['Users', l => l.users],
  ['Turns/min', l => l.turnsPerMin.toFixed(1)],
  ['TTFT p50 / p95 (ms)', l => `${Math.round(l.firstP50 * 1000)} / ${Math.round(l.p95 * 1000)}`],
  ['p95 range of seeds (s)', l => `${l.low.toFixed(1)}–${l.high.toFixed(1)}`],
  ['Turn p95 (s)', l => l.turnP95.toFixed(1)],
  ['vLLM running avg / max', l => `${l.runningAvg.toFixed(1)} / ${Math.round(l.runningMax)}`],
  ['waiting avg / max', l => `${l.waitingAvg.toFixed(1)} / ${Math.round(l.waitingMax)}`],
  ['KV cache max', l => `${Math.round(l.kvMax * 100)}%`],
  ['Gen tok/s', l => Math.round(l.generatedPerSec)],
  ['Prompt tok/s', l => Math.round(l.promptPerSec)],
  ['of it fresh', l => Math.round(l.freshPerSec)],
  ['Preemptions/min', l => l.preemptionsPerMin.toFixed(1)],
  [
    'Prompt / fresh tokens per turn',
    l => `${Math.round(l.promptPerTurn)} / ${Math.round(l.freshPerTurn)}`
  ]
];

export function renderLevels(levels) {
  return [
    `| ${COLUMNS.map(([name]) => name).join(' | ')} |`,
    `| ${COLUMNS.map(() => '---:').join(' | ')} |`,
    ...levels.map(l => `| ${COLUMNS.map(([, of]) => of(l)).join(' | ')} |`)
  ].join('\n');
}

function main() {
  const option = (name, fallback) => {
    const index = process.argv.indexOf(`--${name}`);
    return index >= 0 ? process.argv[index + 1] : fallback;
  };
  const card = option('card', 'today');
  const { params, preserveThinking } = cardParams(card, option('set', ''));
  const traces = loadTraces(option('traces'), { preserveThinking });
  const mix = loadMix(option('mix', 'capacity-gpu'));
  const seeds = Number(option('seeds', 5));
  const users = option('users', '10,20,30,40,60').split(',').map(Number);
  console.log(`SIMULATED · card ${card} · mix ${mix.name} · ${seeds} seeds\n`);
  console.log(renderLevels(users.map(n => level({ traces, mix, params, users: n }, seeds))));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
