// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { renderMarkdown } from '../../../client/src/config/marked.config';

test('a placeholder nobody put back shows as written, not as a vanished tag', () => {
  const host = document.createElement('div');
  host.innerHTML = renderMarkdown("Write to <pii type='email' id='1'/> today.");
  expect(host.textContent).toContain("Write to <pii type='email' id='1'/> today.");
  expect(host.querySelector('pii')).toBeNull();
});

test('a placeholder on a line of its own shows as written, and other HTML stays HTML', () => {
  const host = document.createElement('div');
  host.innerHTML = renderMarkdown('<pii type="iban" id="2"></pii>\n\n<b>bold</b>');
  expect(host.textContent).toContain('<pii type="iban" id="2"></pii>');
  expect(host.querySelector('b')?.textContent).toBe('bold');
});
