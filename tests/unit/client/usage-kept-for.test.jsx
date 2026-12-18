// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

/**
 * What a person is told about how long their chats are kept: the "Kept for"
 * card on Settings → Usage, from `retention` of `GET /api/usage/me`, and the
 * deletion date a chat shows once it is close.
 */

jest.mock('react-i18next', () => {
  const translate = (key, defaultValue, options) => {
    const opts = typeof defaultValue === 'object' ? defaultValue : options || {};
    let text =
      typeof defaultValue === 'string'
        ? defaultValue
        : opts.count === 1
          ? opts.defaultValue_one
          : opts.defaultValue_other || key;
    for (const [name, value] of Object.entries(opts)) {
      text = text.replace(`{{${name}}}`, String(value));
    }
    return text;
  };
  const i18n = { language: 'en' };
  return { useTranslation: () => ({ t: translate, i18n }) };
});

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const usage = { current: null };
jest.mock('../../../client/src/shared/hooks/useMyUsage', () => ({
  __esModule: true,
  default: () => ({ data: usage.current, error: null, loading: false, refresh: () => {} })
}));

import UsagePage from '../../../client/src/features/settings/pages/UsagePage';
import { formatDeletionDate, upcomingDeletion } from '../../../client/src/utils/chatDeletion';

const base = {
  buckets: [],
  models: [],
  apps: [],
  files: { limit: null, usedBytes: 1024, fileCount: 1 }
};

describe('the Kept for card', () => {
  it('names each period in words', () => {
    usage.current = {
      ...base,
      retention: {
        history: true,
        keptChatsDays: 365,
        maxChats: 500,
        temporaryChatsHours: 24,
        originalFilesDays: 14
      }
    };
    render(<UsagePage />);
    expect(screen.getByTestId('usage-kept-for-chats')).toHaveTextContent(
      '365 days after the last message'
    );
    expect(screen.getByTestId('usage-kept-for-temporary')).toHaveTextContent(
      '24 hours after the last message'
    );
    expect(screen.getByTestId('usage-kept-for-originals')).toHaveTextContent(
      '14 days, then only their text is kept'
    );
    expect(screen.getByTestId('usage-kept-for-max')).toHaveTextContent('newest 500 chats');
  });

  it('says forever, and leaves out what does not apply', () => {
    usage.current = {
      ...base,
      files: { limit: null, usedBytes: null, fileCount: null },
      retention: {
        history: true,
        keptChatsDays: 0,
        maxChats: 0,
        temporaryChatsHours: 1,
        originalFilesDays: 0
      }
    };
    render(<UsagePage />);
    expect(screen.getByTestId('usage-kept-for-chats')).toHaveTextContent('Until you delete them');
    expect(screen.getByTestId('usage-kept-for-temporary')).toHaveTextContent(
      '1 hour after the last message'
    );
    expect(screen.queryByTestId('usage-kept-for-originals')).toBeNull();
    expect(screen.queryByTestId('usage-kept-for-max')).toBeNull();
  });

  it('without a history, says every chat is temporary', () => {
    usage.current = {
      ...base,
      retention: {
        history: false,
        keptChatsDays: 90,
        maxChats: 500,
        temporaryChatsHours: 24,
        originalFilesDays: 0
      }
    };
    render(<UsagePage />);
    expect(screen.queryByTestId('usage-kept-for-chats')).toBeNull();
    expect(screen.getByTestId('usage-kept-for-temporary')).toHaveTextContent(
      'Chats24 hours after the last message'
    );
    expect(screen.queryByTestId('usage-kept-for-max')).toBeNull();
  });

  it('is not shown without retention', () => {
    usage.current = { ...base, retention: null };
    render(<UsagePage />);
    expect(screen.queryByTestId('usage-kept-for')).toBeNull();
  });
});

describe('the deletion date of a chat', () => {
  const now = Date.parse('2026-12-17T12:00:00.000Z');
  const day = 24 * 60 * 60 * 1000;

  it('appears 14 days ahead, as a warning in the last 3', () => {
    expect(upcomingDeletion(new Date(now + 15 * day).toISOString(), now)).toBeNull();
    expect(upcomingDeletion(new Date(now + 10 * day).toISOString(), now)).toEqual({
      at: new Date(now + 10 * day),
      urgent: false
    });
    expect(upcomingDeletion(new Date(now + 2 * day).toISOString(), now).urgent).toBe(true);
  });

  it('shows a date already passed as today, and nothing without one', () => {
    expect(upcomingDeletion(new Date(now - day).toISOString(), now).at).toEqual(new Date(now));
    expect(upcomingDeletion(null, now)).toBeNull();
    expect(upcomingDeletion('not a date', now)).toBeNull();
  });

  it('writes the year only when it is not this one', () => {
    expect(formatDeletionDate(new Date('2026-12-24T12:00:00Z'), 'en', now)).toBe('Dec 24');
    expect(formatDeletionDate(new Date('2027-01-12T12:00:00Z'), 'en', now)).toBe('Jan 12, 2027');
  });
});
