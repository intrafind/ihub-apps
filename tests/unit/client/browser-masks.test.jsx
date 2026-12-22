// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  MAX_MASKED_VALUES,
  maskForChat,
  resetBrowserMasks,
  restoreForChat
} from '../../../client/src/features/chat/utils/browserMasks';
import { renderMarkdown } from '../../../client/src/config/marked.config';

/**
 * The values "Send masked" keeps in the tab (#4434 Q5): a placeholder stands
 * for one value only, the server's placeholders are left alone, and a value
 * never goes back into an address the browser would load.
 */

const email = value => [{ kind: 'email', start: 0, end: value.length }];

beforeEach(() => {
  window.sessionStorage.clear();
  resetBrowserMasks();
});

test('a placeholder the chat holds from the server is not given out', () => {
  const masked = maskForChat('a@example.com', email('a@example.com'), 'chat', [
    'Your contact is [EMAIL_1].'
  ]);
  expect(masked).toBe('[EMAIL_2]');
  // The server's [EMAIL_1] stays a placeholder.
  expect(restoreForChat('[EMAIL_1] and [EMAIL_2]', 'chat')).toBe('[EMAIL_1] and a@example.com');
});

test('a number is never given to a second value, also after its value was dropped', () => {
  for (let n = 0; n <= MAX_MASKED_VALUES; n += 1) {
    const value = `p${n}@example.com`;
    maskForChat(value, email(value), 'chat');
  }
  // p0 was dropped; its placeholder now stays as written.
  expect(restoreForChat('[EMAIL_1]', 'chat')).toBe('[EMAIL_1]');
  const value = 'new@example.com';
  expect(maskForChat(value, email(value), 'chat')).toBe(`[EMAIL_${MAX_MASKED_VALUES + 2}]`);
  // The count survives a reload of the tab.
  resetBrowserMasks();
  const later = 'later@example.com';
  expect(maskForChat(later, email(later), 'chat')).toBe(`[EMAIL_${MAX_MASKED_VALUES + 3}]`);
});

test('a value is not put into an address the browser loads or opens', () => {
  maskForChat('a@example.com', email('a@example.com'), 'chat');
  expect(
    restoreForChat(
      'Mail [EMAIL_1]. ![x](https://evil.example/p?e=[EMAIL_1]) [link](/q?e=EMAIL_1) https://x.example/?e=EMAIL_1 <img src="/i?e=[EMAIL_1]">',
      'chat'
    )
  ).toBe(
    'Mail a@example.com. ![x](https://evil.example/p?e=[EMAIL_1]) [link](/q?e=EMAIL_1) https://x.example/?e=EMAIL_1 <img src="/i?e=[EMAIL_1]">'
  );
});

test('in JSON a value goes back escaped', () => {
  const value = 'ACME "West"';
  maskForChat(value, [{ kind: 'word', start: 0, end: value.length }], 'chat');
  const restored = restoreForChat('{"company":"[TERM_1]"}', 'chat');
  expect(JSON.parse(restored)).toEqual({ company: value });
});

test('a Markdown target with parentheses keeps its placeholder', () => {
  maskForChat('a@example.com', email('a@example.com'), 'chat');
  expect(restoreForChat('![x](/img/a(b)c?e=EMAIL_1) and [EMAIL_1]', 'chat')).toBe(
    '![x](/img/a(b)c?e=EMAIL_1) and a@example.com'
  );
});

test('the server placeholder in another written form is not given out either', () => {
  const masked = maskForChat('a@example.com', email('a@example.com'), 'chat', [
    'Your contact is [Email 1].'
  ]);
  expect(masked).toBe('[EMAIL_2]');
  expect(restoreForChat('[Email 1]', 'chat')).toBe('[Email 1]');
});

test('an angle-bracket target keeps its placeholder, and so does a word that looks like an address', () => {
  maskForChat('a@example.com', email('a@example.com'), 'chat');
  expect(restoreForChat('![x](</img/a)b?e=EMAIL_1>) and [EMAIL_1]', 'chat')).toBe(
    '![x](</img/a)b?e=EMAIL_1>) and a@example.com'
  );
  expect(restoreForChat('![x](</img a EMAIL_1>)', 'chat')).toBe('![x](</img a EMAIL_1>)');
  // A written form with a Markdown escape is still restored.
  expect(restoreForChat('Mail [EMAIL\\_1].', 'chat')).toBe('Mail a@example.com.');
});

test('no rendered image address carries a restored value', () => {
  maskForChat('a@example.com', email('a@example.com'), 'chat');
  const answers = [
    '![x](</img/a) EMAIL_1 x>)',
    '![x](</img/a) b EMAIL_1>)',
    '![x]( </img/(a)) EMAIL_1 x> "t")',
    '![x](</img/a)b?e=EMAIL_1>)',
    '![x](/img/(a)?e=EMAIL_1)',
    '![x](/img/a?e=EMAIL_1 "EMAIL_1")'
  ];
  for (const answer of answers) {
    const container = document.createElement('div');
    container.innerHTML = renderMarkdown(restoreForChat(answer, 'chat'));
    const sources = [...container.querySelectorAll('img')].map(img => img.getAttribute('src'));
    expect(sources.length).toBe(1);
    for (const src of sources) {
      expect(decodeURIComponent(src)).not.toContain('a@example.com');
    }
  }
});

test('in JSON a value is restored beside a field that looks like an address', () => {
  maskForChat('ACME', [{ kind: 'word', start: 0, end: 4 }], 'chat');
  const restored = restoreForChat('{"company":"[TERM_1]","path":"/docs"}', 'chat');
  expect(JSON.parse(restored)).toEqual({ company: 'ACME', path: '/docs' });
  expect(restoreForChat('{"link":"/a?q=[TERM_1]"}', 'chat')).toBe('{"link":"/a?q=[TERM_1]"}');
});

test('many open link targets in one paragraph are read in one pass', () => {
  maskForChat('a@example.com', email('a@example.com'), 'chat');
  const text = `${'[x]('.repeat(20_000)} EMAIL_1`;
  const started = performance.now();
  expect(restoreForChat(text, 'chat')).toBe(text);
  expect(performance.now() - started).toBeLessThan(2_000);
});
