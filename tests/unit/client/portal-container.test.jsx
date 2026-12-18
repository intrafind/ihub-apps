// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Dialogs render their portal into PortalContainerContext: `document.body` on
 * iHub's own pages, the `<ihub-app>` element in a host page, where the
 * package's scoped CSS applies (mountApp.jsx, embed/embedApp.jsx).
 */
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
// Icon pulls in runtimeBasePath (import.meta), which jest can't load.
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const ConfirmDialog = require('../../../client/src/shared/components/ConfirmDialog').default;
const {
  PortalContainerProvider
} = require('../../../client/src/shared/contexts/PortalContainerContext');

const dialog = (
  <ConfirmDialog
    isOpen
    title="Delete chat?"
    message="It is gone for good."
    onConfirm={() => {}}
    onDeny={() => {}}
  />
);

afterEach(() => {
  document.body.innerHTML = '';
});

test('without a provider the dialog renders into document.body', () => {
  render(dialog);
  expect(screen.getByRole('alertdialog').closest('ihub-app')).toBeNull();
});

test('with a provider the dialog renders into the given element', () => {
  const element = document.createElement('ihub-app');
  document.body.append(element);
  render(<PortalContainerProvider container={element}>{dialog}</PortalContainerProvider>);
  expect(element).toContainElement(screen.getByRole('alertdialog'));
});
