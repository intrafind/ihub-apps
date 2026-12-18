// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * In `<ihub-app>` the browser storage is the host page's: a new iHub version
 * clears nothing, and iHub's token has a name of its own.
 */
import fs from 'node:fs';
import path from 'node:path';

const mockFetchUIConfig = jest.fn(async () => ({}));
jest.mock('../../../client/src/api', () => ({
  fetchUIConfig: (...args) => mockFetchUIConfig(...args)
}));

import { setElementEmbed } from '../../../client/src/utils/elementEmbed';
import { authTokenKey } from '../../../client/src/utils/authTokenKey';
import { initializeForceRefresh } from '../../../client/src/utils/forceRefresh';

beforeEach(() => {
  localStorage.clear();
  mockFetchUIConfig.mockClear();
});

test("iHub's own page checks for a new version and keeps the token's name", async () => {
  await initializeForceRefresh();
  expect(mockFetchUIConfig).toHaveBeenCalled();
  expect(authTokenKey()).toBe('authToken');
});

describe('in a host page', () => {
  beforeAll(() => setElementEmbed());

  test('a new iHub version clears nothing', async () => {
    localStorage.setItem('ihub-refresh-salt', 'old');
    localStorage.setItem('hostSettings', '1');
    mockFetchUIConfig.mockResolvedValueOnce({ computedRefreshSalt: 'new' });
    await initializeForceRefresh();
    expect(localStorage.getItem('hostSettings')).toBe('1');
    expect(mockFetchUIConfig).not.toHaveBeenCalled();
  });

  test("the token has a name of iHub's own", () => {
    expect(authTokenKey()).toBe('ihub.authToken');
  });
});

test('no module names the token itself', () => {
  const src = path.resolve(__dirname, '../../../client/src');
  const offenders = fs
    .readdirSync(src, { recursive: true })
    .filter(file => /\.jsx?$/.test(file))
    .filter(file =>
      /localStorage\.\w+\(\s*['"`]authToken/.test(fs.readFileSync(path.join(src, file), 'utf8'))
    );
  expect(offenders).toEqual([]);
});
