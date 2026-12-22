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
 * The iFinder stand-in of the golden tests (`server/tests/golden/surfaces/ifinderStandIn.js`)
 * runs in this process on a free loopback port, with the documents of
 * `IFINDER_DOCUMENTS` in the search profile `contracts`, and is installed as the
 * integration `ifinder`, as for the real-server iFinder suite
 * (`tests/config/ifinder-e2e-server.mjs`): iHub signs its tokens with a key made
 * here and sends its requests through `httpFetch` as to a real iFinder.
 *
 * Only the API server starts, on `AGENT_EVAL_PORT` (default 3402); the stub
 * listens on `AGENT_EVAL_LLM_PORT` (default 8981). The demo accounts get the
 * passwords of `tests/config/demo-credentials.mjs`.
 *
 *   node tests/evals/agents/start-target.mjs --stub
 *   AGENT_EVAL_MODELS='[…]' node tests/evals/agents/start-target.mjs
 */

import '../../config/demo-credentials.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { prepareE2eContents } from '../../config/e2e-contents.mjs';
import { removeDisposableContents } from '../../config/e2e-fresh-contents.mjs';
import { startIFinderStandIn } from '../../../server/tests/golden/surfaces/ifinderStandIn.js';
import { contractCorpus } from '../../../server/tests/helpers/ifinderSearchCorpus.js';
import { modelFileOf, modelSpecsFrom } from './models.mjs';
import { IFINDER_DOCUMENTS } from './tasks.mjs';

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

// The iFinder stand-in: the configuration of the contract corpus, with the documents of the tasks.
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
});
const standIn = await startIFinderStandIn({
  resultSet: evalCorpus(),
  publicKey: crypto.createPublicKey(publicKey)
});
const integrationsPath = path.join(root, CONTENTS_DIR, 'config', 'integrations.json');
const integrations = JSON.parse(fs.readFileSync(integrationsPath, 'utf8'));
const installedAt = new Date().toISOString();
integrations.installed = [
  ...(integrations.installed || []).filter(instance => instance.id !== 'ifinder'),
  {
    id: 'ifinder',
    definition: 'com.intrafind/ifinder',
    definitionVersion: '1.0.0',
    enabled: true,
    values: {
      baseUrl: standIn.baseUrl,
      defaultSearchProfile: 'contracts',
      jwtSubjectField: 'email',
      timeout: 10000
    },
    auth: { mode: 'none' },
    actions: { enabled: ['*'], disabled: [], overrides: {} },
    allowedGroups: [],
    installedAt,
    updatedAt: installedAt
  }
];
fs.writeFileSync(integrationsPath, `${JSON.stringify(integrations, null, 2)}\n`);

/** The index of the stand-in: the contract corpus' profiles and configuration, the tasks' documents. */
function evalCorpus() {
  const corpus = contractCorpus();
  const template = corpus.documents[0];
  corpus.documents = IFINDER_DOCUMENTS.map(document => {
    const url = `https://sharepoint.example.com/eval/${encodeURIComponent(document.file)}`;
    return {
      ...template,
      id: document.id,
      title: document.title,
      sourceName: document.sourceName,
      language: 'de',
      modificationDate: '2025-12-01T08:00:00.000Z',
      file: { name: document.file, size: document.content.length },
      url,
      content: document.content,
      fields: { ...template.fields, 'accessInfo.deepLink': url },
      teasers: [{ 'hit.teaser.content': [document.content.slice(0, 160)] }]
    };
  });
  corpus.profileDocuments = Object.fromEntries(
    Object.keys(corpus.profileDocuments).map(profile => [
      profile,
      profile === 'contracts' ? IFINDER_DOCUMENTS.map(document => document.id) : []
    ])
  );
  corpus.queries = {};
  return corpus;
}

const inherited = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('IFINDER_'))
);
const server = spawn(process.execPath, [path.join(root, 'server', 'server.js')], {
  cwd: path.join(root, 'server'),
  stdio: 'inherit',
  env: {
    ...inherited,
    NODE_ENV: 'development',
    WORKERS: '1',
    CONTENTS_DIR: path.join(root, CONTENTS_DIR),
    HOST: '127.0.0.1',
    PORT: String(SERVER_PORT),
    IFINDER_API_URL: standIn.baseUrl,
    IFINDER_PRIVATE_KEY: privateKey
  }
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill(signal));
server.on('exit', code => process.exit(code ?? 0));
