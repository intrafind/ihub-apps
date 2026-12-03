// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A user's file served from the application's origin must not run as a document:
 * an HTML, XHTML or SVG upload gets a sandboxing Content-Security-Policy, other
 * types are served as before.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractMimeEssence,
  extractMimeType,
  isActiveDocumentType,
  servedContentType,
  setUserFileContentType
} from '../utils/activeContentHeaders.js';
import { servedMediaType } from '../services/artifacts/artifactPolicy.js';

function fakeResponse() {
  const headers = {};
  return {
    headers,
    setHeader(name, value) {
      headers[name.toLowerCase()] = value;
    }
  };
}

describe('isActiveDocumentType', () => {
  it('recognises the types a browser runs as a document, with parameters and any case', () => {
    for (const type of [
      'text/html',
      'TEXT/HTML; charset=utf-8',
      'application/xhtml+xml',
      'image/svg+xml',
      'text/xml',
      'Application/XML; charset=utf-8',
      'text/example+xml',
      'application/rss+xml; charset=utf-8',
      'text/plain, text/html',
      'text/xsl',
      'multipart/x-mixed-replace; boundary=frame'
    ]) {
      assert.equal(isActiveDocumentType(type), true, type);
    }
  });

  it('leaves passive types and non-strings alone', () => {
    for (const type of ['application/pdf', 'image/png', 'text/plain; charset=utf-8', '', null]) {
      assert.equal(isActiveDocumentType(type), false, String(type));
    }
  });
});

describe('extractMimeEssence', () => {
  it('drops the HTTP whitespace (tab, LF, CR, space) after the subtype, and only that', () => {
    assert.equal(extractMimeEssence('text/html \t\r\n'), 'text/html');
    assert.equal(extractMimeEssence('TEXT/HTML \t ; charset=utf-8'), 'text/html');
    assert.equal(extractMimeEssence('text/html\n, image/png \t'), 'image/png');
    // Whitespace before or inside the subtype makes the type invalid.
    assert.equal(extractMimeEssence('text/ html'), null);
    assert.equal(extractMimeEssence('text/ht ml; charset=utf-8'), null);
    // A vertical tab or a form feed is not HTTP whitespace: the subtype keeps it and is invalid.
    assert.equal(extractMimeEssence('text/html\v; charset=utf-8'), null);
    assert.equal(extractMimeEssence('text/html\f; charset=utf-8'), null);
  });

  it('reads a value with a 100,000-character run of spaces that is not at the end (no backtracking)', () => {
    // A trailing-whitespace regex tries every start inside such a run: quadratic
    // in its length, which this value would make take minutes. The value comes
    // from a header an outside system sends.
    const run = ' '.repeat(100_000);
    assert.equal(extractMimeEssence(`text/html${run}x`), null);
    assert.equal(extractMimeEssence(`text/html${run}x; charset=utf-8`), null);
    assert.equal(extractMimeEssence(`${run}x`), null);
    assert.equal(extractMimeEssence(`text/html${run}; charset=utf-8`), 'text/html');
    assert.equal(extractMimeEssence(`text/plain${run}x, text/html`), 'text/html');
  });
});

describe('extractMimeType (WHATWG Fetch, "extract a MIME type")', () => {
  // The examples of the Fetch standard, one header value each (the standard's
  // separate headers are combined with ", ", as a server receives them).
  it('Given the examples of the standard, when the type is extracted, then the charset follows the last essence', () => {
    for (const [value, essence, charset] of [
      ['text/plain;charset=gbk, text/html', 'text/html', null],
      ['text/html;charset=gbk;a=b, text/html;x=y', 'text/html', 'gbk'],
      ['text/html;charset=gbk, x/x, text/html;x=y', 'text/html', null],
      ['text/html, cannot-parse', 'text/html', null],
      ['text/html, */*', 'text/html', null],
      ['text/html, ', 'text/html', null]
    ]) {
      assert.deepEqual(extractMimeType(value), { essence, charset }, value);
    }
  });

  it('Given a later entry of the same essence that names its own charset, when the type is extracted, then that charset wins', () => {
    assert.deepEqual(extractMimeType('text/plain;charset=gbk, text/plain;charset=utf-8'), {
      essence: 'text/plain',
      charset: 'utf-8'
    });
  });

  it('Given charset parameters as the standard parses them, when the type is extracted, then quotes, case, duplicates and empty values are read as a browser does', () => {
    for (const [value, charset] of [
      ['text/plain; charset="utf-8"', 'utf-8'],
      ['text/plain; charset="a\\"b"', 'a"b'],
      ['text/plain; CHARSET=GBK; charset=x', 'GBK'],
      ['text/plain; charset=gbk \t; a=b', 'gbk'],
      ['text/plain; charset=', null],
      ['text/plain; charset=""', ''],
      ['text/plain; charset', null],
      ['text/plain; ch@rset=gbk', null]
    ]) {
      assert.deepEqual(extractMimeType(value), { essence: 'text/plain', charset }, value);
    }
    assert.equal(extractMimeType('nonsense'), null);
    assert.equal(extractMimeType(42), null);
  });

  it('Given long runs in the parameters, when the type is extracted, then it is read in one pass', () => {
    const run = 100_000;
    assert.deepEqual(extractMimeType(`text/plain${';'.repeat(run)}charset=gbk`), {
      essence: 'text/plain',
      charset: 'gbk'
    });
    assert.deepEqual(extractMimeType(`text/plain; charset="${'\\a'.repeat(run)}`), {
      essence: 'text/plain',
      charset: 'a'.repeat(run)
    });
    // An unquoted value runs to the next `;`; a space is a quoted-string token code point.
    assert.deepEqual(extractMimeType(`text/plain; charset=gbk${' '.repeat(run)}x`), {
      essence: 'text/plain',
      charset: `gbk${' '.repeat(run)}x`
    });
    assert.deepEqual(extractMimeType(`text/plain; charset=gbk${' '.repeat(run)}`), {
      essence: 'text/plain',
      charset: 'gbk'
    });
  });
});

describe('extractMimeType, the whitespace around an entry', () => {
  it('Given a list whose last entry ends in a non-breaking space, when the type is extracted, then that entry is invalid and skipped, as Fetch skips it', () => {
    assert.deepEqual(extractMimeType('text/plain;charset=gbk, image/png\u00a0'), {
      essence: 'text/plain',
      charset: 'gbk'
    });
    assert.deepEqual(extractMimeType('text/plain;charset=gbk, \u00a0image/png'), {
      essence: 'text/plain',
      charset: 'gbk'
    });
    assert.equal(extractMimeType('image/png\u00a0'), null);
  });

  it('Given a list whose last entry ends in HTTP whitespace, when the type is extracted, then that entry still wins', () => {
    for (const value of [
      'text/plain;charset=gbk, image/png ',
      'text/plain;charset=gbk,\timage/png\t',
      'text/plain;charset=gbk, image/png\r\n'
    ]) {
      assert.deepEqual(extractMimeType(value), { essence: 'image/png', charset: null }, value);
    }
  });
});

describe('servedContentType', () => {
  it('Given a list whose last entry ends in a non-breaking space, when it is served, then the earlier valid type is sent; with a trailing space the last one is', () => {
    assert.equal(
      servedContentType('text/plain;charset=gbk, image/png\u00a0'),
      'text/plain;charset=gbk'
    );
    assert.equal(servedContentType('text/plain;charset=gbk, image/png '), 'image/png');
  });

  it('Given a list whose browser-selected type is multipart, when it is served, then the boundary of that entry is sent with it', () => {
    assert.equal(
      servedContentType('application/octet-stream, multipart/mixed; boundary=report'),
      'multipart/mixed;boundary=report'
    );
    assert.equal(
      servedContentType('text/plain, multipart/form-data; boundary="a b"'),
      'multipart/form-data;boundary="a b"'
    );
    // An active multipart type keeps its boundary too; it is still sandboxed.
    const replace = servedContentType('text/plain, multipart/x-mixed-replace; boundary=frame');
    assert.equal(replace, 'multipart/x-mixed-replace;boundary=frame');
    assert.equal(isActiveDocumentType(replace), true);
    // Only the selected entry's boundary: an earlier entry's is not carried over.
    assert.equal(
      servedContentType('multipart/mixed; boundary=old, multipart/mixed'),
      'multipart/mixed'
    );
  });

  it('Given a list whose passive type inherits a charset, when it is served, then the charset is sent with the type', () => {
    assert.equal(servedContentType('text/plain;charset=gbk, text/plain'), 'text/plain;charset=gbk');
    assert.equal(
      servedContentType('text/plain; charset="utf-8", text/plain'),
      'text/plain;charset=utf-8'
    );
    assert.equal(
      servedContentType('text/plain;charset="a b", text/plain'),
      'text/plain;charset="a b"'
    );
  });

  it('Given a list, when the browser would take an active type or no charset, then the essence alone is sent', () => {
    assert.equal(servedContentType('text/plain, text/html'), 'text/html');
    assert.equal(servedContentType('text/html;charset=gbk, text/html'), 'text/html');
    assert.equal(servedContentType('text/plain;charset=gbk, text/html'), 'text/html');
    assert.equal(servedContentType('text/plain, image/png'), 'image/png');
  });

  it('Given one type, or none that is valid, when it is served, then it is sent as given or as `application/octet-stream`', () => {
    assert.equal(servedContentType(' text/plain; charset=gbk '), 'text/plain; charset=gbk');
    assert.equal(servedContentType('nonsense'), 'application/octet-stream');
    assert.equal(servedContentType(undefined), 'application/octet-stream');
  });
});

describe('setUserFileContentType', () => {
  it('sandboxes an uploaded HTML file', () => {
    const res = fakeResponse();
    setUserFileContentType(res, servedMediaType('text/html'));
    assert.equal(res.headers['content-type'], 'text/html');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.match(res.headers['content-security-policy'], /\bsandbox\b/);
    assert.doesNotMatch(res.headers['content-security-policy'], /allow-scripts/);
  });

  it('sandboxes an uploaded SVG file', () => {
    const res = fakeResponse();
    setUserFileContentType(res, 'image/svg+xml');
    assert.match(res.headers['content-security-policy'], /\bsandbox\b/);
  });

  it('sandboxes an uploaded XML file, which runs as XHTML when it uses that namespace', () => {
    const res = fakeResponse();
    setUserFileContentType(res, 'text/xml');
    assert.match(res.headers['content-security-policy'], /\bsandbox\b/);
  });

  it('adds no policy to a PDF, which a sandbox would stop the browser from showing', () => {
    const res = fakeResponse();
    setUserFileContentType(res, servedMediaType('application/pdf'));
    assert.equal(res.headers['content-type'], 'application/pdf');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['content-security-policy'], undefined);
  });
});
