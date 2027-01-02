// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen } from '@testing-library/react';
import BranchNote from '../../../client/src/features/workflows/editor/steps/BranchNote';
import { rowsOf } from '../../../client/src/features/workflows/editor/steps/stepListLayout';
import { valueName } from '../../../client/src/features/workflows/editor/steps/stepSummary';

const agent = (id, extra = {}) => ({ id, kind: 'agent-step', instructions: id, ...extra });
const branch = (id, ifTrue, ifFalse = [], extra = {}) => ({
  id,
  kind: 'branch',
  when: { exists: { ref: 'input.mail' } },
  ifTrue,
  ifFalse,
  ...extra
});
const start = { id: 'start', kind: 'start', inputs: { mail: { type: 'text' } } };

/** The places below each step, as `type branch.arm <before`. */
const placesOf = steps =>
  Object.fromEntries(
    rowsOf(steps).map(({ step, below }) => [
      step.id,
      below.map(({ type, arm, before }) =>
        [type, arm ? `${arm.branch}.${arm.arm}` : 'all', `<${before}`].join(' ')
      )
    ])
  );
const emptyOf = steps =>
  Object.values(placesOf(steps))
    .flat()
    .filter(place => place.startsWith('empty'))
    .map(place => place.split(' ')[1]);

describe('the rows of the step list', () => {
  it('offers both ways of a Branch without steps', () => {
    expect(emptyOf([start, branch('a', [])])).toEqual(['a.ifTrue', 'a.ifFalse']);
  });

  it('indents a nested Branch and shows the empty No of each, the inner one first', () => {
    const steps = [
      start,
      branch('a', ['b']),
      branch('b', ['x'], [], { after: ['a'] }),
      agent('x', { after: ['b'] }),
      agent('end')
    ];
    expect(rowsOf(steps).map(row => row.path.length)).toEqual([0, 0, 1, 2, 0]);
    expect(placesOf(steps).x).toEqual([
      'add b.ifTrue <end',
      'empty b.ifFalse <end',
      'add a.ifTrue <end',
      'empty a.ifFalse <end',
      'add all <end'
    ]);
  });

  it('shows no empty way when both have steps', () => {
    expect(emptyOf([start, branch('a', ['x'], ['y']), agent('x'), agent('y')])).toEqual([]);
  });

  it('keeps the empty No of a Branch that ends inside another one', () => {
    // x is in b and runs only after a went Yes, because it reads y.
    const steps = [
      start,
      branch('a', ['y']),
      agent('y', { after: ['a'] }),
      branch('b', ['x', 'z']),
      agent('x', { after: ['b'], variables: { y: { ref: 'steps.y.output.text' } } }),
      agent('z', { after: ['b'] })
    ];
    const rows = rowsOf(steps);
    expect(rows[4].path.map(entry => entry.branch)).toEqual(['a', 'b']);
    expect(rows[5].path.map(entry => entry.branch)).toEqual(['b']);
    expect(emptyOf(steps)).toEqual(['a.ifFalse', 'b.ifFalse']);
  });
});

describe('the note of a step', () => {
  it('works the note out itself when it gets none, as on the canvas', () => {
    const steps = [start, branch('a', ['x']), agent('x')];
    render(<BranchNote steps={steps} step={steps[2]} nameOf={step => step.id} onPick={() => {}} />);
    expect(screen.queryAllByTestId('runs-only-x')).toHaveLength(1);
  });
});

describe('the name of a value', () => {
  const t = (key, fallback) =>
    ({ approvedText: 'approved text' })[key.split('.').at(-1)] || fallback;
  const steps = new Map(
    [
      { id: 'ask', kind: 'ask-person', answer: 'review', title: { en: 'OK?' } },
      { id: 'check', kind: 'check', title: { en: 'Check' } },
      { id: 'work', kind: 'agent-step', title: { en: 'Work' } }
    ].map(step => [step.id, step])
  );
  const name = reference => valueName(t, reference, steps, 'en');

  it('tells two results of one step apart', () => {
    expect(name('steps.ask.output.answer')).toBe('OK?');
    expect(name('steps.ask.output.text')).toBe('OK? → approved text');
    expect(name('steps.check.output.verdict')).toBe('Check');
    expect(name('steps.check.output.value')).toBe('Check → value');
    expect(name('steps.work.output.text')).toBe('Work');
    expect(name('steps.work.output.data.urgent')).toBe('Work → urgent');
  });
});
