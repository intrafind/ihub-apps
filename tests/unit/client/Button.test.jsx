// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createRef } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import Button, {
  BUTTON_VARIANT_CLASSES,
  buttonClassName
} from '../../../client/src/shared/components/Button';

/**
 * The shared Button (#4219): variants and sizes from design tokens, and the
 * states hover, pressed, focus-visible, disabled and loading.
 */
describe('Button', () => {
  let warn;
  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it('is a primary 36px button of type "button" by default', () => {
    render(<Button>Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveClass('bg-primary', 'text-on-primary', 'hover:bg-primary-hover');
    expect(button).toHaveClass('active:bg-primary-pressed');
    expect(button).toHaveClass('min-h-9', 'rounded-control');
    expect(button).not.toHaveAttribute('aria-disabled');
    expect(button).not.toHaveAttribute('aria-busy');
  });

  it.each([
    [
      'secondary',
      [
        'border-button-secondary-border',
        'bg-button-secondary',
        'text-button-secondary-fg',
        'hover:bg-button-secondary-hover'
      ]
    ],
    ['ghost', ['bg-transparent', 'text-fg-muted', 'hover:bg-subtle']],
    ['danger', ['bg-danger-fill', 'text-white', 'hover:bg-danger-fill-hover']]
  ])('has the token colours of the %s variant', (variant, expected) => {
    render(<Button variant={variant}>Go</Button>);
    expect(screen.getByRole('button')).toHaveClass(...expected);
  });

  it('uses semantic utilities only, no palette colours', () => {
    const all = Object.values(BUTTON_VARIANT_CLASSES).join(' ') + buttonClassName();
    expect(all).not.toMatch(/-(indigo|gray|red|blue|slate)-\d{2,3}/);
  });

  it('has the same box in every variant: a 1px border, transparent unless coloured', () => {
    render(<Button>Go</Button>);
    expect(screen.getByRole('button')).toHaveClass('border', 'border-transparent', 'gap-2');
  });

  it('rings a danger button in the danger colour', () => {
    render(<Button variant="danger">Delete</Button>);
    expect(screen.getByRole('button')).toHaveClass('focus-visible:ring-danger');
    expect(screen.getByRole('button')).not.toHaveClass('focus-visible:ring-focus');
  });

  it('shows the Classic 2px focus ring with offset on keyboard focus', () => {
    render(<Button>Go</Button>);
    expect(screen.getByRole('button')).toHaveClass(
      'focus-visible:ring-2',
      'focus-visible:ring-offset-2',
      'focus-visible:ring-offset-surface',
      'focus-visible:ring-focus'
    );
  });

  it.each([
    ['sm', 'min-h-8'],
    ['md', 'min-h-9'],
    ['icon', 'h-9']
  ])('has the %s size', (size, expected) => {
    render(
      <Button size={size} aria-label="Close">
        x
      </Button>
    );
    expect(screen.getByRole('button')).toHaveClass(expected);
  });

  it('passes type, extra classes and other props through, and forwards the ref', () => {
    const ref = createRef();
    render(
      <Button ref={ref} type="submit" className="w-full" data-testid="b" title="Hint">
        Send
      </Button>
    );
    const button = screen.getByTestId('b');
    expect(button).toHaveAttribute('type', 'submit');
    expect(button).toHaveClass('w-full');
    expect(button).toHaveAttribute('title', 'Hint');
    expect(ref.current).toBe(button);
  });

  it('is disabled with both disabled and aria-disabled, and ignores clicks', () => {
    const onClick = jest.fn();
    render(
      <Button disabled onClick={onClick}>
        Save
      </Button>
    );
    const button = screen.getByRole('button');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('keeps a caller-set aria-disabled, for a button that must stay focusable', () => {
    render(<Button aria-disabled="true">Confirm</Button>);
    const button = screen.getByRole('button');
    expect(button).not.toBeDisabled();
    expect(button).toHaveAttribute('aria-disabled', 'true');
  });

  it('while loading: aria-busy, a spinner, the label stays, clicks are ignored', () => {
    const onClick = jest.fn();
    render(
      <Button loading onClick={onClick}>
        Sending
      </Button>
    );
    const button = screen.getByRole('button', { name: 'Sending' });
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    // Stays focusable, so the focus is not lost while the action runs.
    expect(button).not.toBeDisabled();
    expect(screen.getByTestId('button-spinner')).toHaveAttribute('aria-hidden', 'true');
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('calls onClick when it can act', () => {
    const onClick = jest.fn();
    render(<Button onClick={onClick}>Go</Button>);
    fireEvent.click(screen.getByRole('button'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('warns when an icon button has no accessible name', () => {
    render(
      <Button size="icon">
        <svg />
      </Button>
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('aria-label'));
  });

  it('does not warn for a labelled icon button', () => {
    render(
      <Button size="icon" variant="ghost" aria-label="Close">
        <svg />
      </Button>
    );
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(warn).not.toHaveBeenCalled();
  });

  it('renders another element with `as`, without a button type', () => {
    const onClick = jest.fn();
    render(
      <Button as="a" href="/apps" variant="secondary" disabled onClick={onClick}>
        Apps
      </Button>
    );
    const link = screen.getByRole('link', { name: 'Apps' });
    expect(link).not.toHaveAttribute('type');
    expect(link).not.toHaveAttribute('disabled');
    expect(link).toHaveAttribute('aria-disabled', 'true');
    expect(link).toHaveClass('bg-button-secondary');
    fireEvent.click(link);
    expect(onClick).not.toHaveBeenCalled();
  });
});
