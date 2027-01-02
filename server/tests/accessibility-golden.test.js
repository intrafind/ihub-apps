// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the repair makes of small drawn PDFs, compared with what was accepted before: the words in
 * their order, tables, flags, and the properties of the file. See `docs/run-testing.md`.
 *
 * Each folder in `fixtures/accessibility/` has its PDFs, answers of models and of text recognition
 * for some of them, and one text with what is heard.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { differenceOf, engineOf, recordOf, textOf } from '../../scripts/lib/pdfRepairRecord.mjs';

const CASES = new URL('./fixtures/accessibility/', import.meta.url);
const IS_ACCEPTING = process.env.UPDATE_GOLDENS === '1';
const MOST_LINES = 40;
const ABOUT = '#### ';

const engine = await engineOf();
const pathOf = name => fileURLToPath(new URL(name, CASES));
const namesIn = folder =>
  fs
    .readdirSync(pathOf(folder))
    .filter(file => file.endsWith('.pdf'))
    .map(file => file.slice(0, -4))
    .sort();

async function heard(folder, name) {
  const answers = pathOf(`${folder}/${name}.answers.json`);
  return textOf(
    await recordOf(
      fs.readFileSync(pathOf(`${folder}/${name}.pdf`)),
      engine,
      fs.existsSync(answers) ? JSON.parse(fs.readFileSync(answers, 'utf8')) : {}
    )
  );
}

/** The accepted texts of a folder by the names of their cases. */
function acceptedIn(folder) {
  const file = pathOf(`${folder}.txt`);
  if (!fs.existsSync(file)) return new Map();
  const [, ...parts] = `\n${fs.readFileSync(file, 'utf8').trimEnd()}`.split(`\n${ABOUT}`);
  return new Map(
    parts.map(part => {
      const [name, ...lines] = part.trimEnd().split('\n');
      return [name, lines.join('\n')];
    })
  );
}

const folders = fs
  .readdirSync(CASES, { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(({ name }) => name)
  .sort();

for (const folder of folders) {
  const names = namesIn(folder);
  if (IS_ACCEPTING) {
    it(`accepts ${folder}`, async () => {
      assert.ok(!process.env.CI, 'Accept new texts on your own machine, and commit them');
      const parts = [];
      for (const name of names) parts.push(`${ABOUT}${name}\n${await heard(folder, name)}\n`);
      fs.writeFileSync(pathOf(`${folder}.txt`), parts.join('\n'));
    });
    continue;
  }
  describe(folder, () => {
    const accepted = acceptedIn(folder);
    for (const name of names) {
      it(name, async () => {
        const changes = differenceOf(accepted.get(name) ?? '', await heard(folder, name));
        const shown = changes.slice(0, MOST_LINES).join('\n');
        const more = changes.length - MOST_LINES;
        assert.equal(
          changes.length,
          0,
          `${folder}/${name} is heard in another way:\n${shown}${more > 0 ? `\n… ${more} more lines` : ''}\n` +
            'Right? Then accept it: npm run test:pdf-repair:accept'
        );
      });
    }
    it('has a case for each accepted text', () => {
      assert.deepEqual([...accepted.keys()].sort(), names);
    });
  });
}
