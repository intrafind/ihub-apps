// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Automatic model routing, route mode: "Automatisch" in the chat (concept
 * `concepts/auto-model-routing-2026-12/`, issue #2900, step 3).
 *
 * Pinned here: the schema takes route mode and the router block and refuses a
 * level default for an unknown level; the router steps aside when routing is
 * off or a model is named `auto`; the pick keeps the chat's model while it is
 * eligible, then the level's default, then the best tier, and refuses when no
 * model is cleared; a valid IBAN routes a turn to a cleared model; a chat's
 * stored level is never lowered by a harmless turn; a rebuilt turn keeps its
 * decision only while its model is still eligible; the reason is closed words
 * and detector kinds; the public router entry says where it can be chosen and
 * leaks no clearance records; the chat's level only goes up in storage; the
 * level a routed turn holds refuses helper calls to an uncleared model; and the
 * turn snapshot carries the decision to a rebuild.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { modelRoutingConfigSchema } from '../../validators/modelRoutingConfigSchema.js';
import { modelConfigSchema } from '../../validators/modelConfigSchema.js';
import { decideRoute, levelReason } from '../../services/routing/decide.js';
import {
  checkStoredRoute,
  lastRoutedModelOf,
  publicRouterEntry,
  routeChatTurn,
  routerAvailability,
  turnNeeds
} from '../../services/routing/routeTurn.js';
import { chatLevelOf, holdChatLevel } from '../../services/routing/chatLevels.js';
import { mergeSensitivity, storableClearanceOverride } from '../../services/chat/ChatRepository.js';
import { turnRequestOfStored, turnSnapshotOf } from '../../services/chat/chatTurnJob.js';
import { answerFields, publicRouting } from '../../services/run/hosts/ChatHost.js';
import { runStartedData } from '../../services/loop/contracts/sseV2.js';
import { isRouterId, ROUTER_ID } from '../../../shared/routing/levels.js';
import configCache from '../../configCache.js';
import { LLMClient } from '../../services/loop/LLMClient.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const shipped = JSON.parse(
  fs.readFileSync(path.join(here, '../../defaults/config/modelRouting.json'), 'utf8')
);

/** The shipped rules in route mode, with overrides. */
function policy(overrides = {}) {
  return modelRoutingConfigSchema.parse({ ...shipped, mode: 'route', ...overrides });
}

const VALID_IBAN = 'DE02 1203 0000 0000 2020 51';

const models = [
  { id: 'cloud', enabled: true, supportsTools: 'auto', contextWindow: 200000 },
  {
    id: 'eu-cloud',
    enabled: true,
    routing: { tier: 'frontier' },
    dataHandling: { maxSensitivity: 'internal' }
  },
  {
    id: 'onprem',
    enabled: true,
    contextWindow: 32000,
    dataHandling: {
      maxSensitivity: 'confidential',
      approvedBy: 'Data protection office',
      reference: 'DPA-7'
    }
  },
  {
    id: 'onprem-small',
    enabled: true,
    routing: { tier: 'small' },
    dataHandling: { maxSensitivity: 'confidential' }
  },
  {
    id: 'onprem-hidden',
    enabled: true,
    routing: { autoSelectable: false },
    dataHandling: { maxSensitivity: 'strictly-confidential' }
  }
];

const levels = shipped.levels;

describe('route mode in the config', () => {
  it('takes route mode and fills the router block in', () => {
    const parsed = policy();
    assert.equal(parsed.mode, 'route');
    assert.equal(parsed.router.name.de, 'Automatisch');
    assert.deepEqual(parsed.router.candidates, ['*']);
    assert.deepEqual(parsed.router.levelDefaults, {});
  });

  it('refuses a level default for a level it does not know', () => {
    const result = modelRoutingConfigSchema.safeParse({
      ...shipped,
      router: { levelDefaults: { secret: 'onprem' } }
    });
    assert.equal(result.success, false);
  });

  it('takes the routing block of a model and refuses an unknown tier', () => {
    const base = {
      id: 'm',
      modelId: 'm',
      name: { en: 'M' },
      description: { en: 'A model' },
      provider: 'openai',
      url: 'http://localhost:8000/v1/chat/completions'
    };
    assert.equal(
      modelConfigSchema.safeParse({ ...base, routing: { autoSelectable: false, tier: 'small' } })
        .success,
      true
    );
    assert.equal(
      modelConfigSchema.safeParse({ ...base, routing: { tier: 'huge' } }).success,
      false
    );
  });
});

describe('when the router can be chosen', () => {
  it('only in route mode', () => {
    assert.equal(routerAvailability(policy({ mode: 'observe' }), models).available, false);
    assert.equal(routerAvailability(policy(), models).available, true);
    assert.equal(
      routerAvailability(policy({ mode: 'off', appModes: { hr: 'route' } }), models, 'hr')
        .available,
      true
    );
  });

  it('steps aside for a model named auto', () => {
    const result = routerAvailability(policy(), [...models, { id: 'Auto' }]);
    assert.deepEqual(result, { available: false, reason: 'reserved' });
    assert.equal(isRouterId('AUTO'), true);
  });
});

describe('the pick', () => {
  const pick = (level, extra = {}) => decideRoute({ levels, level, candidates: models, ...extra });

  it('takes the best tier of the cleared models', () => {
    assert.equal(pick('public').modelId, 'cloud');
    assert.equal(pick('confidential').modelId, 'onprem');
  });

  it("keeps the chat's model while it is eligible", () => {
    const kept = pick('confidential', { lastModelId: 'onprem-small' });
    assert.deepEqual([kept.modelId, kept.sticky], ['onprem-small', true]);
    const moved = pick('confidential', { lastModelId: 'cloud' });
    assert.deepEqual([moved.modelId, moved.sticky], ['onprem', false]);
  });

  it("prefers the level's default", () => {
    assert.equal(
      pick('confidential', { levelDefaults: { confidential: 'onprem-small' } }).modelId,
      'onprem-small'
    );
  });

  it('never picks a model left out of routing, and refuses when none is cleared', () => {
    const result = pick('strictly-confidential');
    assert.equal(result.refusal, 'ROUTING_NO_ELIGIBLE_MODEL');
    assert.deepEqual(result.eligible, []);
  });

  it('needs a model that sees for a picture', () => {
    assert.deepEqual(turnNeeds([{ role: 'user', imageData: { base64: 'x' } }]), { vision: true });
    const result = pick('public', { needs: { vision: true } });
    assert.equal(result.refusal, 'ROUTING_NO_ELIGIBLE_MODEL');
  });
});

describe('a routed turn', () => {
  const user = { id: 'u1', groups: ['users'] };

  it('routes an IBAN to a cleared model, with closed reasons', () => {
    const result = routeChatTurn({
      policy: policy(),
      user,
      appId: 'chat',
      models,
      messages: [{ role: 'user', content: `Pay to ${VALID_IBAN} please` }]
    });
    assert.equal(result.decision.modelId, 'onprem');
    assert.equal(result.decision.level, 'confidential');
    assert.equal(result.decision.because, 'rule');
    assert.deepEqual(result.decision.kinds, ['iban']);
    assert.equal(result.decision.router, ROUTER_ID);
    // Nothing of the text in the decision.
    assert.equal(JSON.stringify(result).includes('1203'), false);
  });

  it("never lowers the chat's level", () => {
    const result = routeChatTurn({
      policy: policy(),
      user,
      models,
      messages: [{ role: 'user', content: 'Hello' }],
      storedLevel: 'confidential'
    });
    assert.equal(result.decision.level, 'confidential');
    assert.equal(result.decision.because, 'chat');
    assert.equal(result.decision.modelId, 'onprem');
  });

  it('refuses with the level when no model is cleared', () => {
    const result = routeChatTurn({
      policy: policy(),
      user,
      models,
      messages: [{ role: 'user', content: 'x' }],
      storedLevel: 'strictly-confidential'
    });
    assert.equal(result.refusal, 'ROUTING_NO_ELIGIBLE_MODEL');
  });

  it("finds the chat's last routed model", () => {
    assert.equal(
      lastRoutedModelOf([
        { role: 'assistant', model: 'cloud', routing: { level: 'public' } },
        { role: 'user', content: 'q' }
      ]),
      'cloud'
    );
    assert.equal(lastRoutedModelOf([{ role: 'assistant', model: 'cloud' }]), null);
  });

  it('keeps a stored decision only while its model is still eligible', () => {
    const routing = { router: 'auto', modelId: 'onprem', level: 'confidential', because: 'rule' };
    assert.equal(
      checkStoredRoute({ policy: policy(), user, models, routing }).decision.modelId,
      'onprem'
    );
    const downgraded = models.map(model =>
      model.id === 'onprem' ? { ...model, dataHandling: { maxSensitivity: 'internal' } } : model
    );
    assert.equal(
      checkStoredRoute({ policy: policy(), user, models: downgraded, routing }).refusal,
      'ROUTING_NO_ELIGIBLE_MODEL'
    );
    assert.equal(
      checkStoredRoute({ policy: policy(), user, models, routing: { ...routing, level: 'gone' } })
        .refusal,
      'ROUTING_NO_ELIGIBLE_MODEL'
    );
  });
});

describe('the reason', () => {
  it('is null at the lowest level and names a minimum level by its source', () => {
    assert.deepEqual(levelReason({ levels, level: 'public', levelSources: [] }), {
      because: null,
      kinds: []
    });
    assert.equal(
      levelReason({
        levels,
        level: 'internal',
        levelSources: [{ source: 'floor_app', level: 'internal' }]
      }).because,
      'app'
    );
  });
});

describe('the router in the model list', () => {
  it('is left out when it cannot be chosen anywhere', () => {
    assert.equal(publicRouterEntry(policy({ mode: 'observe' }), models), null);
    assert.equal(publicRouterEntry(policy(), [...models, { id: 'auto' }]), null);
  });

  it('says where it can be chosen and what its models can do', () => {
    const entry = publicRouterEntry(
      policy({ mode: 'off', appModes: { hr: 'route', web: 'observe' } }),
      models
    );
    assert.equal(entry.id, 'auto');
    assert.equal(entry.router, true);
    assert.deepEqual(entry.availability, { default: false, apps: { hr: true, web: false } });
    assert.equal(entry.supportsTools, 'auto');
    assert.equal(entry.supportsImages, false);
    assert.equal(entry.contextWindow, 32000);
    assert.deepEqual(
      entry.levels.map(level => level.id),
      levels.map(level => level.id)
    );
    assert.equal(JSON.stringify(entry).includes('DPA-7'), false);
  });
});

describe("the chat's stored level", () => {
  const order = levels.map(level => level.id);

  it('only goes up', () => {
    assert.deepEqual(mergeSensitivity(undefined, { level: 'internal', levels: order }), {
      level: 'internal'
    });
    assert.deepEqual(
      mergeSensitivity({ level: 'confidential' }, { level: 'public', levels: order }),
      { level: 'confidential' }
    );
    assert.deepEqual(
      mergeSensitivity({ level: 'internal' }, { level: 'confidential', levels: order }),
      { level: 'confidential' }
    );
  });

  it('keeps a level the order does not know, and ignores an unknown turn level', () => {
    assert.deepEqual(mergeSensitivity({ level: 'renamed' }, { level: 'public', levels: order }), {
      level: 'renamed'
    });
    assert.deepEqual(mergeSensitivity({ level: 'internal' }, { level: 'x', levels: order }), {
      level: 'internal'
    });
    assert.equal(mergeSensitivity(undefined, null), null);
  });

  it('adds up the soft rules set aside, and never drops them', () => {
    const first = mergeSensitivity(undefined, {
      level: 'public',
      levels: order,
      dismissedRules: ['many-emails']
    });
    assert.deepEqual(first, { level: 'public', dismissedRules: ['many-emails'] });
    assert.deepEqual(mergeSensitivity(first, { level: 'internal', levels: order }), {
      level: 'internal',
      dismissedRules: ['many-emails']
    });
    assert.deepEqual(
      mergeSensitivity(first, { level: 'public', levels: order, dismissedRules: ['phones'] })
        .dismissedRules,
      ['many-emails', 'phones']
    );
  });
});

describe('model calls while a routed turn runs', () => {
  const original = configCache.getModelRouting;
  afterEach(() => {
    configCache.getModelRouting = original;
  });

  it('holds the level per chat until let go', () => {
    const release = holdChatLevel('chat-1', 'confidential');
    const second = holdChatLevel('chat-1', 'strictly-confidential');
    assert.equal(chatLevelOf('chat-1'), 'strictly-confidential');
    second();
    assert.equal(chatLevelOf('chat-1'), 'confidential');
    release();
    release();
    assert.equal(chatLevelOf('chat-1'), null);
  });

  it('refuses a call to a model below the level, before anything is sent', async () => {
    configCache.getModelRouting = () => policy();
    const client = new LLMClient({ usage: null, quota: null, contentGuardrails: null });
    const release = holdChatLevel('chat-2', 'confidential');
    try {
      await assert.rejects(
        client.execute({
          model: { id: 'cloud', provider: 'openai' },
          messages: [{ role: 'user', content: 'hi' }],
          telemetry: { chatId: 'chat-2' }
        }),
        error => error.providerCode === 'MODEL_NOT_CLEARED'
      );
      await assert.rejects(
        client.execute({
          model: { id: 'cloud', provider: 'openai' },
          messages: [{ role: 'user', content: 'hi' }],
          contentLevel: 'internal'
        }),
        error => error.providerCode === 'MODEL_NOT_CLEARED'
      );
    } finally {
      release();
    }
  });
});

describe('the decision on the turn, the stream and the answer', () => {
  const decision = {
    router: 'auto',
    modelId: 'onprem',
    level: 'confidential',
    because: 'rule',
    kinds: ['iban'],
    sticky: false
  };

  it('is posted as "Automatisch" with its decision and rebuilt from it', () => {
    const snapshot = turnSnapshotOf({
      routing: decision,
      requestOptions: { modelId: 'onprem' },
      language: 'en'
    });
    assert.equal(snapshot.modelId, 'auto');
    assert.deepEqual(snapshot.routing, decision);
    const request = turnRequestOfStored({
      recipe: { chatId: 'c', appId: 'a' },
      question: { id: 'q', content: 'x', turn: snapshot },
      chat: {},
      user: { id: 'u' }
    });
    assert.equal(request.modelId, 'auto');
    assert.deepEqual(request.storedRouting, decision);
  });

  it('reaches the stream and the stored answer without the model id', () => {
    const shown = publicRouting(decision);
    assert.equal('modelId' in shown, false);
    const data = runStartedData.parse({ kind: 'chat', model: 'onprem', routing: shown });
    assert.deepEqual(data.routing, shown);
    const fields = answerFields({ model: { id: 'onprem' }, routing: shown });
    assert.equal(fields.model, 'onprem');
    assert.deepEqual(fields.routing, shown);
    assert.equal(publicRouting(null), null);
  });
});

describe('soft rules set aside by hand', () => {
  const emails = ['a@x.example', 'b@x.example', 'c@x.example', 'd@x.example', 'e@x.example'];

  it('stay aside when the chat switches to Automatic', () => {
    const input = {
      policy: policy(),
      user: { id: 'u1', groups: ['users'] },
      models,
      messages: [{ role: 'user', content: `Mail ${emails.join(', ')}` }]
    };
    assert.notEqual(routeChatTurn(input).decision.level, 'public');
    const aside = routeChatTurn({ ...input, dismissedRules: ['many-emails'] });
    assert.equal(aside.decision.level, 'public');
  });
});

describe('a way out of a model that is not cleared', () => {
  it('keeps the level it was given for through a rebuild', () => {
    const snapshot = turnSnapshotOf({
      clearanceOverride: { kind: 'expert', reason: 'Test account', level: 'internal', at: 'x' },
      requestOptions: { modelId: 'cloud' },
      language: 'en'
    });
    assert.deepEqual(snapshot.clearanceOverride, {
      kind: 'expert',
      reason: 'Test account',
      level: 'internal'
    });
    const request = turnRequestOfStored({
      recipe: { chatId: 'c', appId: 'a' },
      question: { id: 'q', content: 'x', turn: snapshot },
      chat: {},
      user: { id: 'u' }
    });
    assert.equal(request.clearanceOverride.level, 'internal');
  });

  it('keeps the soft rules a message set aside, and only for a dismissal', () => {
    assert.deepEqual(
      storableClearanceOverride({
        kind: 'dismiss',
        reason: 'Own team',
        rules: ['many-emails', 'many-emails', 42, 'x'.repeat(65)]
      }).rules,
      ['many-emails']
    );
    assert.equal(
      'rules' in storableClearanceOverride({ kind: 'expert', rules: ['many-emails'] }),
      false
    );
  });
});
