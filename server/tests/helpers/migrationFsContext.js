// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A migration context on a real folder, for the specs of migrations that
 * rename files (V275, V281): the `ctx` methods the runner injects, on files
 * below `dir`, with the warnings collected in `ctx.warnings`. Plus small file
 * helpers to seed a folder and read it back.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const DEFAULTS = new URL('../../defaults/', import.meta.url);

export function makeCtx(dir) {
  const warnings = [];
  return {
    warnings,
    fileExists: async rel =>
      fs
        .stat(path.join(dir, rel))
        .then(() => true)
        .catch(() => false),
    readJson: async rel => JSON.parse(await fs.readFile(path.join(dir, rel), 'utf8')),
    writeJson: async (rel, data) => write(dir, rel, data),
    deleteFile: async rel => fs.unlink(path.join(dir, rel)),
    readDefaultJson: async rel => JSON.parse(await fs.readFile(new URL(rel, DEFAULTS), 'utf8')),
    moveFile: async (from, to) => fs.rename(path.join(dir, from), path.join(dir, to)),
    listFiles: async (rel, pattern) => {
      let entries;
      try {
        entries = await fs.readdir(path.join(dir, rel));
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
        throw error;
      }
      if (!pattern) return entries;
      const regex = new RegExp(`^${pattern.replaceAll('.', '\\.').replaceAll('*', '.*')}$`);
      return entries.filter(entry => regex.test(entry));
    },
    log: () => {},
    warn: message => warnings.push(message)
  };
}

export async function write(dir, rel, data) {
  await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await fs.writeFile(path.join(dir, rel), JSON.stringify(data, null, 2), 'utf8');
}

export const read = async (dir, rel) => JSON.parse(await fs.readFile(path.join(dir, rel), 'utf8'));

export const list = async (dir, rel) => (await fs.readdir(path.join(dir, rel))).sort();

/** A snapshot of every file below `dir`, to prove a second run changes nothing. */
export async function snapshot(dir) {
  const out = {};
  for (const entry of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    out[path.relative(dir, full)] = await fs.readFile(full, 'utf8');
  }
  return out;
}

/** Run `up` twice on `dir` and prove the second run changes nothing; the first run's ctx. */
export async function runTwice(up, dir) {
  const ctx = makeCtx(dir);
  await up(ctx);
  const first = await snapshot(dir);
  await up(makeCtx(dir));
  if (JSON.stringify(await snapshot(dir)) !== JSON.stringify(first)) {
    throw new Error('a second run changed files');
  }
  return ctx;
}
