// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyChange,
  copyTools,
  problemsOf,
  targetsOf,
  toolsFolderOf
} from '../../tests/evals/harness/changes.mjs';
import {
  causeOf,
  decide,
  exampleOf,
  withReasoning,
  groupsOf,
  proposalPrompt
} from '../../tests/evals/harness/improve.mjs';
import { checkOutput, tasksOf } from '../../tests/evals/harness/tasks.mjs';

const APP = 'apps/harness-assistant.json#system';
const run = (task, score, more = {}) => ({
  task,
  kind: task,
  prompt: `Do ${task}`,
  answer: 'Done.',
  steps: [],
  checks: { score, results: [{ name: 'right', passed: score === 1 }] },
  ...more
});
const runs = (task, scores) => scores.map(score => run(task, score));

describe('the texts the improvement loop may change', () => {
  let contents;
  beforeEach(() => {
    contents = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-changes-'));
    fs.mkdirSync(path.join(contents, 'apps'));
    fs.mkdirSync(toolsFolderOf(contents));
    const write = (file, value) =>
      fs.writeFileSync(path.join(contents, file), JSON.stringify(value));
    write('apps/harness-assistant.json', {
      description: { en: 'For people', de: 'Für Menschen' },
      system: { en: 'Be brief. Be kind.', de: 'Sei kurz. Sei nett.' }
    });
    write('harness-tools/search.json', {
      name: { en: 'Search', de: 'Suche' },
      description: { en: 'Finds pages', de: 'Findet Seiten' },
      parameters: { properties: { query: { description: { en: 'Words', de: 'Wörter' } } } }
    });
  });
  afterEach(() => fs.rmSync(contents, { recursive: true, force: true }));

  const both = (en, de) => ({
    edits: [
      { target: `${APP}.en`, ...en },
      { target: `${APP}.de`, ...de }
    ]
  });

  it('are the instructions of the app and the descriptions of the tools', () => {
    expect([...targetsOf(contents).keys()]).toEqual([
      `${APP}.en`,
      `${APP}.de`,
      'tools/search.json#description.en',
      'tools/search.json#description.de',
      'tools/search.json#parameters.properties.query.description.en',
      'tools/search.json#parameters.properties.query.description.de'
    ]);
  });

  it('are replaced or appended to, in the order of the changes', () => {
    applyChange(
      contents,
      both({ old: 'Be brief.', new: 'Cost: $& 5.' }, { old: '', new: 'Prüfe es.' })
    );
    const targets = targetsOf(contents);
    expect(targets.get(`${APP}.en`)).toBe('Cost: $& 5. Be kind.');
    expect(targets.get(`${APP}.de`)).toBe('Sei kurz. Sei nett.\nPrüfe es.');
  });

  it('reach the server, which reads the tools it ships in place', () => {
    const root = path.resolve(import.meta.dirname, '../..');
    const shipped = path.join(root, 'server/defaults/tools');
    fs.rmSync(toolsFolderOf(contents), { recursive: true });
    copyTools(shipped, contents);
    const target = 'tools/delegate.json#description';
    applyChange(contents, {
      edits: ['en', 'de'].map(language => ({
        target: `${target}.${language}`,
        old: '',
        new: 'A new sentence.'
      }))
    });
    const code = `import('${root}/server/services/tools/shippedToolDefinitions.js').then(m =>
      console.log(m.readShippedToolDefinitions(['delegate']).get('delegate').description.en))`;
    const read = env =>
      execFileSync(
        process.execPath,
        ['--import', `${root}/tests/evals/harness/tool-texts.mjs`, '-e', code],
        { encoding: 'utf8', env: { ...process.env, ...env } }
      );
    expect(read({ HARNESS_TOOLS_DIR: toolsFolderOf(contents) })).toContain('A new sentence.');
    expect(read({ HARNESS_TOOLS_DIR: '' })).not.toContain('A new sentence.');
  });

  it('refuse a change that is unclear, too long, in one language or about a test task', () => {
    const targets = targetsOf(contents);
    const good = both({ old: '', new: 'Check it.' }, { old: '', new: 'Prüfe es.' });
    expect(problemsOf(good, targets)).toEqual([]);
    expect(problemsOf(null, targets)).toHaveLength(1);
    expect(problemsOf({ edits: [{ target: 'config/platform.json#x.en' }] }, targets)).toEqual([
      'There is no text "config/platform.json#x.en".'
    ]);
    expect(problemsOf({ edits: [good.edits[0]] }, targets)[0]).toMatch(/system\.de must be/);
    const twice = both({ old: 'Be', new: 'x' }, { old: '', new: 'y' });
    expect(problemsOf(twice, targets)[0]).toMatch(/exactly once/);
    const targetOf = good.edits[0].target;
    const sameTwice = { edits: [{ target: targetOf, old: '', new: 'One.' }, ...good.edits] };
    expect(problemsOf(sameTwice, targets)).toEqual([]);
    const gone = { edits: [...sameTwice.edits, { target: targetOf, old: 'One.', new: 'Two.' }] };
    expect(problemsOf(gone, targets)).toEqual([]);
    gone.edits.push({ target: targetOf, old: 'One.', new: 'Three.' });
    expect(problemsOf(gone, targets)[0]).toMatch(/exactly once/);
    const long = both({ old: '', new: 'x'.repeat(601) }, { old: '', new: 'y' });
    expect(problemsOf(long, targets)[0]).toMatch(/more than 600/);
    const taught = both({ old: '', new: 'Read orders.csv first.' }, { old: '', new: 'y' });
    expect(problemsOf(taught, targets, tasksOf('dev'))[0]).toMatch(/orders\.csv/);
  });
});

describe('the improvement loop', () => {
  it('groups failed runs by cause, the largest group first', () => {
    const failedTool = run('b', 0, {
      steps: [
        { kind: 'call', tool: 'webSearch', callId: '1' },
        { kind: 'result', callId: '1', error: true, text: 'no' }
      ]
    });
    const groups = groupsOf([
      run('a', 1),
      failedTool,
      run('c', 0.5),
      run('c', 0.5),
      run('d', 0, { error: 'timeout' })
    ]);
    expect(groups.map(group => [group.cause, group.records.length])).toEqual([
      ['c: wrong or incomplete without using a tool', 2],
      ['got an error from webSearch', 1],
      ['ran out of time', 1]
    ]);
    expect(causeOf(run('e', 0, { answer: ' ' }))).toBe('gave no answer');
  });

  it('keeps a change only when more runs are right and nothing gets clearly worse', () => {
    // Sorted by id, "a" and "c" are shown to the proposer, "b" and "d" are not.
    const before = [
      ...runs('a', [0, 0, 0]),
      ...runs('b', [1, 1, 1]),
      ...runs('c', [0, 0, 1]),
      ...runs('d', [1, 1, 0])
    ];
    const after = (a, b, c, d) => [
      ...runs('a', a),
      ...runs('b', b),
      ...runs('c', c),
      ...runs('d', d)
    ];
    const good = decide(before, after([1, 1, 0], [1, 1, 1], [0, 1, 0], [1, 1, 0]));
    expect(good).toMatchObject({ keep: true, reasons: [] });
    expect(good.gained).toBeCloseTo(2);

    const oneMore = decide(before, after([1, 0, 0], [1, 1, 1], [0, 0, 1], [1, 1, 0]));
    expect(oneMore.keep).toBe(false);

    const lost = decide(before, after([1, 1, 1], [1, 1, 1], [1, 1, 1], [0, 0, 0]));
    expect(lost.reasons).toContain('d got worse');

    const unseen = decide(before, after([1, 1, 1], [1, 1, 0], [1, 1, 1], [1, 1, 0]));
    expect(unseen.reasons).toEqual(['the tasks that were not shown got worse']);
  });

  it('shows the proposer the failed run, the texts of the used tools and what was tried', () => {
    const failed = run('a', 0, { steps: [{ kind: 'call', tool: 'search', args: { query: 'x' } }] });
    const targets = new Map([
      [`${APP}.en`, 'Be brief.'],
      ['tools/search.json#description.en', 'Finds pages'],
      ['tools/other.json#description.en', 'Not used']
    ]);
    const prompt = proposalPrompt({ cause: 'a cause', records: [failed] }, targets, [
      { reason: 'an old idea' }
    ]);
    for (const part of [
      'Do a',
      'CALL search',
      'right',
      'Be brief.',
      'Finds pages',
      'an old idea'
    ]) {
      expect(prompt).toContain(part);
    }
    expect(prompt).not.toContain('Not used');
  });

  it('turns a right run into an example with every message before the answer', () => {
    const startedAt = '2027-01-02T01:00:00.000Z';
    const at = Date.parse(startedAt);
    const record = run('a', 1, {
      startedAt,
      endedAt: '2027-01-02T01:00:20.000Z',
      attempt: 1,
      model: 'm'
    });
    const ask = { role: 'user', content: [{ type: 'text', text: 'Do a\n\nFiles' }] };
    const call = { role: 'assistant', tool_calls: [{ id: '1' }] };
    const result = { role: 'tool', tool_call_id: '1', content: 'found' };
    const dumps = [
      { at: at + 1000, body: { messages: [ask] } },
      { at: at + 9000, body: { messages: [ask, call, result], tools: [{ type: 'function' }] } },
      { at: at + 12000, body: { messages: [{ role: 'user', content: 'Name this chat' }] } },
      // The same task in its next attempt.
      { at: at + 21000, body: { messages: [ask, call, result, call, result] } }
    ];
    expect(exampleOf(record, dumps)).toMatchObject({
      tools: [{ type: 'function' }],
      messages: [ask, call, result, { role: 'assistant', content: 'Done.' }]
    });
    expect(exampleOf(record, [{ at: at + 1000, body: { contents: [] } }])).toBeNull();
    // Asked twice with the same messages: the first answer was thrown away with its thought.
    const thought = { kind: 'thought', text: 'Let me see' };
    const asked = { at: at + 1000, body: { messages: [ask] } };
    const thinking = { ...record, steps: [thought] };
    expect(exampleOf(thinking, [asked]).reasoning).toBe(true);
    expect(exampleOf(thinking, [asked, { ...asked, at: at + 2000 }]).reasoning).toBe(false);
  });

  it('puts the thought of each model call into its message', () => {
    const question = { role: 'user', content: 'Do a' };
    const call = { role: 'assistant', tool_calls: [{ id: '1' }] };
    const result = { role: 'tool', tool_call_id: '1', content: 'found' };
    const answer = { role: 'assistant', content: 'Done.' };
    const thought = text => ({ kind: 'thought', text });
    expect(
      withReasoning(
        [question, call, result, answer],
        [thought('I look.'), { kind: 'call' }, thought('I have it.'), { kind: 'text' }]
      )
    ).toEqual([
      question,
      { ...call, reasoning_content: 'I look.' },
      result,
      { ...answer, reasoning_content: 'I have it.' }
    ]);
    // A thought that is missing could be the one of any call.
    expect(withReasoning([question, call, result, answer], [thought('I look.')])).toBeNull();
    expect(withReasoning([question, answer], undefined)).toBeNull();
  });

  it('has practice tasks with other data, as often as needed', () => {
    const first = tasksOf('practice-1');
    expect(first).toHaveLength(14);
    expect(new Set(first.map(task => task.id)).size).toBe(14);
    for (const task of first) {
      expect(checkOutput(task, { answer: '', files: [] }).score).toBe(0);
    }
    const known = new Set(tasksOf('all').map(task => JSON.stringify(task.files)));
    // With this seed every site stays within its budget, unless the task makes one go over it.
    const report = tasksOf('practice-388').find(task => task.kind === 'long-report');
    expect(JSON.stringify(report.files)).not.toMatch(/undefined|NaN/);
    for (const task of [...first, ...tasksOf('practice-2'), ...tasksOf('practice-3')]) {
      expect(known.has(JSON.stringify(task.files))).toBe(false);
      known.add(JSON.stringify(task.files));
    }
    // No set may fail to build, whatever its numbers.
    expect(tasksOf('practice-179494')).toHaveLength(14);
    const held = tasksOf('held').map(task => task.prompt);
    for (const task of tasksOf('practice-2')) expect(held).not.toContain(task.prompt);
    expect(() => tasksOf('practice-0')).toThrow(/Unknown split/);
  });

  const passes = (task, name, output) =>
    checkOutput(task, { answer: '', files: [], ...output }).results.find(
      result => result.name === name
    ).passed;

  it('finds a rate that is written into a formula', () => {
    const task = tasksOf('practice-1').find(({ kind }) => kind === 'cost-plan');
    const rates = [...task.prompt.matchAll(/(\d+) %/g)].map(match => Number(match[1]));
    const tax = rates.at(-1);
    const withFormula = formula => ({
      files: [{ name: 'plan.xlsx', text: '', values: rates, formulas: [formula] }]
    });
    const name = 'the rates are cells of their own';
    expect(passes(task, name, withFormula(`D9*B${tax}+'Tax ${tax}%'!B2`))).toBe(true);
    for (const part of [tax / 100, `${tax}%`, `${tax}/100`, 1 + tax / 100]) {
      expect(passes(task, name, withFormula(`D9*${part}`))).toBe(false);
    }
  });

  it('takes the start of the common hour, not the end of the one before', () => {
    const name = 'the earliest hour';
    const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
    const clock = hour => `${hour > 12 ? hour - 12 : hour} ${hour > 11 ? 'pm' : 'am'}`;
    for (const set of [1, 3, 5, 7, 9]) {
      const task = tasksOf(`practice-${set}`).find(({ kind }) => kind === 'common-hour');
      const fits = text => passes(task, name, { answer: text });
      const [day, hour] = days
        .flatMap(d => [9, 10, 11, 13, 14, 15, 16].map(h => [d, h]))
        .find(([d, h]) => fits(`${d} at ${h}:00.`));
      expect(fits(`${day}, ${hour}–${hour + 1}.`)).toBe(true);
      expect(fits(`${day}, ${hour - 1}–${hour}.`)).toBe(false);
      expect(fits(`${day} from ${hour - 1}:00 to ${hour}:00.`)).toBe(false);
      expect(fits(`${day} at ${hour}:30.`)).toBe(false);
      if (hour > 12) expect(fits(`${day} at ${clock(hour)}.`)).toBe(true);
    }
  });
});
