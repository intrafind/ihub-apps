// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The files of a workflow run whose steps work with skills: the original of an
 * uploaded file is kept with the run, a file a step made is part of the
 * result, and both go with the run.
 *
 * Run: node --test server/tests/workflow-run-files.test.js
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const contentsDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-run-files-'));
process.env.CONTENTS_DIR = contentsDir;

const { FilesystemStorageProvider } =
  await import('../storage/providers/filesystem/FilesystemStorageProvider.js');
const { ArtifactRepository } = await import('../services/artifacts/ArtifactRepository.js');
const { runArtifactScope } = await import('../services/workflow/v2/resultArtifacts.js');
const { createAgentStep } = await import('../services/workflow/v2/steps/AgentStep.js');
const {
  keepInputOriginals,
  keepStepFiles,
  runFilesForChat,
  runOfStepChat,
  stepChatIdOf,
  withStepFiles
} = await import('../services/workflow/v2/runFiles.js');
const { startInputsOf } = await import('../services/workflow/v2/runInputs.js');

const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const base64 = text => Buffer.from(text).toString('base64');

const workflowWith = step => ({
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start', inputs: { deck: { type: 'files' }, topic: { type: 'text' } } },
    { id: 'translate', kind: 'agent-step', instructions: 'Translate the deck', ...step }
  ]
});
const TRANSLATING = workflowWith({ skills: ['translate-document'] });

let provider;
let store;

before(async () => {
  provider = new FilesystemStorageProvider({
    baseDir: path.join(contentsDir, 'data'),
    flushIntervalMs: 25
  });
  await provider.initialize();
  store = new ArtifactRepository({
    documents: provider.documents,
    blobs: provider.blobs,
    logger: quiet
  });
});

after(async () => {
  await provider.shutdown();
  await fsp.rm(contentsDir, { recursive: true, force: true });
});

const filesOf = async id =>
  (await store.list(runArtifactScope(id))).map(({ name, mimeType }) => [name, mimeType]);

describe('the originals of a run', () => {
  const upload = { fileName: 'City.pptx', content: 'City Library', original: base64('PPTX bytes') };

  it('are kept with the run, and the start data holds only the text', async () => {
    const data = await keepInputOriginals({
      workflow: TRANSLATING,
      data: { deck: [upload], topic: 'x' },
      executionId: 'run-1',
      store
    });
    assert.deepEqual(data, {
      deck: [{ fileName: 'City.pptx', content: 'City Library' }],
      topic: 'x',
      _originals: { deck: [data._originals.deck[0]] }
    });
    assert.deepEqual(await filesOf('run-1'), [['City.pptx', PPTX]]);
  });

  it('are dropped when no step works with skills, and for files no skill changes', async () => {
    const plain = await keepInputOriginals({
      workflow: workflowWith({}),
      data: { deck: [upload] },
      executionId: 'run-2',
      store
    });
    assert.equal(plain.deck[0].original, undefined);
    await keepInputOriginals({
      workflow: TRANSLATING,
      data: { deck: { ...upload, fileName: 'notes.txt' } },
      executionId: 'run-2',
      store
    });
    assert.deepEqual(await filesOf('run-2'), []);
  });

  it('come from the chat the run was started in', async () => {
    const asked = [];
    await keepInputOriginals({
      workflow: TRANSLATING,
      data: { deck: [{ fileName: 'City.pptx', fileId: 'f1', content: 'City' }] },
      executionId: 'run-3',
      chatId: 'chat-1',
      store,
      readChatFile: async ({ entry, chatId }) => {
        asked.push([entry.fileId, chatId]);
        return Buffer.from('from the chat');
      }
    });
    assert.deepEqual(asked, [['f1', 'chat-1']]);
    assert.deepEqual(await filesOf('run-3'), [['City.pptx', PPTX]]);
  });

  it('come along when the run is started again, each with its own text', async () => {
    const data = await keepInputOriginals({
      workflow: TRANSLATING,
      data: {
        deck: [
          { fileName: 'City.pptx', content: 'none' },
          { fileName: 'City.pptx', content: 'first', original: base64('first') },
          { fileName: 'City.pptx', content: 'second', original: base64('second') }
        ],
        _originals: { deck: ['an id a caller claims'] }
      },
      executionId: 'run-again',
      store,
      readChatFile: async () => null
    });
    const inputs = await startInputsOf({ executionId: 'run-again', data }, store);
    assert.deepEqual(Object.keys(inputs), ['deck']);
    assert.deepEqual(
      inputs.deck.map(entry => [
        entry.content,
        entry.original && Buffer.from(entry.original, 'base64').toString()
      ]),
      [
        ['none', undefined],
        ['first', 'first'],
        ['second', 'second']
      ]
    );
  });

  it('that cannot be stored stop the start instead of a run without its file', async () => {
    await assert.rejects(
      keepInputOriginals({
        workflow: TRANSLATING,
        data: { deck: [upload] },
        executionId: 'run-4',
        store: null
      }),
      { code: 'STORAGE_UNAVAILABLE' }
    );
  });
});

describe('what a step made', () => {
  const made = { name: 'City.de.pptx', mimeType: PPTX, bytes: 6, data: base64('German') };
  const runService = {
    calls: [],
    async runSegment(runId, params) {
      this.calls.push(params);
      return { status: 'ok', runId, text: 'Done', sources: [], generatedFiles: [made] };
    }
  };
  const ada = { id: 'ada', groups: ['users'] };
  const step = TRANSLATING.steps[1];

  it('is kept once and named in the output of the step', async () => {
    const run = createAgentStep({ runService, artifacts: () => store });
    const params = { step, scope: {}, user: ada, executionId: 'run-5', definition: TRANSLATING };
    const { output } = await run(params);
    assert.equal(output.text, 'Done');
    assert.deepEqual(
      output.files.map(({ name, bytes }) => [name, bytes]),
      [['City.de.pptx', 6]]
    );
    assert.deepEqual(runService.calls[0].skills, ['translate-document']);
    // The step runs again after a restart of the server.
    const again = await run(params);
    assert.deepEqual(again.output.files, output.files);
    assert.equal((await filesOf('run-5')).length, 1);
  });

  it('is part of the result without being named by the workflow', async () => {
    const [file] = await keepStepFiles({ executionId: 'run-6', files: [made], store });
    const steps = { translate: { output: { text: 'Done', files: [file] } } };
    assert.deepEqual(withStepFiles({ answer: 'Done' }, steps), { answer: 'Done', files: [file] });
    // Named by the workflow: once.
    assert.deepEqual(withStepFiles({ deck: [file] }, steps), { deck: [file] });
    // Each entry of a For each.
    const loop = { each: { output: { items: [{ translate: { files: [file] } }] } } };
    assert.deepEqual(withStepFiles({}, loop), { files: [file] });
  });

  it('reaches the chat the run was started in, with its bytes', async () => {
    const [file] = await keepStepFiles({ executionId: 'run-7', files: [made], store });
    const [card] = await runFilesForChat({
      executionId: 'run-7',
      results: { files: [file] },
      store
    });
    assert.equal(card.name, 'City.de.pptx');
    assert.equal(Buffer.from(card.data, 'base64').toString(), 'German');
  });
});

it('a chat id never stands for a run', () => {
  assert.equal(runOfStepChat(stepChatIdOf('wf-exec-1')), 'wf-exec-1');
  assert.equal(runOfStepChat('wf-exec-1'), null);
  assert.equal(runOfStepChat('workflow:../x'), null);
  assert.equal(runOfStepChat(undefined), null);
});
