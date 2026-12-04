// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The table "All run limits" in docs/usage-limits.md is the run limits block
 * as the code has it (#3781): one row per field of `RUN_LIMIT_FIELDS`, with
 * the default the platform schema fills in, the range, the scope, whether a
 * group can lower it, and "Not enforced yet" exactly for the fields this
 * version does not read. A default changed in code without the docs, or the
 * other way round, fails here.
 *
 * Run: node --test server/tests/run/limitsDocs.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { RUN_LIMIT_FIELDS } from '../../validators/runLimitsSchema.js';
import { platformConfigSchema } from '../../validators/platformConfigSchema.js';
import { groupConfigSchema } from '../../validators/groupConfigSchema.js';
import { byCodeUnit } from '../golden/byCodeUnit.js';

const DOC = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../docs/usage-limits.md'
);
const MARKER = '<!-- run-limits-table:';

/** The rows of the table that follows the marker, as `{ key, default, range, … }`. */
function docRows() {
  const text = fs.readFileSync(DOC, 'utf8');
  const start = text.indexOf(MARKER);
  assert.ok(start >= 0, 'docs/usage-limits.md has the run limits table marker');
  const lines = text.slice(start).split('\n').slice(1);
  const table = [];
  let begun = false;
  for (const line of lines) {
    if (line.startsWith('|')) {
      begun = true;
      table.push(line);
    } else if (begun) break;
  }
  const cells = line =>
    line
      .split('|')
      .slice(1, -1)
      .map(cell => cell.trim());
  const [header, , ...body] = table;
  assert.deepEqual(cells(header), [
    'Key',
    'Default',
    'Range',
    'Scope',
    'Group override',
    'What it limits'
  ]);
  return body.map(line => {
    const [key, def, range, scope, group, what] = cells(line);
    return { key: key.replace(/`/g, ''), def: def.replace(/`/g, ''), range, scope, group, what };
  });
}

/** The value at a dot path of the parsed schema defaults. */
function at(obj, key) {
  return key.split('.').reduce((value, part) => value?.[part], obj);
}

describe('docs/usage-limits.md: All run limits', () => {
  const rows = docRows();
  const defaults = platformConfigSchema.shape.runs.parse({});

  it('lists every field once, and nothing else', () => {
    assert.deepEqual(
      rows.map(row => row.key).sort(byCodeUnit),
      RUN_LIMIT_FIELDS.map(field => field.key).sort(byCodeUnit)
    );
  });

  for (const field of RUN_LIMIT_FIELDS) {
    it(`${field.key}: default, range, scope, group override and status as in the code`, () => {
      const row = rows.find(entry => entry.key === field.key);
      const schemaDefault = at(defaults, field.key);
      assert.equal(schemaDefault, field.default, 'the schema fills in the field default');
      assert.equal(row.def, schemaDefault === undefined ? '—' : String(schemaDefault), 'default');
      assert.equal(row.range, field.range ? `${field.range[0]}–${field.range[1]}` : '—', 'range');
      assert.equal(row.scope, field.scope, 'scope');
      assert.equal(row.group, field.group ? 'yes' : 'no', 'group override');
      assert.equal(
        row.what.startsWith('Not enforced yet'),
        !field.enforced,
        'marked "Not enforced yet" exactly when this version does not read it'
      );
    });
  }

  it('lets a group set exactly the fields marked "yes"', () => {
    for (const field of RUN_LIMIT_FIELDS) {
      const [section, name] = field.key.includes('.') ? field.key.split('.') : [null, field.key];
      const value = field.range ? field.range[0] : true;
      const runLimits = section ? { [section]: { [name]: value } } : { [name]: value };
      const parsed = groupConfigSchema.shape.runLimits.safeParse(runLimits);
      assert.equal(parsed.success, field.group, field.key);
    }
  });
});

describe('docs/releases/next: a run limit to change', () => {
  const RELEASES = path.resolve(path.dirname(DOC), 'releases/next');
  const UI_PATH = 'Admin → Usage Reports → Limits & quotas → Run limits';
  const names = new Set(RUN_LIMIT_FIELDS.map(field => field.key.split('.').pop()));

  it('is named after the UI path where it is edited', () => {
    for (const file of fs.readdirSync(RELEASES).filter(name => name.endsWith('.md'))) {
      const text = fs.readFileSync(path.join(RELEASES, file), 'utf8');
      for (const paragraph of text.split(/\n\s*\n/)) {
        if (!paragraph.startsWith('**What to do:**')) continue;
        const keys = [...paragraph.matchAll(/`([\w.]+)`/g)]
          .map(match => match[1].split('.').pop())
          .filter(name => names.has(name));
        if (keys.length === 0) continue;
        assert.ok(
          paragraph.replace(/\s+/g, ' ').includes(UI_PATH),
          `${file}: "What to do" names ${keys.join(', ')} without "${UI_PATH}"`
        );
      }
    }
  });
});
