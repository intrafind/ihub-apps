// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Who may read other people's chats: a person an admin added to the governance group by
 * hand, and nobody who gets the group in any other way.
 */
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import configCache from '../configCache.js';
import {
  enhanceUserWithPermissions,
  isGovernance,
  resolveGroupInheritance
} from '../utils/authorization.js';
import { governanceAuth } from '../middleware/governanceAuth.js';
import { assertMayChangeSignIn } from '../utils/governanceGuards.js';
import { GOVERNANCE_GROUP_ID } from '../../shared/governance.js';

const defaults = JSON.parse(
  readFileSync(new URL('../defaults/config/groups.json', import.meta.url), 'utf8')
);

const load = change => {
  const config = structuredClone(defaults);
  change?.(config.groups);
  configCache.setCacheEntry('config/groups.json', resolveGroupInheritance(config));
};
beforeEach(() => load());

const reads = user =>
  isGovernance(enhanceUserWithPermissions({ id: 'ada', authMode: 'local', ...user }));

describe('the governance role', () => {
  it('belongs to a person an admin added by hand', () => {
    assert.equal(
      reads({
        groups: ['authenticated', GOVERNANCE_GROUP_ID],
        manualGroups: [GOVERNANCE_GROUP_ID]
      }),
      true
    );
  });

  it('is not part of admin rights, and gives none', () => {
    assert.equal(reads({ groups: ['admins'], manualGroups: ['admins'] }), false);
    const member = enhanceUserWithPermissions({
      id: 'gwen',
      authMode: 'local',
      groups: ['authenticated', GOVERNANCE_GROUP_ID],
      manualGroups: [GOVERNANCE_GROUP_ID]
    });
    assert.equal(member.isAdmin, false);
    assert.equal(member.isContentAdmin, false);
  });

  it('is not given by an identity provider, by a default group or to an old session', () => {
    // The group is there, but not from the person's own record.
    assert.equal(reads({ groups: ['users', GOVERNANCE_GROUP_ID], manualGroups: [] }), false);
    assert.equal(reads({ groups: ['users', GOVERNANCE_GROUP_ID] }), false);
  });

  it('is not given to a group: neither by the permission nor by inheriting', () => {
    load(groups => {
      groups.admins.permissions.governance = true;
      groups.admins.inherits = [...(groups.admins.inherits || []), GOVERNANCE_GROUP_ID];
    });
    assert.equal(configCache.getGroups().data.groups.admins.permissions.governance, false);
    assert.equal(reads({ groups: ['admins'], manualGroups: ['admins'] }), false);
  });

  it('is off when the group lost its permission', () => {
    load(groups => {
      groups[GOVERNANCE_GROUP_ID].permissions.governance = false;
    });
    assert.equal(
      reads({ groups: [GOVERNANCE_GROUP_ID], manualGroups: [GOVERNANCE_GROUP_ID] }),
      false
    );
  });

  it('is never held by a visitor, an agent, an OAuth client or a token acting for a member', () => {
    const member = { groups: [GOVERNANCE_GROUP_ID], manualGroups: [GOVERNANCE_GROUP_ID] };
    for (const principal of [
      { id: 'anonymous' },
      { id: 'agent:helper', isAgent: true },
      { id: 'client-1', isOAuthClient: true, authMode: 'oauth_client_credentials' },
      { authMode: 'oauth_authorization_code' }
    ]) {
      assert.equal(reads({ ...member, ...principal }), false, JSON.stringify(principal));
    }
  });

  it('opens a governance route and nothing else does', () => {
    const ask = user => {
      let passed = false;
      governanceAuth({ user }, {}, () => (passed = true));
      return passed;
    };
    assert.equal(ask({ id: 'gwen', isGovernance: true }), true);
    for (const user of [undefined, { id: 'root', isAdmin: true }, { isGovernance: 'true' }]) {
      assert.throws(() => ask(user), { code: 'FORBIDDEN' });
    }
  });
});

describe('how a member signs in', () => {
  const member = {
    username: 'gwen',
    email: 'gwen@example.com',
    passwordHash: 'old',
    oidcData: { subject: 'gwen-sub', lastProvider: 'entra' },
    internalGroups: [GOVERNANCE_GROUP_ID]
  };
  const root = { id: 'root', isAdmin: true };
  const changes = {
    password: { passwordHash: 'new' },
    email: { email: 'root@example.com' },
    'login name': { username: 'root2' },
    'provider account': { oidcData: { subject: 'root-sub' } },
    'account of another provider': { ldapData: { subject: 'root-ldap' } }
  };

  for (const [what, change] of Object.entries(changes)) {
    it(`(${what}) is changed by the member or another member, not by an admin who is none`, () => {
      const after = { ...member, ...change };
      assert.throws(() => assertMayChangeSignIn(root, 'gwen', member, after), {
        code: 'FORBIDDEN'
      });
      // Leaving the group in the same step does not open the way.
      assert.throws(
        () => assertMayChangeSignIn(root, 'gwen', member, { ...after, internalGroups: [] }),
        { code: 'FORBIDDEN' }
      );
      assertMayChangeSignIn({ id: 'gwen', isAdmin: true }, 'gwen', member, after);
      assertMayChangeSignIn({ ...root, isGovernance: true }, 'gwen', member, after);
      assertMayChangeSignIn(root, 'bob', { ...member, internalGroups: ['users'] }, after);
    });
  }

  it('says nothing about other fields, and about an account that is deleted', () => {
    const after = { ...member, name: 'Gwen B.', active: false, email: 'Gwen@example.com' };
    after.oidcData = { ...member.oidcData, lastProvider: 'okta' };
    assertMayChangeSignIn(root, 'gwen', member, after);
    assertMayChangeSignIn(root, 'gwen', member, undefined);
  });
});
