// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as yaml from 'js-yaml';
import JSZip from 'jszip';
import { openExport } from '../../shared/switchover/exportFiles.js';
import { Ledger } from '../../shared/switchover/ledger.js';
import { openWebUi } from '../../shared/switchover/readers/openWebUi.js';
import { toIhub } from '../../shared/switchover/toIhub.js';

const encode = text => new TextEncoder().encode(text);
const json = (name, value) => ({ name, bytes: encode(JSON.stringify(value)) });
const text = (name, value) => ({ name, bytes: encode(value) });
async function zip(name, entries) {
  const archive = new JSZip();
  for (const [path, content] of Object.entries(entries)) archive.file(path, content);
  return { name, bytes: await archive.generateAsync({ type: 'uint8array' }) };
}

/** The pipeline of `convertExport`, with this reader only. */
async function convert(...uploads) {
  const files = await openExport(uploads, { JSZip, yaml });
  assert.equal(openWebUi.detect(files), true);
  const ledger = new Ledger();
  const read = openWebUi.read(files, ledger);
  const shared = {
    language: 'en',
    parse: value => files.parseYaml(value),
    appIds: new Set(),
    integrationIds: new Set()
  };
  const apps = read.map(assistant => toIhub(assistant, ledger, shared));
  const totals = ledger.totals();
  assert.equal(totals.entered, totals.accounted);
  const rows = ledger.rows();
  return {
    apps,
    read,
    rows,
    totals,
    row: (what, assistant) =>
      rows.find(
        row => row.what === what && (assistant === undefined || row.assistant === assistant)
      )
  };
}

const model = (more = {}, meta = {}, params = {}) => ({
  id: 'helper',
  user_id: 'u1',
  base_model_id: 'model-a',
  name: 'Helper',
  params: { system: 'Answer briefly.', ...params },
  meta: { description: 'Helps', ...meta },
  access_grants: [],
  is_active: true,
  updated_at: 1,
  created_at: 1,
  ...more
});

const HR = '11111111-1111-4111-8111-111111111111';
const FILE_A = '22222222-2222-4222-8222-222222222222';
const FILE_B = '33333333-3333-4333-8333-333333333333';
const collection = { id: HR, name: 'HR rules', type: 'collection', description: 'Rules' };

describe('Open WebUI reader: detection', () => {
  const detect = async (...uploads) => openWebUi.detect(await openExport(uploads, { JSZip, yaml }));

  it('knows each export file by its keys', async () => {
    assert.equal(await detect(json('a.json', [model()])), true);
    assert.equal(await detect(json('a.json', model())), true);
    assert.equal(
      await detect(json('a.json', [{ id: 't', name: 'T', content: '', specs: [], meta: {} }])),
      true
    );
    assert.equal(await detect(json('a.json', [{ command: '/x', content: 'y' }])), true);
  });

  it('is silent about other files', async () => {
    assert.equal(await detect(json('a.json', null)), false);
    assert.equal(await detect(json('a.json', [1, 'x', null, {}])), false);
    assert.equal(await detect(text('a.json', '{ broken')), false);
    assert.equal(await detect(json('a.json', { id: 'agent_1', provider: 'p', model: 'm' })), false);
    assert.equal(
      await detect(json('a.json', { gizmo: { id: 'g', display: { name: 'G' } }, tools: [] })),
      false
    );
  });
});

describe('Open WebUI reader: assistants', () => {
  it('moves instructions word for word and names placeholders iHub does not fill', async () => {
    const system = '  Today is {{CURRENT_DATE}}.\n\nTeam: {{USER_GROUPS}}, {{date}}\n';
    const { apps, row, rows } = await convert(json('models.json', [model({}, {}, { system })]));
    assert.equal(apps[0].app.system.en, system);
    // iHub fills in `{{date}}`, which Open WebUI left alone.
    assert.equal(row('Instructions').outcome, 'changed');
    assert.match(row('Placeholder {{CURRENT_DATE}}').why, /\{\{date\}\}/);
    assert.equal(row('Placeholder {{USER_GROUPS}}').outcome, 'manual');
    assert.equal(rows.filter(r => r.what.startsWith('Placeholder')).length, 2);
  });

  it('reports a field nobody knows, at every level', async () => {
    const { rows, totals } = await convert(
      json('models.json', [
        model({ zz_top: 1 }, { zz_meta: 'x', capabilities: { zz_cap: true } }, { zz_param: 2 })
      ])
    );
    assert.equal(totals.unknown, 4);
    assert.deepEqual(
      rows
        .filter(r => r.unknown)
        .map(r => r.path)
        .sort(),
      ['/0/meta/capabilities/zz_cap', '/0/meta/zz_meta', '/0/params/zz_param', '/0/zz_top']
    );
  });

  it('keeps the two halves of a suggested question', async () => {
    const { apps } = await convert(
      json('models.json', [
        model(
          {},
          { suggestion_prompts: [{ title: ['How many', 'days?'], content: 'How many days off?' }] }
        )
      ])
    );
    assert.deepEqual(apps[0].app.starterPrompts, [
      { title: { en: 'How many days?' }, message: { en: 'How many days off?' } }
    ]);
  });

  it('turns web search on only when it was on from the start', async () => {
    const capabilities = { web_search: true, code_interpreter: false };
    const optional = await convert(json('models.json', [model({}, { capabilities })]));
    assert.equal(optional.apps[0].app.websearch, undefined);
    assert.equal(optional.row('Web search').outcome, 'manual');
    assert.equal(optional.row('Code interpreter').outcome, 'info');
    const started = await convert(
      json('models.json', [model({}, { capabilities, defaultFeatureIds: ['web_search'] })])
    );
    assert.equal(started.apps[0].app.websearch.enabled, true);
  });

  it('lists model settings an app does not have, and leaves defaults quiet', async () => {
    const { row } = await convert(
      json('models.json', [
        model(
          {},
          {},
          { temperature: 0, stop: ['END'], presence_penalty: 0, custom_params: { api_key: 'k-1' } }
        )
      ])
    );
    assert.equal(row('Temperature').outcome, 'lost');
    assert.equal(row('Stop words').outcome, 'lost');
    assert.equal(row('Presence penalty').outcome, 'info');
    assert.equal(row('Own parameter api_key').preview, '••••');
  });

  it('reads the wrapped shape of 2024', async () => {
    const { info, ...outer } = {
      id: 'helper',
      name: 'Helper',
      object: 'model',
      created: 1,
      owned_by: 'openai',
      preset: true,
      info: model()
    };
    const { apps, totals, row } = await convert(json('models.json', [{ ...outer, info }]));
    assert.equal(apps[0].app.system.en, 'Answer briefly.');
    assert.equal(row('Base model').preview, 'model-a');
    assert.equal(totals.unknown, 0);
  });

  it('makes an app of a base model only when it has instructions of its own', async () => {
    const base = { base_model_id: null };
    const plain = await convert(
      json('models.json', [model({ ...base, id: 'm1', name: 'M1' }, {}, { system: '', top_k: 5 })])
    );
    assert.equal(plain.apps.length, 0);
    assert.equal(plain.row('Base model M1: Top K').outcome, 'lost');
    assert.equal(plain.row('Assistants').outcome, 'lost');
    assert.equal(plain.totals.unknown, 0);
    const told = await convert(json('models.json', [model({ ...base, id: 'm1' })]));
    assert.equal(told.apps.length, 1);
    assert.equal(told.row('Base model').preview, 'm1');
  });

  it('reads the newest of two copies and reports how the other differs', async () => {
    const { apps, rows } = await convert(
      json('old.json', [model({}, {}, { system: 'Old text.' })]),
      json('new.json', [model({ updated_at: 9 })])
    );
    assert.equal(apps.length, 1);
    assert.equal(apps[0].app.system.en, 'Answer briefly.');
    const copy = rows.filter(r => r.file === 'old.json' && r.outcome === 'lost');
    assert.deepEqual(
      copy.map(r => r.path),
      ['/0/params']
    );
  });

  it('keeps an assistant switched off, and its reasoning effort', async () => {
    const { apps, row } = await convert(
      json('models.json', [model({ is_active: false }, {}, { reasoning_effort: 'low' })])
    );
    assert.equal(apps[0].app.enabled, false);
    assert.equal(row('Switched off').outcome, 'moved');
    assert.equal(apps[0].app.thinking.level, 'low');
  });
});

describe('Open WebUI reader: who may use it', () => {
  const before = async (fields, ...more) => {
    const { access_grants: _new, ...old } = model();
    const { row } = await convert(json('models.json', [{ ...old, ...fields }]), ...more);
    return row('Sharing');
  };

  it('reads "nothing set" the way each version meant it', async () => {
    assert.match((await before({ access_control: null })).why, /everyone who can sign in/);
    assert.match((await before({ access_control: {} })).why, /private/);
    assert.match((await before({ access_grants: [] })).why, /private/);
    assert.match((await before({})).why, /does not say/);
  });

  it('names groups when the group list is there', async () => {
    const grant = { principal_type: 'group', principal_id: 'g1', permission: 'read' };
    const groups = json('groups.json', [
      { id: 'g1', name: 'Support', permissions: null, member_count: 3 }
    ]);
    assert.match((await before({ access_grants: [grant] }, groups)).why, /the group Support/);
    assert.match((await before({ access_grants: [grant] })).why, /unknown group/);
    assert.match(
      (
        await before(
          { access_control: { read: { group_ids: ['g1'], user_ids: ['a', 'b'] } } },
          groups
        )
      ).why,
      /the group Support and 2 people/
    );
  });
});

describe('Open WebUI reader: knowledge', () => {
  it('lists knowledge the export only names', async () => {
    const { apps, row } = await convert(
      json('models.json', [
        model({}, { knowledge: [collection, { id: FILE_A, name: 'prices.csv', type: 'file' }] })
      ])
    );
    assert.equal(apps[0].project, null);
    assert.equal(row('Knowledge base HR rules').outcome, 'lost');
    assert.equal(row('File prices.csv').outcome, 'lost');
  });

  it('joins a knowledge ZIP by its name and gives each assistant its files', async () => {
    const { apps, rows, row } = await convert(
      json('models.json', [
        model({}, { knowledge: [collection] }),
        model({ id: 'second', name: 'Second' }, { knowledge: [collection] })
      ]),
      await zip('HR rules (1).zip', { 'leave.md.txt': 'Leave: 28 days', 'notes.txt': 'Note' })
    );
    for (const { project } of apps) {
      assert.deepEqual(
        project.files.map(({ name }) => name),
        ['leave.md.txt', 'notes.txt']
      );
    }
    for (const key of ['helper', 'second']) {
      const file = row('File leave.md.txt of Knowledge base HR rules', key);
      assert.equal(file.outcome, 'changed');
      assert.match(file.why, /text it read/);
      assert.equal(row('Knowledge base HR rules, number of files', key).outcome, 'manual');
    }
    assert.equal(rows.filter(r => r.unknown).length, 0);
  });

  it('prefers originals and names the file nobody has', async () => {
    const record = (id, filename) => ({
      id,
      filename,
      meta: { name: filename, size: 3 },
      data: null,
      hash: 'h'
    });
    const { apps, row } = await convert(
      json('models.json', [model({}, { knowledge: [collection] })]),
      json('knowledge-hr-rules-files.json', {
        items: [record(FILE_A, 'leave.md'), record(FILE_B, 'scan.pdf')],
        directories: [],
        total: 2
      }),
      text(`${FILE_A}_leave.md`, 'original'),
      await zip('HR rules.zip', { 'leave.md.txt': 'extract' })
    );
    assert.deepEqual(
      apps[0].project.files.map(({ name }) => name),
      ['leave.md']
    );
    assert.equal(row('File leave.md of Knowledge base HR rules').outcome, 'moved');
    assert.equal(row('File scan.pdf of Knowledge base HR rules').outcome, 'lost');
    assert.equal(row('File leave.md.txt, second copy').outcome, 'info');
  });

  it('uses text that stands in the export itself', async () => {
    const file = { id: FILE_A, filename: 'a.pdf', meta: { name: 'a.pdf' }, data: { content: 'T' } };
    const { apps, totals } = await convert(
      json('models.json', [
        model({}, { knowledge: [{ id: FILE_A, type: 'file', name: 'a.pdf', file }] })
      ])
    );
    assert.equal(new TextDecoder().decode(apps[0].project.files[0].bytes), 'T');
    assert.equal(totals.unknown, 0);
  });

  it('puts whole files into the prompt when Open WebUI did', async () => {
    const entry = { id: FILE_A, name: 'a.md', type: 'file', context: 'full' };
    const { apps, row } = await convert(
      json('models.json', [model({}, { knowledge: [entry] })]),
      text(`${FILE_A}_a.md`, 'Text')
    );
    assert.equal(apps[0].app.projects[0].mode, 'context');
    assert.equal(row('Whole text of a.md in every question').outcome, 'moved');
  });

  it('does not guess between two knowledge bases of one name', async () => {
    const twin = { ...collection, id: FILE_B };
    const { apps, rows } = await convert(
      json('models.json', [model({}, { knowledge: [collection, twin] })]),
      await zip('HR rules.zip', { 'a.txt': 'a' })
    );
    assert.equal(apps[0].project, null);
    assert.equal(rows.find(r => r.file === 'HR rules.zip/a.txt').outcome, 'lost');
  });
});

describe('Open WebUI reader: code and shared things', () => {
  const tool = {
    id: 'calc',
    name: 'Calculator',
    content:
      'class Tools:\n    class Valves(BaseModel):\n        api_key: str = ""\n\n    class UserValves(BaseModel):\n        digits: int = 2\n\n    def total(self, net: float):\n        pass\n',
    specs: [{ name: 'total', description: 'Adds VAT.', parameters: {} }],
    meta: { description: 'Totals', manifest: {} }
  };
  const filter = {
    id: 'mask',
    name: 'Mask',
    type: 'filter',
    content: 'class Filter:\n    async def inlet(self, body):\n        return body\n',
    meta: { description: 'Hides names' },
    is_active: true,
    is_global: false
  };

  it('reports Python tools with what they did, and never runs them', async () => {
    const { apps, row } = await convert(
      json('models.json', [model({}, { toolIds: ['calc', 'gone', 'server:mcp:erp'] })]),
      json('tools.json', [tool])
    );
    assert.deepEqual(apps[0].integrations, []);
    assert.equal(row('Tool Calculator').outcome, 'lost');
    assert.match(row('Tool Calculator').why, /total \(Adds VAT\)/);
    assert.match(row('Tool gone').why, /not in this export/);
    assert.equal(row('MCP server erp').outcome, 'manual');
    assert.match(row('Tool Calculator (code), settings').why, /api_key, digits\./);
  });

  it('says what filters did, for one assistant or for all', async () => {
    const everywhere = { ...filter, id: 'all', name: 'Everywhere', is_global: true };
    const { row } = await convert(
      json('models.json', [model({}, { filterIds: ['mask'] })]),
      json('functions.json', [filter, everywhere, { ...filter, id: 'off', is_active: false }])
    );
    assert.match(row('Filter Mask').why, /every question before the model saw it/);
    assert.equal(row('Filter Everywhere (for all assistants)', 'helper').outcome, 'lost');
    assert.equal(row('Filters for all assistants'), undefined);
  });

  it('warns about global filters when the functions export is missing', async () => {
    const { row } = await convert(json('models.json', [model()]));
    assert.equal(row('Filters for all assistants').outcome, 'manual');
  });

  it('warns when an assistant was built on a pipe', async () => {
    const { row } = await convert(
      json('models.json', [model({ base_model_id: 'echo.one' })]),
      json('functions.json', [{ ...filter, id: 'echo', name: 'Echo', type: 'pipe' }])
    );
    assert.equal(row('Built on the pipe Echo').outcome, 'lost');
  });

  it('takes the address of an MCP server from the configuration, without its keys', async () => {
    const connection = {
      url: 'https://erp.example.com/mcp?token=hidden-1',
      type: 'mcp',
      auth_type: 'bearer',
      key: 'hidden-2',
      info: { id: 'erp', name: 'ERP' }
    };
    for (const config of [
      { 'tool_server.connections': [connection], 'openai.api_keys': ['hidden-3'] },
      { tool_server: { connections: [connection] }, openai: { api_keys: ['hidden-3'] } }
    ]) {
      const { apps, rows } = await convert(
        json('models.json', [model({}, { toolIds: ['server:mcp:erp'] })]),
        json('config.json', config)
      );
      assert.equal(apps[0].integrations[0].mcp.url, 'https://erp.example.com/mcp');
      assert.doesNotMatch(JSON.stringify([rows.map(({ value: _v, ...r }) => r), apps]), /hidden-/);
    }
  });

  it('lists prompts, skills and settings that belong to no assistant', async () => {
    const { row, totals, rows } = await convert(
      json('models.json', [model({}, { skillIds: ['tone'] })]),
      json('tools.json', [tool]),
      json('prompts.json', [
        {
          command: '/sum',
          title: 'Sum up',
          content: 'Sum up {{ topic | text:required }}: {{CLIPBOARD}}',
          timestamp: 1,
          access_control: null
        }
      ]),
      json('skills.json', [
        {
          id: 'tone',
          name: 'tone',
          description: 'House style',
          meta: {},
          files: [{ path: 'SKILL.md', content: 'Short.' }],
          is_active: true
        }
      ]),
      await zip('skills.zip', { 'other/SKILL.md': 'Text', 'other/more/a.md': 'More' }),
      json('tool-valves-calc.json', { api_key: 'hidden-4' })
    );
    assert.equal(row('Prompt /sum (Sum up)').outcome, 'manual');
    assert.match(row('Placeholder {{CLIPBOARD}}').why, /\{\{content\}\}/);
    assert.match(row('Placeholder {{ topic | text:required }}').why, /\{\{topic\}\}/);
    assert.equal(row('Skill tone', 'helper').outcome, 'manual');
    assert.equal(rows.filter(r => r.what === 'Skill other').length, 2);
    assert.equal(row('Setting api_key of Calculator').preview, '••••');
    assert.equal(totals.unknown, 0);
  });

  it('leaves a file it cannot place unrecognised', async () => {
    const { rows } = await convert(json('models.json', [model()]), text('letter.txt', 'Hello'));
    assert.equal(rows.find(r => r.file === 'letter.txt').unknown, true);
  });
});
