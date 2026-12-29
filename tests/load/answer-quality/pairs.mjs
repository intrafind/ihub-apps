// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// node pairs.mjs CHECKOUT OUT.jsonl : the questions of collect.mjs (same seed) with known answers and the prompt hash
import fs from 'node:fs';
import crypto from 'node:crypto';
const [, , root, out] = process.argv;
const { buildProjects } = await import(root + '/tests/load/answer-quality/data.mjs'),
  { buildPairs } = await import(root + '/tests/load/answer-quality/prompts.mjs');
const p = await buildPairs(
  await buildProjects({ cacheDir: root + '/tests/load/results/answer-quality/data', seed: 23 }),
  { perProject: id => (id.startsWith('german') ? 75 : 23), seed: 23 }
);
const promptHash = crypto.createHash('sha256').update(JSON.stringify(p)).digest('hex');
fs.writeFileSync(
  out,
  p
    .map(({ prompts, ...q }) =>
      JSON.stringify({
        ...q,
        promptHash,
        sent: Object.fromEntries(Object.entries(prompts).map(([v, x]) => [v, x.evidenceSent]))
      })
    )
    .join('\n') + '\n'
);
console.log(p.length, promptHash.slice(0, 12));
process.exit(0);
