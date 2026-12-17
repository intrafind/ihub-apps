// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `POST /api/admin/skills/_import` (#4041): an administrator uploads a skill as
 * a zip in the multipart field `skill`, as Admin → Skills sends it. The test
 * posts real multipart requests through Express, so a route without a
 * multipart parser fails here.
 */

import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import JSZip from 'jszip';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-skill-import-'));
const contentsDir = path.join(baseDir, 'contents');
process.env.CONTENTS_DIR = contentsDir;
fsSync.mkdirSync(path.join(contentsDir, 'config'), { recursive: true });
fsSync.mkdirSync(path.join(contentsDir, 'skills'), { recursive: true });

const { default: configCache } = await import('../configCache.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: registerAdminSkillsRoutes } = await import('../routes/admin/skills.js');

const ADMIN = { id: 'root', name: 'Root', isAdmin: true, isContentAdmin: true, groups: ['admins'] };
const IMPORT_URL = '/api/admin/skills/_import';
const skillsDir = path.join(contentsDir, 'skills');

configCache.setCacheEntry('config/features.json', { skills: true });

const app = express();
app.use((req, res, next) => {
  req.user = ADMIN;
  next();
});
registerAdminSkillsRoutes(app);
app.use(errorHandler);

after(() => fs.rm(baseDir, { recursive: true, force: true }));

function skillMd(name, body = 'Build the time line.') {
  return `---\nname: ${name}\ndescription: "Builds a time line. Use when asked for one."\n---\n\n${body}\n`;
}

/** A zip of `files` ({ path: content }), with explicit directory entries as a zip tool writes them. */
async function zipOf(files, dirs = []) {
  const zip = new JSZip();
  for (const dir of dirs) zip.folder(dir);
  for (const [entry, content] of Object.entries(files)) zip.file(entry, content);
  return zip.generateAsync({ type: 'nodebuffer' });
}

function postZip(buffer, fields = {}) {
  const req = request(app).post(IMPORT_URL);
  for (const [key, value] of Object.entries(fields)) req.field(key, value);
  return req.attach('skill', buffer, { filename: 'skill.zip', contentType: 'application/zip' });
}

describe('POST /api/admin/skills/_import', () => {
  it('imports a skill uploaded as multipart/form-data', async () => {
    const zip = await zipOf(
      {
        'zeitschiene/SKILL.md': skillMd('zeitschiene'),
        'zeitschiene/references/ausgabeschema.json': '{"type":"object"}'
      },
      ['zeitschiene/', 'zeitschiene/references/']
    );

    const res = await postZip(zip).expect(200);

    assert.equal(res.body.skillName, 'zeitschiene');
    assert.equal(res.body.metadata.name, 'zeitschiene');
    const imported = path.join(skillsDir, 'zeitschiene');
    assert.match(await fs.readFile(path.join(imported, 'SKILL.md'), 'utf8'), /Build the time line/);
    assert.equal(
      await fs.readFile(path.join(imported, 'references', 'ausgabeschema.json'), 'utf8'),
      '{"type":"object"}'
    );
  });

  it('refuses to replace an installed skill unless overwrite is true', async () => {
    const zip = await zipOf({ 'zeitschiene/SKILL.md': skillMd('zeitschiene', 'Second version.') });

    for (const fields of [{}, { overwrite: 'false' }]) {
      const res = await postZip(zip, fields).expect(409);
      assert.equal(res.body.code, 'CONFLICT');
      assert.equal(res.body.details.skillName, 'zeitschiene');
    }
    const skillFile = path.join(skillsDir, 'zeitschiene', 'SKILL.md');
    assert.match(await fs.readFile(skillFile, 'utf8'), /Build the time line/);

    // A marketplace installation of the skill is no longer what is installed.
    const installationsFile = path.join(contentsDir, 'config', 'installations.json');
    await fs.writeFile(
      installationsFile,
      JSON.stringify({ installations: { 'skill:zeitschiene': { version: '1.0.0' } } })
    );

    await postZip(zip, { overwrite: 'true' }).expect(200);
    const { installations } = JSON.parse(await fs.readFile(installationsFile, 'utf8'));
    assert.equal(installations['skill:zeitschiene'], undefined);
    assert.match(await fs.readFile(skillFile, 'utf8'), /Second version/);
    // Files the new zip does not carry are gone.
    assert.equal(fsSync.existsSync(path.join(skillsDir, 'zeitschiene', 'references')), false);
  });

  describe('when the new skill cannot be moved into place', () => {
    afterEach(() => mock.restoreAll());

    /**
     * Makes the renames whose (1-based) number `fails` accepts reject. An
     * import's renames are: 1 installed skill aside, 2 new skill in, 3 restore.
     */
    function failRenames(fails) {
      const rename = fs.rename;
      let calls = 0;
      mock.method(fs, 'rename', (...args) => {
        calls += 1;
        if (!fails(calls)) return rename(...args);
        return Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' }));
      });
    }

    async function installVersion(name, body) {
      await postZip(await zipOf({ [`${name}/SKILL.md`]: skillMd(name, body) }), {
        overwrite: 'true'
      }).expect(200);
    }

    it('puts the installed skill back', async () => {
      await installVersion('kept', 'First version.');
      failRenames(call => call === 2);

      const zip = await zipOf({ 'kept/SKILL.md': skillMd('kept', 'Second version.') });
      await postZip(zip, { overwrite: 'true' }).expect(500);

      const skillFile = path.join(skillsDir, 'kept', 'SKILL.md');
      assert.match(await fs.readFile(skillFile, 'utf8'), /First version/);
    });

    it('keeps the copy when the installed skill moves across file systems and cannot be removed', async () => {
      await installVersion('crossfs', 'First version.');
      const installed = path.join(skillsDir, 'crossfs');
      const before = new Set(await fs.readdir(contentsDir));
      const rename = fs.rename;
      mock.method(fs, 'rename', (...args) =>
        args[0] === installed
          ? Promise.reject(Object.assign(new Error('cross-device'), { code: 'EXDEV' }))
          : rename(...args)
      );
      const rm = fs.rm;
      mock.method(fs, 'rm', (...args) =>
        args[0] === installed
          ? Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }))
          : rm(...args)
      );

      const zip = await zipOf({ 'crossfs/SKILL.md': skillMd('crossfs', 'Second version.') });
      await postZip(zip, { overwrite: 'true' }).expect(500);
      mock.restoreAll();

      const kept = (await fs.readdir(contentsDir)).filter(
        name => !before.has(name) && name.startsWith('.skill-import-tmp-')
      );
      assert.equal(kept.length, 1, 'the temporary directory with the copy is kept');
      const backup = path.join(contentsDir, kept[0], '.previous', 'SKILL.md');
      assert.match(await fs.readFile(backup, 'utf8'), /First version/);
      await fs.rm(path.join(contentsDir, kept[0]), { recursive: true, force: true });
    });

    it('keeps the moved-aside copy when it cannot be put back either', async () => {
      await installVersion('stranded', 'First version.');
      const before = new Set(await fs.readdir(contentsDir));
      failRenames(call => call >= 2);

      const zip = await zipOf({ 'stranded/SKILL.md': skillMd('stranded', 'Second version.') });
      await postZip(zip, { overwrite: 'true' }).expect(500);
      mock.restoreAll();

      const kept = (await fs.readdir(contentsDir)).filter(
        name => !before.has(name) && name.startsWith('.skill-import-tmp-')
      );
      assert.equal(kept.length, 1, 'the temporary directory with the backup is kept');
      const backup = path.join(contentsDir, kept[0], '.previous', 'SKILL.md');
      assert.match(await fs.readFile(backup, 'utf8'), /First version/);
      await fs.rm(path.join(contentsDir, kept[0]), { recursive: true, force: true });
    });
  });

  it('ignores the __MACOSX folder and .DS_Store files of a zip made with macOS Finder', async () => {
    const zip = await zipOf({
      'finder-skill/SKILL.md': skillMd('finder-skill'),
      'finder-skill/.DS_Store': 'junk',
      '__MACOSX/finder-skill/._SKILL.md': 'junk',
      '__MACOSX/._finder-skill': 'junk'
    });

    const res = await postZip(zip).expect(200);

    assert.equal(res.body.skillName, 'finder-skill');
    assert.deepEqual(await fs.readdir(path.join(skillsDir, 'finder-skill')), ['SKILL.md']);
    assert.equal(fsSync.existsSync(path.join(skillsDir, '__MACOSX')), false);
  });

  it('answers 400 when no file is uploaded', async () => {
    const res = await request(app).post(IMPORT_URL).field('overwrite', 'true').expect(400);
    assert.equal(res.body.code, 'BAD_REQUEST');
    assert.match(res.body.detail, /No skill file uploaded/);
  });

  it('answers 400 when the file is in another field', async () => {
    const zip = await zipOf({ 'other/SKILL.md': skillMd('other') });
    const res = await request(app)
      .post(IMPORT_URL)
      .attach('file', zip, { filename: 'skill.zip', contentType: 'application/zip' })
      .expect(400);
    assert.equal(res.body.code, 'BAD_REQUEST');
  });

  it('answers 400 for a file that is not a zip', async () => {
    const res = await postZip(Buffer.from('not a zip')).expect(400);
    assert.equal(res.body.code, 'BAD_REQUEST');
    assert.match(res.body.detail, /not a valid zip/);
  });

  it('answers 400 for a zip with more than one top-level directory', async () => {
    const zip = await zipOf({ 'a/SKILL.md': skillMd('a'), 'b/SKILL.md': skillMd('b') });
    const res = await postZip(zip).expect(400);
    assert.match(res.body.detail, /exactly one top-level skill directory/);
  });

  describe('refuses an entry whose name climbs out of the archive', () => {
    // Without parent folder entries: JSZip would turn those into a `/` entry,
    // which the containment check alone already refuses.
    async function rawZip(entries) {
      const zip = new JSZip();
      for (const [name, content] of entries) {
        if (content === null) zip.file(name, null, { dir: true, createFolders: false });
        else zip.file(name, content, { createFolders: false });
      }
      return zip.generateAsync({ type: 'nodebuffer' });
    }

    const cases = {
      'a file outside': [['../../evil/SKILL.md', skillMd('evil')]],
      'a file outside, shadowed by a later entry of the cleaned-up name': [
        ['../../evil/SKILL.md', skillMd('evil')],
        ['evil/SKILL.md', skillMd('evil')]
      ],
      'a folder outside': [
        ['../evil/', null],
        ['evil/SKILL.md', skillMd('evil')]
      ],
      'an absolute path': [['/evil/SKILL.md', skillMd('evil')]]
    };

    for (const [label, entries] of Object.entries(cases)) {
      it(label, async () => {
        const res = await postZip(await rawZip(entries)).expect(400);
        assert.match(res.body.detail, /path outside the skill directory/);
        assert.equal(fsSync.existsSync(path.join(skillsDir, 'evil')), false);
      });
    }

    it('while the same zip without the escaping entry imports', async () => {
      await postZip(await rawZip([['evil/SKILL.md', skillMd('evil')]])).expect(200);
      await fs.rm(path.join(skillsDir, 'evil'), { recursive: true, force: true });
    });
  });

  it('answers 413 for a small zip that unpacks to more than 50 MB', async () => {
    const zip = new JSZip();
    zip.file('bomb/SKILL.md', skillMd('bomb'));
    zip.file('bomb/references/zeros.bin', Buffer.alloc(60 * 1024 * 1024));
    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    assert.ok(buffer.length < 1024 * 1024, 'the upload itself is small');

    const res = await postZip(buffer).expect(413);
    assert.equal(res.body.code, 'PAYLOAD_TOO_LARGE');
    assert.equal(fsSync.existsSync(path.join(skillsDir, 'bomb')), false);
  });

  it('answers 400 for a zip with more than 1000 entries', async () => {
    const files = { 'many/SKILL.md': skillMd('many') };
    for (let i = 0; i < 1000; i++) files[`many/references/${i}.txt`] = 'x';
    const res = await postZip(await zipOf(files)).expect(400);
    assert.match(res.body.detail, /more than 1000 entries/);
  });

  it('answers 413 for an upload over 10 MB', async () => {
    const res = await postZip(Buffer.alloc(10 * 1024 * 1024 + 1)).expect(413);
    assert.equal(res.body.code, 'PAYLOAD_TOO_LARGE');
  });
});
