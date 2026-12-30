// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import assert from 'node:assert/strict';
import './support/switchoverTexts.js';
import { describe, it } from 'node:test';
import * as yaml from 'js-yaml';
import JSZip from 'jszip';
import { openExport } from '../../shared/switchover/exportFiles.js';
import { Ledger } from '../../shared/switchover/ledger.js';
import { openWebUi } from '../../shared/switchover/readers/openWebUi.js';
import { toIhub } from '../../shared/switchover/toIhub.js';
import { convertExport } from '../../shared/switchover/index.js';
import { assertFindable } from './support/switchoverFindable.js';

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
  const nameOf = new Map(read.map(({ key, name }) => [key, name]));
  const report = ledger
    .lines()
    .map(line => ({ ...line, assistantName: nameOf.get(line.assistant) || '' }));
  const documents = uploads
    .filter(({ name }) => name.endsWith('.json'))
    .map(({ name, bytes }) => [name, JSON.parse(new TextDecoder().decode(bytes))]);
  assertFindable(Object.fromEntries(documents), { report, assistants: apps });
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
  it('writes placeholders the way iHub does and leaves the rest of the instructions alone', async () => {
    const system = '  Today is {{CURRENT_DATE}}.\n\nTeam: {{USER_GROUPS}}, {{date}}\n';
    const { apps, row, rows } = await convert(json('models.json', [model({}, {}, { system })]));
    assert.equal(apps[0].app.system.en, system.replace('{{CURRENT_DATE}}', '{{date_iso}}'));
    // iHub fills in `{{date}}`, which Open WebUI left alone.
    assert.equal(row('Instructions').outcome, 'changed');
    assert.match(row('Instructions').why, /\{\{CURRENT_DATE\}\} → \{\{date_iso\}\}/);
    assert.match(row('Instructions').why, /own in place of \{\{date\}\}/);
    assert.equal(row('Placeholder {{USER_GROUPS}}').outcome, 'manual');
    assert.equal(rows.filter(r => r.what.startsWith('Placeholder')).length, 1);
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
      ['/0/params/system']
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
    assert.match(
      (await before({ access_grants: [grant] })).why,
      /1 group known here only by ID \(g1;/
    );
    assert.match(
      (
        await before(
          { access_control: { read: { group_ids: ['g1'], user_ids: ['a', 'b'] } } },
          groups
        )
      ).why,
      /the group Support and 2 people known here only by ID \(a, b;/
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
    assert.match(rows.find(r => r.file === 'HR rules.zip/a.txt').why, /No assistant got them/);
    assert.equal(rows.find(r => r.what === 'ZIP file HR rules.zip').outcome, 'lost');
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
    assert.match(row('Tool Calculator (code), settings').why, /settings: api_key\./);
    const own = row('Tool Calculator (code), settings of each person');
    assert.equal(own.outcome, 'manual');
    assert.match(own.why, /values of their own: digits \(default: 2\)\. Exports do not hold them/);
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

/** The whole way of an upload, and that each of its values can be found again. */
async function full(uploads, texts = {}) {
  const files = [
    ...Object.entries(uploads).map(([name, value]) => json(name, value)),
    ...Object.entries(texts).map(([name, value]) =>
      value instanceof Uint8Array ? { name, bytes: value } : text(name, value)
    )
  ];
  const result = await convertExport(files, { JSZip, yaml });
  assert.equal(result.totals.entered, result.totals.accounted);
  assertFindable(uploads, result);
  const find = (what, outcome) =>
    result.report.find(
      row =>
        (what instanceof RegExp ? what.test(row.what) : row.what === what) &&
        (!outcome || row.outcome === outcome)
    );
  return { ...result, find };
}

const zipBytes = async entries => (await zip('x.zip', entries)).bytes;
const names = assistant => (assistant.project?.files || []).map(({ name }) => name).sort();
const base = (id, name, more) => ({
  ...{ id, user_id: 'u1', name, description: `About ${name}`, meta: null, access_grants: [] },
  ...{ created_at: 1, updated_at: 1, files: null, write_access: true },
  ...more
});
const record = (id, filename, more) => ({
  ...{ id, user_id: 'u1', hash: 'h', filename, data: null },
  meta: { name: filename, content_type: 'text/plain', size: 3, data: {} },
  ...{ created_at: 1, updated_at: 1, directory_id: null, directory_path: '' },
  ...more
});
const listing = (items, more) => ({
  ...{ items, directories: [], breadcrumbs: [], total: items.length },
  ...more
});

const OPS = '44444444-4444-4444-8444-444444444444';
const ops = { id: OPS, name: 'Operations', type: 'collection' };

describe('Open WebUI reader: file lists and ZIPs without a name', () => {
  const both = [model({}, { knowledge: [{ id: HR, name: 'HR rules', type: 'collection' }, ops] })];
  const leave = record(FILE_A, 'leave.md');
  const guide = record(FILE_B, 'guide.docx');

  it('says of a list and a ZIP nothing joins that nobody can tell, and nothing false', async () => {
    const { assistants, find, report } = await full(
      { 'models.json': both, 'list-1.json': listing([leave]), 'list-2.json': listing([guide]) },
      { [`${FILE_A}_leave.md`]: 'original', 'archive.zip': await zipBytes({ 'other.md.txt': 'x' }) }
    );
    assert.equal(assistants[0].project, null);
    for (const subject of [
      'File list list-1.json',
      'File list list-2.json',
      'ZIP file archive.zip'
    ]) {
      assert.match(find(subject).why, /Cannot tell which knowledge base/);
    }
    assert.match(find('File list list-1.json').why, /leave\.md/);
    assert.match(
      find('Knowledge base HR rules', 'lost').why,
      /list-1\.json, list-2\.json, archive/
    );
    const single = find('Files in the file list list-1.json');
    assert.ok(single.parts.some(({ file }) => file === `${FILE_A}_leave.md`));
    assert.match(single.why, /"File list list-1\.json" says why and what to do/);
    const texts = JSON.stringify(report);
    assert.doesNotMatch(texts, /No assistant in this export uses/);
    assert.doesNotMatch(texts, /only names this knowledge base/);
  });

  it('joins a list by its folders, by a known file and by the collection of a file', async () => {
    const folder = { id: 'd1', knowledge_id: HR, parent_id: null, name: 'devices' };
    for (const [more, list] of [
      [{}, listing([leave], { directories: [folder] })],
      [{ 'kb.json': base(HR, 'HR rules', { files: [{ id: FILE_A }] }) }, listing([leave])],
      [{}, [record(FILE_A, 'leave.md', { meta: { name: 'leave.md', collection_name: HR } })]]
    ]) {
      const { assistants, find } = await full(
        { 'models.json': both, 'list.json': list, ...more },
        { [`${FILE_A}_leave.md`]: 'original' }
      );
      assert.deepEqual(names(assistants[0]), ['leave.md']);
      assert.equal(find('File leave.md of Knowledge base HR rules').outcome, 'moved');
      assert.equal(find(/^File list/), undefined);
    }
  });

  it('joins a ZIP to the list with the same files, and the other way round', async () => {
    const texts = await zipBytes({ 'leave.md.txt': 'extract' });
    const { assistants, find } = await full(
      { 'models.json': both, 'HR rules.json': listing([leave]), 'list.json': listing([guide]) },
      { 'download.zip': texts, 'Operations.zip': await zipBytes({ 'guide.docx.txt': 'extract' }) }
    );
    assert.deepEqual(names(assistants[0]), ['guide.docx.txt', 'leave.md.txt']);
    assert.equal(find('download.zip belongs to the knowledge base HR rules').outcome, 'manual');
    assert.equal(find('list.json belongs to the knowledge base Operations').outcome, 'manual');
  });

  it('does not join a ZIP that fits two lists', async () => {
    const { assistants, find } = await full(
      {
        'models.json': both,
        'HR rules.json': listing([leave]),
        'Operations.json': listing([record(FILE_B, 'leave.md')])
      },
      { 'download.zip': await zipBytes({ 'leave.md.txt': 'extract' }) }
    );
    assert.equal(assistants[0].project, null);
    assert.match(find('ZIP file download.zip').why, /Cannot tell/);
    assert.match(find('File leave.md of Knowledge base HR rules').why, /in download\.zip/);
  });

  it('takes the originals although the ZIP has the texts and no list names them', async () => {
    const { assistants, find, report } = await full(
      { 'models.json': both },
      {
        'HR rules.zip': await zipBytes({ 'leave.md.txt': 'text', 'notes.txt': 'note' }),
        [`${FILE_A}_leave.md`]: '# text',
        [`${FILE_B}_notes.txt`]: 'note'
      }
    );
    assert.deepEqual(names(assistants[0]), ['leave.md', 'notes.txt']);
    assert.equal(find('File leave.md of Knowledge base HR rules').outcome, 'moved');
    assert.equal(find('File leave.md.txt, second copy').outcome, 'info');
    assert.doesNotMatch(JSON.stringify(report), /as far as the export tells/);
  });

  it('tells two originals of one name apart by their text, or keeps the text', async () => {
    const upload = async second => {
      const { assistants } = await full(
        { 'models.json': both },
        {
          'HR rules.zip': await zipBytes({ 'notes.txt': 'mine' }),
          [`${FILE_A}_notes.txt`]: 'mine',
          [`${FILE_B}_notes.txt`]: second
        }
      );
      return new TextDecoder().decode(assistants[0].project.files[0].bytes);
    };
    assert.equal(await upload('another'), 'mine');
    assert.equal(await upload('mine'), 'mine');
  });

  it('uses the text of a file that is not UTF-8', async () => {
    const { assistants, find } = await full(
      { 'models.json': both, 'HR rules.json': listing([record(FILE_A, 'rates.csv')]) },
      {
        [`${FILE_A}_rates.csv`]: new Uint8Array([0x47, 0x72, 0xfc, 0xdf]),
        'HR rules.zip': await zipBytes({ 'rates.csv.txt': 'Grüß' })
      }
    );
    assert.deepEqual(names(assistants[0]), ['rates.csv.txt']);
    assert.match(find('File rates.csv.txt of Knowledge base HR rules').why, /not saved as UTF-8/);
    assert.equal(find(`File ${FILE_A}_rates.csv`).outcome, 'changed');
  });

  it('names every folder and the files in it', async () => {
    const folder = (id, name, parent) => ({ id, knowledge_id: HR, parent_id: parent, name });
    const { find } = await full(
      {
        'models.json': both,
        'list.json': listing([record(FILE_A, 'leave.md', { directory_id: 'd2' })], {
          directories: [folder('d1', 'Rules', null), folder('d2', 'Leave', 'd1')]
        })
      },
      { [`${FILE_A}_leave.md`]: 'x' }
    );
    const line = find('Folder Rules/Leave of the knowledge base HR rules');
    assert.equal(line.outcome, 'lost');
    assert.equal(line.preview, 'Leave');
    assert.match(find('Folder of leave.md', 'lost').why, /in the folder Rules\/Leave/);
  });
});

describe('Open WebUI reader: connections to tool servers', () => {
  const spec = JSON.stringify({
    openapi: '3.1.0',
    servers: [{ url: 'https://old.example.com' }],
    paths: {
      '/orders': {
        get: { operationId: 'listOrders' },
        delete: { operationId: 'dropOrders' }
      }
    }
  });
  const connection = (more, config) => ({
    url: 'https://shop.example.com/api',
    path: 'openapi.json',
    type: 'openapi',
    auth_type: 'bearer',
    forward_cookies: true,
    headers: { 'X-Team': 'hidden-1' },
    key: 'hidden-2',
    config: {
      enable: true,
      function_name_filter_list: 'listOrders',
      access_grants: [{ principal_type: 'user', principal_id: 'u7', permission: 'read' }],
      ...config
    },
    info: { id: 'shop', name: 'Shop', description: 'Orders of the shop' },
    spec_type: 'json',
    spec,
    colour: 'hidden-3',
    ...more
  });
  const users = { users: [{ id: 'u7', name: 'Robin', email: 'r@example.com', role: 'user' }] };
  const read = (toolIds, ...connections) =>
    full({
      'models.json': [model({}, { toolIds })],
      'servers.json': { TOOL_SERVER_CONNECTIONS: connections },
      'users.json': { ...users, total: 1 }
    });

  it('builds the connection from the description in it, with its address and allow-list', async () => {
    const { assistants, find, report } = await read(['server:shop'], connection());
    const [made] = assistants[0].integrations;
    assert.deepEqual(
      made.actions.map(({ name }) => name),
      ['listOrders']
    );
    assert.equal(made.openapi.document.servers[0].url, 'https://shop.example.com/api');
    assert.equal(made.auth.kind, 'bearer');
    const line = find('Tool server Shop', 'changed');
    assert.match(line.why, /left out: dropOrders/);
    assert.match(line.why, /the header X-Team/);
    assert.match(find('Sign-in of Shop (A key (Bearer))').why, /enter it once/);
    assert.match(find('Tool server Shop: who could use it').why, /the person Robin/);
    assert.equal(find('Tool server Shop: cookies of the person are passed on').outcome, 'lost');
    assert.equal(find('Tool server Shop: setting colour').outcome, 'lost');
    assert.ok(find('Tool server Shop: header X-Team'));
    assert.doesNotMatch(JSON.stringify(report), /hidden-/);
  });

  it('says where a description is when it is not in the upload', async () => {
    const { find } = await read(['server:shop'], connection({ spec_type: 'url', spec: '' }));
    const { why } = find('Tool server Shop', 'manual');
    assert.match(why, /from https:\/\/shop\.example\.com\/api\/openapi\.json/);
    assert.match(why, /Only some of its functions were offered: listOrders/);
  });

  it('moves an MCP server and says what to pick', async () => {
    const { assistants, find } = await read(
      ['server:mcp:shop'],
      connection({ type: 'mcp', auth_type: 'oauth_2.1', spec: undefined })
    );
    assert.equal(assistants[0].integrations[0].mcp.url, 'https://shop.example.com/api');
    const { why } = find('MCP server Shop');
    assert.match(why, /OAuth 2\.1 was its sign-in/);
    assert.match(why, /Pick the same/);
  });

  it('gives no app a server that was off, and says who used none', async () => {
    const { assistants, find, report } = await read(
      ['server:shop'],
      connection({}, { enable: false }),
      connection({ url: 'https://idle.example.com', info: { id: 'idle', name: 'Idle' } })
    );
    assert.deepEqual(assistants[0].integrations, []);
    assert.match(find('Tool server Shop').why, /switched off/);
    // Nothing is to be done for an integration that does not exist.
    for (const { what, outcome, why } of report) {
      if (!/^Tool server (Shop|Idle): /.test(what)) continue;
      assert.doesNotMatch(why, /gets no description/, what);
      if (what.startsWith('Tool server Shop')) assert.notEqual(outcome, 'manual', what);
    }
    assert.match(find('Tool server Idle: address').why, /No assistant in this export uses/);
  });

  it('takes a single header as the sign-in when there is no other', async () => {
    const { assistants } = await read(['server:shop'], connection({ auth_type: 'none' }));
    assert.equal(assistants[0].integrations[0].auth.header, 'X-Team');
  });

  it('warns about what the export buttons leave out', async () => {
    const { find } = await full({
      'models.json': [model({}, { toolIds: ['server:mcp:erp'], knowledge: [ops] })]
    });
    const { why } = find('Tool server erp, settings');
    for (const part of ['Helper', 'headers', 'scope', 'allowed', 'on', 'who may use it']) {
      assert.ok(why.includes(part), part);
    }
    assert.match(find('Knowledge base Operations, settings').why, /who may use it and its folders/);
  });
});

describe('Open WebUI reader: every line names its assistant', () => {
  it('gives a field nobody knows to the assistant it stands in', async () => {
    const { report } = await full({
      'models.json': [
        model({ id: 'first', name: 'First' }),
        model({}, { layout: { panels: [{ name: 'Side', width: 3 }, { width: 4 }] } })
      ]
    });
    const unknown = report.filter(row => row.unknown);
    assert.deepEqual(
      unknown.map(({ what, assistantName }) => [what, assistantName]),
      [
        ['meta › layout › panels › Side › name', 'Helper'],
        ['meta › layout › panels › Side › width', 'Helper'],
        ['meta › layout › panels › no. 2 › width', 'Helper']
      ]
    );
  });

  it('names people with the right each has', async () => {
    const grant = (id, permission) => ({ principal_type: 'user', principal_id: id, permission });
    const access_grants = [grant('u7', 'read'), grant('u8', 'write'), grant('u9', 'read')];
    const people = [
      { id: 'u7', name: 'Robin', email: 'r@example.com', role: 'user', bio: 'Private text' },
      { id: 'u8', name: 'Kim', email: 'k@example.com', role: 'admin' }
    ];
    const { find } = await full({
      'models.json': [model({ access_grants })],
      'users.json': { users: people, total: 2 }
    });
    const { why } = find('Sharing');
    assert.match(why, /the person Robin and 1 person known here only by ID \(u9;/);
    assert.match(why, /edited by the person Kim/);
    assert.equal(find('Person Robin, bio').preview, '••••');
  });

  it('says that the settings of a base model were no assistant', async () => {
    const { find } = await full({ 'models.json': [model({ id: 'm1', base_model_id: null })] });
    const line = find('Not an assistant in Open WebUI');
    assert.equal(line.assistantName, 'Helper');
    assert.match(line.why, /hold instructions/);
  });

  it('keeps pictures and files off when they were off', async () => {
    const off = await full({
      'models.json': [model({}, { capabilities: { vision: false, file_upload: true } })]
    });
    assert.equal(off.assistants[0].app.upload.imageUpload.enabled, false);
    const noFiles = await full({
      'models.json': [
        model(
          {},
          {
            capabilities: { file_upload: false, vision: true, code_interpreter: true },
            defaultFeatureIds: ['code_interpreter']
          }
        )
      ]
    });
    assert.equal(noFiles.assistants[0].app.upload, undefined);
    assert.equal(noFiles.find('Pictures in a question').outcome, 'changed');
    const hidden = { capabilities: { status_updates: false } };
    const shown = await full({ 'models.json': [model({}, hidden)] });
    assert.equal(shown.find('Progress messages').outcome, 'changed');
  });

  it('shows every tag in one line', async () => {
    const tags = Array.from({ length: 40 }, (_, n) => ({ name: `Label number ${n}` }));
    const { find } = await full({ 'models.json': [model({}, { tags })] });
    const line = find('Tags');
    assert.equal(line.count, 40);
    assert.match(line.preview, /^Label number 0, Label number 1, .*…$/);
    assert.equal(line.parts.at(-1).value, 'Label number 39');
  });

  it('shows how a second copy differs', async () => {
    const { find } = await full({
      'old.json': [model({}, {}, { system: 'Old text.' })],
      'new.json': [model({ updated_at: 9 })]
    });
    assert.equal(find('Model Helper, second copy: params › system').preview, 'Old text.');
  });
});

describe('capabilities of a base model in Open WebUI', () => {
  const switches = [
    'web_search',
    'image_generation',
    'code_interpreter',
    'file_upload',
    'vision',
    'citations',
    'file_context',
    'status_updates',
    'usage',
    'builtin_tools',
    'memory',
    'terminal'
  ];
  const read = async on => {
    const { report } = await full({
      'models.json': [
        model({}),
        model(
          { id: 'base-1', name: 'Base', base_model_id: null, params: {} },
          { capabilities: Object.fromEntries(switches.map(key => [key, on])) }
        )
      ]
    });
    return report.filter(({ parts, path }) =>
      JSON.stringify([parts, path]).includes('capabilities')
    );
  };

  it('are called switched off only when they are off', async () => {
    const on = await read(true);
    assert.ok(on.length > 0);
    for (const { what, why } of on) assert.doesNotMatch(why, /Switched off/, what);
    assert.match(on.map(({ what }) => what).join(), /File upload/);
    const off = await read(false);
    assert.ok(off.some(({ why }) => /Switched off/.test(why)));
    for (const { what, why } of off) assert.doesNotMatch(why, /could switch it on/, what);
  });
});
