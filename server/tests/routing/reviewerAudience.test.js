// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Who hears of a new approval request (#4515), and inherited groups in
 * routing: the members of the reviewer groups whose entry holds the request,
 * known from users.json with the groups they inherit; never the requester,
 * an inactive person or an admin by being one.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import configCache from '../../configCache.js';
import { reviewerAudience } from '../../services/routing/reviewerAudience.js';
import { routingGroupsOf } from '../../services/routing/routingGroups.js';
import { inReviewerScope, reviewerScopesOf } from '../../services/routing/reviewers.js';

const groupsConfig = {
  groups: {
    legal: { id: 'legal' },
    'legal-leads': { id: 'legal-leads', inherits: ['legal'] },
    'hr-staff': { id: 'hr-staff' },
    'hr-interns': { id: 'hr-interns', inherits: ['hr-staff'] },
    hr: { id: 'hr' }
  }
};

const policy = {
  levels: [{ id: 'internal' }, { id: 'confidential' }],
  review: {
    enabled: true,
    reviewers: [
      { groups: ['legal'], levels: ['confidential'], apps: ['desk'], requesterGroups: [] },
      { groups: ['hr'], levels: [], apps: [], requesterGroups: ['hr-staff'] }
    ]
  }
};

// External sign-ins keep the groups their last sign-in granted.
const external = (groups, extra = {}) => ({
  groupSnapshot: { groups },
  internalGroups: [],
  ...extra
});
const users = {
  lena: external(['legal']),
  leo: external(['legal-leads']),
  hanna: external(['hr']),
  ida: external(['legal'], { active: false }),
  alice: external(['users']),
  carl: { authMethods: ['local'], internalGroups: ['legal'] }
};

const review = (patch = {}) => ({
  id: 'rrev_1',
  status: 'open',
  level: 'confidential',
  appId: 'desk',
  modelId: 'cloud',
  requester: { id: 'alice', groups: ['users'] },
  ...patch
});

describe('reviewerAudience', () => {
  it('tells the members of the matching entries, inherited ones included', () => {
    assert.deepEqual(
      reviewerAudience(review(), policy, { users, groupsConfig }).sort(),
      ['carl', 'lena', 'leo'],
      'legal (and legal-leads by inheritance, and the local user); not hr, not the inactive'
    );
  });

  it('never tells the requester', () => {
    assert.deepEqual(
      reviewerAudience(review({ requester: { id: 'lena', groups: ['legal'] } }), policy, {
        users,
        groupsConfig
      }).sort(),
      ['carl', 'leo']
    );
  });

  it('matches requester groups with inheritance', () => {
    const fromIntern = review({
      level: 'internal',
      appId: 'other',
      requester: { id: 'x', groups: routingGroupsOf({ groups: ['hr-interns'] }, groupsConfig) }
    });
    assert.deepEqual(reviewerAudience(fromIntern, policy, { users, groupsConfig }), ['hanna']);
  });

  it('tells nobody when requests are off or no entry holds the request', () => {
    const off = { ...policy, review: { ...policy.review, enabled: false } };
    assert.deepEqual(reviewerAudience(review(), off, { users, groupsConfig }), []);
    assert.deepEqual(
      reviewerAudience(review({ level: 'internal' }), policy, { users, groupsConfig }),
      []
    );
  });
});

describe('inherited groups in routing', () => {
  it('a member of a group that inherits a reviewer group reviews', () => {
    const saved = configCache.getGroups;
    configCache.getGroups = () => ({ data: groupsConfig });
    const leo = { id: 'leo', groups: ['legal-leads'] };
    let scopes;
    try {
      scopes = reviewerScopesOf(leo, policy);
    } finally {
      configCache.getGroups = saved;
    }
    assert.ok(Array.isArray(scopes) && scopes.length === 1);
    assert.equal(inReviewerScope(review(), scopes), true);
  });

  it('adds inherited groups transitively, once', () => {
    const config = {
      groups: { a: { inherits: ['b'] }, b: { inherits: ['c', 'a'] }, c: {} }
    };
    assert.deepEqual(routingGroupsOf({ groups: ['a'] }, config).sort(), ['a', 'b', 'c']);
    assert.deepEqual(routingGroupsOf({ groups: [] }, config), []);
  });
});
