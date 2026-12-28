// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  groupProjectOptions,
  projectNameFor
} from '../../../client/src/features/workflows/utils/projectOptions';

describe('the project picker of the run dialog', () => {
  it('groups the projects of the run dialog like the project list', () => {
    const groups = groupProjectOptions([
      { id: 'a', name: { en: 'Zeta' }, ownership: 'admin' },
      { id: 'prj_2', name: 'Beta', ownership: 'user', permissions: { isOwner: true } },
      { id: 'prj_1', name: 'Alpha', ownership: 'user', permissions: { isOwner: true } },
      { id: 'prj_3', name: 'Shared', ownership: 'user', permissions: { isOwner: false } }
    ]);
    expect(groups.map(group => group.group)).toEqual(['mine', 'shared', 'apps']);
    expect(groups[0].options.map(option => option.name)).toEqual(['Alpha', 'Beta']);
    expect(projectNameFor('a', [{ id: 'a', name: { en: 'Zeta' } }])).toBe('Zeta');
    expect(projectNameFor('gone', [])).toBe('gone');
  });
});
