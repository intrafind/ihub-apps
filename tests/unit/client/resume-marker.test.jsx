// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The marker of an answer continued after a server restart is part of the
 * stored answer: a reopened chat shows it as the live one did.
 */
import { transformStoredMessage } from '../../../client/src/features/chat/hooks/useChatMessages';
import en from '../../../shared/i18n/en.json';
import de from '../../../shared/i18n/de.json';

jest.mock('../../../client/src/utils/debugLog', () => ({
  __esModule: true,
  debugLog: () => {}
}));

describe('the resume marker of a stored answer', () => {
  it('comes back from the stored message', () => {
    const marker = { attempt: 2, reason: 'pickup', at: '2026-11-30T10:25:00.000Z' };
    const message = transformStoredMessage({
      id: 'm1',
      role: 'assistant',
      content: 'The whole answer.',
      resumedAfterRestart: marker
    });
    expect(message.resumedAfterRestart).toEqual(marker);
    expect(
      transformStoredMessage({ id: 'm2', role: 'assistant', content: 'x' }).resumedAfterRestart
    ).toBeUndefined();
  });

  it('names the time as the time it continued, in en and de', () => {
    expect(en.pages.appChat.resumedAfterRestart).toMatch(/^Continued at \{\{time\}\} after/);
    expect(de.pages.appChat.resumedAfterRestart).toMatch(/^Um \{\{time\}\} fortgesetzt, nachdem/);
  });

  it('says another server process continued it after a takeover, in en and de', () => {
    expect(en.pages.appChat.resumedAfterTakeover).toMatch(
      /^Continued at \{\{time\}\} by another server process/
    );
    expect(de.pages.appChat.resumedAfterTakeover).toMatch(
      /^Um \{\{time\}\} von einem anderen Serverprozess fortgesetzt/
    );
    for (const text of [
      en.pages.appChat.resumedAfterTakeover,
      de.pages.appChat.resumedAfterTakeover
    ]) {
      expect(text).not.toMatch(/\b(worker|lease|job)\b/i);
    }
  });
});
