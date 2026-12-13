// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The `secret` install field of the integration wizard: a required secret is
 * marked required until one is stored, and the server's error for it is shown
 * and tied to the input (a GitHub per-user sign-in needs its client secret).
 */
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key, fallback) => fallback,
    i18n: { language: 'en' }
  })
}));
jest.mock('../../../client/src/features/admin/components/OpenApiToolEditor', () => ({
  CredentialRefSelect: () => null
}));
jest.mock('../../../client/src/api/integrationsAdminApi', () => ({
  fetchInstalledIntegrations: jest.fn(() => Promise.resolve({ items: [] }))
}));

const ConfigFieldInput =
  require('../../../client/src/features/admin/components/integrations/ConfigFieldInput').default;

const FIELD = {
  key: 'oauthClientSecret',
  type: 'secret',
  sensitive: true,
  required: true,
  title: { en: 'OAuth client secret' }
};

function renderSecret(props = {}) {
  render(<ConfigFieldInput field={FIELD} value="" onChange={jest.fn()} language="en" {...props} />);
  return screen.getByLabelText(/OAuth client secret/);
}

describe('ConfigFieldInput secret field', () => {
  it('is required while no secret is stored', () => {
    expect(renderSecret()).toBeRequired();
  });

  it('is not required once a secret is stored', () => {
    expect(renderSecret({ secretStored: true })).not.toBeRequired();
  });

  it('is never required when the field does not say so', () => {
    render(
      <ConfigFieldInput
        field={{ ...FIELD, required: undefined }}
        value=""
        onChange={jest.fn()}
        language="en"
      />
    );
    expect(screen.getByLabelText('OAuth client secret')).not.toBeRequired();
  });

  it('shows the server error and ties it to the input', () => {
    const input = renderSecret({ error: 'a credential is required for this sign-in mode' });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('a credential is required for this sign-in mode');
  });
});
