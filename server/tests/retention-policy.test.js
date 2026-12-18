// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Retention per group (`services/retention/retentionPolicy.js`): without a
 * group value every person keeps the installation values; across groups the
 * longest wins, forever beats every number; a group without a value takes its
 * parents'; the installation cap shortens group periods only.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  groupRetentionSchema,
  hasGroupRetention,
  knownGroupsOf,
  ownerRetentionResolver,
  resolveRetention
} from '../services/retention/retentionPolicy.js';

const platform = {
  chats: { retentionDays: 90, maxChatsPerUser: 200, temporaryRetentionHours: 24 },
  uploads: { originalRetentionDays: 14 }
};

const groups = {
  authenticated: { name: 'Authenticated' },
  interns: { name: 'Interns', retention: { keptChatsDays: 30, maxChats: 50 } },
  legal: { name: 'Legal', retention: { keptChatsDays: 3650, originalFilesDays: 0 } },
  archive: { name: 'Archive', retention: { keptChatsDays: 0, temporaryChatsHours: 72 } },
  legalTeam: { name: 'Legal team', inherits: ['legal'] },
  off: { name: 'Off', enabled: false, retention: { keptChatsDays: 0 } }
};

const values = resolved =>
  Object.fromEntries(Object.entries(resolved).map(([k, v]) => [k, v.value]));

describe('resolveRetention', () => {
  it('gives the installation values when no group sets one', () => {
    const resolved = resolveRetention({ groupIds: ['authenticated'], groups, platform });
    assert.deepEqual(values(resolved), {
      keptChatsDays: 90,
      maxChats: 200,
      temporaryChatsHours: 24,
      originalFilesDays: 14
    });
    assert.equal(resolved.keptChatsDays.source, 'installation');
  });

  it('lets a group shorten or lengthen a period', () => {
    const interns = resolveRetention({ groupIds: ['authenticated', 'interns'], groups, platform });
    assert.equal(interns.keptChatsDays.value, 30);
    assert.equal(interns.keptChatsDays.groupId, 'interns');
    assert.equal(interns.temporaryChatsHours.source, 'installation');
  });

  it('takes the longest across groups, forever and "as long as the chat" first', () => {
    const resolved = resolveRetention({
      groupIds: ['interns', 'legal', 'archive'],
      groups,
      platform
    });
    assert.equal(resolved.keptChatsDays.value, 0);
    assert.equal(resolved.keptChatsDays.groupId, 'archive');
    assert.equal(resolved.originalFilesDays.value, 0);
    assert.equal(resolved.maxChats.value, 50);
    assert.equal(resolved.temporaryChatsHours.value, 72);
    const two = resolveRetention({ groupIds: ['interns', 'legal'], groups, platform });
    assert.equal(two.keptChatsDays.value, 3650);
  });

  it('inherits a parent value, and ignores a switched-off group', () => {
    assert.equal(
      resolveRetention({ groupIds: ['legalTeam'], groups, platform }).keptChatsDays.value,
      3650
    );
    assert.equal(resolveRetention({ groupIds: ['off'], groups, platform }).keptChatsDays.value, 90);
  });

  it('caps group periods, forever included, but not the installation values', () => {
    const capped = { ...platform, chats: { ...platform.chats, groupRetentionMaxDays: 365 } };
    const resolved = resolveRetention({ groupIds: ['legal'], groups, platform: capped });
    assert.deepEqual([resolved.keptChatsDays.value, resolved.keptChatsDays.capped], [365, true]);
    assert.deepEqual(
      [resolved.originalFilesDays.value, resolved.originalFilesDays.capped],
      [365, true]
    );
    assert.equal(
      resolveRetention({ groupIds: ['interns'], groups, platform: capped }).keptChatsDays.value,
      30
    );
    const longDefault = { ...capped, chats: { ...capped.chats, retentionDays: 1000 } };
    assert.equal(
      resolveRetention({ groupIds: [], groups, platform: longDefault }).keptChatsDays.value,
      1000
    );
  });

  it('never caps a group below the installation value of the same field', () => {
    const cap = { chats: { ...platform.chats, groupRetentionMaxDays: 365 } };
    const longDefault = { ...platform, ...cap, chats: { ...cap.chats, retentionDays: 1000 } };
    const longer = resolveRetention({ groupIds: ['legal'], groups, platform: longDefault });
    assert.deepEqual([longer.keptChatsDays.value, longer.keptChatsDays.capped], [1000, true]);
    const forever = { ...platform, ...cap, chats: { ...cap.chats, retentionDays: 0 } };
    const kept = resolveRetention({ groupIds: ['legal'], groups, platform: forever });
    assert.deepEqual([kept.keptChatsDays.value, kept.keptChatsDays.capped], [3650, false]);
    assert.equal(
      resolveRetention({ groupIds: ['interns'], groups, platform: longDefault }).keptChatsDays
        .value,
      30
    );
  });

  it('ignores a value outside its range', () => {
    const wrong = { bad: { retention: { keptChatsDays: -5, temporaryChatsHours: 0 } } };
    const resolved = resolveRetention({ groupIds: ['bad'], groups: wrong, platform });
    assert.equal(resolved.keptChatsDays.value, 90);
    assert.equal(resolved.temporaryChatsHours.value, 24);
    assert.equal(hasGroupRetention(wrong), false);
  });
});

describe('the group schema', () => {
  it('takes the four values in range and nothing else', () => {
    assert.equal(groupRetentionSchema.safeParse({ keptChatsDays: 0, maxChats: 10 }).success, true);
    assert.equal(groupRetentionSchema.safeParse({ temporaryChatsHours: 0 }).success, false);
    assert.equal(groupRetentionSchema.safeParse({ keptChatsDays: 1.5 }).success, false);
    assert.equal(groupRetentionSchema.safeParse({ other: 1 }).success, false);
  });
});

describe('an owner in a sweep', () => {
  const users = {
    user_ext: {
      authMethods: ['oidc'],
      internalGroups: [],
      groupSnapshot: { groups: ['authenticated', 'legal'], at: '2026-12-01T00:00:00.000Z' }
    },
    user_manual: { authMethods: ['oidc'], internalGroups: ['interns'] },
    user_unseen: { authMethods: ['oidc'], internalGroups: [] }
  };

  it('is resolved from the groups of the last sign-in and the hand-assigned ones', () => {
    assert.deepEqual(knownGroupsOf(users.user_ext, platform), ['authenticated', 'legal']);
    const policyFor = ownerRetentionResolver({ platform, groups, users });
    assert.equal(policyFor('user_ext').keptChatsDays.value, 3650);
    assert.equal(policyFor('user_manual').keptChatsDays.value, 30);
  });

  it('gets the installation values when unknown or never seen with a group', () => {
    const policyFor = ownerRetentionResolver({ platform, groups, users });
    assert.equal(policyFor('user_unseen').keptChatsDays.value, 90);
    assert.equal(policyFor('nobody').keptChatsDays.value, 90);
    assert.equal(policyFor(null).keptChatsDays.value, 90);
    assert.equal(policyFor('__proto__').keptChatsDays.value, 90);
  });

  it('finds the owner of a pseudonymized chat through its fingerprint', () => {
    const aliases = new Map([['fp-abc123', 'user_ext']]);
    const policyFor = ownerRetentionResolver({ platform, groups, users, aliases });
    assert.equal(policyFor('fp-abc123').keptChatsDays.value, 3650);
    assert.equal(policyFor('fp-unknown').keptChatsDays.value, 90);
  });

  it('keeps a fractional installation period as it is', () => {
    const halfDay = { ...platform, chats: { ...platform.chats, retentionDays: 1.5 } };
    const policyFor = ownerRetentionResolver({ platform: halfDay, groups, users });
    assert.equal(policyFor('user_unseen').keptChatsDays.value, 1.5);
  });

  it('works out a deep hierarchy of shared parents once per group', () => {
    // 20 layers of two groups, each inheriting both groups of the layer below.
    const deep = { g0a: { name: 'g0a', retention: { keptChatsDays: 400 } }, g0b: { name: 'g0b' } };
    for (let layer = 1; layer <= 20; layer += 1) {
      const parents = [`g${layer - 1}a`, `g${layer - 1}b`];
      deep[`g${layer}a`] = { name: 'a', inherits: parents };
      deep[`g${layer}b`] = { name: 'b', inherits: parents };
    }
    const started = Date.now();
    const resolved = resolveRetention({ groupIds: ['g20a'], groups: deep, platform });
    assert.equal(resolved.keptChatsDays.value, 400);
    assert.ok(Date.now() - started < 200, 'shared parents are not resolved per path');
  });

  it('needs no resolver while no group sets a value', () => {
    assert.equal(ownerRetentionResolver({ platform, groups: { a: { name: 'A' } }, users }), null);
  });
});
