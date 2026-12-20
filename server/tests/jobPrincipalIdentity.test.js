// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The person a job runs as keeps the name, username and e-mail address of
 * their account. A job's principal reference carries none of them
 * (`personPrincipalRefOf` in `workflow/v2/engine.js`), so the rebuilt user took
 * the id for name and username and no e-mail address: an iFinder call in a
 * workflow step or a plan step then failed to sign its token when iFinder
 * knows people by their e-mail address (`jwtSubjectField: email`).
 */

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import configCache from '../configCache.js';
import { resolveOwnerPrincipal } from '../services/scheduler/tasks/ownerPrincipal.js';
import { resolveJobPrincipal } from '../services/run/jobs/claim.js';
import { resolveJwtSubject } from '../utils/iFinderJwt.js';

const PLATFORM = { auth: {} };
const GROUPS = {
  groups: {
    users: {
      id: 'users',
      permissions: { apps: [], models: ['*'], prompts: [], integrations: ['*'] }
    }
  }
};
const ADA = {
  id: 'user-ada',
  username: 'ada',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  internalGroups: ['users'],
  active: true
};
const found = record => () => ({ found: true, record });

let previousGroups;
before(() => {
  previousGroups = configCache.getGroupsConfiguration?.();
  configCache.setCacheEntry('config/groups.json', GROUPS);
});
after(() => {
  if (previousGroups) configCache.setCacheEntry('config/groups.json', previousGroups);
});

describe('the principal of a job', () => {
  it('takes name, username and e-mail address from the account a reference names', async () => {
    const resolved = await resolveJobPrincipal(
      { type: 'user', id: 'user-ada', authMode: 'local', groups: ['users'] },
      { origin: 'person', platform: PLATFORM, lookupUser: found(ADA) }
    );
    assert.equal(resolved.ok, true);
    assert.equal(resolved.principal.email, 'ada@example.com');
    assert.equal(resolved.principal.username, 'ada');
    assert.equal(resolved.principal.name, 'Ada Lovelace');
    // The iFinder token of the step can be signed again.
    assert.equal(
      resolveJwtSubject(resolved.principal, { jwtSubjectField: 'email' }),
      'ada@example.com'
    );
    assert.equal(resolveJwtSubject(resolved.principal, { jwtSubjectField: 'username' }), 'ada');
  });

  it("keeps a task snapshot's own values over the account's", () => {
    const resolved = resolveOwnerPrincipal(
      {
        owner: {
          userId: 'user-ada',
          username: 'ada.l',
          name: 'Ada L.',
          email: 'ada.l@example.com',
          authMode: 'local'
        }
      },
      { platform: PLATFORM, lookupUser: found(ADA) }
    );
    assert.equal(resolved.ok, true);
    assert.equal(resolved.user.email, 'ada.l@example.com');
    assert.equal(resolved.user.username, 'ada.l');
    assert.equal(resolved.user.name, 'Ada L.');
  });

  it('has no e-mail address for an external person without an account record', async () => {
    const resolved = await resolveJobPrincipal(
      { type: 'user', id: 'oidc-bob', authMode: 'oidc', groups: ['users'] },
      { origin: 'person', platform: PLATFORM, lookupUser: () => ({ found: false }) }
    );
    assert.equal(resolved.ok, true);
    assert.equal(resolved.principal.email, '');
    assert.equal(resolved.principal.username, 'oidc-bob');
  });
});
