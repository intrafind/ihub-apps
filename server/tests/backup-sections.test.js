// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What goes into a backup, who may take what other people wrote with them, and that a
 * restore replaces only what the file contains.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import express from 'express';
import request from 'supertest';

const contentsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-backup-sections-'));
process.env.CONTENTS_DIR = contentsDir;

const { default: registerBackupRoutes, stageAndSwapContents } =
  await import('../routes/admin/backup.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { BACKUP_SECTIONS, parseSections, sectionOf, sectionsOfArchive } =
  await import('../services/backup/backupSections.js');
const { RUNTIME_NAMESPACES, CONFIG_NAMESPACES } = await import('../storage/namespaces.js');

const ADMIN = { id: 'root', username: 'root', isAdmin: true, authMode: 'local' };
const GOVERNANCE = { ...ADMIN, isGovernance: true };

/** One file per section and corner, by its path below contents/. */
const FILES = {
  'config/platform.json': 'configuration',
  'apps/chat.json': 'configuration',
  'uploads/assets/logo.png': 'configuration',
  'agents/profiles/helper.json': 'configuration',
  '.migration-history.json': 'configuration',
  'config/users.json': 'users',
  '.encryption-key': 'keys',
  '.jwt-secret': 'keys',
  'data/audit-log/2026-12.jsonl': 'logs',
  'data/usage-daily/2026-12-24.json': 'logs',
  'data/chats/chat-1.json': 'content',
  'data/user-apps/app-1.json': 'content',
  'data/something-new/x.json': 'content',
  'uploads/people/report.pdf': 'content',
  'agents/memory/helper.json': 'content'
};
const pathsOf = (...sections) => Object.keys(FILES).filter(file => sections.includes(FILES[file]));

function writeTree(root, files, text) {
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}
const readTree = root =>
  Object.fromEntries(
    fs
      .readdirSync(root, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => path.join(entry.parentPath, entry.name))
      .map(file => [
        path.relative(root, file).split(path.sep).join('/'),
        fs.readFileSync(file, 'utf8')
      ])
      .filter(([file]) => !file.startsWith('.backups/'))
  );

let caller;
let app;
before(async () => {
  app = express();
  app.use((req, res, next) => {
    req.user = caller;
    next();
  });
  await registerBackupRoutes(app);
  app.use(errorHandler);
});
beforeEach(() => {
  caller = ADMIN;
  fs.rmSync(contentsDir, { recursive: true, force: true });
  writeTree(contentsDir, Object.keys(FILES), 'live');
});
after(() => fs.rmSync(contentsDir, { recursive: true, force: true }));

const download = include =>
  request(app)
    .get('/api/admin/backup/export')
    .query(include === undefined ? {} : { include })
    .buffer(true)
    .parse((res, done) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    });

async function archiveOf(include) {
  const res = await download(include);
  assert.equal(res.status, 200, res.body.toString());
  const zip = await JSZip.loadAsync(res.body);
  return {
    files: Object.keys(zip.files)
      .filter(name => name.startsWith('contents/'))
      .map(name => name.slice('contents/'.length))
      .filter(name => name in FILES)
      .toSorted(),
    metadata: JSON.parse(await zip.file('backup-metadata.json').async('string'))
  };
}

describe('the sections of a backup', () => {
  it('puts each file into one section, and an unknown store into the guarded one', () => {
    for (const [file, section] of Object.entries(FILES)) {
      assert.equal(sectionOf(file), section, file);
    }
  });

  it('counts every store of the running platform as content, and the configuration as such', () => {
    for (const namespace of Object.values(RUNTIME_NAMESPACES)) {
      assert.equal(sectionOf(`data/${namespace}/x.json`), 'content', namespace);
    }
    for (const { dir } of Object.values(CONFIG_NAMESPACES)) {
      assert.equal(sectionOf(`${dir}/x.json`), 'configuration', dir);
    }
  });

  it('follows a moved data folder and a moved user file', () => {
    const layout = { dataDir: 'store/data', usersFile: 'people/users.json' };
    assert.equal(sectionOf('store/data/chats/1.json', layout), 'content');
    assert.equal(sectionOf('people/users.json', layout), 'users');
    assert.equal(sectionOf('people/other.json', layout), 'configuration');
  });

  it('reads a list, takes everything without one, and refuses what it does not know', () => {
    assert.deepEqual(parseSections(undefined), [...BACKUP_SECTIONS]);
    assert.deepEqual(parseSections('keys, configuration'), ['configuration', 'keys']);
    for (const bad of ['', 'chats', 'keys,chats', ['keys', 'users']]) {
      assert.equal(parseSections(bad), null, JSON.stringify(bad));
    }
  });

  it('takes an archive without a list for complete, and one with a broken list for none', () => {
    assert.deepEqual(sectionsOfArchive(null), [...BACKUP_SECTIONS]);
    assert.deepEqual(sectionsOfArchive({ version: '1.0' }), [...BACKUP_SECTIONS]);
    assert.deepEqual(sectionsOfArchive({ sections: ['users'] }), ['users']);
    assert.equal(sectionsOfArchive({ sections: 'users' }), null);
    assert.equal(sectionsOfArchive({ sections: ['users', 'nonsense'] }), null);
  });
});

describe('the export', () => {
  it('holds the chosen parts and says what was left out', async () => {
    const { files, metadata } = await archiveOf('configuration,users');
    assert.deepEqual(files, pathsOf('configuration', 'users').toSorted());
    assert.deepEqual(metadata.sections, ['configuration', 'users']);
    assert.deepEqual(metadata.leftOut, ['keys', 'logs', 'content']);
  });

  it('refuses an admin what other people wrote, and never sends less than asked for', async () => {
    for (const include of [undefined, 'content', 'configuration,content']) {
      const res = await download(include);
      assert.equal(res.status, 403, String(include));
      assert.equal(JSON.parse(res.body).code, 'FORBIDDEN');
      assert.equal(res.headers['content-disposition'], undefined);
    }
  });

  it('gives a governance member everything', async () => {
    caller = GOVERNANCE;
    assert.deepEqual((await archiveOf()).files, Object.keys(FILES).toSorted());
  });

  it('answers an unknown part with 400', async () => {
    const res = await download('chats');
    assert.equal(res.status, 400);
    assert.equal(JSON.parse(res.body).code, 'BAD_REQUEST');
  });
});

describe('restoring a backup of some parts', () => {
  const swap = async (sections, archiveFiles) => {
    const extractRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-extract-'));
    const extractedContentsPath = path.join(extractRoot, 'contents');
    fs.mkdirSync(extractedContentsPath);
    writeTree(extractedContentsPath, archiveFiles, 'restored');
    try {
      return await stageAndSwapContents({
        contentsPath: contentsDir,
        extractedContentsPath,
        extractRoot,
        backupName: '2026-12-25T12-00-00-000Z',
        sections
      });
    } finally {
      fs.rmSync(extractRoot, { recursive: true, force: true });
    }
  };

  it('replaces those parts and leaves chats, users and keys as they are', async () => {
    const backup = await swap(['configuration'], ['config/platform.json', 'apps/new.json']);
    const now = readTree(contentsDir);
    assert.equal(now['config/platform.json'], 'restored');
    assert.equal(now['apps/new.json'], 'restored');
    assert.equal(now['apps/chat.json'], undefined, 'what the backup no longer has is gone');
    for (const file of pathsOf('users', 'keys', 'logs', 'content')) {
      assert.equal(now[file], 'live', file);
    }
    assert.deepEqual(
      Object.keys(readTree(backup)).toSorted(),
      pathsOf('configuration').toSorted(),
      'the replaced files are kept'
    );
  });

  it('ignores a file of a part the archive does not name', async () => {
    await swap(['configuration'], ['config/platform.json', 'config/users.json', '.jwt-secret']);
    const now = readTree(contentsDir);
    assert.equal(now['config/users.json'], 'live');
    assert.equal(now['.jwt-secret'], 'live');
  });

  it('replaces everything for an archive of everything', async () => {
    await swap([...BACKUP_SECTIONS], ['config/platform.json']);
    assert.deepEqual(readTree(contentsDir), { 'config/platform.json': 'restored' });
  });
});
