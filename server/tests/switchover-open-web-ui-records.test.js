// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Notes, versions of prompts, skills that are off and base models in an export of Open WebUI. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './support/switchoverTexts.js';
import { convert, linesOf } from './support/switchoverConvert.js';

const model = ({ meta, params, ...more } = {}) => ({
  id: 'desk',
  base_model_id: 'm-1',
  name: 'Desk',
  params: { system: 'Be brief.', ...params },
  meta: { ...meta },
  access_grants: [],
  ...more
});

const content = md => ({ json: { type: 'doc' }, html: `<p>${md}</p>`, md });
const note = more => ({
  id: 'note-1',
  title: 'Q1/Q2 opening hours',
  data: { content: content('We open at nine.') },
  updated_at: 5,
  created_at: 1,
  ...more
});
const withNote = more =>
  model({
    meta: { knowledge: [{ id: 'note-1', name: 'Q1/Q2 opening hours', type: 'note', ...more }] }
  });
const textOfFile = ({ assistants }, index = 0) =>
  new TextDecoder().decode(assistants[0].project.files[index].bytes);
const all = result => JSON.stringify(result.report);

test('a note arrives as a file with its text, from the list of notes', async () => {
  const result = await convert({
    'models.json': [withNote()],
    'notes.json': [note(), note({ id: 'note-2', title: 'Shopping' })]
  });
  assert.equal(textOfFile(result), 'We open at nine.');
  assert.equal(result.assistants[0].project.files[0].name, 'Q1-Q2 opening hours.md');
  const [line] = linesOf(result, 'Note Q1/Q2 opening hours');
  assert.equal(line.outcome, 'changed');
  assert.match(line.why, /do not reach it/);
  assert.doesNotMatch(all(result), /Knowledge base|knowledge base/);
  const [other] = linesOf(result, 'Note Shopping');
  assert.equal(other.outcome, 'lost');
  assert.match(other.why, /No assistant in this export uses it/);
  assert.equal(result.totals.unknown, 0);
});

test('the note itself counts more than the copy in the assistant, and tells who could read it', async () => {
  const pages = [
    {
      id: 'main',
      title: 'Hours',
      content: content('We open at nine.'),
      revision: 0,
      generation: 0
    },
    { id: 'p2', title: 'Rest', content: content('Closed on Sunday.'), files: [{ id: 'f1' }] }
  ];
  const result = await convert({
    'models.json': [withNote({ data: { content: { md: 'We open at eight.' } } })],
    'note-1.json': note({
      user_id: 'u1',
      meta: null,
      access_grants: [{ principal_type: 'user', principal_id: '*', permission: 'read' }],
      data: {
        pages,
        content: {
          json: null,
          html: '',
          md: '## Hours\n\nWe open at nine.\n\n## Rest\n\nClosed on Sunday.'
        },
        search_text: 'x',
        pages_revision: 2
      }
    })
  });
  assert.match(textOfFile(result), /nine[^]*Sunday/);
  const old = result.report.find(({ preview }) => preview === 'We open at eight.');
  assert.equal(old.outcome, 'lost');
  assert.match(linesOf(result, 'Who could read Note')[0].why, /everyone who can sign in/);
  assert.equal(linesOf(result, 'attached files')[0].outcome, 'lost');
  assert.equal(result.totals.unknown, 0);
});

test('a downloaded note is found by its title, also beside the record', async () => {
  const title = { name: 'Opening hours' };
  const only = await convert({
    'models.json': [withNote(title)],
    'Opening hours.md': 'We open at ten.'
  });
  assert.equal(textOfFile(only), 'We open at ten.');
  const both = await convert({
    'models.json': [withNote(title)],
    'notes.json': [note({ title: 'Opening hours' })],
    'Opening hours.md': 'We open at ten.'
  });
  assert.equal(textOfFile(both), 'We open at nine.');
  const [copy] = linesOf(both, 'second copy');
  assert.equal(copy.outcome, 'lost');
  assert.match(copy.why, /Differs/);
});

test('a downloaded note is found by its title as a browser writes it', async () => {
  const title = 'Desk: who/when?';
  const text = 'We open at ten.';
  const entry = withNote({ name: title });
  const colleague = { ...entry, id: 'desk-2', name: 'Second desk' };
  const only = await convert({
    'models.json': [entry, colleague],
    'Desk_ who_when_.md': text
  });
  for (const { project } of only.assistants) {
    assert.equal(new TextDecoder().decode(project.files[0].bytes), text);
  }
  assert.doesNotMatch(all(only), /only names this note/);

  const record = note({ title, data: { content: content(text) } });
  for (const models of [[entry, colleague], [model()]]) {
    const both = await convert({
      'models.json': models,
      'notes.json': [record],
      'Desk_ who_when_.md': text
    });
    assert.equal(both.totals.unknown, 0);
    const lines = both.report.filter(({ file }) => file.endsWith('.md'));
    assert.ok(lines.length > 0);
    assert.ok(lines.every(({ what }) => what.startsWith(`Note ${title}`)));
  }
});

test('two notes of one title do not share a download', async () => {
  const entries = ['note-1', 'note-2'].map(id => ({ id, name: 'Hours', type: 'note' }));
  const result = await convert({
    'models.json': [model({ meta: { knowledge: entries } })],
    'Hours.md': 'Nine.',
    'Hours (1).md': 'Ten.'
  });
  assert.deepEqual([textOfFile(result, 0), textOfFile(result, 1)].sort(), ['Nine.', 'Ten.']);
});

test('a note that is only named gets advice that works for a note', async () => {
  const result = await convert({ 'models.json': [withNote()] });
  const [line] = linesOf(result, 'Note Q1/Q2');
  assert.equal(line.outcome, 'lost');
  assert.match(line.why, /under Notes/);
  assert.doesNotMatch(all(result), /ZIP|its folders/);
});

const prompt = more => ({
  id: 'p1',
  command: 'mail',
  name: 'Mail',
  content: 'Write a mail to {{person}} about {{the topic}}.',
  is_active: true,
  version_id: 'v2',
  user_id: 'u1',
  created_at: 1,
  updated_at: 3,
  access_grants: [],
  ...more
});
const version = (id, text, at) => ({
  id,
  prompt_id: 'p1',
  parent_id: null,
  snapshot: { name: 'Mail', command: 'mail', content: text },
  user_id: 'u1',
  commit_message: `Change ${id}`,
  created_at: at
});

test('a prompt with its history is one prompt', async () => {
  const history = [
    version('v2', prompt().content, 3),
    version('v1', 'Write a mail.', 2),
    version('v0', 'Mail!', 1)
  ];
  const result = await convert({
    'models.json': [model()],
    'prompts.json': [prompt()],
    'history.json': history
  });
  const lines = linesOf(result, 'Prompt /mail');
  assert.deepEqual(
    lines.map(({ what, outcome }) => [what, outcome]),
    [
      ['Prompt /mail (Mail): the current version in its history', 'info'],
      ['Prompt /mail (Mail): other versions', 'lost'],
      ['Prompt /mail (Mail)', 'manual']
    ]
  );
  assert.match(lines[1].why, /in this export: 2\./);
  assert.doesNotMatch(all(result), /second copy/);

  const alone = await convert({ 'models.json': [model()], 'history.json': history });
  assert.deepEqual(
    linesOf(alone, 'Prompt /mail').map(({ outcome }) => outcome),
    ['lost', 'manual']
  );
  assert.equal(alone.totals.unknown, 0);
});

test('the advice on a placeholder never says to change it to what it is', async () => {
  const result = await convert({ 'models.json': [model()], 'prompts.json': [prompt()] });
  assert.match(linesOf(result, 'Placeholder {{person}}')[0].why, /Keep it as it is/);
  assert.match(linesOf(result, 'Placeholder {{the topic}}')[0].why, /Change it to {{the_topic}}/);
});

test('a skill that was off is not offered for import on the assistant', async () => {
  const skill = (id, active) => ({
    id,
    name: id,
    description: 'A skill',
    content: '# Do it',
    is_active: active,
    updated_at: 1
  });
  const result = await convert({
    'models.json': [model({ meta: { skillIds: ['asleep', 'awake'] } })],
    'skills.json': [skill('asleep', false), skill('awake', true)]
  });
  const own = name =>
    linesOf(result, `Skill ${name}`).find(({ assistant }) => assistant === 'desk');
  assert.equal(own('asleep').outcome, 'info');
  assert.match(own('asleep').why, /switched off/);
  assert.equal(own('awake').outcome, 'manual');
});

test('the instructions of a base model are not said to reach the assistants built on it', async () => {
  const result = await convert({
    'models.json': [
      model(),
      model({ id: 'm-1', base_model_id: null, name: 'Big model', params: { system: 'Be kind.' } })
    ]
  });
  const [line] = linesOf(result, 'Not an assistant in Open WebUI');
  assert.match(line.why, /does not pass them on to the assistants built on it \(Desk\)/);
});

test('the switch for helpers is told in plain words', async () => {
  const run = async subagents => convert({ 'models.json': [model({ meta: { subagents } })] });
  const on = await run({ enabled: true });
  assert.equal(linesOf(on, 'Handing parts of a task')[0].outcome, 'lost');
  const off = await run({ enabled: false, model_ids: ['m-2'] });
  assert.deepEqual(
    ['Handing parts of a task', 'Helper m-2'].map(text => linesOf(off, text)[0].outcome),
    ['info', 'info']
  );
  assert.equal(on.totals.unknown + off.totals.unknown, 0);
});

test('a voice without a name is empty', async () => {
  const result = await convert({ 'models.json': [model({ meta: { tts: { voice: '' } } })] });
  assert.deepEqual(
    result.report.filter(({ path }) => path.startsWith('/0/meta/tts')).map(({ why }) => why),
    ['Empty in the export.']
  );
});

const filter = more => ({
  id: 'mask',
  name: 'Mask',
  type: 'filter',
  content: '',
  meta: { description: 'Hides names' },
  is_active: true,
  is_global: true,
  ...more
});

test('settings of a filter are shown unless they may be a password', async () => {
  const code = [
    'class Filter:',
    '    class Valves(BaseModel):',
    '        priority: int = 5',
    '        mode: str = Field(default="strict", description="How")',
    '        limit: int = Field(',
    '            default=20,',
    '            description="Most",',
    '        )',
    '        api_key: str = "hush-hush"',
    '        note: str = Field(default="", description="x")',
    ''
  ].join('\n');
  const result = await convert({
    'models.json': [model()],
    'functions.json': [
      filter({
        content: code,
        valves: { priority: 7, mode: 'soft', api_key: 'hush-hush', other: 'swordfish9' }
      })
    ]
  });
  const [line] = linesOf(result, 'Filter Mask (code), settings');
  assert.match(
    line.why,
    /: priority \(default: 5\), mode \(default: strict\), limit \(default: 20\), api_key, note, other\./
  );
  const text = all(result);
  assert.match(text, /"soft"/);
  assert.doesNotMatch(text, /hush-hush|swordfish9/);
});

test('two copies in one file are not said to be in different ones', async () => {
  const both = await convert({
    'models.json': [model({ updated_at: 2 }), model({ updated_at: 1, name: 'Old desk' })]
  });
  const [line] = linesOf(both, 'second copy: name');
  assert.match(line.why, /Differs from the other copy in this file, which is newer/);
  const alike = await convert({
    'a.json': [model({ updated_at: 1 })],
    'b.json': [model({ updated_at: 1, name: 'Old' })]
  });
  const [other] = linesOf(alike, 'second copy: name');
  assert.match(other.why, /Differs from a\.json, which is more complete or stands first/);
});

test('nothing speaks of a project where none was made', async () => {
  const knowledge = [{ id: 'k', name: 'Rules', type: 'collection', description: 'All rules' }];
  const result = await convert({ 'models.json': [model({ meta: { knowledge } })] });
  assert.equal(result.assistants[0].project, null);
  assert.match(linesOf(result, 'Description of Rules')[0].why, /If iHub now has a project/);
});

test('knowledge without the models says what to add', async () => {
  const base = { id: 'k', name: 'Rules', description: '', access_control: null, files: [] };
  await assert.rejects(
    convert({ 'knowledge.json': { items: [base], total: 1 } }),
    /knowledge\.json is a list of knowledge of Open WebUI\. It holds no assistant\. Add the export/
  );
});
