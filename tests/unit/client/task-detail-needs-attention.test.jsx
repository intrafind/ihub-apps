// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import TaskDetailPage from '../../../client/src/features/tasks/pages/TaskDetailPage';
import { attentionRunIdOf } from '../../../client/src/features/tasks/utils/taskFormat';
import {
  fetchScheduledTask,
  fetchScheduledTaskMemory,
  fetchScheduledTaskRuns
} from '../../../client/src/api';
import { useCanCreateScheduledTasks } from '../../../client/src/features/tasks/hooks/useScheduledTasks';

/**
 * A scheduled run that stopped at a call whose outcome is unknown shows the
 * same card as the answer in its chat (#3777): the task run carries the ids
 * (`needs`), and the card is drawn for the last run of its chat
 * (`ledgerRunIds`), which is the run that stopped. Only the newest such run's
 * card may take the focus; a run that needs nothing has no card.
 */

// The webhook panel builds its address with runtimeBasePath (import.meta), which jest cannot load.
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildAssetUrl: p => p,
  buildApiUrl: p => p,
  buildPath: p => p
}));
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', isAdmin: false } })
}));
jest.mock('react-i18next', () => {
  const en = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], en);
  const t = (key, fallback, values) => {
    const text = typeof lookup(key) === 'string' ? lookup(key) : fallback;
    if (typeof text !== 'string') return key;
    return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values?.[name] ?? ''));
  };
  const translation = { t, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => <span data-testid="icon" />
}));

jest.mock('../../../client/src/shared/components/Modal', () => ({
  __esModule: true,
  default: ({ isOpen, children }) => (isOpen ? <div>{children}</div> : null)
}));

jest.mock('../../../client/src/shared/hooks/useApps', () => ({
  __esModule: true,
  default: () => ({ apps: [{ id: 'chat', name: { en: 'Chat' } }] })
}));

jest.mock('../../../client/src/features/tasks/components/ApprovalControls', () => ({
  __esModule: true,
  default: () => null
}));

// The card itself is tested in needs-attention-card.test.jsx: here, which run it is drawn for.
jest.mock('../../../client/src/features/chat/components/NeedsAttentionCard', () => ({
  __esModule: true,
  default: ({ runId, takeFocus }) => (
    <div data-testid="needs-attention-stub" data-run-id={runId} data-focus={String(takeFocus)} />
  )
}));

jest.mock('../../../client/src/features/tasks/hooks/useScheduledTasks', () => ({
  useCanCreateScheduledTasks: jest.fn(),
  useNow: () => Date.parse('2026-12-01T08:00:00Z')
}));

jest.mock('../../../client/src/features/tasks/hooks/useScheduledTasksConfig', () => ({
  useScheduledTaskLimits: () => ({ memoryEnabled: false, memoryMaxChars: 8000 })
}));

jest.mock('../../../client/src/api', () => ({
  cancelScheduledTaskRun: jest.fn(),
  deleteScheduledTask: jest.fn(),
  deleteScheduledTaskMemory: jest.fn(),
  deleteScheduledTaskRuns: jest.fn(),
  duplicateScheduledTask: jest.fn(),
  fetchScheduledTask: jest.fn(),
  fetchScheduledTaskMemory: jest.fn(),
  // The tools card of the page reads the app's tool options.
  fetchScheduledTaskAppTools: jest.fn(async () => ({ items: [], integrations: [] })),
  fetchScheduledTaskRuns: jest.fn(),
  pauseScheduledTask: jest.fn(),
  resumeScheduledTask: jest.fn(),
  revokeScheduledTaskTool: jest.fn(),
  runScheduledTaskNow: jest.fn(),
  writeScheduledTaskMemory: jest.fn()
}));

const TASK = {
  id: 'st-1',
  name: 'Weekly mail',
  description: '',
  instructions: 'Send the weekly mail.',
  appId: 'chat',
  modelId: null,
  status: 'active',
  notify: 'changes',
  enabledTools: null,
  allowedTools: [],
  memory: { enabled: false },
  scheduleDescription: 'Every Monday at 08:00',
  upcomingRuns: [],
  staggerMinutes: 0,
  schedule: { type: 'weekly' }
};

const NEED = { kind: 'unknown_outcome', callId: 'call_mail', toolId: 'mail__send', action: 'send' };

const run = (id, extra = {}) => ({
  id,
  status: 'failed',
  trigger: 'schedule',
  scheduledFor: '2026-11-30T07:00:00.000Z',
  startedAt: '2026-11-30T07:00:05.000Z',
  durationMs: 12000,
  chatId: `chat-${id}`,
  ...extra
});

async function renderPage() {
  render(
    <MemoryRouter initialEntries={['/scheduled/st-1']}>
      <Routes>
        <Route path="/scheduled/:taskId" element={<TaskDetailPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
}

describe('attentionRunIdOf', () => {
  it('names the last run of the chat of a task run that needs attention', () => {
    expect(attentionRunIdOf({ needs: [NEED], ledgerRunIds: ['chat-a', 'chat-b'] })).toBe('chat-b');
  });

  it('names none for a run that needs nothing, or has no run in its chat', () => {
    expect(attentionRunIdOf({ needs: [], ledgerRunIds: ['chat-a'] })).toBeNull();
    expect(attentionRunIdOf({ ledgerRunIds: ['chat-a'] })).toBeNull();
    expect(attentionRunIdOf({ needs: [NEED], ledgerRunIds: [] })).toBeNull();
    expect(attentionRunIdOf({ needs: [NEED] })).toBeNull();
  });
});

describe('TaskDetailPage: a run that needs attention', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useCanCreateScheduledTasks.mockReturnValue(true);
    fetchScheduledTask.mockResolvedValue(TASK);
    fetchScheduledTaskMemory.mockResolvedValue(null);
  });

  it('shows the card for the last run of the chat, and only for runs that need attention', async () => {
    fetchScheduledTaskRuns.mockResolvedValue({
      items: [
        run('r3', { status: 'succeeded', ledgerRunIds: ['chat-r3'] }),
        run('r2', { needs: [NEED], ledgerRunIds: ['chat-r2-first', 'chat-r2-last'] }),
        run('r1', { needs: [NEED], ledgerRunIds: ['chat-r1'] })
      ],
      nextCursor: null
    });
    await renderPage();
    const cards = screen.getAllByTestId('needs-attention-stub');
    expect(cards.map(card => card.getAttribute('data-run-id'))).toEqual([
      'chat-r2-last',
      'chat-r1'
    ]);
    // The newest run that needs attention is the live one; the older one does not take the focus.
    expect(cards.map(card => card.getAttribute('data-focus'))).toEqual(['true', 'false']);
  });

  it('shows no card for runs that need nothing', async () => {
    fetchScheduledTaskRuns.mockResolvedValue({
      items: [run('r1', { reason: { code: 'RUN_FAILED', message: 'failed' } })],
      nextCursor: null
    });
    await renderPage();
    expect(screen.queryByTestId('needs-attention-stub')).toBeNull();
  });
});
