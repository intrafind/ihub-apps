// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** The form field a refused request names, by the first member its error points to. */
const FIELD_OF_PATH = {
  title: 'text',
  text: 'text',
  link: 'url',
  audience: 'groups',
  startsAt: 'from',
  endsAt: 'until'
};

/**
 * The fields the server refused, from the `errors` of a `VALIDATION_FAILED`
 * answer (JSON pointers such as `/endsAt`), each with a message the admin can act on.
 *
 * @returns {Object<string, string>|null} by field, or null when none is named
 */
export function fieldErrorsOf(error, t) {
  const data = error?.originalError?.response?.data || error?.response?.data;
  if (data?.code !== 'VALIDATION_FAILED' || !Array.isArray(data.errors)) return null;
  const messages = {
    text: t('admin.announcements.errors.text', 'Write a text in at least one language.'),
    url: t(
      'admin.announcements.errors.url',
      'Use a path that starts with / or an address that starts with https://.'
    ),
    groups: t('admin.announcements.errors.groups', 'Choose at least one group.'),
    from: t('admin.announcements.errors.time', 'Enter a valid date and time.'),
    until: t('admin.announcements.errors.until', 'Choose an end after the start.')
  };
  const out = {};
  for (const entry of data.errors) {
    const member = typeof entry?.pointer === 'string' ? entry.pointer.split('/')[1] : null;
    const field = FIELD_OF_PATH[member];
    if (!field || out[field]) continue;
    // An end before the start comes without a Zod code; a malformed end with one.
    out[field] = field === 'until' && entry.code !== 'INVALID' ? messages.from : messages[field];
  }
  return Object.keys(out).length > 0 ? out : null;
}
