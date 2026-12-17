// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import i18next from 'i18next';
import en from '../../../shared/i18n/en.json';
import de from '../../../shared/i18n/de.json';
import AnnouncerProvider from '../../../client/src/shared/announce/AnnouncerProvider';
import WorkflowCard from '../../../client/src/features/workflows/components/WorkflowCard';
import WorkflowOutline from '../../../client/src/features/workflows/components/WorkflowOutline';
import StepListEditor from '../../../client/src/features/workflows/editor/steps/StepListEditor';
import { normalizeStepWorkflow } from '../../../client/src/features/workflows/editor/steps/stepListModel';
import {
  filterWorkflows,
  needsOf,
  workflowGroups
} from '../../../client/src/features/workflows/utils/workflowCatalog';

/**
 * Finding a workflow on the Workflows page: what a card says it needs, the
 * search, the groups (favourites, recently used, all), the start dialog's
 * outline without the technical options, and the editor's warning when a
 * workflow gives no result.
 */

jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildApiUrl: path => path,
  buildAssetUrl: path => path,
  buildPath: path => path
}));

const mockI18n = i18next.createInstance();
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockI18n.t.bind(mockI18n), i18n: mockI18n })
}));

beforeAll(async () => {
  await mockI18n.init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { translation: en }, de: { translation: de } },
    interpolation: { escapeValue: false }
  });
});

afterEach(async () => {
  await mockI18n.changeLanguage('en');
});

function stepWorkflow(id, name, inputs = {}, extra = {}) {
  return {
    id,
    schemaVersion: 2,
    name: { en: name, de: `${name} (de)` },
    description: { en: `About ${name}` },
    steps: [{ id: 'start', kind: 'start', inputs }],
    ...extra
  };
}

const brief = stepWorkflow('brief', 'Team brief', {
  topic: { type: 'text', label: { en: 'Topic', de: 'Thema' }, required: true },
  audience: { type: 'text', label: { en: 'Audience' } }
});
const contracts = stepWorkflow('contracts', 'Contract review', {
  a: { type: 'text', label: { en: 'Contract' } },
  b: { type: 'text', label: { en: 'Party' } },
  c: { type: 'text', label: { en: 'Country' } },
  d: { type: 'text', label: { en: 'Deadline' } },
  e: { type: 'text', label: { en: 'Notes' } }
});
const digest = stepWorkflow('digest', 'News digest');

describe('what a workflow needs', () => {
  it('names the start inputs in the reader’s language', () => {
    expect(needsOf(brief, 'en')).toEqual({ shown: ['Topic', 'Audience'], more: 0 });
    expect(needsOf(brief, 'de').shown[0]).toBe('Thema');
  });

  it('names three and counts the rest', () => {
    expect(needsOf(contracts, 'en')).toEqual({
      shown: ['Contract', 'Party', 'Country'],
      more: 2
    });
  });

  it('is empty for a workflow without inputs', () => {
    expect(needsOf(digest, 'en')).toEqual({ shown: [], more: 0 });
  });

  it('reads the inputs of a legacy start node', () => {
    const legacy = {
      id: 'old',
      nodes: [
        {
          id: 'start',
          type: 'start',
          config: { inputVariables: [{ name: 'question', label: { en: 'Question' } }] }
        }
      ]
    };
    expect(needsOf(legacy, 'en').shown).toEqual(['Question']);
  });
});

describe('the search', () => {
  const all = [brief, contracts, digest];

  it('finds every word in the name or description, in any case', () => {
    expect(filterWorkflows(all, 'TEAM', 'en').map(w => w.id)).toEqual(['brief']);
    expect(filterWorkflows(all, 'about review', 'en').map(w => w.id)).toEqual(['contracts']);
    expect(filterWorkflows(all, 'team digest', 'en')).toEqual([]);
  });

  it('keeps all workflows for an empty query', () => {
    expect(filterWorkflows(all, '  ', 'en')).toBe(all);
  });
});

describe('the groups of the list', () => {
  const all = [brief, contracts, digest];

  it('shows favourites, then recently used that are no favourite, then all', () => {
    const groups = workflowGroups(all, {
      favorites: ['digest'],
      recentIds: ['digest', 'contracts', 'gone'],
      query: '',
      language: 'en'
    });
    expect(groups.map(group => [group.id, group.workflows.map(w => w.id)])).toEqual([
      ['favorites', ['digest']],
      ['recent', ['contracts']],
      ['all', ['brief', 'contracts', 'digest']]
    ]);
  });

  it('leaves out empty groups', () => {
    const groups = workflowGroups(all, { favorites: [], recentIds: [], query: '', language: 'en' });
    expect(groups.map(group => group.id)).toEqual(['all']);
  });

  it('shows one group of the matches while searching, even when nothing matches', () => {
    const groups = workflowGroups(all, {
      favorites: ['digest'],
      recentIds: [],
      query: 'nothing like this',
      language: 'en'
    });
    expect(groups).toEqual([{ id: 'matches', workflows: [] }]);
  });
});

describe('the workflow card', () => {
  function renderCard(props) {
    return render(
      <MemoryRouter>
        <WorkflowCard workflow={brief} onStart={() => {}} {...props} />
      </MemoryRouter>
    );
  }

  it('says what the workflow needs and starts it from the whole card', () => {
    const onStart = jest.fn();
    renderCard({ onStart });
    expect(screen.getByText('Needs: Topic, Audience')).toBeInTheDocument();
    expect(screen.queryByText(/steps?$/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Team brief' }));
    expect(onStart).toHaveBeenCalledWith(brief);
  });

  it('says how many more inputs there are', () => {
    render(
      <MemoryRouter>
        <WorkflowCard workflow={contracts} onStart={() => {}} />
      </MemoryRouter>
    );
    expect(screen.getByText('Needs: Contract, Party, Country +2')).toBeInTheDocument();
  });

  it('toggles the favourite without starting the workflow', () => {
    const onStart = jest.fn();
    const onToggleFavorite = jest.fn();
    renderCard({ onStart, onToggleFavorite });
    fireEvent.click(screen.getByRole('button', { name: 'Add to favorites' }));
    expect(onToggleFavorite).toHaveBeenCalledWith(expect.anything(), 'brief');
    expect(onStart).not.toHaveBeenCalled();
  });

  it('shows the edit button only to admins', () => {
    const onEdit = jest.fn();
    const { unmount } = renderCard({});
    expect(screen.queryByRole('button', { name: 'Edit workflow' })).not.toBeInTheDocument();
    unmount();
    renderCard({ onEdit });
    fireEvent.click(screen.getByRole('button', { name: 'Edit workflow' }));
    expect(onEdit).toHaveBeenCalledWith(brief);
  });

  it('speaks German', async () => {
    await mockI18n.changeLanguage('de');
    renderCard({});
    expect(screen.getByText('Braucht: Thema, Audience')).toBeInTheDocument();
  });
});

describe('the outline of the start dialog', () => {
  const workflow = {
    schemaVersion: 2,
    steps: [
      { id: 'start', kind: 'start' },
      {
        id: 'each',
        kind: 'for-each',
        items: 'input.list',
        limit: 5,
        parallel: 3,
        retries: 2,
        onItemError: 'skip'
      }
    ]
  };

  it('leaves out how a step works and keeps what it does', () => {
    render(<WorkflowOutline workflow={workflow} hideTechnical />);
    const each = screen.getByTestId('outline-step-each');
    expect(each).toHaveTextContent('At most');
    expect(each).toHaveTextContent('If one fails');
    expect(each).not.toHaveTextContent('At the same time');
    expect(each).not.toHaveTextContent('Tries again');
  });

  it('shows everything when technical details are on', () => {
    render(<WorkflowOutline workflow={workflow} />);
    const each = screen.getByTestId('outline-step-each');
    expect(each).toHaveTextContent('At the same time');
    expect(each).toHaveTextContent('Tries again');
  });
});

describe('the editor’s warning about the result', () => {
  function renderEditor(workflow) {
    return render(
      <AnnouncerProvider>
        <StepListEditor workflow={workflow} onChange={() => {}} />
      </AnnouncerProvider>
    );
  }

  it('warns when the steps give no result', () => {
    renderEditor(
      normalizeStepWorkflow({
        id: 'w',
        schemaVersion: 2,
        name: 'W',
        steps: [
          { id: 'start', kind: 'start' },
          { id: 'ask', kind: 'agent-step', instructions: 'Hi', after: ['start'] }
        ]
      })
    );
    expect(screen.getByTestId('step-list-no-result')).toHaveTextContent(
      'This workflow gives no result yet. Add a “Write result” step at the end'
    );
  });

  it('is quiet when a Write result step gives the result', () => {
    renderEditor(
      normalizeStepWorkflow({
        id: 'w',
        schemaVersion: 2,
        name: 'W',
        steps: [
          { id: 'start', kind: 'start' },
          { id: 'write', kind: 'write-result', content: 'Hi', after: ['start'] }
        ]
      })
    );
    expect(screen.queryByTestId('step-list-no-result')).not.toBeInTheDocument();
  });

  it('is quiet for a workflow that has only its Start step', () => {
    renderEditor({ id: 'w', schemaVersion: 2, name: 'W', steps: [{ id: 'start', kind: 'start' }] });
    expect(screen.queryByTestId('step-list-no-result')).not.toBeInTheDocument();
  });
});
