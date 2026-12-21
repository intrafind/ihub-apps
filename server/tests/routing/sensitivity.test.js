// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Automatic model routing, observe mode (concept
 * `concepts/auto-model-routing-2026-12/`, issue #2900).
 *
 * Pinned here: the shipped policy is valid and off; the schema refuses a rule
 * that names an unknown level or both kinds and keywords; a valid IBAN raises
 * the level and one with a wrong checksum or on the allowlist does not; the
 * tax id rule needs two hits; the e-mail rule counts different addresses
 * outside the own domains; a switched-off keyword rule does nothing; app and
 * group minimum levels apply; a failing detector raises the level instead of
 * lowering it; an unknown clearance counts as the lowest level; eligibility
 * never names a model below the level; observe mode schedules a check only
 * when on, counts it with closed labels and never throws; and nothing it
 * returns or records holds the text.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MODEL_ROUTING_OFF,
  modelRoutingConfigSchema,
  describeRoutingIssue
} from '../../validators/modelRoutingConfigSchema.js';
import { modelConfigSchema } from '../../validators/modelConfigSchema.js';
import {
  clearanceRank,
  highestLevel,
  isClearedFor,
  levelRank
} from '../../../shared/routing/levels.js';
import { allowlistKey, assessLevel } from '../../services/routing/sensitivity.js';
import { assessEligibility } from '../../services/routing/decide.js';
import { routingModeFor } from '../../services/routing/routingPolicy.js';
import {
  MAX_OBSERVED_CHARS,
  assessObservedTurn,
  conversationText,
  observeSensitivity,
  resolveObservedModel
} from '../../services/routing/observeTurn.js';
import { initializeMetrics, METRIC_LABEL_KEYS } from '../../telemetry/metrics.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const shipped = JSON.parse(
  fs.readFileSync(path.join(here, '../../defaults/config/modelRouting.json'), 'utf8')
);

/** The shipped rules, switched to observe, with overrides. */
function policy(overrides = {}) {
  return modelRoutingConfigSchema.parse({ ...shipped, mode: 'observe', ...overrides });
}

const VALID_IBAN = 'DE02 1203 0000 0000 2020 51';
const WRONG_IBAN = 'DE02 1203 0000 0000 2020 52';
const TEST_IBAN = 'DE89 3704 0044 0532 0130 00';
// Two valid German tax ids (check digit by ISO 7064 MOD 11,10).
const TAX_IDS = ['86095742719', '47036892816'];

const models = [
  { id: 'cloud', enabled: true },
  { id: 'eu-cloud', enabled: true, dataHandling: { maxSensitivity: 'internal' } },
  { id: 'onprem', enabled: true, dataHandling: { maxSensitivity: 'confidential' } },
  { id: 'onprem-off', enabled: false, dataHandling: { maxSensitivity: 'confidential' } }
];

describe('modelRouting.json schema', () => {
  it('ships valid and off', () => {
    const parsed = modelRoutingConfigSchema.parse(shipped);
    assert.equal(parsed.mode, 'off');
    assert.equal(routingModeFor(parsed, 'any-app'), 'off');
    assert.equal(modelRoutingConfigSchema.safeParse(MODEL_ROUTING_OFF).success, true);
  });

  it('refuses a rule with an unknown level, or with both kinds and keywords', () => {
    const unknown = modelRoutingConfigSchema.safeParse({
      ...shipped,
      levelRules: [{ id: 'x', kinds: ['iban'], level: 'secret' }]
    });
    assert.equal(unknown.success, false);
    const both = modelRoutingConfigSchema.safeParse({
      ...shipped,
      levelRules: [{ id: 'x', kinds: ['iban'], keywords: ['a'], level: 'internal' }]
    });
    assert.equal(both.success, false);
    const misspelt = modelRoutingConfigSchema.safeParse({ ...shipped, mdoe: 'observe' });
    assert.equal(misspelt.success, false);
    const twice = modelRoutingConfigSchema.safeParse({
      ...shipped,
      levelRules: [{ id: 'x', kinds: ['deTaxId', 'deTaxId'], minCount: 2, level: 'internal' }]
    });
    assert.equal(twice.success, false);
  });

  it('refuses a minimum level that is not defined, and the modes routing does not have yet', () => {
    assert.equal(
      modelRoutingConfigSchema.safeParse({ ...shipped, floors: { apps: { hr: 'top-secret' } } })
        .success,
      false
    );
    assert.equal(
      modelRoutingConfigSchema.safeParse({ ...shipped, mode: 'enforce' }).success,
      false
    );
  });

  it('logs where a policy is invalid without the admin keys or input', () => {
    // Two files: a level that is not defined is only checked once the shape is valid.
    const logged = [
      { appModes: { 'alice@example.com': 'loud' } },
      { floors: { groups: { 'bob@example.com': 'top-secret' } } },
      {
        levels: [
          { id: 'public', name: { en: 'Public', 'carol@example.com': 'x' } },
          ...shipped.levels.slice(1)
        ]
      }
    ]
      .flatMap(change => modelRoutingConfigSchema.safeParse({ ...shipped, ...change }).error.issues)
      .map(describeRoutingIssue)
      .join('; ');
    assert.ok(logged.includes('appModes.*'), logged);
    assert.ok(logged.includes('floors.groups.*'), logged);
    assert.ok(logged.includes('levels.0.name.*'), logged);
    assert.equal(/example\.com|top-secret|loud/.test(logged), false, logged);
  });

  it('lets a model carry its clearance with who approved it', () => {
    const model = modelConfigSchema.safeParse({
      id: 'onprem',
      modelId: 'mistral',
      name: { en: 'Mistral' },
      description: { en: 'On our servers' },
      provider: 'openai',
      url: 'http://localhost:8000/v1/chat/completions',
      dataHandling: {
        maxSensitivity: 'confidential',
        approvedBy: 'DPO',
        approvedAt: '2026-12-01',
        reference: 'DPIA 2026-17'
      }
    });
    assert.equal(model.success, true, JSON.stringify(model.error?.issues));
  });
});

describe('the level of a turn', () => {
  it('counts past the 50 findings a guardrail shows', () => {
    const p = policy();
    // 60 copies of one address, then four more: five distinct addresses.
    const repeated = Array.from({ length: 60 }, () => 'a@outside.test').join(' ');
    const others = ['b', 'c', 'd', 'e'].map(name => `${name}@outside.test`).join(' ');
    const many = assessLevel(p, { text: `${repeated} ${others}` });
    assert.ok(
      many.levelSources.some(s => s.id === 'many-emails'),
      JSON.stringify(many.levelSources)
    );
    // 60 allowlisted IBANs do not hide a real one after them.
    const allowlisted = Array.from({ length: 60 }, () => TEST_IBAN).join(' ');
    const hidden = assessLevel(p, { text: `${allowlisted} ${VALID_IBAN}` });
    assert.equal(hidden.level, 'confidential');
  });

  it('treats a scan that reached its own limit as unsure', () => {
    const p = policy();
    // 1,000 repeats fill the built-in scan; the four other addresses after them are never seen.
    const repeated = Array.from({ length: 1000 }, () => 'a@outside.test').join(' ');
    const others = ['b', 'c', 'd', 'e'].map(name => `${name}@outside.test`).join(' ');
    const result = assessLevel(p, { text: `${repeated} ${others}` });
    assert.equal(result.truncated, true);
    assert.ok(result.levelSources.some(s => s.source === 'scan_limit'));
    assert.equal(
      levelRank(p.levels, result.level) >= levelRank(p.levels, p.unsure.detectorError),
      true
    );
  });

  it('treats a scan cut short like a failed detector', () => {
    const p = policy();
    const cut = assessLevel(p, { text: 'x', match: () => ({ hits: [], truncated: true }) });
    assert.equal(cut.truncated, true);
    assert.equal(cut.level, p.unsure.detectorError);
    assert.ok(cut.levelSources.some(s => s.source === 'scan_limit'));
  });

  it('raises on a valid IBAN only', () => {
    const p = policy();
    const valid = assessLevel(p, { text: `Bitte überweise an ${VALID_IBAN}.` });
    assert.equal(valid.level, 'confidential');
    assert.deepEqual(
      valid.levelSources.filter(s => s.source === 'rule').map(s => s.id),
      ['iban']
    );
    assert.equal(assessLevel(p, { text: `Konto ${WRONG_IBAN}` }).level, 'public');
    assert.equal(assessLevel(p, { text: `Beispiel: ${TEST_IBAN}` }).level, 'public');
  });

  it('compares allowlist values without spaces and case', () => {
    assert.equal(allowlistKey('de89 3704-0044.0532 0130 00'), 'DE89370400440532013000');
    const own = policy({ allowlist: { values: [VALID_IBAN.toLowerCase()], emailDomains: [] } });
    assert.equal(assessLevel(own, { text: VALID_IBAN }).level, 'public');
  });

  it('needs two tax ids', () => {
    const p = policy();
    assert.equal(assessLevel(p, { text: `Steuer-ID ${TAX_IDS[0]}` }).level, 'public');
    assert.equal(
      assessLevel(p, { text: `IDs ${TAX_IDS[0]} und ${TAX_IDS[1]}` }).level,
      'confidential'
    );
  });

  it('counts different e-mail addresses outside the own domains', () => {
    const p = policy({ allowlist: { values: [], emailDomains: ['example.org'] } });
    const signature = Array.from({ length: 8 }, () => 'Max Muster <max@partner.de>').join('\n');
    assert.equal(assessLevel(p, { text: signature }).level, 'public');
    const own = Array.from({ length: 8 }, (_, i) => `p${i}@sales.example.org`).join(', ');
    assert.equal(assessLevel(p, { text: own }).level, 'public');
    const five = Array.from({ length: 5 }, (_, i) => `p${i}@partner.de`).join(', ');
    assert.equal(assessLevel(p, { text: five }).level, 'internal');
  });

  it('ignores a switched-off keyword rule and applies a switched-on one', () => {
    const text = 'Dieses Dokument ist STRENG VERTRAULICH.';
    assert.equal(assessLevel(policy(), { text }).level, 'public');
    const on = policy({
      levelRules: shipped.levelRules.map(rule =>
        rule.id === 'marked-confidential' ? { ...rule, enabled: true } : rule
      )
    });
    assert.equal(assessLevel(on, { text }).level, 'strictly-confidential');
  });

  it('applies app and group minimum levels and the start level', () => {
    const p = policy({
      floors: { apps: { hr: 'confidential' }, groups: { finance: 'internal' } },
      unsure: { startLevel: 'internal', detectorError: 'confidential' }
    });
    assert.equal(assessLevel(p, { text: 'Hallo' }).level, 'internal');
    assert.equal(assessLevel(p, { text: 'Hallo', appId: 'hr' }).level, 'confidential');
    const group = assessLevel(p, { text: 'Hallo', groups: ['finance', 'users'] });
    assert.deepEqual(
      group.levelSources.map(s => s.source),
      ['floor_group']
    );
  });

  it('treats a failing detector as sensitive, never as harmless', () => {
    const p = policy();
    const result = assessLevel(p, {
      text: 'x',
      match: () => {
        throw new Error('boom');
      }
    });
    assert.equal(result.detectorError, true);
    assert.equal(result.level, 'confidential');
  });

  it('holds rule ids and counts, never the text or the value', () => {
    const result = assessLevel(policy(), { text: `Konto ${VALID_IBAN}` });
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes('DE02'), false);
    assert.equal(serialized.includes('Konto'), false);
  });

  it('stays fast on long German text', () => {
    const p = policy();
    const text =
      'Sehr geehrte Damen und Herren, für Rückfragen stehe ich gern zur Verfügung. '.repeat(1400);
    const started = process.hrtime.bigint();
    assessLevel(p, { text });
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    // The budget is 25 ms p95 on the reference VM; this guards against a regression of an order of magnitude.
    assert.ok(ms < 500, `took ${ms} ms`);
  });
});

describe('levels and clearance', () => {
  const levels = shipped.levels;

  it('counts an unknown or missing clearance as the lowest level', () => {
    assert.equal(clearanceRank(levels, {}), 0);
    assert.equal(clearanceRank(levels, { dataHandling: { maxSensitivity: 'nonsense' } }), 0);
    assert.equal(isClearedFor(levels, {}, 'public'), true);
    assert.equal(isClearedFor(levels, {}, 'internal'), false);
  });

  it('counts an unknown turn level as the highest', () => {
    assert.equal(highestLevel(levels, ['public', 'mystery']), 'strictly-confidential');
    assert.equal(highestLevel(levels, []), 'public');
    assert.equal(levelRank(levels, 'confidential'), 2);
    const onprem = { dataHandling: { maxSensitivity: 'confidential' } };
    assert.equal(isClearedFor(levels, onprem, 'mystery'), false);
  });
});

describe('eligibility', () => {
  const levels = shipped.levels;

  it('never names a model below the level, nor a disabled one', () => {
    for (const level of levels.map(l => l.id)) {
      for (const modelId of [null, ...models.map(m => m.id)]) {
        const result = assessEligibility({ levels, level, candidates: models, modelId });
        for (const id of result.eligible) {
          const model = models.find(m => m.id === id);
          assert.equal(isClearedFor(levels, model, level), true);
          assert.notEqual(model.enabled, false);
        }
      }
    }
  });

  it('says what routing would do with the turn model', () => {
    const at = (level, modelId) =>
      assessEligibility({ levels, level, candidates: models, modelId }).outcome;
    assert.equal(at('public', 'cloud'), 'would_pass');
    assert.equal(at('confidential', 'cloud'), 'would_reroute');
    assert.equal(at('confidential', 'onprem'), 'would_pass');
    assert.equal(at('strictly-confidential', 'onprem'), 'would_refuse');
    assert.deepEqual(assessEligibility({ levels, level: 'internal', candidates: models }).dropped, {
      clearance: 1
    });
  });

  it('clears nothing for a level it does not know', () => {
    const result = assessEligibility({
      levels,
      level: 'mystery',
      candidates: models,
      modelId: 'onprem'
    });
    assert.deepEqual(result.eligible, []);
    assert.equal(result.outcome, 'would_refuse');
  });
});

describe('observe mode', () => {
  function recorder() {
    const byName = {};
    const instrument = name => {
      byName[name] = [];
      const push = (value, labels) => byName[name].push([value, labels || {}]);
      return { add: push, record: push };
    };
    initializeMetrics({
      getMeter: () => ({
        createHistogram: instrument,
        createCounter: instrument,
        createUpDownCounter: instrument,
        createObservableGauge: () => ({ addCallback: () => {} })
      })
    });
    return byName;
  }

  it('uses the app mode before the global one', () => {
    const p = policy({ mode: 'off', appModes: { hr: 'observe' } });
    assert.equal(routingModeFor(p, 'hr'), 'observe');
    assert.equal(routingModeFor(p, 'other'), 'off');
    assert.equal(routingModeFor(null, 'hr'), 'off');
  });

  it('schedules nothing when off', () => {
    let scheduled = 0;
    const result = observeSensitivity({
      appId: 'chat',
      messages: [{ role: 'user', content: VALID_IBAN }],
      policy: policy({ mode: 'off' }),
      models,
      schedule: () => {
        scheduled += 1;
      }
    });
    assert.equal(result, false);
    assert.equal(scheduled, 0);
  });

  it('counts what routing would do, with closed labels and no content', async () => {
    const recorded = recorder();
    const jobs = [];
    const scheduled = observeSensitivity({
      user: { id: 'u1', groups: ['users'], permissions: { models: new Set(['*']) } },
      appId: 'chat',
      app: { id: 'chat' },
      modelId: 'cloud',
      messages: [
        { role: 'user', content: 'Hallo' },
        { role: 'assistant', content: 'Wie kann ich helfen?' },
        { role: 'user', content: `Überweise an ${VALID_IBAN}` }
      ],
      policy: policy(),
      models,
      schedule: fn => jobs.push(fn)
    });
    assert.equal(scheduled, true);
    assert.equal(jobs.length, 1);
    jobs[0]();
    // The job is async; let it settle.
    await new Promise(resolve => setImmediate(resolve));
    const decisions = recorded['ihub.routing.decisions'];
    assert.equal(decisions.length, 1);
    assert.deepEqual(decisions[0][1], {
      'routing.mode': 'observe',
      'routing.outcome': 'would_reroute',
      'routing.level_rank': '2'
    });
    for (const key of Object.keys(decisions[0][1])) {
      assert.ok(METRIC_LABEL_KEYS.includes(key), `${key} is not an allowed metric label`);
    }
    assert.equal(recorded['ihub.routing.duration'].length, 1);
    assert.equal(JSON.stringify(recorded).includes('DE02'), false);
  });

  it('respects the person model permissions', async () => {
    recorder();
    const result = await assessObservedTurn({
      policy: policy(),
      mode: 'observe',
      user: { groups: [], permissions: { models: new Set(['cloud']) } },
      appId: 'chat',
      app: {},
      modelId: 'cloud',
      text: VALID_IBAN,
      models
    });
    assert.equal(result.outcome, 'would_refuse');
    assert.deepEqual(result.eligible, []);
  });

  it('observes the model the request builder would use', () => {
    const candidates = [{ id: 'cloud' }, { id: 'onprem', default: true }, { id: 'eu-cloud' }];
    assert.equal(resolveObservedModel('CLOUD', candidates, {}), 'cloud');
    assert.equal(
      resolveObservedModel('not-allowed', candidates, { preferredModel: 'eu-cloud' }),
      'eu-cloud'
    );
    assert.equal(resolveObservedModel('not-allowed', candidates, {}), 'onprem');
    assert.equal(resolveObservedModel(null, [{ id: 'only' }], {}), 'only');
    assert.equal(resolveObservedModel('x', [], {}), null);
  });

  it('never throws, whatever goes wrong', async () => {
    assert.equal(
      observeSensitivity({
        appId: 'chat',
        messages: [{ role: 'user', content: 'x' }],
        policy: policy(),
        models,
        schedule: () => {
          throw new Error('scheduler down');
        }
      }),
      false
    );
    const result = await assessObservedTurn({
      policy: { ...policy(), levels: null },
      mode: 'observe',
      text: 'x',
      models
    });
    assert.equal(result, null);
  });

  it('scans user and assistant text and files, cut at start and end when very long', () => {
    const text = conversationText([
      { role: 'system', content: 'System prompt' },
      {
        role: 'user',
        content: [{ type: 'text', text: 'Frage' }],
        fileData: [{ content: 'Datei' }]
      },
      { role: 'assistant', content: 'Antwort' }
    ]);
    assert.equal(text, 'Frage\n\nDatei\n\nAntwort');
    const long = conversationText([
      { role: 'user', content: `START${'x'.repeat(MAX_OBSERVED_CHARS)}END` }
    ]);
    assert.ok(long.length <= MAX_OBSERVED_CHARS + 2);
    assert.ok(long.startsWith('START') && long.endsWith('END'));
  });
});
