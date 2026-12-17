import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import AssignedSchedulesSection, {
  statusCounts
} from '../../../client/src/features/admin/components/AssignedSchedulesSection';
import { ManagedTaskBadge } from '../../../client/src/features/tasks/components/TaskBadges';
import { assignmentEditPath } from '../../../client/src/features/admin/utils/scheduleAssignmentPaths';
import { makeAdminApiCall } from '../../../client/src/api/adminApi';

/**
 * Admin → Scheduled Tasks → Set up for users: the tasks an admin gave to users,
 * with the actions that apply to every user's copy. Resume is offered only for
 * copies an admin paused; a copy its owner paused is the owner's choice.
 */

jest.mock('react-i18next', () => {
  const en = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], en);
  const t = (key, fallback, values) => {
    const plural =
      values && typeof values.count === 'number'
        ? lookup(`${key}_${values.count === 1 ? 'one' : 'other'}`)
        : null;
    const found = plural ?? lookup(key);
    const text = typeof found === 'string' ? found : fallback;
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

jest.mock('../../../client/src/api/adminApi', () => ({
  makeAdminApiCall: jest.fn(),
  getAdminApiErrorMessage: err => err?.message || 'error'
}));

const assignment = (users, extra = {}) => ({
  id: 'sa-1',
  name: 'Morning digest',
  appId: 'chat',
  scheduleDescription: 'Every day at 08:00',
  updatedBy: { name: 'Demo Admin' },
  updatedAt: '2026-12-17T10:00:00Z',
  users,
  ...extra
});

const member = (userId, status = 'active', statusReason = null) => ({
  userId,
  name: userId.toUpperCase(),
  taskId: `st-${userId}`,
  status,
  statusReason
});

function serve(items) {
  makeAdminApiCall.mockImplementation(async (url, options = {}) => {
    const method = options.method || 'GET';
    if (url === '/admin/schedule-assignments' && method === 'GET') {
      return { data: { items, nextCursor: null } };
    }
    if (method === 'POST' || method === 'DELETE') return { data: {} };
    throw new Error(`unexpected admin call ${method} ${url}`);
  });
}

async function renderSection(props = {}) {
  await act(async () => {
    render(
      <MemoryRouter>
        <AssignedSchedulesSection requestConfirm={jest.fn()} {...props} />
      </MemoryRouter>
    );
  });
}

beforeEach(() => makeAdminApiCall.mockReset());

describe('AssignedSchedulesSection', () => {
  it('lists each task with its users and their states', async () => {
    serve([assignment([member('ada'), member('bob', 'paused')])]);
    await renderSection();

    const row = screen.getByText('Morning digest').closest('tr');
    expect(within(row).getByText('ADA, BOB')).toBeInTheDocument();
    expect(within(row).getByText('1 Active · 1 Paused')).toBeInTheDocument();
    expect(within(row).getByText('Demo Admin')).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: 'Change "Morning digest"' })).toHaveAttribute(
      'href',
      '/admin/scheduled-tasks/assigned/sa-1'
    );
  });

  it('offers resume only for copies an admin paused', async () => {
    serve([
      assignment([member('ada', 'paused', { code: 'PAUSED_BY_OWNER' })], { id: 'sa-owner' }),
      assignment([member('bob', 'paused', { code: 'PAUSED_BY_ADMIN' })], {
        id: 'sa-admin',
        name: 'Weekly report'
      })
    ]);
    await renderSection();

    const ownerRow = screen.getByText('Morning digest').closest('tr');
    expect(within(ownerRow).queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(within(ownerRow).queryByRole('button', { name: 'Pause for all' })).toBeNull();

    const adminRow = screen.getByText('Weekly report').closest('tr');
    await act(async () => {
      fireEvent.click(within(adminRow).getByRole('button', { name: 'Resume' }));
    });
    expect(makeAdminApiCall).toHaveBeenCalledWith('/admin/schedule-assignments/sa-admin/_resume', {
      method: 'POST'
    });
  });

  it('asks before deleting every copy', async () => {
    serve([assignment([member('ada'), member('bob')])]);
    const requestConfirm = jest.fn();
    await renderSection({ requestConfirm });

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    expect(requestConfirm).toHaveBeenCalledTimes(1);
    const request = requestConfirm.mock.calls[0][0];
    expect(request.title).toBe('Delete "Morning digest" for every user?');
    expect(request.message).toMatch(/all 2 users/);
    expect(request.danger).toBe(true);
  });

  it('says when nothing is set up yet', async () => {
    serve([]);
    await renderSection();
    expect(screen.getByText('No task is set up for users yet.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Set up a task for users' })).toHaveAttribute(
      'href',
      '/admin/scheduled-tasks/assigned/new'
    );
  });
});

describe('helpers', () => {
  it('counts the users per status', () => {
    expect(statusCounts(assignment([member('a'), member('b'), member('c', 'paused')]))).toEqual({
      active: 2,
      paused: 1
    });
  });

  it('builds the editor path', () => {
    expect(assignmentEditPath()).toBe('/admin/scheduled-tasks/assigned/new');
    expect(assignmentEditPath('sa-1')).toBe('/admin/scheduled-tasks/assigned/sa-1');
  });
});

describe('ManagedTaskBadge', () => {
  it('marks a task an administrator set up, and nothing else', () => {
    const { rerender } = render(<ManagedTaskBadge managed={{ createdBy: { name: 'A' } }} />);
    expect(screen.getByText('Set up by an administrator')).toBeInTheDocument();
    rerender(<ManagedTaskBadge managed={null} />);
    expect(screen.queryByText('Set up by an administrator')).toBeNull();
  });
});
