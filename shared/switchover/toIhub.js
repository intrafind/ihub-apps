// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { slugifyAppId, uniqueAppId } from '../appId.js';
import { fingerprint } from './ledger.js';
import { prepareOpenApi } from './openApi.js';

/**
 * An assistant of another product, as every reader hands it over. A reader
 * sets only what the export holds and `claim`s each value for the slot named
 * here; {@link toIhub} resolves every slot.
 *
 * | Property | Slot |
 * |---|---|
 * | `key` | the assistant's key in the ledger, unique in the export |
 * | `product` | `custom-gpt`, `copilot-studio`, `langdock`, `open-webui`, `librechat` |
 * | `name`, `description`, `instructions` | same names |
 * | `greeting` | `greeting` |
 * | `starters[]` `{ title?, text }` | `starter:<index>` |
 * | `model` | `model` |
 * | `temperature` | `temperature` |
 * | `capabilities` `{ webSearch, codeInterpreter, imageGeneration, canvas, fileUpload }` (booleans) | `capability:<name>` |
 * | `files[]` `{ name, bytes?, why? }`; without `bytes` the export only names the file | `file:<index>` |
 * | `links[]` `{ url, title? }` web pages used as knowledge | `link:<index>` |
 * | `actions[]` `{ name, openapi, auth: { type, scheme?, header?, detail? } }` | `action:<index>`, `action:<index>:auth` |
 * | `mcpServers[]` `{ name, url, auth? }` | `mcp:<index>` |
 * | `variables[]` `{ name, label, type, required, options?, placeholder?, description?, defaultValue? }` | `variable:<index>` |
 * | `helpers[]` `{ name, key? }` other assistants it hands work to | `helper:<index>` |
 * | `access` (text) who could use it | `access` |
 * | `pastAnswers[]` `{ question, answer, at? }` | not in the ledger; for the comparison |
 *
 * `auth.type`: `none`, `basic`, `bearer`, `header` (with `header`), `query`
 * (with `header` as the parameter), `oauth-user`, `oauth-client`, `unknown`.
 *
 * @typedef {object} Assistant
 */

/** What iHub's knowledge projects refuse, by extension (`services/projects/extractText.js`). */
const REFUSED_FILE =
  /\.(doc|xls|ppt|png|jpe?g|gif|webp|bmp|tiff?|svg|heic|mp3|wav|m4a|ogg|flac|mp4|mov|avi|webm|zip|gz|tar|7z|rar|exe|dll|jar|woff2?|ttf|otf)$/i;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const TITLE_LENGTH = 60;

const CAPABILITY_RESULT = {
  webSearch: {
    outcome: 'changed',
    to: 'app › websearch',
    why: 'Uses the search engine set up in iHub, or the web search of the model.'
  },
  fileUpload: { outcome: 'moved', to: 'app › upload' },
  codeInterpreter: {
    outcome: 'lost',
    why: 'iHub runs no Python for an app. Questions that need calculation or charts from data can be answered differently.'
  },
  imageGeneration: {
    outcome: 'manual',
    why: 'In iHub, pictures come from the model. Pick a model that creates images for this app.'
  },
  canvas: {
    outcome: 'manual',
    why: 'iHub has no canvas. Its document skills are the closest replacement and can be added to the app.'
  }
};

const AUTH_KIND = { basic: 'basic', bearer: 'bearer', header: 'header', query: 'credential' };

const short = text => {
  const line = String(text).replace(/\s+/g, ' ').trim();
  return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1).trimEnd()}…` : line;
};

/** Leave out what iHub's app schema refuses: a localized text must not be empty. */
const localized = (language, text) => ({ [language]: text });

/** An installation ID: lower-case letters, digits and `-`, 48 at most. */
function instanceId(text, taken) {
  const base =
    slugifyAppId(text)
      .replace(/[._]+/g, '-')
      .slice(0, 44)
      .replace(/^-+|-+$/g, '') || 'action';
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

/**
 * The iHub parts of an assistant: an app, a project for its files, and one
 * integration for each of its tools. Resolves every slot of the assistant.
 *
 * @param {Assistant} assistant
 * @param {import('./ledger.js').Ledger} ledger
 * @param {object} options
 * @param {string} options.language - The language its texts are stored under.
 * @param {(text: string) => unknown} options.parse - Reads JSON or YAML.
 * @param {Set<string>} options.appIds - IDs in use; the new one is added.
 * @param {Set<string>} options.integrationIds - Same for installations.
 * @param {Record<string, string>} [options.models] - Old model name → iHub model ID.
 */
export function toIhub(assistant, ledger, options) {
  const { language, parse, appIds, integrationIds, models = {} } = options;
  const resolve = (slot, result) => ledger.resolve(assistant.key, slot, result);
  const name = assistant.name?.trim() || 'Imported assistant';
  const id = uniqueAppId(slugifyAppId(name), appIds);
  appIds.add(id);

  const app = {
    id,
    name: localized(language, name),
    description: localized(language, assistant.description?.trim() || name),
    color: '#4F46E5',
    icon: 'chat-bubbles',
    type: 'chat',
    enabled: true
  };
  resolve('name', { outcome: 'moved', to: 'app › name', proof: app.name[language] });
  resolve('description', {
    outcome: 'moved',
    to: 'app › description',
    proof: app.description[language]
  });

  if (assistant.instructions?.trim()) {
    app.system = localized(language, assistant.instructions);
    resolve('instructions', {
      outcome: 'moved',
      to: 'app › system',
      proof: assistant.instructions
    });
  } else {
    ledger.note({
      assistant: assistant.key,
      what: 'Instructions',
      why: 'The export holds no instructions for this assistant. Without them it is a plain chat.'
    });
  }

  if (assistant.greeting?.trim()) {
    app.greeting = { [language]: { title: name, subtitle: assistant.greeting } };
    resolve('greeting', { outcome: 'moved', to: 'app › greeting', proof: assistant.greeting });
  }

  const starters = (assistant.starters || []).filter(starter => starter.text?.trim());
  if (starters.length > 0) {
    app.starterPrompts = starters.map(starter => ({
      title: localized(language, starter.title?.trim() || short(starter.text)),
      message: localized(language, starter.text)
    }));
  }
  (assistant.starters || []).forEach((starter, index) =>
    resolve(`starter:${index}`, {
      outcome: 'moved',
      to: 'app › starterPrompts',
      proof: starter.text
    })
  );

  if (assistant.model) {
    const model = models[assistant.model];
    if (model) app.preferredModel = model;
    resolve(
      'model',
      model
        ? { outcome: 'changed', to: 'app › preferredModel', why: `Runs on ${model} in iHub.` }
        : {
            outcome: 'manual',
            why: `It ran on ${assistant.model}. In iHub it uses the default model until someone picks one.`
          }
    );
  }
  resolve('temperature', {
    outcome: 'lost',
    why: 'An iHub app has no temperature; the model decides.'
  });

  const capabilities = assistant.capabilities || {};
  if (capabilities.webSearch) {
    app.websearch = { enabled: true, provider: 'auto', enabledByDefault: true };
  }
  if (capabilities.fileUpload || capabilities.codeInterpreter) {
    app.upload = {
      enabled: true,
      allowMultiple: true,
      fileUpload: { enabled: true },
      imageUpload: { enabled: true }
    };
  }
  for (const [capability, on] of Object.entries(capabilities)) {
    resolve(
      `capability:${capability}`,
      on
        ? CAPABILITY_RESULT[capability] || { outcome: 'lost', why: 'iHub has no counterpart.' }
        : { outcome: 'info', why: 'Switched off in the export, and off in iHub.' }
    );
  }

  const project = { name: `${name} (files)`, files: [], links: [] };
  (assistant.files || []).forEach((file, index) => {
    const slot = `file:${index}`;
    if (!file.bytes) {
      resolve(slot, {
        outcome: 'lost',
        why:
          file.why ||
          `The export names this file but does not contain it. Add it by hand to the project "${project.name}".`
      });
      return;
    }
    if (REFUSED_FILE.test(file.name)) {
      resolve(slot, {
        outcome: 'lost',
        why: 'iHub cannot read this file type as knowledge. Save it as PDF, .docx, .xlsx, .pptx or text and add it to the project.'
      });
      return;
    }
    if (file.bytes.length > MAX_FILE_BYTES) {
      resolve(slot, {
        outcome: 'lost',
        why: 'Larger than 20 MB, the default limit for one file in an iHub project. Raise the limit or split the file.'
      });
      return;
    }
    project.files.push({ name: file.name, bytes: file.bytes });
    resolve(slot, {
      outcome: file.why ? 'changed' : 'moved',
      to: `project › ${file.name}`,
      why: file.why || '',
      proof: fingerprint(file.bytes)
    });
  });
  (assistant.links || []).forEach((link, index) => {
    project.links.push(link);
    resolve(`link:${index}`, {
      outcome: 'changed',
      to: 'project › web page',
      why: 'iHub reads this page itself. It must be reachable from the iHub server.'
    });
  });
  const hasProject = project.files.length > 0 || project.links.length > 0;
  if (hasProject) app.projects = [{ id: `${id}-files`, mode: 'auto' }];

  const integrations = [];
  (assistant.actions || []).forEach((action, index) => {
    const slot = `action:${index}`;
    const prepared = prepareOpenApi(action.openapi, parse);
    if (prepared.problem) {
      resolve(slot, { outcome: 'lost', why: prepared.problem });
      resolve(`${slot}:auth`, { outcome: 'lost', why: 'The tool it belongs to was not moved.' });
      return;
    }
    const auth = action.auth || { type: 'unknown' };
    const integrationId = instanceId(action.name || `${id}-action`, integrationIds);
    integrations.push({
      instanceId: integrationId,
      name: localized(language, action.name || integrationId),
      source: 'openapi',
      auth: AUTH_KIND[auth.type]
        ? {
            mode: 'service-account',
            kind: AUTH_KIND[auth.type],
            ...(auth.header && auth.type === 'header' && { header: auth.header })
          }
        : { mode: 'none' },
      openapi: { document: prepared.document },
      actions: prepared.actions.map(({ method: _method, path: _path, description, ...rest }) => ({
        ...rest,
        // The builder takes 4,000 characters; the full text stays in the API description.
        ...(description && { description: localized(language, description.slice(0, 4000)) })
      })),
      signIn: auth
    });
    app.integrations = {
      ...app.integrations,
      [integrationId]: { actions: prepared.actions.map(({ name }) => name), required: false }
    };
    resolve(
      slot,
      prepared.changes.length > 0
        ? {
            outcome: 'changed',
            to: `integration › ${integrationId}`,
            why: `${prepared.changes.join('. ')}.`
          }
        : {
            outcome: 'moved',
            to: `integration › ${integrationId}`,
            proof: ledgerProof(action.openapi, prepared.document, parse)
          }
    );
    resolve(`${slot}:auth`, authResult(auth));
  });

  (assistant.mcpServers || []).forEach((server, index) => {
    const integrationId = instanceId(server.name || `${id}-tools`, integrationIds);
    integrations.push({
      instanceId: integrationId,
      name: localized(language, server.name || integrationId),
      source: 'mcp',
      auth: { mode: 'none' },
      mcp: { transport: 'streamableHttp', url: server.url },
      actions: [],
      signIn: server.auth || { type: 'unknown' }
    });
    app.integrations = { ...app.integrations, [integrationId]: { required: false } };
    resolve(`mcp:${index}`, {
      outcome: 'manual',
      to: `integration › ${integrationId}`,
      why: 'The server address moved. An admin has to connect it once, sign in and pick its actions.'
    });
  });

  if (assistant.variables?.length > 0) {
    const names = new Set();
    app.variables = assistant.variables.map(variable => {
      const base =
        String(variable.name)
          .replace(/[^A-Za-z0-9_-]+/g, '_')
          .replace(/^[^A-Za-z_]+/, '') || 'field';
      let safe = base;
      for (let n = 2; names.has(safe); n += 1) safe = `${base}_${n}`;
      names.add(safe);
      return {
        name: safe,
        label: localized(language, variable.label || variable.name),
        type: variable.options?.length ? 'select' : variable.type || 'string',
        required: Boolean(variable.required),
        ...(variable.description && { description: localized(language, variable.description) }),
        ...(variable.placeholder && { placeholder: localized(language, variable.placeholder) }),
        ...(variable.defaultValue && {
          defaultValue: localized(language, String(variable.defaultValue))
        }),
        ...(variable.options?.length && {
          predefinedValues: variable.options.map(value => ({
            value: String(value),
            label: localized(language, String(value))
          }))
        })
      };
    });
    if (assistant.startsWithForm) {
      app.startForm = { enabled: true };
      app.prompt = localized(
        language,
        app.variables.map(v => `${v.label[language]}: {{${v.name}}}`).join('\n')
      );
    }
    assistant.variables.forEach((variable, index) =>
      resolve(`variable:${index}`, {
        outcome: 'changed',
        to: `app › variables › ${app.variables[index].name}`,
        why: variable.why || 'Now an input field of the app.'
      })
    );
  }

  (assistant.helpers || []).forEach((helper, index) =>
    resolve(`helper:${index}`, {
      outcome: 'lost',
      why: `An iHub app does not hand work to another app. "${helper.name}" is ${helper.key ? 'imported as an app of its own' : 'not in this export'}.`
    })
  );
  resolve('access', {
    outcome: 'manual',
    why: `Who may use it is set per group in iHub. Before: ${assistant.access || 'not stated'}.`
  });

  return {
    key: assistant.key,
    product: assistant.product,
    app,
    project: hasProject ? project : null,
    integrations,
    pastAnswers: assistant.pastAnswers || []
  };
}

/** The original form of an unchanged document, so that the ledger compares like with like. */
function ledgerProof(raw, document, parse) {
  if (typeof raw !== 'string') return document;
  return JSON.stringify(parse(raw)) === JSON.stringify(document) ? raw : document;
}

function authResult(auth) {
  switch (auth.type) {
    case 'none':
      return { outcome: 'moved', to: 'integration › sign-in', why: 'No sign-in needed.' };
    case 'oauth-user':
      return {
        outcome: 'lost',
        why: 'Each person signed in to this service. iHub offers that for MCP servers only; here an admin can connect one shared account.'
      };
    case 'unknown':
      return {
        outcome: 'manual',
        why: 'The export does not say how to sign in. An admin has to look it up and enter it.'
      };
    default:
      return {
        outcome: 'manual',
        to: 'integration › sign-in',
        why: `The kind of sign-in moved${auth.header ? ` (${auth.header})` : ''}. Exports never hold the key, so an admin has to enter it once.`
      };
  }
}
