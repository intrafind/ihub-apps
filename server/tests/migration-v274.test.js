// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V274 specs — the shipped header brand, logo text, apps list title and
 * PWA short name become translation references.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { up, precondition, version } from '../migrations/V274__brand_product_name_references.js';

let baseDir;

function makeCtx(dir) {
  return {
    fileExists: async rel =>
      fs
        .stat(path.join(dir, rel))
        .then(() => true)
        .catch(() => false),
    readJson: async rel => JSON.parse(await fs.readFile(path.join(dir, rel), 'utf8')),
    writeJson: async (rel, data) => {
      await fs.writeFile(path.join(dir, rel), JSON.stringify(data, null, 2), 'utf8');
    },
    log: () => {},
    warn: () => {}
  };
}

async function runWith(ui) {
  const dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
  await fs.mkdir(path.join(dir, 'config'), { recursive: true });
  await fs.writeFile(path.join(dir, 'config/ui.json'), JSON.stringify(ui), 'utf8');
  const ctx = makeCtx(dir);
  await up(ctx);
  const first = JSON.parse(await fs.readFile(path.join(dir, 'config/ui.json'), 'utf8'));
  await up(ctx); // idempotent
  const second = JSON.parse(await fs.readFile(path.join(dir, 'config/ui.json'), 'utf8'));
  assert.deepEqual(second, first);
  return first;
}

const both = text => ({ en: text, de: text });

describe('migration V274 — the brand texts refer to the product name keys', () => {
  before(async () => {
    baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'v274-'));
  });
  after(async () => {
    await fs.rm(baseDir, { recursive: true, force: true });
  });

  it('has version 274', () => assert.equal(version, '274'));

  it('needs a ui.json', async () => {
    assert.equal(await precondition({ fileExists: async () => false }), false);
  });

  it('replaces the shipped texts', async () => {
    const ui = await runWith({
      header: {
        titleLight: both('iHub'),
        titleBold: both(' Apps'),
        logo: { url: '/icons/apps-svg-logo.svg', alt: both('iHub Apps Logo') }
      },
      appsList: { title: both('iHub Apps') },
      pwa: { name: '$t(product.name)', shortName: 'iHub' }
    });
    assert.deepEqual(ui.header.titleLight, both('$t(product.nameShort)'));
    assert.deepEqual(ui.header.titleBold, both(' $t(product.nameAdditive)'));
    assert.deepEqual(ui.header.logo.alt, both('$t(product.name) Logo'));
    assert.equal(ui.header.logo.url, '/icons/apps-svg-logo.svg');
    assert.deepEqual(ui.appsList.title, both('$t(product.name)'));
    assert.equal(ui.pwa.shortName, '$t(product.nameShort)');
  });

  it('keeps texts an admin wrote', async () => {
    const ui = await runWith({
      header: { titleLight: { en: 'Acme', de: 'iHub' }, titleBold: both(' AI') },
      appsList: { title: both('Our assistants') },
      pwa: { shortName: 'Acme' }
    });
    assert.deepEqual(ui.header.titleLight, { en: 'Acme', de: 'iHub' });
    assert.deepEqual(ui.header.titleBold, both(' AI'));
    assert.deepEqual(ui.appsList.title, both('Our assistants'));
    assert.equal(ui.pwa.shortName, 'Acme');
  });

  it('leaves an install without these texts alone', async () => {
    const ui = await runWith({ title: both('$t(product.name)') });
    assert.deepEqual(ui, { title: both('$t(product.name)') });
  });
});
