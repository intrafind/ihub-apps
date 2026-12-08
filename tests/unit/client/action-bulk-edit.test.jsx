// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The bulk edit model of an installation's actions (`actionBulkEdit.js`), and
 * the scheduled task's approval controls under "Always ask, every call".
 */
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import {
  applyRecommended,
  effectiveSideEffect,
  filterActions,
  filterCounts,
  isActionMode,
  sideEffectsPayload,
  storedSideEffects,
  withSideEffects
} from '../../../client/src/features/admin/components/integrations/actionBulkEdit';

const mockAnswer = jest.fn();
jest.mock('../../../client/src/api', () => ({
  answerScheduledTaskApproval: (...args) => mockAnswer(...args)
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallback) => (typeof fallback === 'string' ? fallback : key),
    i18n: { language: 'en' }
  })
}));

const ApprovalControls =
  require('../../../client/src/features/tasks/components/ApprovalControls').default;

const ACTIONS = [
  { name: 'list', sideEffect: 'read' },
  { name: 'write', sideEffect: 'write' },
  { name: 'drop', sideEffect: 'destructive' },
  { name: 'odd', sideEffect: 'unknown' },
  { name: 'bare' }
];

describe('actionBulkEdit', () => {
  test('the admin value wins over what the system says; only declared values are kept', () => {
    expect(storedSideEffects([{ name: 'a', sideEffectOverride: 'read' }, { name: 'b' }])).toEqual({
      a: 'read'
    });
    expect(effectiveSideEffect(ACTIONS[3], { odd: 'read' })).toBe('read');
    expect(effectiveSideEffect(ACTIONS[4], {})).toBe('unknown');
    expect(filterCounts(ACTIONS, { odd: 'read' })).toEqual({
      all: 5,
      read: 2,
      write: 1,
      destructive: 1,
      unknown: 1
    });
    expect(filterActions(ACTIONS, 'unknown', {}).map(a => a.name)).toEqual(['odd', 'bare']);
  });

  test('recommended: confirms what is declared, deletes ask every time, the rest inherit', () => {
    const { sideEffects, approval } = applyRecommended({
      actions: ACTIONS,
      sideEffects: { odd: 'write' },
      approval: { default: 'always', actions: { write: 'always' } }
    });
    // `odd` keeps the admin's earlier value: recommended never invents a side effect.
    expect(sideEffects).toEqual({
      list: 'read',
      write: 'write',
      drop: 'destructive',
      odd: 'write'
    });
    expect(approval).toEqual({ default: 'writes', actions: { drop: 'strict' } });
  });

  test('the payload sends changes only, null for a removed admin value', () => {
    const stored = { list: 'read', drop: 'destructive' };
    const draft = withSideEffects(withSideEffects(stored, ['drop'], null), ['write'], 'write');
    expect(sideEffectsPayload(stored, draft)).toEqual({ drop: null, write: 'write' });
    expect(sideEffectsPayload(stored, { ...stored })).toBeNull();
  });

  test('"never" is not offered per action: it could not loosen the integration', () => {
    expect(isActionMode('never')).toBe(false);
    expect(['writes', 'always', 'strict'].every(isActionMode)).toBe(true);
  });
});

describe('scheduled task approval controls', () => {
  const run = extra => ({
    id: 'run-1',
    approval: { toolId: 'github__delete_file', args: {}, ...extra }
  });

  beforeEach(() => mockAnswer.mockReset().mockResolvedValue({}));

  test('offers "Always allow for this task" by default', () => {
    render(<ApprovalControls taskId="t1" run={run()} />);
    expect(screen.getByLabelText('Always allow for this task')).toBeInTheDocument();
  });

  test('under "Always ask, every call" the option is gone and never sent', async () => {
    render(<ApprovalControls taskId="t1" run={run({ alwaysAllowOffered: false })} />);
    expect(screen.queryByLabelText('Always allow for this task')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await screen.findByRole('button', { name: 'Approve' });
    expect(mockAnswer).toHaveBeenCalledWith('t1', 'run-1', {
      decision: 'approve',
      alwaysAllow: false
    });
  });
});
