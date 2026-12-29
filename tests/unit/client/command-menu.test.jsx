// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import CommandMenu from '../../../client/src/features/chat/components/command-menu/CommandMenu';
import { ToastProvider } from '../../../client/src/shared/components/ToastHost';
import {
  buildCommandMenuSections,
  buildPanelSections
} from '../../../client/src/features/chat/components/command-menu/useCommandMenuItems';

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
  default: () => (
    <div role="none">
      <div role="menuitemcheckbox" aria-checked="false" tabIndex={-1}>
        Search
      </div>
      <label>
        Aspect ratio
        <select defaultValue="1:1">
          <option>1:1</option>
          <option>16:9</option>
        </select>
      </label>
      <div role="menuitem" tabIndex={-1}>
        Manage integrations
      </div>
    </div>
  )
}));
const mockAnnounce = jest.fn();
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  useAnnounce: () => mockAnnounce
}));

const mockPromptItems = [];
const mockRecordUsage = jest.fn();
jest.mock('../../../client/src/features/prompts/hooks/usePromptSearchItems', () => ({
  __esModule: true,
  default: () => ({
    searchItems: mockPromptItems,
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
const skills = [
  { _type: 'skill', id: 's1', name: 'summarize', description: 'Summaries', serverName: 'Wiki' }
];

function Harness({
  via = 'plus',
  onPick = jest.fn(),
  websearchChange = jest.fn(),
  toolRows = [],
  onConnect = null,
  direction
}) {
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
          rows: toolRows,
          onConnect,
          enabledTools: [],
          onEnabledToolsChange: jest.fn(),
          hasMore: true,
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
        integrations={{ rows: [], enabledTools: [], scopeIntegrations: [] }}
        onPick={onPick}
        direction={direction}
      />
    </>
  );
}

beforeEach(() => {
  mockPromptItems.length = 0;
  mockPromptItems.push(...prompts, ...skills);
  mockRecordUsage.mockReset();
  mockAnnounce.mockReset();
});

const filter = () => screen.getByRole('combobox', { name: 'Filter commands' });
const activeOption = () => document.getElementById(filter().getAttribute('aria-activedescendant'));

describe('buildCommandMenuSections', () => {
  it('offers the switch for sub-agents where the chat has one', () => {
    const onChange = jest.fn();
    const rowsOf = tools =>
      buildCommandMenuSections({ t, tools }).find(section => section.id === 'tools')?.rows || [];
    const [row] = rowsOf({ subAgents: { available: true, enabled: true, onChange } }).filter(
      entry => entry.id === 'tool-sub-agents'
    );
    expect(row.kind).toBe('toggle');
    expect(row.checked).toBe(true);
    row.run();
    expect(onChange).toHaveBeenCalledWith(false);
    expect(rowsOf({ subAgents: null }).some(entry => entry.id === 'tool-sub-agents')).toBe(false);
  });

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

  it('hints at what picking a skill writes: the id of an MCP server skill', () => {
    const serverSkill = {
      _type: 'skill',
      id: 'billing:deploy',
      name: 'deploy',
      scope: 'server',
      serverName: 'Billing'
    };
    const hints = rows => rows.map(row => row.hint);
    const root = buildCommandMenuSections({ t, prompts: [], skills: [...skills, serverSkill] });
    expect(hints(root.find(section => section.id === 'skills').rows)).toEqual([
      '/summarize',
      '/billing:deploy'
    ]);
    const panel = buildPanelSections({
      t,
      panel: 'skills',
      prompts: [],
      skills: [...skills, serverSkill]
    });
    expect(hints(panel[0].rows)).toEqual(['/summarize', '/billing:deploy']);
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
  it('shows and says that a connection could not be started', async () => {
    const onConnect = jest.fn().mockRejectedValue(new Error('popup blocked'));
    const jira = {
      id: 'jira',
      name: 'Jira',
      connection: { mode: 'personal', status: 'not_connected', connectable: true }
    };
    render(
      <ToastProvider>
        <Harness toolRows={[jira]} onConnect={onConnect} />
      </ToastProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /Connect Jira/ }));
    });
    expect(onConnect).toHaveBeenCalledWith(jira);
    expect(await screen.findByText('The sign-in could not be started.')).toBeInTheDocument();
    expect(mockAnnounce).toHaveBeenCalledWith('The sign-in could not be started.');
  });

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

  it('opens above the composer by default and below it with direction "down"', () => {
    const { unmount } = render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
    expect(screen.getByTestId('command-menu')).toHaveClass('bottom-full');
    unmount();

    render(<Harness direction="down" />);
    fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
    const menu = screen.getByTestId('command-menu');
    expect(menu).toHaveClass('top-full');
    expect(menu).not.toHaveClass('bottom-full');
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

  it('finds a prompt by its text and a skill by its server, as the "/" search did', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
    fireEvent.change(filter(), { target: { value: 'Text 3' } });
    expect(activeOption()).toHaveTextContent('Prompt 3');
    fireEvent.change(filter(), { target: { value: 'wiki' } });
    expect(activeOption()).toHaveTextContent('summarize');
  });

  it('says "No matching commands" once', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
    fireEvent.change(filter(), { target: { value: 'zz' } });
    fireEvent.change(filter(), { target: { value: 'zzz' } });
    expect(mockAnnounce).toHaveBeenCalledTimes(1);
    expect(mockAnnounce).toHaveBeenCalledWith('No matching commands');
  });

  it('leaves the keys of a select to it in the integration settings, and reaches Back', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
    fireEvent.change(filter(), { target: { value: '' } });
    // Upload, Web Search, then the drill-in.
    fireEvent.keyDown(filter(), { key: 'ArrowDown' });
    fireEvent.keyDown(filter(), { key: 'ArrowDown' });
    expect(activeOption()).toHaveTextContent('Scopes and more settings');
    fireEvent.keyDown(filter(), { key: 'Enter' });
    const panel = screen.getByRole('menu', { name: 'Scopes and more settings' });
    expect(screen.getByRole('menuitemcheckbox', { name: 'Search' })).toHaveFocus();
    fireEvent.keyDown(panel, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Manage integrations' })).toHaveFocus();

    const select = screen.getByRole('combobox', { name: 'Aspect ratio' });
    act(() => select.focus());
    const arrow = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      bubbles: true,
      cancelable: true
    });
    select.dispatchEvent(arrow);
    expect(arrow.defaultPrevented).toBe(false);
    fireEvent.keyDown(select, { key: 'ArrowLeft' });
    expect(screen.getByRole('menu', { name: 'Scopes and more settings' })).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('command-menu-back'));
    expect(screen.getByRole('group', { name: 'Attach' })).toBeInTheDocument();
  });

  it('closes on Escape inside the integration settings and gives the focus back to "+"', () => {
    jest.useFakeTimers();
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Commands' });
    fireEvent.click(trigger);
    fireEvent.keyDown(filter(), { key: 'ArrowDown' });
    fireEvent.keyDown(filter(), { key: 'ArrowDown' });
    fireEvent.keyDown(filter(), { key: 'Enter' });
    const item = screen.getByRole('menuitemcheckbox', { name: 'Search' });
    expect(item).toHaveFocus();
    fireEvent.keyDown(item, { key: 'Escape' });
    act(() => jest.runAllTimers());
    jest.useRealTimers();
    expect(screen.queryByRole('menu', { name: 'Scopes and more settings' })).toBeNull();
    expect(window.__lastClose).toBe('escape');
    expect(trigger).toHaveFocus();
  });

  it('keeps the menu open on Shift+Tab from the filter of a drilled panel', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
    fireEvent.keyDown(filter(), { key: 'End' });
    fireEvent.keyDown(filter(), { key: 'ArrowUp' });
    fireEvent.keyDown(filter(), { key: 'ArrowRight' });
    fireEvent.keyDown(filter(), { key: 'Tab', shiftKey: true });
    expect(screen.getByTestId('command-menu-back')).toBeInTheDocument();
    fireEvent.keyDown(filter(), { key: 'Tab' });
    expect(screen.queryByTestId('command-menu')).not.toBeInTheDocument();
  });

  it('disables Magic Prompt while it runs', () => {
    const sections = buildCommandMenuSections({
      t,
      attach: { magicPromptEnabled: true, magicPromptLoading: true }
    });
    expect(sections[0].rows[0]).toMatchObject({ id: 'attach-magic', disabled: true });
  });

  it("lists the host's message-context toggles as checkable rows that flip once", () => {
    const onChange = jest.fn();
    render(
      <CommandMenu
        isOpen
        openedVia="plus"
        onOpen={jest.fn()}
        onClose={jest.fn()}
        attach={{ cloudProviders: [] }}
        tools={{ rows: [], enabledTools: [] }}
        context={[
          { key: 'includePage', label: 'Include page', enabled: true, onChange },
          { key: 'includeSelection', label: 'Include selection', enabled: false, onChange }
        ]}
        promptSource={{}}
        integrations={{ rows: [], enabledTools: [], scopeIntegrations: [] }}
        onPick={jest.fn()}
      />
    );
    const group = screen.getByRole('group', { name: 'Message context' });
    const page = within(group).getByRole('option', { name: /Include page/ });
    const selection = within(group).getByRole('option', { name: /Include selection/ });
    expect(page).toHaveAttribute('aria-checked', 'true');
    expect(selection).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(page);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(false);
  });
});
