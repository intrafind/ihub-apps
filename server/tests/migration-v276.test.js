// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V276 specs — iHub 5.8 moves contents/config/ui.json to the
 * IntraFind look (#4229). The rules themselves are tested row by row in
 * intrafind-look-migration.test.js; this file tests the migration around
 * them: it runs only with a ui.json, writes only when something changes,
 * logs what it does, and does nothing a second time.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { description, precondition, up, version } from '../migrations/V276__intrafind_look.js';

const UI = 'config/ui.json';

/** The 5.x shipped theme (server/defaults/config/ui.json before iHub 5.8). */
const RELEASE_THEME = {
  primaryColor: '#4f46e5',
  primaryDark: '#4338ca',
  accentColor: '#10b981',
  backgroundColor: '#f5f7f8',
  surfaceColor: '#ffffff',
  textColor: '#1a1a2e',
  textMutedColor: '#6b7280',
  darkMode: {
    primaryColor: '#4f46e5',
    backgroundColor: '#1a1a2e',
    surfaceColor: '#16213e',
    textColor: '#f5f5f5',
    textMutedColor: '#a0a0a0'
  }
};

let dir;

function makeCtx() {
  const ctx = {
    logs: [],
    writes: 0,
    fileExists: async rel =>
      fs
        .stat(path.join(dir, rel))
        .then(() => true)
        .catch(() => false),
    readJson: async rel => JSON.parse(await fs.readFile(path.join(dir, rel), 'utf8')),
    writeJson: async (rel, data) => {
      ctx.writes += 1;
      await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
      await fs.writeFile(path.join(dir, rel), JSON.stringify(data, null, 2), 'utf8');
    },
    log: message => ctx.logs.push(message),
    warn: message => ctx.logs.push(message)
  };
  return ctx;
}

async function writeUi(data) {
  await fs.mkdir(path.join(dir, 'config'), { recursive: true });
  await fs.writeFile(path.join(dir, UI), JSON.stringify(data, null, 2), 'utf8');
}

const readUi = async () => JSON.parse(await fs.readFile(path.join(dir, UI), 'utf8'));

/** Runs the migration like the runner: precondition, then up. */
async function run(ctx = makeCtx()) {
  if (await precondition(ctx)) await up(ctx);
  return ctx;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'v276-'));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('V276 intrafind_look', () => {
  it('has its version and description', () => {
    assert.equal(version, '276');
    assert.equal(description, 'intrafind_look');
  });

  it('skips an install without a ui.json', async () => {
    const ctx = makeCtx();
    assert.equal(await precondition(ctx), false);
  });

  it('removes the stock theme of a 5.x install, which then shows the IntraFind look', async () => {
    await writeUi({ title: { en: 'iHub' }, theme: structuredClone(RELEASE_THEME) });
    const ctx = await run();
    assert.equal(ctx.writes, 1);
    assert.deepEqual(await readUi(), { title: { en: 'iHub' }, theme: {} });
    assert.ok(ctx.logs.some(line => line.includes('Removed the stock value theme.primaryColor')));
    assert.ok(ctx.logs.some(line => line.includes('now uses the IntraFind look')));
  });

  it('keeps changed colours and does not write when nothing else changes', async () => {
    await writeUi({ theme: { primaryColor: '#003557' } });
    const ctx = await run();
    assert.equal(ctx.writes, 0);
    assert.deepEqual(await readUi(), { theme: { primaryColor: '#003557' } });
    assert.ok(ctx.logs.some(line => line.includes('Kept the customised theme.primaryColor')));
  });

  it('copies a changed header colour into the primary colour', async () => {
    await writeUi({ header: { defaultColor: '#a01010' }, theme: structuredClone(RELEASE_THEME) });
    await run();
    const ui = await readUi();
    assert.equal(ui.theme.primaryColor, '#a01010');
    assert.equal(ui.header.defaultColor, '#a01010');
  });

  it('starts an install with custom CSS on Classic and keeps the CSS', async () => {
    const css = 'header { background: navy; }';
    await writeUi({ customStyles: { css }, theme: structuredClone(RELEASE_THEME) });
    const ctx = await run();
    const ui = await readUi();
    assert.equal(ui.theme.look, 'classic');
    assert.equal(ui.theme.lookSetBy, 'migration');
    assert.equal(ui.customStyles.css, css);
    assert.ok(ctx.logs.some(line => line.includes('theme.look is now "classic"')));
  });

  it('keeps IntraFind an admin chose (nightly, demo), also with custom CSS', async () => {
    const before = { theme: { look: 'intrafind' }, customStyles: { css: 'header {}' } };
    await writeUi(before);
    const ctx = await run();
    assert.equal(ctx.writes, 0);
    assert.deepEqual(await readUi(), before);
  });

  it('keeps a Classic look an admin chose', async () => {
    await writeUi({ theme: { look: 'classic' } });
    const ctx = await run();
    assert.equal(ctx.writes, 0);
    assert.deepEqual(await readUi(), { theme: { look: 'classic' } });
  });

  it('keeps Classic indigo when an install with custom CSS also changed the header colour', async () => {
    await writeUi({
      header: { defaultColor: '#a01010' },
      customStyles: { css: '.x { color: red; }' },
      theme: structuredClone(RELEASE_THEME)
    });
    await run();
    const ui = await readUi();
    assert.equal(ui.theme.look, 'classic');
    assert.equal(ui.theme.primaryColor, undefined);
    assert.equal(ui.theme.cssVariables?.['ih-primary'], undefined);
    assert.equal(ui.header.defaultColor, '#a01010');
  });

  it('changes nothing on a second run', async () => {
    await writeUi({
      header: { defaultColor: '#a01010' },
      customStyles: { css: '.x { color: red; }' },
      theme: structuredClone(RELEASE_THEME)
    });
    await run();
    const first = await readUi();
    const second = await run();
    assert.equal(second.writes, 0);
    assert.deepEqual(await readUi(), first);
  });

  it('leaves the shipped iHub 5.8 defaults as they are', async () => {
    const defaults = JSON.parse(
      await fs.readFile(
        path.join(import.meta.dirname, '..', 'defaults', 'config', 'ui.json'),
        'utf8'
      )
    );
    await writeUi(defaults);
    const ctx = await run();
    assert.equal(ctx.writes, 0);
    assert.equal(defaults.theme.look, undefined);
  });
});
