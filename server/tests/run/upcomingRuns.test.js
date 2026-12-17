// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The caller's work that has not started yet (`run/upcomingRuns.js`): the
 * follow-ups that wait and the next runs of scheduled tasks within a day.
 *
 * Run: node --test server/tests/run/upcomingRuns.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { listUpcomingRuns, UPCOMING_WINDOW_MS } from '../../services/run/upcomingRuns.js';

const NOW = Date.parse('2026-12-14T10:00:00.000Z');
const ADA = { id: 'ada' };
const at = ms => new Date(NOW + ms).toISOString();

function deps(overrides = {}) {
  const chats = new Map([
    ['c1', { id: 'c1', ownerId: 'ada', appId: 'helper', title: 'Ticket check' }],
    ['c2', { id: 'c2', ownerId: 'bob', title: 'Not hers' }]
  ]);
  return {
    now: () => NOW,
    followUpsOn: async () => true,
    tasksOn: async () => true,
    queue: {
      pendingOfOwner: async (ownerId, { type }) => {
        assert.equal(ownerId, 'ada');
        assert.equal(type, 'followup');
        return [
          { id: 'f1', chatId: 'c1', dueAt: at(60_000), payload: { text: 'secret prompt' } },
          { id: 'f2', chatId: 'c2', dueAt: at(30_000) }
        ];
      }
    },
    chats: { getChat: async id => chats.get(id) || null },
    tasks: async () => [
      { id: 't1', status: 'active', name: 'Morning digest', nextRunAt: at(30_000) },
      { id: 't2', status: 'paused', name: 'Paused', nextRunAt: at(10_000) },
      { id: 't3', status: 'active', name: 'Next week', nextRunAt: at(UPCOMING_WINDOW_MS + 1) },
      { id: 't4', status: 'active', name: 'Manual' }
    ],
    ...overrides
  };
}

describe('the upcoming runs of a user', () => {
  it('lists waiting follow-ups and task runs within a day, earliest first, never a prompt', async () => {
    const { items } = await listUpcomingRuns(ADA, deps());
    assert.deepEqual(items, [
      { kind: 'task', id: 't1', dueAt: at(30_000), taskId: 't1', title: 'Morning digest' },
      {
        kind: 'followup',
        id: 'f1',
        dueAt: at(60_000),
        chatId: 'c1',
        appId: 'helper',
        title: 'Ticket check'
      }
    ]);
    assert.equal(JSON.stringify(items).includes('secret'), false);
  });

  it('lists nothing of a source whose feature is off', async () => {
    const { items } = await listUpcomingRuns(ADA, deps({ followUpsOn: async () => false }));
    assert.deepEqual(
      items.map(item => item.id),
      ['t1']
    );
    const none = await listUpcomingRuns(ADA, deps({ tasksOn: async () => false }));
    assert.deepEqual(
      none.items.map(item => item.id),
      ['f1']
    );
  });

  it('keeps one source when the other fails', async () => {
    const { items } = await listUpcomingRuns(
      ADA,
      deps({
        tasks: async () => {
          throw new Error('store down');
        }
      })
    );
    assert.deepEqual(
      items.map(item => item.id),
      ['f1']
    );
  });

  it('is empty for an anonymous caller', async () => {
    assert.deepEqual(await listUpcomingRuns({ id: 'anonymous' }, deps()), { items: [] });
    assert.deepEqual(await listUpcomingRuns(null, deps()), { items: [] });
  });
});
