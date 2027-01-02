// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the switch-over tests share: the way from an export to iHub's parts,
 * checked against iHub's own schemas, and the damage they do to an export.
 */
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import * as yaml from 'js-yaml';
import { ExportError, openExport } from '../../../shared/switchover/exportFiles.js';
import { Ledger, leavesOf } from '../../../shared/switchover/ledger.js';
import { assertDetailsHold } from './switchoverTexts.js';
import { toIhub } from '../../../shared/switchover/toIhub.js';
import { appConfigSchema } from '../../validators/appConfigSchema.js';
import { builderDraftSchema } from '../../validators/integrationBuilderSchema.js';

const encode = value =>
  new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));

const PROTOTYPES = [Object, Array, Function, String, Map].map(({ prototype }) => prototype);
const namesOf = prototype => Reflect.ownKeys(prototype).map(String);
const NAMES = PROTOTYPES.map(namesOf);

/** An export with a field called `__proto__` must not add anything to every object there is. */
export function assertPrototypesClean() {
  // Taken away again: the assertion library works on objects too.
  const added = PROTOTYPES.map((prototype, at) =>
    namesOf(prototype).filter(name => !NAMES[at].includes(name) && delete prototype[name])
  );
  assert.deepEqual(added.flat(), []);
}

/** The whole way, with every result checked against iHub's own schemas. */
export async function run(reader, contents) {
  try {
    return await convertWith(reader, contents);
  } finally {
    assertPrototypesClean();
  }
}

async function convertWith(reader, contents) {
  const uploads = Object.entries(contents).map(([name, value]) => ({
    name,
    bytes: value instanceof Uint8Array ? value : encode(value)
  }));
  const files = await openExport(uploads, { JSZip, yaml });
  const ledger = new Ledger();
  if (!reader.detect(files)) return null;
  const read = reader.read(files, ledger);
  const shared = {
    language: 'en',
    parse: text => files.parseYaml(text),
    appIds: new Set(),
    integrationIds: new Set()
  };
  const assistants = read.map(assistant => toIhub(assistant, ledger, shared));
  const totals = ledger.totals();
  assert.equal(totals.entered, totals.accounted);
  assert.deepEqual(ledger.failures, []);
  assertDetailsHold(ledger.lines());
  for (const { app, integrations } of assistants) {
    const checked = appConfigSchema.safeParse(app);
    assert.ok(checked.success, JSON.stringify(checked.error?.issues));
    for (const { signIn: _s, slot: _slot, auth, ...draft } of integrations) {
      const result = builderDraftSchema.safeParse({
        ...draft,
        auth: auth.mode === 'none' ? auth : { ...auth, credentialRef: 'x' }
      });
      assert.ok(result.success, JSON.stringify(result.error?.issues));
    }
  }
  return { files, ledger, read, assistants, rows: ledger.rows() };
}

/** A small random generator with a seed (mulberry32), so that a failure comes back. */
export function randomFrom(seed) {
  let state = seed;
  return below => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

export function objectsOf(root) {
  const found = [];
  const visit = value => {
    if (value === null || typeof value !== 'object') return;
    found.push(value);
    Object.values(value).forEach(visit);
  };
  visit(root);
  return found;
}

const JUNK = [
  null,
  '',
  '   ',
  0,
  42,
  true,
  false,
  [],
  {},
  [null],
  ['x', { y: 1 }],
  { toString: 1, data: 'no list' },
  { data: [null, 5, {}] },
  '\uD83D broken \uFFFD',
  'g-1',
  'constructor',
  '../../x',
  '名前 👩‍🔬'.repeat(60)
];

/** Damage a document: `inject` adds unknown fields, `twist` deletes and swaps what is there. */
export function damage(root, random, { inject, twist }) {
  const injected = [];
  for (let n = 0; n < twist; n += 1) {
    const objects = objectsOf(root).filter(value => Object.keys(value).length > 0);
    if (objects.length === 0) break;
    const target = objects[random(objects.length)];
    const keys = Object.keys(target);
    const key = keys[random(keys.length)];
    if (random(4) === 0 && !Array.isArray(target)) delete target[key];
    else target[key] = structuredClone(JUNK[random(JUNK.length)]);
  }
  for (let n = 0; n < inject; n += 1) {
    const objects = objectsOf(root).filter(value => !Array.isArray(value));
    if (objects.length === 0) break;
    const target = objects[random(objects.length)];
    const key = ['new_setting', '__proto__', 'constructor', 'a/b~c', 'display', 'mode'][random(6)];
    if (Object.hasOwn(target, key)) continue;
    const mark = `injected-${n}`;
    Object.defineProperty(target, key, {
      value: random(2) ? mark : { deep: [{ x: mark }] },
      enumerable: true,
      configurable: true,
      writable: true
    });
    injected.push(mark);
  }
  return injected;
}

/** Rows whose value, as the export holds it, contains a text. */
export function rowsWith({ ledger, rows }, mark) {
  return rows.filter(
    row => row.file && JSON.stringify(ledger.valueAt(row.file, row.path) ?? null).includes(mark)
  );
}

/** Every value the report calls `moved`, found again in the result without the importer's help. */
export function assertMoved({ files, ledger, read, assistants, rows }) {
  for (const row of rows.filter(({ outcome, slot }) => outcome === 'moved' && slot)) {
    const at = read.findIndex(({ key }) => key === row.assistant);
    const { app, project, integrations } = assistants[at];
    const value = row.file ? ledger.valueAt(row.file, row.path) : undefined;
    // A claim can stand on the whole entry the text is part of.
    const texts = leavesOf(value)
      .map(([, leaf]) => leaf)
      .filter(leaf => typeof leaf === 'string' && leaf.trim());
    const holds = made => assert.ok(texts.includes(made), `${row.slot}: ${JSON.stringify(value)}`);
    const [kind, , part] = row.slot.split(':');
    if (kind === 'instructions') holds(app.system.en);
    else if (kind === 'name') holds(app.name.en);
    else if (kind === 'description') holds(app.description.en);
    else if (kind === 'greeting') holds(app.greeting.en.subtitle);
    else if (kind === 'starter') {
      // The title of a starter is a value of its own.
      const made = app.starterPrompts.flatMap(({ title, message }) => [title.en, message.en]);
      assert.ok(
        texts.length > 0 && texts.some(text => made.some(own => own.includes(text.trim()))),
        `${row.path}: ${JSON.stringify(value)}`
      );
    } else if (kind === 'file') {
      const file = project.files.find(({ slot }) => slot === row.slot);
      assert.ok(file, row.slot);
      if (files.has(row.file) && row.path === '' && !/\.json$/.test(row.file)) {
        assert.deepEqual(file.bytes, files.bytes(row.file));
      }
    } else if (kind === 'action' && part === 'auth') {
      const made = integrations.find(({ slot }) => `${slot}:auth` === row.slot);
      assert.equal(made.auth.mode, 'none');
      assert.ok(['none', undefined].includes(value?.toLowerCase?.()), `${value}`);
    } else if (kind === 'action') {
      // The type and the domain of an action only point at it.
      if (['type', 'domain', 'action_domain'].includes(row.path.split('/').at(-1))) continue;
      const made = integrations.find(({ slot }) => slot === row.slot);
      const original =
        typeof value === 'string' ? yaml.load(value, { schema: yaml.JSON_SCHEMA }) : value;
      assert.deepEqual(made.openapi.document, original);
    } else {
      assert.deepEqual([row.slot, app.upload?.enabled], ['capability:fileUpload', true]);
    }
  }
}

/** An unknown field, wherever it stands, has a line that does not call it irrelevant. */
export async function assertUnknownReported(reader, { document, value, beside }, seeds) {
  for (let seed = 1; seed <= seeds; seed += 1) {
    const root = value();
    const injected = damage(root, randomFrom(seed), { inject: 4, twist: 0 });
    const result = await run(reader, { [document]: root, ...beside });
    assert.ok(result, `seed ${seed}: no longer known as ${reader.label}`);
    for (const mark of injected) {
      const rows = rowsWith(result, mark);
      assert.ok(rows.length > 0, `seed ${seed}: ${mark} is gone`);
      assert.ok(
        rows.some(row => row.outcome !== 'info'),
        `seed ${seed}: ${mark} is called irrelevant (${rows[0].what}, ${rows[0].path})`
      );
    }
    assertMoved(result);
  }
}

/** Deleted and swapped values: refused with an ExportError, or accounted for to the last one. */
export async function assertDamageAccounted(reader, { document, value, beside }, seeds) {
  for (let seed = 1; seed <= seeds; seed += 1) {
    const random = randomFrom(seed * 7919);
    const root = { wrapped: value() };
    damage(root, random, { inject: random(3), twist: 1 + random(8) });
    try {
      const result = await run(reader, { [document]: root.wrapped, ...beside });
      if (result) assertMoved(result);
    } catch (error) {
      if (error instanceof ExportError) continue;
      error.message = `seed ${seed}: ${error.message}`;
      throw error;
    }
  }
}

/** Every version of a value with one field or entry less. */
function* withoutEach(value) {
  if (value === null || typeof value !== 'object') return;
  for (const key of Object.keys(value)) {
    const copy = structuredClone(value);
    if (Array.isArray(copy)) copy.splice(key, 1);
    else delete copy[key];
    yield [key, copy];
    for (const [below, child] of withoutEach(value[key])) {
      const other = structuredClone(value);
      other[key] = child;
      yield [`${key}/${below}`, other];
    }
  }
}

/** Every version of an XML text with one element or attribute less. */
function* withoutElements(text) {
  for (const { index, 0: tag, 1: name } of text.matchAll(/<([A-Za-z][\w.-]*)[^>]*>/g)) {
    let end = index + tag.length;
    if (!tag.endsWith('/>')) {
      let depth = 1;
      for (const { index: at, 0: next } of text
        .slice(end)
        .matchAll(new RegExp(`<${name}[\\s>][^>]*|</${name}>`, 'g'))) {
        depth += next.startsWith('</') ? -1 : next.endsWith('/') ? 0 : 1;
        if (depth > 0) continue;
        end += at + next.length;
        break;
      }
    }
    if (index > 0) yield [`<${name}>`, text.slice(0, index) + text.slice(end)];
    for (const { index: at, 0: attribute } of tag.matchAll(/\s[\w.-]+="[^"]*"/g)) {
      const from = index + at;
      yield [`${name}@${attribute}`, text.slice(0, from) + text.slice(from + attribute.length)];
    }
  }
}

/** Every version of a YAML text with one field or entry less, and all below it. */
function* withoutLines(text) {
  const lines = text.split('\n');
  const indentOf = line => line.length - line.trimStart().length;
  for (let at = 0; at < lines.length; at += 1) {
    if (lines[at].trim() === '') continue;
    let end = at + 1;
    while (
      end < lines.length &&
      lines[end].trim() !== '' &&
      indentOf(lines[end]) > indentOf(lines[at])
    )
      end += 1;
    yield [lines[at].trim(), [...lines.slice(0, at), ...lines.slice(end)].join('\n')];
  }
}

/**
 * Every version of an export with one thing less: a file, a field, an element.
 * What another file of the export names is then missing.
 */
export function* withOneLess(contents) {
  for (const [file, value] of Object.entries(contents)) {
    const { [file]: _gone, ...rest } = contents;
    if (Object.keys(rest).length > 0) yield [file, rest];
    let versions = [];
    if (typeof value !== 'string') versions = withoutEach(value);
    else if (value.startsWith('<')) versions = withoutElements(value);
    else if (/\.ya?ml$|\/data$/i.test(file)) versions = withoutLines(value);
    for (const [what, version] of versions) yield [`${file} ${what}`, { ...rest, [file]: version }];
  }
}
