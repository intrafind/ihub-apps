// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The texts of an iHub that the improvement loop (`improve.mjs`) may change, and how a
 * change is checked and written into a contents folder.
 *
 * A change is `{ reason, edits: [{ target, old, new }] }`. A target is a file of the contents
 * folder and the place in it: `apps/harness-assistant.json#system.en`,
 * `tools/delegate.json#description.de`. An empty `old` appends to the text.
 *
 * iHub reads its own tools from `server/defaults/tools/`, not from the contents folder. The
 * harness works on a copy of them (`copyTools`), which `tool-texts.mjs` gives to the server.
 */

import fs from 'node:fs';
import path from 'node:path';

export const APP_FILE = 'apps/harness-assistant.json';
/** A change states one idea. Longer texts also cost every request of a small model its room. */
export const MAX_ADDED_CHARS = 600;
const LANGUAGES = ['en', 'de'];
const TOOLS = 'harness-tools';

/** The copy of the shipped tools in a contents folder; `copyTools` makes it. */
export const toolsFolderOf = contents => path.join(contents, TOOLS);
export function copyTools(shipped, contents) {
  fs.cpSync(shipped, toolsFolderOf(contents), { recursive: true });
}
const fileOf = (contents, file) =>
  file.startsWith('tools/')
    ? path.join(toolsFolderOf(contents), path.basename(file))
    : path.join(contents, file);

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

/** Every localized text under a key `system` or `description` as `[path, text]`. */
function* textsOf(value, at = []) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    const here = [...at, key];
    if (['system', 'description'].includes(key) && typeof child?.en === 'string') {
      for (const language of LANGUAGES) {
        if (typeof child[language] === 'string') yield [[...here, language], child[language]];
      }
    } else if (key !== 'name' && key !== 'greeting') yield* textsOf(child, here);
  }
}

/** The texts that may be changed, as a map from target to text. */
export function targetsOf(contents) {
  const targets = new Map();
  const add = (file, value) => {
    for (const [at, text] of textsOf(value)) targets.set(`${file}#${at.join('.')}`, text);
  };
  // Of the app only its instructions: its description is for the person who picks an app.
  add(APP_FILE, { system: readJson(path.join(contents, APP_FILE)).system });
  for (const name of fs.readdirSync(toolsFolderOf(contents)).sort()) {
    if (!name.endsWith('.json')) continue;
    add(`tools/${name}`, readJson(fileOf(contents, `tools/${name}`)));
  }
  return targets;
}

const count = (text, part) => text.split(part).length - 1;

const edited = (text, edit) =>
  edit.old === '' ? `${text}\n${edit.new}` : text.replace(edit.old, () => edit.new);

/**
 * What is wrong with a change; an empty list when it may be tried. `tasks` are the test
 * tasks: a text that names one of their files teaches the test, not the work.
 */
export function problemsOf(change, targets, tasks = []) {
  const edits = change?.edits;
  if (!Array.isArray(edits) || edits.length === 0) return ['The change has no edits.'];
  const problems = [];
  const changed = new Set(edits.map(edit => edit?.target));
  // Each edit is checked against the text the edits before it leave, as `applyChange` writes it.
  const now = new Map(targets);
  for (const edit of edits) {
    const text = now.get(edit?.target);
    if (text === undefined) {
      problems.push(`There is no text "${edit?.target}".`);
      continue;
    }
    if (typeof edit.old !== 'string' || typeof edit.new !== 'string') {
      problems.push(`${edit.target}: "old" and "new" must be texts.`);
      continue;
    }
    if (edit.old !== '' && count(text, edit.old) !== 1) {
      problems.push(`${edit.target}: "old" must stand in the text exactly once.`);
    } else {
      now.set(edit.target, edited(text, edit));
    }
    if (edit.old === edit.new) problems.push(`${edit.target}: nothing changes.`);
    if (edit.new.length - edit.old.length > MAX_ADDED_CHARS) {
      problems.push(`${edit.target}: adds more than ${MAX_ADDED_CHARS} characters.`);
    }
    for (const language of LANGUAGES) {
      const other = edit.target.replace(/\.[a-z]{2}$/, `.${language}`);
      if (targets.has(other) && !changed.has(other)) {
        problems.push(`${other} must be changed in the same way.`);
      }
    }
    const names = tasks.flatMap(task => task.files.map(file => file.name));
    const named = names.find(name => edit.new.includes(name) && !edit.old.includes(name));
    if (named) problems.push(`${edit.target}: names "${named}", a file of a test task.`);
  }
  return [...new Set(problems)];
}

/** Writes a change into a contents folder. */
export function applyChange(contents, change) {
  for (const edit of change.edits) {
    const [file, at] = edit.target.split('#');
    const full = fileOf(contents, file);
    const json = readJson(full);
    const keys = at.split('.');
    const last = keys.pop();
    const parent = keys.reduce((value, key) => value[key], json);
    const text = parent[last];
    if (edit.old !== '' && count(text, edit.old) !== 1) {
      throw new Error(`${edit.target}: the text to replace is not there exactly once.`);
    }
    parent[last] = edited(text, edit);
    fs.writeFileSync(full, `${JSON.stringify(json, null, 2)}\n`);
  }
}
