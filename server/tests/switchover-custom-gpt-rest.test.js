// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Whatever a document looks like, each of its lines is in the app, in a file of it, or in the report. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './support/switchoverTexts.js';
import { convertExport } from '../../shared/switchover/index.js';
import JSZip from 'jszip';
import * as yaml from 'js-yaml';

/** The same numbers in each run. */
function numbers(seed) {
  let state = seed;
  return most => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >> 8) % most;
  };
}

const FIELDS =
  'Name;Description;Instructions;Conversation starters;Capabilities;Knowledge;Actions;Model;Privacy policy;Short description;System prompt'.split(
    ';'
  );

/** A document of random pieces. Each line that is no bare name of a field has a word of its own. */
function documentOf(pick, word) {
  const text = () => `${word()} says ${word()} to ${word()}.`;
  const field = () => FIELDS[pick(FIELDS.length)];
  const mark = () => '#'.repeat(1 + pick(3));
  const pieces = [
    () => `${mark()} ${field()}`,
    () => `${mark()} ${field()}`,
    () => `${mark()} ${field()} (${word()})`,
    () => `${mark()} About ${word()}`,
    () => `**${field()}**`,
    () => `**${field()}**: ${text()}`,
    () => `**${field()}** (copy this text)`,
    () => `**${word()}**`,
    () => `${field()}:`,
    () => `${field()}: ${text()}`,
    () => `${field().toUpperCase()} (copy this)`,
    () => `=== ${field().toUpperCase()} ===`,
    () => `\`\`\`\n${text()}\n${text()}\n\`\`\``,
    () => `~~~yaml\nname: ${word()}\n# ${word()}\n~~~`,
    () => `\`\`\`\n${text()}`,
    () => `\`\`\`md\n# ${word()}\n\`\`\`bash\n${text()}\n\`\`\`\n${text()}\n\`\`\``,
    () => `\`\`\`\`\n\`\`\`\n${text()}\n\`\`\`\`\n${text()}`,
    () => `\`\`\`md\n\`\`\`bash\n${text()}\n\`\`\`\n${text()}`,
    () => `| Name | ${word()} |\n| --- | --- |\n| ${word()} | ${word()} |`,
    () => `- ${text()}\n- **${word()}**: ${text()}\n  ${text()}`,
    () => `1. ${text()}\n2. "${text()}"`,
    () => `- Web search: on\n- ${word()}`,
    () => `Notes:\n${text()}`,
    () => `> ${text()}`,
    () => `<!-- ${word()} -->`,
    () => Array.from({ length: 80 }, text).join(' '),
    () => Array.from({ length: 60 }, text).join('\n'),
    text,
    text
  ];
  const front = () => `---\nname: ${word()}\n# ${word()}\nowner: ${word()}\n---\n`;
  const body = Array.from({ length: 3 + pick(14) }, () => pieces[pick(pieces.length)]());
  return (pick(4) === 0 ? front() : '') + body.join(pick(3) === 0 ? '\n' : '\n\n');
}

const NAMES =
  'instructions.md;gpt.md;gpt-instructions.txt;description.md;conversation starters.md;capabilities.md;name.txt;summary.md;setup.md;knowledge/a.md;b.md;README.md;config.yaml'.split(
    ';'
  );

test('no line of a document is lost without a word', async () => {
  let read = 0;
  for (let seed = 1; seed <= 1500; seed += 1) {
    const pick = numbers(seed * 7919);
    let count = 0;
    const word = () => `word${(count += 1)}x`;
    const contents = {
      [NAMES[pick(3)]]: documentOf(pick, word),
      [NAMES[pick(NAMES.length)]]: documentOf(pick, word)
    };
    const uploads = Object.entries(contents).map(([name, text]) => ({
      name,
      bytes: new TextEncoder().encode(text)
    }));
    let result;
    try {
      result = await convertExport(uploads, { JSZip, yaml });
    } catch (error) {
      // A refusal is a word.
      assert.equal(error.code, 'unknownFormat');
      continue;
    }
    read += 1;
    assert.deepEqual(result.failures, []);
    const found = new Set();
    const note = text =>
      String(text)
        .match(/word\d+x/g)
        ?.forEach(one => found.add(one));
    for (const { app, project } of result.assistants) {
      note(JSON.stringify(app));
      for (const { bytes } of project?.files ?? []) note(new TextDecoder().decode(bytes));
    }
    const inApp = new Set(found);
    for (const { what, why, preview, parts } of result.report) {
      note([what, why, preview, ...parts.map(({ value }) => value)].join(' '));
    }
    const whole = result.report
      .filter(({ parts, preview }) => parts.length === 0 && /bytes, checksum/.test(preview))
      .map(({ what }) => what)
      .join('\n');
    for (const [name, text] of Object.entries(contents)) {
      // A file with a line of its own is named as a whole.
      if (whole.includes(`File ${name}`)) continue;
      if (result.report.some(({ what }) => what.endsWith(`another version: ${name}`))) continue;
      result.report.forEach(l =>
        console.log(
          l.outcome,
          '|',
          l.what,
          '|',
          l.preview.slice(0, 100),
          '|',
          l.why.slice(0, 160),
          l.parts.length
        )
      );
      result.report.forEach(l =>
        console.log(
          l.outcome,
          '|',
          l.what,
          '|',
          l.preview.slice(0, 100),
          '|',
          l.why.slice(0, 160),
          l.parts.length
        )
      );
      const lost = text
        .split('\n')
        // The report shows 2,000 characters of a value, and that it goes on.
        .map(line => line.slice(0, 1900))
        .filter(line => (line.match(/word\d+x\b/g) ?? []).some(one => !found.has(one)));
      assert.deepEqual(lost, [], `seed ${seed}, ${name}`);
      // Most of it is not in the app: then no line may sound as if the file had moved.
      const left = text
        .split('\n')
        .filter(line => (line.match(/word\d+x/g) ?? []).some(one => !inApp.has(one)))
        .reduce((sum, line) => sum + line.trim().length, 0);
      const own = result.report.find(({ what, file }) => what === 'Instructions' && file === name);
      if (left < 600 || !own) continue;
      assert.notEqual(own.outcome, 'moved', `seed ${seed}, ${name}`);
      assert.ok(result.report.some(({ what }) => what === `Rest of ${name}`));
    }
  }
  assert.ok(read > 700, `${read} documents were read`);
});
