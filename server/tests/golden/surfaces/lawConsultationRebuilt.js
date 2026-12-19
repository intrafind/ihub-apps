// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The law consultation rebuilt on the new steps (#3774, slice F PR 65), run
 * on the synthetic statements the legacy goldens read
 * (`tests/fixtures/stellungnahmen/`), with the answers those goldens script
 * (`statementAnswers.js`).
 *
 * - `law-consultation-upload`: the statements as uploaded files.
 * - `law-consultation-ifinder`: the synthetic iFinder result set, read with
 *   the rights of the person, and a scripted judge that asks for one more
 *   round, as the model of the legacy golden does.
 *
 * The run goes through the new engine as the server builds it, over scratch
 * storage; only the model work (Extract data, the judge) and the iFinder
 * source are stand-ins. The model is scripted per document: an extra call
 * fails the run.
 *
 * As a side of `sideBySide.mjs` (`run`), the upload variant:
 *
 *   node server/tests/golden/sideBySide.mjs \
 *     --left case:legacy-workflow/law-consultation-upload \
 *     --right server/tests/golden/surfaces/lawConsultationRebuilt.js \
 *     --input tests/fixtures/stellungnahmen --out /tmp/law-consultation \
 *     --left-label legacy --right-label rebuilt
 *
 * @module tests/golden/surfaces/lawConsultationRebuilt
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { byCodeUnit } from '../byCodeUnit.js';
import { IFINDER_ANSWERS, STATEMENT_ANSWERS } from './statementAnswers.js';
import { contentOf, readResultSet } from './ifinderStandIn.js';
import { contentOfServiceResult } from '../../../services/workflow/v2/steps/FindDocumentsStep.js';
import { FilesystemStorageProvider } from '../../../storage/providers/filesystem/index.js';
import { WorkflowStateRepository } from '../../../services/workflow/WorkflowStateRepository.js';
import { StateManager } from '../../../services/workflow/StateManager.js';
import { startControllerRun } from '../../../services/run/controllerRun.js';
import { WorkflowEngineV2 } from '../../../services/workflow/v2/engine.js';
import { DefinitionStore } from '../../../services/workflow/v2/DefinitionStore.js';
import { StepStateStore } from '../../../services/workflow/v2/stepState.js';
import { executorFor } from '../../../services/workflow/v2/steps/executors.js';
import { createExtractStep } from '../../../services/workflow/v2/steps/ExtractStep.js';
import { createFindDocumentsStep } from '../../../services/workflow/v2/steps/FindDocumentsStep.js';
import { extractTextInProcess } from '../../../services/projects/extractText.js';
/** The longest text iFinder returns to Find documents. */
const MAX_FULL_CHARS = 50000;

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '../../../..');

/** The statements of the legacy goldens. */
export const STATEMENTS_DIR = path.join(REPO_ROOT, 'tests/fixtures/stellungnahmen');

/** The focus the legacy goldens start with. */
export const FOCUS = 'Bezugsdauer und Meldefrist, § 12 und § 14 MLNG';

/** The person the runs act for. */
export const PERSON = Object.freeze({
  id: 'ada',
  name: 'Ada',
  groups: ['users'],
  permissions: { models: ['*'] }
});

/** A shipped workflow as `server/defaults/workflows/` holds it. */
export function shippedWorkflow(id) {
  return JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'server/defaults/workflows', `${id}.json`), 'utf8')
  );
}

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/**
 * The statements of a directory as uploaded files, as the start dialog
 * sends them (`fileName`, `fileType`, `content`), in file order. A file
 * whose text cannot be read is sent with an empty text, as an upload of a
 * scan is.
 *
 * @param {string} [dir]
 * @returns {Promise<Array<{fileName: string, fileType: string, content: string}>>}
 */
export async function uploadedStatements(dir = STATEMENTS_DIR) {
  const files = [];
  for (const name of fs.readdirSync(dir).sort(byCodeUnit)) {
    const file = path.join(dir, name);
    if (!fs.statSync(file).isFile()) continue;
    let text = '';
    let contentType = '';
    try {
      const extracted = await extractTextInProcess({ bytes: fs.readFileSync(file), name });
      text = extracted.text;
      contentType = extracted.contentType;
    } catch {
      // A scan without a text layer, an empty file: nothing to read.
    }
    files.push({ fileName: name, fileType: contentType, content: text });
  }
  return files;
}

/**
 * A run service that answers Extract data from a script: one answer per
 * document, by the document's title, or in call order. It records each call
 * and throws on a call the script has no answer for.
 *
 * @param {string[]|Object<string, string>} answers
 */
export function scriptedRunService(answers) {
  const calls = [];
  const byTitle = !Array.isArray(answers);
  return {
    calls,
    async runSegment(runId, spec) {
      const title = spec.documents?.[0]?.name ?? null;
      calls.push({
        segment: spec.segment,
        document: title,
        chars: spec.documents?.[0]?.text.length
      });
      const answer = byTitle ? answers[title] : answers[calls.length - 1];
      if (typeof answer !== 'string') {
        throw new Error(`The script has no answer for call ${calls.length} (${title})`);
      }
      return { status: 'ok', runId, text: answer };
    }
  };
}

/**
 * The iFinder source over the synthetic result set: a query it lists finds
 * its documents, every other query none; a document without content (404)
 * cannot be read.
 */
export function resultSetSource(resultSet = readResultSet()) {
  const byId = new Map(resultSet.documents.map(document => [document.id, document]));
  const searches = [];
  return {
    searches,
    search: async ({ query, from = 0, size, filters, profile }) => {
      searches.push({ query, from, filters, profile });
      const ids = Object.hasOwn(resultSet.queries, query) ? resultSet.queries[query] : [];
      const hits = ids.map(id => byId.get(id));
      return {
        results: hits.slice(from, from + size).map(document => ({
          id: document.id,
          title: document.title,
          filename: document.file?.name,
          deepLink: document.url,
          mediaType: document.mediaType
        })),
        totalFound: hits.length
      };
    },
    content: async ({ documentId }) => {
      const document = byId.get(documentId);
      if (!document || document.contentStatus) {
        throw Object.assign(new Error('Not found'), { code: 'NOT_FOUND' });
      }
      // As iFinder does: a long text is cut, with a marker, and its whole
      // length is named; the step reads it as the real source does.
      const content = contentOf(document);
      const truncated = content.length > MAX_FULL_CHARS;
      return contentOfServiceResult({
        content: truncated
          ? `${content.substring(0, MAX_FULL_CHARS)}... [Content truncated]`
          : content,
        originalContentLength: content.length,
        truncated
      });
    }
  };
}

/** The judge of the legacy golden: one more round for the transition rules, then enough. */
export function scriptedJudge(rounds = [['Härtefallregelung', 'Übergangsregelung § 20 MLNG'], []]) {
  const seen = [];
  return {
    seen,
    judge: async ({ round, queries }) => {
      seen.push({ round, queries: [...queries] });
      return rounds[round - 1] ?? [];
    }
  };
}

/**
 * The answers of the legacy iFinder golden by document title: the rebuilt
 * workflow reads the documents in the order the searches first found them,
 * which is another order than the legacy one.
 */
export function ifinderAnswersByTitle(resultSet = readResultSet()) {
  const order = ['bmg-st-0001', 'bmg-st-0002', 'bmg-st-0004', 'bmg-st-0003', 'bmg-st-0005'];
  const byId = new Map(resultSet.documents.map(document => [document.id, document]));
  return Object.fromEntries(
    order.map((id, index) => {
      const document = byId.get(id);
      return [document.title || document.file.name, IFINDER_ANSWERS[index]];
    })
  );
}

/**
 * Run a rebuilt workflow to its end on scratch storage.
 *
 * @param {Object} params
 * @param {Object} params.workflow - The definition.
 * @param {Object} params.startData
 * @param {Object} params.runService - For Extract data ({@link scriptedRunService}).
 * @param {Object} [params.source] - The iFinder source ({@link resultSetSource}).
 * @param {Function} [params.judge]
 * @param {Object<string, Function>} [params.executors] - Stand-ins for further step kinds.
 * @param {Object} [params.user]
 * @returns {Promise<{state: Object, report: string, record: Object}>}
 */
export async function runRebuilt({
  workflow,
  startData,
  runService,
  source = null,
  judge = null,
  executors: extraExecutors = {},
  user = PERSON
}) {
  const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-law-consultation-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  try {
    const repository = new WorkflowStateRepository({
      documents: provider.documents,
      locks: provider.locks,
      logger: quiet
    });
    const events = [];
    const executors = {
      extract: createExtractStep({ runService }),
      ...(source
        ? {
            'find-documents': createFindDocumentsStep({
              sources: { ifinder: source },
              ...(judge ? { judge } : {})
            })
          }
        : {}),
      ...extraExecutors
    };
    const engine = new WorkflowEngineV2({
      stateManager: new StateManager({ repository }),
      definitions: new DefinitionStore({ documents: () => provider.documents }),
      stepStates: new StepStateStore({ documents: () => provider.documents }),
      jobs: async () => null,
      events: { emit: (_channel, payload) => events.push(payload) },
      ledger: { startRun: async () => {}, endRun: () => {}, append: () => {} },
      registry: () => ({ updateStatus: () => {} }),
      controller: async () => ({ startControllerRun }),
      executorFor: kind => (Object.hasOwn(executors, kind) ? executors[kind] : executorFor(kind)),
      evidence: async () => {}
    });
    const started = await engine.start(workflow, startData, { user, language: 'de' });
    await engine.settled(started.executionId);
    const state = await repository.read(started.executionId);
    const extract = state.steps?.extract?.output;
    return {
      state,
      report: state.results?.report?.text ?? '',
      record: {
        status: state.status,
        error: state.error?.code ?? null,
        steps: events
          .filter(event => event.event === 'workflow.node.complete')
          .map(event => event.nodeId),
        modelCalls: runService.calls,
        coverage: extract?.coverage ?? null,
        records: (extract?.records ?? []).map(record => ({
          document: record.document.title,
          changes: record.data.demandedChanges?.length ?? 0,
          ...(record.cut ? { cut: record.cut } : {})
        })),
        search: state.steps?.find?.output?.coverage ?? null
      }
    };
  } finally {
    await provider.shutdown();
    await fsp.rm(baseDir, { recursive: true, force: true });
  }
}

/**
 * The upload variant as a side of `sideBySide.mjs`: the statements of
 * `input`, the focus of the legacy golden, the legacy golden's answers.
 */
export async function run({ input }) {
  const documents = await uploadedStatements(input);
  return runUpload(documents);
}

/**
 * The legacy golden's answers by file: it asked the model for each statement
 * but the empty text file, the scan included (with no text). The rebuild asks
 * for none without text, so the scan's answer stays unused.
 */
export const UPLOAD_ANSWERS = Object.freeze({
  '01-verband-der-musterkassen.pdf': STATEMENT_ANSWERS[0],
  '02-musterkammer-nord.docx': STATEMENT_ANSWERS[1],
  '03-scan-ohne-textebene.pdf': STATEMENT_ANSWERS[2],
  '04-arbeitsgemeinschaft-lang.pdf': STATEMENT_ANSWERS[3],
  '06-buendnis-umlaute-tabelle.docx': STATEMENT_ANSWERS[4]
});

/** The upload variant on uploaded files, with the legacy golden's answers. */
export async function runUpload(documents, { focus = FOCUS } = {}) {
  const runService = scriptedRunService(UPLOAD_ANSWERS);
  const { report, record } = await runRebuilt({
    workflow: shippedWorkflow('law-consultation-upload'),
    startData: { documents, focus },
    runService
  });
  return { report, record };
}
