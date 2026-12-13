// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The server writes the resolved look into `<html data-look>` of index.html,
 * so a first visit paints in the IntraFind look before any script runs (#4220).
 * Only the two known looks reach the markup.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildIndexHtml } from '../services/pwa/PwaService.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-index-look-'));
const indexPath = path.join(dir, 'index.html');
fs.writeFileSync(
  indexPath,
  '<!doctype html>\n<html lang="en" translate="no">\n<head></head><body></body></html>'
);

after(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('buildIndexHtml: the look', () => {
  it('writes intrafind and classic onto <html>', () => {
    assert.match(
      buildIndexHtml(indexPath, { look: 'intrafind' }),
      /<html data-look="intrafind" lang="en"/
    );
    assert.match(
      buildIndexHtml(indexPath, { look: 'classic' }),
      /<html data-look="classic" lang="en"/
    );
  });

  it('writes nothing for no look or an unknown one', () => {
    assert.doesNotMatch(buildIndexHtml(indexPath, {}), /data-look/);
    assert.doesNotMatch(buildIndexHtml(indexPath, { look: '"><script>' }), /data-look|"><script>/);
  });
});
