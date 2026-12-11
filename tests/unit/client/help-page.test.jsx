// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

/**
 * Help (`/help`) shows the user pages in the documentation viewer while the `help` feature is on,
 * and the normal not-found page when an admin has turned it off.
 */

let mockPlatform;

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key) })
}));
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => mockPlatform
}));
jest.mock('../../../client/src/features/admin/components/docs/DocsViewer', () => ({
  __esModule: true,
  default: ({ source, title }) => (
    <p>
      viewer {title} {source.routeBase} {source.homePage}
    </p>
  )
}));
jest.mock('../../../client/src/features/admin/components/docs/docsSource', () => ({
  HELP_DOCS_SOURCE: { routeBase: '/help', homePage: 'user-guide.md', scrollerId: 'help-content' }
}));
jest.mock('../../../client/src/pages/error/NotFound', () => ({
  __esModule: true,
  default: () => <p>not found</p>
}));
jest.mock('../../../client/src/shared/components/LoadingSpinner', () => ({
  __esModule: true,
  default: () => <p>loading</p>
}));

const HelpPage = require('../../../client/src/features/help/pages/HelpPage').default;

test('shows the user guide in the Help viewer while Help is on', () => {
  mockPlatform = { isLoading: false, platformConfig: { featuresMap: { help: true } } };
  render(<HelpPage />);
  expect(screen.getByText('viewer Help /help user-guide.md')).toBeInTheDocument();
  expect(document.getElementById('help-content')).toBeInTheDocument();
});

test('is on when the server does not list the feature', () => {
  mockPlatform = { isLoading: false, platformConfig: {} };
  render(<HelpPage />);
  expect(screen.getByText(/viewer Help/)).toBeInTheDocument();
});

test('shows the not-found page when Help is off', () => {
  mockPlatform = { isLoading: false, platformConfig: { featuresMap: { help: false } } };
  render(<HelpPage />);
  expect(screen.getByText('not found')).toBeInTheDocument();
  expect(screen.queryByText(/viewer/)).not.toBeInTheDocument();
});

test('waits for the platform config', () => {
  mockPlatform = { isLoading: true, platformConfig: {} };
  render(<HelpPage />);
  expect(screen.getByText('loading')).toBeInTheDocument();
});
