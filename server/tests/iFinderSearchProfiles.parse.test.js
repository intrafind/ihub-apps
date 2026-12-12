// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `parseSearchProfiles` (server/services/integrations/iFinderSearchProfiles.js)
 * reads a user's default search profile from iFinder's `getconfiguration`
 * answer. iFinder marks it with `isDefault`; `default` (what an older stand-in
 * sent) is still read. Before slice S1a only `default` was read, so a default
 * marked the way iFinder marks it was lost and the first profile won (K12).
 */
const { parseSearchProfiles } = await import('../services/integrations/iFinderSearchProfiles.js');
const { answer } = await import('./golden/surfaces/ifinderStandIn.js');

const encode = id => Buffer.from(id, 'utf8').toString('base64');

function configuration(sources) {
  return { results: [{ sources }] };
}

describe('Given `getconfiguration` with `isDefault: true` on the second source, then that profile is the default', () => {
  test('`isDefault` on the second source makes it the default', () => {
    const profiles = parseSearchProfiles(
      configuration([
        { value: encode('standard'), name: 'Standard', isDefault: false },
        { value: encode('contracts'), name: 'Contracts', isDefault: true }
      ])
    );
    expect(profiles).toEqual([
      { id: 'standard', name: 'Standard', isDefault: false },
      { id: 'contracts', name: 'Contracts', isDefault: true }
    ]);
  });

  test('`default` on the second source is still read', () => {
    const profiles = parseSearchProfiles(
      configuration([
        { value: encode('standard'), name: 'Standard', default: false },
        { value: encode('contracts'), name: 'Contracts', default: true }
      ])
    );
    expect(profiles.map(profile => profile.isDefault)).toEqual([false, true]);
  });

  test('an explicit `isDefault` beats a `default` on the first source, and only one profile is the default', () => {
    const profiles = parseSearchProfiles(
      configuration([
        { value: encode('standard'), name: 'Standard', default: true },
        { value: encode('contracts'), name: 'Contracts', isDefault: true },
        { value: encode('archive'), name: 'Archive', isDefault: true }
      ])
    );
    expect(profiles.map(profile => profile.isDefault)).toEqual([false, true, false]);
  });

  test('a response that marks none keeps the first as the default', () => {
    const profiles = parseSearchProfiles(
      configuration([
        { value: encode('standard'), name: 'Standard' },
        { value: encode('contracts'), name: 'Contracts' }
      ])
    );
    expect(profiles.map(profile => profile.isDefault)).toEqual([true, false]);
  });

  test('the golden stand-in sends `isDefault`, and its default is read as the default', () => {
    const resultSet = {
      documents: [],
      queries: {},
      searchProfile: 'archiv',
      profiles: [
        { id: 'standard', name: 'Standard', default: false },
        { id: 'archiv', name: 'Archiv', default: true }
      ]
    };
    const reply = answer(resultSet, {
      method: 'GET',
      pathname: '/internal-api/v2/search',
      searchParams: new URLSearchParams({ action: 'getconfiguration' }),
      body: null
    });
    expect(reply.status).toBe(200);
    for (const source of reply.body.results[0].sources) {
      expect(source).toHaveProperty('isDefault');
      expect(source).not.toHaveProperty('default');
    }
    const profiles = parseSearchProfiles(reply.body);
    expect(profiles.find(profile => profile.isDefault)?.id).toBe('archiv');
  });
});
