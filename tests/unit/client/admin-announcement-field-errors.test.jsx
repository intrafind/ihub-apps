// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { fieldErrorsOf } from '../../../client/src/features/admin/utils/announcementFieldErrors.js';

const t = (key, fallback) => `${key}|${fallback}`;
const refused = errors => ({ response: { data: { code: 'VALIDATION_FAILED', errors } } });

describe('the fields a refused announcement names', () => {
  it('maps each pointer to its form field, once', () => {
    const errors = fieldErrorsOf(
      refused([
        { pointer: '/text', code: 'custom', message: 'x' },
        { pointer: '/title/en', code: 'too_big', message: 'x' },
        { pointer: '/link/url', code: 'custom', message: 'x' },
        { pointer: '/audience/groups', code: 'too_small', message: 'x' },
        { pointer: '/startsAt', code: 'custom', message: 'x' }
      ]),
      t
    );
    expect(Object.keys(errors).sort()).toEqual(['from', 'groups', 'text', 'url']);
    expect(errors.text).toMatch(/^admin\.announcements\.errors\.text\|/);
    expect(errors.from).toMatch(/^admin\.announcements\.errors\.time\|/);
  });

  it('tells an end before the start from a malformed end', () => {
    const before = fieldErrorsOf(
      refused([{ pointer: '/endsAt', code: 'INVALID', message: 'x' }]),
      t
    );
    expect(before.until).toMatch(/^admin\.announcements\.errors\.until\|/);
    const malformed = fieldErrorsOf(
      refused([{ pointer: '/endsAt', code: 'custom', message: 'x' }]),
      t
    );
    expect(malformed.until).toMatch(/^admin\.announcements\.errors\.time\|/);
  });

  it('names no field for another refusal', () => {
    expect(fieldErrorsOf({ response: { data: { code: 'NOT_FOUND' } } }, t)).toBeNull();
    expect(fieldErrorsOf(refused([{ pointer: '/level', code: 'x', message: 'x' }]), t)).toBeNull();
    expect(fieldErrorsOf(new Error('offline'), t)).toBeNull();
  });
});
