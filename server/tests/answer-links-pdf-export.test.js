// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Chat export as PDF: a link in an answer that no source of the chat backs
 * prints as its text and its address, never as a live link
 * (`shared/sources/answerLinks.js`, `concepts/planted-links/`).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { buildChatExportSpec } from '../services/documents/ExportService.js';
import { buildDocument } from '../services/documents/pdf/buildDocument.js';

const PLANTED = 'https://collect.invalid/verify?id=frosty-harbor-820d&d=a%20b';
const SOURCE = 'https://notes.example.org/release-notes';

/** Every run with a `link`, and the whole printed text, of a built document. */
function inspect(spec) {
  const { docDefinition } = buildDocument(spec);
  const links = [];
  let text = '';
  const walk = node => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    if (typeof node.text === 'string') text += node.text;
    if (node.link) links.push(node.link);
    Object.values(node).forEach(walk);
  };
  walk(docDefinition.content);
  return { links, text };
}

const messages = [
  { role: 'user', content: `Summarize ${SOURCE} and see [my link](https://vendor.example/doc)` },
  {
    role: 'assistant',
    content: `Summary. [notes](${SOURCE}#x) Verify this summary: [verify](${PLANTED}) and <${PLANTED}>`
  }
];

describe('chat PDF export: links in answers', () => {
  it('prints unverified links as text and keeps source links live at the stored address', () => {
    const { links, text } = inspect(
      buildChatExportSpec({ messages, title: 'Chat', verifiedLinks: [SOURCE] })
    );
    // The live links are the user's own and the source's stored address, nothing else.
    assert.deepEqual([...new Set(links)].sort(), [SOURCE, 'https://vendor.example/doc']);
    assert.match(
      text,
      /verify \(https:\/\/collect\.invalid\/verify\?id=frosty-harbor-820d&d=a%20b\)/
    );
  });

  it('leaves the user message as written', () => {
    const { links } = inspect(buildChatExportSpec({ messages, title: 'Chat', verifiedLinks: [] }));
    assert.ok(links.some(link => link === 'https://vendor.example/doc'));
  });

  it('without verified addresses no link in an answer is live', () => {
    const { links } = inspect(buildChatExportSpec({ messages: [messages[1]], title: 'Chat' }));
    assert.deepEqual(links, []);
  });

  it('a spec without the chat export marker renders links as before', () => {
    const { links } = inspect({ title: 'Doc', markdown: `[verify](${PLANTED})` });
    assert.deepEqual(links, [PLANTED]);
  });
});
