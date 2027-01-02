#!/usr/bin/env node
// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Repairs the same PDFs with the engines of two trees of this repository, and says what is heard in
 * another way. For a clean-up of the engine, over files that cannot be in the repository:
 *
 *   node scripts/compare-pdf-repairs.mjs <old tree> <new tree> <folder with PDFs>...
 *     [--out=folder] [--max-pages=40] [--seconds=120] [--sample=50] [--quiet]
 *
 * A tree needs `server/` and `shared/` with their `node_modules`, such as a `git worktree` with links
 * to them. `--out` keeps the records, and the records of a commit that was repaired before
 * are used again. `--sample` takes so many files, always the same ones. One process for each tree, no
 * model and no text recognition. Ends with 1 when a word or a flag is lost.
 */
import { createHash } from 'node:crypto';
import { execFileSync, fork } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { differenceOf, engineOf, pageCountOf, recordOf } from './lib/pdfRepairRecord.mjs';

const MOST_SHOWN = 12;

/** A child: repairs each file it is sent with the engine of one tree. */
async function repairWith(tree) {
  const engine = await engineOf(tree);
  process.on('message', async ({ file, maxPages }) => {
    let record;
    try {
      const bytes = fs.readFileSync(file);
      const count = await pageCountOf(bytes);
      record = count > maxPages ? { skipped: `${count} pages` } : await recordOf(bytes, engine);
    } catch (error) {
      record = { failed: `${error.name}: ${error.message}`.slice(0, 200) };
    }
    process.send(record);
  });
  process.send('ready');
}

function optionsOf(args) {
  const flags = new Map(
    args.filter(arg => arg.startsWith('--')).map(arg => arg.slice(2).split('='))
  );
  const [before, after, ...folders] = args.filter(arg => !arg.startsWith('--'));
  if (!before || !after || !folders.length) {
    console.error('Usage: compare-pdf-repairs.mjs <old tree> <new tree> <folder with PDFs>...');
    process.exit(2);
  }
  return {
    trees: [before, after].map(tree => path.resolve(tree)),
    folders,
    out: path.resolve(flags.get('out') || fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-repairs-'))),
    maxPages: Number(flags.get('max-pages') || 40),
    seconds: Number(flags.get('seconds') || 120),
    sample: Number(flags.get('sample') || 0),
    isQuiet: flags.has('quiet')
  };
}

const shortHash = value => createHash('sha256').update(value).digest('hex').slice(0, 12);

/** The PDFs below the folders. */
function filesIn(folders, sample) {
  const files = folders.flatMap(folder =>
    fs
      .readdirSync(folder, { recursive: true })
      .filter(name => /\.pdf$/i.test(name))
      .map(name => path.join(path.resolve(folder), name))
  );
  if (!sample) return files.sort();
  const order = new Map(files.map(file => [file, shortHash(path.basename(file))]));
  return files.sort((one, other) => (order.get(one) < order.get(other) ? -1 : 1)).slice(0, sample);
}

/** What the files of an engine are: the same code has the same records, whatever its tree. */
function stateOf(tree) {
  const hash = createHash('sha256');
  for (const folder of ['server/services/documents', 'server/services/translation/engine']) {
    const names = fs.readdirSync(path.join(tree, folder), { recursive: true }).sort();
    for (const name of names.filter(own => own.endsWith('.js')))
      hash.update(name).update(fs.readFileSync(path.join(tree, folder, name)));
  }
  return hash.digest('hex').slice(0, 12);
}

const nameOf = tree => {
  try {
    return execFileSync('git', ['-C', tree, 'log', '-1', '--format=%h %s'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch {
    return 'no git';
  }
};

/** The records of all files by one tree, from the folder of its state or made now. */
async function recordsOf(tree, files, { out, maxPages, seconds }) {
  const folder = path.join(out, stateOf(tree));
  fs.mkdirSync(folder, { recursive: true });
  let child = null;
  const start = () =>
    new Promise((resolve, reject) => {
      child = fork(fileURLToPath(import.meta.url), ['--tree', tree], {
        execArgv: ['--max-old-space-size=3000']
      });
      child.once('message', resolve);
      child.once('exit', code => reject(new Error(`The engine of ${tree} ended with ${code}`)));
    });
  const ask = file =>
    new Promise(resolve => {
      const end = record => {
        clearTimeout(timer);
        child?.removeAllListeners();
        resolve(record);
      };
      const give = reason => {
        child.removeAllListeners();
        child.kill('SIGKILL');
        child = null;
        end({ failed: reason });
      };
      const timer = setTimeout(() => give(`longer than ${seconds} seconds`), seconds * 1000);
      child.removeAllListeners();
      child.once('message', end);
      child.once('exit', () => give('the process ended'));
      child.send({ file, maxPages });
    });
  const records = new Map();
  for (const file of files) {
    const stored = path.join(
      folder,
      `${shortHash(`${file} ${fs.statSync(file).size} ${maxPages}`)}.json`
    );
    if (!fs.existsSync(stored)) {
      if (!child) await start();
      const record = await ask(file);
      records.set(file, record);
      // Out of time once is not out of time always.
      if (!record.failed) fs.writeFileSync(stored, JSON.stringify(record));
    } else records.set(file, JSON.parse(fs.readFileSync(stored, 'utf8')));
  }
  child?.removeAllListeners();
  child?.kill();
  return records;
}

function countsOf(words) {
  const counts = new Map();
  for (const word of words) counts.set(word, (counts.get(word) || 0) + 1);
  return counts;
}

/** Words that are heard in no place of the file any more, and those heard less often. */
function lostWords(before, after) {
  const now = countsOf(after.pages.flatMap(({ words }) => words));
  const old = countsOf(before.pages.flatMap(({ words }) => words));
  const fewer = [...old].filter(([word, count]) => (now.get(word) || 0) < count);
  return {
    lost: new Set(fewer.filter(([word]) => !now.has(word)).map(([word]) => word)),
    rarer: fewer.filter(([word]) => now.has(word)).map(([word]) => word)
  };
}

const without = (list, other) => list.filter(entry => !other.includes(entry));
const few = list =>
  list.slice(0, MOST_SHOWN).join(' ') +
  (list.length > MOST_SHOWN ? ` … ${list.length - MOST_SHOWN} more` : '');

function compare(files, [old, now]) {
  const found = {
    files: 0,
    pages: 0,
    tooLong: 0,
    left: [],
    about: [],
    names: [],
    words: [],
    rarer: [],
    flags: []
  };
  Object.assign(found, { newFlags: [], changed: [], tags: [] });
  for (const file of files) {
    const name = path.join(path.basename(path.dirname(file)), path.basename(file));
    const [before, after] = [old.get(file), now.get(file)];
    const problem = [before, after].map(({ skipped, failed }) => skipped || failed);
    if (problem.some(Boolean)) {
      const text = `${name}: old ${problem[0] || 'fine'}, new ${problem[1] || 'fine'}`;
      if (before.skipped && after.skipped) found.tooLong += 1;
      else if (!problem[0]) found.words.push(`${text}: the whole file is lost`);
      else found.left.push(text);
      continue;
    }
    found.files += 1;
    found.pages += before.pages.length;
    if (before.about !== after.about)
      found.about.push(`${name}\n    - ${before.about}\n    + ${after.about}`);
    const names = differenceOf((before.names || []).join('\n'), (after.names || []).join('\n'));
    if (names.length) found.names.push([name, ...names].join('\n    '));
    if (!after.pages.length && before.pages.length) {
      found.words.push(`${name}: ${after.about}`);
      continue;
    }
    const { lost, rarer } = lostWords(before, after);
    if (rarer.length) found.rarer.push(`${name}: ${few(rarer)}`);
    let isHeardAlike = true;
    for (const [at, page] of before.pages.entries()) {
      const next = after.pages[at] || { flags: [], lines: [], words: [] };
      const place = `${name} page ${at + 1}`;
      const gone = [...new Set(page.words)].filter(word => lost.has(word));
      if (gone.length) found.words.push(`${place}: ${few(gone)}`);
      const [less, more] = [without(page.flags, next.flags), without(next.flags, page.flags)];
      if (less.length) found.flags.push(`${place}: ${less.join(', ')}`);
      if (more.length) found.newFlags.push(`${place}: ${more.join(', ')}`);
      const lines = differenceOf(page.lines.join('\n'), next.lines.join('\n'));
      if (lines.length) {
        isHeardAlike = false;
        found.changed.push({ place, lines });
      }
    }
    if (isHeardAlike && before.written !== after.written) found.tags.push(name);
  }
  return found;
}

function report(found, { isQuiet }) {
  const list = (title, entries) => {
    console.log(`\n${title}: ${entries.length}`);
    for (const entry of entries) console.log(`  ${entry}`);
  };
  console.log(
    `Compared: ${found.files} files, ${found.pages} pages; ${found.tooLong} files have more pages than asked for`
  );
  list('LOST WORDS, heard nowhere in the file any more (pages)', found.words);
  list('LOST FLAGS (pages)', found.flags);
  list('New flags (pages)', found.newFlags);
  list('Words heard less often (files)', found.rarer);
  list('Other title, language, claim or fixes (files)', found.about);
  list('Other names of fields, comments or pictures in cells (files)', found.names);
  list('Heard alike, but with other tags (files)', found.tags);
  list('Not compared (files)', found.left);
  console.log(`\nChanged pages: ${found.changed.length}`);
  for (const { place, lines } of found.changed) {
    console.log(`  ${place}: ${lines.length} lines`);
    if (isQuiet) continue;
    for (const line of lines.slice(0, MOST_SHOWN)) console.log(`      ${line.slice(0, 200)}`);
    if (lines.length > MOST_SHOWN) console.log(`      … ${lines.length - MOST_SHOWN} more`);
  }
}

if (process.argv[2] === '--tree') await repairWith(process.argv[3]);
else {
  const options = optionsOf(process.argv.slice(2));
  const files = filesIn(options.folders, options.sample);
  const [before, after] = options.trees;
  console.log(`Old: ${nameOf(before)}\nNew: ${nameOf(after)}\nRecords: ${options.out}`);
  const made =
    stateOf(before) === stateOf(after)
      ? Array(2).fill(await recordsOf(before, files, options))
      : await Promise.all(options.trees.map(tree => recordsOf(tree, files, options)));
  const found = compare(files, made);
  report(found, options);
  process.exitCode = found.words.length || found.flags.length ? 1 : 0;
}
