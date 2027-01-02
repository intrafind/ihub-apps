// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { verdict } from './stats.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const file = name => path.join(dir, name);
const judge = (...args) =>
  spawnSync(process.execPath, [path.join(import.meta.dirname, 'judge.mjs'), ...args], {
    encoding: 'utf8',
    timeout: 20_000
  });

/** Questions 1 to 14 of `set`, answered by both versions. */
function collected({ set = 'german-plain', topic = i => `t${i % 7}`, asked = i => `q${i}` } = {}) {
  const questions = Array.from({ length: 14 }, (_, i) => ({
    id: `${set}/${i}`,
    set,
    topic: topic(i),
    question: `q${i}`,
    knownAnswer: `known ${i}`,
    history: [],
    evidence: ['source'],
    promptHash: 'h'
  }));
  const lines = rows => rows.map(row => JSON.stringify(row)).join('\n');
  fs.writeFileSync(file('pairs.jsonl'), lines(questions));
  fs.writeFileSync(
    file('answers.jsonl'),
    lines(
      questions.flatMap((q, i) =>
        ['current', 'passages'].map(version => ({
          ...q,
          question: asked(i),
          version,
          text: `${version} ${i}`,
          model: 'm'
        }))
      )
    )
  );
  assert.equal(judge('pack', file('out.json'), file('answers.jsonl')).status, 0);
  return judge('sheets', file('out.json'), file('pairs.jsonl'), file('sheets'));
}

function score(mark) {
  for (const name of fs.readdirSync(file('sheets')).filter(n => /^pass\d-\d+\.txt$/.test(n))) {
    const text = fs.readFileSync(path.join(file('sheets'), name), 'utf8');
    const verdicts = text
      .split(/^=== /m)
      .slice(1)
      .map(item => {
        const known = /KNOWN ANSWER: (.*)/.exec(item)[1];
        const [one, two] = [1, 2].map(n =>
          new RegExp(`--- ANSWER ${n}\\n(.*)`).exec(item)[1].trim()
        );
        return `${parseInt(item, 10)} | ${mark(one, known)} ${mark(two, known)} | =`;
      });
    fs.writeFileSync(
      path.join(file('sheets'), name.replace('.txt', '.verdict.txt')),
      verdicts.join('\n')
    );
  }
  return judge('score', file('out.json'), file('pairs.jsonl'), file('sheets')).stdout;
}
const right = (text, known) => (/^(current|passages) /.test(text) || text === known ? 1 : 0);

test('a verdict needs controls that the readers judged right', () => {
  assert.equal(collected().status, 0);
  assert.match(score(right), /VERDICT .*: INCONCLUSIVE/); // 14 questions prove nothing
  assert.match(
    score(() => 1),
    /VERDICT .*: NONE, the judge fails/
  );
  fs.rmSync(file('sheets'), { recursive: true });
  assert.equal(collected({ set: 'dialogue-va' }).status, 0);
  assert.match(score(right), /VERDICT .*: NONE, the judge fails its controls or has none/);
});

test('stops instead of searching forever for a control from another article', () => {
  const { status, stderr } = collected({ topic: () => 'same' });
  assert.equal(status, 1);
  assert.match(stderr, /at least two articles/);
});

test('refuses answers to other questions under the same ids', () => {
  const { status, stderr } = collected({ asked: i => `another ${i}` });
  assert.equal(status, 1);
  assert.match(stderr, /belong to another question/);
});

test('no difference in a few articles is no proof', () => {
  const none = { low: 0, high: 0 };
  assert.equal(verdict(none, 0.05, 30, 0), 'INCONCLUSIVE');
  assert.equal(verdict(none, 0.05, 61, 0), 'NON-INFERIOR');
});
