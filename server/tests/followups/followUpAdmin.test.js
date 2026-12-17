// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The admin's list of follow-ups that have not run yet
 * (`services/followups/followUpAdmin.js`): only waiting and starting ones,
 * the earliest due first, metadata without the prompt, filters and paging.
 *
 * Run: node --test server/tests/followups/followUpAdmin.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { listPendingFollowUps } from '../../services/followups/followUpAdmin.js';

const event = (id, dueAt, fields = {}) => ({
  id,
  chatId: `chat-${id}`,
  ownerId: 'ada',
  type: 'followup',
  dueAt,
  createdAt: '2026-12-14T08:00:00.000Z',
  generation: 1,
  payload: { text: 'Look whether the ticket is closed.' },
  ...fields
});

const SCAN = [
  { event: event('e3', '2026-12-15T09:00:00.000Z'), state: 'pending' },
  { event: event('e1', '2026-12-14T10:00:00.000Z', { taint: true }), state: 'claimed' },
  { event: event('e2', '2026-12-14T12:00:00.000Z', { ownerId: 'bob' }), state: 'pending' },
  { event: event('e4', '2026-12-14T09:00:00.000Z'), state: 'consumed' },
  { event: event('e5', '2026-12-14T09:30:00.000Z'), state: 'cancelled' }
];

const queue = { scan: async ({ type }) => (type === 'followup' ? SCAN : []) };

describe('the follow-ups that have not run yet', () => {
  it('lists waiting and starting ones, earliest first, without the prompt', async () => {
    const { items, nextCursor } = await listPendingFollowUps({ limit: 50 }, { queue });
    assert.deepEqual(
      items.map(row => [row.id, row.state]),
      [
        ['e1', 'starting'],
        ['e2', 'scheduled'],
        ['e3', 'scheduled']
      ]
    );
    assert.deepEqual(items[0], {
      id: 'e1',
      chatId: 'chat-e1',
      ownerId: 'ada',
      state: 'starting',
      dueAt: '2026-12-14T10:00:00.000Z',
      createdAt: '2026-12-14T08:00:00.000Z',
      generation: 1,
      tainted: true
    });
    assert.equal(JSON.stringify(items).includes('ticket'), false);
    assert.equal(nextCursor, null);
  });

  it('filters by state and owner', async () => {
    const scheduled = await listPendingFollowUps({ state: 'scheduled', limit: 50 }, { queue });
    assert.deepEqual(
      scheduled.items.map(row => row.id),
      ['e2', 'e3']
    );
    const bob = await listPendingFollowUps({ user: 'bob', limit: 50 }, { queue });
    assert.deepEqual(
      bob.items.map(row => row.id),
      ['e2']
    );
  });

  it('pages with a cursor and lists each one once', async () => {
    const first = await listPendingFollowUps({ limit: 2 }, { queue });
    assert.deepEqual(
      first.items.map(row => row.id),
      ['e1', 'e2']
    );
    const second = await listPendingFollowUps({ limit: 2, cursor: first.nextCursor }, { queue });
    assert.deepEqual(
      second.items.map(row => row.id),
      ['e3']
    );
    assert.equal(second.nextCursor, null);
  });

  it('refuses an unknown state and a broken cursor', async () => {
    await assert.rejects(listPendingFollowUps({ state: 'done', limit: 5 }, { queue }), {
      code: 'VALIDATION_FAILED'
    });
    await assert.rejects(listPendingFollowUps({ limit: 5, cursor: 'nope' }, { queue }), {
      code: 'INVALID_CURSOR'
    });
  });
});
