// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A report has one line per decision: nothing is said twice, a value that is
 * not there needs no decision, and what can be said in plain words is.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './support/switchoverTexts.js';
import JSZip from 'jszip';
import * as yaml from 'js-yaml';
import { convertExport } from '../../shared/switchover/index.js';

const encode = value =>
  new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));

const convert = async contents => {
  const uploads = Object.entries(contents).map(([name, value]) => ({
    name,
    bytes: value instanceof Uint8Array ? value : encode(value)
  }));
  const result = await convertExport(uploads, { JSZip, yaml });
  assert.equal(result.totals.entered, result.totals.accounted);
  return result;
};

const linesOf = ({ report }, text) => report.filter(({ what }) => what.includes(text));

const model = ({ meta, params, ...more } = {}) => ({
  id: 'desk',
  base_model_id: 'm-1',
  name: 'Desk',
  params: { system: 'Be brief.', ...params },
  meta: { ...meta },
  access_grants: [],
  ...more
});

const agent = more => ({
  _id: 'a1',
  id: 'agent_aaaaaaaaaaaaaaaaaaaaa',
  name: 'Desk',
  instructions: 'Be brief.',
  provider: 'openAI',
  model: 'm-1',
  author: 'u1',
  ...more
});

test('Open WebUI: an empty key, header or note is empty, not a secret', async () => {
  const { report } = await convert({
    'models.json': [model({ meta: { toolIds: ['server:rooms'] } })],
    'config.json': {
      TOOL_SERVER_CONNECTIONS: [
        {
          url: 'https://rooms.example.com',
          auth_type: 'none',
          key: '',
          headers: null,
          info: { id: 'rooms', name: 'Rooms' },
          config: { enable: true }
        }
      ]
    },
    'users.json': {
      users: [{ id: 'u1', name: 'Kim', email: 'kim@example.com', role: 'user', bio: '' }],
      total: 1
    }
  });
  const empty = report.filter(({ path }) => /\/(key|headers|bio)$/.test(path));
  assert.equal(empty.length, 3);
  for (const { outcome, why, preview } of empty) {
    assert.deepEqual([outcome, why], ['info', 'Empty in the export.']);
    assert.doesNotMatch(preview, /•/);
  }
});

test('Open WebUI: a filter that is on from the start is one line', async () => {
  const result = await convert({
    'models.json': [model({ meta: { filterIds: ['tidy', 'other'], defaultFilterIds: ['tidy'] } })]
  });
  const tidy = linesOf(result, 'Filter tidy');
  assert.equal(tidy.length, 1);
  assert.equal(tidy[0].count, 2);
  assert.match(tidy[0].why, /on from the start/);
  assert.doesNotMatch(linesOf(result, 'Filter other')[0].why, /on from the start/);
});

test('Open WebUI: a list or a ZIP nobody can place is one line to act on', async () => {
  const zip = new JSZip();
  zip.file('one.txt', 'One');
  zip.file('two.txt', 'Two');
  const id = n => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
  const files = [1, 2, 3].map(n => ({
    id: id(n),
    filename: `file ${n}.pdf`,
    directory_id: id(9),
    data: { content: `Text ${n}`, status: 'completed' },
    meta: { name: `file ${n}.pdf`, content_type: 'application/pdf', size: 5 },
    created_at: 1,
    updated_at: 1
  }));
  const result = await convert({
    'models.json': [
      model({ meta: { knowledge: [{ id: id(7), name: 'Rules', type: 'collection' }] } })
    ],
    'list.json': { items: files, total: 3 },
    'export.zip': await zip.generateAsync({ type: 'uint8array' }),
    [`${id(1)}_file 1.pdf`]: 'original'
  });
  for (const [holder, count] of [
    ['ist list.json', 10],
    ['IP file export.zip', 2]
  ]) {
    const lines = result.report.filter(({ what }) => what.endsWith(holder));
    assert.deepEqual(lines.map(({ outcome }) => outcome).sort(), ['info', 'lost'], holder);
    const single = lines.find(({ outcome }) => outcome === 'info');
    assert.equal(single.count, count);
    assert.match(single.why, /what to do/);
  }
  assert.equal(linesOf(result, 'file 1.pdf').length, 0);
});

test('Open WebUI: newer settings are told in plain words', async () => {
  const result = await convert({
    'models.json': [
      model({
        params: { thinking: { type: 'enabled', budget_tokens: 2000 }, verbosity: 'low' },
        meta: { terminalId: 'box' }
      })
    ]
  });
  assert.equal(result.totals.unknown, 0);
  assert.match(linesOf(result, 'Thinking')[0].why, /thinking level/);
  assert.match(linesOf(result, 'Length of the answers')[0].why, /instructions/);
  assert.match(linesOf(result, 'Terminal server')[0].why, /commands/);
});

test('LibreChat: the sharing of an assistant is one line to act on', async () => {
  const result = await convert({
    'agents.json': [agent()],
    'aclentries.json': [
      {
        _id: 'c1',
        resourceType: 'agent',
        resourceId: 'a1',
        principalType: 'user',
        principalId: 'u1',
        permBits: 15
      },
      {
        _id: 'c2',
        resourceType: 'agent',
        resourceId: 'a1',
        principalType: 'user',
        principalId: 'u2',
        permBits: 1
      }
    ],
    'permissions.json': {
      resourceType: 'agent',
      resourceId: 'a1',
      public: false,
      principals: [
        {
          type: 'user',
          id: 'u1',
          name: 'Kim',
          email: 'kim@example.com',
          accessRoleId: 'agent_owner'
        },
        {
          type: 'user',
          id: 'u2',
          name: 'Lee',
          email: 'lee@example.com',
          accessRoleId: 'agent_editor'
        }
      ]
    }
  });
  const sharing = linesOf(result, 'Sharing').filter(({ outcome }) => outcome !== 'info');
  assert.deepEqual(
    sharing.map(({ what, outcome }) => [what, outcome]),
    [['Sharing', 'manual']]
  );
  assert.match(sharing[0].why, /person Kim \(owner, may use, change and share it\)/);
  // The two sources do not agree on Lee, so the line says both.
  assert.match(
    sharing[0].why,
    /person Lee \(may use it; elsewhere in the export: may use and change it\)/
  );
  assert.doesNotMatch(JSON.stringify(result.report), /@example\.com/);
});

test('LibreChat: an address of a person is told only when nothing else names them', async () => {
  const result = await convert({
    'agents.json': [agent({ support_contact: { name: 'Help', email: 'help@example.com' } })],
    'permissions.json': {
      resourceType: 'agent',
      resourceId: 'a1',
      public: false,
      principals: [
        { type: 'user', id: 'u2', email: 'lee@example.com', accessRoleId: 'agent_viewer' }
      ]
    }
  });
  const [sharing] = linesOf(result, 'Sharing').filter(({ outcome }) => outcome === 'manual');
  assert.match(sharing.why, /lee@example\.com \(may use it\)/);
  // The contact of an assistant is there for everyone to read.
  assert.match(JSON.stringify(linesOf(result, 'Contact for questions')), /help@example\.com/);
});

test('LibreChat: settings of the server that hold no key are shown', async () => {
  const result = await convert({
    'agents.json': [agent()],
    'librechat.yaml': yaml.dump({
      version: '1.2.1',
      cache: true,
      registration: { allowedDomains: ['example.com'] },
      webSearch: { serperApiKey: 'invented' }
    })
  });
  const shown = name => linesOf(result, `Setting "${name}"`)[0].preview;
  assert.equal(shown('version'), '1.2.1');
  assert.equal(shown('cache'), 'true');
  assert.equal(shown('registration'), 'example.com');
  assert.equal(shown('webSearch'), '••••');
});

test('LibreChat: word parts of a group and the picture of an assistant are known', async () => {
  const picture = 'agent-agent_aaaaaaaaaaaaaaaaaaaaa-avatar-1700000000000.png';
  const result = await convert({
    'agents.json': [agent({ avatar: { filepath: `/images/u1/${picture}`, source: 'local' } })],
    'groups.json': [{ _id: 'g1', name: 'Sales', memberIds: ['u1'], nameTokens: ['sal', 'ale'] }],
    [picture]: 'png'
  });
  assert.equal(result.totals.unknown, 0);
  assert.match(linesOf(result, 'Picture of Desk')[0].why, /icon/);
});

test('LibreChat: a line says that the OAuth client is not in the export', async () => {
  const result = await convert({
    'agents.json': [agent({ actions: ['rooms.example.com_action_act1'] })],
    'actions.json': [
      {
        action_id: 'act1',
        agent_id: 'agent_aaaaaaaaaaaaaaaaaaaaa',
        metadata: {
          domain: 'rooms.example.com',
          raw_spec: '{"openapi":"3.1.0","paths":{}}',
          auth: { type: 'oauth', scope: 'read' }
        }
      }
    ]
  });
  const [line] = linesOf(result, 'OAuth client of rooms.example.com');
  assert.equal(line.outcome, 'manual');
  assert.match(line.why, /client ID and the client secret/);
});

test('what holds for every app is said once', async () => {
  const result = await convert({
    'models.json': [model(), model({ id: 'second', name: 'Second' })]
  });
  const all = result.report.filter(({ why }) => /by default everyone who is signed in/.test(why));
  assert.equal(all.length, 1);
  assert.deepEqual([all[0].assistant, all[0].outcome], [null, 'manual']);
  assert.equal(result.report.filter(({ what }) => what === 'Sharing').length, 2);
});
