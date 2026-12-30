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

const HINTS = 'Settings not known';

test('a setup document that holds a setting is not one to remove', async () => {
  const layouts = {
    'actions-setup.md':
      '# Set up the GPT\n\nSuggested description:\n\nPlans trips by train.\n\nRecommended model: GPT-4o\n\nCategory: Travel\n',
    'publish-checklist.md':
      '# Custom GPT\n\n## Public description\n\n> Plans trips by train.\n\n## Model\n\nGPT-4o\n\n## Store category\n\nTravel\n',
    'docs/guide.md':
      'How to build the GPT\n\n1. Name: **Trip Desk**\n2. Description: **Plans trips**\n3. Model: **GPT-4o**\n4. Category: **Travel**\n',
    'docs/guia.md':
      '# Como criar o GPT\n\n1. Nome: **Mesa**\n2. Descrição curta: **Planeja viagens**\n3. Modelo recomendado: **GPT-4o**\n4. Categoria: **Viagens**\n',
    'anleitung.md':
      '# GPT einrichten\n\n**Kurze Beschreibung:** Plant Reisen\n\n**Empfohlenes Modell:** GPT-4o\n\n**Kategorie:** Reisen\n'
  };
  for (const [name, text] of Object.entries(layouts)) {
    const result = await convert({ 'instructions.md': TEXT, [name]: text });
    const { why } = only(result, `File ${name}`);
    assert.match(
      why,
      /for these settings: category in the store, (?:name, )?description, recommended model\./,
      name
    );
    assert.match(why, /Copy from it what is missing in the app\. Only then remove it/, name);
    const line = only(result, HINTS);
    assert.ok(line.why.includes(`${name} (`), name);
    assert.match(line.why, /description, recommended model, category in the store\)/, name);
    assert.match(line.what, /category in the store/);
  }
});

test('the publishing step of a setup document tells of the sharing', async () => {
  for (const step of [
    '5. Click **Save** → **Anyone with the link**',
    'Then choose Publish > Everyone.',
    'Speichern: Nur ich',
    '| Visibility | GPT Store |',
    'Salvar > Público'
  ]) {
    const result = await convert({
      'instructions.md': TEXT,
      'gpt-setup.md': `# Set up the GPT\n\n${step}\n`
    });
    assert.match(only(result, 'Sharing').why, /stand in gpt-setup\.md/, step);
  }
  const other = await convert({
    'instructions.md': TEXT,
    'gpt-setup.md': '# Set up the GPT\n\nSave the key for everyone in the team.\n'
  });
  assert.match(only(other, 'Sharing').why, /does not say who/);
});

test('what lies among the knowledge or is named by the instructions is knowledge', async () => {
  const document =
    '# Building a GPT\n\n## Instructions\nWrite them.\n\n## Model\nGPT-4o\n\n## Capabilities\n- Web search: on\n\nAdd the block to the end of the instructions.\n';
  for (const [name, more] of [
    ['knowledge/gpt-setup.md', ''],
    ['gpt knowledge/guide.md', ''],
    ['gpt-setup.md', ' Read gpt-setup.md first.'],
    ['docs/GPT Setup Guide.md', ' Follow the GPT Setup Guide.']
  ]) {
    const result = await convert({ 'instructions.md': TEXT + more, [name]: document });
    assert.equal(only(result, `File ${name}`).outcome, 'moved', name);
    assert.equal(linesOf(result, 'Addition to').length, 0, name);
    assert.doesNotMatch(only(result, HINTS).what, /knowledge files/);
  }
});

test('a privacy policy and notes on the work are not called knowledge', async () => {
  for (const name of [
    'privacy-policy.md',
    'docs/Privacy Policy.txt',
    'Datenschutzerklärung.md',
    'privacy_notice.html'
  ]) {
    const result = await convert({
      'instructions.md': TEXT,
      'openapi.json': api,
      [name]: 'We keep no data.'
    });
    assert.match(only(result, `File ${name}`).why, /privacy policy of the action/, name);
    const { what } = only(result, HINTS);
    assert.doesNotMatch(what, /privacy policy/);
    assert.match(what, /knowledge files/);
  }
  for (const name of ['milestones.md', 'docs/gpt comparison.md', 'STATUS.md']) {
    const result = await convert({
      'instructions.md': TEXT,
      [name]: 'The GPT prompt is better now.'
    });
    assert.match(only(result, `File ${name}`).why, /a note on the work on the GPT/, name);
  }
  const plain = await convert({
    'instructions.md': TEXT,
    'comparison.md': 'Hotels: A is cheaper.'
  });
  assert.equal(only(plain, 'File comparison.md').outcome, 'moved');
});

test('a report on the work is no description', async () => {
  const report = `# Project summary\n\n${'We completed the milestones of the travel desk. '.repeat(8)}\n\n## Next steps\n\n- More\n`;
  for (const name of ['summary.md', 'SUMMARY.txt', 'description.md']) {
    const result = await convert({ 'instructions.md': TEXT, [name]: report });
    assert.match(only(result, HINTS).what, /description/, name);
    assert.equal(linesOf(result, `File ${name}`).length, 1);
  }
  const short = await convert({ 'instructions.md': TEXT, 'summary.md': 'Plans trips.' });
  assert.equal(appOf(short).description.en, 'Plans trips.');
});

test('tools that are objects are capabilities, and an unknown one is named', async () => {
  const read = tools =>
    convert({ 'instructions.md': TEXT, 'config.json': { name: 'Trips', description: 'x', tools } });
  for (const tools of [
    [{ type: 'browser' }],
    [{ name: 'web_search', enabled: true }],
    ['browser'],
    [{ type: 'web_browsing' }]
  ]) {
    const result = await read(tools);
    assert.equal(appOf(result).websearch?.enabled, true, JSON.stringify(tools));
    assert.doesNotMatch(JSON.stringify(result.report), /says that there are none/);
  }
  const off = await read([{ type: 'browser', enabled: false }]);
  assert.notEqual(appOf(off).websearch?.enabled, true);
  const unknown = await read([{ type: 'teleport' }]);
  const line = only(unknown, 'Capabilities');
  assert.match(line.why, /cannot tell which capability/);
  assert.match(line.preview, /teleport/);
  const none = await read([]);
  assert.ok(!none.report.some(({ unknown: is }) => is));
});

test('starters and people of a configuration have one line that is true', async () => {
  const starters = [
    { id: 1, title: 'Rome', text: 'Where to eat in Rome?' },
    { id: 2, title: 'Oslo', text: 'Where to sleep in Oslo?' }
  ];
  const result = await convert({
    'instructions.md': TEXT,
    'config.json': {
      name: 'Trips',
      description: 'Plans trips',
      conversation_starters: starters,
      shared_with: ['Sales', 'Support'],
      owner: 'Kim'
    },
    'conversation starters.md': '- Where to eat in Rome?\n- Where to sleep in Oslo?'
  });
  const app = appOf(result);
  assert.deepEqual(
    app.starterPrompts.map(({ title, message }) => [title.en, message.en]),
    [
      ['Rome', 'Where to eat in Rome?'],
      ['Oslo', 'Where to sleep in Oslo?']
    ]
  );
  assert.ok(!result.report.some(({ unknown }) => unknown));
  assert.doesNotMatch(only(result, HINTS).why, /does not know/);
  assert.equal(only(result, 'Conversation starter, second copy').outcome, 'info');
  assert.doesNotMatch(JSON.stringify(result.report), /does not say who could use/);
  assert.ok(
    linesOf(result, 'Sharing').some(({ preview, parts }) =>
      /Sales/.test(JSON.stringify([preview, parts]))
    )
  );
  assert.equal(only(result, 'Author').outcome, 'lost');
});

test('the name of a missing file is whole', async () => {
  const upload = { 'knowledge/Trip Documentation.pdf': 'x', 'knowledge/b.txt': 'x' };
  for (const [text, missing] of [
    ['See "A Documentation.pdf".', 'A Documentation.pdf'],
    ['- A Documentation.pdf: all trips', 'A Documentation.pdf'],
    ['Use the A Documentation.pdf for trips.', 'A Documentation.pdf'],
    ['Read [Hotels.pdf](files/x).', 'Hotels.pdf'],
    ['Read Hotels.pdf first.', 'Hotels.pdf'],
    ['Read the hotels.pdf first.', 'hotels.pdf']
  ]) {
    const result = await convert({ 'instructions.md': `${TEXT}\n${text}`, ...upload });
    const said = [
      ...linesOf(result, 'Files the instructions name'),
      ...linesOf(result, 'Files that may be')
    ];
    assert.equal(said.length, 1, text);
    assert.match(said[0].why, new RegExp(`: ${missing}\\.`), text);
  }
  const there = await convert({
    'instructions.md': `${TEXT}\nRead Trip Documentation.pdf and "Trip Documentation.pdf".`,
    ...upload
  });
  assert.equal(linesOf(there, 'Files the instructions name').length, 0);
});

test('documents that the instructions list without an ending are named', async () => {
  for (const intro of [
    '## Knowledge files',
    'Use these attached documents:',
    '**Wissensdateien**'
  ]) {
    const result = await convert({
      'instructions.md': `${TEXT}\n\n${intro}\n\n- **Price List 2024** – all hotels\n- Train Guide (PDF)\n- Hotels\n- Use them for each answer.\n`,
      'knowledge/hotels.txt': 'x'
    });
    const { why } = only(result, 'Files the instructions name');
    assert.match(why, /under this name: Price List 2024, Train Guide\./, intro);
  }
});

test('an action without a usable API description has a line on its sign-in', async () => {
  for (const more of [
    { 'config.json': { name: 'Trips', description: 'x', actions: ['trips'] } },
    { 'openapi.json': '{"openapi":"3.0.0","paths":{"/a":' },
    {
      'actions-setup.md':
        '# GPT\n\n## Actions\n\nImport the schema.\n\n**Authentication**: API key\n'
    }
  ]) {
    const result = await convert({ 'instructions.md': TEXT, ...more });
    const { why } = only(result, 'Sign-in of the action');
    assert.match(why, /privacy policy it had\. No export holds its key/);
  }
  const none = await convert({ 'instructions.md': TEXT });
  assert.equal(linesOf(none, 'Sign-in of the action').length, 0);
});

test('notes for the builder are no starters, and one at the start of the instructions has a line', async () => {
  for (const notes of [
    '## Notes for the builder',
    '**Setup notes:**',
    'Notes:',
    'Hinweise zum Einrichten:'
  ]) {
    const result = await convert({
      'instructions.md': `> Copy this into the Instructions field of the GPT.\n\n${TEXT}`,
      'conversation starters.md': `- Where?\n- When?\n\n${notes}\n\n- Use four of them.\n- Test each.\n`
    });
    const app = appOf(result);
    assert.deepEqual(
      app.starterPrompts.map(({ message }) => message.en),
      ['Where?', 'When?'],
      notes
    );
    assert.equal(only(result, 'Text around the entries').parts.length, 3);
    assert.equal(only(result, 'Note at the start of the instructions').outcome, 'manual');
  }
  const plain = await convert({ 'instructions.md': TEXT });
  assert.equal(linesOf(plain, 'Note at the start').length, 0);
});

test('a second copy of a knowledge file is uploaded once', async () => {
  const result = await convert({
    'instructions.md': TEXT,
    'knowledge/hotels.txt': 'Hotels',
    'export/hotels.txt': 'Hotels',
    'export/trains.txt': 'Trains'
  });
  assert.equal(result.assistants[0].project.files.length, 2);
  const twins = result.report.filter(({ why }) => /^The same file as/.test(why));
  assert.equal(twins.length, 1);
  assert.equal(twins[0].outcome, 'info');
});

test('a document that tells how a server signs in is named', async () => {
  const plugin = {
    'plugin.json': { name: 'kit' },
    'skills/one/SKILL.md': skill('one'),
    'mcp.json': { mcpServers: { rail: { url: 'https://rail.example.com/mcp' } } }
  };
  for (const text of [
    '# Rail\n\nAuthentication: API key',
    'Connect https://rail.example.com/mcp\n\n## Sign-in\n\nOAuth'
  ]) {
    const result = await convert({ ...plugin, 'CONNECTORS.md': text });
    assert.match(only(result, 'Sign-in of MCP server rail in a document').why, /CONNECTORS\.md/);
  }
  const other = await convert({ ...plugin, 'NOTES.md': 'Authentication: none' });
  assert.equal(linesOf(other, 'in a document').length, 0);
});

test('a sentence about the repository is no description', async () => {
  for (const text of [
    'This is the repository of the Trip Desk GPT.',
    'A repo with the files of Trip Desk.',
    'Source files and documents of Trip Desk, our GPT.'
  ]) {
    const result = await convert({
      'instructions.md': TEXT,
      'README.md': `# Trip Desk\n\n${text}\n`
    });
    assert.doesNotMatch(only(result, HINTS).why, /first sentence/, text);
  }
});
