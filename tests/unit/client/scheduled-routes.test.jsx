// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Scheduled pages moved from /tasks to /scheduled. Every old path redirects
 * to the same page, with the task id, query, hash and router state kept.
 */
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import LegacyTasksRedirect from '../../../client/src/features/tasks/components/LegacyTasksRedirect';
import {
  NEW_SCHEDULED_TASK_PATH,
  SCHEDULED_PATH,
  scheduledPathFromLegacy,
  scheduledTaskEditPath,
  scheduledTaskPath
} from '../../../client/src/features/tasks/routes';

function Where() {
  const location = useLocation();
  return (
    <p data-testid="where">
      {`${location.pathname}${location.search}${location.hash}|${location.state?.from ?? ''}`}
    </p>
  );
}

function renderAt(entry) {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/tasks/*" element={<LegacyTasksRedirect />} />
        <Route path="/scheduled/*" element={<Where />} />
        <Route path="/scheduled" element={<Where />} />
      </Routes>
    </MemoryRouter>
  );
  return screen.getByTestId('where').textContent;
}

describe('Scheduled routes', () => {
  test('build the new paths', () => {
    expect(SCHEDULED_PATH).toBe('/scheduled');
    expect(NEW_SCHEDULED_TASK_PATH).toBe('/scheduled/new');
    expect(scheduledTaskPath('st-1')).toBe('/scheduled/st-1');
    expect(scheduledTaskPath('a/b')).toBe('/scheduled/a%2Fb');
    expect(scheduledTaskEditPath('st-1')).toBe('/scheduled/st-1/edit');
  });

  test('map every old path, with query and hash', () => {
    expect(scheduledPathFromLegacy('/tasks')).toBe('/scheduled');
    expect(scheduledPathFromLegacy('/tasks/')).toBe('/scheduled/');
    expect(scheduledPathFromLegacy('/tasks/new')).toBe('/scheduled/new');
    expect(scheduledPathFromLegacy('/tasks/st-1', '?run=r1', '#runs')).toBe(
      '/scheduled/st-1?run=r1#runs'
    );
    expect(scheduledPathFromLegacy('/tasks/st-1/edit')).toBe('/scheduled/st-1/edit');
    expect(scheduledPathFromLegacy('/tasksx')).toBe('/scheduled');
  });

  test.each([
    ['/tasks', '/scheduled|'],
    ['/tasks/new', '/scheduled/new|'],
    ['/tasks/st-1?run=r1#runs', '/scheduled/st-1?run=r1#runs|'],
    ['/tasks/st-1/edit', '/scheduled/st-1/edit|']
  ])('redirect %s to %s', (from, to) => {
    expect(renderAt(from)).toBe(to);
  });

  test('keeps the router state of the old link', () => {
    expect(renderAt({ pathname: '/tasks/new', state: { from: 'chat' } })).toBe(
      '/scheduled/new|chat'
    );
  });
});
