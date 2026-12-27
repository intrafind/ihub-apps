// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The entity model of the browser check (#4437), on the page: loading it,
 * reading a text piece by piece, and joining its finds with the patterns'.
 *
 * Pinned here: it loads once and only when asked, each file is checked
 * against its SHA-256, a weak device skips it, a failure leaves the patterns;
 * a text typed further reads only the piece that changed; the wait on send is
 * limited; the model leaves after its last composer closed.
 */
import { createHash, webcrypto } from 'node:crypto';
import createPiiModelWorker from '../../../client/src/features/chat/workers/createPiiModelWorker';
import {
  _resetPiiModelForTests,
  dropUnusedPiiModel,
  findEntities,
  loadPiiModel,
  modelObstacle,
  RELEASE_AFTER_MS,
  reportLateModel,
  retainPiiModel
} from '../../../client/src/features/chat/utils/piiModel';
import { PIECE_CHARS, textPieces } from '../../../client/src/features/chat/utils/textPieces';
import { addEntityFindings } from '../../../client/src/features/chat/utils/composerGuardrails';
import {
  fetchGuardrailModelFile,
  reportGuardrailBrowserModel
} from '../../../client/src/api/endpoints/guardrails';

jest.mock('../../../client/src/api/endpoints/guardrails', () => ({
  fetchGuardrailModelFile: jest.fn(),
  reportGuardrailBrowserModel: jest.fn(async () => {})
}));

const NAME = 'Jörg Müller';
const content = Buffer.from('the model');
const model = (overrides = {}) => ({
  id: 'tiny',
  version: 'v1',
  settings: { kinds: { PERSON: 'name' }, minScore: 0.5 },
  files: [
    {
      name: 'model.onnx',
      size: content.length,
      sha256: createHash('sha256').update(content).digest('hex')
    }
  ],
  ...overrides
});

/** A worker that finds {@link NAME}; `answer: false` keeps it silent. */
class FakeWorker {
  constructor({ answer = true, loads = true } = {}) {
    this.answer = answer;
    this.loads = loads;
    this.read = [];
    this.terminate = jest.fn();
  }

  postMessage(data) {
    if (data.type === 'load') {
      this.loaded = data;
      Promise.resolve().then(() =>
        this.onmessage({ data: { type: this.loads ? 'ready' : 'failed' } })
      );
      return;
    }
    this.read.push(data.text);
    if (!this.answer) return;
    const start = data.text.indexOf(NAME);
    const found = start < 0 ? [] : [{ kind: 'name', start, end: start + NAME.length, score: 0.9 }];
    Promise.resolve().then(() => this.onmessage({ data: { type: 'result', id: data.id, found } }));
  }
}

let worker;
function useWorker(options) {
  worker = new FakeWorker(options);
  createPiiModelWorker.mockImplementation(() => ({ worker, runtime: { mjs: 'm', wasm: 'w' } }));
}

const define = (target, name, value) =>
  Object.defineProperty(target, name, { configurable: true, value });

beforeAll(() => {
  define(window, 'Worker', class {});
  define(window, 'crypto', webcrypto);
  define(window.navigator, 'hardwareConcurrency', 8);
});

beforeEach(() => {
  jest.clearAllMocks();
  _resetPiiModelForTests();
  useWorker();
  fetchGuardrailModelFile.mockImplementation(async () => new Uint8Array(content).buffer);
});

afterEach(() => jest.useRealTimers());

const outcomes = () => reportGuardrailBrowserModel.mock.calls.map(([report]) => report);
/** A report leaves some ticks after what it is about: its module loads on first use. */
const reportsSent = () => new Promise(resolve => setTimeout(resolve, 0));

test('loads once, checks the files and reports how long it took', async () => {
  retainPiiModel(model());
  retainPiiModel(model());
  expect(fetchGuardrailModelFile).not.toHaveBeenCalled();
  await Promise.all([loadPiiModel(), loadPiiModel()]);
  expect(fetchGuardrailModelFile).toHaveBeenCalledTimes(1);
  expect(worker.loaded.settings).toEqual(model().settings);
  await reportsSent();
  expect(outcomes()).toEqual([{ outcome: 'loaded', durationMs: expect.any(Number) }]);
  const text = `An ${NAME}.`;
  expect(await findEntities(text)).toEqual({
    complete: true,
    unread: false,
    found: [{ kind: 'name', start: 3, end: 3 + NAME.length, score: 0.9 }]
  });
});

test('the npm package, which has no worker, downloads nothing', async () => {
  const module = jest.requireActual(
    '../../../client/src/features/chat/workers/createPiiModelWorker'
  );
  module.hasPiiModelWorker = false;
  try {
    retainPiiModel(model());
    await loadPiiModel();
  } finally {
    module.hasPiiModelWorker = true;
  }
  expect(fetchGuardrailModelFile).not.toHaveBeenCalled();
  await reportsSent();
  expect(outcomes()).toEqual([{ outcome: 'skipped', reason: 'unsupported' }]);
});

test('a text longer than the model reads counts as read once its first part is', async () => {
  retainPiiModel(model());
  await loadPiiModel();
  const { complete, found } = await findEntities(`${NAME}. ${'word '.repeat(5_000)}${NAME}`);
  expect(complete).toBe(true);
  expect(found).toHaveLength(1);
  expect((await findEntities(`${NAME} ${'word '.repeat(5_000)}`)).unread).toBe(true);
});

test('a file with another content never reaches the worker', async () => {
  retainPiiModel(model({ files: [{ name: 'model.onnx', size: 1, sha256: '0'.repeat(64) }] }));
  await loadPiiModel();
  expect(createPiiModelWorker).not.toHaveBeenCalled();
  await reportsSent();
  expect(outcomes()).toEqual([{ outcome: 'failed', reason: 'integrity' }]);
  // Not one this device can run: the patterns are all there is.
  expect(await findEntities(NAME)).toEqual({ found: [], complete: false, unread: false });
});

test('a wrong copy in the browser cache is loaded anew, past the cache', async () => {
  fetchGuardrailModelFile.mockResolvedValueOnce(new Uint8Array([1, 2, 3]).buffer);
  retainPiiModel(model());
  await loadPiiModel();
  expect(fetchGuardrailModelFile.mock.calls.map(([, , options]) => options)).toEqual([
    { reload: false },
    { reload: true }
  ]);
  expect((await findEntities(NAME)).complete).toBe(true);
});

test('ends at once when nothing uses it any more, also while it starts', async () => {
  const release = retainPiiModel(model());
  worker.postMessage = data => {
    worker.loaded = data;
  };
  const loading = loadPiiModel();
  while (!worker.loaded) await reportsSent();
  dropUnusedPiiModel();
  expect(worker.terminate).not.toHaveBeenCalled();
  release();
  dropUnusedPiiModel();
  expect(worker.terminate).toHaveBeenCalled();
  await loading;
  await reportsSent();
  expect(outcomes()).toEqual([]);
});

test('a failed download and a failed start are reported with their reason', async () => {
  fetchGuardrailModelFile.mockRejectedValue(new Error('offline'));
  retainPiiModel(model());
  await loadPiiModel();
  await reportsSent();
  expect(outcomes()).toEqual([{ outcome: 'failed', reason: 'network' }]);

  _resetPiiModelForTests();
  reportGuardrailBrowserModel.mockClear();
  fetchGuardrailModelFile.mockResolvedValue(new Uint8Array(content).buffer);
  useWorker({ loads: false });
  retainPiiModel(model());
  await loadPiiModel();
  await reportsSent();
  expect(outcomes()).toEqual([{ outcome: 'failed', reason: 'runtime' }]);
  expect(worker.terminate).toHaveBeenCalled();
});

test('weak devices, data saver and pages without the technology skip it', () => {
  const page = overrides => ({
    Worker: class {},
    WebAssembly: {},
    crypto: { subtle: {} },
    location: { protocol: 'https:' },
    navigator: { deviceMemory: 8, hardwareConcurrency: 8 },
    ...overrides
  });
  expect(modelObstacle(page())).toBeNull();
  // Not every browser says how much memory there is.
  expect(modelObstacle(page({ navigator: { hardwareConcurrency: 4 } }))).toBeNull();
  expect(modelObstacle(page({ navigator: { deviceMemory: 2 } }))).toBe('device');
  expect(modelObstacle(page({ navigator: { hardwareConcurrency: 2 } }))).toBe('device');
  expect(modelObstacle(page({ navigator: { connection: { saveData: true } } }))).toBe('save_data');
  expect(modelObstacle(page({ crypto: {} }))).toBe('unsupported');
  expect(modelObstacle(page({ Worker: undefined }))).toBe('unsupported');
  expect(modelObstacle(page({ location: { protocol: 'chrome-extension:' } }))).toBe('unsupported');
});

test('a skipped model is reported once and downloads nothing', async () => {
  define(window.navigator, 'hardwareConcurrency', 2);
  try {
    retainPiiModel(model());
    await loadPiiModel();
    await loadPiiModel();
    await reportsSent();
    expect(fetchGuardrailModelFile).not.toHaveBeenCalled();
    expect(outcomes()).toEqual([{ outcome: 'skipped', reason: 'device' }]);
    reportLateModel();
    await reportsSent();
    expect(outcomes()).toHaveLength(1);
  } finally {
    define(window.navigator, 'hardwareConcurrency', 8);
  }
});

test('reads only the piece that changed', async () => {
  retainPiiModel(model());
  await loadPiiModel();
  const first = `Dear all,\n\n${NAME} joins.\n\n`;
  await findEntities(`${first}See`);
  worker.read = [];
  const { found } = await findEntities(`${first}See you`);
  expect(worker.read).toEqual(['See you']);
  expect(found).toEqual([expect.objectContaining({ start: 11, end: 11 + NAME.length })]);
});

test('waits no longer than asked, and answers with what it has', async () => {
  useWorker({ answer: false });
  retainPiiModel(model());
  await loadPiiModel();
  const started = Date.now();
  expect(await findEntities(NAME, { waitMs: 30 })).toEqual({
    found: [],
    complete: false,
    unread: true
  });
  expect(Date.now() - started).toBeLessThan(1000);
});

test('stops a while after the last composer closed, and not before', async () => {
  const first = retainPiiModel(model());
  const second = retainPiiModel(model());
  await loadPiiModel();
  jest.useFakeTimers();
  first();
  first();
  jest.advanceTimersByTime(RELEASE_AFTER_MS + 1);
  expect(worker.terminate).not.toHaveBeenCalled();
  second();
  jest.advanceTimersByTime(RELEASE_AFTER_MS - 1);
  expect(worker.terminate).not.toHaveBeenCalled();
  jest.advanceTimersByTime(2);
  expect(worker.terminate).toHaveBeenCalled();
});

test('another version of the model replaces the one before', async () => {
  retainPiiModel(model());
  await loadPiiModel();
  const old = worker;
  useWorker();
  retainPiiModel(model({ version: 'v2' }));
  expect(old.terminate).toHaveBeenCalled();
  await loadPiiModel();
  expect((await findEntities(NAME)).complete).toBe(true);
});

describe('textPieces', () => {
  const joined = text => textPieces(text).map(piece => piece.text);

  test('a paragraph is one piece, also over single line breaks', () => {
    const address = 'Jörg Müller\nHauptstraße 12\n80331 München';
    expect(joined(`Hi\n\n${address}\n\nBye`)).toEqual(['Hi\n\n', `${address}\n\n`, 'Bye']);
  });

  test('a long paragraph is cut between sentences, never after a title', () => {
    const sentence = 'Bitte senden Sie den Vertrag an Dr. Koch in der Rechtsabteilung. ';
    const text = sentence.repeat(20);
    const pieces = textPieces(text);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      expect(piece.text.length).toBeLessThanOrEqual(PIECE_CHARS);
      expect(piece.text.startsWith('Bitte')).toBe(true);
      expect(text.slice(piece.start, piece.start + piece.text.length)).toBe(piece.text);
    }
    expect(pieces.map(piece => piece.text).join('')).toBe(text);
  });
});

describe('addEntityFindings', () => {
  const guardrail = { id: 'g', detectors: [], entities: { kinds: ['name', 'address'] } };
  const find = (kind, start, end, score = 0.9) => ({ kind, start, end, score });
  const add = (entities, { results = [], text = 'x'.repeat(60), rule = guardrail } = {}) =>
    addEntityFindings(results, text, entities, [rule]);

  test('counts the finds of the kinds a guardrail asks for, at its confidence', () => {
    const rule = { ...guardrail, entities: { kinds: ['name'], minScore: 0.8 } };
    const [result] = add([find('name', 0, 5), find('name', 6, 9, 0.7), find('address', 10, 20)], {
      rule
    });
    expect(result).toMatchObject({ id: 'g', kinds: { name: 1 }, complete: true });
    expect(add([find('address', 0, 5)], { rule })).toEqual([]);
  });

  test('a find inside one of a pattern, or in a placeholder, is dropped', () => {
    const results = [
      {
        id: 'g',
        findings: [{ kind: 'email', detector: 'builtin', start: 0, end: 20 }],
        kinds: { email: 1 },
        complete: true
      }
    ];
    expect(add([find('name', 2, 8)], { results })).toEqual(results);
    expect(add([find('name', 6, 12)], { text: "Dear <pii type='name' id='1'/>, hello" })).toEqual(
      []
    );
  });

  test('overlapping finds of one kind are one, over the whole passage', () => {
    const [result] = add([find('address', 0, 14), find('address', 8, 30)]);
    expect(result.kinds).toEqual({ address: 1 });
    expect(result.findings).toEqual([{ kind: 'address', detector: 'entities', start: 0, end: 30 }]);
  });

  test('a guardrail without the model keeps its results', () => {
    expect(add([find('name', 0, 5)], { rule: { id: 'g', detectors: [] } })).toEqual([]);
  });
});
