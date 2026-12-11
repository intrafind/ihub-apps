// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import CommandMenu from '../../../client/src/features/chat/components/command-menu/CommandMenu';
import { buildCommandMenuSections } from '../../../client/src/features/chat/components/command-menu/useCommandMenuItems';

/**
 * The one command menu of the chat input (#4225, iAssistant patterns): "+"
 * and "/" open the same sections; the filter line is a combobox that keeps the
 * focus and points at the active row; arrows, Enter, drill-in and back, and
 * Escape with the focus back on "+".
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallback, options) => {
      const text = typeof fallback === 'string' ? fallback : fallback?.defaultValue || key;
      const values = typeof fallback === 'object' ? fallback : options || {};
      return text.replace(/\{\{(\w+)\}\}/g, (_, name) => values[name] ?? '');
    },
    i18n: { language: 'en' }
  })
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/integrations/picker/IntegrationLogo', () => ({
  __esModule: true,
  default: () => null
}));

jest.mock('../../../client/src/features/integrations/picker/useIntegrationDefaults', () => ({
  saveIntegrationDefault: jest.fn()
}));
jest.mock('../../../client/src/features/integrations/picker/IntegrationPicker', () => ({
  __esModule: true,
  default: () => null
}));

const mockPromptItems = [];
const mockRecordUsage = jest.fn();
jest.mock('../../../client/src/features/prompts/hooks/usePromptSearchItems', () => ({
  __esModule: true,
  default: () => ({
    searchItems: mockPromptItems,
    groupOf: () => 'global',
    favorites: [],
    recordUsage: mockRecordUsage
  })
}));

const t = (key, fallback, options) => {
  const text = typeof fallback === 'string' ? fallback : key;
  return text.replace(/\{\{(\w+)\}\}/g, (_, name) => (options || {})[name] ?? '');
};

const prompts = Array.from({ length: 7 }, (_, index) => ({
  _type: 'prompt',
  id: `p${index + 1}`,
  name: `Prompt ${index + 1}`,
  prompt: `Text ${index + 1}`
}));
const skills = [{ _type: 'skill', id: 's1', name: 'summarize', description: 'Summaries' }];

function Harness({ via = 'plus', onPick = jest.fn(), websearchChange = jest.fn() }) {
  const [state, setState] = useState({ open: false, via });
  const [web, setWeb] = useState(false);
  return (
    <>
      <textarea aria-label="Message" />
      <CommandMenu
        isOpen={state.open}
        openedVia={state.via}
        onOpen={() => setState({ open: true, via })}
        onClose={reason => {
          window.__lastClose = reason;
          setState(current => ({ ...current, open: false }));
        }}
        attach={{ localUploadEnabled: true, onUpload: jest.fn(), cloudProviders: [] }}
        tools={{
          rows: [],
          enabledTools: [],
          onEnabledToolsChange: jest.fn(),
          websearch: {
            available: true,
            enabled: web,
            onChange: next => {
              websearchChange(next);
              setWeb(next);
            }
          }
        }}
        promptSource={{}}
        onPick={onPick}
      />
    </>
  );
}

beforeEach(() => {
  mockPromptItems.length = 0;
  mockPromptItems.push(...prompts, ...skills);
  mockRecordUsage.mockReset();
});

const filter = () => screen.getByRole('combobox', { name: 'Filter commands' });
const activeOption = () => document.getElementById(filter().getAttribute('aria-activedescendant'));

describe('buildCommandMenuSections', () => {
  it('lists the sections in order, five prompts and a drill-in to the rest', () => {
    const sections = buildCommandMenuSections({
      t,
      attach: { localUploadEnabled: true, magicPromptEnabled: true },
      tools: { websearch: { available: true, enabled: false, onChange: jest.fn() }, hasMore: true },
      context: [{ key: 'page', label: 'Include page', enabled: true, onChange: jest.fn() }],
      prompts,
      skills
    });
    expect(sections.map(section => section.id)).toEqual([
      'attach',
      'tools',
      'context',
      'prompts',
      'skills'
    ]);
    const promptRows = sections.find(section => section.id === 'prompts').rows;
    expect(promptRows).toHaveLength(6);
    expect(promptRows[5]).toMatchObject({
      kind: 'drill',
      panel: 'prompts',
      label: 'All prompts (7)'
    });
    expect(sections[1].rows.map(row => row.kind)).toEqual(['toggle', 'drill']);
  });

  it('filters every section and leaves the drill-ins out', () => {
    const sections = buildCommandMenuSections({
      t,
      query: 'prompt 7',
      attach: { localUploadEnabled: true },
      tools: { hasMore: true },
      prompts,
      skills
    });
    expect(sections).toHaveLength(1);
    expect(sections[0].rows.map(row => row.label)).toEqual(['Prompt 7']);
  });
});

describe('CommandMenu', () => {
  it('opens from "+" with the focus in the filter and sections as named groups', () => {
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Commands' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(filter()).toHaveFocus();
    const listbox = screen.getByRole('listbox');
    expect(filter()).toHaveAttribute('aria-controls', listbox.id);
    for (const name of ['Attach', 'Tools and integrations', 'Prompts', 'Skills']) {
      expect(within(listbox).getByRole('group', { name })).toBeInTheDocument();
    }
    expect(activeOption()).toHaveTextContent('Upload file');
  });

  it('moves with the arrows, Home and End, and runs a toggle without closing', () => {
    const websearchChange = jest.fn();
    render(<Harness websearchChange={websearchChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
    fireEvent.keyDown(filter(), { key: 'ArrowDown' });
    expect(activeOption()).toHaveTextContent('Web Search');
    expect(activeOption()).toHaveAttribute('aria-checked', 'false');
    fireEvent.keyDown(filter(), { key: 'Enter' });
    expect(websearchChange).toHaveBeenCalledWith(true);
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    expect(activeOption()).toHaveAttribute('aria-checked', 'true');
    fireEvent.keyDown(filter(), { key: 'End' });
    expect(activeOption()).toHaveTextContent('summarize');
    fireEvent.keyDown(filter(), { key: 'Home' });
    expect(activeOption()).toHaveTextContent('Upload file');
    fireEvent.keyDown(filter(), { key: 'ArrowUp' });
    expect(activeOption()).toHaveTextContent('summarize');
  });

  it('filters as you type and says when nothing matches', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
    fireEvent.change(filter(), { target: { value: 'summ' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(activeOption()).toHaveTextContent('summarize');
    fireEvent.change(filter(), { target: { value: 'zzz' } });
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByTestId('command-menu-empty')).toHaveTextContent('No matching commands');
  });

  it('drills into all prompts with → and goes back with Backspace on an empty filter', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
    fireEvent.keyDown(filter(), { key: 'End' });
    fireEvent.keyDown(filter(), { key: 'ArrowUp' });
    expect(activeOption()).toHaveTextContent('All prompts (7)');
    fireEvent.keyDown(filter(), { key: 'ArrowRight' });
    expect(screen.getByRole('heading', { name: 'All prompts (7)' })).toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(7);
    fireEvent.keyDown(filter(), { key: 'Backspace' });
    expect(screen.queryByRole('heading', { name: 'All prompts (7)' })).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Attach' })).toBeInTheDocument();
  });

  it('picks a prompt with Enter, closes, and records its use', async () => {
    const onPick = jest.fn().mockResolvedValue(true);
    render(<Harness onPick={onPick} />);
    fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
    fireEvent.change(filter(), { target: { value: 'Prompt 2' } });
    await act(async () => {
      fireEvent.keyDown(filter(), { key: 'Enter' });
    });
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: 'p2' }));
    expect(mockRecordUsage).toHaveBeenCalledWith('p2');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(window.__lastClose).toBe('action');
  });

  it('closes on Escape and gives the focus back to "+"', async () => {
    jest.useFakeTimers();
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Commands' });
    fireEvent.click(trigger);
    fireEvent.keyDown(filter(), { key: 'Escape' });
    act(() => jest.runAllTimers());
    jest.useRealTimers();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(window.__lastClose).toBe('escape');
    expect(trigger).toHaveFocus();
  });

  it('starts on the first prompt when "/" opened it', () => {
    render(<Harness via="slash" />);
    fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
    expect(activeOption()).toHaveTextContent('Prompt 1');
  });
});
