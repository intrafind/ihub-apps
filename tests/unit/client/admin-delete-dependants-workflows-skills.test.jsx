// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The delete dialogs of workflows and skills list what names the item,
 * built from `…/_dependants` (AX-B13).
 */
const {
  skillDeleteConsequences,
  workflowDeleteConsequences
} = require('../../../client/src/features/admin/utils/deleteDependants');

/** `t` with the fallback (string or `defaultValue`) and `{{name}}` filled in. */
const t = (key, fallbackOrOptions, maybeOptions) => {
  const options = typeof fallbackOrOptions === 'object' ? fallbackOrOptions : maybeOptions || {};
  const text = typeof fallbackOrOptions === 'string' ? fallbackOrOptions : options.defaultValue;
  if (typeof text !== 'string') return key;
  return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options[name] ?? ''));
};

describe('workflowDeleteConsequences', () => {
  test('lists apps, agents, groups and the triggers that stop', () => {
    expect(
      workflowDeleteConsequences(
        {
          apps: [{ id: 'chat', name: { en: 'Chat', de: 'Chat DE' } }],
          agents: [{ id: 'reviewer', name: 'Reviewer' }],
          groups: [{ id: 'legal', name: 'Legal' }],
          triggers: [
            { id: 'a', type: 'schedule' },
            { id: 'b', type: 'webhook' }
          ]
        },
        { t, language: 'en' }
      )
    ).toEqual([
      'Apps that offer it (their users lose it): Chat',
      'Agents that run it (they stop working): Reviewer',
      'Groups that grant it by name: Legal',
      'Its 2 schedules and webhooks stop.'
    ]);
  });

  test('nothing names it: no bullets; a failed check says so', () => {
    expect(
      workflowDeleteConsequences({ apps: [], agents: [], groups: [], triggers: [] }, { t })
    ).toEqual([]);
    expect(workflowDeleteConsequences(null, { t })).toEqual([
      'Could not check what uses it. Apps, agents or groups may still name it.'
    ]);
  });
});

describe('skillDeleteConsequences', () => {
  test('lists apps, agents and groups', () => {
    expect(
      skillDeleteConsequences(
        {
          apps: [{ id: 'forms', name: { en: 'Forms' } }],
          agents: [],
          groups: [{ id: 'legal', name: 'Legal' }]
        },
        { t, language: 'en' }
      )
    ).toEqual([
      'Apps that offer it (they answer without it): Forms',
      'Groups that grant it by name: Legal'
    ]);
  });
});
