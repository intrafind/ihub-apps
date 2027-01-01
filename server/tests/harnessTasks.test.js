// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { combine, judgePrompt } from '../../tests/evals/harness/judge.mjs';
import { checkOutput, tasksOf } from '../../tests/evals/harness/tasks.mjs';
import { amountPattern, datePattern, resultIds } from '../../tests/evals/harness/lib.mjs';

const matches = (pattern, text) => new RegExp(pattern, 'iu').test(text);

describe('the tasks of the harness comparison', () => {
  it('has every kind once to improve with and once held back, with different data', () => {
    const dev = tasksOf('dev');
    const held = tasksOf('held');
    expect(held.map(task => task.kind)).toEqual(dev.map(task => task.kind));
    dev.forEach((task, i) => expect(held[i].prompt).not.toBe(task.prompt));
    expect(new Set(tasksOf('all').map(task => task.id)).size).toBe(dev.length * 2);
  });

  it('gives the same data on every call', () => {
    const plain = list => list.map(({ prompt, files }) => ({ prompt, files }));
    expect(plain(tasksOf('all'))).toEqual(plain(tasksOf('all')));
  });

  it('gives no points for an empty answer', () => {
    for (const task of tasksOf('all')) {
      expect({ id: task.id, score: checkOutput(task, { answer: '', files: [] }).score }).toEqual({
        id: task.id,
        score: 0
      });
    }
  });

  it('reads amounts and dates in English and German', () => {
    for (const text of ['985,064.13', '985.064,13 €', '985064.13', '985 064,13']) {
      expect(matches(amountPattern(985064.13, { rounded: false }), text)).toBe(true);
    }
    expect(matches(amountPattern(985064.13, { rounded: false }), '985,064.31')).toBe(false);
    expect(matches(amountPattern(5064), '15,064')).toBe(false);
    for (const text of [
      '22 March 2027',
      'March 22, 2027',
      '22. März 2027',
      '22.03.2027',
      '2027-03-22'
    ]) {
      expect(matches(datePattern('2027-03-22'), text)).toBe(true);
    }
    for (const text of [
      '23. März 2027',
      '22 March 2028',
      'March 22, 2028',
      '22.03.2028',
      '22.03.28',
      '22 Mar. 2028'
    ]) {
      expect(matches(datePattern('2027-03-22'), text)).toBe(false);
    }
    expect(matches(datePattern('2027-03-22'), 'am 22. März, 2 Personen')).toBe(true);
    expect(matches(amountPattern(857.2), '857,20')).toBe(true);
    expect(matches(amountPattern(857.2), '1 857,20')).toBe(false);
    expect(matches(amountPattern(75, { rounded: false }), '75.99')).toBe(false);
    expect(matches(amountPattern(75, { rounded: false }), '**75,00 €**')).toBe(true);
  });

  it('reads the ids of the last result line', () => {
    expect([...resultIds('RESULT: 1\n\n**RESULT:** INV-1, `INV-2`.')]).toEqual(['INV-1', 'INV-2']);
    expect(resultIds('no such line')).toBeNull();
  });

  it('the blind reader: no lane name in the prompt, a winner only when named in both orders', () => {
    const [task] = tasksOf('dev');
    const record = { lane: 'ihub-full', harness: 'ihub', model: 'm-1', answer: 'x', files: [] };
    const prompt = judgePrompt(task, record, { ...record, lane: 'claude', harness: 'claude-code' });
    expect(prompt).not.toMatch(/ihub-full|claude-code|m-1/);
    expect(combine({ winner: 'A' }, { winner: 'B' })).toBe('a');
    expect(combine({ winner: 'B' }, { winner: 'A' })).toBe('b');
    expect(combine({ winner: 'A' }, { winner: 'A' })).toBe('tie');
  });
});
