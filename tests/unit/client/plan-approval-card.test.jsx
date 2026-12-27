// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import PlanApprovalCard from '../../../client/src/features/chat/components/plan/PlanApprovalCard';
import {
  addStep,
  moveStep,
  planRows,
  removeStep
} from '../../../client/src/features/chat/components/plan/planEdits';
import { buildToolApproval } from '../../../client/src/features/chat/runToMessage';
import { toolApprovalAnswer } from '../../../client/src/features/chat/toolApprovalAnswer';

/**
 * The card of an agent's plan that waits for approval: the person approves it,
 * changes it in place, sends it back with what to change, or cancels it. The
 * edits keep a plan that can run.
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallback, values) =>
      typeof fallback === 'string'
        ? fallback.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values?.[name] ?? ''))
        : key,
    i18n: { language: 'en' }
  })
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) => <span data-icon={name} />
}));

const agent = (id, extra = {}) => ({
  id,
  title: `Title ${id}`,
  kind: 'agent',
  instructions: `Do ${id}`,
  ...extra
});
const PLAN = {
  doneCriteria: ['Every ticket is named'],
  steps: [agent('read', { tools: ['jira:search'] }), agent('write', { uses: ['read'] })]
};
const FLOW = {
  doneCriteria: ['Done'],
  steps: [
    agent('list'),
    { id: 'tone', title: 'Tone', kind: 'ask', question: 'Formal?', answer: 'confirm' },
    {
      id: 'which',
      title: 'Which',
      kind: 'branch',
      when: { step: 'tone', equals: true },
      ifTrue: ['each']
    },
    {
      id: 'each',
      title: 'Each',
      kind: 'loop',
      over: 'list',
      steps: [agent('draft', { uses: ['item'] })]
    },
    agent('sum', { uses: ['list'] })
  ]
};

const approvalOf = (args = PLAN, extra = {}) => ({
  interactionId: 'int-1',
  status: 'pending',
  toolId: 'plan_set',
  args,
  plan: {
    tools: [
      { id: 'web-search', title: 'web-search' },
      { id: 'jira:search', title: 'Jira: Search tickets' }
    ],
    maxSteps: 27,
    estimate: { modelCalls: 7, tokens: 50000, loops: false },
    coversLaterChanges: true
  },
  ...extra
});

function show(approval = approvalOf()) {
  const onDecide = jest.fn();
  render(<PlanApprovalCard approval={approval} onDecide={onDecide} />);
  return onDecide;
}

describe('PlanApprovalCard', () => {
  it('shows the steps with their tools by name and approves the plan as written', () => {
    const onDecide = show();
    const steps = screen.getByTestId('plan-approval-steps');
    expect(within(steps).getByText('Title read')).toBeInTheDocument();
    expect(within(steps).getByText('Uses: Jira: Search tickets')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(onDecide).toHaveBeenCalledWith({ interactionId: 'int-1', decision: 'approve' });
  });

  it('approves the plan as the person changed it', () => {
    const onDecide = show();
    fireEvent.click(screen.getByRole('button', { name: 'Edit plan' }));
    fireEvent.change(screen.getByLabelText('Title of step 1'), { target: { value: 'Read all' } });
    fireEvent.click(screen.getAllByLabelText('Web search')[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Approve with my changes' }));
    const [{ args }] = onDecide.mock.calls[0];
    expect(args.steps[0]).toMatchObject({
      title: 'Read all',
      tools: ['jira:search', 'web-search']
    });
    expect(args.steps[1]).toEqual(PLAN.steps[1]);
  });

  it('adds a step the last step reads, and waits for its text', () => {
    const onDecide = show();
    fireEvent.click(screen.getByRole('button', { name: 'Edit plan' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
    expect(screen.getByLabelText('Title of step 2')).toHaveFocus();
    const approve = screen.getByRole('button', { name: 'Approve with my changes' });
    expect(approve).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Title of step 2'), { target: { value: 'Check' } });
    fireEvent.change(screen.getByLabelText('Instructions of step 2'), {
      target: { value: 'Check them' }
    });
    fireEvent.click(approve);
    const { steps } = onDecide.mock.calls[0][0].args;
    expect(steps.map(step => step.id)).toEqual(['read', 'step_3', 'write']);
    expect(steps[1].uses).toEqual(['read']);
    expect(steps[2].uses).toEqual(['read', 'step_3']);
  });

  it('says why a step cannot be removed', () => {
    show(approvalOf(FLOW));
    fireEvent.click(screen.getByRole('button', { name: 'Edit plan' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove step 1' }));
    expect(screen.getByTestId('plan-step-blocked')).toHaveTextContent('Step 4 needs this step.');
  });

  it('sends what to change to the agent, and nothing without a text', () => {
    const onDecide = show();
    fireEvent.click(screen.getByRole('button', { name: 'Request changes' }));
    const send = screen.getByRole('button', { name: 'Send to the agent' });
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByLabelText('What should the agent change?'), {
      target: { value: 'Only open tickets' }
    });
    fireEvent.click(send);
    expect(onDecide).toHaveBeenCalledWith({
      interactionId: 'int-1',
      decision: 'changes',
      feedback: 'Only open tickets'
    });
  });

  it('cancels the plan', () => {
    const onDecide = show();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel plan' }));
    expect(onDecide).toHaveBeenCalledWith({ interactionId: 'int-1', decision: 'reject' });
  });

  it('folds a decided plan and keeps its steps one click away', () => {
    show(approvalOf(PLAN, { decision: 'changes' }));
    expect(screen.getByTestId('plan-approval-decision')).toHaveTextContent(
      'You asked for changes. The agent writes a new plan.'
    );
    expect(screen.queryByTestId('plan-approval-steps')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show steps' }));
    expect(screen.getByTestId('plan-approval-steps')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
  });

  it('keeps the changes when the server refuses the plan and the card opens again', () => {
    const { rerender } = render(<PlanApprovalCard approval={approvalOf()} onDecide={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit plan' }));
    fireEvent.change(screen.getByLabelText('Title of step 1'), { target: { value: 'Mine' } });
    rerender(
      <PlanApprovalCard
        approval={approvalOf(PLAN, { decision: 'approved' })}
        onDecide={jest.fn()}
      />
    );
    rerender(<PlanApprovalCard approval={approvalOf()} onDecide={jest.fn()} />);
    expect(screen.getByLabelText('Title of step 1')).toHaveValue('Mine');
  });
});

describe('plan edits', () => {
  it('numbers the steps of a loop under it', () => {
    expect(planRows(FLOW).map(row => row.number)).toEqual(['1.', '2.', '3.', '4.', '4.1.', '5.']);
  });

  it('moves a step only where it still runs', () => {
    expect(
      moveStep(FLOW, 'tone', -1)
        .steps.map(step => step.id)
        .slice(0, 2)
    ).toEqual(['tone', 'list']);
    // The branch decides on the question, and the plan ends with an agent step.
    expect(moveStep(FLOW, 'tone', 1)).toBeNull();
    expect(moveStep(FLOW, 'sum', -1)).toBeNull();
    expect(moveStep(FLOW, 'draft', -1)).toBeNull();
  });

  it('lets two steps swap places, and the later one read the earlier one', () => {
    const { steps } = moveStep(PLAN, 'read', 1);
    expect(steps.map(step => [step.id, step.uses])).toEqual([
      ['write', []],
      ['read', ['write']]
    ]);
  });

  it('removes a branch with the steps it decides on, and what reads a removed step forgets it', () => {
    expect(removeStep(FLOW, 'which').plan.steps.map(step => step.id)).toEqual([
      'list',
      'tone',
      'sum'
    ]);
    expect(removeStep(PLAN, 'read').plan.steps[0].uses).toEqual([]);
  });

  it('keeps a step another one cannot do without, and the last agent step', () => {
    expect(removeStep(FLOW, 'tone')).toEqual({ neededBy: '3' });
    expect(removeStep(FLOW, 'each')).toEqual({ neededBy: '3' });
    expect(removeStep(FLOW, 'draft')).toEqual({ neededBy: '4' });
    expect(removeStep(FLOW, 'sum')).toEqual({ last: true });
  });

  it('gives a new step an id no other has', () => {
    expect(addStep(FLOW).id).toBe('step_7');
  });
});

describe('the answer to a plan', () => {
  it('carries the plan from the event and the feedback to the message', () => {
    const { plan, args } = approvalOf();
    expect(
      buildToolApproval({ id: 'int-1', prompt: { displayData: { args, plan } } })
    ).toMatchObject({ args, plan });
    expect(
      toolApprovalAnswer({ interactionId: 'int-1', decision: 'changes', feedback: ' shorter ' })
    ).toEqual({
      outcome: 'changes',
      feedback: 'shorter',
      approvalResponse: { interactionId: 'int-1', decision: 'changes' }
    });
    expect(toolApprovalAnswer({ interactionId: 'int-1', decision: 'changes' })).toBeNull();
  });
});
