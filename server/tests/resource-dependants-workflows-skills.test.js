// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What names a workflow or a skill, so the delete dialog can say what loses
 * its reference (AX-B13): apps that offer it, agents that use it, groups
 * that grant it by id (a `*` grant is no reference), and for a workflow its
 * own schedules and webhooks.
 */
import { findSkillDependants, findWorkflowDependants } from '../utils/resourceDependants.js';

const groupsConfig = {
  groups: {
    users: { id: 'users', name: 'Users', permissions: { workflows: ['*'], skills: ['*'] } },
    legal: {
      id: 'legal',
      name: 'Legal',
      permissions: { workflows: ['Contract-Review'], skills: ['pdf-forms'] }
    },
    sales: { id: 'sales', name: 'Sales', permissions: { workflows: ['other'] } }
  }
};

describe('findWorkflowDependants', () => {
  const apps = [
    { id: 'chat', name: { en: 'Chat' }, workflows: ['contract-review', 'other'] },
    { id: 'translator', name: { en: 'Translator' }, workflows: ['other'] },
    { id: 'plain', name: { en: 'Plain' } }
  ];
  const agents = [
    {
      id: 'reviewer',
      name: { en: 'Reviewer' },
      workflow: { ref: 'external', workflowId: 'contract-review' }
    },
    {
      id: 'embedded',
      name: { en: 'Embedded' },
      workflow: { ref: 'embedded', workflowId: 'contract-review' }
    }
  ];

  test('lists apps, agents, groups and triggers, ignoring case and wildcards', () => {
    const workflow = {
      id: 'contract-review',
      triggers: [
        { id: 'monday', type: 'schedule', cron: '0 9 * * 1' },
        { id: 'hook', type: 'webhook', path: 'x', secret: 'not-listed-0123456789' }
      ]
    };
    expect(
      findWorkflowDependants('contract-review', { apps, agents, groupsConfig, workflow })
    ).toEqual({
      apps: [{ id: 'chat', name: { en: 'Chat' } }],
      agents: [{ id: 'reviewer', name: { en: 'Reviewer' } }],
      groups: [{ id: 'legal', name: 'Legal' }],
      triggers: [
        { id: 'monday', type: 'schedule' },
        { id: 'hook', type: 'webhook' }
      ]
    });
  });

  test('answers empty lists when nothing names it', () => {
    expect(findWorkflowDependants('unused', { apps, agents, groupsConfig: null })).toEqual({
      apps: [],
      agents: [],
      groups: [],
      triggers: []
    });
  });
});

describe('findSkillDependants', () => {
  test('lists apps, agents and groups that name the skill', () => {
    const apps = [
      { id: 'forms', name: { en: 'Forms' }, skills: ['PDF-Forms'] },
      { id: 'chat', name: { en: 'Chat' }, skills: ['other'] }
    ];
    const agents = [{ id: 'clerk', name: { en: 'Clerk' }, skills: ['pdf-forms'] }];
    expect(findSkillDependants('pdf-forms', { apps, agents, groupsConfig })).toEqual({
      apps: [{ id: 'forms', name: { en: 'Forms' } }],
      agents: [{ id: 'clerk', name: { en: 'Clerk' } }],
      groups: [{ id: 'legal', name: 'Legal' }]
    });
  });

  test('works without lists', () => {
    expect(findSkillDependants('pdf-forms', {})).toEqual({ apps: [], agents: [], groups: [] });
  });
});
