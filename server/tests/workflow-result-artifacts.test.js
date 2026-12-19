// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The files a finished version 2 run produced are kept as its artifacts: the
 * results name them, they download on their own, they go with the run, and a
 * run started from a chat hands them to its answer.
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import { WorkflowStateRepository } from '../services/workflow/WorkflowStateRepository.js';
import { StateManager, WorkflowStatus } from '../services/workflow/StateManager.js';
import { WorkflowEngineV2 } from '../services/workflow/v2/engine.js';
import { DefinitionStore } from '../services/workflow/v2/DefinitionStore.js';
import { StepStateStore } from '../services/workflow/v2/stepState.js';
import { ArtifactRepository } from '../services/artifacts/ArtifactRepository.js';
import { startControllerRun } from '../services/run/controllerRun.js';
import {
  resultFileMediaType,
  resultFileName,
  resultFilesForChat,
  resultFilesOf,
  runArtifactScope,
  storeRunResults
} from '../services/workflow/v2/resultArtifacts.js';
import { workflowSummary } from '../services/workflow/mentionWorkflow.js';

const USER = { id: 'ada', name: 'Ada' };
const quiet = { info() {}, warn() {}, error() {}, debug() {} };

/** Start, then a report and a list of notes. */
const REPORTING = Object.freeze({
  id: 'reporting',
  name: { en: 'Reporting' },
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start', inputs: { topic: { type: 'text', required: true } } },
    {
      id: 'report',
      kind: 'write-result',
      name: 'Report',
      template: '# {{topic}}',
      variables: { topic: 'input.topic' }
    },
    {
      id: 'data',
      kind: 'write-result',
      name: 'facts',
      format: 'json',
      template: '{"topic": "{{topic}}"}',
      variables: { topic: 'input.topic' }
    }
  ],
  results: {
    report: 'steps.report.output.artifact',
    facts: 'steps.data.output.artifact',
    title: 'input.topic'
  }
});

async function withStorage(fn) {
  const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-wf-artifacts-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  try {
    await fn(provider);
  } finally {
    await provider.shutdown();
    await fsp.rm(baseDir, { recursive: true, force: true });
  }
}

function processOver(provider) {
  const artifacts = new ArtifactRepository({
    documents: provider.documents,
    blobs: provider.blobs,
    logger: quiet
  });
  const repository = new WorkflowStateRepository({
    documents: provider.documents,
    locks: provider.locks,
    logger: quiet,
    artifacts: () => artifacts
  });
  const stateManager = new StateManager({ repository });
  const engine = new WorkflowEngineV2({
    stateManager,
    definitions: new DefinitionStore({ documents: () => provider.documents }),
    stepStates: new StepStateStore({ documents: () => provider.documents }),
    jobs: async () => null,
    events: { emit: () => {} },
    ledger: { startRun: async () => {}, endRun: () => {}, append: () => {} },
    registry: () => ({ updateStatus: () => {} }),
    controller: async () => ({ startControllerRun }),
    evidence: async () => {},
    artifacts: () => artifacts
  });
  return { engine, repository, artifacts };
}

describe('the result files of a run', () => {
  it('are named and typed by their format', () => {
    assert.equal(resultFileName({ name: 'Report' }), 'Report.md');
    assert.equal(resultFileName({ name: 'brief.md' }), 'brief.md');
    assert.equal(resultFileName({ name: 'facts', format: 'json' }), 'facts.json');
    assert.equal(resultFileName({ name: ' ', format: 'text' }), 'result.txt');
    assert.equal(resultFileMediaType({ format: 'json' }), 'application/json');
    assert.equal(resultFileMediaType({ format: 'text' }), 'text/plain');
    assert.equal(resultFileMediaType({}), 'text/markdown');
  });

  it('are found in results that are files and in lists of files', () => {
    const file = name => ({ name, text: name, bytes: name.length });
    const found = resultFilesOf({
      report: file('a'),
      notes: [file('b'), 'text', file('c')],
      title: 'Rivers',
      data: { count: 2 }
    });
    assert.deepEqual(
      found.map(({ key, index, file: { name } }) => [key, index, name]),
      [
        ['report', null, 'a'],
        ['notes', 0, 'b'],
        ['notes', 2, 'c']
      ]
    );
  });

  it('are stored as artifacts of the run when it ends, and the results name them', async () => {
    await withStorage(async provider => {
      const { engine, repository, artifacts } = processOver(provider);
      const started = await engine.start(REPORTING, { topic: 'Rivers' }, { user: USER });
      const id = started.executionId;
      await engine.settled(id);

      const state = await repository.read(id);
      assert.equal(state.status, WorkflowStatus.COMPLETED);
      assert.equal(state.results.title, 'Rivers');
      assert.equal(state.results.report.text, '# Rivers');
      assert.match(state.results.report.artifactId, /^[a-f0-9]{32}$/);

      const report = await artifacts.get(runArtifactScope(id), state.results.report.artifactId);
      assert.equal(report.name, 'Report.md');
      assert.equal(report.mimeType, 'text/markdown');
      assert.equal(report.data.toString('utf8'), '# Rivers');
      const facts = await artifacts.get(runArtifactScope(id), state.results.facts.artifactId);
      assert.equal(facts.name, 'facts.json');
      assert.equal(facts.mimeType, 'application/json');
      assert.deepEqual(JSON.parse(facts.data.toString('utf8')), { topic: 'Rivers' });
    });
  });

  it('go with the run when its state is removed', async () => {
    await withStorage(async provider => {
      const { engine, repository, artifacts } = processOver(provider);
      const started = await engine.start(REPORTING, { topic: 'Gone' }, { user: USER });
      const id = started.executionId;
      await engine.settled(id);
      assert.equal((await artifacts.list(runArtifactScope(id))).length, 2);

      await repository.remove(id);
      assert.equal(await repository.read(id), null);
      assert.deepEqual(await artifacts.list(runArtifactScope(id)), []);
    });
  });

  it('are stored once when the same end is written again', async () => {
    await withStorage(async provider => {
      const { artifacts } = processOver(provider);
      const results = { report: { name: 'Report', text: '# Twice', bytes: 7 } };
      const first = await storeRunResults({ executionId: 'wf-exec-1', results, store: artifacts });
      const second = await storeRunResults({ executionId: 'wf-exec-1', results, store: artifacts });
      assert.equal(first.stored.length, 1);
      assert.deepEqual(second.stored, []);
      assert.equal(second.results.report.artifactId, first.results.report.artifactId);
      assert.equal(results.report.artifactId, undefined, 'the results handed in stay as they were');
      assert.equal((await artifacts.list(runArtifactScope('wf-exec-1'))).length, 1);
    });
  });

  it('leave the results as they are when no store is there', async () => {
    const results = { report: { name: 'Report', text: 'x', bytes: 1 } };
    const out = await storeRunResults({ executionId: 'wf-exec-2', results, store: null });
    assert.equal(out.results, results);
    assert.deepEqual(out.stored, []);
  });
});

describe('the result files of a run started from a chat', () => {
  it('become download cards of the answer, with their bytes', () => {
    const files = resultFilesForChat({
      report: { name: 'Report', text: '# Rivers', bytes: 8, artifactId: 'a'.repeat(32) },
      empty: { name: 'Empty', text: '', bytes: 0 },
      title: 'Rivers'
    });
    assert.equal(files.length, 1);
    assert.match(files[0].id, /^[a-f0-9]{32}$/);
    assert.equal(files[0].name, 'Report.md');
    assert.equal(files[0].mimeType, 'text/markdown');
    assert.equal(files[0].bytes, 8);
    assert.equal(Buffer.from(files[0].data, 'base64').toString('utf8'), '# Rivers');
  });

  it('get a name of their own when a For each wrote one per item', () => {
    const files = resultFilesForChat({
      reports: [
        { name: 'Report', text: '# Rivers', bytes: 8 },
        { name: 'Report', text: '# Lakes', bytes: 7 },
        { name: 'report.md', text: '# Seas', bytes: 6 }
      ]
    });
    assert.deepEqual(
      files.map(file => file.name),
      ['Report.md', 'Report (2).md', 'report (3).md']
    );
  });

  it('are what the stored answer lists as its files', () => {
    const generatedFiles = [{ id: 'b'.repeat(32), name: 'Report.md', stored: true }];
    assert.deepEqual(workflowSummary({ status: 'completed', outputText: 'done', generatedFiles }), {
      status: 'success',
      content: 'done',
      finishReason: 'stop',
      generatedFiles
    });
    assert.deepEqual(workflowSummary({ status: 'completed', outputText: 'done' }), {
      status: 'success',
      content: 'done',
      finishReason: 'stop'
    });
  });
});
