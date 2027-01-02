// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Starts an iHub for the harness comparison: a fresh installation in a git-ignored
 * folder, with the models of a file and one of two set-ups.
 *
 *   node tests/evals/harness/start-ihub.mjs --setup shipped|full --port 3512 \
 *     --models models.json [--keys-from ../contents] [--contents contents-e2e-harness-full]
 *
 * - `shipped` - as iHub is installed; files go to the app `file-analysis`, everything else to `chat`
 * - `full` - the features an admin can switch on for a better chat, and the app
 *   `harness-assistant` with web search, uploads, sub-agents and the document skills
 * - `--models` - a JSON list of model files, as in `contents/models/`
 * - `--system` - a JSON file `{ "en": "…", "de": "…" }` with other instructions for
 *   `harness-assistant`, to compare them with the shipped ones
 * - `--changes` - a JSON list of changes to instructions and tool descriptions, as `improve.mjs`
 *   writes them; they are made in the order of the list. Needs `--setup full`.
 * - `--keys-from` - a contents folder on this machine whose stored provider keys are used. They stay
 *   encrypted, and are deleted with the folder (`--clean` deletes it and starts nothing).
 *
 * Every request to a model is kept in `<contents>/data/debug/llm-request/`: what the model really got.
 */

import '../../config/demo-credentials.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { seedE2eContents } from '../../config/e2e-contents.mjs';
import { removeDisposableContents } from '../../config/e2e-fresh-contents.mjs';
import { applyChange, copyTools, toolsFolderOf } from './changes.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : fallback;
};
const setup = option('setup', 'full');
const contents = option('contents', `contents-e2e-harness-${setup}`);
const port = option('port', setup === 'full' ? '3512' : '3511');
const keysFrom = option('keys-from') ? path.resolve(option('keys-from')) : null;
const systemFrom = option('system') ? path.resolve(option('system')) : null;
const changesFrom = option('changes') ? path.resolve(option('changes')) : null;
const clean = args.includes('--clean');
if (changesFrom && setup !== 'full') throw new Error('--changes needs --setup full');
if (!clean && !option('models')) throw new Error('Needs --models <file>');
// Read first: they may lie in the folder that is deleted below.
const models = clean ? [] : JSON.parse(fs.readFileSync(path.resolve(option('models')), 'utf8'));
const ownSystem =
  !clean && systemFrom ? JSON.parse(fs.readFileSync(path.resolve(systemFrom), 'utf8')) : null;
const changes = !clean && changesFrom ? JSON.parse(fs.readFileSync(changesFrom, 'utf8')) : [];

/** What an admin can switch on today that gives the model more to work with. */
const FEATURES = ['skills', 'toolSearch', 'parallelToolCalls', 'subAgents', 'userProjects'];

process.chdir(root);
process.env.CONTENTS_DIR = contents;
removeDisposableContents(root, contents);
if (clean) process.exit(0);
await seedE2eContents({ root, contentsDir: contents });

const at = (...parts) => path.join(root, contents, ...parts);
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

for (const file of fs.readdirSync(at('models'))) fs.rmSync(at('models', file));
models.forEach((model, i) =>
  writeJson(at('models', `${model.id}.json`), {
    name: { en: model.id, de: model.id },
    description: { en: model.id, de: model.id },
    supportsTools: 'auto',
    enabled: true,
    default: i === 0,
    ...model
  })
);
if (keysFrom) {
  for (const file of ['.encryption-key', 'config/providers.json', 'config/credentials.json']) {
    const source = path.join(keysFrom, file);
    if (fs.existsSync(source)) fs.copyFileSync(source, at(file));
  }
}
if (setup === 'full') {
  const features = readJson(at('config', 'features.json'));
  for (const feature of FEATURES) features[feature] = true;
  writeJson(at('config', 'features.json'), features);
  const shipped = readJson(at('apps', 'chat.json'));
  const upload = readJson(at('apps', 'file-analysis.json')).upload;
  const web = readJson(at('apps', 'web-chat.json')).websearch;
  const system = ownSystem ?? shipped.system;
  writeJson(at('apps', 'harness-assistant.json'), {
    ...shipped,
    system,
    id: 'harness-assistant',
    name: { en: 'Assistant', de: 'Assistent' },
    upload,
    websearch: { ...web, enabledByDefault: true },
    skills: ['docx', 'xlsx', 'pdf', 'pptx', 'files', 'web-artifacts'],
    delegation: 'normal'
  });
  copyTools(path.join(root, 'server', 'defaults', 'tools'), at());
  for (const change of changes) applyChange(at(), change);
}

// The server takes its tool descriptions from the copy, see `tool-texts.mjs`.
const toolTexts = new URL('./tool-texts.mjs', import.meta.url).href;
const before = setup === 'full' ? ['--import', toolTexts] : [];
const server = spawn(process.execPath, [...before, path.join(root, 'server', 'server.js')], {
  cwd: path.join(root, 'server'),
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_ENV: 'development',
    WORKERS: '1',
    CONTENTS_DIR: at(),
    HOST: '127.0.0.1',
    PORT: port,
    LLM_DEBUG_DUMP_ALL: '1',
    HARNESS_TOOLS_DIR: toolsFolderOf(at())
  }
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill(signal));
server.on('exit', code => process.exit(code ?? 0));
