// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Plain links and "Back to Home" of the app inside `<ihub-app>` stay on the host's page. */
import { act, fireEvent, render, screen } from '@testing-library/react';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => fallback ?? key, i18n: { language: 'en' } })
}));

// The real module: Jest cannot parse its `import.meta`, so it is read as a script.
jest.mock('../../../client/src/utils/runtimeBasePath', () => {
  const source = require('node:fs')
    .readFileSync(`${__dirname}/../../../client/src/utils/runtimeBasePath.js`, 'utf8')
    .replace('import.meta.env.DEV', 'false')
    .replace(/^import .*$/gm, '')
    .replace(/^export /gm, '');
  const { isElementEmbed } = require('../../../client/src/utils/elementEmbed');
  return new Function('isElementEmbed', `${source}\nreturn { buildAppHref, buildPath };`)(
    isElementEmbed
  );
});

const { setElementEmbed } = require('../../../client/src/utils/elementEmbed');
const { buildAppHref } = require('../../../client/src/utils/runtimeBasePath');
const ErrorBoundary = require('../../../client/src/shared/components/ErrorBoundary').default;

test("on iHub's own page a link is a path", () => {
  expect(buildAppHref('/apps/x')).toBe('/apps/x');
});

describe('in a host page', () => {
  beforeAll(() => setElementEmbed());
  beforeEach(() => window.history.replaceState(null, '', '/portal?tab=1#/apps/x'));

  test("a link keeps the host's address and changes the hash", () => {
    expect(buildAppHref('/apps/y')).toBe(`${window.location.origin}/portal?tab=1#/apps/y`);
  });

  test('"Back to Home" opens the start page of the app and clears the error', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    function Page() {
      if (window.location.hash === '#/apps/x') throw new Error('broken page');
      return <p>start page</p>;
    }
    render(
      <ErrorBoundary>
        <Page />
      </ErrorBoundary>
    );
    await act(async () => {
      fireEvent.click(screen.getByText('Back to Home'));
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    expect(window.location.pathname + window.location.search).toBe('/portal?tab=1');
    expect(window.location.hash).toBe('#/');
    expect(screen.getByText('start page')).toBeTruthy();
    error.mockRestore();
  });
});
