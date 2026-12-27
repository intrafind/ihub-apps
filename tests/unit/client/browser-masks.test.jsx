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
    "Your contact is <pii type='email' id='1'/>."
  ]);
  expect(masked).toBe("<pii type='email' id='2'/>");
  // The server's <pii type='email' id='1'/> stays a placeholder.
  expect(restoreForChat("<pii type='email' id='1'/> and <pii type='email' id='2'/>", 'chat')).toBe(
    "<pii type='email' id='1'/> and a@example.com"
  );
});

test('a number is never given to a second value, also after its value was dropped', () => {
  for (let n = 0; n <= MAX_MASKED_VALUES; n += 1) {
    const value = `p${n}@example.com`;
    maskForChat(value, email(value), 'chat');
  }
  // p0 was dropped; its placeholder now stays as written.
  expect(restoreForChat("<pii type='email' id='1'/>", 'chat')).toBe("<pii type='email' id='1'/>");
  const value = 'new@example.com';
  expect(maskForChat(value, email(value), 'chat')).toBe(
    `<pii type='email' id='${MAX_MASKED_VALUES + 2}'/>`
  );
  // The count survives a reload of the tab.
  resetBrowserMasks();
  const later = 'later@example.com';
  expect(maskForChat(later, email(later), 'chat')).toBe(
    `<pii type='email' id='${MAX_MASKED_VALUES + 3}'/>`
  );
});

test('a value is not put into an address the browser loads or opens', () => {
  maskForChat('a@example.com', email('a@example.com'), 'chat');
  expect(
    restoreForChat(
      "Mail <pii type='email' id='1'/>. ![x](https://evil.example/p?e=<pii type='email' id='1'/>) [link](/q?e=%3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E) https://x.example/?e=%3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E <img src=\"/i?e=<pii type='email' id='1'/>\">",
      'chat'
    )
  ).toBe(
    "Mail a@example.com. ![x](https://evil.example/p?e=<pii type='email' id='1'/>) [link](/q?e=%3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E) https://x.example/?e=%3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E <img src=\"/i?e=<pii type='email' id='1'/>\">"
  );
});

test('in JSON a value goes back escaped', () => {
  const value = 'ACME "West"';
  maskForChat(value, [{ kind: 'word', start: 0, end: value.length }], 'chat');
  const restored = restoreForChat('{"company":"<pii type=\'term\' id=\'1\'/>"}', 'chat');
  expect(JSON.parse(restored)).toEqual({ company: value });
});

test('a Markdown target with parentheses keeps its placeholder', () => {
  maskForChat('a@example.com', email('a@example.com'), 'chat');
  expect(
    restoreForChat(
      "![x](/img/a(b)c?e=%3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E) and <pii type='email' id='1'/>",
      'chat'
    )
  ).toBe('![x](/img/a(b)c?e=%3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E) and a@example.com');
});

test('the server placeholder in another written form is not given out either', () => {
  const masked = maskForChat('a@example.com', email('a@example.com'), 'chat', [
    'Your contact is <pii type="Email" id="1" />.'
  ]);
  expect(masked).toBe("<pii type='email' id='2'/>");
  expect(restoreForChat('<pii type="Email" id="1" />', 'chat')).toBe('<pii type="Email" id="1" />');
});

test('an angle-bracket target keeps its placeholder, and so does a word that looks like an address', () => {
  maskForChat('a@example.com', email('a@example.com'), 'chat');
  expect(
    restoreForChat(
      "![x](</img/a)b?e=%3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E>) and <pii type='email' id='1'/>",
      'chat'
    )
  ).toBe('![x](</img/a)b?e=%3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E>) and a@example.com');
  expect(
    restoreForChat('![x](</img a %3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E>)', 'chat')
  ).toBe('![x](</img a %3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E>)');
  // A written form with a Markdown escape is still restored.
  expect(restoreForChat("Mail \\<pii type='email' id='1'/\\>.", 'chat')).toBe(
    'Mail a@example.com.'
  );
});

test('no rendered image address carries a restored value', () => {
  maskForChat('a@example.com', email('a@example.com'), 'chat');
  const answers = [
    '![x](</img/a) %3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E x>)',
    '![x](</img/a) b %3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E>)',
    '![x]( </img/(a)) %3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E x> "t")',
    '![x](</img/a)b?e=%3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E>)',
    '![x](/img/(a)?e=%3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E)',
    '![x](/img/a?e=%3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E "%3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E")'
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
  const restored = restoreForChat(
    '{"company":"<pii type=\'term\' id=\'1\'/>","path":"/docs"}',
    'chat'
  );
  expect(JSON.parse(restored)).toEqual({ company: 'ACME', path: '/docs' });
  expect(restoreForChat('{"link":"/a?q=<pii type=\'term\' id=\'1\'/>"}', 'chat')).toBe(
    '{"link":"/a?q=<pii type=\'term\' id=\'1\'/>"}'
  );
});

test('many open link targets in one paragraph are read in one pass', () => {
  maskForChat('a@example.com', email('a@example.com'), 'chat');
  const text = `${'[x]('.repeat(20_000)} %3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E`;
  const started = performance.now();
  expect(restoreForChat(text, 'chat')).toBe(text);
  expect(performance.now() - started).toBeLessThan(2_000);
});
