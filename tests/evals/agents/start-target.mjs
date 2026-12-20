// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Starts the server an agent evaluation runs against (`run.mjs`,
 * `.github/workflows/agent-evals.yml`): a fresh install in
 * `contents-e2e-agent-evals/` (git-ignored, deleted on every start), seeded as
 * for the end-to-end suites, with one model file per model of
 * `AGENT_EVAL_MODELS` (`models.mjs`) and the reference model as the default.
 * The model stub of the end-to-end suites runs too: with `--stub`, or without
 * models, it is the only model, so the runner can be tried without a key.
 *
 * Only the API server starts, on `AGENT_EVAL_PORT` (default 3402); the stub
 * listens on `AGENT_EVAL_LLM_PORT` (default 8981). The demo accounts get the
 * passwords of `tests/config/demo-credentials.mjs`.
 *
 *   node tests/evals/agents/start-target.mjs --stub
 *   AGENT_EVAL_MODELS='[…]' node tests/evals/agents/start-target.mjs
 */

import '../../config/demo-credentials.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { prepareE2eContents } from '../../config/e2e-contents.mjs';
import { removeDisposableContents } from '../../config/e2e-fresh-contents.mjs';
import { modelFileOf, modelSpecsFrom } from './models.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const CONTENTS_DIR = 'contents-e2e-agent-evals';
const SERVER_PORT = Number(process.env.AGENT_EVAL_PORT) || 3402;
const LLM_PORT = Number(process.env.AGENT_EVAL_LLM_PORT) || 8981;
const stubOnly = process.argv.includes('--stub');

const { models, problems } = stubOnly ? { models: [], problems: [] } : modelSpecsFrom(process.env);
if (problems.length > 0) {
  for (const problem of problems) console.error(`[agent-evals] ${problem}`);
  process.exit(1);
}

process.chdir(root);
process.env.CONTENTS_DIR = CONTENTS_DIR;
removeDisposableContents(root, CONTENTS_DIR);
await prepareE2eContents({ root, contentsDir: CONTENTS_DIR, llmPort: LLM_PORT });

const modelsDir = path.join(root, CONTENTS_DIR, 'models');
if (models.length > 0) {
  // The reference model answers what names no model; the stub stays, not as the default.
  const stubPath = path.join(modelsDir, 'e2e-stub.json');
  const stub = JSON.parse(fs.readFileSync(stubPath, 'utf8'));
  fs.writeFileSync(stubPath, `${JSON.stringify({ ...stub, default: false }, null, 2)}\n`);
  for (const model of models) {
    const file = modelFileOf(model);
    fs.writeFileSync(path.join(modelsDir, `${file.id}.json`), `${JSON.stringify(file, null, 2)}\n`);
  }
}
console.log(
  `[agent-evals] models: ${models.length > 0 ? models.map(model => model.id).join(', ') : 'the stub only'}`
);

const server = spawn(process.execPath, [path.join(root, 'server', 'server.js')], {
  cwd: path.join(root, 'server'),
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_ENV: 'development',
    WORKERS: '1',
    CONTENTS_DIR: path.join(root, CONTENTS_DIR),
    HOST: '127.0.0.1',
    PORT: String(SERVER_PORT)
  }
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill(signal));
server.on('exit', code => process.exit(code ?? 0));
