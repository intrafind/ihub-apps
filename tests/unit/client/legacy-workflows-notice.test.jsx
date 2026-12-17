// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
/**
 * The legacy workflow notice of Admin → Workflows: shown only when workflows
 * use the old node types, and on request the list of them with their origin
 * and what points at them. The marketplace section of a workflow item: what
 * the workflow uses, before it is installed.
 */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mockFetchLegacy = jest.fn();
jest.mock('../../../client/src/api/adminApi', () => ({
  __esModule: true,
  fetchAdminLegacyWorkflows: (...args) => mockFetchLegacy(...args),
  getAdminApiErrorMessage: error => error.message
}));

const t = (key, fallback, options) => {
  const template = typeof fallback === 'string' ? fallback : key;
  const vars = (typeof fallback === 'object' ? fallback : options) || {};
  return template.replace(/\{\{(\w+)\}\}/g, (match, name) =>
    name in vars ? String(vars[name]) : match
  );
};
jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({ t, i18n: { language: 'en' } })
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) => <span data-testid="icon" data-name={name} />
}));

import LegacyWorkflowsNotice from '../../../client/src/features/admin/components/LegacyWorkflowsNotice';
import LegacyChip from '../../../client/src/features/workflows/components/LegacyChip';
import MarketplaceWorkflowUses from '../../../client/src/features/admin/components/marketplace/MarketplaceWorkflowUses';

const inventory = {
  totals: { steps: 1, legacy: 2, broken: 1 },
  items: [
    {
      file: 'knowledge-qa',
      id: 'knowledge-qa',
      name: { en: 'Knowledge Q&A' },
      format: 'legacy',
      origin: 'default',
      enabled: true,
      nodeTypes: ['end', 'prompt', 'start'],
      references: {
        schedules: 0,
        webhooks: 0,
        chatTool: true,
        apps: [
          { id: 'helpdesk', via: ['tool', 'mention'] },
          { id: 'research', via: ['listed'] }
        ]
      }
    },
    {
      file: 'team-digest',
      id: 'team-digest',
      name: { en: 'Team digest' },
      format: 'legacy',
      origin: 'custom',
      enabled: false,
      nodeTypes: ['start', 'tool'],
      references: { schedules: 2, webhooks: 0, chatTool: false, apps: [] }
    },
    {
      file: 'half-moved',
      id: 'half-moved',
      name: null,
      format: 'broken',
      origin: 'custom',
      enabled: true,
      nodeTypes: [],
      problem: 'mixed',
      references: { schedules: 0, webhooks: 0, chatTool: false, apps: [] }
    }
  ]
};

function renderNotice(count) {
  return render(
    <MemoryRouter>
      <LegacyWorkflowsNotice legacyCount={count} />
    </MemoryRouter>
  );
}

describe('LegacyWorkflowsNotice', () => {
  beforeEach(() => mockFetchLegacy.mockReset());

  it('shows nothing when no workflow is legacy', () => {
    const { container } = renderNotice(0);
    expect(container).toBeEmptyDOMElement();
  });

  it('says how many workflows are legacy and loads the list only on request', async () => {
    mockFetchLegacy.mockResolvedValue(inventory);
    renderNotice(2);
    expect(screen.getByRole('heading', { name: /2 workflow/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'How to move a workflow' })).toHaveAttribute(
      'href',
      '/admin/docs/workflows.md#legacy-workflows'
    );
    expect(mockFetchLegacy).not.toHaveBeenCalled();

    const toggle = screen.getByRole('button', { name: 'Show what uses them' });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(screen.getByText('Knowledge Q&A')).toBeInTheDocument());

    expect(screen.getByText('Shipped with iHub')).toBeInTheDocument();
    expect(screen.getByText('end, prompt, start')).toBeInTheDocument();
    expect(screen.getByText('Offered to chat apps as a tool')).toBeInTheDocument();
    expect(screen.getByText('Tool and @mention in app helpdesk')).toBeInTheDocument();
    expect(
      screen.getByText('Listed in app research, not active: chat integration is off')
    ).toBeInTheDocument();
    expect(screen.getByText('2 schedule(s)')).toBeInTheDocument();
    expect(screen.getByText('Disabled')).toBeInTheDocument();
    expect(screen.getByText('Cannot run: the file is not a valid workflow.')).toBeInTheDocument();
    expect(screen.getAllByText('Only started by hand')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Hide the list' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show what uses them' }));
    expect(mockFetchLegacy).toHaveBeenCalledTimes(1);
  });

  it('shows the error when the list cannot be loaded', async () => {
    mockFetchLegacy.mockRejectedValue(new Error('Forbidden'));
    renderNotice(1);
    fireEvent.click(screen.getByRole('button', { name: 'Show what uses them' }));
    await waitFor(() => expect(screen.getByText('Forbidden')).toBeInTheDocument());
  });

  it('the chip says what the label means', () => {
    render(<LegacyChip t={t} />);
    expect(screen.getByText('Legacy')).toHaveAttribute(
      'title',
      expect.stringMatching(/old node types/)
    );
  });
});

describe('MarketplaceWorkflowUses', () => {
  it('renders nothing without the server-derived list', () => {
    const { container } = render(<MarketplaceWorkflowUses uses={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('lists the actions, sources and results of a steps workflow and that nothing is granted', () => {
    render(
      <MarketplaceWorkflowUses
        uses={{
          format: 'steps',
          actions: ['jira.create-issue', 'webSearch'],
          sources: ['ifinder'],
          results: [],
          nodeTypes: []
        }}
      />
    );
    expect(screen.getByTestId('workflow-uses-actions')).toHaveTextContent(
      'jira.create-issue, webSearch'
    );
    expect(screen.getByTestId('workflow-uses-sources')).toHaveTextContent('ifinder');
    expect(screen.getByTestId('workflow-uses-results')).toHaveTextContent('—');
    expect(screen.queryByTestId('workflow-uses-node-types')).not.toBeInTheDocument();
    expect(screen.getByText(/Installing grants no integration/)).toBeInTheDocument();
  });

  it('says a legacy workflow uses the old node types and lists them', () => {
    render(
      <MarketplaceWorkflowUses
        uses={{ format: 'legacy', actions: [], sources: [], results: [], nodeTypes: ['prompt'] }}
      />
    );
    expect(screen.getByText(/uses the old node types/)).toBeInTheDocument();
    expect(screen.getByTestId('workflow-uses-node-types')).toHaveTextContent('prompt');
    expect(screen.queryByTestId('workflow-uses-sources')).not.toBeInTheDocument();
  });
});
