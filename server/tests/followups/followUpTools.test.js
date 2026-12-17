// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which turns are offered the follow-up tools (`followups/followUpTools.js`),
 * and that a call reaches them.
 *
 * Run: node --test server/tests/followups/followUpTools.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { followUpToolsFor } from '../../services/followups/followUpTools.js';
import {
  FOLLOWUP_TOOL_IDS,
  isFollowUpTool,
  wakesChatLater
} from '../../services/followups/followUpToolIds.js';
import {
  DEFAULT_FOLLOW_UP_SETTINGS,
  areFollowUpsConfigured,
  followUpSettings
} from '../../services/followups/followUpSettings.js';
import { featureRegistry } from '../../featureRegistry.js';
import { runTool } from '../../services/tools/runTool.js';

const ADA = { id: 'ada', permissions: { scheduledTasks: true } };

describe('the follow-up tools offered to a turn', () => {
  const offered = params =>
    followUpToolsFor({ available: true, user: ADA, chatId: 'chat-1', ...params }).map(t => t.id);

  it('are schedule and cancel for a user with unattended work in a saved chat', () => {
    assert.deepEqual(offered(), ['schedule_followup', 'cancel_followup']);
    const [schedule, cancel] = followUpToolsFor({ available: true, user: ADA, chatId: 'chat-1' });
    assert.equal(isFollowUpTool(schedule), true);
    assert.equal(wakesChatLater(schedule), true);
    assert.equal(wakesChatLater(cancel), false);
    assert.equal(typeof schedule.description, 'string', 'localized');
  });

  it('add notify_user only in a turn a follow-up woke', () => {
    assert.deepEqual(offered({ woken: true }), [...FOLLOWUP_TOOL_IDS]);
    const notify = followUpToolsFor({ available: true, user: ADA, chatId: 'c', woken: true })[2];
    assert.equal(notify.id, 'notify_user');
    assert.equal(isFollowUpTool(notify), true);
    assert.equal(wakesChatLater(notify), false, 'a notice wakes nothing');
  });

  for (const [name, params] of [
    ['follow-ups are off', { available: false }],
    ['the chat is temporary', { temporary: true }],
    ['there is no chat', { chatId: null }],
    ['the user is anonymous', { user: { id: 'anonymous', anonymous: true } }],
    ['the user may not do unattended work', { user: { id: 'bob', permissions: {} } }]
  ]) {
    it(`are none when ${name}`, () => assert.deepEqual(offered(params), []));
  }
});

describe('the follow-ups feature and settings', () => {
  it('is a preview feature that is off by default', () => {
    const entry = featureRegistry.find(f => f.id === 'followUps');
    assert.equal(entry.default, false);
    assert.equal(entry.preview, true);
    assert.equal(
      areFollowUpsConfigured({}, {}, () => true),
      false
    );
  });

  it('fills defaults and clamps each setting', () => {
    assert.deepEqual(followUpSettings({}), DEFAULT_FOLLOW_UP_SETTINGS);
    const clamped = followUpSettings({
      followUps: { maxPendingPerUser: 0, maxDelayDays: 9999, minDelayMinutes: 'x' }
    });
    assert.equal(clamped.maxPendingPerUser, 1);
    assert.equal(clamped.maxDelayDays, 366);
    assert.equal(clamped.minDelayMinutes, DEFAULT_FOLLOW_UP_SETTINGS.minDelayMinutes);
    assert.equal(clamped.maxLatenessMinutes, 60);
  });
});

describe('a call of a follow-up tool', () => {
  it('reaches the follow-up service, which refuses while the feature is off', async () => {
    const result = await runTool('cancel_followup', { user: ADA, chatId: 'chat-1', id: 'x' });
    assert.equal(result.code, 'NOT_AVAILABLE');
  });
});
