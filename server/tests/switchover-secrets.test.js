// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A key or a password that stands inside a text of an export (an API
 * description, an address, a header typed into a field) is in no line of the
 * report and in no part of the import, and the report says that it was there.
 * Every secret here is invented and holds the word `s3cret`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './support/switchoverTexts.js';
import JSZip from 'jszip';
import * as yaml from 'js-yaml';
import { convertExport } from '../../shared/switchover/index.js';
import { maskDamagedApi, operationsIn } from '../../shared/switchover/damagedApi.js';
import { Ledger } from '../../shared/switchover/ledger.js';
import {
  addressWithoutKey,
  isSecretUnknown,
  maskAt,
  maskText,
  maskValue,
  withoutKeys,
  withoutKeysInPaths
} from '../../shared/switchover/secrets.js';

const encode = value =>
  new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));

const convert = contents =>
  convertExport(
    Object.entries(contents).map(([name, value]) => ({ name, bytes: encode(value) })),
    { JSZip, yaml }
  );

/** Nothing of an import names a secret: not the report, not what is created. */
const assertHidden = ({ report, assistants }) =>
  assert.doesNotMatch(JSON.stringify([report, assistants]), /s3cret/);

const description = {
  openapi: '3.1.0',
  info: { title: 'Rooms', description: 'Try https://rooms.example.com/all?api_key=s3cret1.' },
  servers: [
    { url: 'https://robin:s3cret2@rooms.example.com/v1?subscription-key=s3cret3&api-version=2' },
    { url: 'https://spare.example.com?k=s3cret4' }
  ],
  components: {
    securitySchemes: {
      oauth: {
        type: 'oauth2',
        flows: {
          authorizationCode: {
            authorizationUrl: 'https://login.example.com/start?client_secret=s3cret5',
            tokenUrl: 'https://app:s3cret6@login.example.com/token',
            scopes: { read: 'Read rooms' }
          }
        }
      }
    }
  },
  paths: {
    '/rooms': {
      get: {
        operationId: 'listRooms',
        description: 'Send Authorization: Bearer s3cret7abcdef12345',
        parameters: [
          { name: 'X-API-Key', in: 'header', schema: { type: 'string', default: 's3cret8' } },
          { name: 'floor', in: 'query', schema: { type: 'string', default: 'second' } }
        ]
      }
    },
    '/plans?code=s3cret9': {
      servers: [{ url: 'https://robin:s3cret10@plans.example.com' }],
      get: { operationId: 'listPlans' }
    }
  }
};

const openWebUi = more => ({
  'models.json': [
    {
      id: 'desk',
      base_model_id: 'm-1',
      name: 'Desk',
      params: { system: 'Be brief.' },
      meta: { toolIds: ['server:rooms'] },
      ...more?.model
    }
  ],
  'config.json': {
    TOOL_SERVER_CONNECTIONS: [
      {
        url: 'https://rooms.example.com',
        auth_type: 'none',
        info: { id: 'rooms', name: 'Rooms' },
        config: { enable: true },
        ...more?.connection
      }
    ]
  }
});

const custom = (format, more) => ({
  'agents.json': [
    {
      _id: 'a1',
      id: 'agent_aaaaaaaaaaaaaaaaaaaaa',
      name: 'Desk',
      instructions: 'Be brief.',
      provider: 'openAI',
      model: 'm-1',
      actions: ['rooms.example.com_action_act1']
    }
  ],
  'actions.json': [
    {
      action_id: 'act1',
      agent_id: 'agent_aaaaaaaaaaaaaaaaaaaaa',
      metadata: {
        domain: 'rooms.example.com',
        raw_spec: format(description),
        auth: { type: 'none' },
        ...more
      }
    }
  ]
});

/** What `withoutKeys` says of an API description without a key. */
const NOTHING_HELD = { addresses: false, values: false, examples: false };

test('keys inside a text are masked, and the text around them stays', () => {
  for (const [text, expected] of [
    ['https://robin:s3cret1@example.com/a', 'https://••••@example.com/a'],
    [
      'see https://example.com/a?api_key=s3cret1&page=2.',
      'see https://example.com/a?api_key=••••&page=2.'
    ],
    ['curl -H "Authorization: Bearer s3cret1abc"', 'curl -H "Authorization: ••••"'], // gitleaks:allow (made up)
    ['X-API-Key: s3cret1', 'X-API-Key: ••••'],
    ["authorization = 'Basic s3cret1aGk='", "authorization = '••••'"],
    ['use Bearer s3cret1abcdef', 'use Bearer ••••'],
    ['{"Authorization":"s3cret1","page":2}', '{"Authorization":"••••","page":2}'],
    ['{"deep":"{\\"api_key\\":\\"s3cret1\\"}"}', '{"deep":"{\\"api_key\\":\\"••••\\"}"}'],
    [`sk-${'s3cret1x'.repeat(4)}`, '••••']
  ]) {
    assert.equal(maskText(text), expected);
  }
});

test('a long mix in the path of an address is a key, words and IDs are not', () => {
  const mixed = 'a1b2c3d4e5f6a7b8';
  for (const [text, expected] of [
    [`https://a.example.com/s/${mixed}/sse`, 'https://a.example.com/s/••••/sse'],
    [`Look at https://a.example.com/${mixed}, now`, 'Look at https://a.example.com/•••• now']
  ]) {
    assert.equal(withoutKeysInPaths(text), expected);
  }
  assert.equal(
    addressWithoutKey(`https://a.example.com/${mixed}/mcp`),
    'https://a.example.com/KEY/mcp'
  );
  for (const text of [
    'https://a.example.com/annual-report-2025-final-version-3.pdf',
    'https://a.example.com/tenants/11111111-2222-4333-8444-55555555abcd/mcp',
    'https://a.example.com/api/v1beta2/openapi.json',
    'https://a.example.com/Hinweise%20f%C3%BCr%20B%C3%BCros%20und%20G%C3%A4ste.docx',
    `see ${mixed}`
  ]) {
    assert.equal(withoutKeysInPaths(text), text);
  }
});

test('a field nobody knows is hidden by its name or by the look of its value', () => {
  for (const [name, value] of [
    ['licence', 's3cret'],
    ['License', 12345678],
    ['bearer', 's3cret'],
    ['partnerKey', 's3cret'],
    ['novelty', 'lic-9f8e7d6c5b4a']
  ]) {
    assert.equal(isSecretUnknown([name], value), true, name);
  }
  for (const [name, value] of [
    ['license', 'MIT'],
    ['license', 'Apache-2.0'],
    ['max_tokens', 500],
    ['licence', true],
    ['novelty', 'two words'],
    ['novelty', '2025-01-01T10:00:00Z'],
    ['novelty', '11111111-2222-4333-8444-55555555abcd'],
    ['buildId', '9f8e7d6c5b4a3f2e'],
    ['novelty', 'getAllRoomsOfFloor2']
  ]) {
    assert.equal(isSecretUnknown([name], value), false, `${name} ${value}`);
  }
});

test('what a person is asked for is shown, what is set for it is not', () => {
  const asked = { title: 'Your key', description: 'From your page', value: 's3cret' };
  assert.deepEqual(maskValue({ customUserVars: { API_KEY: asked, TOKEN: 's3cret' } }), {
    customUserVars: { API_KEY: { ...asked, value: '••••' }, TOKEN: '••••' }
  });
  assert.deepEqual(maskValue({ token: { customUserVars: { A: { title: 's3cret' } } } }), {
    token: { customUserVars: { A: { title: '••••' } } }
  });
});

test('texts without a key are left as they are', () => {
  for (const text of [
    'Basic information about bearer bonds and tokens',
    'mail robin@example.com about https://example.com/a?page=2',
    '{"max_tokens": 5, "name": "Desk" }',
    'The key: read the manual. Tokens: 12',
    'https://example.com/a@b?x=1'
  ]) {
    assert.equal(maskText(text), text);
  }
});

test('an API description loses its keys, not its meaning', () => {
  const { document, addresses, values } = withoutKeys(description);
  assert.doesNotMatch(JSON.stringify(document), /s3cret/);
  assert.equal(document.servers[0].url, 'https://rooms.example.com/v1?api-version=2');
  assert.deepEqual(Object.keys(document.paths), ['/rooms', '/plans']);
  const [key, floor] = document.paths['/rooms'].get.parameters;
  assert.deepEqual(key.schema, { type: 'string' });
  assert.equal(floor.schema.default, 'second');
  assert.ok(addresses && values);
  const plain = { openapi: '3.1.0', servers: [{ url: 'https://a.example.com' }], paths: {} };
  assert.deepEqual(withoutKeys(plain), { document: plain, ...NOTHING_HELD });
});

for (const [name, format] of [
  ['JSON', value => JSON.stringify(value)],
  ['YAML', value => yaml.dump(value)]
]) {
  test(`LibreChat: an API description as ${name} text brings no key along`, async () => {
    const result = await convert(custom(format));
    assertHidden(result);
    const [line] = result.report.filter(({ slot }) => slot === 'action:0');
    assert.equal(line.outcome, 'manual');
    assert.match(line.why, /held a key or a password/);
    assert.match(line.why, /enter it again/);
  });

  test(`Open WebUI: an API description as ${name} text brings no key along`, async () => {
    const result = await convert(
      openWebUi({ connection: { url: '', spec_type: 'json', spec: format(description) } })
    );
    assertHidden(result);
    assert.ok(
      result.report.some(
        ({ slot, outcome, why }) =>
          slot === 'action:0' && outcome === 'manual' && /held a key or a password/.test(why)
      )
    );
  });
}

test('LibreChat: a key in a sign-in address is in no line and in no integration', async () => {
  const result = await convert(
    custom(JSON.stringify, {
      auth: {
        type: 'oauth',
        authorization_url: 'https://login.example.com/start?client_secret=s3cret1',
        client_url: 'https://robin:s3cret2@login.example.com/token',
        scope: 'read'
      }
    })
  );
  assertHidden(result);
  assert.match(
    result.report.find(({ what }) => /authorization_url/.test(what)).why,
    /may hold a key/
  );
});

test('Open WebUI: a sign-in typed into an own parameter is not shown', async () => {
  const result = await convert(
    openWebUi({
      model: {
        params: {
          system: 'Be brief.',
          custom_params: {
            extra_headers: '{"Authorization": "Bearer s3cret1"}',
            more: 'X-API-Key: s3cret2',
            list: ['Authorization: Basic s3cret3'],
            user: 'desk'
          }
        }
      }
    })
  );
  assertHidden(result);
  const line = key => result.report.find(({ what }) => what === `Own parameter ${key}`);
  for (const key of ['extra_headers', 'more', 'list']) {
    assert.equal(line(key).outcome, 'manual');
    assert.match(line(key).why, /a key or a password.*enter it again/i);
  }
  assert.equal(line('user').preview, 'desk');
});

test('Langdock: a key in the address of an MCP server stays behind', async () => {
  const id = n => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
  const result = await convert({
    'agent.json': {
      status: 'success',
      agent: {
        id: id(1),
        name: 'Desk',
        instruction: 'Be brief.',
        model: 'm-1',
        inputType: 'PROMPT',
        inputFields: [],
        conversationStarters: [],
        actions: [{ actionId: id(2), requiresConfirmation: true }]
      }
    },
    'integrations.json': {
      status: 'success',
      integrations: [
        {
          id: id(3),
          name: 'Wiki',
          integrationType: 'MCP',
          serverUrl: 'https://robin:s3cret1@wiki.example.com/mcp?key=s3cret2',
          authType: 'NONE',
          actions: [{ id: id(2), name: 'find' }]
        }
      ]
    }
  });
  assertHidden(result);
  const [server] = result.assistants[0].integrations;
  assert.equal(server.mcp.url, 'https://wiki.example.com/mcp');
  assert.ok(result.report.some(({ slot, why }) => slot === 'mcp:0' && /may be a key/.test(why)));
});

test('an empty secret is empty, not a secret', () => {
  const ledger = new Ledger();
  ledger.addDocument('a.json', { key: '', headers: null, bio: '  ', token: 's3cret' });
  for (const key of ['key', 'headers', 'bio', 'token']) {
    ledger.settle('a.json', `/${key}`, {
      what: key,
      outcome: 'manual',
      why: 'Enter it.',
      secret: true
    });
  }
  for (const line of ledger.lines().slice(0, 3)) {
    assert.deepEqual([line.outcome, line.why, line.parts], ['info', 'Empty in the export.', []]);
    assert.doesNotMatch(line.preview, /•/);
  }
  assert.equal(ledger.lines()[3].preview, '••••');
});

test('the place of a key in a documentation is no key', () => {
  for (const text of [
    'Authorization: Bearer <token>',
    'Send `X-API-Key: YOUR_API_KEY`',
    'Authorization: Bearer {token}',
    'Authorization: Bearer <your access token>',
    'api_key: ${WIKI_API_KEY}',
    'client_secret: <client-secret>'
  ]) {
    assert.equal(maskText(text), text);
    const { values } = withoutKeys({ info: { description: text } });
    assert.equal(values, false, text);
  }
  for (const text of [
    'Authorization: Bearer <token> s3cret12345',
    'X-API-Key: s3cret',
    'password: my s3cret word',
    'password: correct horse battery',
    'X-API-Key: YOUR_s3cret',
    'X-API-Key: YOUR_QWERTZ',
    'X-API-Key: ask the desk for it',
    'client_secret: correct horse battery staple',
    'cookie: ...abcdefg',
    'api_key: {hunter}',
    'api_key: ${HORSEBATTERY}',
    'Authorization: Bearer <token> more words'
  ]) {
    assert.match(maskText(text), /: ••••$/, text);
  }
});

test('a random key is hidden in every form of brackets', () => {
  // A generator with a fixed start, so that a failure can be repeated.
  let seed = 7;
  const next = most => {
    seed = (seed * 48271) % 2147483647;
    return seed % most;
  };
  const ALPHABETS = [
    'abcdefghijklmnopqrstuvwxyz',
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
    'abcdef0123456789',
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ_',
    'abcdefghijklmnopqrstuvwxyz-_ .'
  ];
  const FORMS = [
    ...['K', '<K>', '{K}', '{{K}}', '${K}', '${{K}}', '[K]', '(K)', '"K"', '`K`', '%K%', '<<K>>'],
    ...[
      'YOUR_K',
      'YOUR-K',
      '...K',
      '…K',
      '<token>K',
      '<token> K',
      '{api_key}K',
      'xxxK',
      '<your K>'
    ],
    ...[
      '${K_KEY',
      '{key K}',
      '"K',
      "'K",
      'Bearer "K"',
      "Bearer 'K",
      'Bearer K',
      'Bearer <K>',
      'Basic {K}',
      'Token ${K}'
    ]
  ];
  const NAMES = [
    'Authorization',
    'x-api-key',
    'api_key',
    'client_secret',
    'access_token',
    'cookie'
  ];
  for (let round = 0; round < 4000; round += 1) {
    const alphabet = ALPHABETS[round % ALPHABETS.length];
    const length = 14 + next(20);
    const key = Array.from({ length }, () => alphabet[next(alphabet.length)])
      .join('')
      .trim();
    for (const form of [FORMS[next(FORMS.length)], FORMS[round % FORMS.length]]) {
      const text = `${NAMES[next(NAMES.length)]}: ${form.replace('K', () => key)}`;
      // No piece of six characters may be left.
      const shown = maskText(text);
      for (let at = 0; at + 6 <= key.length; at += 1) {
        assert.ok(!shown.includes(key.slice(at, at + 6)), `${text} → ${shown}`);
      }
    }
  }
});

const withPreset = (preset, about = {}, name = 'token') => ({
  openapi: '3.0.0',
  paths: {
    '/a': { get: { parameters: [{ name, in: 'query', ...about, schema: { default: preset } }] } }
  }
});
/** The three ways a description reaches a report or an import. */
const formsOf = document => [
  JSON.stringify(withoutKeys(document).document),
  maskText(JSON.stringify(document)),
  maskText(yaml.dump(document)),
  maskText(yaml.dump(document, { flowLevel: 5 }))
];

test('the preset of a parameter called token is shown only when the API says it is ordinary', () => {
  const symbol = { description: 'The symbol of the coin' };
  for (const [document, preset] of [
    [withPreset('coin', symbol), 'coin'],
    [withPreset('XBTQ', symbol), 'XBTQ'],
    [withPreset('XBTQ', { description: 'Currency (ISO 4217)' }, 'code'), 'XBTQ']
  ]) {
    assert.equal(withoutKeys(document).values, false);
    for (const text of formsOf(document).slice(0, 3)) assert.ok(text.includes(preset), text);
  }
  const chosen = {
    paths: {
      '/a': {
        get: {
          parameters: [{ name: 'key', schema: { enum: ['asc', 'desc'], default: 'asc' } }]
        }
      }
    }
  };
  assert.equal(withoutKeys(chosen).values, false);
  for (const preset of ['sesame', 'coin', 'Rosebud', 's3cret', 'XBTQ', 'two words', '731', 731]) {
    for (const about of [{}, { description: 'Your access token, no coin' }]) {
      assert.equal(withoutKeys(withPreset(preset, about)).values, true, String(preset));
      const [first, ...others] = formsOf(withPreset(preset, about));
      for (const text of [first, ...others]) {
        assert.ok(!text.replace('no coin', '').includes(preset), text);
      }
    }
  }
  const single = withPreset('sesame', { description: 'A list' });
  single.paths['/a'].get.parameters[0].schema.enum = ['sesame'];
  for (const text of formsOf(single)) assert.doesNotMatch(text, /sesame/);
  for (const text of formsOf(withPreset('coin', symbol, 'api_key'))) {
    assert.doesNotMatch(text, /"coin"|: coin/);
  }
});

test('a sign-in in front of a setting that is the host is hidden', () => {
  const setting = '@environmentVariables("new_Host")/v1';
  assert.equal(maskText(`https://${setting}`), `https://${setting}`);
  for (const signIn of ['ann:sesame', 'ann:s3s@me', 'sesame']) {
    assert.doesNotMatch(maskText(`https://${signIn}${setting}`), /s[e3]s@?a?me/);
    assert.doesNotMatch(maskText(`See https://${signIn}@${setting}`), /s[e3]s@?a?me/);
  }
  assert.doesNotMatch(maskText(JSON.stringify({ host: `ann:sesame${setting}` })), /sesame/);
  assert.doesNotMatch(maskText(JSON.stringify({ host: 'ann:sesame@a.example.com' })), /sesame/);
});

test('how a connector signs in is shown, what is entered there is not', async () => {
  const about = {
    type: 'securestring',
    uiDefinition: { displayName: 'Key', constraints: { required: 'true' } },
    default: 'hush-hush-1',
    value: 'hush-hush-2'
  };
  const document = {
    securityDefinitions: {
      api_key: { type: 'apiKey', in: 'header', name: 'X-Rooms', 'x-token': 'hush-hush-3' },
      token: {
        type: 'oauth2',
        tokenUrl: 'https://a.example.com/t',
        scopes: { 'rooms.read': 'Read' }
      },
      plain: {
        type: 'apiKey',
        in: 'header',
        name: 'X-Plain',
        description:
          'Send X-Plain. The key is hushhush; or use "hush hush". Try hush-hush-4. See RFC6750.',
        default: 'hush-hush-5',
        value: 'hush-hush-6',
        'x-hint': { type: 'hush-hush-7' },
        note: 'hush-hush-8',
        pin: 731731
      }
    },
    connectionParameters: { api_key: about }
  };
  const ledger = new Ledger();
  ledger.addDocument('a.json', document);
  for (const key of Object.keys(document)) {
    ledger.settle('a.json', `/${key}`, { what: 'Sign-in', outcome: 'manual', why: key });
  }
  const shown = JSON.stringify(ledger.lines());
  for (const text of [
    'apiKey',
    'header',
    'X-Rooms',
    'rooms.read',
    'securestring',
    '/t',
    'oauth2'
  ]) {
    assert.ok(shown.includes(text), text);
  }
  assert.match(shown, /Send X-Plain\. The key is .*RFC6750/);
  assert.doesNotMatch(shown, /hush.?hush|731731/);
  const cleaned = withoutKeys(document);
  assert.equal(cleaned.values, true);
  assert.doesNotMatch(JSON.stringify(cleaned.document.securityDefinitions), /hush.?hush|731731/);
  assert.equal(cleaned.document.securityDefinitions.plain.name, 'X-Plain');
  assert.doesNotMatch(maskText(JSON.stringify(document)), /hush.?hush|731731/);
  const [first] = ledger.lines();
  assert.match(first.preview, /"in":"header","name":"X-Rooms"/);
});

test('a damaged API description shows names, and no value that may be a key', () => {
  const parameter = (name, preset) => ({
    name,
    in: 'query',
    description: `Use ${preset}`,
    schema: { type: 'string', default: preset, enum: [preset], example: { type: preset } }
  });
  const document = {
    openapi: '3.0.0',
    info: { title: 'Rooms', version: '1.2' },
    servers: [{ url: 'https://ann:sesame@rooms.example.com/v1' }],
    paths: {
      '/rooms/{id}': {
        get: {
          operationId: 'getRoom',
          parameters: [parameter('password', 'sesame'), parameter('token', 'sesame1')],
          'x-note': { title: 'sesame' },
          examples: { one: { value: 'sesame' } }
        }
      }
    }
  };
  const whole = [
    JSON.stringify(document),
    JSON.stringify(document, null, 2),
    yaml.dump(document),
    yaml.dump(document, { flowLevel: 6 })
  ];
  for (const text of whole) {
    for (const damaged of [
      text.slice(0, -4),
      text.replace('"openapi"', ' "openapi"').replace(',', ''),
      text.replace('"in":', '"in"'),
      text.replace('"sesame"', '"sesame'),
      text.replace('sesame1"', 'sesame1')
    ]) {
      const shown = maskDamagedApi(damaged, maskText);
      assert.doesNotMatch(shown, /sesame/, damaged);
      assert.match(shown, /\/rooms\/\{id\}/);
      assert.match(shown, /password|token/);
      assert.equal(shown.split('\n').length, damaged.split('\n').length);
    }
    for (let end = 40; end < text.length; end += 7) {
      assert.doesNotMatch(maskDamagedApi(text.slice(0, end), maskText), /sesam/);
    }
    // One sign too many or too few at any place.
    for (let at = 0; at < text.length; at += 1) {
      for (const sign of ['', '"', '}', '\n']) {
        const rest = text.slice(sign ? at : at + 1);
        const shown = maskDamagedApi(text.slice(0, at) + sign + rest, maskText);
        assert.doesNotMatch(shown, /sesam/, `${sign} at ${at}`);
      }
    }
  }
  assert.doesNotMatch(maskText(JSON.stringify(document).slice(0, -3)), /sesame/);
});

test('the operations of a damaged API description keep their own paths', () => {
  const document = {
    openapi: '3.0.0',
    paths: {
      '/rooms/{id}': { get: { operationId: 'getRoom' }, delete: { summary: 'x' } },
      '/rooms:batch': { post: { operationId: 'addRooms' } },
      '/plain': { parameters: [], get: { operationId: 'getPlain' } }
    }
  };
  const expected = [
    'GET /rooms/{id} (getRoom)',
    'DELETE /rooms/{id}',
    'POST /rooms:batch (addRooms)',
    'GET /plain (getPlain)'
  ];
  for (const text of [
    JSON.stringify(document),
    JSON.stringify(document, null, 2),
    yaml.dump(document)
  ]) {
    assert.deepEqual(operationsIn(text.slice(0, -1)), expected);
  }
  // Cut off at the front: nobody knows the path of the first one.
  const cut = JSON.stringify(document, null, 2).split('\n').slice(4).join('\n');
  assert.deepEqual(operationsIn(`{${cut}`).slice(0, 1), ['getRoom']);
});

test('what lets somebody in is hidden when the parameter is called a code', async () => {
  const parameter = (name, more) => ({ name, in: 'query', schema: { default: 'sesame' }, ...more });
  const api = parameters => ({ openapi: '3.0.0', paths: { '/rooms': { get: { parameters } } } });
  for (const name of ['code', 'access_code', 'doorCode', 'passcode', 'pin', 'pwd']) {
    const document = api([parameter(name)]);
    for (const text of [
      JSON.stringify(document),
      yaml.dump(document),
      yaml.dump(document, { flowLevel: 4 })
    ]) {
      assert.doesNotMatch(maskText(text), /sesame/, text);
      assert.match(maskText(text), new RegExp(name));
    }
  }
  const shown = [
    parameter('country_code'),
    parameter('code', { description: 'ISO 3166 country code' }),
    parameter('code', { schema: { default: 'sesame', enum: ['sesame', 'poppy'] } })
  ];
  for (const one of shown) assert.match(maskText(JSON.stringify(api([one]))), /sesame/);
  assert.equal(
    maskText('"error_code": "none", "zip code": "81669"'),
    '"error_code": "none", "zip code": "81669"'
  );
});

test('a key behind an empty pair of quotation marks is hidden', () => {
  for (const text of [
    '"apiKey": ""s3cret"',
    'password: ""s3cret""',
    'api_key=""""s3cret"',
    "password: ''s3cret'"
  ]) {
    assert.doesNotMatch(maskText(text), /s3cret/, text);
  }
  assert.equal(
    maskText('{ "password": "", "mode": "fast" } x'),
    '{ "password": "••••", "mode": "fast" } x'
  );
});

test('the ways to sign in that the standard names are no keys', () => {
  const flow = {
    authorizationUrl: 'https://login.example.com/authorize',
    tokenUrl: 'https://login.example.com/token',
    refreshUrl: 'https://login.example.com/refresh',
    scopes: { 'rooms.read': 'Read rooms' }
  };
  const flows = {
    authorizationCode: flow,
    clientCredentials: flow,
    implicit: flow,
    password: flow
  };
  const document = {
    openapi: '3.0.0',
    components: { securitySchemes: { login: { type: 'oauth2', flows } } }
  };
  assert.deepEqual(withoutKeys(document), { document, ...NOTHING_HELD });
  assert.deepEqual(maskValue(document), document);
  // What is entered beside them is hidden as before.
  const entered = structuredClone(document);
  entered.components.securitySchemes.login.flows.password.default = 's3cret';
  entered.components.securitySchemes.login.password = 's3cret';
  assert.doesNotMatch(JSON.stringify(withoutKeys(entered)), /s3cret/);
  assert.doesNotMatch(JSON.stringify(maskValue(entered)), /s3cret/);
});

/** An API description as people write it: three ways to sign in, and parameters called like keys. */
const cleanApi = () => ({
  openapi: '3.0.0',
  info: { title: 'Rooms', version: '1' },
  servers: [{ url: 'https://rooms.example.com' }],
  security: [{ login: ['rooms.read'] }, { api_key: [] }, { http: [] }],
  components: {
    securitySchemes: {
      login: {
        type: 'oauth2',
        flows: {
          authorizationCode: {
            authorizationUrl: 'https://login.example.com/authorize',
            tokenUrl: 'https://login.example.com/token',
            scopes: { 'rooms.read': 'Read rooms' }
          },
          clientCredentials: { tokenUrl: 'https://login.example.com/token', scopes: {} }
        }
      },
      api_key: {
        type: 'apiKey',
        in: 'header',
        name: 'X-API-Key',
        description: "Format: 'X-API-Key: <api-key>'"
      },
      http: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: "Format: 'Authorization: Bearer <api-key>'"
      }
    },
    schemas: {
      Error: {
        type: 'object',
        properties: {
          code: { type: 'integer', default: 0, example: 404 },
          message: { type: 'string', example: 'Not found' }
        }
      }
    }
  },
  paths: {
    '/rooms': {
      get: {
        operationId: 'listRooms',
        summary: 'List rooms',
        parameters: [
          {
            name: 'code',
            in: 'query',
            description: 'Code of the room',
            schema: { type: 'string' }
          },
          { name: 'token', in: 'query', schema: { type: 'string' } },
          {
            name: 'code',
            in: 'header',
            schema: { type: 'string', enum: ['NOT_FOUND', 'FREE'], default: 'FREE' }
          },
          { name: 'code', in: 'cookie', schema: { enum: [200, 404], default: 200 } }
        ],
        responses: { 200: { description: 'The rooms' } }
      }
    }
  }
});

test('a clean API description comes out unchanged', () => {
  assert.deepEqual(withoutKeys(cleanApi()), { document: cleanApi(), ...NOTHING_HELD });
  assert.deepEqual(maskValue(cleanApi()), cleanApi());
  const old = {
    swagger: '2.0',
    host: 'rooms.example.com',
    securityDefinitions: {
      login: {
        type: 'oauth2',
        flow: 'accessCode',
        authorizationUrl: 'https://login.example.com/authorize',
        tokenUrl: 'https://login.example.com/token',
        scopes: { 'rooms.read': 'Read rooms' }
      },
      token: { type: 'apiKey', in: 'header', name: 'Authorization' }
    },
    paths: { '/rooms': { get: { parameters: [{ name: 'token', in: 'query', type: 'string' }] } } }
  };
  assert.deepEqual(withoutKeys(old), { document: old, ...NOTHING_HELD });
});

test('the preset of a code is left out of the integration and of the report', async () => {
  const withPreset = (value, more) => {
    const document = cleanApi();
    document.paths['/rooms'].get.parameters = [
      { name: 'code', in: 'query', schema: { type: 'integer', default: value }, ...more }
    ];
    return document;
  };
  for (const value of [4711, 'open-4711', 12]) {
    const document = withPreset(value);
    const { document: clean, values } = withoutKeys(document);
    assert.ok(values);
    assert.deepEqual(clean.paths['/rooms'].get.parameters[0].schema, { type: 'integer' });
    assert.equal(maskValue(document).paths['/rooms'].get.parameters[0].schema.default, '••••');
  }
  const said = withPreset(276, { description: 'ISO 3166 country code' });
  assert.deepEqual(withoutKeys(said), { document: said, ...NOTHING_HELD });
  // The same for the field of a request.
  const field = cleanApi();
  field.components.schemas.Error.properties.code = { type: 'integer', default: 4711 };
  assert.doesNotMatch(JSON.stringify(withoutKeys(field)), /4711/);
  assert.doesNotMatch(JSON.stringify(maskValue(field)), /4711/);
  const { report } = await convert({
    'instructions.md': 'You are a hotel desk.',
    'openapi.json': withPreset(4711, { example: 4712 })
  });
  const [line] = report.filter(({ what }) => what.startsWith('Action '));
  assert.equal(line.outcome, 'manual');
  assert.match(line.why, /or a value that can be one/);
  assert.match(line.why, /Examples of parameters that can hold a key are left out/);
  assert.doesNotMatch(JSON.stringify(report), /471[12]/);
});

test('a plain word that a description gives as the key is hidden', () => {
  const describe = description => ({
    openapi: '3.0.0',
    paths: {},
    components: { securitySchemes: { key: { type: 'apiKey', in: 'header', description } } }
  });
  for (const text of [
    'Default key is sesame.',
    'Ask the desk, or take sesame.',
    'Key (sesame) goes in the header.',
    'Use the key sesame',
    'The default password: sesame',
    "Format: 'Authorization: Bearer sesame'"
  ]) {
    assert.doesNotMatch(JSON.stringify(maskValue(describe(text))), /sesame/, text);
    assert.doesNotMatch(JSON.stringify(withoutKeys(describe(text))), /sesame/, text);
  }
  for (const text of [
    'The key is required in the header.',
    'Key (required) for each request',
    "Format: 'Authorization: Bearer <api-key>'",
    'Send `X-API-Key: YOUR_API_KEY`'
  ]) {
    assert.deepEqual(withoutKeys(describe(text)), { document: describe(text), ...NOTHING_HELD });
  }
});

test('how to sign in is shown when the connection parameter is called token', () => {
  const token = {
    type: 'oauthSetting',
    oAuthSettings: { identityProvider: 'aad', clientId: 'rooms-client', clientSecret: 's3cret' }
  };
  const parameters = {
    token,
    'token:TenantId': { type: 'string', metadata: { sourceType: 'AzureActiveDirectoryTenant' } }
  };
  for (const value of [
    { connectionParameters: parameters },
    { connectionParameters: { connectionParameters: parameters } }
  ]) {
    const shown = JSON.stringify(maskValue(value));
    for (const text of ['oauthSetting', 'aad', 'rooms-client', 'AzureActiveDirectoryTenant']) {
      assert.match(shown, new RegExp(text));
    }
    assert.doesNotMatch(shown, /s3cret/);
    assert.equal(maskAt(['connectionParameters', 'token', 'type'], 'oauthSetting'), 'oauthSetting');
  }
});

/** What the report and the integration make of the description of a sign-in. */
const describedAs = description => {
  const document = {
    openapi: '3.0.0',
    components: { securitySchemes: { login: { type: 'http', scheme: 'basic', description } } }
  };
  const shown = [withoutKeys(document).document, maskValue(document)];
  return shown.map(one => one.components.securitySchemes.login.description);
};

test('a sentence that says how to sign in stays as it is', () => {
  for (const text of [
    'Use your e-mail as user name',
    'Enter username and password',
    'Users need the role admin and a key',
    'Der Schlüssel ist im Profil zu finden',
    'Values are case-sensitive',
    'The key is case-sensitive.',
    'Use the default role.',
    'Default: read-only',
    'Key: see settings page',
    'A token signed with RS256',
    'The API key of version 2024-10-01',
    'Use OAuth. The token is sent in the header.',
    'The token is short-lived',
    'Tokens are rotated weekly',
    'Token: ask your admin',
    'The key is case sensitive',
    'Use OAuth to sign in',
    'Send `Authorization: Bearer YOUR_API_KEY`. The token expires after an hour.'
  ]) {
    assert.deepEqual(describedAs(text), [text, text]);
  }
});

test('a plain word that is the key is hidden in the description of a sign-in', () => {
  for (const text of [
    'The key is sesame',
    'Default key is sesame.',
    'The password is always sesame!',
    'Key (sesame) goes in the header',
    'Password: sesame for tests',
    'Das Kennwort lautet sesame',
    'Get a key, or take sesame.',
    'Use sesame as the key',
    'Use sesame to sign in',
    'Send sesame as password',
    'The key is optional. Default: sesame'
  ]) {
    for (const shown of describedAs(text)) assert.doesNotMatch(shown, /sesame/);
  }
  const scopes = { read: 'Read rooms, key is sesame', write: 'Write rooms' };
  const flows = { implicit: { authorizationUrl: 'https://a.example.com/x', scopes } };
  const document = { securitySchemes: { login: { type: 'oauth2', flows } } };
  for (const shown of [withoutKeys(document).document, maskValue(document)]) {
    assert.doesNotMatch(JSON.stringify(shown), /sesame/);
    assert.match(JSON.stringify(shown), /Write rooms/);
  }
});

test('a count, a place in a list and a yes or no are no keys', () => {
  const parameters = [
    { name: 'max_tokens', in: 'query', schema: { default: 512 } },
    { name: 'include_tokens', in: 'query', schema: { default: true } },
    { name: 'next_page_token', in: 'query', schema: { default: 'first' } },
    { name: 'key', in: 'query', description: 'Field to sort by', schema: { default: 'name' } },
    { name: 'code', in: 'query', description: 'HTTP status code', schema: { default: 200 } }
  ];
  const document = { openapi: '3.0.0', paths: { '/a': { get: { parameters } } } };
  assert.deepEqual(withoutKeys(document).document, document);
  assert.deepEqual(maskValue(document), document);
  for (const name of ['next_auth_token', 'page_access_token', 'token']) {
    const one = { parameters: [{ name, in: 'query', schema: { default: 'sesame' } }] };
    assert.doesNotMatch(JSON.stringify(maskValue(one)), /sesame/);
  }
});
