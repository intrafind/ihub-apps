// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import ToolRulesConfig, {
  patternsFromText,
  toolRulesFormFrom,
  toolRulesFormIssue,
  toolRulesFormProblem,
  toolRulesProblemMessage,
  toolRulesPatchFromForm
} from '../../../client/src/features/admin/components/ToolRulesConfig';
import { makeAdminApiCall, listCredentials } from '../../../client/src/api/adminApi';
import {
  SaveSectionsProvider,
  SaveSectionsBar
} from '../../../client/src/features/admin/components/SaveSections';

/**
 * Admin → Security → Tool approval → Rules and hooks (#3195): patterns per
 * decision, one per line; hooks; the "which rule matches" tester; a scoped
 * PATCH that leaves the approval defaults alone.
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => {
    const t = (key, fallback, values) => {
      if (typeof fallback !== 'string') return key;
      return fallback.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values?.[name] ?? ''));
    };
    return { t, i18n: { language: 'en' } };
  }
}));

jest.mock('../../../client/src/api/adminApi', () => ({
  makeAdminApiCall: jest.fn(),
  listCredentials: jest.fn(),
  getAdminApiErrorMessage: error => error?.message || 'error'
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => <span data-testid="icon" />
}));

const STORED = {
  rules: { deny: ['mcp:*:delete_*'], allow: ['integration:jira:search'] },
  hooks: [{ id: 'dlp', event: 'postTool', match: 'mcp:**', url: 'https://policy.example/post' }]
};

describe('tool rules helpers', () => {
  it('reads one pattern per line, trimmed, without empty lines', () => {
    expect(patternsFromText(' mcp:*:delete_*\n\n tool:read_url ')).toEqual([
      'mcp:*:delete_*',
      'tool:read_url'
    ]);
  });

  it('patches rules and hooks only, with emptied decisions as null', () => {
    const form = { ...toolRulesFormFrom(STORED), allow: '' };
    expect(toolRulesPatchFromForm(form)).toEqual({
      toolApproval: {
        rules: { deny: ['mcp:*:delete_*'], ask: null, allow: null },
        hooks: [
          { id: 'dlp', event: 'postTool', match: 'mcp:**', url: 'https://policy.example/post' }
        ]
      }
    });
    expect(toolRulesPatchFromForm(toolRulesFormFrom(null))).toEqual({
      toolApproval: { rules: null, hooks: null }
    });
  });

  it('names what is wrong', () => {
    expect(toolRulesFormProblem({ ...toolRulesFormFrom(null), deny: 'server:*' })).toMatch(
      /unknown namespace/
    );
    expect(
      toolRulesFormProblem({
        ...toolRulesFormFrom(null),
        hooks: [{ id: 'x', event: 'preTool', url: 'not a url' }]
      })
    ).toMatch(/http/);
  });

  it('says what is wrong in the words of the page, naming the field', () => {
    const t = (key, fallback, values) =>
      `${key}|${fallback.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values?.[name] ?? ''))}`;
    const rule = toolRulesFormIssue({ ...toolRulesFormFrom(null), ask: 'server:*' });
    expect(toolRulesProblemMessage(rule, t)).toBe(
      'admin.toolRules.problems.patternNamespace|admin.toolRules.ask|Always ask: "server:*" must start with one of mcp, a2a, integration, tool.'
    );
    const hook = toolRulesFormIssue({
      ...toolRulesFormFrom(null),
      hooks: [{ id: 'policy', event: 'preTool', url: 'http://policy.example/h' }]
    });
    expect(toolRulesProblemMessage(hook, t)).toMatch(
      /^admin\.toolRules\.problems\.hookUrlHttps\|admin\.toolRules\.problems\.hookNamed\|Hook "policy": the address must use https/
    );
    expect(toolRulesProblemMessage(null, t)).toBeNull();
  });
});

describe('ToolRulesConfig', () => {
  beforeEach(() => {
    listCredentials.mockResolvedValue([]);
    makeAdminApiCall.mockReset();
    makeAdminApiCall.mockImplementation(async (_url, { method } = {}) =>
      method === 'PATCH'
        ? { data: {} }
        : { data: { toolApproval: { defaults: { external: 'writes' }, ...STORED } } }
    );
  });

  it('tests a tool id against what the form holds', async () => {
    render(
      <MemoryRouter>
        <SaveSectionsProvider>
          <ToolRulesConfig />
        </SaveSectionsProvider>
      </MemoryRouter>
    );
    const tester = await screen.findByLabelText('Which rule matches this tool?');
    fireEvent.change(tester, { target: { value: 'mcp:files:delete_folder' } });
    // A refused call never reaches a hook, so none is listed.
    expect(screen.getByText(/Never run, by the pattern mcp:\*:delete_\*\./)).toBeInTheDocument();
    expect(screen.queryByText(/Hooks called/)).not.toBeInTheDocument();
    fireEvent.change(tester, { target: { value: 'mcp:files:list' } });
    expect(screen.getByText(/Hooks called: dlp\./)).toBeInTheDocument();
    fireEvent.change(tester, { target: { value: 'tool:read_url' } });
    expect(screen.getByText(/No rule matches/)).toBeInTheDocument();
  });

  it('saves through the page bar with a scoped PATCH', async () => {
    render(
      <MemoryRouter>
        <SaveSectionsProvider>
          <ToolRulesConfig />
          <SaveSectionsBar />
        </SaveSectionsProvider>
      </MemoryRouter>
    );
    fireEvent.change(await screen.findByLabelText('Always ask'), {
      target: { value: 'mcp:hr-server:*' }
    });
    const barButtons = within(screen.getByRole('region')).getAllByRole('button');
    fireEvent.click(barButtons[barButtons.length - 1]);
    await waitFor(() =>
      expect(makeAdminApiCall.mock.calls.some(([, o]) => o?.method === 'PATCH')).toBe(true)
    );
    const save = makeAdminApiCall.mock.calls.find(([, o]) => o?.method === 'PATCH');
    expect(save[1].body.toolApproval.rules).toEqual({
      deny: ['mcp:*:delete_*'],
      ask: ['mcp:hr-server:*'],
      allow: ['integration:jira:search']
    });
    expect(save[1].body.toolApproval.defaults).toBeUndefined();
  });

  it('adds and removes a hook', async () => {
    render(
      <MemoryRouter>
        <SaveSectionsProvider>
          <ToolRulesConfig />
        </SaveSectionsProvider>
      </MemoryRouter>
    );
    await screen.findByLabelText('Which rule matches this tool?');
    expect(screen.getAllByTestId('tool-hook')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /Add hook/ }));
    expect(screen.getAllByTestId('tool-hook')).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove hook' })[0]);
    expect(screen.getAllByTestId('tool-hook')).toHaveLength(1);
  });
});
