// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Folders people keep a custom GPT in: which file is what, and where a setting may stand. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './support/switchoverTexts.js';
import { convert, linesOf } from './support/switchoverConvert.js';

const TEXT = 'You are a travel desk. Plan trips.';
const api = (...paths) => ({
  openapi: '3.0.0',
  info: { title: 'Trips', version: '1' },
  servers: [{ url: 'https://trips.example.com' }],
  paths: Object.fromEntries(
    paths.map(path => [path, { get: { operationId: `get${path.slice(1)}`, summary: path } }])
  )
});
const starters = ({ starterPrompts }) => (starterPrompts ?? []).map(({ message }) => message.en);
const skill = '---\nname: helper\ndescription: Helps\n---\nDo the helper thing.\n';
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

test('the instructions of a GPT count, not a skill beside them', async () => {
  const result = await convert({
    'gpt/instructions.md': TEXT,
    'gpt/openapi.yaml': JSON.stringify(api('/trips')),
    'gpt/README.md': '# Setup',
    'skill/SKILL.md': skill,
    'README.md': '# Travel desk\n\nTwo ways to use it.'
  });
  const app = appOf(result);
  assert.equal(app.system.en, TEXT);
  assert.equal(app.name.en, 'Travel desk');
  assert.equal(result.assistants[0].integrations.length, 1);
  assert.match(only(result, 'Skill skill/SKILL.md').why, /Admin → Skills/);
  assert.doesNotMatch(
    JSON.stringify(result.report),
    /No GPT in this upload names|OpenAI's migration does not put/
  );
});

test('a folder that holds only a skill says that a GPT is an assumption', async () => {
  const result = await convert({ 'helper/SKILL.md': skill, 'notes/a.txt': 'Mine' });
  assert.equal(appOf(result).system.en.trim(), 'Do the helper thing.');
  assert.match(only(result, 'Skill read as a custom GPT').why, /Admin → Skills/);
  assert.match(only(result, 'File notes/a.txt').why, /outside the folder of the skill/);
  assert.doesNotMatch(
    JSON.stringify(result.report),
    /No GPT in this upload|OpenAI's migration does/
  );
  const plugin = await convert({ 'plugin.json': { name: 'p' }, 'skills/h/SKILL.md': skill });
  assert.equal(linesOf(plugin, 'Skill read as').length, 0);
});

test('two texts that may be the instructions are no reason to take a skill', () =>
  refused(
    { 'a/instructions.md': TEXT, 'b/instructions.md': `${TEXT}!`, 'skill/SKILL.md': skill },
    /several GPTs/
  ));

test('a damaged API description shows its text, its error and its operations', async () => {
  const text = `{
  "openapi": "3.0.0",
  "paths": {
    "/trips": {
      "get": { "operationId": "listTrips" },
      "post": { "operationId": "addTrip" "summary": "Add" }
    }
  },
  "x-api-key": "hush-hush-1"
}`;
  const result = await convert({ 'instructions.md': TEXT, 'api.json': text });
  const line = only(result, 'File api.json');
  assert.match(line.why, /first error is in line 6/);
  assert.match(line.why, /GET \/trips \(listTrips\), POST \/trips \(addTrip\)/);
  assert.match(line.preview, /addTrip/);
  assert.doesNotMatch(JSON.stringify(result.report), /hush-hush-1/);
  const oneLine = await convert({
    'instructions.md': TEXT,
    'api.json': `${JSON.stringify({ openapi: '3.0.0', 'x-api-key': 'hush-hush-1', info: { description: 'Long. '.repeat(90) } })},`
  });
  assert.doesNotMatch(JSON.stringify(oneLine.report), /hush-hush-1/);
  const empty = await convert({
    'instructions.md': TEXT,
    'api.yaml': 'openapi: 3.0.0\ninfo: {}\n'
  });
  assert.match(only(empty, 'File api.yaml').why, /has no paths/);
});

test('a full and a short version of the instructions are one GPT', async () => {
  const long = `${TEXT} ${'More rules. '.repeat(800)}`;
  const result = await convert({
    'gpt/instructions-full.md': long,
    'gpt/instructions-short.md': TEXT,
    'gpt/prompt-library.md': '# Prompts\n\n- Plan a trip',
    'gpt/hotels.pdf': 'x'
  });
  assert.equal(appOf(result).system.en, TEXT);
  const line = only(result, 'Instructions, another version: gpt/instructions-full.md');
  assert.match(line.why, /8,000 characters/);
  assert.match(line.parts[0].value, /More rules/);
  assert.equal(linesOf(result, 'File gpt/prompt-library.md').length, 1);
  await refused({ 'instructions-hr.md': TEXT, 'instructions-it.md': `${TEXT}!` }, /Each of these/);
});

test('of several API descriptions the whole one counts, or the one a configuration names', async () => {
  const parts = {
    'instructions.md': TEXT,
    'schemas/all.json': api('/trips', '/hotels'),
    'schemas/hotels.json': api('/hotels')
  };
  const whole = await convert(parts);
  assert.match(only(whole, 'File schemas/hotels.json').why, /A part of schemas\/all\.json/);
  const named = await convert({
    ...parts,
    'config.json': { name: 'Trips', actions: [{ name: 'H', schemaFile: './schemas/hotels.json' }] }
  });
  assert.match(only(named, 'File schemas/all.json').why, /names schemas\/hotels\.json/);
});

test('a description beside the instructions is the description', async () => {
  const result = await convert({ 'trips.md': TEXT, 'trips-description.md': 'Plans your trips.' });
  const app = appOf(result);
  assert.equal(app.system.en, TEXT);
  assert.equal(app.description.en, 'Plans your trips.');
});

test('a description file with headings gives the name and the section', async () => {
  const file = '# Display name\nTrips\n\n# Short description\nPlans trips.\n\n# Tags\ntravel\n';
  const result = await convert({ 'instructions.md': TEXT, 'description.md': file });
  const app = appOf(result);
  assert.equal(app.name.en, 'Trips');
  assert.equal(app.description.en, 'Plans trips.');
  assert.equal(linesOf(result, 'Name "Trips" is').length, 0);
  const lines = await convert({
    'instructions.md': TEXT,
    'description.md': '**Display name:** Trips\n**Short description:** Plans trips.\n'
  });
  assert.equal(appOf(lines).description.en, 'Plans trips.');
});

test('one document in a folder holds the whole GPT under its headings', async () => {
  const document = `# Reisen

## 1. Name
Trips

## 2. Beschreibung
Plant Reisen.

## 3. Anweisungen
${TEXT}

## 4. Beispielfragen
- Wohin?
`;
  const result = await convert({ 'docs/setup.md': document, 'api/openapi.json': api('/trips') });
  const app = appOf(result);
  assert.equal(app.name.en, 'Trips');
  assert.equal(app.system.en.trim(), TEXT);
  assert.deepEqual(starters(app), ['Wohin?']);
  await refused(
    { 'docs/setup.md': `## Instructions\n${TEXT}\n`, 'openapi.json': api('/trips') },
    /docs\/setup\.md has a heading for the instructions/
  );
});

test('files that tell of a setting are named where it is missing', async () => {
  const readme = `# Travel desk

## Beispielfragen
- Wohin?

| Setting | Value |
|---|---|
| Web search | on |

## Publish
Share the GPT with the team. Auth type: API key.
`;
  const result = await convert({
    'instructions.md': TEXT,
    'README.md': readme,
    'openapi.json': api('/trips')
  });
  assert.match(
    only(result, 'Settings not known').why,
    /README\.md \([^)]*conversation starters, capabilities/
  );
  assert.match(only(result, 'File README.md').why, /conversation starters, capabilities/);
  assert.match(only(result, 'Sharing').why, /stand in README\.md/);
  assert.match(only(result, 'Sign-in of Trips').why, /signing in stand in README\.md/);
  const silent = await convert({
    'instructions.md': TEXT,
    'hotels.md': 'We share a model of rooms.',
    'openapi.json': api('/trips')
  });
  assert.match(only(silent, 'Sharing').why, /does not say who/);
  assert.match(only(silent, 'Sign-in of Trips').why, /found nothing/);
  assert.doesNotMatch(only(silent, 'Settings not known').why, /hotels\.md/);
});

test('starters lose headings, rules, labels and quotation marks', async () => {
  const result = await convert({
    'instructions.md': `\`\`\`\n${TEXT}\n\`\`\`\n`,
    'conversation-starters.md':
      '# Conversation starters\n\n## Hotels\n**Prompt 1:** "Find a hotel"\n\n---\n\n2. «Où aller ?»\n> Question 3: Rain?\nStarter-Kit for Rome\n'
  });
  assert.deepEqual(starters(appOf(result)), ['Find a hotel', 'Où aller ?', 'Rain?']);
  assert.deepEqual(
    only(result, 'Text around the entries').parts.map(({ value }) => value),
    ['Hotels', 'Starter-Kit for Rome']
  );
  assert.equal(appOf(result).system.en, TEXT);
});

test('a configuration in camel case, with a store entry and actions', async () => {
  const result = await convert({
    'src/instructions.md': TEXT,
    'src/config.json': {
      name: 'Trips',
      capabilities: { webSearch: true, codeInterpreter: false },
      store: { category: 'travel', tags: ['a', 'b'] },
      actions: [
        {
          name: 'Trips',
          privacyPolicyUrl: 'https://trips.example.com/privacy',
          authentication: { type: 'bearer', token: 'hush-hush-2' }
        }
      ]
    },
    'src/openapi.json': api('/trips')
  });
  assert.equal(linesOf(result, 'cannot tell').length, 0);
  assert.equal(only(result, 'Entry in the GPT store').parts.length, 3);
  assert.equal(only(result, 'Privacy policy of the action').outcome, 'manual');
  assert.ok(!result.report.some(({ unknown }) => unknown));
  assert.equal(result.assistants[0].integrations[0].auth?.type ?? 'bearer', 'bearer');
  assert.doesNotMatch(JSON.stringify(result.report), /hush-hush-2|found nothing in the files/);
});

test('a technical folder is no name', async () => {
  const result = await convert({
    'travel-desk/src/instructions.md': TEXT,
    'travel-desk/a.pdf': 'x'
  });
  assert.equal(appOf(result).name.en, 'travel-desk');
  const none = await convert({ 'chatgpt/instructions.md': TEXT });
  assert.equal(appOf(none).name.en, 'Imported GPT');
});

test('open placeholders and files under another name are pointed out', async () => {
  const result = await convert({
    'instructions.md': `${TEXT} Greet people of [COMPANY NAME] and {{team}} by [YOUR_ORG]. Answer as [P1-P4] or [SOURCE]. See [here](x). Read price-list.pdf and hotels.pdf.`,
    'README.md': '# Desk\n\nReplace [COMPANY NAME] with your own.',
    'hotels.pdf': 'x',
    'prices.pdf': 'y'
  });
  assert.match(
    only(result, 'Open placeholders').why,
    /fill in: \{\{team\}\}, \[YOUR_ORG\], \[COMPANY NAME\]\./
  );
  assert.match(
    only(result, 'Files the instructions name').why,
    /under this name: price-list\.pdf\./
  );
});

test('a long damaged API description shows none of its presets, in any piece', async () => {
  const parameters = Array.from({ length: 200 }, (_, index) => ({
    name: `password`,
    description: `Number ${index}`,
    schema: { default: 'sesame' }
  }));
  const document = {
    openapi: '3.0.0',
    paths: { '/a/{id}': { get: { operationId: 'a', parameters } } }
  };
  for (const text of [JSON.stringify(document), JSON.stringify(document, null, 2)]) {
    const result = await convert({ 'instructions.md': TEXT, 'api.json': text.slice(0, -2) });
    const line = only(result, 'File api.json');
    assert.ok(line.parts.length > 3);
    assert.doesNotMatch(JSON.stringify(result.report), /sesame/);
    assert.match(line.why, /GET \/a\/\{id\} \(a\)/);
  }
});

test('a file the model writes or a person brings is not missing', async () => {
  const result = await convert({
    'instructions.md': `${TEXT}
Save the plan as trip-plan.md. Write a summary to summary.docx.
Use the budget.xlsx the user uploads. Read <name>.draft.json. See knowledge/hotels.pdf, then rates.csv.`,
    'knowledge/hotels.pdf': 'x'
  });
  assert.match(only(result, 'Files the instructions name').why, /under this name: rates\.csv\./);
});

test('a word in a sentence is no hint, and a document of the knowledge is no source', async () => {
  const result = await convert({
    'instructions.md': TEXT,
    'openapi.json': api('/trips'),
    'README.md': `# Travel desk

- Uses the Model Context Protocol and a memory model
- Shares many capabilities with a canvas
- npm publish puts the package into the registry
`,
    'models.md':
      '# Models\n\n## Recommended model\nGPT-4o\n\n## Sharing\nPublic link\n\n## API key\nx\n'
  });
  assert.doesNotMatch(only(result, 'Settings not known').why, /stand in/);
  assert.match(only(result, 'Sharing').why, /does not say who/);
  assert.match(only(result, 'Sign-in of Trips').why, /found nothing/);
});

test('headings and labels in other languages point to the README', async () => {
  const readme = `# Mesa

Ajuda a planear viagens curtas e longas.

1. **Nome**: Mesa de viagens

## Recursos e modelo
Pesquisa na web, GPT-4o

Ask things like:
- Onde?

## 发布
公开
`;
  const result = await convert({ 'x/instructions.md': TEXT, 'x/README.md': readme });
  assert.match(
    only(result, 'Settings not known').why,
    /README\.md \(name, conversation starters, recommended model, capabilities\)/
  );
  assert.match(only(result, 'Settings not known').why, /first sentence in x\/README\.md may be/);
  assert.match(only(result, 'Sharing').why, /stand in x\/README\.md/);
});

test('the sign-in and the sharing can stand in the file with the instructions', async () => {
  const result = await convert({
    'instructions.md': `# Name\nTrips\n\n# Instructions\n${TEXT}\n\n# Authentication\nCustom header\n\n# Publication steps\nAnyone with the link\n`,
    'openapi.json': api('/trips')
  });
  assert.equal(only(result, 'Sign-in of Trips, as instructions.md').outcome, 'manual');
  assert.doesNotMatch(JSON.stringify(result.report), /found nothing/);
  assert.match(only(result, 'Sharing').why, /stand in instructions\.md/);
});

test('a configuration with the files, the actions and their sign-in is read, not moved', async () => {
  const result = await convert({
    'instructions.md': TEXT,
    'trips.json': {
      name: 'Trips',
      description: 'Plans trips',
      knowledge_files: ['a.pdf'],
      actions: ['openapi.json'],
      action_authentication: 'none'
    },
    'openapi.json': api('/trips')
  });
  const app = appOf(result);
  assert.equal(app.name.en, 'Trips');
  assert.equal(app.description.en, 'Plans trips');
  assert.equal(linesOf(result, 'File trips.json').length, 0);
  assert.equal(linesOf(result, 'is an assumption').length, 1);
  assert.match(only(result, 'Knowledge files the text names').why, /Compare them/);
  assert.match(only(result, 'Sign-in of Trips, as trips.json').why, /compares it/);
  assert.ok(!result.report.some(({ unknown }) => unknown));
});

test('starters and additions among the knowledge stay files, and say what they are', async () => {
  const result = await convert({
    'instructions.md': TEXT,
    'knowledge-files/conversation-starters.md': '## Trips\n- Where?',
    'knowledge-files/extra.md':
      'Add the following block to the bottom of instructions.md:\n\nBe kind.'
  });
  assert.deepEqual(starters(appOf(result)), ['Where?']);
  assert.match(
    only(result, 'File knowledge-files/conversation-starters.md').why,
    /Its list also became the conversation starters/
  );
  assert.equal(
    only(result, 'Addition to the instructions: knowledge-files/extra.md').outcome,
    'manual'
  );
});

test('the version to paste is taken, by its name or by a note', async () => {
  const byName = await convert({
    'a/instructions-to-paste.md': TEXT,
    'a/instructions-full.md': `${TEXT} More.`
  });
  assert.equal(appOf(byName).system.en, TEXT);
  assert.match(only(byName, 'another version: a/instructions-full.md').why, /an assumption/);
  const byNote = await convert({
    'short/instructions.md': TEXT,
    'full/instructions.md': `${TEXT} More.`,
    'DEPLOY.md': '1. Paste the text of `short/instructions.md` into the GPT.'
  });
  assert.equal(appOf(byNote).system.en, TEXT);
  await refused({ 'a/instructions.md': TEXT, 'b/instructions.md': `${TEXT}!` }, /several GPTs/);
});

test('a title that names the document is no name of the GPT', async () => {
  const form = title =>
    `# ${title}\n\n## Instructions\n${TEXT}\n\n## Conversation starters\n- Where?\n`;
  const result = await convert({ 'travel-desk/gpt.md': form('GPT configuration') });
  assert.equal(appOf(result).name.en, 'travel-desk');
  assert.equal(only(result, 'First heading of').outcome, 'info');
  const named = await convert({ 'gpt.md': form('Trips') });
  assert.equal(appOf(named).name.en, 'Trips');
  assert.equal(named.report.filter(({ what }) => /^Name\b/.test(what)).length, 1);
});

test('the title of a description is no part of it', async () => {
  const result = await convert({
    'instructions.md': TEXT,
    'description.md': '# What it does\n\nPlans your trips.\n'
  });
  assert.equal(appOf(result).description.en, 'Plans your trips.');
  assert.equal(only(result, 'Title of the file with the description').outcome, 'lost');
});

test('a document that tells how to set up the GPT is called one', async () => {
  const result = await convert({
    'instructions.md': TEXT,
    'actions-setup.md': 'Paste the schema. Authentication: none.',
    'no-auth-actions.md': 'The OpenAPI files need no key.',
    'knowledge-files.md': 'Upload these knowledge files: hotels.',
    'release-notes.md': 'The GPT can plan more trips now.',
    'action-items.md': 'Call the hotel on Monday.'
  });
  for (const name of ['actions-setup', 'no-auth-actions', 'knowledge-files', 'release-notes']) {
    assert.match(only(result, `File ${name}.md`).why, /tell how to set up or publish a GPT/);
  }
  assert.ok(!only(result, 'File action-items.md').why);
});

/** The text a file is read with as knowledge: the line about it and the starters of the app. */
const withStarters = async (name, text, more) => {
  const result = await convert({ 'desk/instructions.md': TEXT, [name]: text, ...more });
  return {
    result,
    texts: starters(appOf(result)),
    why: only(result, `File ${name}`).why,
    files: appOf(result) && result.assistants[0].project.files.map(file => file.name)
  };
};

test('a document called like the starters gives them, and stays a file', async () => {
  const name = 'desk/Desk_Conversation_Starters.md';
  const { result, texts, why, files } = await withStarters(
    name,
    `# Conversation starters

## Before the trip
1. **Plan a trip**
   "Plan three days in Rome."
2. **Pack**: "What do I pack for \*June\*?"

## On the way
3. **Rain**
   - "It rains. What now?"
   - Use it for the weather
`
  );
  assert.deepEqual(texts, [
    'Plan three days in Rome.',
    'What do I pack for *June*?',
    'It rains. What now?'
  ]);
  assert.equal(appOf(result).starterPrompts[0].title.en, 'Plan a trip');
  assert.match(why, /Its list also became the conversation starters/);
  assert.deepEqual(files, ['Desk_Conversation_Starters.md']);
  const line = only(result, `Conversation starters from ${name}`);
  assert.equal(line.outcome, 'changed');
  assert.match(line.why, /now starters of the app: 3\./);
  assert.doesNotMatch(only(result, 'Settings not known').what, /starters/);

  const plain = await withStarters(
    'desk/conversation starters v2.md',
    '- **Rome**: Where to eat?\n- **Oslo**: Where to sleep?'
  );
  assert.deepEqual(plain.texts, ['Where to eat?', 'Where to sleep?']);
});

test('starters that are not clear, or stand in two files, are only named', async () => {
  const name = 'desk/Desk_Conversation_Starters.md';
  for (const text of [
    'Ask the desk about trips.',
    '- Where?\n  - In spring\n- When to go?',
    '- "Where to go?"\n- For groups',
    `${'- Where to go?\n'.repeat(60)}`
  ]) {
    const { texts, why, result } = await withStarters(name, text);
    assert.deepEqual(texts, [], text);
    assert.match(why, /holds conversation starters\. It moved as knowledge only/);
    assert.match(only(result, 'Settings not known').what, /starters/);
  }
  const two = await withStarters(name, '- Where to go?', {
    'desk/Other_Conversation_Starters.md': '- When to go?'
  });
  assert.deepEqual(two.texts, []);
  assert.match(two.why, /moved as knowledge only/);
  const known = await withStarters(name, '- Where to go?', { 'desk/starters.md': '- When to go?' });
  assert.deepEqual(known.texts, ['When to go?']);
  assert.match(known.why, /moved as knowledge only/);
});

test('a version of the instructions that a list names as knowledge moves as knowledge', async () => {
  const files = {
    'desk/instructions-short.md': TEXT,
    'desk/instructions-full.md': `${TEXT} More.${' Long.'.repeat(1500)}`
  };
  for (const list of [
    '## Knowledge files\n- instructions-full.md\n- hotels.pdf',
    'Upload these files as knowledge:\n\n- `instructions-full.md`',
    '| File | Use |\n|---|---|\n| instructions-full.md | Knowledge |'
  ]) {
    const result = await convert({ ...files, 'desk/README.md': `# Desk\n\n${list}\n` });
    const line = only(result, 'File desk/instructions-full.md');
    assert.match(line.why, /README\.md names it among the knowledge files/, list);
    assert.equal(linesOf(result, 'another version').length, 0);
    assert.equal(appOf(result).system.en, TEXT);
    assert.equal(result.assistants[0].project.files[0].name, 'instructions-full.md');
  }
  const not = await convert({
    ...files,
    'desk/README.md': '# Desk\n\n## Knowledge\nDo not upload instructions-full.md.\n'
  });
  assert.equal(linesOf(not, 'another version').length, 1);
});

test('a text for the end of the instructions is not called one to remove', async () => {
  const result = await convert({
    'instructions.md': TEXT,
    'gpt-setup-addition.md':
      'Add the following block to the bottom of the GPT instructions:\n\nBe kind.'
  });
  const { why } = only(result, 'File gpt-setup-addition.md');
  assert.match(why, /holds a text for the start or the end of the instructions/);
  assert.doesNotMatch(why, /tell how to set up/);
});

/** Which hints a README gives: the lines about the settings, the sharing and the name. */
const hintsOf = async (readme, more) => {
  const result = await convert({
    'instructions.md': TEXT,
    'openapi.json': api('/trips'),
    'README.md': readme,
    ...more
  });
  return {
    name: appOf(result).name.en,
    settings: only(result, 'Settings not known').why,
    sharing: only(result, 'Sharing').why,
    signIn: only(result, 'Sign-in of Trips').why,
    skipped: only(result, 'File README.md').why
  };
};

test('addresses and sentences about the GPT point to the README', async () => {
  const hints = await hintsOf(`# Trip Desk

1. Choose **Import from URL** and enter https://trips.example.com/openapi.json
2. Set the authentication to None
3. ChatGPT asks for a privacy policy. Use https://trips.example.com/privacy
4. The GPT knowledge is the repository https://example.com/hotels
`);
  assert.match(hints.skipped, /knowledge files, actions, privacy policy of the action/);
  assert.match(hints.settings, /README\.md \([^)]*privacy policy of the action\)/);
  assert.match(hints.signIn, /stand in README\.md/);
});

test('the sign-in in a setup document in Portuguese is found', async () => {
  for (const line of ['- Autenticação: API Key', 'Em Autenticação, escolha API Key']) {
    const result = await convert({
      'instructions.md': TEXT,
      'openapi.json': api('/trips'),
      'guia.md': `# Guia do GPT\n\n## Ações\n\n${line}\n\n## Conhecimento\n\nHotéis\n`.normalize(
        'NFD'
      )
    });
    assert.match(only(result, 'Sign-in of Trips').why, /stand in guia\.md/, line);
  }
});

test('people share more than a GPT', async () => {
  const none = /does not say who could use/;
  for (const line of [
    'One key is shared by all users of the GPT.',
    'Share the database with the integration.',
    'Publish your post with a link to the store.',
    '## Sharing\n\nSend the table to your team.',
    '发布新的帖子'
  ]) {
    assert.match((await hintsOf(`# Desk\n\n${line}\n`)).sharing, none, line);
  }
  for (const line of [
    'Then share the finished GPT with your team.',
    'The GPT is private.',
    '**Sharing**: anyone with the link',
    '## Visibility\n\nOnly me',
    'Veröffentlichen Sie das GPT für alle.',
    'Publish it in the GPT Store.'
  ]) {
    assert.match((await hintsOf(`# Desk\n\n${line}\n`)).sharing, /stand in README/, line);
  }
  const inPrompt = await convert({
    'instructions.md': `${TEXT}\n\n## Publishing\n\nPublish the post of the user. Share the GPT links.`
  });
  assert.match(only(inPrompt, 'Sharing').why, none);
});

test('only a sentence about the GPT is offered as its description', async () => {
  const offered = /first sentence in README\.md/;
  for (const line of [
    'Trip Desk is here for your holidays.',
    'A desk for all of your trips.',
    'This GPT knows each train in Europe.',
    '**Status**: draft\n\nPlans trips by train and ship.',
    '[![badge](x.svg)](https://example.com)\n**Trains only**\n\nPlans trips by train and ship.'
  ]) {
    assert.match((await hintsOf(`# Trip Desk\n\n${line}\n`)).settings, offered, line);
    assert.match((await hintsOf(`\\# Trip Desk\n\n${line}\n`)).settings, offered, line);
  }
  for (const line of [
    'See [the page](https://example.com) for more about it.',
    '[Open it in ChatGPT and try it out](https://example.com)',
    'Status: a draft that nobody has tested yet',
    'Do you want to travel around the world?',
    'This repository contains prompts for travellers.',
    'A collection of travel GPTs for everyone.'
  ]) {
    assert.doesNotMatch((await hintsOf(`# Trip Desk\n\n${line}\n`)).settings, offered, line);
  }
});

test('the title of a server or a collection is no name of the GPT', async () => {
  assert.equal((await hintsOf('# Trip Desk\n\nPlans trips by train.\n')).name, 'Trip Desk');
  assert.equal((await hintsOf('\\# Trip Desk\n')).name, 'Trip Desk');
  assert.equal(
    (await hintsOf('# Trip Desk GPT and its server\n')).name,
    'Trip Desk GPT and its server'
  );
  for (const readme of [
    '# Trip MCP Server\n',
    '# Awesome trips\n',
    '# Trips\n\nTrips is a collection of skills for agents.\n'
  ]) {
    assert.equal((await hintsOf(readme)).name, 'Imported GPT', readme);
  }
});

test('Canvas and words such as "on" say nothing of the capabilities', async () => {
  for (const line of [
    'Enable the Canvas integration of your school and use it.',
    'It works on web search results.',
    'Image generation takes time.'
  ]) {
    assert.doesNotMatch((await hintsOf(`# Desk\n\n${line}\n`)).skipped, /capabilities/, line);
  }
  for (const line of ['Web search: on', 'Turn on web search.', '**Capabilities**: Canvas']) {
    assert.match((await hintsOf(`# Desk\n\n${line}\n`)).skipped, /capabilities/, line);
  }
});

test('a file that a command makes is not missing', async () => {
  const result = await convert({
    'instructions.md': `${TEXT} Read plan.json first. Use the file rows.csv. See hotels.pdf.`,
    'README.md':
      '# Desk\n\n    node report.js > plan.json\n\nThe command export makes rows.csv for you.\n'
  });
  assert.match(only(result, 'Files the instructions name').why, /under this name: hotels\.pdf\./);
});

test('the sharing in a Chinese README is found, in any layout', async () => {
  for (const line of [
    '> 只连接你信任的私有 GPT。',
    '> **注意**：请仅连接您信任的**私有 GPT**',
    '- 将 GPT 设为私密',
    '> Connect only a private GPT you trust.',
    '> ⚠️ Connect only a **private** `GPT` you trust.',
    '把这个 GPT 分享给团队',
    '仅限自己使用'
  ]) {
    const { sharing } = await hintsOf(`# 旅行助手\n\n计划旅行。\n\n${line}\n`);
    assert.match(sharing, /stand in README/, line);
  }
  for (const line of [
    '> 分享数据库给 GPT',
    '密钥由所有 GPT 用户共享',
    '发布新的帖子。GPT 会写标题'
  ]) {
    const { sharing } = await hintsOf(`# 旅行助手\n\n${line}\n`);
    assert.match(sharing, /does not say who could use/, line);
  }
});

test('a file tree, a common key and a shared database say nothing of the sharing', async () => {
  for (const text of [
    '```\ndesk/\n├── public/   # Public GPT\n└── private/  # Private GPT\n```',
    '├── instructions.md   Public GPT',
    'gpts/public/desk.md  # Public GPT',
    'All users of the GPT share one API key.',
    '**Sharing**: everyone uses the same key',
    'The key is shared: anyone with the link can use up your quota.',
    'Share the database with your GPT integration.',
    'Share the page with the integration of the GPT.',
    'In Notion, choose **Share** and invite the integration "Desk GPT".',
    'The GPT reads the public pages of the city.',
    'Publish the server before you connect the GPT.'
  ]) {
    const { sharing } = await hintsOf(`# Desk\n\nPlans trips by train.\n\n${text}\n`);
    assert.match(sharing, /does not say who could use/, text);
  }
  for (const text of [
    'Keep the GPT **private**.',
    'This is a public custom GPT.',
    'Share the link to your GPT with the team.',
    'Das GPT ist nur für das Team freigegeben.',
    'O GPT é privado.',
    '| Visibility | Only me |\n|---|---|\n| Sharing | Anyone with the link |'
  ]) {
    const { sharing } = await hintsOf(`# Desk\n\nPlans trips by train.\n\n${text}\n`);
    assert.match(sharing, /stand in README/, text);
  }
});

test('a sentence about a custom GPT that does something is its description', async () => {
  const offered = /first sentence in README\.md/;
  for (const text of [
    'Configuration repo for a custom GPT that plans trips by train.',
    'Files and prompts of the custom GPT for travellers in Europe.',
    'Everything about our GPT, which knows each train.',
    'Configuration repo for a **custom GPT**\nthat plans trips by train.',
    '> Setup of a [custom GPT](https://example.com) that plans trips.',
    'Konfiguration für ein Custom GPT, das Reisen mit dem Zug plant.',
    '## Overview\n\nPlans trips by train and by ship.'
  ]) {
    for (const start of [
      '# Trip Desk',
      '\\# Trip Desk',
      '\\# \\*\\*Trip Desk\\*\\*',
      'Trip Desk\n=====',
      '<h1>Trip Desk</h1>',
      '\uFEFF# Trip Desk'
    ]) {
      assert.match((await hintsOf(`${start}\n\n${text}\n`)).settings, offered, `${start} ${text}`);
    }
  }
  const escaped =
    '\\# Trip Desk\n\n\\## About\n\nPlans trips by train \\& ship\\.\n\n\\## Files\n\n\\- a\\_b\\.md\n';
  assert.match((await hintsOf(escaped)).settings, offered);
  for (const text of [
    'This repository contains a custom GPT that plans trips.',
    'This repo includes all files for the travel desk.',
    'The repository also holds what you need for trips.',
    'In this repository you will find a travel desk.',
    'Dieses Repository enthält ein GPT für Reisen mit dem Zug.',
    'Este repositório contém um GPT que planeja viagens.',
    '## Installation\n\nCreate a new GPT and paste the text.'
  ]) {
    assert.doesNotMatch((await hintsOf(`# Trip Desk\n\n${text}\n`)).settings, offered, text);
  }
});

test('a README of a server or a collection gives no name and no description', async () => {
  for (const readme of [
    '# Railways\n\nAn MCP server for your custom GPT.\n\n**Name**: railways\n',
    '# Railways – an MCP server for ChatGPT\n\nPlans trips by train.\n',
    '# Railways\n\nRailways is a server that lets ChatGPT find trains.\n\n| Name | railways |\n|---|---|\n| Name | rail |\n',
    '# Travel kit\n\nSkills and plugins for a custom GPT and other agents.\n\n- **Name**: kit\n',
    '# Travel kit\n\nAll for your trips.\n\n## Skills\n\n- a\n\n## MCP server\n\n- b\n\nName: kit\n',
    '\\# Railways\n\nA self-hosted server with an API for trains.\n'
  ]) {
    const { name, settings } = await hintsOf(readme);
    assert.equal(name, 'Imported GPT', readme);
    assert.doesNotMatch(settings, /README\.md \([^)]*(?:name|description)|first sentence/, readme);
  }
  for (const readme of [
    '# Trip Desk\n\nA custom GPT for trips, with its own server.\n',
    '# Trip Desk\n\nConfiguration repo for a custom GPT that plans trips.\n',
    '# Trip Desk\n\nPlans trips.\n\n## Actions server\n\nx\n'
  ]) {
    assert.equal((await hintsOf(readme)).name, 'Trip Desk', readme);
  }
});

test('a text for the instructions is named, in any wording and layout', async () => {
  const texts = [
    'Add the following block to the bottom of `instructions.md`:\n\nBe kind.',
    '# Setup of the GPT\n\nAdd the following block to the **bottom** of the GPT\'s "Instructions" field.\n\nBe kind.',
    'Add the following block\nto the bottom\nof your custom GPT configuration, in the field for the instructions:\n\nBe kind.',
    '> Add the following block to the bottom of [`desk/instructions.md`](./instructions.md).',
    'Put this at the top of the system prompt of the GPT.',
    'Append this block to the GPT instructions.',
    'At the end of the instructions of the GPT, paste this:',
    'Fügen Sie den Block am Ende der Anweisungen des GPT ein.',
    'Cole o bloco no final das instruções do GPT.',
    '## Description\nx\n\n## Conversation starters\n- a\n\n## Capabilities\n- Web search\n\nAdd this to the end of the GPT instructions.'
  ];
  for (const text of texts) {
    for (const name of ['gpt-actions-setup.md', 'desk/docs/publish.md']) {
      const result = await convert({ 'desk/instructions.md': TEXT, [name]: text });
      assert.equal(only(result, `Addition to the instructions: ${name}`).outcome, 'manual', text);
      assert.doesNotMatch(only(result, `File ${name}`).why, /tell how to set up/, text);
    }
  }
  // The file with the instructions can have a name of its own.
  const named = await convert({
    'desk/Trip_Desk_GPT.md': `# Trips\n\n## Instructions\n${TEXT}\n\n## Conversation starters\n- Where?\n`,
    'desk/actions-setup.md':
      'Add the following block to the bottom of **Trip_Desk_GPT.md** (custom GPT):\n\nBe kind.'
  });
  assert.equal(linesOf(named, 'Addition to the instructions').length, 1);
  for (const text of [
    'Copy the instructions into the editor of the GPT. Then scroll to the bottom of the page.',
    'Add a source at the end of each answer, as the GPT instructions say.',
    'Open the GPT, start of the setup: paste the schema.'
  ]) {
    const result = await convert({ 'desk/instructions.md': TEXT, 'desk/gpt-setup.md': text });
    assert.equal(linesOf(result, 'Addition to').length, 0, text);
    assert.match(only(result, 'File desk/gpt-setup.md').why, /tell how to set up/, text);
  }
});

test('the label of the sign-in inside a sentence is found', async () => {
  const layouts = [
    'Em "Autenticação" (no painel das ações do editor), coloque o tipo API Key e cole a chave que você recebeu por e-mail do serviço.',
    '4. Na seção **Autenticação**, clique no ícone e coloque o tipo como API Key, com o cabeçalho X-Desk.',
    'Em “Autenticação” escolha: API Key',
    'Under "Authentication", in the panel that opens when you click on the gear, choose the type API Key and enter your own.'
  ];
  for (const line of layouts) {
    for (const [name, start] of [
      ['guia.md', '# Guia do GPT\n\n## Passo 4: criar as Actions do GPT personalizado\n\n'],
      ['docs/passo-a-passo.md', 'Como criar o Custom GPT\n\nCole o schema.\n\n']
    ]) {
      const result = await convert({
        'instructions.md': TEXT,
        'openapi.json': api('/trips'),
        [name]: `${start}${line}\n`
      });
      const { why } = only(result, 'Sign-in of Trips');
      assert.ok(why.includes(`stand in ${name}`), `${line} ${why}`);
    }
  }
  const other = await convert({
    'instructions.md': TEXT,
    'openapi.json': api('/trips'),
    'hotels.md': 'The "authentication" of guests needs no API key.'
  });
  assert.match(only(other, 'Sign-in of Trips').why, /found nothing/);
});

test('a file that a command makes later is not missing, in any layout', async () => {
  const makers = [
    { 'README.md': '# Desk\n\n```bash\nnode report.js plan.json\n```\n' },
    { 'README.md': '# Desk\n\nLater, `plan.json` is created by the script.\n' },
    { 'README.md': '# Desk\n\n| plan.json | generated |\n' },
    { 'tools/report.py': 'open("plan.json", "w")' },
    { 'package.json': { scripts: { plan: 'report --out plan.json' } } },
    { 'notes.md': 'Run the report first.\n\nIt gives you plan.json.' }
  ];
  for (const maker of makers) {
    const result = await convert({
      'instructions.md': `${TEXT} Read plan.json first.\n\nSee hotels.pdf.`,
      ...maker
    });
    assert.match(
      only(result, 'Files the instructions name').why,
      /under this name: hotels\.pdf\./,
      JSON.stringify(maker)
    );
  }
  for (const text of [
    'After /export, read plan.json.',
    'The user runs a command:\n\n    desk plan\n\nThen read plan.json.',
    'Use plan.json, which is generated later.'
  ]) {
    const result = await convert({ 'instructions.md': `${TEXT}\n${text}` });
    assert.equal(linesOf(result, 'Files the instructions name').length, 0, text);
  }
});

test('every file that the instructions name and the upload does not hold gets a line', async () => {
  const missing = [
    'See prices.md.',
    'Run a search in your knowledge. Then read prices.md.',
    'You help with running shoes.\nSee prices.md for the sizes.',
    'You are a Python tutor.\nUse prices.md for the style.',
    'When the user asks for prices, see prices.md.',
    'To create a plan, use prices.md.',
    'Wenn der Nutzer nach Preisen fragt, lies prices.md.',
    'Check **prices.md** for the limits.'
  ];
  for (const text of missing) {
    const result = await convert({ 'instructions.md': `${TEXT}\n\n${text}` });
    assert.match(only(result, 'Files the instructions name').why, /name: prices\.md\./, text);
  }
  const doubtful = [
    'The rules are in prices.md.',
    'Knowledge: prices.md',
    'Save the plan as prices.md.',
    'Read the prices.md the user uploads.',
    'Use these files:\n- prices.md'
  ];
  for (const text of doubtful) {
    const result = await convert({ 'instructions.md': `${TEXT}\n\n${text}` });
    assert.equal(linesOf(result, 'Files the instructions name').length, 0, text);
    assert.match(only(result, 'Files that may be made later').why, /: prices\.md\./, text);
  }
  for (const beside of [
    { 'README.md': '# Desk\n\n```\ndesk/\n  instructions.md\n  prices.md\n```\n' },
    { 'README.md': '# Desk\n\nUpload the documents as knowledge.\n' },
    { 'tools/report.py': 'text = open("prices.md").read()' }
  ]) {
    const result = await convert({ 'instructions.md': `${TEXT}\n\nSee prices.md.`, ...beside });
    assert.match(only(result, 'Files the instructions name').why, /name: prices\.md\./);
  }
  const all = await convert({ 'instructions.md': `${TEXT} See prices.md.`, 'prices.md': 'x' });
  assert.equal(linesOf(all, 'Files the').length + linesOf(all, 'Files that may').length, 0);
});
