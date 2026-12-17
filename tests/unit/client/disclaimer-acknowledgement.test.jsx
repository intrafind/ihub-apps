// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  DISCLAIMER_STORAGE_KEY,
  DISCLAIMER_PENDING_KEY,
  DISCLAIMER_SYNCED_KEY,
  acknowledgeDisclaimer,
  isDisclaimerAcknowledged,
  nextDisclaimerVersion,
  rememberPendingAcknowledgement,
  resolveSignedInAcknowledgement
} from '../../../client/src/utils/disclaimerAcknowledgement';

/** The popup is asked again when the admin raises the version. */
describe('disclaimer acknowledgement', () => {
  beforeEach(() => window.localStorage.clear());

  it('asks a new visitor', () => {
    expect(isDisclaimerAcknowledged({ version: '1.0' })).toBe(false);
  });

  it('accepts the version that was confirmed and asks again for the next one', () => {
    acknowledgeDisclaimer({ version: '1.0' });
    expect(isDisclaimerAcknowledged({ version: '1.0' })).toBe(true);
    expect(isDisclaimerAcknowledged({ version: '1.1' })).toBe(false);
  });

  it('counts a browser that confirmed before versions were stored as having seen the current one', () => {
    window.localStorage.setItem(DISCLAIMER_STORAGE_KEY, 'true');
    expect(isDisclaimerAcknowledged({ version: '1.0' })).toBe(true);
    expect(isDisclaimerAcknowledged({ version: '1.1' })).toBe(false);
  });

  it('works for a disclaimer without a version', () => {
    acknowledgeDisclaimer({});
    expect(isDisclaimerAcknowledged({})).toBe(true);
  });
});

describe('nextDisclaimerVersion', () => {
  it.each([
    ['3', '4'],
    ['1.0', '1.1'],
    ['v9', 'v10'],
    ['', '2'],
    [undefined, '2'],
    ['draft', '2']
  ])('%j → %s', (version, expected) => {
    expect(nextDisclaimerVersion(version)).toBe(expected);
  });
});

/** A signed-in user's acceptance is the server's record; the browser follows it. */
describe('resolveSignedInAcknowledgement', () => {
  const disclaimer = { version: '1.0' };
  const server = (state, acknowledge = jest.fn().mockResolvedValue({})) => ({
    fetchState: jest.fn().mockResolvedValue(state),
    acknowledge
  });
  const stored = acknowledged => ({ enabled: true, version: '1.0', stored: true, acknowledged });

  beforeEach(() => window.localStorage.clear());

  it('is not asked in a new browser when the account accepted it', async () => {
    expect(await resolveSignedInAcknowledgement(disclaimer, server(stored(true)))).toBe(true);
    expect(window.localStorage.getItem(DISCLAIMER_STORAGE_KEY)).toBe('1.0');
  });

  it('is asked when the account has not accepted it', async () => {
    expect(await resolveSignedInAcknowledgement(disclaimer, server(stored(false)))).toBe(false);
  });

  it('hands an acceptance from before the server kept it to the server once', async () => {
    acknowledgeDisclaimer(disclaimer);
    const api = server(stored(false));
    expect(await resolveSignedInAcknowledgement(disclaimer, api)).toBe(true);
    expect(api.acknowledge).toHaveBeenCalledWith({ version: '1.0' });
    expect(window.localStorage.getItem(DISCLAIMER_SYNCED_KEY)).toBe('1');

    // The next person who signs in here is asked: this browser no longer speaks for them.
    const next = server(stored(false));
    expect(await resolveSignedInAcknowledgement(disclaimer, next)).toBe(false);
    expect(next.acknowledge).not.toHaveBeenCalled();
  });

  it('sends an acceptance again that the server did not take, for the same user only', async () => {
    rememberPendingAcknowledgement('alice', disclaimer);
    acknowledgeDisclaimer(disclaimer);
    window.localStorage.setItem(DISCLAIMER_SYNCED_KEY, '1');

    // Someone else signs in here first: asked, nothing sent for them.
    const bob = server(stored(false));
    expect(await resolveSignedInAcknowledgement(disclaimer, { ...bob, userId: 'bob' })).toBe(false);
    expect(bob.acknowledge).not.toHaveBeenCalled();

    // The server fails again: still not asked, still pending.
    const down = server(stored(false), jest.fn().mockRejectedValue(new Error('503')));
    expect(await resolveSignedInAcknowledgement(disclaimer, { ...down, userId: 'alice' })).toBe(
      true
    );
    expect(window.localStorage.getItem(DISCLAIMER_PENDING_KEY)).toBe('alice:1.0');

    const alice = server(stored(false));
    expect(await resolveSignedInAcknowledgement(disclaimer, { ...alice, userId: 'alice' })).toBe(
      true
    );
    expect(alice.acknowledge).toHaveBeenCalledWith({ version: '1.0' });
    expect(window.localStorage.getItem(DISCLAIMER_PENDING_KEY)).toBeNull();
  });

  it('does not hand over an acceptance of an older version', async () => {
    acknowledgeDisclaimer({ version: '0.9' });
    const api = server(stored(false));
    expect(await resolveSignedInAcknowledgement(disclaimer, api)).toBe(false);
    expect(api.acknowledge).not.toHaveBeenCalled();
  });

  it('lets this browser decide when the server cannot', async () => {
    acknowledgeDisclaimer(disclaimer);
    const failing = { fetchState: jest.fn().mockRejectedValue(new Error('down')) };
    expect(await resolveSignedInAcknowledgement(disclaimer, failing)).toBe(true);
    window.localStorage.clear();
    expect(await resolveSignedInAcknowledgement(disclaimer, failing)).toBe(false);
    // No storage on the server, or another version than this page knows.
    expect(
      await resolveSignedInAcknowledgement(disclaimer, server({ ...stored(false), stored: false }))
    ).toBe(false);
    expect(
      await resolveSignedInAcknowledgement(disclaimer, server({ ...stored(true), version: '2' }))
    ).toBe(false);
  });
});
