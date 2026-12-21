// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import ApprovalCard, {
  formatApprovalArgs
} from '../../../client/src/features/chat/components/ApprovalCard';
import {
  argsFromDraft,
  draftOf
} from '../../../client/src/features/chat/components/ApprovalArguments';
import {
  buildToolApproval,
  projectRunToMessage
} from '../../../client/src/features/chat/runToMessage';
import { isToolApprovalInteraction } from '../../../client/src/shared/run/interactionToCheckpoint';
import {
  approvalChanged,
  approvalPayload,
  normalizeApproval,
  withActionMode,
  withDefaultMode
} from '../../../client/src/features/admin/components/integrations/installationApproval';
import ToolApprovalConfig, {
  toolApprovalFromForm,
  toolApprovalPatchFromForm,
  toolApprovalChangesFromForm
} from '../../../client/src/features/admin/components/ToolApprovalConfig';
import { makeAdminApiCall } from '../../../client/src/api/adminApi';
import {
  SaveSectionsProvider,
  SaveSectionsBar
} from '../../../client/src/features/admin/components/SaveSections';
import { toolApprovalAnswer } from '../../../client/src/features/chat/toolApprovalAnswer';

/**
 * The chat's approval card for a tool call (#2945): it shows the exact
 * arguments as text (never markup), the tool and its integration, what the
 * call does and where its data goes, the model's own words labelled as such,
 * and the three decisions. Plus the run projection that feeds it and the
 * admin helpers that edit an installation's approval.
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => {
    const t = (key, fallback, values) => {
      if (typeof fallback !== 'string') return key;
      return fallback.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values?.[name] ?? ''));
    };
    return { t, i18n: { language: 'en' } };
  }
}));

jest.mock('../../../client/src/api/adminApi', () => ({
  makeAdminApiCall: jest.fn()
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => <span data-testid="icon" />
}));

const APPROVAL = {
  interactionId: 'approve-1',
  status: 'pending',
  toolId: 'jira__comment',
  toolName: 'Add comment',
  integration: { id: 'jira', name: 'Jira (EU)', action: 'comment' },
  sideEffect: 'write',
  dataFlow: 'external',
  args: { issueKey: 'ACME-12', body: '<img src=x onerror=alert(1)>Tested on staging.' },
  justification: 'I will note the test result on the ticket.'
};

describe('ApprovalCard', () => {
  it('shows tool, integration, effect, data flow and the exact arguments as escaped text', () => {
    const { container } = render(<ApprovalCard approval={APPROVAL} onDecide={() => {}} />);
    expect(screen.getByRole('heading', { name: /Jira \(EU\) · Add comment/ })).toBeInTheDocument();
    expect(screen.getByText('Writes')).toBeInTheDocument();
    expect(screen.getByText('External')).toBeInTheDocument();
    const args = screen.getByTestId('tool-approval-args');
    // One row per argument, with a readable name.
    expect(within(args).getByText('Issue key')).toBeInTheDocument();
    expect(within(args).getByText('ACME-12')).toBeInTheDocument();
    // A model-written argument is text, never markup.
    expect(container.querySelector('img')).toBeNull();
    expect(args.textContent).toContain('<img src=x onerror=alert(1)>');
    // The exact JSON is one click away.
    fireEvent.click(screen.getByRole('button', { name: 'Show the exact arguments (JSON)' }));
    expect(screen.getByTestId('tool-approval-args-json').textContent).toBe(
      formatApprovalArgs(APPROVAL.args)
    );
  });

  it('lists text arguments as rows, lists as entries and nested values as JSON', () => {
    render(
      <ApprovalCard
        approval={{
          ...APPROVAL,
          args: { owner: 'acme', labels: ['bug', 'ui'], issue_number: 7, meta: { a: 1 } }
        }}
        onDecide={() => {}}
      />
    );
    const args = screen.getByTestId('tool-approval-args');
    expect(within(args).getByText('Issue number')).toBeInTheDocument();
    expect(within(args).getByText('7')).toBeInTheDocument();
    expect(within(args).getByText('bug')).toBeInTheDocument();
    expect(within(args).getByText('ui')).toBeInTheDocument();
    expect(args.textContent).toContain('"a": 1');
  });

  it('offers Edit only where the surface allows it', () => {
    const { rerender } = render(<ApprovalCard approval={APPROVAL} onDecide={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    rerender(<ApprovalCard approval={APPROVAL} onDecide={() => {}} editable />);
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    rerender(
      <ApprovalCard
        approval={{ ...APPROVAL, args: { meta: { a: 1 } } }}
        onDecide={() => {}}
        editable
      />
    );
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  it('approves with the edited values; unchanged values send no edit', () => {
    const onDecide = jest.fn();
    render(
      <ApprovalCard
        approval={{ ...APPROVAL, args: { ...APPROVAL.args, count: 2, labels: ['bug'] } }}
        onDecide={onDecide}
        editable
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(onDecide).toHaveBeenLastCalledWith({ interactionId: 'approve-1', decision: 'approve' });

    fireEvent.change(screen.getByLabelText('Issue key'), { target: { value: 'ACME-13' } });
    fireEvent.change(screen.getByLabelText('Labels'), { target: { value: 'bug\n ui \n' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve with my changes' }));
    expect(onDecide).toHaveBeenLastCalledWith({
      interactionId: 'approve-1',
      decision: 'approve',
      args: { ...APPROVAL.args, issueKey: 'ACME-13', count: 2, labels: ['bug', 'ui'] }
    });

    // A rejection never carries the edit.
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(onDecide).toHaveBeenLastCalledWith({ interactionId: 'approve-1', decision: 'reject' });
  });

  it('a number field with letters in it blocks Approve until it is a number again', () => {
    render(
      <ApprovalCard approval={{ ...APPROVAL, args: { count: 2 } }} onDecide={() => {}} editable />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Count'), { target: { value: '2.5' } });
    expect(screen.getByText('Enter a whole number.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Count'), { target: { value: '3' } });
    expect(screen.getByRole('button', { name: 'Approve with my changes' })).toBeEnabled();
  });

  it('after the decision shows the values that ran and says they were changed', () => {
    render(
      <ApprovalCard
        approval={{
          ...APPROVAL,
          status: 'answered',
          decision: 'approved',
          args: { issueKey: 'ACME-13' },
          argsEdited: true
        }}
      />
    );
    expect(screen.getByText('ACME-13')).toBeInTheDocument();
    expect(screen.getByTestId('tool-approval-edited')).toHaveTextContent(
      'You changed these arguments before approving.'
    );
  });

  it('shows the arguments before the model-written justification, labelled as such', () => {
    render(<ApprovalCard approval={APPROVAL} onDecide={() => {}} />);
    const args = screen.getByTestId('tool-approval-args');
    const justification = screen.getByTestId('tool-approval-justification');
    expect(
      args.compareDocumentPosition(justification) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(justification).toHaveTextContent(/Written by the assistant \(not a verified reason\)/);
    expect(justification).toHaveTextContent(APPROVAL.justification);
  });

  it('answers approve, approve for this chat and reject with the interaction id', () => {
    const onDecide = jest.fn();
    render(<ApprovalCard approval={APPROVAL} onDecide={onDecide} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve & allow for this chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(onDecide.mock.calls.map(([answer]) => answer)).toEqual([
      { interactionId: 'approve-1', decision: 'approve' },
      { interactionId: 'approve-1', decision: 'approve', grant: 'chat' },
      { interactionId: 'approve-1', decision: 'reject' }
    ]);
  });

  it('takes keyboard focus when it asks, so the decision is the next thing reached', () => {
    render(<ApprovalCard approval={APPROVAL} onDecide={() => {}} />);
    expect(screen.getByTestId('tool-approval-card')).toHaveFocus();
    expect(screen.getByTestId('tool-approval-card')).toHaveAttribute('aria-labelledby');
  });

  it('for an MCP App view call offers no chat-wide grant (allowChatGrant=false)', () => {
    const onDecide = jest.fn();
    render(<ApprovalCard approval={APPROVAL} onDecide={onDecide} allowChatGrant={false} />);
    expect(screen.queryByRole('button', { name: 'Approve & allow for this chat' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(onDecide).toHaveBeenCalledWith({ interactionId: 'approve-1', decision: 'approve' });
  });

  it('shows the decision instead of the buttons once answered, and is read-only without a handler', () => {
    const { rerender } = render(
      <ApprovalCard approval={{ ...APPROVAL, decision: 'rejected' }} onDecide={() => {}} />
    );
    expect(screen.queryByRole('button', { name: /Approve|Reject/ })).toBeNull();
    expect(screen.getByTestId('tool-approval-decision')).toHaveTextContent(/rejected this call/);
    rerender(<ApprovalCard approval={APPROVAL} />);
    expect(screen.queryByRole('button', { name: /Approve|Reject/ })).toBeNull();
    rerender(<ApprovalCard approval={{ ...APPROVAL, status: 'expired' }} onDecide={() => {}} />);
    expect(screen.getByText(/This approval expired/)).toBeInTheDocument();
  });
});

describe('run projection of a chat tool approval', () => {
  const interaction = {
    id: 'approve-1',
    kind: 'approval',
    origin: 'tool',
    status: 'pending',
    prompt: {
      message: 'Run?',
      displayData: {
        toolId: 'jira__comment',
        toolName: 'Add comment',
        integration: { id: 'jira', name: 'Jira (EU)' },
        sideEffect: 'write',
        dataFlow: 'external',
        args: { issueKey: 'ACME-12' }
      }
    },
    policy: { expiresAt: '2026-11-03T10:00:00.000Z' },
    source: { chatId: 'chat-1', toolCallId: 'call_1', toolId: 'jira__comment' }
  };

  it('recognizes chat approvals only (not scheduled runs, not workflow checkpoints)', () => {
    expect(isToolApprovalInteraction(interaction)).toBe(true);
    expect(isToolApprovalInteraction({ ...interaction, origin: 'policy' })).toBe(false);
    expect(
      isToolApprovalInteraction({
        ...interaction,
        source: { ...interaction.source, checkpointId: 'ckpt' }
      })
    ).toBe(false);
  });

  it('builds the card data from the interaction', () => {
    expect(buildToolApproval(interaction)).toMatchObject({
      interactionId: 'approve-1',
      toolName: 'Add comment',
      integration: { name: 'Jira (EU)' },
      args: { issueKey: 'ACME-12' },
      expiresAt: '2026-11-03T10:00:00.000Z'
    });
  });

  it('after an approval with edits shows the arguments that ran', () => {
    const answered = {
      ...interaction,
      status: 'answered',
      answer: { decision: 'approve', data: { editedArgs: { issueKey: 'ACME-13' } } }
    };
    expect(buildToolApproval(answered)).toMatchObject({
      args: { issueKey: 'ACME-13' },
      argsEdited: true
    });
    expect(buildToolApproval(interaction).argsEdited).toBeUndefined();
  });

  it('a paused run waiting for approval hands control back to the user', () => {
    const run = {
      runId: 'chat-1',
      status: 'paused',
      text: '',
      interactions: { [interaction.id]: interaction },
      interactionOrder: [interaction.id],
      tools: []
    };
    const projected = projectRunToMessage(run);
    expect(projected.extras.toolApproval.interactionId).toBe('approve-1');
    expect(projected.extras.awaitingInput).toBe(true);
    expect(projected.loading).toBe(false);
  });
});

describe('what a decision on the card sends', () => {
  it('carries "allow for this chat" with an approval, and only then', () => {
    expect(
      toolApprovalAnswer({ interactionId: 'a-1', decision: 'approve', grant: 'chat' })
    ).toEqual({
      outcome: 'approvedForChat',
      approvalResponse: { interactionId: 'a-1', decision: 'approve', grant: 'chat' }
    });
    expect(toolApprovalAnswer({ interactionId: 'a-1', decision: 'approve' })).toEqual({
      outcome: 'approved',
      approvalResponse: { interactionId: 'a-1', decision: 'approve' }
    });
    expect(toolApprovalAnswer({ interactionId: 'a-1', decision: 'reject', grant: 'chat' })).toEqual(
      {
        outcome: 'rejected',
        approvalResponse: { interactionId: 'a-1', decision: 'reject' }
      }
    );
    expect(toolApprovalAnswer({ interactionId: 'a-1', decision: 'maybe' })).toBeNull();
    expect(toolApprovalAnswer({ decision: 'approve' })).toBeNull();
  });

  it('carries edited arguments with an approval, never with a rejection', () => {
    expect(
      toolApprovalAnswer({ interactionId: 'a-1', decision: 'approve', args: { title: 'New' } })
        .approvalResponse
    ).toEqual({ interactionId: 'a-1', decision: 'approve', args: { title: 'New' } });
    expect(
      toolApprovalAnswer({ interactionId: 'a-1', decision: 'reject', args: { title: 'New' } })
        .approvalResponse
    ).toEqual({ interactionId: 'a-1', decision: 'reject' });
  });
});

describe('installation approval editing', () => {
  it('orders actions by code unit, so a draft equals what is stored whatever the key order', () => {
    expect(
      Object.keys(normalizeApproval({ actions: { b: 'always', B: 'writes', a: 'always' } }).actions)
    ).toEqual(['B', 'a', 'b']);
    expect(
      approvalChanged(
        { actions: { b: 'always', a: 'always' } },
        normalizeApproval({ actions: { a: 'always', b: 'always' } })
      )
    ).toBe(false);
  });

  it('sets and clears the default and per-action modes, keyed by the action name', () => {
    let draft = normalizeApproval(null);
    expect(approvalPayload(draft)).toBeNull();
    draft = withDefaultMode(draft, 'writes');
    draft = withActionMode(draft, 'create_issue', 'always');
    expect(approvalPayload(draft)).toEqual({
      default: 'writes',
      actions: { create_issue: 'always' }
    });
    expect(approvalChanged(null, draft)).toBe(true);
    expect(approvalChanged({ default: 'writes', actions: { create_issue: 'always' } }, draft)).toBe(
      false
    );
    draft = withActionMode(draft, 'create_issue', undefined);
    expect(approvalPayload(draft)).toEqual({ default: 'writes' });
    expect(normalizeApproval({ default: 'sometimes', actions: { a: 'bad' } })).toEqual({
      actions: {}
    });
  });

  it('the platform form leaves unset defaults out and removes an empty block', () => {
    expect(toolApprovalFromForm({ default: '', internal: '', external: 'writes' })).toEqual({
      defaults: { external: 'writes' }
    });
    expect(toolApprovalFromForm({ default: '', internal: '', external: '' })).toBeNull();
  });

  it('the platform form saves only its own block, never the redacted platform config', async () => {
    // The GET answer leaves out secrets such as a proxy JWT provider's jwkUrl;
    // posting it back would write the platform config without them.
    makeAdminApiCall.mockReset();
    makeAdminApiCall.mockImplementation(async (_url, { method } = {}) =>
      method === 'PATCH'
        ? { data: {} }
        : {
            data: {
              proxyAuth: { jwtProviders: [{ name: 'sso', header: 'X-Token' }] },
              toolApproval: { defaults: { external: 'writes' } }
            }
          }
    );
    render(
      <SaveSectionsProvider>
        <ToolApprovalConfig />
        <SaveSectionsBar />
      </SaveSectionsProvider>
    );
    // The page's save bar saves the card, and only once something changed.
    fireEvent.change(await screen.findByLabelText('All tools'), { target: { value: 'always' } });
    const barButtons = within(screen.getByRole('region')).getAllByRole('button');
    fireEvent.click(barButtons[barButtons.length - 1]);
    // A scoped PATCH (R1): the Security page's other cards save platform.json
    // through their own routes, so a guarded POST would report a false 412.
    await waitFor(() =>
      expect(makeAdminApiCall).toHaveBeenCalledWith(
        '/admin/configs/platform',
        expect.objectContaining({ method: 'PATCH' })
      )
    );
    expect(makeAdminApiCall.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(
      false
    );
    const save = makeAdminApiCall.mock.calls.find(([, options]) => options?.method === 'PATCH');
    // Only the field changed here: external stays what is stored, even if
    // another admin changed it since this card loaded.
    expect(save[1].body).toEqual({ toolApproval: { defaults: { default: 'always' } } });
  });

  it('a save sends only the fields the admin changed', () => {
    const saved = {
      default: '',
      internal: '',
      external: 'writes',
      reviewEnabled: false,
      reviewModelId: 'small'
    };
    expect(toolApprovalChangesFromForm(saved, saved)).toBeNull();
    expect(toolApprovalChangesFromForm({ ...saved, external: '' }, saved)).toEqual({
      toolApproval: { defaults: { external: null } }
    });
    // Switching the review on sends the switch, not the model nor the defaults.
    expect(toolApprovalChangesFromForm({ ...saved, reviewEnabled: true }, saved)).toEqual({
      toolApproval: { review: { enabled: true } }
    });
    // A model change alone leaves the switch as another admin left it.
    expect(toolApprovalChangesFromForm({ ...saved, reviewModelId: 'big' }, saved)).toEqual({
      toolApproval: { review: { modelId: 'big' } }
    });
    // No model, no review.
    expect(
      toolApprovalChangesFromForm(
        { ...saved, reviewEnabled: true, reviewModelId: '' },
        {
          ...saved,
          reviewEnabled: true
        }
      )
    ).toEqual({ toolApproval: { review: { modelId: null, enabled: false } } });
  });

  it('the platform patch clears unset defaults with null and leaves rules and hooks alone', () => {
    expect(toolApprovalPatchFromForm({ default: 'always', internal: '', external: '' })).toEqual({
      toolApproval: { defaults: { default: 'always', internal: null, external: null } }
    });
    expect(toolApprovalPatchFromForm({ default: '', internal: '', external: '' })).toEqual({
      toolApproval: { defaults: null }
    });
  });
});

describe('argsFromDraft', () => {
  const ARGS = { title: 'Fix', steps: ['cd app\nnpm test', ' v1 '], tags: [''] };
  const untouched = Object.fromEntries(Object.entries(ARGS).map(([k, v]) => [k, draftOf(v)]));

  it('keeps untouched lists exactly as the assistant wrote them', () => {
    expect(argsFromDraft(ARGS, untouched)).toEqual({ args: ARGS, invalid: [], changed: false });
    const result = argsFromDraft(ARGS, { ...untouched, title: 'Fix the build' });
    expect(result.args).toEqual({ ...ARGS, title: 'Fix the build' });
    expect(result.changed).toBe(true);
  });

  it('converts a list the person changed, one entry per line', () => {
    const result = argsFromDraft(ARGS, { ...untouched, tags: 'a\n b \n\n' });
    expect(result.args.tags).toEqual(['a', 'b']);
    expect(result.args.steps).toBe(ARGS.steps);
  });
});
