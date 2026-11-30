#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V270 specs — iHub holds no text watermark key (RAG-1183).
 *
 * The key store and the stored self-test results are deleted, the six fields of
 * iHub's former detector contract leave every model's `contentMarking.text`
 * (the model schema now rejects them), the Model Gateway setting leaves
 * platform.json, and everything else is left as it is.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  up,
  precondition,
  version,
  description,
  DECISIONS_FILE
} from '../migrations/V270__remove_ihub_watermark_keys.js';
import { removeKey } from '../migrations/utils.js';
import { modelConfigSchema } from '../validators/modelConfigSchema.js';

const REMOVED = [
  'keyHolder',
  'detectorCredentialRef',
  'tokenizer',
  'algorithm',
  'prf',
  'contextWidth'
];

let baseDir = null;

/** A migration context over a scratch contents directory, as the runner builds it. */
function makeCtx(dir) {
  const logs = [];
  const writes = [];
  const deletes = [];
  return {
    logs,
    writes,
    deletes,
    fileExists: rel =>
      fs
        .stat(path.join(dir, rel))
        .then(() => true)
        .catch(() => false),
    readJson: async rel => JSON.parse(await fs.readFile(path.join(dir, rel), 'utf8')),
    writeJson: async (rel, data) => {
      writes.push(rel);
      await fs.writeFile(path.join(dir, rel), JSON.stringify(data, null, 2), 'utf8');
    },
    deleteFile: async rel => {
      deletes.push(rel);
      await fs.unlink(path.join(dir, rel));
    },
    listFiles: async (directory, pattern) => {
      const suffix = pattern.replaceAll('*', '');
      try {
        return (await fs.readdir(path.join(dir, directory))).filter(name => name.endsWith(suffix));
      } catch {
        return [];
      }
    },
    removeKey,
    log: m => logs.push(['info', m]),
    warn: m => logs.push(['warn', m])
  };
}

async function setUp({ files = {}, platform, models = {} } = {}) {
  const dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
  await fs.mkdir(path.join(dir, 'config'), { recursive: true });
  await fs.mkdir(path.join(dir, 'models'), { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    await fs.writeFile(path.join(dir, rel), JSON.stringify(content), 'utf8');
  }
  if (platform) {
    await fs.writeFile(path.join(dir, 'config/platform.json'), JSON.stringify(platform), 'utf8');
  }
  for (const [id, model] of Object.entries(models)) {
    await fs.writeFile(path.join(dir, `models/${id}.json`), JSON.stringify(model), 'utf8');
  }
  return dir;
}

/** The writes besides the decisions file, which every first run writes. */
const contentWrites = ctx => ctx.writes.filter(rel => rel !== DECISIONS_FILE);

const readJson = async (dir, rel) => JSON.parse(await fs.readFile(path.join(dir, rel), 'utf8'));
const exists = (dir, rel) =>
  fs
    .stat(path.join(dir, rel))
    .then(() => true)
    .catch(() => false);

/** A vLLM model with iHub's former key-store detector settings. */
const legacyModel = (id, text = {}) => ({
  id,
  modelId: id,
  name: { en: id },
  description: { en: id },
  url: 'http://vllm.internal:8000/v1/chat/completions',
  provider: 'local',
  contextWindow: 8192,
  maxOutputTokens: 1024,
  contentMarking: {
    text: {
      by: 'ihub',
      scheme: 'vllm-gumbel',
      statementRef: 'doc-7',
      detectorUrl: 'https://vllm.internal:8000/watermark/v1/detect',
      keyHolder: 'ihub',
      detectorCredentialRef: 'wm-detector',
      tokenizer: 'org/tok',
      algorithm: 'gumbel',
      prf: 'philox',
      contextWidth: 4,
      ...text
    },
    image: { by: 'provider', statementRef: 'img-doc' }
  }
});

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'v270-'));
});

after(async () => {
  await fs.rm(baseDir, { recursive: true, force: true });
});

describe('V270 remove iHub watermark keys', () => {
  it('exports its version and description', () => {
    assert.equal(version, '270');
    assert.equal(description, 'remove_ihub_watermark_keys');
  });

  it('runs only when there is something to read', async () => {
    const empty = await fs.mkdtemp(path.join(baseDir, 'empty-'));
    assert.equal(await precondition(makeCtx(empty)), false);
    assert.equal(await precondition(makeCtx(await setUp())), false);
    assert.equal(
      await precondition(makeCtx(await setUp({ files: { 'config/watermark-keys.json': {} } }))),
      true
    );
    assert.equal(
      await precondition(
        makeCtx(await setUp({ files: { 'config/eu-ai-act-self-tests.json': {} } }))
      ),
      true
    );
    assert.equal(await precondition(makeCtx(await setUp({ platform: {} }))), true);
    assert.equal(await precondition(makeCtx(await setUp({ models: { m: { id: 'm' } } }))), true);
  });

  it('deletes the key store and the stored self-test results', async () => {
    const dir = await setUp({
      files: {
        'config/watermark-keys.json': {
          version: 1,
          nextSeq: { 2026: 2 },
          keys: [{ keyId: 'wm-2026-1', key: 'enc:abc', status: 'active' }]
        },
        'config/eu-ai-act-self-tests.json': {
          vl: { at: '2026-11-01T00:00:00Z', diagnosis: 'keys_match', state: 'passed' }
        },
        'config/credentials.json': { credentials: { 'wm-detector': { id: 'wm-detector' } } }
      }
    });
    const ctx = makeCtx(dir);
    await up(ctx);
    assert.equal(await exists(dir, 'config/watermark-keys.json'), false);
    assert.equal(await exists(dir, 'config/eu-ai-act-self-tests.json'), false);
    // Other config files are not touched; a credential the admin made stays theirs.
    assert.deepEqual(await readJson(dir, 'config/credentials.json'), {
      credentials: { 'wm-detector': { id: 'wm-detector' } }
    });
    assert.deepEqual(ctx.deletes.sort(), [
      'config/eu-ai-act-self-tests.json',
      'config/watermark-keys.json'
    ]);
    assert.ok(ctx.logs.some(([, m]) => /Deleted config\/watermark-keys\.json/.test(m)));
  });

  it('strips the six detector fields from every model and keeps the rest', async () => {
    const dir = await setUp({
      models: {
        held: legacyModel('held', { keyHolder: 'model' }),
        ihubKeys: legacyModel('ihubKeys')
      }
    });
    await up(makeCtx(dir));
    for (const id of ['held', 'ihubKeys']) {
      const model = await readJson(dir, `models/${id}.json`);
      for (const field of REMOVED) assert.equal(field in model.contentMarking.text, false);
      assert.equal(model.contentMarking.text.statementRef, 'doc-7');
      assert.deepEqual(model.contentMarking.image, { by: 'provider', statementRef: 'img-doc' });
      assert.equal(model.url, 'http://vllm.internal:8000/v1/chat/completions');
      assert.equal(model.contextWindow, 8192);
    }
    // The image already held the key: its detector URL is an image endpoint and stays.
    assert.equal(
      (await readJson(dir, 'models/held.json')).contentMarking.text.detectorUrl,
      'https://vllm.internal:8000/watermark/v1/detect'
    );
  });

  it('drops a detectorUrl that pointed to an iHub-contract detector', async () => {
    const dir = await setUp({
      models: {
        ihubKeys: legacyModel('ihubKeys', { detectorUrl: 'https://detector.internal:8443/detect' }),
        noHolder: legacyModel('noHolder', {
          keyHolder: undefined,
          detectorUrl: 'https://detector.internal:8443/detect'
        })
      }
    });
    await up(makeCtx(dir));
    for (const id of ['ihubKeys', 'noHolder']) {
      const text = (await readJson(dir, `models/${id}.json`)).contentMarking.text;
      assert.equal('detectorUrl' in text, false);
      assert.deepEqual(text, { by: 'ihub', scheme: 'vllm-gumbel', statementRef: 'doc-7' });
    }
  });

  it('a migrated model passes the model schema, which rejects the old fields', async () => {
    const before = legacyModel('m');
    assert.equal(modelConfigSchema.safeParse(before).success, false);
    const dir = await setUp({ models: { m: before } });
    await up(makeCtx(dir));
    const result = modelConfigSchema.safeParse(await readJson(dir, 'models/m.json'));
    assert.equal(result.success, true, JSON.stringify(result.error?.issues));
  });

  it('strips the fields wherever they sit, also on a provider marking', async () => {
    const dir = await setUp({
      models: {
        provider: {
          id: 'provider',
          contentMarking: { text: { by: 'provider', keyHolder: 'ihub', tokenizer: 't' } }
        },
        partial: { id: 'partial', contentMarking: { text: { by: 'ihub', contextWidth: 4 } } }
      }
    });
    await up(makeCtx(dir));
    assert.deepEqual((await readJson(dir, 'models/provider.json')).contentMarking, {
      text: { by: 'provider' }
    });
    assert.deepEqual((await readJson(dir, 'models/partial.json')).contentMarking, {
      text: { by: 'ihub' }
    });
  });

  it('writes no model that has nothing to strip', async () => {
    const dir = await setUp({
      models: {
        clean: {
          id: 'clean',
          contentMarking: {
            text: { by: 'ihub', scheme: 'vllm-gumbel', statementRef: 'doc' }
          }
        },
        unmarked: { id: 'unmarked' },
        imageOnly: { id: 'imageOnly', contentMarking: { image: { by: 'provider' } } },
        odd: { id: 'odd', contentMarking: { text: 'ihub' } }
      }
    });
    const ctx = makeCtx(dir);
    await up(ctx);
    assert.deepEqual(contentWrites(ctx), []);
  });

  it('removes gatewayUrl and gatewayCredentialRef from platform.json and keeps the rest', async () => {
    const dir = await setUp({
      platform: {
        defaultLanguage: 'en',
        provenance: {
          retentionDays: 365,
          watermark: {
            alpha: 0.001,
            minScoredTokens: 300,
            detectorTimeoutMs: 20000,
            gatewayUrl: 'https://gw.internal/v1/gateway/detections/text',
            gatewayCredentialRef: 'ifinder-gateway'
          }
        }
      }
    });
    const ctx = makeCtx(dir);
    await up(ctx);
    assert.deepEqual(await readJson(dir, 'config/platform.json'), {
      defaultLanguage: 'en',
      provenance: {
        retentionDays: 365,
        watermark: { alpha: 0.001, minScoredTokens: 300, detectorTimeoutMs: 20000 }
      }
    });
    assert.deepEqual(contentWrites(ctx), ['config/platform.json']);
  });

  it('removes either gateway field alone', async () => {
    for (const field of ['gatewayUrl', 'gatewayCredentialRef']) {
      const dir = await setUp({
        platform: { provenance: { watermark: { alpha: 0.01, [field]: 'x' } } }
      });
      await up(makeCtx(dir));
      assert.deepEqual(await readJson(dir, 'config/platform.json'), {
        provenance: { watermark: { alpha: 0.01 } }
      });
    }
  });

  it('writes no decisions file where no model is marked by iHub', async () => {
    const dir = await setUp({ models: { unmarked: { id: 'unmarked' } } });
    const ctx = makeCtx(dir);
    await up(ctx);
    assert.deepEqual(ctx.writes, []);
    assert.equal(await exists(dir, DECISIONS_FILE), false);
  });

  it('leaves a platform.json without the gateway setting unwritten', async () => {
    for (const platform of [
      { defaultLanguage: 'en' },
      { provenance: { retentionDays: 30 } },
      { provenance: { watermark: { alpha: 0.01 } } }
    ]) {
      const dir = await setUp({ platform });
      const ctx = makeCtx(dir);
      await up(ctx);
      assert.deepEqual(contentWrites(ctx), []);
      assert.deepEqual(await readJson(dir, 'config/platform.json'), platform);
    }
  });

  it('is idempotent', async () => {
    const dir = await setUp({
      files: { 'config/watermark-keys.json': { keys: [] } },
      platform: { provenance: { watermark: { gatewayUrl: 'https://gw/x' } } },
      models: { m: legacyModel('m') }
    });
    await up(makeCtx(dir));
    const again = makeCtx(dir);
    await up(again);
    assert.deepEqual(again.writes, []);
    assert.deepEqual(again.deletes, []);
  });

  describe('a rerun keeps the detector URL decisions of the first run', () => {
    const IMAGE_URL = 'https://vllm.internal:8000/watermark/v1/detect';
    const IHUB_URL = 'https://detector.internal:8443/detect';
    const models = () => ({
      held: legacyModel('held', { keyHolder: 'model', detectorUrl: IMAGE_URL }),
      ihubKeys: legacyModel('ihubKeys', { detectorUrl: IHUB_URL }),
      noHolder: legacyModel('noHolder', { keyHolder: undefined, detectorUrl: IHUB_URL })
    });
    const urlOf = async (dir, id) =>
      (await readJson(dir, `models/${id}.json`)).contentMarking.text.detectorUrl;

    async function assertDecided(dir) {
      assert.equal(await urlOf(dir, 'held'), IMAGE_URL);
      assert.equal(await urlOf(dir, 'ihubKeys'), undefined);
      assert.equal(await urlOf(dir, 'noHolder'), undefined);
      for (const id of ['held', 'ihubKeys', 'noHolder']) {
        const text = (await readJson(dir, `models/${id}.json`)).contentMarking.text;
        for (const field of REMOVED) assert.equal(field in text, false, `${id}.${field}`);
      }
    }

    it('records the decisions before it writes any model', async () => {
      const dir = await setUp({ models: models() });
      const ctx = makeCtx(dir);
      await up(ctx);
      assert.equal(ctx.writes[0], DECISIONS_FILE);
      assert.deepEqual(await readJson(dir, DECISIONS_FILE), {
        models: {
          'models/held.json': 'keep',
          'models/ihubKeys.json': 'drop',
          'models/noHolder.json': 'drop'
        }
      });
      await assertDecided(dir);
    });

    it('after a failure that followed the model writes', async () => {
      const dir = await setUp({
        platform: { provenance: { watermark: { gatewayUrl: 'https://gw/x' } } },
        models: models()
      });
      const failing = makeCtx(dir);
      const write = failing.writeJson;
      failing.writeJson = async (rel, data) => {
        if (rel === 'config/platform.json') throw new Error('disk full');
        return write(rel, data);
      };
      await assert.rejects(up(failing), /disk full/);
      // Every model is stripped already: `keyHolder` is gone from the kept one too.
      assert.equal(
        'keyHolder' in (await readJson(dir, 'models/held.json')).contentMarking.text,
        false
      );
      await up(makeCtx(dir));
      await assertDecided(dir);
      assert.equal(
        'gatewayUrl' in (await readJson(dir, 'config/platform.json')).provenance.watermark,
        false
      );
    });

    it('after a failure halfway through the model writes', async () => {
      const dir = await setUp({ models: models() });
      const failing = makeCtx(dir);
      const write = failing.writeJson;
      let modelWrites = 0;
      failing.writeJson = async (rel, data) => {
        if (rel.startsWith('models/') && ++modelWrites === 2) throw new Error('disk full');
        return write(rel, data);
      };
      await assert.rejects(up(failing), /disk full/);
      await up(makeCtx(dir));
      await assertDecided(dir);
    });

    it('after a successful run that was not recorded, and twice over', async () => {
      const dir = await setUp({ models: models() });
      await up(makeCtx(dir));
      for (let run = 0; run < 2; run += 1) {
        const again = makeCtx(dir);
        await up(again);
        assert.deepEqual(again.writes, []);
        await assertDecided(dir);
      }
    });

    it('decides a model the failed first run could not read once a rerun reads it', async () => {
      // Its only former field is the detector URL itself: nothing else marks it unmigrated.
      const only = legacyModel('only', { detectorUrl: IHUB_URL });
      for (const field of REMOVED) delete only.contentMarking.text[field];
      const dir = await setUp({
        platform: { provenance: { watermark: { gatewayUrl: 'https://gw/x' } } },
        models: models()
      });
      await fs.writeFile(path.join(dir, 'models/only.json'), '{ not json', 'utf8');
      const failing = makeCtx(dir);
      const write = failing.writeJson;
      failing.writeJson = async (rel, data) => {
        if (rel === 'config/platform.json') throw new Error('disk full');
        return write(rel, data);
      };
      await assert.rejects(up(failing), /disk full/);
      assert.deepEqual((await readJson(dir, DECISIONS_FILE)).unreadable, ['models/only.json']);
      // The admin repairs the file; the next start runs V270 again.
      await fs.writeFile(path.join(dir, 'models/only.json'), JSON.stringify(only), 'utf8');
      await up(makeCtx(dir));
      assert.equal(await urlOf(dir, 'only'), undefined);
      await assertDecided(dir);
      const decisions = await readJson(dir, DECISIONS_FILE);
      assert.equal(decisions.models['models/only.json'], 'drop');
      assert.equal('unreadable' in decisions, false);
    });

    it('a first run that had nothing to decide still marks a rerun as one', async () => {
      const dir = await setUp({
        platform: { provenance: { watermark: { gatewayUrl: 'https://gw/x' } } },
        models: {
          clean: {
            id: 'clean',
            contentMarking: { text: { by: 'ihub', scheme: 'vllm-gumbel' } }
          }
        }
      });
      const failing = makeCtx(dir);
      const write = failing.writeJson;
      failing.writeJson = async (rel, data) => {
        if (rel === 'config/platform.json') throw new Error('disk full');
        return write(rel, data);
      };
      await assert.rejects(up(failing), /disk full/);
      assert.deepEqual(await readJson(dir, DECISIONS_FILE), { models: {} });
      // An admin adds a current model with an image detector URL before the next start.
      const current = legacyModel('current', { detectorUrl: IMAGE_URL });
      for (const field of REMOVED) delete current.contentMarking.text[field];
      await fs.writeFile(path.join(dir, 'models/current.json'), JSON.stringify(current), 'utf8');
      await up(makeCtx(dir));
      assert.equal(await urlOf(dir, 'current'), IMAGE_URL);
    });

    it('leaves the detector URL of a model written after the first run alone', async () => {
      const dir = await setUp({ models: models() });
      await up(makeCtx(dir));
      const current = legacyModel('current', { detectorUrl: IHUB_URL });
      for (const field of REMOVED) delete current.contentMarking.text[field];
      await fs.writeFile(path.join(dir, 'models/current.json'), JSON.stringify(current), 'utf8');
      const again = makeCtx(dir);
      await up(again);
      assert.equal(await urlOf(dir, 'current'), IHUB_URL);
      assert.deepEqual(again.writes, []);
    });
  });

  it('skips a model file it cannot read and migrates the others', async () => {
    const dir = await setUp({ models: { good: legacyModel('good') } });
    await fs.writeFile(path.join(dir, 'models/broken.json'), '{ not json', 'utf8');
    const ctx = makeCtx(dir);
    await up(ctx);
    assert.equal(await fs.readFile(path.join(dir, 'models/broken.json'), 'utf8'), '{ not json');
    assert.equal(
      'keyHolder' in (await readJson(dir, 'models/good.json')).contentMarking.text,
      false
    );
    assert.ok(ctx.logs.some(([, m]) => /1 model\(s\), 1 unreadable skipped/.test(m)));
  });
});
