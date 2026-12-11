// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import en from '../../../shared/i18n/en.json';
import de from '../../../shared/i18n/de.json';

/**
 * Every string of the tools section of scheduled tasks (`scheduledTasks.tools`)
 * exists in English and German, with the same placeholders. The client falls
 * back to English for a missing German key without a word, so nothing else
 * would notice.
 */

/** Strings that read the same in both languages. */
const SAME_IN_BOTH = new Set(['actionsButton']);

function leaves(node, prefix = '') {
  return Object.entries(node).flatMap(([key, value]) =>
    value && typeof value === 'object'
      ? leaves(value, `${prefix}${key}.`)
      : [[`${prefix}${key}`, value]]
  );
}

const lookup = (messages, key) => key.split('.').reduce((node, part) => node?.[part], messages);
const placeholders = text => [...text.matchAll(/\{\{(\w+)\}\}/g)].map(match => match[1]).sort();

const english = leaves(en.scheduledTasks.tools);

describe('scheduled task tools strings', () => {
  it('has the same keys in both languages', () => {
    expect(
      leaves(de.scheduledTasks.tools)
        .map(([key]) => key)
        .sort()
    ).toEqual(english.map(([key]) => key).sort());
  });

  it.each(english)('%s is translated into German', (key, text) => {
    const german = lookup(de.scheduledTasks.tools, key);
    expect(typeof text).toBe('string');
    expect(text).not.toBe('');
    expect(typeof german).toBe('string');
    expect(german).not.toBe('');
    if (!SAME_IN_BOTH.has(key)) expect(german).not.toBe(text);
    expect(placeholders(german)).toEqual(placeholders(text));
  });
});
