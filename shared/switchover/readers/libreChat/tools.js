// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { asText, pointer } from '../../ledger.js';
import {
  OFF,
  addressOf,
  claim,
  inWords,
  info,
  isSecret,
  lost,
  manual,
  settle,
  settleByRules,
  settleSame
} from './fates.js';
import { RESOURCES } from './files.js';
import { readMcpTool } from './mcp.js';
import { isEmpty, isObject, isText, listOf } from './values.js';

/**
 * Tools and actions of an agent.
 *
 * @module shared/switchover/readers/libreChat/tools
 */

export const withoutScheme = domain => asText(domain || '').replace(/^https?:\/\//i, '');

/** The start of a host, from the ten base64 characters LibreChat keeps of it. */
function decodeDomain(encoded) {
  if (encoded.includes('---') || encoded.includes('.')) return encoded.replace(/---/g, '.');
  try {
    const text = globalThis.atob(encoded.slice(0, encoded.length - (encoded.length % 4 === 1)));
    return /^[\w.-]+$/.test(text) ? `${text}…` : encoded;
  } catch {
    return encoded;
  }
}

/** The names LibreChat gives the operations of an API description. */
function operationNames(files, spec) {
  const names = new Set();
  try {
    const document = typeof spec === 'string' ? files.parseYaml(spec) : spec;
    for (const [path, item] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(item)) {
        if (!/^(get|put|post|delete|options|head|patch|trace)$/.test(method)) continue;
        names.add(operation.operationId || `${method}_${path}`.replace(/[^a-zA-Z0-9_-]/g, ''));
      }
    }
  } catch {
    return null;
  }
  return names;
}

/** Whether a person had to agree before one of its tools ran. */
const asksApproval = ({ tool_options: options }) =>
  isObject(options) &&
  Object.values(options).some(one => ['ask', 'chat', 'always'].includes(one?.approval_mode));

export function readActions(context, assistant, main) {
  const { files, of } = context;
  const agent = main.value;
  const names = listOf(agent.actions);
  const byId = new Map(
    names.filter(isText).map(name => [name.slice(name.lastIndexOf('_action_') + 8), name])
  );
  assistant.actionLinks = [];

  const add = (found, domainKey) => {
    // The list of the server and the collection can both hold it.
    const best = found.find(({ value }) => !isEmpty(value.metadata.raw_spec)) || found[0];
    const records = [best, ...found.filter(record => record !== best)];
    const { value } = best;
    const { metadata } = value;
    const index = assistant.actions.length;
    const slot = `action:${index}`;
    const name = withoutScheme(metadata.domain) || `Action ${index + 1}`;
    const what = say`Action ${name}`;
    assistant.actions.push({
      name,
      openapi: isEmpty(metadata.raw_spec) ? null : metadata.raw_spec,
      auth: actionAuth(metadata.auth),
      // Unless a tool is set to ask, LibreChat runs every call at once.
      ...(!asksApproval(agent) && { asksFirst: false })
    });
    assistant.actionLinks.push({
      slot,
      name,
      what,
      domainKey,
      operations: operationNames(files, metadata.raw_spec),
      seen: new Set()
    });
    for (const record of records) {
      record.used = true;
      record.owner ??= assistant;
      if (record !== best)
        settleSame(context, assistant, record, best, say`Second copy of ${what}`);
      claimAction(context, assistant, record, slot, what, name);
    }
    if (isEmpty(metadata.auth)) {
      context.ledger.note({
        assistant: assistant.key,
        what: say`Sign-in of ${name}`,
        outcome: 'manual',
        why: say`This importer did not find how to sign in. An admin has to look it up and enter it.`
      });
    }
    return slot;
  };

  names.forEach((name, index) => {
    if (!isText(name)) return;
    const id = name.slice(name.lastIndexOf('_action_') + 8);
    const domainKey = name.slice(0, name.lastIndexOf('_action_'));
    const records = of.action.filter(({ value }) => value.action_id === id);
    if (records.length > 0) {
      const slot = add(records, domainKey);
      claim(
        context,
        assistant,
        main,
        `/actions/${index}`,
        slot,
        assistant.actionLinks.at(-1).what,
        { reference: true }
      );
      return;
    }
    settle(
      context,
      assistant,
      main,
      `/actions/${index}`,
      lost(
        say`Action ${decodeDomain(domainKey)}`,
        say`The export names this tool but does not hold its API description. Add the list of actions (/api/agents/actions, or the "actions" collection) and import again.`
      )
    );
  });
  // A list or a view-only record does not name its actions; the actions name the agent.
  if (!('actions' in agent)) {
    const own = of.action.filter(
      ({ value }) => value.agent_id === assistant.key && !byId.has(value.action_id)
    );
    for (const id of new Set(own.map(({ value }) => value.action_id))) {
      add(
        own.filter(({ value }) => value.action_id === id),
        null
      );
    }
  }
}

function actionAuth(auth) {
  if (!isObject(auth)) return { type: 'unknown' };
  if (auth.type === 'none') return { type: 'none' };
  if (auth.type === 'oauth') {
    return { type: 'oauth-user' };
  }
  if (auth.type === 'service_http') {
    if (auth.authorization_type === 'custom') {
      return { type: 'header', header: auth.custom_auth_header || 'X-API-Key' };
    }
    if (auth.authorization_type === 'basic' || auth.authorization_type === 'bearer') {
      return { type: auth.authorization_type };
    }
  }
  return { type: 'unknown' };
}

function claimAction(context, assistant, record, slot, what, name) {
  const at = '/metadata';
  settleSecrets(context, assistant, record, name);
  const { auth, oauth_client_id: clientId, oauth_client_secret: secret } = record.value.metadata;
  if (auth?.type === 'oauth' && isEmpty(clientId) && isEmpty(secret)) {
    context.ledger.note({
      assistant: assistant.key,
      what: say`OAuth client of ${name}`,
      outcome: 'manual',
      why: say`LibreChat leaves the client ID and the client secret out of this export. Take them from the service itself, or register iHub there as a new client.`
    });
  }
  claim(context, assistant, record, `${at}/raw_spec`, slot, what);
  claim(context, assistant, record, `${at}/domain`, slot, what, { reference: true });
  for (const key of ['type', 'authorization_type', 'custom_auth_header']) {
    claim(
      context,
      assistant,
      record,
      `${at}/auth/${key}`,
      `${slot}:auth`,
      say`Sign-in of ${name}`,
      {
        reference: true
      }
    );
  }
  for (const key of [
    'authorization_url',
    'client_url',
    'scope',
    'token_exchange_method',
    'authorization_content_type'
  ]) {
    settleSignIn(context, assistant, record, `${at}/auth/${key}`, name);
  }
  settle(
    context,
    assistant,
    record,
    `${at}/privacy_policy_url`,
    lost(
      say`Privacy policy of ${name}`,
      say`An iHub integration has no field for it. Keep the address in your own records.`
    )
  );
  settleByRules(context, record, ACTION_RULES, assistant);
}

const SIGN_IN_FIELD = {
  authorization_url: say`address where people sign in`,
  client_url: say`address for tokens`,
  token_url: say`address for tokens`,
  revocation_endpoint: say`address to end a sign-in`,
  redirect_uri: say`address after the sign-in`,
  scope: say`rights it asks for`,
  scopes: say`rights it asks for`,
  token_exchange_method: say`how it asks for a token`,
  authorization_content_type: say`format of the request`,
  client_id: say`client ID`,
  source: say`who enters the key`,
  authorization_type: say`kind of key`,
  custom_header: say`name of the header`
};

/** One setting of a sign-in: an admin has to type it again, so the line holds its value. */
export function settleSignIn(context, assistant, record, at, name, more = '') {
  const value = context.ledger.valueAt(record.path, record.at + at);
  if (isEmpty(value)) return;
  // An entry of a list is named after the list.
  const key = at.split('/').findLast(name => !/^\d+$/.test(name));
  const secret = isSecret(`/${key}`, value) || /Preview$/.test(key);
  const about = Object.hasOwn(SIGN_IN_FIELD, key) ? say`${SIGN_IN_FIELD[key]} (${key})` : key;
  const url = typeof value === 'string' ? addressOf(value) : { hidden: false };
  settle(context, assistant, record, at, {
    ...manual(
      say`Sign-in of ${name}: ${about}`,
      secret
        ? say`LibreChat keeps this key for its own server. An admin has to enter it in iHub.${more}`
        : say`It was ${inWords('', url.hidden ? url.url : value)}.${
            url.hidden ? say` The rest of the address may hold a key and is left out here.` : ''
          } An admin needs it to set up the sign-in again.${more}`
    ),
    secret: secret || url.hidden
  });
}

const ACTION_RULES = Object.fromEntries(
  ['_id', '__v', 'action_id', 'agent_id', 'type', 'user', 'tenantId', 'createdAt', 'updatedAt'].map(
    key => [key, () => info(say`Bookkeeping of the action`)]
  )
);
ACTION_RULES.version = () => info(say`Bookkeeping of the action`);

export function settleSecrets(context, assistant, record, name) {
  for (const key of ['api_key', 'oauth_client_id', 'oauth_client_secret']) {
    settle(context, assistant, record, `/metadata/${key}`, {
      ...manual(
        say`Key of ${name} (${key})`,
        say`LibreChat stores it encrypted for its own server, so nobody else can read it. An admin has to enter it once in iHub.`
      ),
      secret: true
    });
  }
}

const IMAGE_TOOL = /^(dalle|image_gen_oai|image_edit_oai|gemini_image_gen|stable-diffusion|flux)$/;
const SEARCH_TOOL =
  /^(web_search|google|tavily_search_results_json|tavily_search|traversaal_search)$/;
const OTHER_TOOL = {
  calculator: say`iHub has no calculator for an app. The model calculates by itself and can make mistakes with large numbers.`,
  memory: say`What the assistant remembered about people is not in an export, and an app starts without it.`,
  ask_user_question: say`It asked people with buttons. In iHub the model asks in its answer.`
};

export function readTools(context, assistant, record) {
  const { tools } = record.value;
  listOf(tools).forEach((tool, index) => {
    if (!isText(tool)) return;
    readTool(context, assistant, record, `/tools/${index}`, tool);
  });
  for (const { what, operations, seen } of assistant.actionLinks || []) {
    const off = [...(operations || [])].filter(name => !seen.has(name));
    // Without the list of tools nobody can tell which operations were on.
    if (seen.size > 0 && off.length > 0) {
      context.ledger.note({
        assistant: assistant.key,
        what: say`${what}: ${off.join(', ')}`,
        outcome: 'manual',
        why: say`The API offers this too, but the assistant could not use it. The app can: switch it off in the app editor.`
      });
    }
  }
  const options = record.value.tool_options;
  if (!isObject(options)) return;
  for (const [tool, settings] of Object.entries(options)) {
    if (!isObject(settings)) continue;
    const at = `/tool_options${pointer(tool)}`;
    settle(
      context,
      assistant,
      record,
      `${at}/defer_loading`,
      info(
        say`Late loading of ${tool}`,
        say`Decides when the model reads the description of the tool.`
      )
    );
    settle(
      context,
      assistant,
      record,
      `${at}/describe_intent`,
      info(say`Display of ${tool}`, say`Decides what people see while the tool runs.`)
    );
    for (const key of ['allowed_callers', 'run_in_background']) {
      const value = settings[key];
      settle(
        context,
        assistant,
        record,
        `${at}/${key}`,
        value === false
          ? info(say`How ${tool} may run (${key})`, OFF)
          : lost(
              say`How ${tool} may run (${key})`,
              say`It was ${inWords('', value ?? '')}. iHub decides itself how a tool runs.`
            )
      );
    }
    settle(
      context,
      assistant,
      record,
      `${at}/approval_mode`,
      settings.approval_mode === 'allow'
        ? info(
            say`Approval of ${tool}: allow`,
            say`It ran without asking. iHub asks before a tool changes data.`
          )
        : manual(
            say`Approval of ${tool}: ${inWords('', settings.approval_mode ?? '')}`,
            say`A person had to agree before the tool ran. iHub asks before a tool changes data. Check the setting of each action if it must ask at other times too.`
          )
    );
    settle(
      context,
      assistant,
      record,
      `${at}/approval_revision`,
      info(say`Approval of ${tool}: version of the setting`)
    );
    settle(
      context,
      assistant,
      record,
      `${at}/limits`,
      lost(say`Limits of ${tool}`, say`iHub has limits of its own for scheduled tasks.`)
    );
  }
}

export function readTool(context, assistant, record, at, tool) {
  const capability = (name, what) => {
    assistant.capabilities[name] = true;
    claim(context, assistant, record, at, `capability:${name}`, what, { reference: true });
  };
  const fate = value => settle(context, assistant, record, at, value);
  const filesFor = use => assistant.files.filter(file => file.use === use);

  if (tool === 'file_search') {
    const searched = filesFor(RESOURCES.file_search);
    if (assistant.partial || (searched.length > 0 && !searched.some(({ bytes }) => bytes))) {
      return fate(
        lost(
          say`Search in files`,
          say`The files it searched are not in the export. iHub searches the project of the app as soon as they are there.`
        )
      );
    }
    if (searched.length === 0) return capability('fileUpload', say`Search in attached files`);
    return fate({
      what: say`Search in files`,
      outcome: 'changed',
      to: say`app › projects`,
      why: say`iHub searches the files too, with its own search. It can find other passages.`
    });
  }
  if (tool === 'context' || tool === 'ocr') {
    if (filesFor(RESOURCES.context).length === 0) {
      return capability('fileUpload', say`Reading of attached files`);
    }
    return fate(
      info(say`Reading of whole files`, say`Goes with the files that are listed one by one.`)
    );
  }
  if (tool === 'execute_code') return capability('codeInterpreter', say`Code interpreter`);
  if (SEARCH_TOOL.test(tool)) return capability('webSearch', say`Web search (${tool})`);
  if (IMAGE_TOOL.test(tool)) return capability('imageGeneration', say`Image generation (${tool})`);

  const cut = tool.lastIndexOf('_action_');
  const links = assistant.actionLinks || [];
  const domainKey = tool.slice(cut + 8);
  const operation = tool.slice(0, cut);
  if (cut > 0 && (!tool.includes('_mcp_') || links.some(link => link.domainKey === domainKey))) {
    // Two hosts can share the cut-off name, so the operation decides.
    const candidates = links.filter(
      link => link.domainKey === domainKey || link.domainKey === null
    );
    const link =
      candidates.find(({ operations }) => operations?.has(operation)) ||
      candidates.find(({ operations }) => !operations);
    if (link) {
      link.seen.add(operation);
      claim(context, assistant, record, at, link.slot, link.what, { reference: true });
      return undefined;
    }
    return fate(
      lost(
        say`Tool ${operation} of ${candidates[0]?.name || decodeDomain(domainKey)}`,
        candidates.length > 0
          ? say`The API description in the export has no operation with this name.`
          : say`The export names this tool but does not hold its API description. Add the list of actions (/api/agents/actions, or the "actions" collection) and import again.`
      )
    );
  }
  if (tool.includes('_mcp_')) return readMcpTool(context, assistant, record, at, tool);
  return fate(
    lost(
      say`Tool ${tool}`,
      (Object.hasOwn(OTHER_TOOL, tool) && OTHER_TOOL[tool]) ||
        say`It is built into LibreChat, and iHub has no tool of that name.`
    )
  );
}
