// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { identityFormOf } from '../../../client/src/features/agents/components/AgentIdentitySection.jsx';

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

describe('identityFormOf', () => {
  const identity = { groups: ['robots'], ownUsageLimits: {} };

  it('shows readers by the user name the server sends, not by their id', () => {
    const form = identityFormOf({
      runsAs: 'agent',
      identity,
      chatAccess: {
        users: ['user_3f2a', 'user_9b1c'],
        readers: [
          { id: 'user_3f2a', label: 'jane.doe' },
          { id: 'user_9b1c', label: 'max@example.test' }
        ],
        groups: []
      }
    });
    expect(form.chatUsers).toBe('jane.doe, max@example.test');
  });

  it('falls back to the ids when the server sends no readers', () => {
    const form = identityFormOf({
      runsAs: 'agent',
      identity,
      chatAccess: { users: ['user_3f2a'], groups: [] }
    });
    expect(form.chatUsers).toBe('user_3f2a');
  });
});
