// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { joined, say } from './messages.js';
import { slugifyAppId, uniqueAppId } from '../appId.js';
import { fingerprint, plainText } from './ledger.js';
import { prepareOpenApi } from './openApi.js';
import {
  referenceChanges,
  referencesWhy,
  withoutReferences,
  withoutReferencesIn
} from './environment.js';
import { convertPlaceholders, placeholdersIn } from './placeholders.js';
import { addressWithoutKey, maskText } from './secrets.js';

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
 * | `enabled` (`false`: it was switched off) | none |
 * | `placeholders` `{ [name]: text }`: what iHub writes for the product's own `{{name}}`, see `placeholders.js`. Replaced in the instructions and the starters; a reader notes only those without an entry | none |
 * | `whyNoInstructions`: why there are none, when the export is not to blame | none |
 * | `whyInstructions`: what a person has to check in them | none |
 * | `rewritten`: what the reader has changed in the instructions | none |
 * | `greeting` | `greeting` |
 * | `starters[]` `{ title?, text }` | `starter:<index>` |
 * | `model` | `model` |
 * | `temperature` | `temperature` |
 * | `thinkingLevel` `minimal`, `low`, `medium`, `high`, `xhigh` | `thinkingLevel` |
 * | `capabilities` `{ webSearch, codeInterpreter, imageGeneration, canvas, fileUpload, imageUpload }` (booleans; `imageUpload: false`: no pictures in a question) | `capability:<name>` |
 * | `files[]` `{ name, bytes?, why? }`; without `bytes` the export only names the file; `todo`: `why` is work for an admin; `inPrompt`: it was sent in full with every request | `file:<index>` |
 * | `links[]` `{ url, title? }` web pages used as knowledge | `link:<index>` |
 * | `actions[]` `{ name, openapi, auth: { type, scheme?, header? }, asksFirst? }`; `asksFirst: false` when writing calls ran without a confirmation, `why` when the reader rewrote it | `action:<index>`, `action:<index>:auth` |
 * | `mcpServers[]` `{ name, url, auth?, transport?, why? }`; `why`: what an admin has to know when connecting it | `mcp:<index>` |
 * | `variables[]` `{ name, label, type, required, options?, placeholder?, description?, defaultValue? }` | `variable:<index>` |
 * | `helpers[]` `{ name, key? }` other assistants it hands work to | `helper:<index>` |
 * | `access` (text) who could use it | `access` |
 * | `pastAnswers[]` `{ question, answer, at?, variables? }`; `variables`: what was filled into the form, by the `name` in `variables[]` | not in the ledger; for the comparison |
 *
 * `auth.type`: `none`, `basic`, `bearer`, `header` (with `header`), `query`
 * (with `header` as the parameter), `oauth-user`, `oauth-client`, `unknown`.
 *
 * The lines of the report name what a value belongs to when the reader says
 * `ledger.record(file, path, { assistant, name })` for each record it knows.
 *
 * @typedef {object} Assistant
 */

/**
 * What iHub's knowledge projects read, by file ending: a copy of
 * `ACCEPTED_TYPES.extensions` (`server/services/projects/extractText.js`),
 * which `server/tests/switchover-core.test.js` compares.
 */
export const KNOWLEDGE_EXTENSIONS =
  '.pdf .docx .pptx .xlsx .odt .ods .odp .msg .txt .text .log .md .markdown .csv .tsv .json .jsonl .ndjson .xml .yaml .yml .toml .html .htm .xhtml .eml .rst .tex .js .mjs .cjs .ts .tsx .jsx .py .java .kt .go .rs .rb .php .c .h .cpp .hpp .cs .swift .scala .sh .bash .ps1 .sql .css .scss .ini .cfg .conf .properties .env .rtf'.split(
    ' '
  );
const PACKAGES = new Set(['.docx', '.pptx', '.xlsx', '.odt', '.ods', '.odp']);

/** Defaults of `platform.projects.limits`, and the text iHub keeps of one file. */
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_PROJECT_FILES = 100;
const MAX_TEXT_BYTES = 10_000_000;
const TITLE_LENGTH = 60;

/** For one line on the whole import: it holds for every app, whatever its export says. */
/** For an export whose report tells an admin to add a skill. */
export const SKILLS_ARE_OFF = {
  what: say`Skills have to be switched on`,
  outcome: 'manual',
  why: say`iHub has skills only when Agent Skills is on, and it is off by default. An admin switches it on under Admin → Features. Do this before you add the skills of this export.`
};

export const OPEN_ONCE_ON = {
  what: say`Who can use the imported apps`,
  outcome: 'manual',
  why: say`Every app is imported switched off. Once you switch one on, every group that may use all apps can use it, by default everyone who is signed in. For an app that was private or for some people only, limit the apps of these groups first. The line "Sharing" of each assistant says who could use it before.`
};

/**
 * The files an app takes in a chat. Without a list iHub refuses Excel and
 * PowerPoint, which the other products read.
 */
const UPLOAD_FORMATS = [
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/vtt',
  'application/json',
  'text/html',
  'text/css',
  'text/javascript',
  'application/javascript',
  'text/xml',
  'message/rfc822',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-outlook',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation'
];

const CAPABILITY_RESULT = {
  webSearch: {
    outcome: 'changed',
    to: say`app › websearch`,
    why: say`Uses the search engine set up in iHub, or the web search of the model.`
  },
  fileUpload: { outcome: 'moved', to: say`app › upload` },
  codeInterpreter: {
    outcome: 'lost',
    why: say`iHub runs no Python for an app. Questions that need calculation or charts from data can be answered differently.`
  },
  imageGeneration: {
    outcome: 'manual',
    why: say`In iHub, pictures come from the model. Pick a model that creates images for this app.`
  },
  imageUpload: {
    outcome: 'manual',
    to: say`app › upload`,
    why: say`Works in iHub if the model of the app can read pictures.`
  },
  canvas: {
    outcome: 'manual',
    why: say`The chat of an iHub app does not open a canvas by itself. Every app has a canvas page people can switch to, and document skills can be added to the app.`
  }
};

/** `variables[].type` of the app schema. */
const VARIABLE_TYPES = new Set(['string', 'text', 'number', 'boolean', 'date', 'select']);

const THINKING_LEVELS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh']);

/** What HTTP and the integration builder take as the name of a header. */
const HEADER_NAME = /^[\w!#$%&'*+.^`|~-]{1,128}$/;

const AUTH_KIND = {
  basic: 'basic',
  bearer: 'bearer',
  header: 'header',
  query: 'credential',
  'oauth-client': 'credential'
};

/** The first characters of a text, never half an emoji. */
const cut = (text, length) => text.slice(0, length).replace(/[\uD800-\uDBFF]$/, '');

const short = text => {
  const line = String(text).replace(/\s+/g, ' ').trim();
  return line.length > TITLE_LENGTH ? `${cut(line, TITLE_LENGTH - 1).trimEnd()}…` : line;
};

const extensionOf = name => /\.[^./\\]*$/.exec(name)?.[0].toLowerCase() ?? '';

/** UTF-16 says so in its first two bytes. */
const encodingOf = ([first, second]) =>
  (first === 0xff && second === 0xfe && 'utf-16le') ||
  (first === 0xfe && second === 0xff && 'utf-16be') ||
  'utf-8';

function isReadable(bytes, encoding) {
  try {
    new TextDecoder(encoding, { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** Why iHub cannot use a file as knowledge, or `''`. The server checks the same bytes. */
export function knowledgeProblem(name, bytes) {
  const extension = extensionOf(name);
  if (bytes.length === 0) {
    return say`The file is empty in the export. If it should not be, download it again.`;
  }
  if (!KNOWLEDGE_EXTENSIONS.includes(extension)) {
    return say`iHub does not read this file type as knowledge (pictures only with text recognition switched on). Save it as PDF, .docx, .xlsx, .pptx or text and add it to the project.`;
  }
  if (bytes.length > MAX_FILE_BYTES) {
    return say`Larger than 20 MB, the default limit for one file in an iHub project. Raise the limit or split the file.`;
  }
  const starts = (...codes) => codes.every((code, index) => bytes[index] === code);
  const isPdf = starts(0x25, 0x50, 0x44, 0x46, 0x2d);
  const isPackage = starts(0x50, 0x4b);
  if (extension === '.pdf' ? !isPdf : PACKAGES.has(extension) && !isPackage && !isPdf) {
    return say`The file is damaged or not what its ending ${extension} says. Open it, save it again and add it to the project.`;
  }
  if (extension === '.pdf' || extension === '.msg' || PACKAGES.has(extension)) return '';
  return isReadable(bytes, encodingOf(bytes))
    ? ''
    : say`The file is not saved as UTF-8, so iHub refuses it. Save it as UTF-8 and add it to the project.`;
}

/** Bytes that stand for nothing in Windows-1252, or are no text: another encoding, or no text file. */
const NOT_WINDOWS_TEXT = /[\u0000-\u0008\u000b\u000e-\u001f\u007f\u0081\u008d\u008f\u0090\u009d]/;

/**
 * A text file of an older Windows program, as UTF-8; `null` when the file is
 * no such text or needs no help. iHub refuses any other encoding.
 */
function windowsText(name, bytes) {
  const extension = extensionOf(name);
  const isText =
    KNOWLEDGE_EXTENSIONS.includes(extension) &&
    !['.pdf', '.msg'].includes(extension) &&
    !PACKAGES.has(extension);
  if (!isText || encodingOf(bytes) !== 'utf-8' || isReadable(bytes, 'utf-8')) return null;
  const text = new TextDecoder('windows-1252').decode(bytes);
  return NOT_WINDOWS_TEXT.test(text) ? null : new TextEncoder().encode(text);
}

/**
 * Whether a PDF seems to hold pictures of pages only: it has pictures, and
 * neither names a font nor carries one. In newer files the names can be in a
 * packed part nobody can read here; the fonts themselves never are.
 */
export function isPictureOnlyPdf(bytes) {
  const text = new TextDecoder('latin1').decode(bytes);
  if (!/\/Subtype\s*\/Image\b/.test(text)) return false;
  return !/\/Font(?![a-z])|\/Length1\b|\/(Type1C|CIDFontType0C|OpenType)\b/i.test(text);
}

/** The name of a file without folders and control characters. */
const safeFileName = name =>
  name
    .slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1)
    .replace(/\p{Cc}/gu, '')
    .replace(/^\.+$/, '') || 'file';

/** A name no other file of the project has: two of one name cannot be told apart. */
function freeFileName(name, files) {
  const taken = new Set(files.map(file => file.name.toLowerCase()));
  const ending = extensionOf(name);
  const stem = name.slice(0, name.length - ending.length);
  let free = name;
  for (let n = 2; taken.has(free.toLowerCase()); n += 1) free = `${stem} (${n})${ending}`;
  return free;
}

/** Leave out what iHub's app schema refuses: a localized text must not be empty. */
const localized = (language, text) => ({ [language]: text });

/** What became of a text that moves as it is, even with a key in it: a person has to look. */
function fateOf(texts, fate) {
  const strings = [];
  const visit = value => {
    if (typeof value === 'string') strings.push(value);
    else if (value !== null && typeof value === 'object') Object.values(value).forEach(visit);
  };
  visit(texts);
  if (!strings.some(text => maskText(text) !== text)) return fate;
  return {
    ...fate,
    outcome: 'manual',
    why: joined([
      say`This text seems to hold a key or a password. It is in iHub as it was, and people who use the app may get to see it. Take it out of the text, and replace the key where it is used.`,
      fate.why
    ])
  };
}

/** An installation ID: lower-case letters, digits and `-`, 48 at most. */
function instanceId(text, taken) {
  const base =
    slugifyAppId(text)
      .replace(/[._]+/g, '-')
      .slice(0, 44)
      .replace(/^-+|(?<!-)-+$/g, '') || 'action';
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
  const nameBefore = plainText(assistant.name).trim() || 'Imported assistant';
  const name = withoutReferences(nameBefore);
  const descriptionBefore = plainText(assistant.description).trim();
  const description = withoutReferences(descriptionBefore);
  const placeholders = assistant.placeholders || {};
  const original = plainText(assistant.instructions);
  const { text: instructions, fate: instructionsFate } = convertPlaceholders(
    original,
    placeholders,
    assistant.rewritten
  );
  const greetingBefore = plainText(assistant.greeting);
  const greeting = withoutReferences(greetingBefore);
  const id = uniqueAppId(slugifyAppId(name), appIds);
  appIds.add(id);

  const app = {
    id,
    name: localized(language, name),
    description: localized(language, description || name),
    color: '#4F46E5',
    icon: 'chat-bubbles',
    type: 'chat',
    // An assistant that was switched off in the old product stays off.
    enabled: assistant.enabled !== false
  };
  const resolveText = (slot, text, fate) => resolve(slot, fateOf(text, fate));
  resolveText('name', nameBefore, {
    outcome: 'moved',
    to: say`app › name`,
    proof: app.name[language],
    why: referencesWhy(nameBefore)
  });
  resolveText('description', descriptionBefore, {
    outcome: 'moved',
    to: say`app › description`,
    proof: app.description[language],
    why: referencesWhy(descriptionBefore)
  });

  if (instructions.trim()) {
    app.system = localized(language, instructions);
    resolveText('instructions', original, {
      outcome: 'moved',
      to: say`app › system`,
      proof: instructions,
      ...instructionsFate,
      ...(assistant.whyInstructions && {
        outcome: 'manual',
        why: joined([assistant.whyInstructions, instructionsFate?.why])
      })
    });
  } else {
    ledger.note({
      assistant: assistant.key,
      what: say`Instructions`,
      why:
        assistant.whyNoInstructions ||
        say`The export holds no instructions for this assistant. Without them it is a plain chat.`
    });
  }

  if (greeting.trim()) {
    app.greeting = { [language]: { title: name, subtitle: greeting } };
    resolveText('greeting', greetingBefore, {
      outcome: 'moved',
      to: say`app › greeting`,
      proof: greeting,
      why: referencesWhy(greetingBefore)
    });
    const shown = placeholdersIn(greeting, placeholders);
    if (shown.length > 0) {
      ledger.note({
        assistant: assistant.key,
        what: say`Placeholders in the greeting: ${shown.join(', ')}`,
        outcome: 'manual',
        why: say`iHub shows a greeting as it is written and fills nothing in. Reword it without them.`
      });
    }
  }

  const isStarter = starter => plainText(starter?.text).trim() !== '';
  const starters = (assistant.starters || []).filter(isStarter).map(({ title, text }) => ({
    title: withoutReferences(plainText(title)),
    text: convertPlaceholders(plainText(text), placeholders).text
  }));
  if (starters.length > 0) {
    app.starterPrompts = starters.map(starter => ({
      title: localized(language, starter.title.trim() || short(starter.text)),
      message: localized(language, starter.text)
    }));
  }
  (assistant.starters || []).forEach((starter, index) =>
    resolveText(
      `starter:${index}`,
      [plainText(starter?.title), plainText(starter?.text)],
      isStarter(starter)
        ? {
            outcome: 'moved',
            to: say`app › starterPrompts`,
            proof: plainText(starter.text),
            ...convertPlaceholders(plainText(starter.text), placeholders).fate
          }
        : { outcome: 'lost', why: say`It holds no text iHub could offer.` }
    )
  );

  const oldModel = plainText(assistant.model);
  if (oldModel) {
    const model = Object.hasOwn(models, oldModel) ? models[oldModel] : '';
    if (model) app.preferredModel = model;
    resolve(
      'model',
      model
        ? { outcome: 'changed', to: say`app › preferredModel`, why: say`Runs on ${model} in iHub.` }
        : {
            outcome: 'manual',
            why: say`It ran on ${oldModel}. In iHub it uses the default model until someone picks one.`
          }
    );
  }
  resolve('temperature', {
    outcome: 'lost',
    why: say`An iHub app has no temperature; the model decides.`
  });

  if (THINKING_LEVELS.has(assistant.thinkingLevel)) {
    app.thinking = { enabled: true, level: assistant.thinkingLevel };
    resolve('thinkingLevel', {
      outcome: 'changed',
      to: say`app › thinking`,
      why: say`Set to the same level. It works only with a model that can think.`
    });
  } else {
    resolve('thinkingLevel', {
      outcome: 'manual',
      why: say`It was "${plainText(assistant.thinkingLevel)}", which iHub does not have. Choose a level in the app editor.`
    });
  }

  const capabilities = assistant.capabilities || {};
  if (capabilities.webSearch) {
    app.websearch = { enabled: true, provider: 'auto', enabledByDefault: true };
  }
  // Data analysis needs files, unless the export says that people could attach none.
  if (capabilities.fileUpload ?? capabilities.codeInterpreter) {
    app.upload = {
      enabled: true,
      allowMultiple: true,
      fileUpload: { enabled: true, supportedFormats: [...UPLOAD_FORMATS] },
      imageUpload: { enabled: capabilities.imageUpload !== false }
    };
  }
  for (const [capability, on] of Object.entries(capabilities)) {
    if (capability === 'imageUpload' && on && !app.upload) {
      resolve('capability:imageUpload', {
        outcome: 'changed',
        why: say`The app takes no files, so it takes no pictures either.`
      });
      continue;
    }
    resolve(
      `capability:${capability}`,
      on
        ? (Object.hasOwn(CAPABILITY_RESULT, capability) && CAPABILITY_RESULT[capability]) || {
            outcome: 'lost',
            why: say`iHub has no counterpart.`
          }
        : {
            outcome: 'info',
            why:
              capability === 'imageGeneration'
                ? say`Switched off in the export. In iHub an app makes pictures only if its model does.`
                : say`Switched off in the export, and off in iHub.`
          }
    );
  }

  // A project name has 200 characters at most.
  const project = { name: `${cut(name, 190)} (files)`, files: [], links: [] };
  (assistant.files || []).forEach((file, index) => {
    const slot = `file:${index}`;
    const original = plainText(file.name) || 'file';
    const fileName = freeFileName(withoutReferences(safeFileName(original)), project.files);
    if (!file.bytes) {
      resolve(slot, {
        outcome: 'lost',
        why:
          file.why ||
          say`The export names this file but does not contain it. Add it by hand to the project "${project.name}".`
      });
      return;
    }
    const reread = windowsText(fileName, file.bytes);
    const bytes = reread || file.bytes;
    const problem = knowledgeProblem(fileName, bytes);
    if (problem) {
      resolve(slot, { outcome: 'lost', why: problem });
      return;
    }
    project.files.push({ name: fileName, bytes, slot });
    const to = say`project › ${fileName}`;
    if (project.files.length > MAX_PROJECT_FILES) {
      resolve(slot, {
        outcome: 'manual',
        to,
        why: say`An iHub project takes ${MAX_PROJECT_FILES} files by default. An admin has to raise the limit first.`
      });
      return;
    }
    const isPdf = extensionOf(fileName) === '.pdf';
    if (isPdf && isPictureOnlyPdf(file.bytes)) {
      resolve(slot, {
        outcome: 'manual',
        to,
        why: joined([
          say`This PDF seems to hold only pictures of pages, such as a scan, and no text. iHub finds nothing in it unless an admin switches on text recognition. Or replace it with a PDF that has text.`,
          file.why
        ])
      });
      return;
    }
    const why = joined([
      file.why,
      reread &&
        say`The file was not saved as UTF-8. It was read as Windows-1252, the usual one in Western Europe, and is saved as UTF-8 now. Check umlauts and special characters.`,
      fileName !== original && say`The file is now called ${fileName}.`,
      !isPdf &&
        bytes.length > MAX_TEXT_BYTES &&
        !PACKAGES.has(extensionOf(fileName)) &&
        say`iHub keeps the first 10 million characters of a file.`
    ]);
    resolve(slot, {
      outcome: file.todo ? 'manual' : why ? 'changed' : 'moved',
      to,
      why:
        why ||
        (isPdf
          ? say`iHub reads the text of a PDF. Scanned pages need text recognition, which an admin can switch on.`
          : ''),
      proof: fingerprint(bytes)
    });
  });
  (assistant.links || []).forEach((link, index) => {
    project.links.push({ ...withoutReferencesIn(link), slot: `link:${index}` });
    resolve(`link:${index}`, {
      outcome: 'changed',
      to: say`project › web page`,
      why: say`iHub reads this page itself. It must be reachable from the iHub server.`
    });
  });
  const hasProject = project.files.length > 0 || project.links.length > 0;
  if (hasProject) {
    // Files the old product put into every request in full stay that way.
    const whole = assistant.files?.length > 0 && assistant.files.every(file => file.inPrompt);
    app.projects = [{ id: `${id.slice(0, 44)}-files`, mode: whole ? 'context' : 'auto' }];
  }

  const integrations = [];
  (assistant.actions || []).forEach((action, index) => {
    const slot = `action:${index}`;
    const prepared = prepareOpenApi(action.openapi, parse);
    if (prepared.problem) {
      resolve(slot, { outcome: 'lost', why: prepared.problem });
      resolve(`${slot}:auth`, { outcome: 'lost', why: say`The tool it belongs to was not moved.` });
      return;
    }
    const stated = action.auth || { type: 'unknown' };
    const auth =
      stated.type === 'header' && !HEADER_NAME.test(plainText(stated.header))
        ? { type: 'unknown' }
        : stated;
    const createdIds = prepared.groups.map((group, position) => {
      const host = position === 0 ? '' : new URL(group.url).hostname;
      const baseName = plainText(action.name) || `${id}-action`;
      const integrationName = host && host !== baseName ? `${baseName} (${host})` : baseName;
      const integrationId = instanceId(host || baseName, integrationIds);
      // The first keeps the slot of the claim; each other one gets lines of its own.
      const own = position === 0 ? slot : `${slot}:host:${position}`;
      integrations.push({
        instanceId: integrationId,
        name: localized(language, withoutReferences(integrationName)),
        slot: own,
        source: 'openapi',
        auth: AUTH_KIND[auth.type]
          ? {
              mode: 'service-account',
              kind: AUTH_KIND[auth.type],
              ...(auth.header && auth.type === 'header' && { header: auth.header })
            }
          : { mode: 'none' },
        openapi: {
          document: prepared.document,
          ...(group.baseUrl && { baseUrl: group.baseUrl })
        },
        actions: group.actions.map(({ method: _method, path: _path, description, ...rest }) => ({
          ...rest,
          // The builder takes 4,000 characters; the full text stays in the API description.
          ...(description && { description: localized(language, cut(description, 4000)) })
        })),
        signIn: auth
      });
      app.integrations = {
        ...app.integrations,
        [integrationId]: { actions: group.actions.map(({ name }) => name), required: false }
      };
      if (position > 0) {
        const about = { assistant: assistant.key, slot: own };
        const to = say`integration › ${integrationId}`;
        const actionNames = group.actions.map(({ operationId }) => operationId).join(', ');
        ledger.note({
          ...about,
          what: say`Action ${baseName} at ${host}`,
          outcome: 'changed',
          to,
          why: say`An integration in iHub has one server address. These actions name ${group.url}, so they are in an integration of their own: ${cut(actionNames, 1000)}.`
        });
        const signIn = authResult(auth);
        if (auth.type !== 'none') {
          ledger.note({
            ...about,
            slot: `${own}:auth`,
            what: say`Sign-in of ${baseName} at ${host}`,
            ...signIn
          });
        }
      }
      return integrationId;
    });
    const [integrationId] = createdIds;
    const changes = [
      ...prepared.changes.map(change => say`${change}.`),
      ...(action.why ? [action.why] : [])
    ];
    if (createdIds.length > 1) {
      changes.push(
        say`Its actions name ${createdIds.length} server addresses, so it is now ${createdIds.length} integrations: ${createdIds.join(', ')}.`
      );
    }
    if (
      action.asksFirst === false &&
      prepared.actions.some(({ approval }) => approval !== 'never')
    ) {
      changes.push(
        say`It ran without asking. In iHub, a person confirms every call that changes data, until an admin switches that off.`
      );
    }
    resolve(
      slot,
      changes.length > 0
        ? {
            outcome: prepared.hadKey ? 'manual' : 'changed',
            to: say`integration › ${integrationId}`,
            why: joined(changes)
          }
        : {
            outcome: 'moved',
            to: say`integration › ${integrationId}`,
            proof: ledgerProof(action.openapi, prepared.document, parse)
          }
    );
    resolve(`${slot}:auth`, authResult(auth));
  });

  (assistant.mcpServers || []).forEach((server, index) => {
    const integrationId = instanceId(server.name || `${id}-tools`, integrationIds);
    // A reader that knows of the key has a line of its own for it.
    const stated = plainText(server.url);
    const withoutKey = addressWithoutKey(stated);
    const address = withoutReferences(withoutKey);
    integrations.push({
      instanceId: integrationId,
      name: localized(language, withoutReferences(server.name || integrationId)),
      slot: `mcp:${index}`,
      source: 'mcp',
      auth: { mode: 'none' },
      mcp: { transport: server.transport || 'streamableHttp', url: address },
      actions: [],
      signIn: server.auth || { type: 'unknown' }
    });
    app.integrations = { ...app.integrations, [integrationId]: { required: false } };
    resolve(`mcp:${index}`, {
      outcome: 'manual',
      to: say`integration › ${integrationId}`,
      why: joined([
        say`The server address moved. An admin has to connect it once, sign in and pick its actions.`,
        withoutKey !== stated &&
          say`The address held a part that may be a key. The connection has it without that part, so an admin has to enter it again.`,
        referencesWhy(withoutKey),
        server.why
      ])
    });
  });

  if (assistant.variables?.length > 0) {
    const names = new Set();
    app.variables = withoutReferencesIn(assistant.variables).map(variable => {
      const base =
        plainText(variable.name)
          .replace(/[^A-Za-z0-9_-]+/g, '_')
          .replace(/^[^A-Za-z_]+/, '') || 'field';
      let safe = base;
      for (let n = 2; names.has(safe); n += 1) safe = `${base}_${n}`;
      names.add(safe);
      const options = (variable.options || []).map(plainText).filter(Boolean);
      const defaultValue = [variable.defaultValue].flat().map(plainText).filter(Boolean).join(', ');
      return {
        name: safe,
        label: localized(language, plainText(variable.label) || plainText(variable.name) || safe),
        type: options.length
          ? 'select'
          : VARIABLE_TYPES.has(variable.type)
            ? variable.type
            : 'string',
        required: Boolean(variable.required),
        ...(plainText(variable.description) && {
          description: localized(language, plainText(variable.description))
        }),
        ...(plainText(variable.placeholder) && {
          placeholder: localized(language, plainText(variable.placeholder))
        }),
        ...(defaultValue && { defaultValue: localized(language, defaultValue) }),
        ...(options.length > 0 && {
          predefinedValues: options.map(value => ({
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
      resolveText(`variable:${index}`, variable, {
        outcome: 'changed',
        to: say`app › variables › ${app.variables[index].name}`,
        why: joined([
          variable.why || say`Now an input field of the app.`,
          referencesWhy(JSON.stringify(variable))
        ])
      })
    );
  }

  (assistant.helpers || []).forEach((helper, index) =>
    resolve(`helper:${index}`, {
      outcome: 'lost',
      why: say`This tool does not connect the two in iHub. "${helper.name}" is ${helper.key ? say`imported as an app of its own` : say`not in this export`}.`
    })
  );
  resolve('access', {
    outcome: 'manual',
    why: say`Who may use it is set per group in iHub. Before: ${assistant.access || say`this importer did not find it`}.`
  });

  // Texts put together above can hold a reference that none of their parts had.
  const texts = { name: project.name, links: project.links };
  const made = { app, integrations, texts };
  const clean = withoutReferencesIn(made);
  const references = referenceChanges(made);
  if (references) {
    ledger.note({
      assistant: assistant.key,
      what: say`Texts put together from several parts`,
      outcome: 'changed',
      why: say`iHub would fill this in with a setting of its own server, so it now has a space: ${references}.`
    });
  }

  return {
    key: assistant.key,
    product: assistant.product,
    name: assistant.name || '',
    model: assistant.model || '',
    app: clean.app,
    project: hasProject ? { ...project, ...clean.texts } : null,
    integrations: clean.integrations,
    pastAnswers: pastAnswersOf(assistant, clean.app)
  };
}

/** The past answers, with what was filled into a form under the names the fields have in the app. */
function pastAnswersOf({ pastAnswers = [], variables = [] }, app) {
  const names = new Map(variables.map(({ name }, index) => [name, app.variables[index].name]));
  return pastAnswers.map(past =>
    past.variables
      ? {
          ...past,
          variables: Object.fromEntries(
            Object.entries(past.variables)
              .filter(([name]) => names.has(name))
              .map(([name, value]) => [names.get(name), value])
          )
        }
      : past
  );
}

/** The original form of an unchanged document, so that the ledger compares like with like. */
function ledgerProof(raw, document, parse) {
  if (typeof raw !== 'string') return document;
  return JSON.stringify(parse(raw)) === JSON.stringify(document) ? raw : document;
}

/** What the report says about the sign-in of a tool. */
export function authResult(auth) {
  switch (auth.type) {
    case 'none':
      return { outcome: 'moved', to: say`integration › sign-in`, why: say`No sign-in needed.` };
    case 'oauth-user':
      return {
        outcome: 'lost',
        why: say`Each person signed in to this service. iHub offers that for MCP servers only; here an admin can connect one shared account. If the export holds OAuth settings, they have lines of their own: enter them again.`
      };
    case 'unknown':
      return {
        outcome: 'manual',
        why: say`This importer did not find how to sign in. An admin has to look it up and enter it.`
      };
    default:
      return {
        outcome: 'manual',
        to: say`integration › sign-in`,
        why: say`The kind of sign-in moved${auth.header ? ` (${auth.header})` : ''}. Keys are never taken over, so an admin has to enter it once.`
      };
  }
}
