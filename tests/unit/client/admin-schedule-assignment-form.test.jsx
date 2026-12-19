// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The admin form for tasks set up for users offers what the user's own editor
 * offers; these are the parts that differ: tools start from the app's
 * defaults, never the administrator's, and the administrator's connections are
 * not shown as the users'.
 */
import {
  adminToolOptions,
  issueText
} from '../../../client/src/features/admin/pages/AdminScheduleAssignmentEditPage';
import { retentionToTask } from '../../../client/src/features/tasks/components/TaskFormParts';
import { initialToolSelection } from '../../../client/src/features/tasks/utils/taskTools';

jest.mock('../../../client/src/api', () => ({ __esModule: true }));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildAssetUrl: path => path,
  buildPath: path => path,
  getBasePath: () => ''
}));
jest.mock('../../../client/src/api/adminApi', () => ({
  __esModule: true,
  makeAdminApiCall: jest.fn(),
  getAdminApiErrorMessage: jest.fn()
}));

const response = {
  items: [
    { id: 'jira_search', name: 'Search', integrationId: 'jira', toggleable: true },
    { id: 'jira_create', name: 'Create', integrationId: 'jira', toggleable: true }
  ],
  integrations: [
    {
      id: 'jira',
      name: 'Jira',
      toolIds: ['jira_search', 'jira_create'],
      connection: { mode: 'personal', status: 'not_connected' }
    }
  ],
  webSearch: { available: true, enabledByDefault: false, toolIds: [] },
  defaults: {
    source: 'user',
    enabledTools: ['jira_search', 'jira_create'],
    websearchEnabled: true
  },
  appDefaults: { enabledTools: ['jira_search'], websearchEnabled: false }
};

describe('adminToolOptions', () => {
  it('starts a new task from the app’s defaults, not the administrator’s own', () => {
    const options = adminToolOptions(response);
    expect(options.defaults).toEqual({
      source: 'app',
      enabledTools: ['jira_search'],
      websearchEnabled: false
    });
    expect(initialToolSelection(options, { kind: 'new' })).toEqual({
      enabledTools: ['jira_search'],
      websearchEnabled: false,
      legacy: false
    });
  });

  it('keeps a saved task’s own selection', () => {
    const options = adminToolOptions(response);
    expect(
      initialToolSelection(options, {
        kind: 'task',
        enabledTools: ['jira_create'],
        websearchEnabled: true
      })
    ).toMatchObject({ enabledTools: ['jira_create'], websearchEnabled: true });
  });

  it('does not show the administrator’s connections as the users’', () => {
    expect(adminToolOptions(response).integrations[0].connection).toBeNull();
  });
});

describe('issueText', () => {
  const t = (key, fallback) => fallback;
  it('words a scope the user may not search', () => {
    expect(issueText(t, { code: 'INTEGRATION_SCOPE_NOT_ALLOWED', message: 'x' })).toBe(
      'They cannot search where the task searches'
    );
    expect(issueText(t, { code: 'OTHER', message: 'From the server' })).toBe('From the server');
  });
});

describe('retentionToTask', () => {
  it('sends empty fields as null and numbers as numbers', () => {
    expect(retentionToTask({ maxRuns: '', maxAgeDays: '30' })).toEqual({
      maxRuns: null,
      maxAgeDays: 30
    });
    expect(retentionToTask(undefined)).toEqual({ maxRuns: null, maxAgeDays: null });
  });
});
