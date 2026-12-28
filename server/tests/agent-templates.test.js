// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Agents from the marketplace: what a template may hold, what a person gets
 * from it (texts in their language, systems bound to the installations they
 * may use), and that a template of a feature that is off is not offered.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RESOURCE_LOADERS } from '../resourceLoaders.js';
import { agentTemplateSchema } from '../validators/agentTemplateSchema.js';
import { agentContentSchema } from '../validators/agentDefinitionSchema.js';
import { validateCatalog } from '../validators/catalogSchema.js';
import { listAgentTemplates } from '../services/agents/agentTemplates.js';

const MAIL = 'com.intrafind/outlook-mail';

const template = (overrides = {}) => ({
  id: 'mail-assistant',
  icon: 'mail',
  name: { en: 'Mail assistant', de: 'Mailassistent' },
  description: { en: 'Sorts mail', de: 'Ordnet Mails' },
  goal: { en: 'Keep my inbox sorted' },
  instructions: { en: 'Read, then sort.', de: 'Lesen, dann ordnen.' },
  tools: {
    integrations: [
      { definition: MAIL, name: 'Outlook Mail', actions: ['list_messages', 'list_events'] }
    ]
  },
  ...overrides
});

const installation = (id, actions, definition = MAIL) => ({
  id,
  definition,
  actions: actions.map(name => ({ name }))
});

const list = (templates, { language = 'en', integrations = [], features = {} } = {}) =>
  listAgentTemplates(
    { user: { id: 'ada' }, language },
    { templates, features, integrationsOf: async () => integrations }
  );

describe('agent template schema', () => {
  it('accepts a template and fills the defaults', () => {
    const parsed = agentTemplateSchema.parse(template());
    assert.equal(parsed.mode, 'free');
    assert.equal(parsed.tools.webSearch, false);
  });

  for (const [what, overrides] of [
    ['a model', { model: 'gpt' }],
    ['a fixed procedure', { mode: 'fixed' }],
    ['a text without English', { goal: { de: 'Ziel' } }],
    [
      'an installation in place of a definition',
      {
        tools: { integrations: [{ id: 'outlook-mail', actions: ['list_messages'] }] }
      }
    ],
    [
      'the same integration twice, which an agent could not hold',
      {
        tools: {
          integrations: [
            { definition: MAIL, name: 'Mail', actions: ['list_messages'] },
            { definition: MAIL, name: 'Calendar', actions: ['list_events'] }
          ]
        }
      }
    ],
    ['an unknown tool', { tools: { shell: true } }],
    ['an ID that leaves the folder', { id: '../config/platform' }]
  ]) {
    it(`refuses ${what}`, () => {
      assert.equal(agentTemplateSchema.safeParse(template(overrides)).success, false);
    });
  }

  it('accepts every ID an integration definition may have', () => {
    const integrations = [{ definition: 'org.example', name: 'Example', actions: ['read'] }];
    assert.equal(
      agentTemplateSchema.safeParse(template({ tools: { integrations } })).success,
      true
    );
  });

  it('makes the loader skip a broken file, not keep it', () => {
    const { validateItem } = RESOURCE_LOADERS.agentTemplates;
    assert.throws(() => validateItem(template({ name: 42 }), 'agent-templates/broken.json'));
    assert.equal(validateItem(template(), 'agent-templates/fine.json').mode, 'free');
  });

  it('is a catalog type of its own', () => {
    const result = validateCatalog({
      items: [
        {
          type: 'agent',
          name: 'mail-assistant',
          source: { type: 'relative', path: 'agents/x.json' }
        }
      ]
    });
    assert.equal(result.success, true);
  });
});

describe('agent templates of a person', () => {
  it('answers the texts in the language, English where one is missing', async () => {
    const [item] = await list([template()], { language: 'de-AT' });
    assert.equal(item.name, 'Mailassistent');
    assert.equal(item.goal, 'Keep my inbox sorted');
  });

  it('binds the installation the person may use, with the actions it offers', async () => {
    const [item] = await list([template()], {
      integrations: [
        installation('other', ['list_messages'], 'org.example/other'),
        installation('mail-plain', ['list_messages', 'create_draft']),
        installation('mail-calendar', ['list_messages', 'list_events'])
      ]
    });
    assert.deepEqual(item.tools.integrations, [
      { id: 'mail-calendar', actions: ['list_messages', 'list_events'] }
    ]);
    assert.deepEqual(item.missingIntegrations, []);
    // What the form saves is an agent the API accepts.
    const { name, goal, description, instructions, mode, tools } = item;
    agentContentSchema.parse({ name, goal, description, instructions, mode, tools });
  });

  it('names a system the person cannot use', async () => {
    const [item] = await list([template()]);
    assert.deepEqual(item.tools.integrations, []);
    assert.deepEqual(item.missingIntegrations, ['Outlook Mail']);
  });

  it('leaves out a disabled or broken template, and planned mode while it is off', async () => {
    const planned = template({ id: 'planner', mode: 'planned' });
    const templates = [
      template({ id: 'off', enabled: false }),
      { id: 'broken', name: 'x' },
      planned
    ];
    assert.deepEqual(await list(templates, { features: { agentPlannedMode: false } }), []);
    const items = await list(templates, { features: { agents: true, agentPlannedMode: true } });
    assert.deepEqual(
      items.map(item => item.id),
      ['planner']
    );
  });
});
