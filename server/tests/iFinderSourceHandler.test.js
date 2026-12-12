// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import iFinder from '../tools/iFinder.js';
import IFinderHandler from '../sources/IFinderHandler.js';

/**
 * IFinderHandler tests
 *
 * The handler talks to iFinder through the `iFinder` tool wrapper (a plain
 * object export), so the network layer is stubbed by swapping the wrapper's
 * methods for the duration of each test.
 */

const user = { id: 'user-1', email: 'user@example.com' };
const chatId = 'chat-1';

const originals = {
  search: iFinder.search,
  getContent: iFinder.getContent,
  getMetadata: iFinder.getMetadata
};

function restore() {
  iFinder.search = originals.search;
  iFinder.getContent = originals.getContent;
  iFinder.getMetadata = originals.getMetadata;
}

describe('IFinderHandler', () => {
  let handler;

  beforeEach(() => {
    handler = new IFinderHandler();
  });

  afterEach(() => {
    restore();
  });

  describe('validateConfig', () => {
    it('accepts static config with documentId only', () => {
      assert.strictEqual(handler.validateConfig({ documentId: 'doc-1' }), true);
    });

    it('accepts static config with query only', () => {
      assert.strictEqual(handler.validateConfig({ query: 'manual' }), true);
    });

    it('does not require runtime context (user/chatId)', () => {
      // Stored source configs never contain user/chatId — they are injected
      // later by the SourceManager. validateConfig must not reject them.
      assert.strictEqual(handler.validateConfig({ query: 'manual' }), true);
    });

    it('rejects config without documentId and query', () => {
      assert.strictEqual(handler.validateConfig({}), false);
      assert.strictEqual(handler.validateConfig({ documentId: '  ', query: '' }), false);
      assert.strictEqual(handler.validateConfig(null), false);
    });
  });

  describe('loadContent - runtime requirements', () => {
    it('requires user', async () => {
      await assert.rejects(
        handler.loadContent({ documentId: 'doc-1', chatId }),
        /requires authenticated user/
      );
    });

    it('requires chatId', async () => {
      await assert.rejects(handler.loadContent({ documentId: 'doc-1', user }), /requires chatId/);
    });

    it('requires documentId or query', async () => {
      await assert.rejects(
        handler.loadContent({ user, chatId }),
        /requires either documentId or query/
      );
    });
  });

  describe('loadContent - single document mode', () => {
    it('loads content and metadata for a pinned document', async () => {
      iFinder.getContent = async params => {
        assert.strictEqual(params.documentId, 'doc-1');
        assert.strictEqual(params.user, user);
        assert.strictEqual(params.chatId, chatId);
        return {
          content: 'Document body',
          contentLength: 13,
          contentLengthFormatted: '13 characters',
          searchProfile: 'profile-1',
          truncated: false
        };
      };
      iFinder.getMetadata = async () => ({
        title: 'My Document',
        author: 'Alice',
        mimeType: 'application/pdf',
        url: 'https://ifinder.example.com/doc-1'
      });

      const result = await handler.loadContent({ documentId: 'doc-1', user, chatId });

      assert.strictEqual(result.content, 'Document body');
      assert.strictEqual(result.metadata.type, 'ifinder');
      assert.strictEqual(result.metadata.documentId, 'doc-1');
      assert.strictEqual(result.metadata.title, 'My Document');
      assert.strictEqual(result.metadata.link, 'https://ifinder.example.com/doc-1');
    });

    it('Given a document without a URL whose id holds spaces and query syntax, when it is loaded, then its fallback link carries the id as one encoded segment', async () => {
      const documentId = 'Release notes (draft) #2/3?';
      iFinder.getContent = async () => ({ content: 'Body', contentLength: 4 });
      iFinder.getMetadata = async () => ({ title: 'Release notes' });

      const result = await handler.loadContent({ documentId, user, chatId });

      assert.strictEqual(result.metadata.documentId, documentId);
      assert.strictEqual(
        result.metadata.link,
        'ifinder://document/Release%20notes%20(draft)%20%232%2F3%3F'
      );
      assert.strictEqual(
        new URL(result.metadata.link).pathname,
        '/Release%20notes%20(draft)%20%232%2F3%3F'
      );
    });
  });

  describe('loadContent - query mode', () => {
    it('loads up to maxResults documents for a query', async () => {
      const hits = [
        { id: 'doc-1', title: 'First', url: 'https://example.com/1' },
        { id: 'doc-2', title: 'Second', deepLink: 'https://example.com/2' },
        { id: 'doc-3', title: 'Third' }
      ];

      let searchParams = null;
      iFinder.search = async params => {
        searchParams = params;
        return { results: hits, totalFound: 42, searchProfile: 'profile-1' };
      };
      const loadedIds = [];
      iFinder.getContent = async params => {
        loadedIds.push(params.documentId);
        return {
          content: `Content of ${params.documentId}`,
          contentLength: 20,
          truncated: false
        };
      };

      const result = await handler.loadContent({ query: 'manual', maxResults: 3, user, chatId });

      assert.strictEqual(searchParams.maxResults, 3);
      assert.strictEqual(searchParams.query, 'manual');
      assert.deepStrictEqual(loadedIds.sort(), ['doc-1', 'doc-2', 'doc-3']);

      // All three documents wrapped individually
      assert.match(
        result.content,
        /<document id="doc-1" title="First" link="https:\/\/example.com\/1">/
      );
      assert.match(
        result.content,
        /<document id="doc-2" title="Second" link="https:\/\/example.com\/2">/
      );
      assert.match(result.content, /<document id="doc-3" title="Third">/);
      assert.match(result.content, /Content of doc-2/);

      assert.strictEqual(result.metadata.type, 'ifinder');
      assert.strictEqual(result.metadata.searchQuery, 'manual');
      assert.strictEqual(result.metadata.totalFound, 42);
      assert.strictEqual(result.metadata.loadedDocuments, 3);
      assert.strictEqual(result.metadata.documents.length, 3);
      assert.strictEqual(result.metadata.documents[0].documentId, 'doc-1');
    });

    it('continues when individual documents fail to load', async () => {
      iFinder.search = async () => ({
        results: [
          { id: 'doc-ok', title: 'Works' },
          { id: 'doc-broken', title: 'Broken' }
        ],
        totalFound: 2,
        searchProfile: 'profile-1'
      });
      iFinder.getContent = async ({ documentId }) => {
        if (documentId === 'doc-broken') {
          throw new Error('Access denied');
        }
        return { content: 'ok', contentLength: 2, truncated: false };
      };

      const result = await handler.loadContent({ query: 'manual', user, chatId });

      assert.strictEqual(result.metadata.loadedDocuments, 1);
      assert.strictEqual(result.metadata.failedDocuments.length, 1);
      assert.strictEqual(result.metadata.failedDocuments[0].documentId, 'doc-broken');
      assert.match(result.content, /<document id="doc-ok"/);
      assert.ok(!result.content.includes('doc-broken'));
    });

    it('answers an empty text when the query matches nothing (no matches now, K6)', async () => {
      iFinder.search = async () => ({ results: [], totalFound: 0 });

      const result = await handler.loadContent({ query: 'nothing', user, chatId });

      assert.strictEqual(result.content, '');
      assert.strictEqual(result.metadata.totalFound, 0);
      assert.strictEqual(result.metadata.loadedDocuments, 0);
      assert.deepStrictEqual(result.metadata.failedDocuments, []);
      // Not cached: the next read asks iFinder again.
      assert.strictEqual(handler.isCacheable(result), false);
    });

    it('throws when every matched document fails to load', async () => {
      iFinder.search = async () => ({
        results: [{ id: 'doc-1', title: 'First' }],
        totalFound: 1
      });
      iFinder.getContent = async () => {
        throw new Error('Access denied');
      };

      await assert.rejects(
        handler.loadContent({ query: 'manual', user, chatId }),
        /Failed to load the documents of this iFinder search/
      );
    });

    it('escapes attribute values in document wrappers', async () => {
      iFinder.search = async () => ({
        results: [{ id: 'doc-1', title: 'Says "hello" & <more>' }],
        totalFound: 1
      });
      iFinder.getContent = async () => ({ content: 'body', contentLength: 4, truncated: false });

      const result = await handler.loadContent({ query: 'manual', user, chatId });

      assert.match(result.content, /title="Says &quot;hello&quot; &amp; &lt;more&gt;"/);
    });
  });

  describe('searchDocuments', () => {
    it('returns one title for a document iFinder gives several', async () => {
      // #3532: a multi-valued title reached the project picker as a list.
      iFinder.search = async () => ({
        results: [
          {
            id: 'doc-1',
            title: ['', 'Rental contract', 'Contract'],
            mimeType: ['application/pdf'],
            url: ['https://dms.example/doc-1', 'https://mirror.example/doc-1'],
            filename: 'contract.pdf'
          },
          { id: 'doc-2', title: 'Notice letter' },
          { id: 'doc-3', title: [] }
        ]
      });

      const hits = await handler.searchDocuments({ query: 'contract', user, chatId });

      assert.strictEqual(hits[0].documentId, 'doc-1');
      assert.strictEqual(hits[0].title, 'Rental contract');
      assert.strictEqual(hits[0].mimeType, 'application/pdf');
      assert.strictEqual(hits[0].url, 'https://dms.example/doc-1');
      assert.strictEqual(hits[0].filename, 'contract.pdf');
      assert.strictEqual(hits[1].title, 'Notice letter');
      assert.strictEqual(hits[2].title, undefined);
    });
  });

  describe('getCacheKey', () => {
    it('differs per selection and per user', () => {
      const base = { query: 'manual', maxResults: 5, maxLength: 1000, user };
      const keyA = handler.getCacheKey(base);
      const keyB = handler.getCacheKey({ ...base, maxResults: 10 });
      const keyC = handler.getCacheKey({ ...base, user: { id: 'other' } });

      assert.notStrictEqual(keyA, keyB);
      assert.notStrictEqual(keyA, keyC);
    });
  });
});

describe('iFinderService.getMetadata document ID validation', () => {
  it('rejects IDs the one id rule refuses before any request is built', async () => {
    // documentId can arrive from model/tool parameters. The one iFinder id rule
    // (`utils/ifinderDocumentId.js`) refuses control characters, lone
    // surrogates, dot segments and ids over 1024 characters.
    const { default: iFinderService } = await import('../services/integrations/iFinderService.js');
    const original = iFinderService.search;
    const calls = [];
    iFinderService.search = async args => {
      calls.push(args);
      return { results: [] };
    };
    try {
      for (const bad of [
        '..',
        'tab\there',
        'line\nbreak',
        'nul\u0000',
        'a\ud800b',
        'x'.repeat(1025)
      ]) {
        await assert.rejects(
          iFinderService.getMetadata({ documentId: bad, user, chatId }),
          /Invalid document ID format/,
          `expected rejection for ${JSON.stringify(bad)}`
        );
      }
      assert.deepStrictEqual(calls, []);
    } finally {
      iFinderService.search = original;
    }
  });

  it('puts an ID with query syntax into the _id query quoted and escaped, so it cannot inject', async () => {
    // These ids were refused before the rule was widened (ids from iFinder's
    // Indexing API and Confluence Data Center hold such characters). They are
    // now sent as one phrase, escaped as iFinder's ParameterHelper.escapeSpecialChar
    // does, and a hit for another document is still reported as not found.
    const { default: iFinderService } = await import('../services/integrations/iFinderService.js');
    const original = iFinderService.search;
    const calls = [];
    iFinderService.search = async args => {
      calls.push(args);
      return { results: [{ id: 'another-document', title: 'Other' }] };
    };
    try {
      const cases = [
        ['doc" OR *:*', '_id:"doc\\" OR \\*\\:\\*"'],
        ['a"||*:*||"b', '_id:"a\\"\\|\\|\\*\\:\\*\\|\\|\\"b"'],
        ['a\\b', '_id:"a\\\\b"'],
        ['(a)', '_id:"\\(a\\)"'],
        ['doc id with spaces', '_id:"doc id with spaces"']
      ];
      for (const [id, query] of cases) {
        await assert.rejects(
          iFinderService.getMetadata({ documentId: id, user, chatId }),
          { status: 404, message: /^Document not found/ },
          `expected not found for ${JSON.stringify(id)}`
        );
        assert.strictEqual(calls.at(-1).query, query, `query for ${JSON.stringify(id)}`);
      }
    } finally {
      iFinderService.search = original;
    }
  });
});
