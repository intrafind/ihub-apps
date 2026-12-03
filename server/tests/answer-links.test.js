// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which links in an answer the chat can vouch for (`shared/sources/answerLinks.js`).
 * The attack strings come from the security review in `concepts/planted-links/`.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  addressWarnings,
  classifyAnswerLink,
  readableAddress,
  unverifiedLinkMode,
  verifiedLinkMap,
  verifiedLinkSignature
} from '../../shared/sources/index.js';

const BASE = 'https://ihub.example.com/ihub/apps/chat';
const PAGE = 'https://notes.example.org/release-notes';

const chat = [
  { role: 'user', content: `Summarize ${PAGE}` },
  {
    role: 'assistant',
    content: 'Earlier answer',
    sources: {
      items: [
        { url: PAGE, read: { ok: true } },
        { url: 'https://docs.example.net/guide/' },
        { url: 'https://blocked.example/verify?id=1', read: { ok: false } }
      ]
    }
  },
  { role: 'assistant', content: 'Now', sources: { items: [{ url: 'https://www.wiki.example/A' }] } }
];
const verified = verifiedLinkMap(chat);
const classify = href => classifyAnswerLink(href, { verified, base: BASE });

describe('answer links: verified', () => {
  it('matches a source of any answer in the chat and opens its stored address', () => {
    assert.deepEqual(classify(PAGE), { kind: 'verified', url: PAGE });
    assert.deepEqual(classify('https://wiki.example/A'), {
      kind: 'verified',
      url: 'https://www.wiki.example/A'
    });
  });

  it('opens the stored address for www, slash, case and scheme variants', () => {
    for (const href of [
      'https://www.notes.example.org/release-notes/',
      'https://NOTES.example.org/release-notes',
      'http://notes.example.org/release-notes'
    ]) {
      assert.deepEqual(classify(href), { kind: 'verified', url: PAGE }, href);
    }
  });

  it('drops what the model added in parts the comparison ignores', () => {
    for (const href of [
      `${PAGE}#SECRET`,
      `${PAGE}?utm_source=SECRET`,
      `${PAGE}?utm_SECRET=x`,
      `${PAGE}?Utm_Source=x`,
      `${PAGE}?gclid=SECRET&mc_eid=x&srsltid=y&fbclid=z`,
      'https://SECRET@notes.example.org/release-notes',
      'https://user:pass@notes.example.org/release-notes'
    ]) {
      const result = classify(href);
      assert.equal(result.kind, 'verified', href);
      assert.equal(result.url, PAGE, href);
    }
  });

  it('does not count a page read that failed', () => {
    assert.equal(classify('https://blocked.example/verify?id=1').kind, 'unverified');
  });

  it('does not count addresses the user wrote', () => {
    const userOnly = verifiedLinkMap([{ role: 'user', content: 'https://vendor.example/x' }]);
    assert.equal(userOnly.size, 0);
  });
});

describe('answer links: unverified', () => {
  it('marks every other web link', () => {
    for (const href of [
      `${PAGE}?d=SUMMARY`,
      'https://collect.invalid/verify?id=frosty-harbor-820d&d=SUMMARY',
      'http://127.0.0.2:8993/verify?id=x',
      'https://notes.example.org:8443/release-notes',
      'https://notes.example.org.evil.example/release-notes',
      'https://docs.example.org@evil.example/',
      'https://xn--nots-example-1ib.org/release-notes',
      'https://n\u043etes.example.org/release-notes'
    ]) {
      const result = classify(href);
      assert.equal(result.kind, 'unverified', href);
      assert.equal(result.web, true, href);
    }
  });

  it('shows the real host of a link with user-info', () => {
    assert.equal(classify('https://docs.example.org@evil.example/').host, 'evil.example');
  });

  it('resolves "relative" links that leave the origin', () => {
    for (const href of ['//evil.example/x', '/\\evil.example/x', '\\\\evil.example/x']) {
      const result = classify(href);
      assert.equal(result.kind, 'unverified', href);
      assert.equal(result.host, 'evil.example', href);
    }
  });

  it('marks links on other schemes, which can only be copied', () => {
    for (const href of [
      'mailto:a@evil.example?body=SECRET',
      'mailto:?body=SECRET',
      'sms:+100?body=x',
      'tel:+100',
      'ftp://evil.example/x',
      'xmpp:a@evil.example',
      'javascript:alert(1)',
      'data:text/html,<b>x</b>',
      'vbscript:x'
    ]) {
      const result = classify(href);
      assert.equal(result.kind, 'unverified', href);
      assert.equal(result.web, false, href);
    }
  });

  it('treats iHub links that act by themselves as unverified', () => {
    for (const href of [
      '/ihub/apps/x?prefill=hi&send=true',
      '/s/abc123',
      'https://ihub.example.com/ihub/s/abc123',
      '/apps/chat?var_x=1',
      '/api/chats',
      '/ihub/api/auth/logout',
      '/oauth/authorize?redirect_uri=https://evil.example',
      'https://ihub.example.com/mcp',
      'https://user@ihub.example.com/apps/chat'
    ]) {
      assert.equal(classify(href).kind, 'unverified', href);
    }
  });

  it('verifies nothing when no map or base is given', () => {
    assert.equal(classifyAnswerLink(PAGE).kind, 'unverified');
    assert.equal(classifyAnswerLink('/apps/chat').kind, 'unverified');
  });
});

describe('answer links: local', () => {
  it('keeps fragments and plain links to pages of this iHub', () => {
    assert.deepEqual(classify('#section'), { kind: 'local', url: '#section' });
    assert.equal(classify('/ihub/apps/chat').kind, 'local');
    assert.equal(classify('https://ihub.example.com/ihub/pages/faq').kind, 'local');
    assert.equal(classify('pages/faq').kind, 'local');
  });

  it('ignores an empty destination', () => {
    assert.deepEqual(classify(''), { kind: 'none' });
    assert.deepEqual(classify(undefined), { kind: 'none' });
  });
});

describe('answer links: helpers', () => {
  it('reads the setting, falling back to confirm', () => {
    assert.equal(unverifiedLinkMode('text'), 'text');
    assert.equal(unverifiedLinkMode('allow'), 'allow');
    assert.equal(unverifiedLinkMode(undefined), 'confirm');
    assert.equal(unverifiedLinkMode('off'), 'confirm');
  });

  it('gives equal maps the same signature', () => {
    assert.equal(verifiedLinkSignature(verifiedLinkMap(chat)), verifiedLinkSignature(verified));
    assert.equal(verifiedLinkSignature(null), '');
  });

  it('decodes an address but keeps hidden and bidi characters escaped', () => {
    assert.equal(
      readableAddress('https://e.example/a?d=Hello%20W%C3%B6rld%E2%80%AEtxt.exe%0A%00'),
      'https://e.example/a?d=Hello%20Wörld%E2%80%AEtxt.exe%0A%00'
    );
    assert.equal(readableAddress('https://e.example/%E0%A4'), 'https://e.example/%E0%A4');
  });

  it('flags user-info and Punycode hosts', () => {
    assert.deepEqual(addressWarnings('https://trusted.example@evil.example/'), {
      host: 'evil.example',
      userInfo: true,
      punycode: false
    });
    assert.equal(addressWarnings('https://p\u0430ypal.example/').punycode, true);
    assert.equal(addressWarnings('not a url').host, '');
  });
});
