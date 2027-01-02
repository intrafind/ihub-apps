// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The page of a switch-over counts the lines of the report before anything is imported, so the
 * client reads every page of it.
 */
const mockCall = jest.fn();
jest.mock('../../../client/src/api/adminApi.js', () => ({
  makeAdminApiCall: (...args) => mockCall(...args)
}));

const { fetchSwitchOverReport } = require('../../../client/src/api/switchOversAdminApi');

beforeEach(() => mockCall.mockReset());

test('a report comes whole, page by page', async () => {
  const page = (items, nextCursor) => ({
    data: { totals: { accounted: 3 }, language: 'de', items, nextCursor }
  });
  mockCall.mockResolvedValueOnce(page([{ what: 'a' }, { what: 'b' }], 'next/1'));
  mockCall.mockResolvedValueOnce(page([{ what: 'c' }], null));
  await expect(fetchSwitchOverReport('run-1', 'de')).resolves.toEqual({
    totals: { accounted: 3 },
    language: 'de',
    items: [{ what: 'a' }, { what: 'b' }, { what: 'c' }]
  });
  expect(mockCall.mock.calls.map(([path]) => path)).toEqual([
    '/admin/switch-overs/run-1/report?lang=de&limit=1000',
    '/admin/switch-overs/run-1/report?lang=de&limit=1000&cursor=next%2F1'
  ]);
});
