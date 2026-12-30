// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** A custom GPT beside a plugin or a skill, in several files, or in a record of another form. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './support/switchoverTexts.js';
import { convert, linesOf } from './support/switchoverConvert.js';

const TEXT = 'You are a travel desk. Plan trips.';
const api = {
  openapi: '3.0.0',
  info: { title: 'Trips', version: '1' },
  servers: [{ url: 'https://trips.example.com' }],
  paths: { '/trips': { get: { operationId: 'getTrips', summary: 'Trips' } } }
};
const skill = name => `---\nname: ${name}\ndescription: Helps\n---\nDo the ${name} thing.\n`;
const appOf = result => {
  assert.equal(result.assistants.length, 1);
  return result.assistants[0].app;
};
const only = (result, what) => {
  const lines = linesOf(result, what);
  assert.equal(lines.length, 1, `one line for ${what}, got ${lines.length}`);
  return lines[0];
};
const refused = (contents, pattern) =>
  assert.rejects(convert(contents), error => {
    assert.equal(error.code, 'unknownFormat');
    assert.match(error.message, pattern);
    return true;
  });
const READ_AS = 'Read as one custom GPT';

test('a GPT beside a skill is the app, and the skill has a line', async () => {
  for (const [instructions, at] of [
    ['desk/gpt-instructions.md', 'desk/SKILL.md'],
    ['repo/desk/custom-gpt-prompt.md', 'repo/desk/SKILL.md'],
    ['gpt/instructions.md', 'skills/desk/SKILL.md'],
    ['docs/gpt-instructions.md', 'skill/SKILL.md'],
    ['desk/chatgpt/instructions.txt', 'desk/skill/SKILL.md']
  ]) {
    const result = await convert({
      [instructions]: TEXT,
      [at]: skill('helper'),
      [at.replace('SKILL.md', 'references/a.md')]: 'A reference.',
      'README.md': '# Desk'
    });
    assert.equal(appOf(result).system.en, TEXT, instructions);
    assert.equal(only(result, `Skill ${at}`).outcome, 'manual');
    assert.match(only(result, READ_AS).why, /also holds the skill \S+SKILL\.md\. That is no part/);
  }
});

test('a GPT beside a plugin is the app, and the plugin has a line', async () => {
  const plugin = (root, manifest = 'plugin.json') => ({
    [`${root}${manifest}`]: { name: 'kit', description: 'A kit' },
    [`${root}skills/one/SKILL.md`]: skill('one'),
    [`${root}skills/two/SKILL.md`]: skill('two'),
    [`${root}.mcp.json`]: { mcpServers: { a: { url: 'https://a.example.com' } } }
  });
  for (const parts of [
    plugin(''),
    plugin('kit/'),
    plugin('repo/', '.claude-plugin/plugin.json'),
    plugin('repo/plugins/kit/', '.codex-plugin/plugin.json')
  ]) {
    for (const folder of ['gpt/', 'repo/chatgpt/']) {
      const result = await convert({
        ...parts,
        [`${folder}instructions.md`]: TEXT,
        [`${folder}openapi.json`]: api
      });
      assert.equal(appOf(result).system.en, TEXT);
      assert.equal(result.assistants[0].integrations.length, 1);
      assert.match(only(result, READ_AS).why, /also holds the plugin kit, the skill /);
      assert.equal(linesOf(result, 'Plugin kit: ').length, 2);
      assert.equal(linesOf(result, 'Skill ').length, 2);
      assert.ok(!result.report.some(({ unknown }) => unknown));
    }
  }
});

test('a plugin stays the app when only a text to a model lies beside it', async () => {
  const result = await convert({
    'plugin.json': { name: 'kit' },
    'skills/one/SKILL.md': skill('one'),
    'prompts/system-prompt.md': TEXT
  });
  assert.equal(appOf(result).system.en, 'Do the one thing.\n');
  const line = only(result, 'Plugin or skill read as the GPT, which is an assumption');
  assert.match(line.why, /instructions of a GPT: prompts\/system-prompt\.md/);
  const alone = await convert({
    'plugin.json': { name: 'kit' },
    'skills/one/SKILL.md': skill('one')
  });
  assert.equal(linesOf(alone, 'Plugin or skill read as').length, 0);
});

test('a record without a display is a GPT', async () => {
  const own = {
    name: 'Trip Desk',
    description: 'Plans trips',
    instructions: TEXT,
    prompt_starters: ['Where?', 'When?'],
    tools: [{ type: 'browser' }]
  };
  for (const record of [
    { id: 'g-1', owner: 'kim@example.com', gizmo: own },
    { id: 'x', owner: { name: 'Kim' }, gizmo: own },
    [{ id: 'g-1', gizmo: own }],
    { gizmo: { id: 'g-1', ...own } },
    { id: 'g-1', ...own },
    { gizmo: { ...own, prompt_starters: undefined, conversation_starters: ['Where?', 'When?'] } }
  ]) {
    const result = await convert({ 'gpt.json': record });
    const app = appOf(result);
    assert.equal(app.name.en, 'Trip Desk');
    assert.equal(app.description.en, 'Plans trips');
    assert.equal(app.system.en, TEXT);
    assert.deepEqual(
      app.starterPrompts.map(({ message }) => message.en),
      ['Where?', 'When?']
    );
    assert.equal(linesOf(result, 'Web search').length, 1);
    assert.ok(!result.report.some(({ unknown }) => unknown), JSON.stringify(record));
    assert.doesNotMatch(JSON.stringify(result.report), /kim@example/);
  }
});

const config = {
  name: 'Trip Desk',
  description: 'Plans trips',
  instructions: TEXT,
  conversation_starters: ['Where?'],
  actions: []
};

test('a README is no rival of a configuration', async () => {
  for (const readme of [
    `# Trip Desk\n\n## Name\nTrip Desk\n\n## Description\nPlans trips\n\n## Instructions\nSee gpt.json.\n\n## Conversation starters\n- Where?\n`,
    '# Trip Desk\n\n## Instructions\nx\n\n## Actions\ny\n\n## Knowledge\nz\n'
  ]) {
    for (const name of ['gpt.json', 'desk/config.json']) {
      const result = await convert({ [name]: config, 'README.md': readme });
      assert.equal(appOf(result).system.en, TEXT);
      assert.equal(only(result, 'File README.md').outcome, 'lost');
    }
  }
});

test('of several texts the likely one is taken, and the others are named', async () => {
  for (const [best, ...others] of [
    ['a/instructions.md', 'b/system-prompt.md'],
    ['instructions.md', 'system_prompt.md', 'mega-prompt.md'],
    ['system-prompt.md', 'mega prompt.txt'],
    ['prompts/gpt-instructions.md', 'instructions.md'],
    ['instructions.md', 'old/instructions.md'],
    ['instructions-v3.md', 'instructions-v2.md', 'instructions-v1.md']
  ]) {
    const files = Object.fromEntries(others.map(name => [name, `Text of ${name}.`]));
    const result = await convert({ ...files, [best]: TEXT });
    assert.equal(appOf(result).system.en, TEXT, best);
    for (const name of others) {
      const line = only(result, `another version: ${name}`);
      assert.match(line.why, /its name and its text fit best\. That is an assumption/);
      assert.equal(line.parts.at(-1)?.value ?? line.preview, `Text of ${name}.`);
      assert.ok(only(result, READ_AS).why.includes(name));
    }
  }
});

test('texts that are as likely as each other, or parts of one, are refused with a way on', async () => {
  const way = /parts of one text, put them into one file/;
  await refused({ 'instructions-1.md': TEXT, 'instructions-2.md': 'More.' }, way);
  await refused({ 'part 1 instructions.md': TEXT, 'part 2 instructions.md': 'More.' }, way);
  await refused({ 'instructions-hr.md': TEXT, 'instructions-it.md': 'More.' }, /Each of these/);
  await refused({ 'hr/instructions.md': TEXT, 'it/instructions.md': 'More.' }, /several GPTs/);
  const form = name => `# Name\n${name}\n\n# Instructions\n${TEXT}\n`;
  await refused({ 'a.md': form('HR'), 'b.md': form('IT') }, /several GPTs/);
  await refused({ 'a.md': 'x', 'b.md': 'y' }, /you find in ChatGPT/);
});

test('one text in two files is no question', async () => {
  for (const names of [
    ['instructions.md', 'instructions.txt'],
    ['gpt/instructions.md', 'copy/system prompt.txt']
  ]) {
    const result = await convert({ [names[0]]: TEXT, [names[1]]: `${TEXT}\r\n` });
    assert.equal(appOf(result).system.en, TEXT);
    assert.equal(only(result, 'Instructions, second copy').outcome, 'info');
    assert.equal(linesOf(result, 'another version').length, 0);
  }
});

test('the text that a configuration names is the one', async () => {
  for (const key of [
    'instructions_file',
    'instructionsFile',
    'system_prompt_path',
    'instructions'
  ]) {
    for (const value of ['prompts/desk-prompt.md', './prompts/desk-prompt.md', 'desk-prompt.md']) {
      const result = await convert({
        'prompts/desk-prompt.md': TEXT,
        'prompts/instructions.md': 'Another text.',
        'config.json': { name: 'Trip Desk', description: 'Plans trips', [key]: value }
      });
      assert.equal(appOf(result).system.en, TEXT, `${key}: ${value}`);
      assert.equal(linesOf(result, 'another version: prompts/instructions.md').length, 1);
    }
  }
});

test('headings with a note to copy the text are read', async () => {
  const layouts = [
    title => `## ${title} (copy this)`,
    title => `${title} — copy this into ChatGPT:`,
    title => `=== ${title} (copy this) ===`,
    title => `**${title}** (copy and paste)`,
    title => title,
    title => `--- ${title} ---`,
    title => `${title}:`,
    title => `### 1. ${title} – kopieren`
  ];
  for (const layout of layouts) {
    const text = [
      'Everything for the editor.',
      '',
      layout('NAME'),
      'Trip Desk',
      '',
      layout('DESCRIPTION'),
      'Plans trips',
      '',
      layout('INSTRUCTIONS'),
      TEXT,
      '',
      layout('CONVERSATION STARTERS'),
      '- Where?'
    ].join('\n');
    const result = await convert({ 'desk.md': text });
    const app = appOf(result);
    assert.equal(app.name.en, 'Trip Desk', layout('NAME'));
    assert.equal(app.description.en, 'Plans trips');
    assert.equal(app.system.en.trim(), TEXT);
    assert.deepEqual(
      app.starterPrompts.map(({ message }) => message.en),
      ['Where?']
    );
  }
});
