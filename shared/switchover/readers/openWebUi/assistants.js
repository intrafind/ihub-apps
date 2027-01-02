// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { asText } from '../../ledger.js';
import { listed } from '../support.js';
import { ACCESS_KEYS, describeAccess } from './access.js';
import { readModelFunctions } from './code.js';
import { readModelKnowledge } from './knowledge.js';
import { ownContent, readRest, settler } from './models.js';
import { notePlaceholders, PLACEHOLDERS } from './prompts.js';
import { CAPABILITY, readCapabilities, readParams } from './settings.js';
import { readModelSkills } from './skills.js';
import { readModelTools } from './tools.js';
import { firstText, isObject, isText, listOf, lost, PRODUCT, SWITCHED_OFF } from './values.js';

/**
 * Assistants: models built on a base model.
 *
 * @module shared/switchover/readers/openWebUi/assistants
 */

export function readAssistant(context, entry) {
  const { ledger } = context;
  const { path, model, at } = entry;
  const meta = isObject(model.meta) ? model.meta : {};
  const params = isObject(model.params) ? model.params : {};
  const capabilities = isObject(meta.capabilities) ? meta.capabilities : {};
  const taken = new Set(context.assistants.map(({ key }) => key));
  let key = model.id;
  for (let n = 2; taken.has(key); n += 1) key = `${model.id}#${n}`;

  const starters = listOf(meta.suggestion_prompts).map(prompt => ({
    title: [prompt?.title].flat().filter(isText).join(' '),
    text: typeof prompt?.content === 'string' ? prompt.content : ''
  }));
  const assistant = {
    key,
    product: PRODUCT,
    name: isText(model.name) ? model.name : model.id,
    description: meta.description || undefined,
    instructions: typeof params.system === 'string' ? params.system : '',
    starters,
    model: model.base_model_id || model.id,
    temperature: params.temperature ?? undefined,
    capabilities: {},
    files: [],
    links: [],
    actions: [],
    mcpServers: [],
    helpers: [],
    access: describeAccess(context, model),
    enabled: model.is_active !== false,
    placeholders: PLACEHOLDERS,
    ...(isText(params.reasoning_effort) && {
      thinkingLevel: params.reasoning_effort.trim().toLowerCase()
    })
  };
  context.assistants.push(assistant);
  ledger.record(path, entry.outer ?? at, { assistant: key, name: assistant.name });
  const claim = (where, slot, what, more) =>
    ledger.claim(path, at + where, { assistant: key, slot, what, ...more });
  const settle = settler(context, entry, key, null);
  if (!model.base_model_id) {
    const built = context
      .of('model')
      .map(({ value }) => value.info || value)
      .filter(({ base_model_id: base }) => base === model.id)
      .map(({ name, id }) => firstText(name, id));
    ledger.note({
      assistant: key,
      what: say`Not an assistant in Open WebUI`,
      outcome: 'changed',
      why: say`These are the settings an admin put on the base model ${assistant.name} itself. They applied to everyone who picked that model itself. Open WebUI does not pass them on to the assistants built on it${built.length > 0 ? say` (${listed(built)})` : ''}, so their apps lack nothing. Because they hold ${ownContent(model)}, they became an app too. Do not switch it on if you do not need it.`
    });
  }

  // iHub stores both without spaces around them; that is no other text.
  if (isText(model.name)) claim('/name', 'name', say`Name`, { expect: model.name.trim() });
  if (isText(meta.description)) {
    claim('/meta/description', 'description', say`Description`, {
      expect: meta.description.trim()
    });
  }
  if (isText(params.system)) claim('/params/system', 'instructions', say`Instructions`);
  claim(model.base_model_id ? '/base_model_id' : '/id', 'model', say`Base model`);
  if (typeof params.temperature === 'number' || isText(params.temperature)) {
    claim('/params/temperature', 'temperature', say`Temperature`);
  }
  if (assistant.thinkingLevel) {
    claim('/params/reasoning_effort', 'thinkingLevel', say`Reasoning effort`);
  }
  starters.forEach((_starter, index) => {
    const slot = `starter:${index}`;
    claim(`/meta/suggestion_prompts/${index}/content`, slot, say`Suggested question`);
    // A title is a list of short texts. Anything else stays unclaimed and is reported.
    const title = ledger.valueAt(path, `${at}/meta/suggestion_prompts/${index}/title`);
    if (firstText(...[title].flat()) && [title].flat().every(part => isText(part) || part === '')) {
      claim(`/meta/suggestion_prompts/${index}/title`, slot, say`Suggested question`, {
        reference: true
      });
    }
  });
  if (isText(params.system)) {
    notePlaceholders(ledger, params.system, { assistant: key, where: say`the instructions` });
    if (/^@\S+\.\w{1,5}$/.test(params.system.trim())) {
      ledger.note({
        assistant: key,
        what: say`Instructions in another file`,
        outcome: 'manual',
        why: say`The instructions are only "${params.system.trim()}", which looks like the name of a file. Copy the text of that file into the app.`
      });
    }
  }
  starters.forEach(({ text }) =>
    notePlaceholders(ledger, text, { assistant: key, where: say`a suggested question` })
  );

  let access = false;
  for (const field of ACCESS_KEYS) {
    if (field in model) access = Boolean(claim(`/${field}`, 'access', say`Sharing`)) || access;
  }
  if (!access) {
    ledger.note({
      assistant: key,
      what: say`Sharing`,
      outcome: 'manual',
      why: say`The export does not say who could use this assistant. Who may use the app is set per group in iHub.`
    });
  }

  readParams(model, settle);
  readCapabilities(model, settle, name => {
    const [capability, what] = CAPABILITY[name];
    assistant.capabilities[capability] = Boolean(capabilities[name]);
    claim(`/meta/capabilities/${name}`, `capability:${capability}`, what, { reference: true });
  });
  readUpload(ledger, assistant, capabilities, claim);
  listOf(meta.defaultFeatureIds).forEach((id, index) => {
    if (typeof id !== 'string' || !Object.hasOwn(CAPABILITY, id)) return;
    const [capability, what] = CAPABILITY[id];
    const known = id in capabilities;
    if (!known) assistant.capabilities[capability] = true;
    if (known && !capabilities[id]) {
      settle(`/meta/defaultFeatureIds/${index}`, say`${what} on from the start`, SWITCHED_OFF);
    } else {
      claim(`/meta/defaultFeatureIds/${index}`, `capability:${capability}`, what, {
        reference: true
      });
    }
  });

  readModelKnowledge(context, assistant, entry);
  readModelTools(context, assistant, entry, settle, claim);
  readModelFunctions(context, assistant, entry, settle);
  readModelSkills(context, entry, settle);
  const handsOver = meta.subagents?.enabled;
  if (typeof handsOver === 'boolean') {
    const fate = lost(
      say`The model could give parts of a task to other models by itself. This tool sets that up for no app: the app does the whole task alone.`
    );
    settle(
      '/meta/subagents/enabled',
      say`Handing parts of a task to helpers`,
      handsOver ? fate : SWITCHED_OFF
    );
  }
  listOf(meta.subagents?.model_ids).forEach((id, index) => {
    const name = context.modelNames.get(id) || asText(id);
    if (handsOver === false) {
      settle(`/meta/subagents/model_ids/${index}`, say`Helper ${name}`, SWITCHED_OFF);
      return;
    }
    const helper = assistant.helpers.length;
    assistant.helpers.push({ name, ...(context.assistantIds.has(id) && { key: id }) });
    claim(`/meta/subagents/model_ids/${index}`, `helper:${helper}`, say`Helper ${name}`, {
      reference: true
    });
  });
  if (isText(meta.terminalId)) {
    settle(
      '/meta/terminalId',
      say`Terminal server`,
      lost(
        say`The assistant could run commands on this server. An app has no terminal to run commands in.`
      )
    );
  }
  readRest(context, entry, key, settle);
}

/** Uploads are allowed unless the form says no; older versions had no switch for it. */
function readUpload(ledger, assistant, capabilities, claim) {
  if (typeof capabilities.vision === 'boolean') {
    assistant.capabilities.imageUpload = capabilities.vision;
    claim('/meta/capabilities/vision', 'capability:imageUpload', say`Pictures in a question`, {
      reference: true
    });
  }
  assistant.capabilities.fileUpload = capabilities.file_upload !== false;
  if (typeof capabilities.file_upload === 'boolean') {
    claim('/meta/capabilities/file_upload', 'capability:fileUpload', say`File upload`, {
      reference: true
    });
    return;
  }
  ledger.note({
    assistant: assistant.key,
    what: say`File upload`,
    outcome: 'moved',
    why: say`The export does not mention it. Open WebUI allows it then, and so does the app.`
  });
}
