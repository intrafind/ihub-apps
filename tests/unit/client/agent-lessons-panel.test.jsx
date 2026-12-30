// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import AgentLessonsPanel from '../../../client/src/features/agents/components/AgentLessonsPanel';
import {
  approveAgentLesson,
  approveProvidedAgentLesson,
  checkAgentLesson,
  collectAgentLessons,
  fetchAgent,
  fetchAgentLessons,
  fetchProvidedAgentLessons,
  rejectAgentLesson,
  updateAgent,
  updateProvidedAgent
} from '../../../client/src/api';

/**
 * The Lessons tab of an agent: the owner turns learning on, looks for lessons
 * on request, approves a proposal (with an edited text) or rejects it, and
 * sees the lessons still being counted with how often they were seen.
 */

jest.mock('react-i18next', () => {
  const en = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], en);
  const t = (key, options = {}) => {
    let found = lookup(key);
    if (typeof options.count === 'number') {
      found = lookup(`${key}_${options.count === 1 ? 'one' : 'other'}`) ?? found;
    }
    if (typeof found !== 'string') return key;
    return found.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options[name] ?? ''));
  };
  const translation = { t, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  useAnnounce: () => () => {}
}));

jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildAssetUrl: p => p,
  buildApiUrl: p => p,
  buildPath: p => p
}));

jest.mock('../../../client/src/api', () => ({
  approveAgentLesson: jest.fn(),
  checkAgentLesson: jest.fn(),
  checkProvidedAgentLesson: jest.fn(),
  collectAgentLessons: jest.fn(),
  fetchAgent: jest.fn(),
  fetchAgentLessons: jest.fn(),
  fetchProvidedAgent: jest.fn(),
  rejectAgentLesson: jest.fn(),
  updateAgent: jest.fn(),
  approveProvidedAgentLesson: jest.fn(),
  collectProvidedAgentLessons: jest.fn(),
  fetchProvidedAgentLessons: jest.fn(),
  rejectProvidedAgentLesson: jest.fn(),
  updateProvidedAgent: jest.fn()
}));

const AGENT = {
  id: 'agt_0123456789abcdef0123456789abcdef',
  version: 4,
  learning: { enabled: true, minRuns: 3, windowDays: 30 }
};

const PROPOSAL = {
  id: 'lsn_0000000000000001',
  kind: 'instruction',
  text: 'Ask which quarter is meant before you build a report.',
  why: 'Three times the person had to name the quarter.',
  critical: false,
  status: 'proposed',
  seenInRuns: 3,
  runsNeeded: 3,
  ownRuns: [{ chatId: 'chat-1', endedAt: '2026-12-20T10:00:00Z' }],
  othersRuns: 2,
  lastSeenAt: '2026-12-21T10:00:00Z'
};

const CANDIDATE = {
  ...PROPOSAL,
  id: 'lsn_0000000000000002',
  kind: 'memory',
  text: 'Reports go to the finance team.',
  status: 'candidate',
  seenInRuns: 1,
  ownRuns: [],
  othersRuns: 0
};

function lessonsWith(items, learning = AGENT.learning) {
  return { items, nextCursor: null, learning, lastPassAt: '2026-12-21T09:00:00Z' };
}

function renderPanel(agent = AGENT, onAgentChange = jest.fn()) {
  render(
    <MemoryRouter>
      <AgentLessonsPanel agent={agent} onAgentChange={onAgentChange} />
    </MemoryRouter>
  );
  return onAgentChange;
}

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

describe('AgentLessonsPanel', () => {
  it('shows a proposal with where it was seen, and the lessons still being counted', async () => {
    fetchAgentLessons.mockResolvedValue(lessonsWith([PROPOSAL, CANDIDATE]));
    renderPanel();
    expect(await screen.findByText(PROPOSAL.text)).toBeInTheDocument();
    expect(screen.getByText('1 lesson to review')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'run 1' })).toHaveAttribute(
      'href',
      `/agents/${AGENT.id}/chats/chat-1`
    );
    expect(screen.getByText(/and 2 runs of people you shared the agent with/)).toBeInTheDocument();
    expect(screen.getByText(CANDIDATE.text)).toBeInTheDocument();
    expect(screen.getByText('seen in 1 of 3 runs')).toBeInTheDocument();
  });

  it('approves a proposal with the edited text', async () => {
    fetchAgentLessons.mockResolvedValue(lessonsWith([PROPOSAL]));
    approveAgentLesson.mockResolvedValue({ lesson: { ...PROPOSAL, status: 'approved' } });
    renderPanel();
    await screen.findByText(PROPOSAL.text);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Text of the lesson'), {
      target: { value: 'Ask which quarter is meant.' }
    });
    fetchAgentLessons.mockResolvedValue(lessonsWith([{ ...PROPOSAL, status: 'approved' }]));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    });
    expect(approveAgentLesson).toHaveBeenCalledWith(
      AGENT.id,
      PROPOSAL.id,
      'Ask which quarter is meant.'
    );
    expect(await screen.findByText('1 decided lesson')).toBeInTheDocument();
  });

  it('tells the page when an approval changed the agent, and not after a rejection', async () => {
    fetchAgentLessons.mockResolvedValue(lessonsWith([PROPOSAL, { ...PROPOSAL, id: 'lsn_2' }]));
    approveAgentLesson.mockResolvedValue({
      lesson: { ...PROPOSAL, status: 'approved' },
      agentVersion: 4
    });
    rejectAgentLesson.mockResolvedValue({
      lesson: { ...PROPOSAL, id: 'lsn_2', status: 'rejected' }
    });
    const onApplied = jest.fn();
    render(
      <MemoryRouter>
        <AgentLessonsPanel agent={AGENT} onAgentChange={jest.fn()} onApplied={onApplied} />
      </MemoryRouter>
    );
    await screen.findAllByText(PROPOSAL.text);
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Reject' })[1]);
    });
    expect(onApplied).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Approve' })[0]);
    });
    expect(onApplied).toHaveBeenCalledWith(expect.objectContaining({ agentVersion: 4 }));
  });

  it('rejects a proposal without sending a text', async () => {
    fetchAgentLessons.mockResolvedValue(lessonsWith([PROPOSAL]));
    rejectAgentLesson.mockResolvedValue({ lesson: { ...PROPOSAL, status: 'rejected' } });
    renderPanel();
    await screen.findByText(PROPOSAL.text);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    });
    expect(rejectAgentLesson).toHaveBeenCalledWith(AGENT.id, PROPOSAL.id);
    expect(approveAgentLesson).not.toHaveBeenCalled();
  });

  it('shows a decision even when the list cannot be reloaded', async () => {
    fetchAgentLessons.mockResolvedValue(lessonsWith([PROPOSAL]));
    rejectAgentLesson.mockResolvedValue({ lesson: { ...PROPOSAL, status: 'rejected' } });
    renderPanel();
    await screen.findByText(PROPOSAL.text);
    fetchAgentLessons.mockRejectedValue(new Error('offline'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    });
    expect(await screen.findByText('1 decided lesson')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
  });

  it('looks for lessons on request and says what came of it', async () => {
    fetchAgentLessons.mockResolvedValue(lessonsWith([]));
    collectAgentLessons.mockResolvedValue({ outcome: 'no_runs', proposed: 0, found: 0, runs: 0 });
    renderPanel();
    expect(await screen.findByText(/Nothing to review/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Look for lessons now' }));
    });
    expect(collectAgentLessons).toHaveBeenCalledWith(AGENT.id);
    expect(screen.getByText('No new finished runs since the last look.')).toBeInTheDocument();
  });

  it('turns learning on, and offers no search while it is off', async () => {
    const off = { ...AGENT, learning: { enabled: false, minRuns: 3, windowDays: 30 } };
    fetchAgentLessons.mockResolvedValue(lessonsWith([], off.learning));
    updateAgent.mockResolvedValue({ ...off, learning: { ...off.learning, enabled: true } });
    const onAgentChange = renderPanel(off);
    await screen.findByText(/Nothing to review/);
    expect(screen.getByRole('button', { name: 'Look for lessons now' })).toBeDisabled();
    await act(async () => {
      fireEvent.click(screen.getByRole('checkbox', { name: 'Learn from runs' }));
    });
    expect(updateAgent).toHaveBeenCalledWith(
      AGENT.id,
      { learning: { enabled: true, minRuns: 3, windowDays: 30 } },
      4
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Look for lessons now' })).toBeEnabled()
    );
    expect(onAgentChange).toHaveBeenCalled();
  });

  it('for a provided agent: uses the admin calls, says what it learns from, and links no runs', async () => {
    const provided = { ...PROPOSAL, ownRuns: [], othersRuns: 3 };
    fetchProvidedAgentLessons.mockResolvedValue(lessonsWith([provided]));
    approveProvidedAgentLesson.mockResolvedValue({ lesson: { ...provided, status: 'approved' } });
    render(
      <MemoryRouter>
        <AgentLessonsPanel agent={AGENT} onAgentChange={jest.fn()} provided />
      </MemoryRouter>
    );
    expect(await screen.findByText(provided.text)).toBeInTheDocument();
    expect(fetchAgentLessons).not.toHaveBeenCalled();
    expect(screen.getByText(/It never reads what people wrote/)).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByText(/people you shared the agent with/)).not.toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    });
    expect(approveProvidedAgentLesson).toHaveBeenCalledWith(AGENT.id, provided.id, undefined);
    expect(approveAgentLesson).not.toHaveBeenCalled();
    expect(updateAgent).not.toHaveBeenCalled();
    expect(updateProvidedAgent).not.toHaveBeenCalled();
  });

  it('shows how the lesson did against earlier runs, and checks it on request', async () => {
    fetchAgentLessons.mockResolvedValue(lessonsWith([PROPOSAL]));
    checkAgentLesson.mockResolvedValue({
      lesson: {
        ...PROPOSAL,
        check: {
          status: 'done',
          current: true,
          checkedAt: '2026-12-22T10:00:00Z',
          verdict: 'better',
          better: 2,
          same: 1,
          worse: 0,
          cases: [
            { verdict: 'better', reason: 'It asks for the quarter first.', chatId: 'chat-1' },
            { verdict: 'better', reason: 'It asks first.' },
            { verdict: 'same', reason: 'Both ask.' }
          ]
        }
      }
    });
    renderPanel();
    const box = await screen.findByTestId('lesson-check');
    expect(box).toHaveTextContent('Not checked yet.');
    expect(box).toHaveTextContent('It uses no tools');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    });
    expect(checkAgentLesson).toHaveBeenCalledWith(AGENT.id, PROPOSAL.id);
    expect(await screen.findByTestId('lesson-check-verdict')).toHaveTextContent(
      'Better with this lesson in 2 of 3 answers.'
    );
    expect(box).toHaveTextContent('It asks for the quarter first.');
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument();
  });

  it('says when a check is for an earlier text, or could not answer any run again', async () => {
    fetchAgentLessons.mockResolvedValue(
      lessonsWith([
        {
          ...PROPOSAL,
          check: { status: 'not_possible', current: false, checkedAt: '2026-12-22T10:00:00Z' }
        }
      ])
    );
    renderPanel();
    const box = await screen.findByTestId('lesson-check');
    expect(box).toHaveTextContent('None of these runs could be answered again');
    expect(box).toHaveTextContent('This check was for an earlier text of the lesson.');
  });

  it('does not offer the check of the proposed text as a check of an edit', async () => {
    fetchAgentLessons.mockResolvedValue(lessonsWith([PROPOSAL]));
    renderPanel();
    await screen.findByTestId('lesson-check');
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Text of the lesson'), {
      target: { value: 'Ask which month is meant.' }
    });
    expect(screen.getByTestId('lesson-check')).toHaveTextContent(
      'The check is of the proposed text, not of your edit.'
    );
    expect(screen.getByRole('button', { name: 'Check now' })).toBeDisabled();
  });

  it('keeps a decision made while a check was on its way', async () => {
    fetchAgentLessons.mockResolvedValueOnce(lessonsWith([PROPOSAL]));
    let answerCheck;
    checkAgentLesson.mockReturnValue(
      new Promise(resolve => {
        answerCheck = resolve;
      })
    );
    rejectAgentLesson.mockResolvedValue({ lesson: { ...PROPOSAL, status: 'rejected' } });
    fetchAgentLessons.mockResolvedValue(lessonsWith([{ ...PROPOSAL, status: 'rejected' }]));
    renderPanel();
    await screen.findByTestId('lesson-check');
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    });
    await waitFor(() => expect(screen.queryByTestId('lesson-check')).not.toBeInTheDocument());
    await act(async () => {
      answerCheck({ lesson: { ...PROPOSAL, check: { status: 'not_possible', current: true } } });
    });
    expect(screen.queryByTestId('lesson-check')).not.toBeInTheDocument();
  });

  it('shows the result of a check that was already running when it is done', async () => {
    jest.useFakeTimers();
    try {
      fetchAgentLessons.mockResolvedValue(lessonsWith([PROPOSAL]));
      checkAgentLesson.mockRejectedValue({ code: 'LEARNING_BUSY', message: 'busy' });
      renderPanel();
      await screen.findByTestId('lesson-check');
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
      });
      expect(screen.getByTestId('lesson-check')).toHaveTextContent(
        'This lesson is being checked already.'
      );
      fetchAgentLessons.mockResolvedValue(
        lessonsWith([
          {
            ...PROPOSAL,
            check: {
              status: 'done',
              current: true,
              checkedAt: '2026-12-22T10:00:00Z',
              verdict: 'same',
              better: 0,
              same: 1,
              worse: 0,
              cases: [{ verdict: 'same', reason: 'Both ask.' }]
            }
          }
        ])
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(5000);
      });
      expect(screen.getByTestId('lesson-check-verdict')).toHaveTextContent(
        'About the same with and without this lesson, in 1 answers.'
      );
      expect(screen.queryByText(/This lesson is being checked already/)).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops looking for a running check when the tab closes, even with a look on its way', async () => {
    jest.useFakeTimers();
    try {
      fetchAgentLessons.mockResolvedValue(lessonsWith([PROPOSAL]));
      checkAgentLesson.mockRejectedValue({ code: 'LEARNING_BUSY', message: 'busy' });
      const { unmount } = render(
        <MemoryRouter>
          <AgentLessonsPanel agent={AGENT} onAgentChange={jest.fn()} />
        </MemoryRouter>
      );
      await screen.findByTestId('lesson-check');
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
      });
      let answerLook;
      fetchAgentLessons.mockReturnValue(
        new Promise(resolve => {
          answerLook = resolve;
        })
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(5000);
      });
      const looks = fetchAgentLessons.mock.calls.length;
      unmount();
      await act(async () => {
        answerLook(lessonsWith([PROPOSAL]));
        await jest.advanceTimersByTimeAsync(60_000);
      });
      expect(fetchAgentLessons.mock.calls.length).toBe(looks);
    } finally {
      jest.useRealTimers();
    }
  });
  it('starts no watch when a look for lessons ends after the tab closed', async () => {
    jest.useFakeTimers();
    try {
      fetchAgentLessons.mockResolvedValue(lessonsWith([]));
      let answerCollect;
      collectAgentLessons.mockReturnValue(
        new Promise(resolve => {
          answerCollect = resolve;
        })
      );
      const { unmount } = render(
        <MemoryRouter>
          <AgentLessonsPanel agent={AGENT} onAgentChange={jest.fn()} />
        </MemoryRouter>
      );
      await screen.findByText(/Nothing to review/);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Look for lessons now' }));
      });
      unmount();
      await act(async () => {
        answerCollect({ outcome: 'proposed', proposed: 1, found: 1, runs: 3 });
        await jest.advanceTimersByTimeAsync(0);
      });
      const looks = fetchAgentLessons.mock.calls.length;
      await act(async () => {
        await jest.advanceTimersByTimeAsync(60_000);
      });
      expect(fetchAgentLessons.mock.calls.length).toBe(looks);
    } finally {
      jest.useRealTimers();
    }
  });
  it('takes no check of an earlier proposal of the same lesson', async () => {
    const now = { ...PROPOSAL, proposedAt: '2026-12-22T00:00:00Z' };
    fetchAgentLessons.mockResolvedValue(lessonsWith([now]));
    checkAgentLesson.mockResolvedValue({
      lesson: {
        ...now,
        proposedAt: '2026-12-10T00:00:00Z',
        check: {
          status: 'done',
          current: true,
          checkedAt: '2026-12-10T10:00:00Z',
          verdict: 'better',
          better: 1,
          same: 0,
          worse: 0,
          cases: [{ verdict: 'better', reason: 'Both ask.' }]
        }
      }
    });
    renderPanel();
    await screen.findByTestId('lesson-check');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    });
    expect(screen.queryByTestId('lesson-check-verdict')).not.toBeInTheDocument();
  });

  it('waits for the new check when another tab checks a checked lesson again', async () => {
    jest.useFakeTimers();
    try {
      const old = {
        ...PROPOSAL,
        check: {
          status: 'done',
          current: true,
          checkedAt: '2026-12-20T10:00:00Z',
          verdict: 'same',
          better: 0,
          same: 1,
          worse: 0,
          cases: [{ verdict: 'same', reason: 'Both ask.' }]
        }
      };
      fetchAgentLessons.mockResolvedValue(lessonsWith([old]));
      checkAgentLesson.mockRejectedValue({ code: 'LEARNING_BUSY', message: 'busy' });
      renderPanel();
      await screen.findByTestId('lesson-check-verdict');
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
      });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(5000);
      });
      expect(screen.getByText(/This lesson is being checked already/)).toBeInTheDocument();
      fetchAgentLessons.mockResolvedValue(
        lessonsWith([
          {
            ...PROPOSAL,
            check: {
              status: 'done',
              current: true,
              checkedAt: '2026-12-22T10:00:00Z',
              verdict: 'better',
              better: 1,
              same: 0,
              worse: 0,
              cases: [{ verdict: 'better', reason: 'Both ask.' }]
            }
          }
        ])
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10_000);
      });
      expect(screen.getByTestId('lesson-check-verdict')).toHaveTextContent(
        'Better with this lesson in 1 of 1 answers.'
      );
      expect(screen.queryByText(/This lesson is being checked already/)).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a decision when a look that began before it comes back', async () => {
    jest.useFakeTimers();
    try {
      fetchAgentLessons.mockResolvedValue(lessonsWith([PROPOSAL]));
      checkAgentLesson.mockRejectedValue({ code: 'LEARNING_BUSY', message: 'busy' });
      rejectAgentLesson.mockResolvedValue({ lesson: { ...PROPOSAL, status: 'rejected' } });
      renderPanel();
      await screen.findByTestId('lesson-check');
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
      });
      let answerLook;
      fetchAgentLessons.mockReturnValueOnce(
        new Promise(resolve => {
          answerLook = resolve;
        })
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(5000);
      });
      fetchAgentLessons.mockReturnValue(new Promise(() => {}));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
      });
      expect(screen.getByText('1 decided lesson')).toBeInTheDocument();
      await act(async () => {
        answerLook(lessonsWith([PROPOSAL]));
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText('1 decided lesson')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });
  it('keeps a later decision when the reload after an earlier one comes back late', async () => {
    const second = {
      ...PROPOSAL,
      id: 'lsn_0000000000000003',
      text: 'Name the quarter in the title.'
    };
    fetchAgentLessons.mockResolvedValue(lessonsWith([PROPOSAL, second]));
    rejectAgentLesson.mockImplementation(async (agentId, lessonId) => ({
      lesson: { ...(lessonId === PROPOSAL.id ? PROPOSAL : second), status: 'rejected' }
    }));
    renderPanel();
    await screen.findByText(second.text);
    let answerFirstReload;
    fetchAgentLessons.mockReturnValueOnce(
      new Promise(resolve => {
        answerFirstReload = resolve;
      })
    );
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Reject' })[0]);
    });
    fetchAgentLessons.mockResolvedValue(
      lessonsWith([
        { ...PROPOSAL, status: 'rejected' },
        { ...second, status: 'rejected' }
      ])
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    });
    expect(await screen.findByText('2 decided lessons')).toBeInTheDocument();
    await act(async () => {
      answerFirstReload(lessonsWith([{ ...PROPOSAL, status: 'rejected' }, second]));
    });
    expect(screen.getByText('2 decided lessons')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
  });

  it('adds and removes check tasks with the learning settings', async () => {
    fetchAgentLessons.mockResolvedValue(lessonsWith([]));
    updateAgent.mockImplementation(async (_id, body) => ({
      id: AGENT.id,
      learning: body.learning
    }));
    renderPanel();
    expect(await screen.findByText('No check tasks yet.')).toBeInTheDocument();

    const add = screen.getByRole('button', { name: 'Add check task' });
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Request'), {
      target: { value: '  Write the report for Q3.  ' }
    });
    fireEvent.change(screen.getByLabelText('A good answer (optional)'), {
      target: { value: 'Writes the Q3 report without asking.' }
    });
    fireEvent.click(add);

    await waitFor(() => expect(updateAgent).toHaveBeenCalledTimes(1));
    expect(updateAgent.mock.calls[0][1].learning).toEqual({
      ...AGENT.learning,
      checkTasks: [
        { request: 'Write the report for Q3.', expect: 'Writes the Q3 report without asking.' }
      ]
    });
    expect(await screen.findByText('Write the report for Q3.')).toBeInTheDocument();
    expect(
      screen.getByText('A good answer: Writes the Q3 report without asking.')
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Request')).toHaveValue('');

    // The same request again checks nothing more.
    fireEvent.change(screen.getByLabelText('Request'), {
      target: { value: 'Write the report for Q3.' }
    });
    expect(screen.getByRole('button', { name: 'Add check task' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Remove check task 1' }));
    await waitFor(() => expect(updateAgent).toHaveBeenCalledTimes(2));
    expect(updateAgent.mock.calls[1][1].learning.checkTasks).toEqual([]);
    expect(await screen.findByText('No check tasks yet.')).toBeInTheDocument();
  });

  it('keeps a check task typed while the last one was being saved', async () => {
    fetchAgentLessons.mockResolvedValue(lessonsWith([]));
    let finish;
    updateAgent.mockImplementation(
      (_id, body) =>
        new Promise(resolve => {
          finish = () => resolve({ id: AGENT.id, version: 5, learning: body.learning });
        })
    );
    renderPanel();
    await screen.findByText('No check tasks yet.');
    fireEvent.change(screen.getByLabelText('Request'), { target: { value: 'Task B' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add check task' }));
    await waitFor(() => expect(updateAgent).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('Request'), { target: { value: 'Task C' } });
    fireEvent.change(screen.getByLabelText('A good answer (optional)'), {
      target: { value: 'Good C' }
    });
    await act(async () => finish());
    expect(await screen.findByText('Task B')).toBeInTheDocument();
    expect(screen.getByLabelText('Request')).toHaveValue('Task C');
    expect(screen.getByLabelText('A good answer (optional)')).toHaveValue('Good C');
  });

  it('names the version it saves against, and shows what is stored after a conflict', async () => {
    fetchAgentLessons.mockResolvedValue(lessonsWith([]));
    const stored = { request: 'Saved in another tab', expect: '' };
    updateAgent.mockRejectedValueOnce(
      Object.assign(new Error('conflict'), { code: 'VERSION_CONFLICT' })
    );
    fetchAgent.mockResolvedValue({
      ...AGENT,
      version: 6,
      learning: { ...AGENT.learning, checkTasks: [stored] }
    });
    const onAgentChange = renderPanel();
    await screen.findByText('No check tasks yet.');
    fireEvent.change(screen.getByLabelText('Request'), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add check task' }));
    await waitFor(() => expect(updateAgent).toHaveBeenCalledTimes(1));
    expect(updateAgent.mock.calls[0][2]).toBe(4);
    expect(
      await screen.findByText(/The learning settings were changed meanwhile/)
    ).toBeInTheDocument();
    expect(await screen.findByText('Saved in another tab')).toBeInTheDocument();
    expect(onAgentChange).toHaveBeenCalledWith(expect.objectContaining({ version: 6 }));
    // What the owner typed stays, to add again against the stored version.
    expect(screen.getByLabelText('Request')).toHaveValue('Mine');

    updateAgent.mockImplementation(async (_id, body) => ({
      id: AGENT.id,
      version: 7,
      learning: body.learning
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Add check task' }));
    await waitFor(() => expect(updateAgent).toHaveBeenCalledTimes(2));
    expect(updateAgent.mock.calls[1][2]).toBe(6);
    expect(updateAgent.mock.calls[1][1].learning.checkTasks).toEqual([
      stored,
      { request: 'Mine', expect: '' }
    ]);
  });

  it('keeps the version of an edit when the stored settings changed under it, across reloads', async () => {
    fetchAgentLessons.mockResolvedValue(lessonsWith([]));
    const { rerender } = render(
      <MemoryRouter>
        <AgentLessonsPanel agent={AGENT} onAgentChange={jest.fn()} />
      </MemoryRouter>
    );
    await screen.findByText('No check tasks yet.');
    // An unsaved edit here.
    const minRuns = screen.getByLabelText('Runs needed');
    fireEvent.change(minRuns, { target: { value: '5' } });
    // Another tab saved a check task, and an approval reloaded the agent.
    const stored = { request: 'From the other tab', expect: '' };
    rerender(
      <MemoryRouter>
        <AgentLessonsPanel
          agent={{ ...AGENT, version: 6, learning: { ...AGENT.learning, checkTasks: [stored] } }}
          onAgentChange={jest.fn()}
        />
      </MemoryRouter>
    );
    // A second approval reloads it again: the edit still began before the task.
    rerender(
      <MemoryRouter>
        <AgentLessonsPanel
          agent={{ ...AGENT, version: 7, learning: { ...AGENT.learning, checkTasks: [stored] } }}
          onAgentChange={jest.fn()}
        />
      </MemoryRouter>
    );
    updateAgent.mockRejectedValueOnce(
      Object.assign(new Error('conflict'), { code: 'VERSION_CONFLICT' })
    );
    fetchAgent.mockResolvedValue({
      ...AGENT,
      version: 6,
      learning: { ...AGENT.learning, checkTasks: [stored] }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(updateAgent).toHaveBeenCalledTimes(1));
    expect(updateAgent.mock.calls[0][2]).toBe(4);
    expect(await screen.findByText('From the other tab')).toBeInTheDocument();
  });

  it('takes the new version for an edit when only something else changed', async () => {
    fetchAgentLessons.mockResolvedValue(lessonsWith([]));
    const { rerender } = render(
      <MemoryRouter>
        <AgentLessonsPanel agent={AGENT} onAgentChange={jest.fn()} />
      </MemoryRouter>
    );
    await screen.findByText('No check tasks yet.');
    const minRuns = screen.getByLabelText('Runs needed');
    fireEvent.change(minRuns, { target: { value: '5' } });
    rerender(
      <MemoryRouter>
        <AgentLessonsPanel agent={{ ...AGENT, version: 5 }} onAgentChange={jest.fn()} />
      </MemoryRouter>
    );
    updateAgent.mockImplementation(async (_id, body) => ({ ...AGENT, version: 6, ...body }));
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(updateAgent).toHaveBeenCalledTimes(1));
    expect(updateAgent.mock.calls[0][2]).toBe(5);
    expect(updateAgent.mock.calls[0][1].learning.minRuns).toBe(5);
  });

  it('marks a reason shown through a Governance access', async () => {
    fetchProvidedAgentLessons.mockResolvedValue(
      lessonsWith([
        {
          ...PROPOSAL,
          ownRuns: [],
          check: {
            status: 'done',
            current: true,
            checkedAt: '2026-12-22T10:00:00Z',
            verdict: 'better',
            better: 2,
            same: 0,
            worse: 0,
            cases: [
              { verdict: 'better', reason: 'It names the customer.', viaGovernance: true },
              { verdict: 'better' }
            ]
          }
        }
      ])
    );
    render(
      <MemoryRouter>
        <AgentLessonsPanel agent={AGENT} provided onAgentChange={jest.fn()} />
      </MemoryRouter>
    );
    expect(await screen.findByText(/It names the customer\./)).toBeInTheDocument();
    expect(screen.getAllByText(/shown through your Governance access, and recorded/)).toHaveLength(
      1
    );
    expect(screen.queryByRole('link', { name: /run 1/i })).not.toBeInTheDocument();
  });

  it('says when a check task could not be answered', async () => {
    fetchAgentLessons.mockResolvedValue(
      lessonsWith([
        {
          ...PROPOSAL,
          check: {
            status: 'done',
            current: true,
            checkedAt: '2026-12-22T10:00:00Z',
            verdict: 'better',
            better: 1,
            same: 0,
            worse: 0,
            tasksMissed: 1,
            cases: [{ verdict: 'better', task: 1, taskText: 'Write it.', reason: 'Clearer.' }]
          }
        }
      ])
    );
    renderPanel();
    expect(await screen.findByTestId('lesson-check-tasks-missed')).toHaveTextContent(
      '1 check task could not be answered'
    );
  });

  it('offers no new check task once there are three', async () => {
    const tasks = ['One', 'Two', 'Three'].map(request => ({ request, expect: '' }));
    fetchAgentLessons.mockResolvedValue(lessonsWith([]));
    renderPanel({ ...AGENT, learning: { ...AGENT.learning, checkTasks: tasks } });
    expect(
      await screen.findByText('You have 3 check tasks. Remove one to add another.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add check task' })).not.toBeInTheDocument();
  });

  it('shows the result of a check task next to the runs', async () => {
    fetchAgentLessons.mockResolvedValue(
      lessonsWith([
        {
          ...PROPOSAL,
          check: {
            status: 'done',
            current: true,
            checkedAt: '2026-12-21T11:00:00Z',
            verdict: 'better',
            better: 1,
            same: 1,
            worse: 0,
            cases: [
              { verdict: 'same', reason: 'Both ask.', chatId: 'chat-1' },
              { verdict: 'better', reason: 'Asks first.', task: 1, taskText: 'Write it.' }
            ]
          }
        }
      ])
    );
    renderPanel();
    expect(await screen.findByText('check task 1')).toBeInTheDocument();
    expect(screen.getByText('check task 1')).toHaveAttribute('title', 'Write it.');
    expect(screen.getByText(/Asks first\./)).toBeInTheDocument();
  });
});
