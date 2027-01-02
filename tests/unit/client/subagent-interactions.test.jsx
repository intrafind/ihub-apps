// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  createStreamState,
  getRun,
  getRuns,
  reduceRunEvents
} from '../../../shared/run/runReducer.js';
import { projectMessageRuns } from '../../../client/src/features/chat/runToMessage';
import {
  isClarificationInteraction,
  isSubAgentInteraction,
  isToolApprovalInteraction
} from '../../../client/src/shared/run/interactionToCheckpoint';
import InteractionStack, {
  SubAgentWaitingChip,
  localDeadline,
  minutesLeft,
  approvalAnswer,
  isAlreadyAnswered
} from '../../../client/src/features/chat/components/InteractionStack';
import { questionAnswer } from '../../../client/src/features/chat/components/SubAgentQuestionForm';
import { answerInteraction, fetchRunInteractions } from '../../../client/src/api';

/**
 * The questions and approvals of an answer's sub-agents: several cards at
 * once, each named from the server's fields, each answered on its own
 * endpoint; an "already answered" error counts as answered once the server
 * says the card no longer waits.
 */

jest.mock('react-i18next', () =>
  require('./helpers/i18nMock').resolvingRefs({
    __esModule: true,
    useTranslation: () => ({
      t: (key, fallback, values) =>
        typeof fallback === 'string'
          ? fallback.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values?.[name] ?? ''))
          : key,
      i18n: { language: 'en' }
    })
  })
);
jest.mock('../../../client/src/utils/debugLog', () => ({ __esModule: true, debugLog: () => {} }));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  answerInteraction: jest.fn(async () => ({})),
  fetchRunInteractions: jest.fn(async () => ({ items: [] }))
}));

const ts = seq => `2026-12-14T10:00:${String(seq).padStart(2, '0')}.000Z`;
const env = (seq, type, data = {}, runId = 'run-1') => ({
  v: 2,
  seq,
  runId,
  ts: ts(seq),
  type,
  data
});

function subAgentInteraction({ id, runId, kind, title, seq, prompt }) {
  return {
    id,
    runId,
    step: 0,
    kind,
    origin: 'tool',
    status: 'pending',
    prompt: prompt || {
      title: 'Run Search documents?',
      message: 'A sub-agent wants to run "Search documents".',
      inputType: 'confirm',
      allowSkip: false,
      allowOther: false,
      displayData: {
        toolId: 'search_docs',
        toolName: 'Search documents',
        sideEffect: 'read',
        dataFlow: 'internal',
        args: { q: 'travel' },
        justification: 'I need the 2024 policy.',
        grants: []
      }
    },
    policy: { expiresAt: '2026-12-14T10:15:00.000Z' },
    source: {
      surfaceChatId: 'chat-1',
      toolId: 'search_docs',
      subAgent: {
        runId,
        parentRunId: 'run-1',
        title,
        depth: 1,
        actsAs: 'user',
        appName: 'Concierge',
        readsOnly: true
      }
    },
    createdAt: ts(seq)
  };
}

function cardFrames(seq, interaction) {
  return [
    env(
      seq,
      'run/started',
      { kind: 'subagent', parentRunId: 'run-1', refs: { chatId: 'chat-1' } },
      interaction.runId
    ),
    env(seq + 1, 'interaction/raised', { interaction }, interaction.runId),
    env(
      seq + 2,
      'run/paused',
      { reason: 'interaction', interactionId: interaction.id },
      interaction.runId
    )
  ];
}

const approvalA = subAgentInteraction({
  id: 'sa-1',
  runId: 'subagent-a',
  kind: 'approval',
  title: 'Compare the travel policies',
  seq: 3
});
const questionB = subAgentInteraction({
  id: 'sa-2',
  runId: 'subagent-b',
  kind: 'question',
  title: 'Find the open claims',
  seq: 6,
  prompt: { message: 'Which year should I look at?', inputType: 'text', allowSkip: true }
});

function project(envelopes) {
  const state = reduceRunEvents(createStreamState('chat-1'), envelopes);
  const root = getRun(state, 'run-1');
  const children = getRuns(state).filter(run => run.parentRunId === 'run-1');
  return projectMessageRuns(root, children).extras;
}

const rootStarted = env(1, 'run/started', {
  kind: 'chat',
  refs: { chatId: 'chat-1', messageId: 'm-1' }
});

beforeEach(() => {
  answerInteraction.mockReset();
  answerInteraction.mockImplementation(async () => ({}));
  fetchRunInteractions.mockReset();
  fetchRunInteractions.mockImplementation(async () => ({ items: [] }));
});

describe('the sub-agent cards of an answer', () => {
  test('are told from a chat question and a chat approval by the server field', () => {
    expect(isSubAgentInteraction(approvalA)).toBe(true);
    expect(isToolApprovalInteraction(approvalA)).toBe(false);
    expect(isClarificationInteraction(questionB)).toBe(false);
  });

  test('two sub-agents waiting at once give two cards in arrival order', () => {
    const extras = project([rootStarted, ...cardFrames(3, approvalA), ...cardFrames(6, questionB)]);
    expect(extras.subAgentInteractions.map(card => card.interactionId)).toEqual(['sa-1', 'sa-2']);
    expect(extras.subAgentInteractions[0].subAgent).toEqual({
      runId: 'subagent-a',
      title: 'Compare the travel policies',
      depth: 1,
      actsAs: 'user',
      appName: 'Concierge',
      readsOnly: true,
      mayChange: false,
      readOutside: false
    });
    expect(extras.subAgentInteractions[0].approval.toolName).toBe('Search documents');
    // Neither card is the chat's own question or approval.
    expect(extras.clarification).toBeUndefined();
    expect(extras.toolApproval).toBeUndefined();
  });

  test('an answered card leaves the stack; the other stays', () => {
    const extras = project([
      rootStarted,
      ...cardFrames(3, approvalA),
      ...cardFrames(6, questionB),
      env(9, 'run/resumed', { interactionId: 'sa-1' }, 'subagent-a')
    ]);
    expect(extras.subAgentInteractions.map(card => card.interactionId)).toEqual(['sa-2']);
  });

  test('the stack is empty once its sub-agents ended', () => {
    const extras = project([
      rootStarted,
      ...cardFrames(3, approvalA),
      env(6, 'run/ended', { status: 'aborted', finishReason: 'error' }, 'subagent-a')
    ]);
    expect(extras.subAgentInteractions).toBeUndefined();
  });

  test('render each card with its heading, the server fields and no "Approve all"', () => {
    const extras = project([rootStarted, ...cardFrames(3, approvalA), ...cardFrames(6, questionB)]);
    render(<InteractionStack cards={extras.subAgentInteractions} />);
    const cards = screen.getAllByTestId('subagent-interaction-card');
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveTextContent('1 of 2');
    expect(cards[1]).toHaveTextContent('2 of 2');
    expect(cards[0]).toHaveTextContent('Compare the travel policies');
    expect(cards[0]).toHaveTextContent('Concierge');
    expect(cards[0]).toHaveTextContent('You, with your rights');
    expect(cards[0]).toHaveTextContent('Written by the sub-agent (not a verified reason)');
    expect(screen.queryByText(/allow for this chat/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/approve all/i)).not.toBeInTheDocument();
  });

  test('one card shows at a time; Previous and Next move, and a typed answer is kept', () => {
    const extras = project([rootStarted, ...cardFrames(3, approvalA), ...cardFrames(6, questionB)]);
    render(<InteractionStack cards={extras.subAgentInteractions} />);
    const cards = screen.getAllByTestId('subagent-interaction-card');
    expect(cards[0]).toBeVisible();
    expect(cards[1]).not.toBeVisible();
    const pager = screen.getByTestId('subagent-interaction-pager');
    expect(pager).toHaveTextContent('1 of 2');
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(cards[0]).not.toBeVisible();
    expect(cards[1]).toBeVisible();
    expect(pager).toHaveTextContent('2 of 2');
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: '2024' } });
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByLabelText('Your answer')).toHaveValue('2024');
  });

  test('a single card has no pager', () => {
    const extras = project([rootStarted, ...cardFrames(6, questionB)]);
    render(<InteractionStack cards={extras.subAgentInteractions} />);
    expect(screen.queryByTestId('subagent-interaction-pager')).not.toBeInTheDocument();
  });

  test('an approval answers only its own card', async () => {
    const extras = project([rootStarted, ...cardFrames(3, approvalA), ...cardFrames(6, questionB)]);
    render(<InteractionStack cards={extras.subAgentInteractions} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(screen.getByTestId('subagent-interaction-sent')).toHaveTextContent(
        'You approved the call'
      )
    );
    expect(answerInteraction).toHaveBeenCalledTimes(1);
    expect(answerInteraction).toHaveBeenCalledWith(
      'subagent-a',
      'sa-1',
      { decision: 'approve' },
      { channel: 'chat' }
    );
  });

  test('a question is answered with the typed text', async () => {
    const extras = project([rootStarted, ...cardFrames(6, questionB)]);
    render(<InteractionStack cards={extras.subAgentInteractions} />);
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: '2024' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    await waitFor(() => expect(answerInteraction).toHaveBeenCalled());
    expect(answerInteraction).toHaveBeenCalledWith(
      'subagent-b',
      'sa-2',
      { value: '2024' },
      { channel: 'chat' }
    );
  });

  test('"already answered" counts as answered once the server no longer lists the card', async () => {
    answerInteraction.mockImplementation(async () => {
      throw Object.assign(new Error('Interaction is answered'), {
        status: 409,
        code: 'NOT_PENDING'
      });
    });
    const extras = project([rootStarted, ...cardFrames(6, questionB)]);
    render(<InteractionStack cards={extras.subAgentInteractions} />);
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await waitFor(() =>
      expect(screen.getByTestId('subagent-interaction-sent')).toHaveTextContent(
        'This was answered already.'
      )
    );
    expect(fetchRunInteractions).toHaveBeenCalledWith('subagent-b');
    expect(screen.queryByTestId('subagent-interaction-error')).not.toBeInTheDocument();
  });

  test('the card of a sub-agent that may change something says so', () => {
    const { subAgent, ...source } = approvalA.source;
    const { readsOnly: _readsOnly, ...rest } = subAgent;
    const card = { ...approvalA, source: { ...source, subAgent: { ...rest, mayChange: true } } };
    const extras = project([rootStarted, ...cardFrames(3, card)]);
    render(<InteractionStack cards={extras.subAgentInteractions} />);
    expect(screen.getByTestId('subagent-may-change')).toHaveTextContent('change something');
    expect(screen.queryByTestId('subagent-reads-only')).not.toBeInTheDocument();
  });

  test('a waiting card says how long the sub-agent waits and what it may do', () => {
    const extras = project([rootStarted, ...cardFrames(3, questionB)]);
    render(<InteractionStack cards={extras.subAgentInteractions} />);
    const card = screen.getByTestId('subagent-interaction-card');
    expect(card).toHaveAttribute('data-state', 'waiting');
    expect(screen.getByTestId('subagent-time-left')).toHaveTextContent(
      'The sub-agent waits 15 more minutes, then goes on without you.'
    );
    expect(screen.getByTestId('subagent-reads-only')).toHaveTextContent('Read only');
    expect(screen.queryByTestId('subagent-read-outside')).not.toBeInTheDocument();
    expect(card).not.toHaveTextContent(/level/i);
    expect(minutesLeft(null, Date.now())).toBeNull();
    // The countdown runs from the first showing: a device clock that is 16 minutes
    // ahead of the server's still gives the full 15 minutes, and the same again later.
    const skewed = Date.parse('2026-12-14T10:16:00.000Z');
    const skewedCard = {
      interactionId: 'sa-skew',
      createdAt: '2026-12-14T10:00:00.000Z',
      expiresAt: '2026-12-14T10:15:00.000Z'
    };
    expect(minutesLeft(localDeadline(skewedCard, skewed), skewed)).toBe(15);
    expect(minutesLeft(localDeadline(skewedCard, skewed + 5 * 60000), skewed + 5 * 60000)).toBe(10);
    expect(minutesLeft('2026-01-01T00:00:00.000Z', Date.parse('2026-01-01T00:05:00.000Z'))).toBe(0);
  });

  test('a card of a sub-agent that read content from outside says so', () => {
    const outside = {
      ...questionB,
      source: { ...questionB.source, subAgent: { ...questionB.source.subAgent, readOutside: true } }
    };
    const extras = project([rootStarted, ...cardFrames(3, outside)]);
    render(<InteractionStack cards={extras.subAgentInteractions} />);
    expect(screen.getByTestId('subagent-read-outside')).toHaveTextContent('Content from outside');
  });

  test('a card whose time ran out stays, without controls, and is not counted as waiting', () => {
    const extras = project([
      rootStarted,
      ...cardFrames(3, questionB),
      env(6, 'run/resumed', { interactionId: 'sa-2', unanswered: true }, 'subagent-b'),
      env(7, 'run/ended', { status: 'completed', finishReason: 'stop' }, 'subagent-b')
    ]);
    expect(extras.subAgentInteractions.map(card => card.status)).toEqual(['expired']);
    // Without the mark, as an answered question is resumed, the card leaves.
    const answered = project([
      rootStarted,
      ...cardFrames(3, questionB),
      env(6, 'run/resumed', { interactionId: 'sa-2' }, 'subagent-b')
    ]);
    expect(answered.subAgentInteractions).toBeUndefined();
    render(
      <>
        <InteractionStack cards={extras.subAgentInteractions} />
        <SubAgentWaitingChip cards={extras.subAgentInteractions} />
      </>
    );
    expect(screen.getByTestId('subagent-interaction-card')).toHaveAttribute(
      'data-state',
      'expired'
    );
    expect(screen.getByTestId('subagent-interaction-expired')).toHaveTextContent(
      'Not answered in time. The sub-agent went on without your answer.'
    );
    expect(screen.getByTestId('subagent-question')).toHaveTextContent(
      'Which year should I look at?'
    );
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByTestId('subagent-time-left')).not.toBeInTheDocument();
    expect(screen.queryByTestId('subagent-waiting-chip')).not.toBeInTheDocument();
  });

  test('the chip says how many wait', () => {
    const extras = project([rootStarted, ...cardFrames(3, approvalA), ...cardFrames(6, questionB)]);
    const { rerender } = render(<SubAgentWaitingChip cards={extras.subAgentInteractions} />);
    expect(screen.getByTestId('subagent-waiting-chip')).toHaveTextContent('2 requests waiting');
    rerender(<SubAgentWaitingChip cards={[extras.subAgentInteractions[0]]} />);
    expect(screen.getByTestId('subagent-waiting-chip')).toHaveTextContent('1 approvals waiting');
    rerender(<SubAgentWaitingChip cards={[]} />);
    expect(screen.queryByTestId('subagent-waiting-chip')).not.toBeInTheDocument();
  });

  test('Show goes to the stack that is laid out, not the hidden copy of the other layout', () => {
    const extras = project([rootStarted, ...cardFrames(3, approvalA)]);
    const shown = document.createElement('div');
    const hidden = document.createElement('div');
    for (const [element, rects] of [
      [shown, [{ width: 1, height: 1 }]],
      [hidden, []]
    ]) {
      element.setAttribute('data-testid', 'subagent-interaction-stack');
      element.tabIndex = -1;
      element.getClientRects = () => rects;
      element.scrollIntoView = jest.fn();
      document.body.appendChild(element);
    }
    try {
      render(<SubAgentWaitingChip cards={extras.subAgentInteractions} />);
      fireEvent.click(screen.getByRole('button', { name: 'Show' }));
      expect(shown.scrollIntoView).toHaveBeenCalled();
      expect(hidden.scrollIntoView).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(shown);
    } finally {
      shown.remove();
      hidden.remove();
    }
  });
});

describe('answer bodies', () => {
  test('approval and question answers', () => {
    expect(approvalAnswer('approve')).toEqual({ decision: 'approve' });
    expect(approvalAnswer('reject')).toEqual({
      decision: 'reject',
      reason: 'Rejected in the chat'
    });
    expect(questionAnswer('text', '  ')).toBeNull();
    expect(questionAnswer('number', '12')).toEqual({ value: 12 });
    expect(questionAnswer('number', 'x')).toBeNull();
    expect(questionAnswer('multi_select', ['a'])).toEqual({ value: ['a'] });
    expect(isAlreadyAnswered({ status: 409 })).toBe(true);
    expect(isAlreadyAnswered({ status: 500 })).toBe(false);
  });
});
