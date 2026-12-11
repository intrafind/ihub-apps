// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { fireEvent, render } from '@testing-library/react';
import useRegionCycle, {
  cycleRegions,
  nextRegionIndex,
  setModalSheetHandler
} from '../../../client/src/shared/hooks/useRegionCycle';

/**
 * F6 / Shift+F6 of the app shell (#4230): rail → panel → content, where a chat
 * page's content is its message list, composer and workspace pane; hidden and
 * inert regions are skipped; a modal sheet keeps the key.
 */

function Harness({ children }) {
  useRegionCycle();
  return children;
}

/** The shell on a plain page: rail, panel, main. */
function PlainPage({ panelHidden = false }) {
  return (
    <Harness>
      <div data-f6-region="rail">
        <a href="/">Home</a>
        <a href="/apps" aria-current="page">
          Chat
        </a>
      </div>
      <section data-f6-region="panel" hidden={panelHidden} inert={panelHidden || undefined}>
        <a href="/new">New chat</a>
      </section>
      <main data-f6-region="main" tabIndex={-1} data-testid="main">
        <button type="button">Inside</button>
      </main>
    </Harness>
  );
}

/** The shell on a chat page: main holds the chat's own regions. */
function ChatPage() {
  return (
    <Harness>
      <div data-f6-region="rail">
        <a href="/">Home</a>
      </div>
      <section data-f6-region="panel">
        <a href="/new">New chat</a>
      </section>
      <main data-f6-region="main" tabIndex={-1}>
        <div data-f6-region="chatlog" tabIndex={-1} data-testid="chatlog" />
        <form data-f6-region="composer">
          <textarea aria-label="Message" />
        </form>
      </main>
    </Harness>
  );
}

const names = () => cycleRegions().map(([name]) => name);

describe('the regions F6 visits', () => {
  test('rail, panel and main on a plain page', () => {
    render(<PlainPage />);
    expect(names()).toEqual(['rail', 'panel', 'main']);
  });

  test('a hidden (inert) panel is skipped', () => {
    render(<PlainPage panelHidden />);
    expect(names()).toEqual(['rail', 'main']);
  });

  test("on a chat page main gives way to the chat's own regions", () => {
    render(<ChatPage />);
    expect(names()).toEqual(['rail', 'panel', 'chatlog', 'composer']);
  });
});

describe('nextRegionIndex', () => {
  test('starts at the first (or, backwards, the last) region and wraps around', () => {
    expect(nextRegionIndex(3, -1, false)).toBe(0);
    expect(nextRegionIndex(3, -1, true)).toBe(2);
    expect(nextRegionIndex(3, 2, false)).toBe(0);
    expect(nextRegionIndex(3, 0, true)).toBe(2);
    expect(nextRegionIndex(0, -1, false)).toBe(-1);
  });
});

describe('pressing F6', () => {
  test('moves rail → panel → main → rail, landing on the current rail item', () => {
    const { getByText, getByTestId } = render(<PlainPage />);
    fireEvent.keyDown(document.body, { key: 'F6' });
    expect(document.activeElement).toBe(getByText('Chat'));
    fireEvent.keyDown(document.activeElement, { key: 'F6' });
    expect(document.activeElement).toBe(getByText('New chat'));
    fireEvent.keyDown(document.activeElement, { key: 'F6' });
    expect(document.activeElement).toBe(getByTestId('main'));
    fireEvent.keyDown(document.activeElement, { key: 'F6' });
    expect(document.activeElement).toBe(getByText('Chat'));
  });

  test('Shift+F6 goes backwards, and from inside main back to the panel', () => {
    const { getByText } = render(<PlainPage />);
    getByText('Inside').focus();
    fireEvent.keyDown(document.activeElement, { key: 'F6', shiftKey: true });
    expect(document.activeElement).toBe(getByText('New chat'));
  });

  test('lands on the composer text field and on the message list', () => {
    const { getByLabelText, getByTestId } = render(<ChatPage />);
    getByTestId('chatlog').focus();
    fireEvent.keyDown(document.activeElement, { key: 'F6' });
    expect(document.activeElement).toBe(getByLabelText('Message'));
    fireEvent.keyDown(document.activeElement, { key: 'F6', shiftKey: true });
    expect(document.activeElement).toBe(getByTestId('chatlog'));
  });

  test('a modal sheet keeps the key', () => {
    const { getByText } = render(<PlainPage />);
    const handler = jest.fn(() => true);
    const unregister = setModalSheetHandler(handler);
    getByText('Inside').focus();
    fireEvent.keyDown(document.activeElement, { key: 'F6' });
    expect(handler).toHaveBeenCalled();
    expect(document.activeElement).toBe(getByText('Inside'));
    unregister();
    fireEvent.keyDown(document.activeElement, { key: 'F6' });
    expect(document.activeElement).toBe(getByText('Chat'));
  });

  test('an open modal dialog keeps the key: F6 does not lead out of it', () => {
    const { getByText } = render(
      <>
        <PlainPage />
        <div role="dialog" aria-modal="true" aria-label="Disclaimer">
          <button type="button">Accept</button>
        </div>
      </>
    );
    getByText('Accept').focus();
    const event = new KeyboardEvent('keydown', { key: 'F6', bubbles: true, cancelable: true });
    document.activeElement.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(getByText('Accept'));
  });

  test("a hidden dialog and the shell's own drawer do not stop the cycle", () => {
    const { getByText } = render(
      <>
        <div role="dialog" aria-modal="true" data-shell-drawer="">
          <PlainPage />
        </div>
        <div hidden>
          <div role="dialog" aria-modal="true" aria-label="Closed" />
        </div>
      </>
    );
    fireEvent.keyDown(document.body, { key: 'F6' });
    expect(document.activeElement).toBe(getByText('Chat'));
  });

  test('two mounted users still move the focus one region per press', () => {
    const { getByText } = render(
      <Harness>
        <PlainPage />
      </Harness>
    );
    fireEvent.keyDown(document.body, { key: 'F6' });
    fireEvent.keyDown(document.activeElement, { key: 'F6' });
    expect(document.activeElement).toBe(getByText('New chat'));
  });
});
