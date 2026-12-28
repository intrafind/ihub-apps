// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { groupsGrantingWorkflow } from '../../../client/src/features/admin/utils/workflowVisibility';
import { workflowSaveErrorMessage } from '../../../client/src/features/workflows/editor/workflowSaveError';

describe('a failed save', () => {
  it("a refused save shows the server's message for the step", () => {
    const err = {
      message: 'Request failed with status code 400',
      response: {
        data: {
          detail: 'Invalid workflow definition',
          errors: [{ pointer: '/nodes/1/config/options', message: 'Step "Approve" needs …' }]
        }
      }
    };
    expect(workflowSaveErrorMessage(err)).toBe('Step "Approve" needs …');
    expect(workflowSaveErrorMessage({ response: { data: { detail: 'Nope' } } })).toBe('Nope');
    expect(workflowSaveErrorMessage(new Error('offline'))).toBe('offline');
  });
});

describe('who can run a workflow (AX-B10)', () => {
  const groups = {
    users: { permissions: { workflows: ['Summarise'] } },
    analysts: { permissions: { workflows: ['*'] } },
    authors: { permissions: { workflows: ['other'] } },
    admins: { adminAccess: true, permissions: {} }
  };

  it('lists the groups whose workflow grants name it or grant all', () => {
    expect(groupsGrantingWorkflow('summarise', groups)).toEqual(['analysts', 'users']);
  });

  it('is empty when no group grants it (admins only)', () => {
    expect(groupsGrantingWorkflow('summarise', { authors: groups.authors })).toEqual([]);
    expect(groupsGrantingWorkflow('summarise', null)).toEqual([]);
  });
});
