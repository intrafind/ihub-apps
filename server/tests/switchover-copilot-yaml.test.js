// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import JSZip from 'jszip';
import * as yaml from 'js-yaml';
import { openExport } from '../../shared/switchover/exportFiles.js';
import { readYaml } from '../../shared/switchover/readers/copilotStudio/yaml.js';

describe('YAML as Copilot Studio writes it', () => {
  const read = async text => {
    const bytes = new TextEncoder().encode('x');
    const files = await openExport([{ name: 'x', bytes }], { JSZip, yaml });
    return readYaml(files, text);
  };

  it('reads one-line texts that strict YAML refuses, word for word', async () => {
    const texts = [
      'Open: 9 to 5',
      "It's open: see 'Hours'",
      'Note:',
      '*new* prices',
      '**Attention**: closed',
      '@team please help',
      '`code` first',
      '% of all',
      '[Prices](https://example.com/a) for all',
      '{Topic.Name}, hello',
      '{Topic.Name}',
      '"Hello", she said',
      '- first',
      '!important',
      '&More about it',
      '? why: because',
      '> 5 pieces',
      'Room 5: open # 7',
      'C:\\temp: old'
    ];
    for (const text of texts) {
      const { value } = await read(`kind: X\nlist:\n  - activity: ${text}\n    n: 1\nlast: 2\n`);
      assert.deepEqual(value, { kind: 'X', list: [{ activity: text, n: 1 }], last: 2 }, text);
    }
  });

  it('leaves everything else as the parser reads it', async () => {
    const strict = `kind: X
number: 12
off: false
empty:
list: [a, "b: c"]
map: { a: 1 }
quoted: "a: b"
block: |-
  key: value: more
  - *x*
folded: one
  two
time: 12:30
address: https://example.com/a#b
`;
    const { value: expected, remarks } = await read(strict);
    assert.deepEqual(remarks, []);
    const { value } = await read(`${strict}activity: Open: now\n`);
    assert.deepEqual(value, { ...expected, activity: 'Open: now' });
    assert.equal(value.block, 'key: value: more\n- *x*');
    assert.equal(value.number, 12);
  });

  it('takes trigger phrases for texts, not for fields', async () => {
    const { value } = await read(
      'intent:\n  triggerQueries:\n    - Order: where is it\n    - plain\n    - a: b: c\n  id: 1\n'
    );
    assert.deepEqual(value.intent, {
      triggerQueries: ['Order: where is it', 'plain', 'a: b: c'],
      id: 1
    });
  });

  it('guesses nothing: cut-off, doubled and referring files stay as they are', async () => {
    for (const text of [
      'kind: [AdaptiveDialog',
      'a: b: c\ntext: "never closed',
      'a: b: c\na: 2',
      'a: b: c\n  more: d',
      'a: b: c\n\tb: 1'
    ]) {
      await assert.rejects(() => read(text), Error, text);
    }
    assert.deepEqual((await read('a: &x 1\nb: *x\n')).value, { a: 1, b: 1 });
  });

  it('says which text the parser dropped as a remark', async () => {
    const { value, remarks } = await read('a: Press #1 now\nb: "x #2"\n');
    assert.equal(value.a, 'Press');
    assert.deepEqual(remarks, ['a: Press #1 now']);
  });
});
