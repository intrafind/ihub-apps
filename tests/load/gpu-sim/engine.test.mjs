// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BlockPool, CpuTier } from './blockPool.mjs';
import { Engine } from './engine.mjs';

const B = 1056;

/** A request whose text is `parts`: [name, tokens] pieces, the last one the answer. */
function request(parts, output = 20) {
  const prompt = parts.reduce((sum, [, tokens]) => sum + tokens, 0);
  return {
    prompt,
    output,
    key(tokens) {
      let left = tokens;
      let name = '';
      for (const [part, size] of [...parts, [`answer-of-${JSON.stringify(parts)}`, Infinity]]) {
        name += `${part}:${Math.min(left, size)};`;
        left -= size;
        if (left <= 0) break;
      }
      return name;
    }
  };
}

/** Run until everything submitted has ended; returns the time. */
function drain(engine, now = 0) {
  for (let guard = 0; !engine.idle; guard++) {
    assert.ok(guard < 100_000, 'the engine makes progress');
    const step = engine.step(now);
    now += step ? step.ms : 1;
  }
  return now;
}

function run(engine, req, now = 0) {
  let done;
  engine.submit({ ...req, onEnd: (_at, r) => (done = r) }, now);
  const end = drain(engine, now);
  return { ...done, end };
}

test('the measured cache size follows from 171 blocks and two state sets per request', () => {
  const perRequest = 173_184 / B + 2 * 3;
  assert.equal(173_184 % B, 0);
  assert.equal(Math.floor((171 / perRequest) * 173_184), 174_202);
});

test('a running 1k chat takes five blocks, as in the direct probe', () => {
  const engine = new Engine();
  engine.submit(request([['chat', 1000]], 170), 0);
  let used = 0;
  let now = 0;
  while (!engine.idle) {
    now += engine.step(now).ms;
    if (engine.running.length) used = engine.pool.used;
  }
  assert.equal(used, 5);
});

test('everything is given back at the end', () => {
  const engine = new Engine();
  for (let i = 0; i < 40; i++) engine.submit(request([[`c${i}`, 500 + 137 * i]], 60 + i), 0);
  drain(engine);
  assert.equal(engine.pool.used, 0);
  assert.equal(engine.totals.generatedTokens, 40 * 60 + (39 * 40) / 2);
  let cached = 0;
  for (const entry of engine.pool.cached.values()) cached += entry.weight;
  assert.equal(engine.pool.blank + cached, engine.pool.size);
});

test('the same prompt again resumes at its last block boundary', () => {
  const engine = new Engine();
  assert.equal(run(engine, request([['p', 5 * B + 300]])).firstHit, 0);
  assert.equal(run(engine, request([['p', 5 * B + 300]])).firstHit, 5 * B);
});

test('an append-only history resumes, a changed system prompt does not', () => {
  const engine = new Engine();
  const first = [
    ['system', 3 * B],
    ['question', 200]
  ];
  run(engine, request(first));
  const next = [...first, ['answer', 180], ['more', 100]];
  assert.equal(run(engine, request(next)).firstHit, 3 * B);
  const changed = [['other system', 3 * B], ...next.slice(1)];
  assert.equal(run(engine, request(changed)).firstHit, 0);
});

test('a prompt below one block never resumes', () => {
  const engine = new Engine();
  run(engine, request([['p', B - 10]]));
  assert.equal(run(engine, request([['p', B - 10]])).firstHit, 0);
});

test('a shared start is saved by the second request and used by the third', () => {
  const engine = new Engine();
  const shared = n =>
    request([
      ['shared', 4 * B + 100],
      [`own ${n}`, 3 * B]
    ]);
  assert.equal(run(engine, shared(1)).firstHit, 0);
  assert.equal(run(engine, shared(2)).firstHit, 0);
  assert.equal(run(engine, shared(3)).firstHit, 4 * B);
});

test('a finer match unit resumes inside a block', () => {
  const engine = new Engine({ matchTokens: 64 });
  run(engine, request([['p', 900]]));
  assert.equal(run(engine, request([['p', 900]])).firstHit, 896);
  const first = [['chat', 2 * B + 500]];
  run(engine, request(first));
  assert.equal(run(engine, request([...first, ['next', 700]])).firstHit, 2 * B + 448);
  assert.equal(engine.pool.used, 0);
});

test('a long prompt leaves room in a step for a short one', () => {
  const engine = new Engine({ maxBatchTokens: 16_384, longPromptChunk: 4352 });
  engine.submit(request([['long', 60_000]]), 0);
  engine.submit(request([['short', 700]]), 0);
  assert.equal(engine.step(0).prefill, 4 * B + 700);
});

test('without prefix caching nothing resumes', () => {
  const engine = new Engine({ prefixCaching: false });
  run(engine, request([['p', 5 * B]]));
  assert.equal(run(engine, request([['p', 5 * B]])).firstHit, 0);
});

test('the least recently used prompt loses its place first', () => {
  const engine = new Engine({ poolBlocks: 40 });
  const doc = name => request([[name, 10 * B + 50]]);
  run(engine, doc('a'));
  run(engine, doc('b'));
  run(engine, doc('a'));
  run(engine, doc('c'));
  assert.equal(run(engine, doc('a')).firstHit, 10 * B);
  assert.equal(run(engine, doc('b')).firstHit, 0);
});

test('main memory gives back what the card had to drop, for a delay', () => {
  const engine = new Engine({ poolBlocks: 40, cpuBlocks: 400, cpuLoadMsPerBlock: 2 });
  const doc = name => request([[name, 20 * B + 50]]);
  for (const name of ['a', 'b', 'c']) run(engine, doc(name));
  const again = run(engine, doc('a'), 1_000_000);
  assert.equal(again.firstHit, 20 * B);
  assert.ok(again.firstTokenAt - 1_000_000 >= 2 * 20, 'loading takes time');
});

test('requests beyond the pool wait, and preempted ones still end', () => {
  const engine = new Engine({ poolBlocks: 29 });
  const ended = [];
  for (let i = 0; i < 12; i++) {
    engine.submit({ ...request([[`p${i}`, B - 20]], 400), onEnd: (_t, r) => ended.push(r) }, 0);
  }
  engine.step(0);
  assert.ok(engine.gauges().waiting > 0);
  drain(engine);
  assert.equal(ended.length, 12);
  assert.ok(engine.totals.preemptions > 0);
  assert.equal(engine.pool.used, 0);
});

test('a 2,048 token budget reads one block of a long prompt per step', () => {
  const engine = new Engine({ maxBatchTokens: 2048 });
  engine.submit(request([['a', 14_000]]), 0);
  engine.submit(request([['b', 14_000]]), 0);
  assert.equal(engine.step(0).prefill, B);
  assert.equal(engine.gauges().waiting, 1);
  const wide = new Engine({ maxBatchTokens: 4 * B + 10 });
  wide.submit(request([['a', 14_000]]), 0);
  assert.equal(wide.step(0).prefill, 4 * B);
});

test('a budget below one block reads up to the boundary and then goes on', () => {
  const engine = new Engine({ maxBatchTokens: 500 });
  engine.submit(request([['a', 3000]]), 0);
  assert.deepEqual(
    [500, 500, 56, 500].map(() => engine.step(0).prefill),
    [500, 500, 56, 500]
  );
});

test('a request that can never fit is refused', () => {
  assert.throws(() => new Engine({ poolBlocks: 20 }).submit(request([['p', 30 * B]]), 0));
});

test('a superseded entry goes before the least recently used one', () => {
  const pool = new BlockPool(3);
  for (const key of ['a', 'b', 'c']) {
    pool.allocate(1);
    pool.publish(key, 1);
    pool.unref(key);
  }
  pool.supersede('c');
  pool.allocate(1);
  assert.deepEqual([...pool.cached.keys()], ['a', 'b']);
});

test('main memory keeps within its size', () => {
  const cpu = new CpuTier(4);
  for (const key of ['a', 'b', 'c']) cpu.store(key, 2);
  assert.equal(cpu.has('a'), false);
  assert.equal(cpu.used, 4);
});

test('with two draft tokens a running chat holds 3 state sets, and gets 2.5 tokens a step', () => {
  const engine = new Engine({ draftTokens: 2, decodeStates: 3 });
  engine.submit(request([['chat', 500]], 250), 0);
  let used = 0;
  let steps = 0;
  while (!engine.idle) {
    engine.step(steps++);
    if (engine.running.length) used = engine.pool.used;
  }
  assert.equal(used, 1 + 3 * 3);
  assert.equal(engine.totals.generatedTokens, 250);
  assert.ok(Math.abs(250 / 2.548 + 1 - steps) <= 1, `${steps} steps`);
  assert.equal(engine.pool.used, 0);
});

test('with draft tokens the state at a block boundary inside an answer is still kept', () => {
  const engine = new Engine({ draftTokens: 2, decodeStates: 3 });
  const first = [['question', B - 50]];
  run(engine, request(first, 200));
  const answer = [`answer-of-${JSON.stringify(first)}`, 200];
  assert.equal(run(engine, request([...first, answer, ['more', 100]])).firstHit, B);
});

test('a hit that leaves no room for the rest is shortened when nothing else runs', () => {
  const engine = new Engine({ poolBlocks: 29 });
  const start = [['shared', 16 * B + 10]];
  run(engine, request(start, 5));
  // 23 blocks and two state sets fill the card; the saved state would have to stay as well.
  const next = run(engine, request([...start, ['more', 6 * B]], 5));
  assert.equal(next.firstHit, 0);
  assert.equal(engine.pool.used, 0);
});

test('a prefix on its way from main memory is not a free hit for others', () => {
  const engine = new Engine({ poolBlocks: 60, cpuBlocks: 500, cpuLoadMsPerBlock: 100 });
  const first = [['p', 5 * B + 300]];
  const readyAt = run(engine, request(first)).end;
  let now = run(engine, request([['other', 50 * B]]), readyAt).end;
  const [one, two] = [1, 2].map(n => engine.submit(request([...first, [`more ${n}`, 50]]), now));
  now += engine.step(now)?.ms ?? 1;
  assert.equal(engine.loading.length, 2, 'both wait for their own copy');
  drain(engine, now);
  assert.equal(one.firstHit, 5 * B);
  assert.equal(two.firstHit, 5 * B);
  assert.ok(two.firstTokenAt - two.arrivedAt >= 8 * 100);
  assert.equal(engine.pool.used, 0);
});

test('a request that is cancelled while it loads gives everything back', () => {
  const engine = new Engine({ poolBlocks: 60, cpuBlocks: 500, cpuLoadMsPerBlock: 100 });
  const first = [['p', 5 * B + 300]];
  const end = run(engine, request([['other', 50 * B]]), run(engine, request(first)).end).end;
  const entry = engine.submit(request([...first, ['more', 50]]), end);
  engine.step(end);
  assert.equal(engine.loading.length, 1);
  engine.cancel(entry);
  assert.ok(engine.idle);
  assert.equal(engine.pool.used, 0);
});

/** Submit [name, tokens, output, at] requests; returns the names in order of their first word. */
function order(params, list) {
  const engine = new Engine(params);
  const entries = list.map(([name, tokens, output, at]) => [
    name,
    engine.submit(request([[name, tokens]], output), at)
  ]);
  drain(engine, Math.max(...list.map(([, , , at]) => at)));
  const names = entries.sort((a, b) => a[1].firstTokenAt - b[1].firstTokenAt).map(([n]) => n);
  return { engine, names, entries: Object.fromEntries(entries) };
}

test('priority: a short prompt overtakes a long one that still waits', () => {
  const list = [
    ['running', 60_000, 50, 0],
    ['long', 60_000, 20, 1],
    ['short', 2_000, 20, 2]
  ];
  const params = { poolBlocks: 80 };
  assert.deepEqual(order(params, list).names, ['running', 'long', 'short']);
  for (const priority of ['size', 'aged']) {
    assert.deepEqual(order({ ...params, priority }, list).names.slice(-1), ['long'], priority);
  }
});

test('priority "aged": a long prompt keeps its place against much later ones', () => {
  const list = [
    ['long', 40_000, 20, 0],
    ['late', 2_000, 20, 20_000]
  ];
  const params = { poolBlocks: 60 };
  assert.equal(order({ ...params, priority: 'size' }, list).names[0], 'late');
  assert.equal(order({ ...params, priority: 'aged' }, list).names[0], 'long');
});

test('priority: an arrival never throws out a running request', () => {
  const engine = new Engine({ poolBlocks: 80, priority: 'size' });
  const long = engine.submit(request([['long', 60_000]], 20), 0);
  const now = engine.step(0).ms;
  engine.submit(request([['short', 30_000]], 20), now);
  drain(engine, now);
  assert.equal(long.preempted, 0);
});

test('two prompts that each fit alone start together; then one has to go back', () => {
  const list = [
    ['short', 30_000, 20, 0],
    ['long', 45_000, 20, 1]
  ];
  for (const priority of [null, 'size']) {
    const { engine, entries } = order(
      { poolBlocks: 60, maxBatchTokens: 16_384, longPromptChunk: 4_352, priority },
      list
    );
    assert.ok(engine.totals.preemptions > 0, String(priority));
    assert.equal(entries.short.preempted, 0);
    assert.ok(entries.long.preempted > 0);
  }
});

test('holdLongFrom: one very long prompt at a time, in order, until its answer has ended', () => {
  const card = { poolBlocks: 400, maxBatchTokens: 16_384, holdLongFrom: 40_000 };
  for (const priority of [null, 'aged']) {
    const engine = new Engine({ ...card, priority });
    const ends = {};
    const submit = (name, tokens, output, at) =>
      engine.submit(
        { ...request([[name, tokens]], output), onEnd: when => (ends[name] = when) },
        at
      );
    const first = submit('first', 40_000, 50, 0);
    const second = submit('second', 90_000, 50, 1);
    const third = submit('third', 45_000, 50, 2);
    const short = submit('short', 39_999, 5, 3);
    drain(engine, 3);
    assert.ok(short.firstTokenAt < second.firstTokenAt, 'a shorter one passes');
    assert.ok(second.scheduledAt >= ends.first, 'not before the whole answer');
    assert.ok(third.scheduledAt >= ends.second, 'first come, first served, not by size');
    if (priority) assert.equal(second.priority, 1 + 90_000 / 4, 'from its arrival');
    assert.equal(first.preempted + second.preempted + third.preempted, 0);
  }
});

test('holdLongFrom: on an idle card too, the next one waits until iHub has seen the end', () => {
  const engine = new Engine({ poolBlocks: 400, maxBatchTokens: 16_384, holdLongFrom: 40_000 });
  let ended;
  engine.submit({ ...request([['one', 40_000]], 1), onEnd: at => (ended = at) }, 0);
  const next = engine.submit(request([['two', 40_000]], 1), 0);
  let now = 0;
  let step;
  while ((step = engine.step(now))) now += step.ms;
  assert.equal(next.scheduledAt ?? null, null);
  assert.equal(engine.wakeAfter(now), ended);
  assert.ok(engine.step(ended));
  assert.ok(next.scheduledAt >= ended);
});

test('holdLongFrom: a person who gives up leaves the queue, and the next one still starts', () => {
  const engine = new Engine({ poolBlocks: 400, holdLongFrom: 40_000 });
  const [one, two, three] = ['one', 'two', 'three'].map(name =>
    engine.submit(request([[name, 50_000]], 20), 0)
  );
  const now = engine.step(0).ms;
  engine.cancel(two);
  engine.cancel(one);
  drain(engine, now);
  assert.equal(two.firstTokenAt, null);
  assert.ok(three.firstTokenAt > 0);
});

test('nobody passes a first one whose next block does not fit into the step', () => {
  const list = [
    ['long', 30_000, 5, 0],
    ['middle', 5_000, 5, 1],
    ['small', 500, 5, 2]
  ];
  const { entries } = order({ poolBlocks: 200, maxBatchTokens: 2048 }, list);
  assert.ok(entries.small.firstTokenAt >= entries.long.firstTokenAt);
});

test('reading costs more per token the further into the prompt', () => {
  const at = tokens =>
    run(new Engine({ prefillMsPerTokenAt1k: 0.001 }), request([['a', tokens]], 1));
  const flat = tokens => run(new Engine(), request([['a', tokens]], 1));
  const extra = tokens => at(tokens).end - flat(tokens).end;
  assert.ok(Math.abs(extra(20_000) - 200) < 1, `${extra(20_000)}`);
  assert.ok(Math.abs(extra(40_000) - 800) < 1, `${extra(40_000)}`);
});

test('prefillInterval 2: after a step that reads, one that only writes', () => {
  const engine = new Engine({ poolBlocks: 200, prefillInterval: 2 });
  let now = 0;
  engine.submit(request([['writes', 500]], 400), 0);
  now += engine.step(now).ms;
  engine.submit(request([['reads', 20_000]], 5), now);
  const reads = [];
  for (let i = 0; i < 8; i++) {
    const step = engine.step(now);
    now += step.ms;
    reads.push(step.prefill > 0);
  }
  assert.ok(
    reads.every((read, i) => i === 0 || read !== reads[i - 1]),
    `${reads}`
  );
});
