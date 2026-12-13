// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `useFocusTrap` and `getFocusableElements` with elements that are focusable
 * from script but not in the Tab order (`tabindex="-1"`): the unselected tabs
 * of a roving tab list inside a `Modal` (the project "Add item" dialog, S6b
 * PR 1 defect D1). The trap wraps from the last *tabbable* element on Tab and
 * from the first *tabbable* element on Shift+Tab; an element with a negative
 * `tabIndex`, in an `inert` subtree or under `hidden` is never one of its stops.
 */
import { useRef } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { getFocusableElements, useFocusTrap } from '../../../client/src/shared/hooks/useFocusTrap';

// jsdom has no layout: every element has no size and no offsetParent, which
// the trap reads as "not rendered". Give elements a box, as a browser would.
const layoutProps = ['offsetWidth', 'offsetHeight', 'offsetParent'];
const originals = {};
beforeAll(() => {
  for (const prop of layoutProps) {
    originals[prop] = Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop);
  }
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get: () => 100
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get: () => 20
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
    configurable: true,
    get() {
      return this.parentNode;
    }
  });
});
afterAll(() => {
  for (const prop of layoutProps) {
    if (originals[prop]) Object.defineProperty(HTMLElement.prototype, prop, originals[prop]);
  }
});

/**
 * A trapped container whose first and last buttons are out of the Tab order,
 * as a roving tab list is when its middle tab is selected.
 */
function Trapped() {
  const containerRef = useRef(null);
  return (
    <>
      <button type="button">Before the dialog</button>
      <TrapBody containerRef={containerRef} />
      <button type="button">After the dialog</button>
    </>
  );
}

function TrapBody({ containerRef }) {
  useFocusTrap(containerRef, { isActive: true, returnFocusOnDeactivate: false });
  return (
    <div ref={containerRef} role="dialog" aria-modal="true" aria-label="Trap">
      <button type="button" tabIndex={-1}>
        Unselected first tab
      </button>
      <button type="button">Selected tab</button>
      <input aria-label="Field" />
      <button type="button">Last control</button>
      <button type="button" tabIndex={-1}>
        Unselected last tab
      </button>
    </div>
  );
}

describe('getFocusableElements', () => {
  test('Given elements with a negative tabIndex, inert or hidden ones, then only the tabbable ones are returned, in DOM order', () => {
    const { container, unmount } = render(
      <div>
        <button type="button" tabIndex={-1}>
          Roving
        </button>
        <button type="button">Plain</button>
        <a href="#x" tabIndex={-1}>
          Link out of order
        </a>
        <div tabIndex={0}>Scroll region</div>
        <div inert>
          <button type="button">Inside inert</button>
        </div>
        <div hidden>
          <button type="button">Inside hidden</button>
        </div>
        <button type="button" disabled>
          Disabled
        </button>
        <a href="#y">Link</a>
      </div>
    );
    const names = getFocusableElements(container.firstChild).map(el => el.textContent);
    expect(names).toEqual(['Plain', 'Scroll region', 'Link']);
    unmount();
  });

  test('Given no container, then nothing is returned', () => {
    expect(getFocusableElements(null)).toEqual([]);
  });
});

describe('useFocusTrap with elements out of the Tab order', () => {
  test('Given activation without initialFocusRef, then focus goes to the first tabbable element, not to one with tabindex="-1"', () => {
    const { unmount } = render(<Trapped />);
    expect(screen.getByRole('button', { name: 'Selected tab' })).toHaveFocus();
    unmount();
  });

  test('Given focus on the first tabbable element, when Shift+Tab is pressed, then focus wraps to the last tabbable element', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Trapped />);
    screen.getByRole('button', { name: 'Selected tab' }).focus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Last control' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Before the dialog' })).not.toHaveFocus();
    unmount();
  });

  test('Given focus on the last tabbable element, when Tab is pressed, then focus wraps to the first tabbable element', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Trapped />);
    screen.getByRole('button', { name: 'Last control' }).focus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Selected tab' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'After the dialog' })).not.toHaveFocus();
    unmount();
  });

  test('Given focus inside, when Tab goes round in both directions, then focus never leaves the container', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Trapped />);
    const dialog = screen.getByRole('dialog', { name: 'Trap' });
    for (let step = 0; step < 6; step += 1) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement);
    }
    for (let step = 0; step < 6; step += 1) {
      await user.tab({ shift: true });
      expect(dialog).toContainElement(document.activeElement);
    }
    unmount();
  });
});
