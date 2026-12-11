// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';

/**
 * Integration scopes in the chat input (intrafind/ihub-apps#3050): the row of
 * the command menu's "Scopes and more settings" panel that shows where an integration searches and opens a submenu to
 * change it. It is driven by the integrations the server lists, so nothing
 * here names iFinder.
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, defaultValue) => defaultValue || key,
    i18n: { language: 'en' }
  })
}));

jest.mock('../../../client/src/shared/components/Icon', () => {
  return function Icon({ name }) {
    return <span data-testid={`icon-${name}`} />;
  };
});

jest.mock('../../../client/src/shared/components/MagicPromptLoader', () => {
  return function MagicPromptLoader() {
    return <span>loading</span>;
  };
});

jest.mock('../../../client/src/features/chat/components/ImageGenerationControls', () => {
  return function ImageGenerationControls() {
    return <div />;
  };
});

jest.mock('../../../client/src/features/voice/components', () => ({
  VoiceInputComponent: function VoiceInputComponent() {
    return <button type="button">voice</button>;
  }
}));

jest.mock('../../../client/src/api', () => ({
  saveIntegrationPreferences: jest.fn(() => Promise.resolve({}))
}));

jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => ({
    platformConfig: { cloudStorage: { enabled: false, providers: [] } }
  })
}));

jest.mock('../../../client/src/features/office/contexts/EmbeddedHostContext', () => ({
  useEmbeddedHost: () => null
}));

jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  useAnnounce: () => jest.fn()
}));
jest.mock('../../../client/src/features/prompts/hooks/usePromptSearchItems', () => ({
  __esModule: true,
  default: () => ({
    searchItems: [],
    groupOf: () => 'global',
    favorites: [],
    recordUsage: jest.fn()
  })
}));

const { useState } = require('react');
const CommandMenu =
  require('../../../client/src/features/chat/components/command-menu/CommandMenu').default;

/** The command menu with one integration's scopes, as ChatInput passes them. */
function MenuHarness({ integration, onIntegrationScopeChange }) {
  const [open, setOpen] = useState(false);
  return (
    <CommandMenu
      isOpen={open}
      openedVia="plus"
      onOpen={() => setOpen(true)}
      onClose={() => setOpen(false)}
      attach={{ localUploadEnabled: false, cloudProviders: [] }}
      tools={{ rows: [], enabledTools: null, hasMore: true }}
      promptSource={{}}
      onPick={jest.fn()}
      integrations={{
        rows: [],
        enabledTools: null,
        scopeIntegrations: [integration],
        onScopeChange: onIntegrationScopeChange
      }}
    />
  );
}

const SEARCH = {
  id: 'ifinder',
  name: { en: 'iFinder', de: 'iFinder' },
  action: 'search',
  scopePicker: 'menu',
  fixed: false,
  defaultScope: 'standard',
  current: 'contracts',
  scopes: [
    { id: 'standard', name: 'Standard', isDefault: true },
    { id: 'contracts', name: 'Contracts', isDefault: false }
  ]
};

function openMenu(integration = SEARCH) {
  const onIntegrationScopeChange = jest.fn();
  render(
    <MenuHarness integration={integration} onIntegrationScopeChange={onIntegrationScopeChange} />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
  fireEvent.click(screen.getByRole('option', { name: /Scopes and more settings/ }));
  return { onIntegrationScopeChange };
}

describe('integration scopes in the command menu', () => {
  it('shows the scope in use and opens a submenu of radio items', () => {
    const { onIntegrationScopeChange } = openMenu();

    const row = screen.getByRole('menuitem', { name: /iFinder/ });
    expect(row).toHaveTextContent('Search in: Contracts');
    expect(row).toHaveAttribute('aria-haspopup', 'menu');
    expect(row).toHaveAttribute('aria-expanded', 'false');

    fireEvent.keyDown(row, { key: 'Enter' });
    expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitemradio', { name: 'Contracts' })).toHaveAttribute(
      'aria-checked',
      'true'
    );

    fireEvent.keyDown(screen.getByRole('menuitemradio', { name: 'Standard' }), { key: ' ' });
    expect(onIntegrationScopeChange).toHaveBeenCalledWith('ifinder', 'standard');
  });

  it('closes the whole menu once a scope is picked', () => {
    const { onIntegrationScopeChange } = openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /iFinder/ }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Standard' }));

    expect(onIntegrationScopeChange).toHaveBeenCalledWith('ifinder', 'standard');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('shows a hint when only the default could be offered', () => {
    openMenu({ ...SEARCH, hint: 'forbidden', current: 'standard', scopes: [SEARCH.scopes[0]] });
    expect(screen.getByText(/only the default is offered/)).toBeInTheDocument();
  });

  it('offers no submenu for a fixed scope', () => {
    openMenu({ ...SEARCH, fixed: true, current: 'standard', scopes: [SEARCH.scopes[0]] });
    const row = screen.getByRole('menuitem', { name: /iFinder/ });
    expect(row).toHaveAttribute('aria-disabled', 'true');
    expect(row).toHaveTextContent('Set by the app');
    fireEvent.click(row);
    expect(screen.queryByRole('menuitemradio')).not.toBeInTheDocument();
  });

  it('leaves out an integration whose picker is hidden', () => {
    openMenu({ ...SEARCH, scopePicker: 'hidden' });
    expect(screen.queryByRole('menuitem', { name: /iFinder/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Search in:/)).not.toBeInTheDocument();
  });
});
