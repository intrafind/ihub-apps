// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Who may use, publish and run agents: the permission-by-flag matrix of
 * `services/agents/agentAccess.js`, how `utils/authorization.js` resolves the
 * two group permissions, and the refusal of the run service.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  agentRunRefusal,
  canHoldAgents,
  isAgentsEnabled,
  mayPublishAgents,
  mayUseAgents
} from '../services/agents/agentAccess.js';
import { getPermissionsForUser, resolveGroupInheritance } from '../utils/authorization.js';
import { refusalOfAgentRun } from '../services/run/RunService.js';
import { createRunContext } from '../services/run/RunContext.js';
import { groupConfigSchema } from '../validators/groupConfigSchema.js';

const ON = { agents: true };
const OFF = { agents: false };

const person = (permissions = {}) => ({
  id: 'u1',
  name: 'User One',
  groups: ['users'],
  authMode: 'local',
  permissions: { agents: true, publishAgents: false, scheduledTasks: false, ...permissions }
});

describe('agent access: the feature flag', () => {
  it('is off unless switched on', () => {
    assert.equal(isAgentsEnabled({}), false);
    assert.equal(isAgentsEnabled(ON), true);
  });
});

describe('agent access: the permission-by-flag matrix', () => {
  const cases = [
    { flag: OFF, agents: false, publish: false, use: false, pub: false },
    { flag: OFF, agents: true, publish: true, use: false, pub: false },
    { flag: ON, agents: false, publish: false, use: false, pub: false },
    { flag: ON, agents: true, publish: false, use: true, pub: false },
    { flag: ON, agents: false, publish: true, use: false, pub: true },
    { flag: ON, agents: true, publish: true, use: true, pub: true }
  ];
  for (const c of cases) {
    it(`flag ${c.flag.agents ? 'on' : 'off'}, agents ${c.agents}, publishAgents ${c.publish}`, () => {
      const user = person({ agents: c.agents, publishAgents: c.publish });
      assert.equal(mayUseAgents(user, c.flag), c.use);
      assert.equal(mayPublishAgents(user, c.flag), c.pub);
    });
  }

  it('never opens agents to anonymous callers, machine clients or delegated apps', () => {
    const all = { agents: true, publishAgents: true };
    const principals = [
      undefined,
      { id: 'anonymous', groups: ['anonymous'], permissions: all },
      { ...person(all), isOAuthClient: true },
      { ...person(all), isAgent: true },
      { ...person(all), authMode: 'oauth_authorization_code' }
    ];
    for (const principal of principals) {
      assert.equal(canHoldAgents(principal), false);
      assert.equal(mayUseAgents(principal, ON), false);
      assert.equal(mayPublishAgents(principal, ON), false);
    }
  });

  it('lets a personal API key act as its user', () => {
    const user = { ...person(), authMode: 'oauth_personal_key' };
    assert.equal(mayUseAgents(user, ON), true);
  });
});

describe('agent access: a run of an agent', () => {
  it('needs the permission to use agents', () => {
    assert.equal(agentRunRefusal(person(), { featureConfig: ON }), null);
    assert.equal(
      agentRunRefusal(person({ agents: false }), { featureConfig: ON }).code,
      'AGENTS_NOT_ALLOWED'
    );
    assert.equal(agentRunRefusal(person(), { featureConfig: OFF }).code, 'AGENTS_NOT_ALLOWED');
  });

  it('needs the permission for unattended work when nobody is present', () => {
    assert.equal(
      agentRunRefusal(person(), { unattended: true, featureConfig: ON }).code,
      'AGENT_UNATTENDED_NOT_ALLOWED'
    );
    assert.equal(
      agentRunRefusal(person({ scheduledTasks: true }), { unattended: true, featureConfig: ON }),
      null
    );
  });

  it('is not asked for a run that belongs to no agent', () => {
    const context = createRunContext({
      principal: person({ agents: false }),
      principalType: 'user',
      origin: 'person'
    });
    assert.equal(refusalOfAgentRun(context), null);
  });

  it('refuses the run of an agent for a principal without the permission', () => {
    const context = createRunContext({
      principal: person({ agents: false }),
      principalType: 'user',
      origin: 'person',
      agentId: 'agt_0123456789abcdef0123456789abcdef'
    });
    assert.equal(refusalOfAgentRun(context)?.code, 'AGENTS_NOT_ALLOWED');
  });

  it('lets a personal API key run an agent while its person is there', () => {
    const principal = { ...person(), authMode: 'oauth_personal_key' };
    const agentId = 'agt_0123456789abcdef0123456789abcdef';
    const present = createRunContext({
      principal,
      principalType: 'client',
      origin: 'person',
      agentId
    });
    assert.equal(present.unattended, true);
    assert.equal(refusalOfAgentRun(present, { featureConfig: ON }), null);
    const scheduled = createRunContext({
      principal,
      principalType: 'client',
      origin: 'schedule',
      agentId
    });
    assert.equal(
      refusalOfAgentRun(scheduled, { featureConfig: ON })?.code,
      'AGENT_UNATTENDED_NOT_ALLOWED'
    );
  });
});

describe('agent permissions: groups', () => {
  const groups = {
    groups: {
      anonymous: { id: 'anonymous', permissions: { apps: [] } },
      authenticated: {
        id: 'authenticated',
        inherits: ['anonymous'],
        permissions: { apps: [], agents: true }
      },
      admins: {
        id: 'admins',
        inherits: ['authenticated'],
        permissions: { apps: [], adminAccess: true }
      },
      pilots: { id: 'pilots', inherits: ['authenticated'], permissions: { apps: [] } },
      publishers: { id: 'publishers', permissions: { apps: [], publishAgents: true } }
    }
  };

  it('inherits both permissions', () => {
    const resolved = resolveGroupInheritance(structuredClone(groups)).groups;
    assert.equal(resolved.pilots.permissions.agents, true);
    assert.equal(resolved.pilots.permissions.publishAgents, false);
    assert.equal(resolved.anonymous.permissions.agents, undefined);
  });

  it('lets admin access imply publishing', () => {
    const legacy = { groups: {} };
    for (const [id, group] of Object.entries(
      resolveGroupInheritance(structuredClone(groups)).groups
    )) {
      legacy.groups[id] = { ...group.permissions };
    }
    assert.equal(getPermissionsForUser(['admins'], legacy).publishAgents, true);
    assert.equal(getPermissionsForUser(['pilots'], legacy).publishAgents, false);
    assert.equal(getPermissionsForUser(['pilots'], legacy).agents, true);
    assert.equal(getPermissionsForUser(['publishers'], legacy).publishAgents, true);
    assert.equal(getPermissionsForUser(['anonymous'], legacy).agents, false);
  });

  it('keeps both keys through the group schema, false when missing', () => {
    const parsed = groupConfigSchema.parse({ id: 'g', name: 'G', permissions: { agents: true } });
    assert.equal(parsed.permissions.agents, true);
    assert.equal(parsed.permissions.publishAgents, false);
  });

  it('inherits agentSharing, never implies it from admin access, and keeps it in the schema', () => {
    const withSharing = structuredClone(groups);
    withSharing.groups.sharers = {
      id: 'sharers',
      inherits: ['authenticated'],
      permissions: { apps: [], agentSharing: true }
    };
    withSharing.groups.teamLeads = { id: 'teamLeads', inherits: ['sharers'], permissions: {} };
    const resolved = resolveGroupInheritance(withSharing).groups;
    assert.equal(resolved.teamLeads.permissions.agentSharing, true);
    assert.equal(resolved.pilots.permissions.agentSharing, false);
    const legacy = { groups: {} };
    for (const [id, group] of Object.entries(resolved))
      legacy.groups[id] = { ...group.permissions };
    assert.equal(getPermissionsForUser(['sharers'], legacy).agentSharing, true);
    assert.equal(getPermissionsForUser(['admins'], legacy).agentSharing, false);
    const parsed = groupConfigSchema.parse({ id: 'g', name: 'G', permissions: {} });
    assert.equal(parsed.permissions.agentSharing, false);
  });
});
