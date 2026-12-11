// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

/**
 * The one shared app card (#4231): a stretched link (or button) on the name,
 * the info and favourite buttons as separate controls (nothing interactive
 * nested in anything interactive), a neutral surface without a shadow at rest,
 * the app colour only on the icon tile, and the `tile` and `row` variants.
 */

jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({
    t: (key, fallback, options) => {
      const text = typeof fallback === 'string' ? fallback : key;
      return text.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(options?.[name] ?? ''));
    },
    i18n: { language: 'en' }
  })
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const AppCard = require('../../../client/src/shared/components/AppCard').default;

const app = {
  id: 'translator',
  name: { en: 'Translator', de: 'Übersetzer' },
  description: { en: 'Translates text' },
  color: '#0f766e',
  icon: 'globe'
};

const INTERACTIVE = 'a, button, input, select, textarea, [tabindex]';

describe('AppCard', () => {
  test('tile: the name is a stretched link, the buttons sit beside it, none nested', () => {
    const onToggleFavorite = jest.fn();
    const onInfo = jest.fn();
    render(
      <MemoryRouter>
        <AppCard
          app={app}
          to="/apps/translator"
          onToggleFavorite={onToggleFavorite}
          onInfo={onInfo}
        />
      </MemoryRouter>
    );
    const link = screen.getByRole('link', { name: 'Translator' });
    expect(link).toHaveAttribute('href', '/apps/translator');
    expect(link.className).toContain('after:absolute');
    expect(link.className).toContain('after:inset-0');

    for (const control of document.querySelectorAll(INTERACTIVE)) {
      expect(control.parentElement.closest(INTERACTIVE)).toBeNull();
    }

    fireEvent.click(screen.getByRole('button', { name: 'Add to favorites' }));
    expect(onToggleFavorite).toHaveBeenCalledWith(expect.anything(), 'translator');
    fireEvent.click(screen.getByRole('button', { name: 'About Translator' }));
    expect(onInfo).toHaveBeenCalledWith(app);
  });

  test('neutral surface, no shadow at rest, the app colour only on the icon tile', () => {
    render(
      <MemoryRouter>
        <AppCard app={app} to="/apps/translator" />
      </MemoryRouter>
    );
    const card = screen.getByTestId('app-card');
    expect(card).toHaveAttribute('data-variant', 'tile');
    expect(card.className).toContain('bg-surface');
    expect(card.className).toContain('border-line');
    expect(card.className).toContain('hover:shadow-sm');
    expect(card.className).not.toMatch(/(^|\s)shadow-(sm|md|lg|xl)/);
    expect(card.style.backgroundColor).toBe('');
    expect(card.querySelector('.app-card-icon').style.backgroundColor).toBe('rgb(15, 118, 110)');
  });

  test('a favourite says so and is pressed', () => {
    render(
      <MemoryRouter>
        <AppCard app={app} to="/apps/translator" isFavorite onToggleFavorite={() => {}} />
      </MemoryRouter>
    );
    expect(screen.getByRole('button', { name: 'Remove from favorites' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  test('row: one compact line, a button when there is no route', () => {
    const onSelect = jest.fn();
    render(<AppCard app={app} variant="row" language="de" onSelect={onSelect} />);
    expect(screen.getByTestId('app-card')).toHaveAttribute('data-variant', 'row');
    const button = screen.getByRole('button', { name: 'Übersetzer' });
    fireEvent.click(button);
    expect(onSelect).toHaveBeenCalledWith(app);
    expect(screen.queryByRole('button', { name: /favorites/ })).toBeNull();
  });

  test('extra marks and actions are rendered, the actions above the stretched link', () => {
    render(
      <MemoryRouter>
        <AppCard
          app={app}
          to="/apps/translator"
          meta={<span>recent</span>}
          kindLabel="Workflow"
          actions={<button type="button">More</button>}
        />
      </MemoryRouter>
    );
    expect(screen.getByText('recent')).toBeInTheDocument();
    expect(screen.getByText('Workflow')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More' }).parentElement.className).toContain(
      'relative'
    );
  });
});
