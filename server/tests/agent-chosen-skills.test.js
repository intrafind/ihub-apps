// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The skills an agent names (`tools.skills`): stored like its projects, and
 * the only ones its chats may use. Without a choice an agent has no skills,
 * and with `skills: true` every skill the person may use.
 *
 * Run: node --test server/tests/agent-chosen-skills.test.js
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

const { default: configCache } = await import('../configCache.js');
const { agentContentSchema } = await import('../validators/agentDefinitionSchema.js');
const { assembleAgentApp } = await import('../services/run/assemble/fromAgent.js');
const { getAssignedSkillIds, listSkillsForPrompt } = await import('../services/skillAccess.js');
const { consentScopeHash } = await import('../services/agents/consent.js');

const OWNER = { id: 'ada', groups: ['users'], permissions: { skills: new Set(['*']) } };
const content = extra => agentContentSchema.parse({ name: 'Writer', goal: 'Write', ...extra });
const links = ids => ({ tools: { skills: ids.map(id => ({ id })) } });

/** The app of an agent whose owner may use the skills `granted`. */
function appOf(extra, granted = ['alpha', 'beta', 'everywhere']) {
  const agent = { id: `agt_${'a'.repeat(32)}`, ownerId: OWNER.id, content: content(extra) };
  return assembleAgentApp(agent, {
    owner: OWNER,
    catalog: {
      models: [],
      installations: [],
      features: { skills: true },
      webSearch: {},
      skills: { owner: granted, runner: granted }
    }
  }).app;
}

const original = {};
const stubs = {
  getFeatures: () => ({ skills: true }),
  getPlatform: () => ({ defaultLanguage: 'en' }),
  getSkills: () => ({
    data: [
      { name: 'alpha', description: 'A' },
      { name: 'beta', description: 'B' },
      { name: 'everywhere', description: 'E', availableInAllApps: true }
    ]
  })
};

before(() => {
  for (const [key, fn] of Object.entries(stubs)) {
    original[key] = configCache[key];
    configCache[key] = fn;
  }
});
after(() => Object.assign(configCache, original));

describe('the stored choice', () => {
  test('keeps global, own and server skills, each once', () => {
    const ids = ['alpha', 'usk_1a2b', 'billing:deploy'];
    assert.deepEqual(
      content(links(ids)).tools.skills,
      ids.map(id => ({ id }))
    );
    assert.equal('skills' in content(links([])).tools, false);
    assert.throws(() => content(links(['alpha', 'alpha'])));
    assert.throws(() => content(links(['../alpha'])));
    assert.throws(() => content(links(Array.from({ length: 21 }, (_, i) => `s${i}`))));
  });

  test('is part of what the consent to act without asking covers', () => {
    const hash = extra => consentScopeHash({ content: content(extra) });
    assert.notEqual(hash(links(['alpha'])), hash(links(['beta'])));
    assert.equal(hash(links(['alpha', 'beta'])), hash(links(['beta', 'alpha'])));
  });
});

describe('the chat of an agent', () => {
  test('has only the chosen skills, not the ones available in all apps', async () => {
    const app = appOf(links(['alpha']));
    assert.deepEqual(getAssignedSkillIds(app), ['alpha']);
    const listed = await listSkillsForPrompt({ app, user: OWNER });
    assert.deepEqual(
      listed.map(skill => skill.name),
      ['alpha']
    );
  });

  test('has no skill the owner may not use', () => {
    assert.deepEqual(getAssignedSkillIds(appOf(links(['alpha']), ['beta'])), []);
  });

  test('has no skills without a choice, and all of them with the switch', () => {
    assert.equal(appOf({}).skillSettings?.enabled === true, false);
    const all = appOf({ ...links(['alpha']), skills: true });
    assert.equal(all.skillSettings.selected, undefined);
    assert.deepEqual(getAssignedSkillIds(all), ['alpha', 'beta', 'everywhere']);
  });
});

describe('the delegation level of an agent (#4665)', () => {
  test('is Normal for an agent that sets none, although an app that sets none is Off', () => {
    assert.equal(appOf({}).delegation, 'normal');
  });

  test('is the level the agent sets', () => {
    for (const delegation of ['off', 'normal', 'extensive']) {
      assert.equal(appOf({ delegation }).delegation, delegation);
    }
  });
});
