// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The `delegation` setting of an app (#3196): its levels, its default, and
 * what each level allows under the sub-agent limits. The level of a run
 * (#4665): the app's level, lowered by the model's setting, as a table.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DELEGATION_LEVELS,
  MODEL_SUB_AGENT_SETTINGS,
  delegationLevelOf,
  resolveDelegationLevel
} from '../../shared/delegationLevels.js';
import {
  EXTENSIVE_MAX_PER_RUN,
  NORMAL_MAX_PER_RUN,
  delegationAllowance,
  delegationAllowanceOfApp
} from '../services/delegation/delegationLevel.js';
import { appConfigSchema } from '../validators/appConfigSchema.js';
import { modelConfigSchema } from '../validators/modelConfigSchema.js';
import { featureRegistry } from '../featureRegistry.js';

const APP = {
  id: 'concierge',
  name: { en: 'Concierge' },
  description: { en: 'Answers' },
  color: '#4F46E5',
  icon: 'chat',
  system: { en: 'Help.' }
};

describe('the delegation setting of an app', () => {
  it('is off, normal or extensive, and off when unset or unknown', () => {
    assert.deepEqual([...DELEGATION_LEVELS], ['off', 'normal', 'extensive']);
    assert.equal(delegationLevelOf({}), 'off');
    assert.equal(delegationLevelOf({ delegation: 'bogus' }), 'off');
    assert.equal(delegationLevelOf({ delegation: 'normal' }), 'normal');
    assert.equal(delegationLevelOf({ delegation: 'off' }), 'off');
    assert.equal(delegationLevelOf(null), 'off');
  });

  it('is validated by the app schema and not written when unset', () => {
    for (const delegation of DELEGATION_LEVELS) {
      assert.equal(appConfigSchema.safeParse({ ...APP, delegation }).success, true, delegation);
    }
    assert.equal(appConfigSchema.safeParse({ ...APP, delegation: 'all' }).success, false);
    const parsed = appConfigSchema.parse(APP);
    assert.equal(Object.hasOwn(parsed, 'delegation'), false);
  });
});

describe('what a level allows', () => {
  it('off offers no sub-agent', () => {
    assert.deepEqual(delegationAllowance('off', { maxPerRun: 10, maxTokens: 1000 }), {
      level: 'off',
      offered: false,
      maxPerRun: 0
    });
  });

  it('normal allows a few with half the tokens, extensive the limits', () => {
    const limits = { maxPerRun: 8, maxTokens: 1001 };
    assert.deepEqual(delegationAllowance('normal', limits), {
      level: 'normal',
      offered: true,
      maxPerRun: NORMAL_MAX_PER_RUN,
      maxTokens: 500
    });
    assert.deepEqual(delegationAllowance('extensive', limits), {
      level: 'extensive',
      offered: true,
      maxPerRun: 8,
      maxTokens: 1001
    });
  });

  it('never lifts a limit', () => {
    assert.equal(delegationAllowance('normal', { maxPerRun: 2 }).maxPerRun, 2);
    assert.equal(delegationAllowance('normal', { maxPerRun: 0 }).offered, false);
    assert.equal(delegationAllowance('extensive', { maxPerRun: 0 }).offered, false);
  });

  it('uses its own count where no limit is set', () => {
    assert.equal(delegationAllowance('normal', {}).maxPerRun, NORMAL_MAX_PER_RUN);
    assert.equal(delegationAllowance('extensive', {}).maxPerRun, EXTENSIVE_MAX_PER_RUN);
    // A group's -1 lifts the group lowering, not the level's count.
    assert.equal(
      delegationAllowance('extensive', { maxPerRun: Infinity }).maxPerRun,
      EXTENSIVE_MAX_PER_RUN
    );
    assert.equal(Object.hasOwn(delegationAllowance('normal', {}), 'maxTokens'), false);
  });

  it('reads the level of an app', () => {
    assert.equal(delegationAllowanceOfApp({ delegation: 'off' }).offered, false);
    assert.equal(delegationAllowanceOfApp({}).level, 'off');
    assert.equal(delegationAllowanceOfApp({ delegation: 'normal' }).level, 'normal');
  });
});

describe('the level of a run', () => {
  // App level, the model's setting, the level the run gets.
  const TABLE = [
    ['off', undefined, 'off'],
    ['off', 'allowed', 'off'],
    ['off', 'normal', 'off'],
    ['off', 'off', 'off'],
    ['normal', undefined, 'normal'],
    ['normal', 'allowed', 'normal'],
    ['normal', 'normal', 'normal'],
    ['normal', 'off', 'off'],
    ['extensive', undefined, 'extensive'],
    ['extensive', 'allowed', 'extensive'],
    ['extensive', 'normal', 'normal'],
    ['extensive', 'off', 'off'],
    // An app without a level is Off, whatever the model allows.
    [undefined, 'allowed', 'off'],
    // A setting the model config does not know counts as allowed.
    ['extensive', 'bogus', 'extensive']
  ];

  it("is the lower of the app's level and what the model lets through", () => {
    for (const [level, subAgents, expected] of TABLE) {
      const model = subAgents === undefined ? null : { id: 'm', subAgents };
      assert.equal(resolveDelegationLevel(level, model), expected, `${level} on ${subAgents}`);
    }
    assert.equal(resolveDelegationLevel('normal', {}), 'normal', 'a model that sets none');
  });

  it('then takes its numbers from the limits of the installation and the group', () => {
    const limits = { maxPerRun: 2, maxTokens: 1000 };
    const app = { delegation: 'extensive' };
    assert.deepEqual(delegationAllowanceOfApp(app, limits), {
      level: 'extensive',
      offered: true,
      maxPerRun: 2,
      maxTokens: 1000
    });
    assert.deepEqual(delegationAllowanceOfApp(app, limits, { subAgents: 'normal' }), {
      level: 'normal',
      offered: true,
      maxPerRun: 2,
      maxTokens: 500
    });
    assert.equal(delegationAllowanceOfApp(app, limits, { subAgents: 'off' }).offered, false);
    assert.equal(delegationAllowanceOfApp(app, { maxPerRun: 0 }).offered, false);
  });

  it('is validated by the model schema and not written when unset', () => {
    const model = {
      id: 'm1',
      modelId: 'm1',
      name: { en: 'M1' },
      description: { en: 'A model' },
      url: 'https://example.com/v1',
      provider: 'openai'
    };
    assert.equal(modelConfigSchema.safeParse(model).success, true);
    for (const subAgents of MODEL_SUB_AGENT_SETTINGS) {
      assert.equal(modelConfigSchema.safeParse({ ...model, subAgents }).success, true, subAgents);
    }
    assert.equal(modelConfigSchema.safeParse({ ...model, subAgents: 'extensive' }).success, false);
    assert.equal(Object.hasOwn(modelConfigSchema.parse(model), 'subAgents'), false);
  });
});

describe('the subAgents feature', () => {
  it('is a preview feature, off by default, with English and German texts', () => {
    const feature = featureRegistry.find(entry => entry.id === 'subAgents');
    assert.ok(feature);
    assert.equal(feature.default, false);
    assert.equal(feature.preview, true);
    assert.equal(feature.category, 'preview');
    for (const lang of ['en', 'de']) {
      assert.ok(feature.name[lang] && feature.description[lang], lang);
    }
  });
});
