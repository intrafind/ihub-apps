// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Entity models in guardrails (#4434 slices 4 and 5): the lookup the
 * synchronous chain reads, the rounds that have the model read what the chain
 * asked for, the chain and the masking with an entity detector, the schema's
 * limits, the German surname rule, entity models on the Models page, and
 * installing a model's files from the catalogue
 * with its checksums.
 */
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { checkText } from '../../services/guardrails/GuardrailChain.js';
import { compileGuardrail } from '../../services/guardrails/guardrailConfig.js';
import { guardrailSchema } from '../../validators/guardrailsConfigSchema.js';
import { maskToolArguments } from '../../services/guardrails/pseudonymizer.js';
import {
  ENTITIES_PENDING,
  EntityLookup,
  entityKey,
  findingsOfSpans
} from '../../services/guardrails/detectors/entities/entityLookup.js';
import {
  MAX_PIECE_CHARS,
  resetEntityDetection,
  timeLimitFor,
  withEntities
} from '../../services/guardrails/detectors/entities/entityDetection.js';
import {
  guardrailConfigHash,
  resolveEvalDetector
} from '../../services/guardrails/evaluation/adapters.js';
import { _setEntityModelsDirForTests } from '../../services/guardrails/detectors/entities/modelInfo.js';
import {
  _setEntityModelConfigsForTests,
  entityModelInfo,
  listEntityModels
} from '../../services/guardrails/detectors/entities/entityModels.js';
import {
  assertModelUnused,
  guardrailsUsing,
  modelFileState,
  removeModelFiles,
  startInstall
} from '../../services/guardrails/detectors/entities/entityModelStore.js';
import {
  ENTITY_MODEL_CATALOGUE,
  catalogueModel
} from '../../services/guardrails/detectors/entities/catalogue.js';
import { modelConfigSchema } from '../../validators/modelConfigSchema.js';
import { dropCommonNouns } from '../../../shared/guardrails/entities/postprocess.js';

const noSecrets = { secrets: () => [], runRegex: undefined };

function guardrail(overrides = {}) {
  return compileGuardrail(
    guardrailSchema.parse({
      id: 'people',
      name: { en: 'People' },
      stages: ['input'],
      detectors: [{ type: 'entities', model: 'stub' }],
      action: 'block',
      message: { en: 'Names are not sent.' },
      appliesTo: { platform: true },
      ...overrides
    })
  );
}

describe('EntityLookup', () => {
  const detector = { type: 'entities', model: 'm' };

  it('notes a text it has not read and asks for another round', () => {
    const lookup = new EntityLookup();
    assert.throws(() => lookup.find(detector, 'Anna'), { code: ENTITIES_PENDING });
    assert.deepEqual(lookup.missingList(), [{ model: 'm', text: 'Anna' }]);
    assert.deepEqual(lookup.find(detector, ''), []);
  });

  it("reports the model's failure as the detector's", () => {
    const table = new Map([[entityKey('m', 'x'), { error: 'GUARDRAIL_TIMEOUT' }]]);
    assert.throws(() => new EntityLookup(table).find(detector, 'x'), { code: 'GUARDRAIL_TIMEOUT' });
  });

  it('keeps only the kinds and confidence the detector asks for', () => {
    const spans = [
      { start: 0, end: 4, kind: 'name', score: 0.9 },
      { start: 5, end: 9, kind: 'name', score: 0.4 },
      { start: 10, end: 14, kind: 'address', score: 0.99 }
    ];
    const found = findingsOfSpans({ kinds: ['name'], minScore: 0.5 }, spans);
    assert.deepEqual(found, [{ kind: 'name', detector: 'entities', start: 0, end: 4, score: 0.9 }]);
  });

  it('travels to the check thread as plain data', () => {
    const table = new Map([
      [entityKey('m', 'Anna'), { spans: [{ start: 0, end: 4, kind: 'name' }] }]
    ]);
    const copy = EntityLookup.fromJSON(JSON.parse(JSON.stringify(new EntityLookup(table))));
    assert.equal(copy.find(detector, 'Anna').length, 1);
  });
});

describe('German nouns that are also surnames', () => {
  it('keeps "Herr Koch" and drops "vom Koch"', () => {
    const text = 'Herr Koch hat das Rezept vom Koch.';
    const second = text.lastIndexOf('Koch');
    const spans = [
      { start: 5, end: 9, kind: 'name', score: 0.9 },
      { start: second, end: second + 4, kind: 'name', score: 0.8 }
    ];
    assert.deepEqual(
      dropCommonNouns(text, spans).map(span => span.start),
      [5]
    );
  });

  const nameAt = (text, word) => {
    const start = text.indexOf(word);
    return { start, end: start + word.length, kind: 'name' };
  };
  const kept = (text, spans) => dropCommonNouns(text, spans).length;

  it('keeps a surname written before the first name', () => {
    const text = 'Von: Müller, Hans';
    assert.equal(kept(text, [nameAt(text, 'Müller'), nameAt(text, 'Hans')]), 2);
  });

  it('keeps a surname after an academic title, with or without a dot', () => {
    for (const text of [
      'Termin bei Dr. med. Koch',
      'Gutachten von Prof. Dr.-Ing. Wagner',
      'Dipl.-Ing. Müller ruft an',
      'Frag Dr Koch'
    ]) {
      const word = ['Koch', 'Wagner', 'Müller'].find(each => text.includes(each));
      assert.equal(kept(text, [nameAt(text, word)]), 1, text);
    }
  });

  it('still drops a lone noun', () => {
    const text = 'Das Rezept vom Koch, bitte.';
    assert.equal(kept(text, [nameAt(text, 'Koch')]), 0);
  });

  it('keeps a two-word name and other kinds', () => {
    const text = 'Anna Koch wohnt in der Bäckerstraße.';
    const spans = [
      { start: 0, end: 9, kind: 'name' },
      { start: 23, end: 35, kind: 'address' }
    ];
    assert.equal(dropCommonNouns(text, spans).length, 2);
  });
});

describe('the schema of an entity detector', () => {
  const parse = overrides =>
    guardrailSchema.safeParse({
      id: 'people',
      name: { en: 'People' },
      stages: ['input'],
      detectors: [{ type: 'entities', model: 'stub' }],
      action: 'block',
      message: { en: 'No.' },
      appliesTo: { platform: true },
      ...overrides
    });

  it('accepts kinds, a minimum and a time limit', () => {
    const result = parse({
      detectors: [
        { type: 'entities', model: 'stub', kinds: ['name'], minScore: 0.6, timeoutMs: 1000 }
      ]
    });
    assert.equal(result.success, true);
  });

  it('refuses answers, two models, unknown kinds and the browser', () => {
    assert.equal(parse({ stages: ['output'] }).success, false);
    assert.equal(
      parse({
        detectors: [
          { type: 'entities', model: 'a' },
          { type: 'entities', model: 'b' }
        ]
      }).success,
      false
    );
    assert.equal(
      parse({ detectors: [{ type: 'entities', model: 'a', kinds: ['email'] }] }).success,
      false
    );
    assert.equal(parse({ detectors: [{ type: 'entities', model: '../x' }] }).success, false);
    assert.equal(parse({ browser: { enabled: true, mode: 'test' } }).success, false);
  });

  it('may mask', () => {
    assert.equal(parse({ action: 'mask', stages: ['input'] }).success, true);
  });
});

describe('a guardrail with an entity model', () => {
  let service;
  let root;
  const requests = [];

  before(async () => {
    service = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => (body += chunk));
      req.on('end', () => {
        const { data } = JSON.parse(body);
        requests.push(data.text);
        const entities = [];
        for (const match of data.text.matchAll(/Anna Berg|NAME_1/g)) {
          entities.push({
            entity: 'PER',
            score: 0.97,
            start: match.index,
            end: match.index + match[0].length
          });
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: { entities } }));
      });
    });
    await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-entities-'));
    _setEntityModelsDirForTests(root);
    _setEntityModelConfigsForTests([
      {
        id: 'stub',
        modelId: 'stub',
        modelType: 'entities',
        provider: 'ner-service',
        url: `http://127.0.0.1:${service.address().port}`,
        name: { en: 'Stub' },
        description: { en: 'Stub' },
        entities: { kinds: { PER: 'name' } }
      }
    ]);
  });

  afterEach(() => {
    requests.length = 0;
    resetEntityDetection();
  });

  after(async () => {
    _setEntityModelsDirForTests(null);
    _setEntityModelConfigsForTests(null);
    resetEntityDetection();
    service.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  const check = (guardrails, text) =>
    withEntities(guardrails, lookup =>
      checkText(
        { stage: 'input', parts: [{ part: 'userMessage', text }], guardrails },
        { ...noSecrets, entities: lookup?.find ?? null }
      )
    );

  it('blocks a message with a name the model finds', async () => {
    const { verdict, results } = await check([guardrail()], 'Bitte schreib an Anna Berg.');
    assert.equal(verdict, 'block');
    assert.deepEqual(results[0].kinds, { name: 1 });
    assert.equal(results[0].failure, null);
  });

  it('passes a message without one', async () => {
    const { verdict } = await check([guardrail()], 'Wie spät ist es?');
    assert.equal(verdict, 'pass');
  });

  it('reads a text once for every guardrail that asks, in one round', async () => {
    let rounds = 0;
    const guardrails = [guardrail({ id: 'first' }), guardrail({ id: 'second' })];
    const result = await withEntities(guardrails, lookup => {
      rounds += 1;
      return checkText(
        { stage: 'input', parts: [{ part: 'userMessage', text: 'Anna Berg' }], guardrails },
        { ...noSecrets, entities: lookup?.find ?? null }
      );
    });
    assert.equal(rounds, 2);
    assert.equal(requests.length, 1);
    assert.equal(result.verdict, 'block');
  });

  it('answers the same text from the cache', async () => {
    await check([guardrail()], 'Anna Berg');
    await check([guardrail()], 'Anna Berg');
    assert.equal(requests.length, 1);
  });

  it("follows the guardrail's onError when the model is not there", async () => {
    const closed = await check(
      [guardrail({ detectors: [{ type: 'entities', model: 'absent' }], onError: 'closed' })],
      'Anna Berg'
    );
    assert.equal(closed.verdict, 'block');
    assert.equal(closed.results[0].failure, 'error');
    const open = await check(
      [guardrail({ detectors: [{ type: 'entities', model: 'absent' }], onError: 'open' })],
      'Anna Berg'
    );
    assert.equal(open.verdict, 'pass');
  });

  it('ignores what the model finds inside a placeholder', async () => {
    const { verdict } = await check(
      [guardrail()],
      "Bitte schreib an Herrn <pii type='name' id='1'/>."
    );
    assert.equal(verdict, 'pass');
  });

  it('fails the detector, not the call, without a lookup', () => {
    const { results } = checkText(
      { stage: 'input', parts: [{ part: 'userMessage', text: 'x' }], guardrails: [guardrail()] },
      noSecrets
    );
    assert.equal(results[0].failure, 'error');
  });

  it('gives a long text its limit for every piece', () => {
    assert.equal(timeLimitFor(1000, 10), 1000);
    assert.equal(timeLimitFor(1000, MAX_PIECE_CHARS * 3 + 1), 4000);
    assert.equal(timeLimitFor(50, 10), 200);
  });

  it('reads many texts of one check within one budget', async () => {
    const guardrails = [guardrail({ scope: ['userMessage', 'history'] })];
    const parts = Array.from({ length: 40 }, (_, index) => ({
      part: index === 39 ? 'userMessage' : 'history',
      text: `Nachricht ${index} an Anna Berg`
    }));
    const { verdict, results } = await withEntities(guardrails, lookup =>
      checkText(
        { stage: 'input', parts, guardrails },
        { ...noSecrets, entities: lookup?.find ?? null }
      )
    );
    assert.equal(verdict, 'block');
    assert.equal(results[0].failure, null);
    assert.equal(requests.length, 40);
  });

  it('masks a name in tool arguments', async () => {
    const masking = [guardrail({ action: 'mask', stages: ['toolArguments'] })];
    const args = { to: 'Anna Berg', subject: 'Hallo Anna Berg' };
    const { args: masked, map } = await withEntities(masking, lookup =>
      maskToolArguments(args, masking, { ...noSecrets, entities: lookup?.find ?? null })
    );
    assert.equal(map.incomplete, null);
    assert.equal(masked.to, "<pii type='name' id='1'/>");
    assert.equal(masked.subject, "Hallo <pii type='name' id='1'/>");
  });
});

describe('evaluating a guardrail with an entity model', () => {
  it('keeps the hash of a guardrail without one, and changes it with minScore', () => {
    const patterns = { detectors: [{ type: 'builtin', patterns: ['email'] }] };
    const withModel = {
      detectors: [...patterns.detectors, { type: 'entities', model: 'm', minScore: 0.5 }]
    };
    const stricter = {
      detectors: [...patterns.detectors, { type: 'entities', model: 'm', minScore: 0.8 }]
    };
    assert.notEqual(guardrailConfigHash(withModel), guardrailConfigHash(patterns));
    assert.notEqual(guardrailConfigHash(withModel), guardrailConfigHash(stricter));
    assert.equal(
      guardrailConfigHash(patterns),
      guardrailConfigHash({ detectors: [...patterns.detectors, { type: 'secrets' }] })
    );
  });

  it('refuses a guardrail that does not exist', async () => {
    await assert.rejects(resolveEvalDetector({ kind: 'guardrail', guardrailId: 'nope' }), {
      code: 'GUARDRAIL_EVAL_DETECTOR_UNAVAILABLE'
    });
  });
});

describe('entity models on the Models page', () => {
  const base = {
    id: 'people-ner',
    modelId: 'people-ner',
    name: { en: 'People' },
    description: { en: 'Finds people' },
    modelType: 'entities',
    provider: 'onnx',
    entities: { kinds: { PER: 'name' } }
  };

  it('accepts an entity model with its settings', () => {
    assert.ok(modelConfigSchema.safeParse(base).success);
    assert.ok(
      modelConfigSchema.safeParse({
        ...base,
        provider: 'ner-service',
        url: 'http://ner:8000',
        modelId: 'Davlan/xlm-roberta-base-ner-hrl'
      }).success
    );
  });

  it('ties the entity providers and settings to the type', () => {
    const fails = (model, field) => {
      const result = modelConfigSchema.safeParse(model);
      assert.equal(result.success, false);
      assert.ok(
        result.error.issues.some(issue => issue.path[0] === field),
        JSON.stringify(result.error.issues)
      );
    };
    fails({ ...base, provider: 'openai' }, 'provider');
    fails({ ...base, modelType: 'chat' }, 'provider');
    fails({ ...base, provider: 'ner-service' }, 'url');
    fails({ ...base, entities: undefined }, 'entities');
    fails({ ...base, entities: { kinds: {} } }, 'entities');
    fails({ ...base, entities: { kinds: { PER: 'shoeSize' } } }, 'entities');
    fails({ ...base, id: '.hidden' }, 'id');
    const chat = { ...base, modelType: 'chat', provider: 'openai', url: 'https://x.test' };
    fails(chat, 'entities');
  });

  it('lists the enabled models that can read a text', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-entity-models-'));
    try {
      await fs.mkdir(path.join(root, 'people-ner'));
      for (const name of ['model.onnx', 'tokenizer.json', 'config.json']) {
        await fs.writeFile(path.join(root, 'people-ner', name), 'x');
      }
      _setEntityModelConfigsForTests([
        base,
        { ...base, id: 'no-files', modelId: 'no-files' },
        { ...base, id: 'off', modelId: 'off', enabled: false },
        {
          ...base,
          id: 'service',
          provider: 'ner-service',
          url: 'http://ner:8000',
          modelId: 'ner'
        },
        {
          ...base,
          id: 'analyzer',
          provider: 'presidio',
          url: 'http://presidio:3000',
          modelId: 'presidio-analyzer'
        },
        { ...base, id: 'chat-model', modelType: 'chat', provider: 'openai' }
      ]);
      const models = await listEntityModels({ root });
      assert.deepEqual(
        models.map(model => model.id),
        ['analyzer', 'people-ner', 'service']
      );
      assert.deepEqual(models[2].info.service, { url: 'http://ner:8000', model: 'ner' });
      assert.deepEqual(models[0].info.service, {
        protocol: 'presidio',
        url: 'http://presidio:3000',
        model: 'presidio-analyzer'
      });
      assert.equal(models[1].bytes, 1);
    } finally {
      _setEntityModelConfigsForTests(null);
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('reads the settings of a model, not a file', () => {
    const info = entityModelInfo({
      ...base,
      entities: { kinds: { PER: 'name' }, minScore: 0.7, licence: { model: 'MIT' } }
    });
    assert.equal(info.name, 'People');
    assert.equal(info.minScore, 0.7);
    assert.equal(info.licence.model, 'MIT');
    assert.equal(info.service, undefined);
  });
});

describe('installing the files of an entity model', () => {
  let server;
  let root;
  const files = { 'model.bin': Buffer.from('model bytes'), 'tok.json': Buffer.from('{"a":1}') };
  const sha = buffer => crypto.createHash('sha256').update(buffer).digest('hex');

  const entry = (overrides = {}) => ({
    id: 'tiny',
    name: 'Tiny',
    description: { en: 'Tiny' },
    source: 'https://example.com/tiny',
    revision: 'r1',
    files: [
      {
        url: `http://127.0.0.1:${server.address().port}/model.bin`,
        as: 'model.onnx',
        size: files['model.bin'].length,
        sha256: sha(files['model.bin'])
      },
      {
        url: `http://127.0.0.1:${server.address().port}/tok.json`,
        as: 'tokenizer.json',
        size: files['tok.json'].length,
        sha256: sha(files['tok.json'])
      },
      {
        url: `http://127.0.0.1:${server.address().port}/tok.json`,
        as: 'config.json',
        size: files['tok.json'].length,
        sha256: sha(files['tok.json'])
      }
    ],
    settings: { kinds: { PER: 'name' } },
    ...overrides
  });

  // The model on the Models page; its folder is its id, not the catalogue's.
  const model = {
    id: 'my-tiny',
    modelType: 'entities',
    provider: 'onnx',
    entities: { kinds: { PER: 'name' }, catalogueId: 'tiny' }
  };

  before(async () => {
    server = http.createServer((req, res) => {
      const body = files[req.url.slice(1)];
      if (!body) {
        res.statusCode = 404;
        res.end();
        return;
      }
      res.end(body);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  });

  afterEach(async () => {
    if (root) await fs.rm(root, { recursive: true, force: true });
    root = null;
  });

  after(() => server.close());

  it('downloads and checks the files of a catalogue model', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-entity-store-'));
    const catalogue = [entry()];
    const before = await modelFileState(model, { root, catalogue });
    assert.equal(before.state, 'missing');
    assert.equal(before.installable, true);
    const { finished } = await startInstall(model, { root, catalogue });
    await assert.rejects(startInstall(model, { root, catalogue }), {
      code: 'ENTITY_MODEL_INSTALLING'
    });
    await finished;
    const after = await modelFileState(model, { root, catalogue });
    assert.equal(after.state, 'installed');
    assert.equal(after.bytes, files['model.bin'].length);
    // The settings live with the model, not in its folder.
    assert.deepEqual((await fs.readdir(path.join(root, 'my-tiny'))).sort(), [
      'config.json',
      'model.onnx',
      'tokenizer.json'
    ]);
    await assert.rejects(startInstall(model, { root, catalogue }), {
      code: 'ENTITY_MODEL_EXISTS'
    });
  });

  it('refuses a file whose checksum differs and keeps nothing', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-entity-store-'));
    const bad = entry();
    bad.files[0] = { ...bad.files[0], sha256: '0'.repeat(64) };
    const { finished } = await startInstall(model, { root, catalogue: [bad] });
    await finished;
    const state = await modelFileState(model, { root, catalogue: [bad] });
    assert.equal(state.state, 'failed');
    assert.equal(state.error, 'CHECKSUM_MISMATCH');
    await assert.rejects(fs.access(path.join(root, 'my-tiny')));
    // Removing the files forgets the failed install.
    await removeModelFiles('my-tiny', { root });
    const again = await modelFileState(model, { root, catalogue: [bad] });
    assert.equal(again.state, 'missing');
  });

  it('removes the download folders an interrupted install left', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-entity-store-'));
    const leftover = path.join(root, '.installing', `my-tiny-${crypto.randomUUID()}`);
    const other = path.join(root, '.installing', `my-tiny-two-${crypto.randomUUID()}`);
    await fs.mkdir(leftover, { recursive: true });
    await fs.mkdir(other, { recursive: true });
    const { finished } = await startInstall(model, { root, catalogue: [entry()] });
    await finished;
    await assert.rejects(fs.access(leftover));
    // The folders of another model whose id starts the same stay.
    await fs.access(other);
  });

  it('can start the install again when its first state write fails', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-entity-store-'));
    // A file where the install folder belongs makes every state write fail.
    await fs.writeFile(path.join(root, '.installing'), 'x');
    await assert.rejects(startInstall(model, { root, catalogue: [entry()] }));
    await fs.rm(path.join(root, '.installing'));
    const { finished } = await startInstall(model, { root, catalogue: [entry()] });
    await finished;
    assert.equal((await modelFileState(model, { root, catalogue: [entry()] })).state, 'installed');
  });

  it('says a folder lacks files instead of offering an install it would refuse', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-entity-store-'));
    await fs.mkdir(path.join(root, 'my-tiny'));
    await fs.writeFile(path.join(root, 'my-tiny', 'config.json'), '{}');
    const state = await modelFileState(model, { root, catalogue: [entry()] });
    assert.equal(state.state, 'incomplete');
    assert.equal(state.installable, false);
  });

  it('refuses a file of another size', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-entity-store-'));
    const bad = entry();
    bad.files[0] = { ...bad.files[0], size: 3 };
    const { finished } = await startInstall(model, { root, catalogue: [bad] });
    await finished;
    const state = await modelFileState(model, { root, catalogue: [bad] });
    assert.equal(state.error, 'SIZE_MISMATCH');
  });

  it('keeps a model a guardrail reads with', () => {
    const users = [
      guardrail({ id: 'uses-tiny', detectors: [{ type: 'entities', model: 'my-tiny' }] })
    ];
    assert.deepEqual(guardrailsUsing(users, 'my-tiny'), ['uses-tiny']);
    assert.throws(() => assertModelUnused('my-tiny', users), {
      code: 'ENTITY_MODEL_IN_USE',
      details: { guardrailIds: ['uses-tiny'] }
    });
    assert.doesNotThrow(() => assertModelUnused('other', users));
  });

  it('uses files placed by hand as they are', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-entity-store-'));
    const placed = { id: 'placed', modelType: 'entities', provider: 'onnx', entities: {} };
    assert.deepEqual(await modelFileState(placed, { root, catalogue: [] }), {
      state: 'missing',
      installable: false,
      totalBytes: null
    });
    await fs.mkdir(path.join(root, 'placed'));
    for (const name of ['model.onnx', 'tokenizer.json', 'config.json']) {
      await fs.writeFile(path.join(root, 'placed', name), 'x');
    }
    const state = await modelFileState(placed, { root, catalogue: [] });
    assert.equal(state.state, 'installed');
    assert.equal(
      (await modelFileState({ ...placed, provider: 'ner-service' }, { root })).state,
      'service'
    );
  });

  it('lets only one of two installs started at once run', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-entity-store-'));
    const catalogue = [entry()];
    // A claim of another worker, fresh: this one refuses.
    await fs.mkdir(path.join(root, '.installing', 'my-tiny.lock'), { recursive: true });
    await assert.rejects(startInstall(model, { root, catalogue }), {
      code: 'ENTITY_MODEL_INSTALLING'
    });
    // A claim left by a worker that died long ago is taken over.
    const old = new Date(Date.now() - 10 * 60_000);
    await fs.utimes(path.join(root, '.installing', 'my-tiny.lock'), old, old);
    await (
      await startInstall(model, { root, catalogue })
    ).finished;
    assert.equal((await modelFileState(model, { root, catalogue })).state, 'installed');
    await assert.rejects(fs.access(path.join(root, '.installing', 'my-tiny.lock')));
  });

  it('installs only a model whose files the catalogue has', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-entity-store-'));
    const catalogue = [entry()];
    const refused = { code: 'ENTITY_MODEL_NOT_INSTALLABLE' };
    await assert.rejects(startInstall({ ...model, id: '../etc' }, { root, catalogue }), refused);
    await assert.rejects(
      startInstall({ ...model, entities: { kinds: {} } }, { root, catalogue }),
      refused
    );
    await assert.rejects(
      startInstall(
        { ...model, entities: { kinds: {}, catalogueId: 'other' } },
        { root, catalogue }
      ),
      refused
    );
    await assert.rejects(
      startInstall({ ...model, provider: 'ner-service' }, { root, catalogue }),
      refused
    );
    await assert.rejects(startInstall(null, { root, catalogue }), refused);
  });
});

describe('the shipped catalogue', () => {
  it('pins every file to a revision with its size and checksum', () => {
    for (const model of ENTITY_MODEL_CATALOGUE) {
      for (const file of model.files) {
        assert.match(file.url, new RegExp(`/resolve/${model.revision}/`));
        assert.match(file.sha256, /^[0-9a-f]{64}$/);
        assert.ok(file.size > 0);
      }
      assert.deepEqual([...new Set(model.files.map(file => file.as))].sort(), [
        'NOTICE',
        'config.json',
        'model.onnx',
        'tokenizer.json',
        'tokenizer_config.json'
      ]);
      // A new model from the entry is a valid entity model.
      const config = catalogueModel(model);
      const parsed = modelConfigSchema.safeParse(config);
      assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
      assert.equal(config.entities.catalogueId, model.id);
    }
  });
});
