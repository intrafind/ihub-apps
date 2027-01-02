// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a sub-agent may call (`assemble/fromBrief.js` `isChildTool`): only
 * tools its parent may call, the ones of connected systems included, and a
 * tool that may change something only where a person can be asked. Never
 * `delegate`, and nothing that changes the chat itself. A seeded property test
 * over 200 random tool lists and parent grants, and one named test per kind.
 *
 * Run: node --test server/tests/delegation/childGrant.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { isChildTool, CHILD_DENIED_TOOL_IDS } from '../../services/run/assemble/fromBrief.js';
import { isTrustedReadOnly, resolveSideEffect } from '../../utils/toolApproval.js';

const noInstallation = () => null;

/** A small seeded random generator (mulberry32). */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KINDS = [
  id => ({ id, sideEffect: 'read' }),
  id => ({ id, sideEffect: 'write' }),
  id => ({ id, sideEffect: 'unknown' }),
  id => ({ id }),
  id => ({ id, _mcp: { serverId: 's', annotations: { readOnlyHint: true } } }),
  id => ({ id, sideEffect: 'read', passthrough: true }),
  id => ({ id, sideEffect: 'read', requiresUserInput: true }),
  id => ({ id, isInternalTool: true }),
  id => ({ id, _mcp: { serverId: 's' } }),
  id => ({ id, _integration: { instanceId: 'crm', definition: 'x/crm' }, sideEffect: 'write' })
];

describe('the tools of a sub-agent', () => {
  it('are always a subset of the parent grant, and only read where nobody can be asked (200 seeded cases)', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const next = random(seed);
      const tools = Array.from({ length: 1 + Math.floor(next() * 12) }, (_, i) =>
        KINDS[Math.floor(next() * KINDS.length)](`t${i}`)
      );
      if (next() < 0.3) tools.push({ id: 'delegate', sideEffect: 'read', _shipped: true });
      if (next() < 0.3) tools.push({ id: 'ask_user', sideEffect: 'read' });
      const grant = new Set(tools.filter(() => next() < 0.6).map(tool => tool.id));
      // A forged grant entry the parent never offered changes nothing.
      grant.add('forged');
      const child = tools.filter(tool => isChildTool(tool, grant, noInstallation));
      for (const tool of child) {
        assert.ok(grant.has(tool.id), `seed ${seed}: ${tool.id} is in the parent grant`);
        assert.equal(resolveSideEffect(tool).sideEffect, 'read', `seed ${seed}: ${tool.id} reads`);
        assert.ok(
          isTrustedReadOnly(tool) || tool._mcp || tool._integration,
          `seed ${seed}: ${tool.id} is a declared read or belongs to a connected system`
        );
        assert.ok(!CHILD_DENIED_TOOL_IDS.includes(tool.id), `seed ${seed}: ${tool.id} is allowed`);
      }
    }
  });

  const all = new Set([
    'read',
    'write',
    'mcp',
    'mcp_write',
    'mcp_unknown',
    'crm_write',
    'schedule_task',
    'finish_run',
    'plan_set',
    'create_pdf',
    'none',
    'delegate',
    'ask_user',
    'workflow',
    'braveSearch',
    'read_url',
    'activate_skill',
    'read_skill_resource'
  ]);
  const named = [
    ['a declared read the parent has', { id: 'read', sideEffect: 'read' }, true],
    ['a read the parent lacks', { id: 'elsewhere', sideEffect: 'read' }, false],
    ['a write', { id: 'write', sideEffect: 'write' }, false],
    [
      'a read only an MCP annotation claims',
      { id: 'mcp', _mcp: { annotations: { readOnlyHint: true } } },
      true
    ],
    ['a tool that declares nothing', { id: 'none' }, false],
    ['the end of the run', { id: 'finish_run', sideEffect: 'read', _shipped: true }, false],
    ['the plan of the run', { id: 'plan_set', sideEffect: 'read', _shipped: true }, false],
    ['a tool of iHub that creates a file', { id: 'create_pdf', isInternalTool: true }, false],
    ['a web search engine', { id: 'braveSearch', sideEffect: 'read', dataFlow: 'external' }, true],
    ['the page reader', { id: 'read_url', sideEffect: 'read', dataFlow: 'external' }, true],
    ['the skill tools', { id: 'activate_skill', sideEffect: 'read', isInternalTool: true }, true],
    [
      'a skill file read',
      { id: 'read_skill_resource', sideEffect: 'read', isInternalTool: true },
      true
    ],
    ['delegate', { id: 'delegate', sideEffect: 'read', _shipped: true }, false],
    ['a question to the person', { id: 'ask_user', sideEffect: 'read' }, false],
    [
      'a workflow handed to the chat',
      { id: 'workflow', sideEffect: 'read', passthrough: true },
      false
    ]
  ];
  for (const [name, tool, offered] of named) {
    it(`${offered ? 'include' : 'leave out'} ${name}`, () => {
      assert.equal(isChildTool(tool, all, noInstallation), offered);
    });
  }

  const asked = [
    [
      'an MCP tool that writes',
      { id: 'mcp_write', _mcp: { annotations: { readOnlyHint: false } } }
    ],
    ['an MCP tool that declares nothing', { id: 'mcp_unknown', _mcp: {} }],
    [
      'a write of an integration',
      {
        id: 'crm_write',
        sideEffect: 'write',
        _integration: { instanceId: 'crm', definition: 'x/crm' }
      }
    ]
  ];
  for (const [name, tool] of asked) {
    it(`include ${name} only where a person can be asked`, () => {
      assert.equal(isChildTool(tool, all, noInstallation), false);
      assert.equal(isChildTool(tool, all, noInstallation, { canAsk: true }), true);
      assert.equal(isChildTool(tool, new Set(), noInstallation, { canAsk: true }), false);
    });
  }

  it('leave out the scheduled tasks of iHub, also where a person can be asked', () => {
    const tool = {
      id: 'schedule_task',
      sideEffect: 'write',
      _integration: { instanceId: 'ihub', definition: 'com.intrafind/ihub' }
    };
    assert.equal(isChildTool(tool, all, noInstallation, { canAsk: true }), false);
  });

  it('include ask_user only for a child whose questions go to its parent chat', () => {
    const askUser = { id: 'ask_user', sideEffect: 'read' };
    assert.equal(isChildTool(askUser, all, noInstallation, { canAsk: true }), true);
    assert.equal(isChildTool(askUser, new Set(['read']), noInstallation, { canAsk: true }), false);
    // Asking is not a way past the other rules.
    for (const id of ['delegate', 'write', 'workflow']) {
      const tool = named.find(([, entry]) => entry.id === id)[1];
      assert.equal(isChildTool(tool, all, noInstallation, { canAsk: true }), false, id);
    }
  });
});
