/**
 * Which skills the `/` picker (the command menu) offers, and where. Global skills stay narrowed
 * to the app's `skills` list; personal skills (the user's own and those shared
 * with them) are offered in every app unless it sets
 * `skillSettings.allowPersonal: false`, in their own groups after the global
 * skills. Selecting one hands the entry to the chat input, which inserts
 * `/<name> ` (see chat-input-slash-picker.test.jsx).
 */
import { renderHook, waitFor } from '@testing-library/react';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, options) => (typeof options === 'string' ? options : (options?.defaultValue ?? key)),
    i18n: { language: 'en' }
  })
}));

jest.mock('../../../client/src/api', () => ({
  fetchPrompts: jest.fn(() => Promise.resolve([]))
}));

jest.mock('../../../client/src/api/endpoints/skills', () => ({
  fetchSkills: jest.fn()
}));

jest.mock('../../../client/src/features/prompts/hooks/usePromptPreferences', () => () => ({
  favorites: [],
  recents: [],
  recordUsage: jest.fn()
}));

import { fetchPrompts } from '../../../client/src/api';
import { fetchSkills } from '../../../client/src/api/endpoints/skills';
import usePromptSearchItems from '../../../client/src/features/prompts/hooks/usePromptSearchItems';
import {
  PICKER_SKILL_GROUPS,
  pickerSkillToken,
  selectPickerSkills
} from '../../../client/src/features/skills/utils/skillPicker';

const PICKER_LIST = [
  { id: 'brand-voice', name: 'brand-voice', description: 'Global, assigned', scope: 'global' },
  {
    id: 'legal-review',
    name: 'legal-review',
    description: 'Global, not assigned',
    scope: 'global'
  },
  // A server that predates personal skills sends no scope and no id.
  { name: 'old-style', description: 'Global without scope' },
  {
    id: 'usk_mine1',
    name: 'weekly-report',
    description: 'Mine',
    scope: 'mine',
    owner: { name: 'Me' }
  },
  {
    id: 'usk_shared1',
    name: 'team-notes',
    description: 'Shared',
    scope: 'shared',
    owner: { name: 'Jane' }
  }
];

describe('selectPickerSkills', () => {
  test('global skills need the app to list them; personal ones do not', () => {
    const result = selectPickerSkills(PICKER_LIST, { appSkills: ['brand-voice', 'old-style'] });
    expect(result.map(skill => [skill.id, skill.scope, skill.group])).toEqual([
      ['brand-voice', 'global', 'skill'],
      ['old-style', 'global', 'skill'],
      ['usk_mine1', 'mine', 'skillMine'],
      ['usk_shared1', 'shared', 'skillShared']
    ]);
  });

  test('a skill available in all apps is offered without the app listing it', () => {
    const picked = selectPickerSkills(
      [
        { name: 'house-style', scope: 'global', availableInAllApps: true },
        { name: 'other', scope: 'global', availableInAllApps: false }
      ],
      { appSkills: [] }
    );
    expect(picked.map(item => item.name)).toEqual(['house-style']);
  });

  test('"*" offers every global skill', () => {
    const result = selectPickerSkills(PICKER_LIST, { appSkills: ['*'], allowPersonal: false });
    expect(result.map(skill => skill.id)).toEqual(['brand-voice', 'legal-review', 'old-style']);
  });

  test('an app without skills still offers personal skills', () => {
    const result = selectPickerSkills(PICKER_LIST, { appSkills: [] });
    expect(result.map(skill => skill.id)).toEqual(['usk_mine1', 'usk_shared1']);
    expect(selectPickerSkills(PICKER_LIST).map(skill => skill.id)).toEqual([
      'usk_mine1',
      'usk_shared1'
    ]);
  });

  test('allowPersonal: false leaves only the assigned global skills', () => {
    const result = selectPickerSkills(PICKER_LIST, {
      appSkills: ['brand-voice'],
      allowPersonal: false
    });
    expect(result.map(skill => skill.id)).toEqual(['brand-voice']);
  });

  test('a personal skill whose name matches an app skill is still a personal skill', () => {
    const result = selectPickerSkills(
      [{ id: 'usk_x', name: 'brand-voice', scope: 'mine', description: '' }],
      { appSkills: ['brand-voice'], allowPersonal: false }
    );
    expect(result).toEqual([]);
  });

  test('entries are ready for the search list', () => {
    const [skill] = selectPickerSkills([{ name: 'old-style' }], { appSkills: ['old-style'] });
    expect(skill).toMatchObject({
      _type: 'skill',
      id: 'old-style',
      scope: 'global',
      group: PICKER_SKILL_GROUPS.global,
      description: '',
      ownerName: ''
    });
    const [shared] = selectPickerSkills([PICKER_LIST[4]]);
    expect(shared.ownerName).toBe('Jane');
  });

  test('tolerates a missing or malformed list', () => {
    expect(selectPickerSkills(undefined)).toEqual([]);
    expect(selectPickerSkills([null, {}, { description: 'no name' }])).toEqual([]);
  });
});

describe('the skill groups of the picker (usePromptSearchItems)', () => {
  beforeEach(() => {
    fetchSkills.mockReset();
    fetchSkills.mockResolvedValue(PICKER_LIST);
    fetchPrompts.mockClear();
  });

  /** The skills the picker offers, in order, with their group. */
  async function skillsShown(options) {
    const { result } = renderHook(() => usePromptSearchItems({ isOpen: true, ...options }));
    await waitFor(() => expect(fetchPrompts).toHaveBeenCalled());
    await waitFor(() => expect(result.current.searchItems.length).toBeGreaterThan(0));
    return result.current.searchItems.map(item => [item.name, item.group]);
  }

  test('global skills of the app first, then my skills, then shared skills', async () => {
    expect(await skillsShown({ appSkills: ['brand-voice'] })).toEqual([
      ['brand-voice', PICKER_SKILL_GROUPS.global],
      ['weekly-report', PICKER_SKILL_GROUPS.mine],
      ['team-notes', PICKER_SKILL_GROUPS.shared]
    ]);
  });

  test('an app that turns personal skills off shows only its own skills', async () => {
    expect(await skillsShown({ appSkills: ['brand-voice'], allowPersonalSkills: false })).toEqual([
      ['brand-voice', PICKER_SKILL_GROUPS.global]
    ]);
  });

  test('without skills enabled nothing is fetched and no skill is offered', async () => {
    const { result } = renderHook(() =>
      usePromptSearchItems({ isOpen: true, appSkills: ['brand-voice'], skillsEnabled: false })
    );
    await waitFor(() => expect(fetchPrompts).toHaveBeenCalled());
    expect(fetchSkills).not.toHaveBeenCalled();
    expect(result.current.searchItems).toHaveLength(0);
  });

  test('a personal skill keeps its name and id for the chat input', async () => {
    const { result } = renderHook(() => usePromptSearchItems({ isOpen: true, appSkills: [] }));
    await waitFor(() =>
      expect(result.current.searchItems).toContainEqual(
        expect.objectContaining({ _type: 'skill', id: 'usk_mine1', name: 'weekly-report' })
      )
    );
  });
});

describe('skills of connected MCP servers in the picker', () => {
  const SERVER_SKILL = {
    id: 'billing:deploy',
    name: 'deploy',
    displayName: 'deploy',
    description: 'Deploy safely',
    scope: 'server',
    server: { id: 'billing', name: 'Billing' }
  };

  test('are offered as the server listed them for the app, in their own group', () => {
    const [skill] = selectPickerSkills([SERVER_SKILL], { appSkills: [], allowPersonal: false });
    expect(skill).toMatchObject({
      id: 'billing:deploy',
      scope: 'server',
      group: PICKER_SKILL_GROUPS.server,
      serverName: 'Billing'
    });
  });

  test('are written into the message by their id, other skills by their name', () => {
    const [server, mine] = selectPickerSkills(
      [SERVER_SKILL, { id: 'usk_1', name: 'weekly-report', scope: 'mine' }],
      {}
    );
    expect(pickerSkillToken(server)).toBe('billing:deploy');
    expect(pickerSkillToken(mine)).toBe('weekly-report');
  });

  test('come from the list of the open app, under the server group', async () => {
    fetchSkills.mockReset();
    fetchSkills.mockResolvedValue([SERVER_SKILL]);
    const { result } = renderHook(() =>
      usePromptSearchItems({ isOpen: true, appId: 'ops', appSkills: [] })
    );
    await waitFor(() => expect(result.current.searchItems).toHaveLength(1));
    expect(fetchSkills).toHaveBeenCalledWith(undefined, { skipCache: true, appId: 'ops' });
    expect(result.current.searchItems[0].group).toBe(PICKER_SKILL_GROUPS.server);
  });
});
