// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { joined, say } from '../../messages.js';
import { canonical, leavesOf, plainText, pointer } from '../../ledger.js';
import {
  OFF,
  addressOf,
  claim,
  hidesKey,
  info,
  lost,
  manual,
  settle,
  settleByRules,
  settleMany
} from './fates.js';
import { isHarmless } from './settings.js';
import { settleSignIn } from './tools.js';
import { isEmpty, isObject, isText, listNames, listOf, textOf, unescapeKey } from './values.js';

/**
 * MCP servers and the tools an agent uses from them.
 *
 * @module shared/switchover/readers/libreChat/mcp
 */

export const mcpName = ({ value, at }) =>
  textOf(value.serverName) || unescapeKey(at.slice(at.lastIndexOf('/') + 1));

/** The form of a server's name in the name of a tool. */
const normalizedName = name => name.replace(/[^a-zA-Z0-9_.-]/g, '_').replace(/^_+|(?<!_)_+$/g, '');
const isServerNamed = server => record =>
  [mcpName(record), record.value.normalizedServerName, normalizedName(mcpName(record))].includes(
    server
  );

/** `tool_mcp_server` in two: both halves can hold the divider, so a known server name decides. */
function splitMcpTool(context, tool) {
  const known = context.of.mcp
    .flatMap(record => [mcpName(record), normalizedName(mcpName(record))])
    .filter(name => name && tool.endsWith(`_mcp_${name}`))
    .sort((a, b) => b.length - a.length)[0];
  const cut = known ? tool.length - known.length - 5 : tool.lastIndexOf('_mcp_');
  return { part: tool.slice(0, cut), server: tool.slice(cut + 5) };
}

const mcpToolsOf = (context, value) =>
  listOf(value.tools)
    .filter(tool => isText(tool) && tool.includes('_mcp_'))
    .map(tool => splitMcpTool(context, tool));

/** Who uses a server, and which tools of it: its settings stand in the export only once. */
export function collectUsers(context, groups) {
  context.mcpUsers = new Map();
  for (const [id, { main }] of groups) {
    for (const { server, part } of mcpToolsOf(context, main.value)) {
      const users = context.mcpUsers.get(server) || new Map();
      context.mcpUsers.set(server, users);
      const user = users.get(id) || { name: context.names.get(id) || id, tools: [] };
      user.tools.push(part);
      users.set(id, user);
    }
  }
}

export function readMcpTool(context, assistant, record, at, tool) {
  const { part, server } = splitMcpTool(context, tool);
  const what = /^sys__/.test(part)
    ? say`MCP server ${server} (all tools)`
    : say`MCP server ${server}, tool ${part}`;
  assistant.mcpSlots ??= new Map();
  if (!assistant.mcpSlots.has(server)) {
    assistant.mcpSlots.set(server, addMcpServer(context, assistant, server));
  }
  const slot = assistant.mcpSlots.get(server);
  if (typeof slot === 'string') {
    claim(context, assistant, record, at, slot, what, { reference: true });
  } else settle(context, assistant, record, at, lost(what, slot));
}

/** Without edit rights the tools are left out, and only this list names the servers. */
export function noteServerNames(context, assistant, main) {
  const known = new Set(
    mcpToolsOf(context, main.value).map(({ server }) => normalizedName(server))
  );
  listOf(main.value.mcpServerNames).forEach((name, index) => {
    if (!isText(name)) return;
    settle(
      context,
      assistant,
      main,
      `/mcpServerNames/${index}`,
      known.has(normalizedName(name))
        ? info(say`Name of the MCP server ${name}`, say`Listed with the tools of the assistant.`)
        : lost(
            say`MCP server ${name}`,
            say`The assistant used this server, but its list of tools does not say which tools. Export the agent again as someone who may edit it, or connect the server in iHub by hand.`
          )
    );
  });
}

/** Fields of an MCP server with a line for each part, since an admin has to type them again. */
const SIGN_IN_GROUPS = ['oauth', 'apiKey', 'obo'];
/** Fields whose values can be keys. The line names what they are called. */
const HIDDEN_MCP_FIELDS = {
  headers: say`HTTP headers`,
  requestHeaders: say`HTTP headers of a single request`,
  oauth_headers: say`HTTP headers of the sign-in`,
  env: say`environment variables`,
  proxy: 'proxy'
};
const TECHNICAL_MCP_FIELDS = [
  'timeout',
  'initTimeout',
  'sseReadTimeout',
  'maxTimeout',
  'startup',
  'chatMenu',
  'iconPath',
  'resend',
  'protocol',
  'stderr',
  'fileTransfer',
  'omitEmptyOptionalArgs',
  'oauthRefreshWaitTimeout',
  'oauthRefreshCoordination',
  'oauthPersistenceWaitTimeout',
  'oauthPrompt'
];
/** What LibreChat found out by itself about a server. */
const FOUND_MCP_FIELDS = [
  'capabilities',
  'toolFunctions',
  'oauthToolCatalog',
  'oauthMetadata',
  'initDuration',
  'inspectionFailed',
  'requestScoped',
  'updatedAt',
  'createdAt',
  'dbId',
  'source',
  'author',
  'tenantId',
  'secretMarks',
  'storedProxy',
  'consumeOnly',
  'conveyedBy',
  'agentKey'
];

function mcpAuth(config) {
  if (config.oauth || config.requiresOAuth) return { type: 'oauth-user' };
  if (!config.apiKey) return { type: 'unknown' };
  const { authorization_type: type, custom_header: header } = config.apiKey;
  return type === 'basic' || type === 'bearer'
    ? { type }
    : { type: 'header', ...(isText(header) && { header }) };
}

/** An entry of a map holds the settings itself, a record of the database under `config`. */
function mcpConfig({ value }) {
  return isObject(value.config)
    ? { config: value.config, base: '/config' }
    : { config: value, base: '' };
}
const isRemote = ({ url, type }) => isText(url) && !/^wss?:/i.test(url) && type !== 'websocket';

/** The slot of the server, or the reason why it cannot move. */
function addMcpServer(context, assistant, server) {
  const { of, ledger } = context;
  const records = of.mcp.filter(isServerNamed(server));
  if (records.length === 0 && context.hasServerFile) {
    return say`The upload only names this server: its address is not in librechat.yaml, so it may have been set up in LibreChat itself. Add the "mcpservers" collection and import again, or connect the server in iHub by hand.`;
  }
  if (records.length === 0) {
    return say`The export names this server but does not hold its address. Add librechat.yaml or the "mcpservers" collection and import again, or connect the server in iHub by hand.`;
  }
  const best =
    records.find(record => isRemote(mcpConfig(record).config)) ||
    records.find(record => ['url', 'command'].some(key => isText(mcpConfig(record).config[key]))) ||
    records[0];
  const { config } = mcpConfig(best);
  const remote = isRemote(config);
  const index = assistant.mcpServers.length;
  const address = remote ? addressOf(config.url) : null;
  const reason =
    isText(config.url) || isText(config.command)
      ? say`This MCP server runs inside LibreChat or uses a kind of connection that iHub does not take over. An admin has to set it up in iHub.`
      : say`The export describes this server without its address, which LibreChat shows only to people who may edit the server. Export it again as an admin, or connect the server in iHub by hand.`;
  if (remote) {
    assistant.mcpServers.push({
      name: config.title || server,
      url: address.url,
      // Without a type, LibreChat takes a web address for the older SSE.
      transport: !config.type || config.type === 'sse' ? 'sse' : 'streamableHttp',
      auth: mcpAuth(config)
    });
  }
  const what = say`MCP server ${server}`;
  if (address?.hidden) {
    ledger.note({
      assistant: assistant.key,
      what: say`Key in the address of ${what}`,
      outcome: 'manual',
      why: say`The address held a part that may be a key. The app got it without that part. An admin has to add it in iHub.`
    });
  }
  const users = [...context.mcpUsers.get(server).values()];
  const about = {
    what,
    users,
    more: users.length > 1 ? say` It concerns ${listNames(users.map(({ name }) => name))}.` : ''
  };
  // The best record first, so that the others only add what it does not say.
  for (const record of [best, ...records.filter(other => other !== best)]) {
    record.used = true;
    record.owner ??= assistant;
    if (record !== best) settleSecondMcp(context, assistant, record, best, about);
    const { base } = mcpConfig(record);
    if (remote) {
      claim(context, assistant, record, `${base}/url`, `mcp:${index}`, what, {
        reference: true,
        secret: addressOf(ledger.valueAt(record.path, `${record.at}${base}/url`) || '').hidden
      });
      const title = textOf(ledger.valueAt(record.path, `${record.at}${base}/title`));
      const isFirst = claim(context, assistant, record, `${base}/title`, `mcp:${index}`, what, {
        reference: true
      });
      // The line on the value stands at the first assistant with this server.
      if (title && !isFirst && record === best) {
        ledger.note({
          assistant: assistant.key,
          slot: `mcp:${index}`,
          what: say`Title of ${what}: ${title}`,
          outcome: 'info',
          why: say`Another assistant uses the same server. The lines on its address and its settings stand there.`,
          file: record.path
        });
      }
      settle(
        context,
        assistant,
        record,
        `${base}/type`,
        info(say`Kind of connection`, say`Set in iHub too.`)
      );
    } else {
      settleMany(
        context,
        assistant,
        record,
        ['type', 'title', 'command', 'cwd', 'url'].map(key => base + pointer(key)),
        lost(what, reason)
      );
    }
    settleMcpSettings(context, users.length > 1 ? null : assistant, record, base, about);
  }
  return remote ? `mcp:${index}` : reason;
}

/** The same server in another file: what is the same is no news, another address is. */
function settleSecondMcp(context, assistant, record, best, { what }) {
  const { ledger } = context;
  const [first, second] = [mcpConfig(best), mcpConfig(record)];
  for (const [at, value] of leavesOf(second.config)) {
    if (isEmpty(value)) continue;
    const used = ledger.valueAt(best.path, best.at + first.base + at);
    if (canonical(used) === canonical(value)) {
      settle(context, assistant, record, second.base + at, {
        ...info(say`Second copy of ${what}`, say`The same is in ${best.path}.`),
        secret:
          hidesKey(at, value) ||
          ([...Object.keys(HIDDEN_MCP_FIELDS), 'args'].includes(at.split('/')[1]) &&
            !isHarmless(at, value))
      });
    } else if (at === '/url' && isText(first.config.url)) {
      settle(context, assistant, record, `${second.base}/url`, {
        ...lost(
          say`Another address of ${what}`,
          say`Two files give this server different addresses. The other one was used. Check which one is right.`
        ),
        secret: addressOf(value).hidden
      });
    }
  }
}

/** For the ledger: hide what is not known to be harmless, by its place below the server. */
const hidesUnless = (record, base) => (path, value) =>
  !isHarmless(path.slice(record.at.length + base.length), value);

function settleMcpSettings(context, assistant, record, base, about) {
  const { ledger } = context;
  const { config } = mcpConfig(record);
  const { what, more, users } = about;
  const one = (key, fate) => settle(context, assistant, record, base + pointer(key), fate);
  for (const key of SIGN_IN_GROUPS) {
    if (!isObject(config[key])) continue;
    for (const [at] of leavesOf(config[key])) {
      settleSignIn(context, assistant, record, `${base}/${key}${at}`, what, more);
    }
  }
  for (const [key, label] of Object.entries(HIDDEN_MCP_FIELDS)) {
    const value = ledger.valueAt(record.path, record.at + base + pointer(key));
    const names = isObject(value) ? say` Names: ${listNames(Object.keys(value))}.` : '';
    one(key, {
      ...manual(
        say`Settings of ${what}: ${label} (${key})`,
        say`They may hold keys, so only values that are none are shown.${names} An admin has to enter them in iHub.${more}`
      ),
      secret: hidesUnless(record, base)
    });
  }
  // The name of a script tells which server it is; any other argument can be a key.
  const argument = manual(
    say`Settings of ${what}: start arguments`,
    say`An argument can hold a key, so only the names of scripts are shown. An admin has to enter them in iHub.${more}`
  );
  listOf(config.args).forEach((value, index) =>
    settle(context, assistant, record, `${base}/args/${index}`, {
      ...argument,
      secret: !isHarmless(`/args/${index}`, value)
    })
  );
  one('args', { ...argument, secret: true });
  const personal = isObject(config.customUserVars)
    ? Object.entries(config.customUserVars).map(([key, entry]) => entry?.title || key)
    : [];
  one(
    'customUserVars',
    lost(
      say`Personal values of ${what}`,
      say`Each person entered a value of their own in LibreChat, for example a key: ${listNames(personal)}.${more}`
    )
  );
  one(
    'serverInstructions',
    config.serverInstructions === false
      ? info(say`Instructions of ${what}`, OFF)
      : manual(
          say`Instructions of ${what}`,
          config.serverInstructions === true
            ? say`LibreChat added the instructions the server sends to those of the assistant. Add them to the app by hand if you need them.${more}`
            : say`LibreChat added this text to the instructions of the assistant. Add it to the app by hand if you need it.${more}`
        )
  );
  one(
    'resolvedInstructions',
    manual(
      say`Text of the instructions of ${what}`,
      say`The text the server had sent. Add it to the app by hand if you need it.${more}`
    )
  );
  one(
    'requiresOAuth',
    config.requiresOAuth
      ? manual(
          say`Sign-in of ${what}`,
          say`Each person signs in. Set it up when you connect the server.${more}`
        )
      : info(say`Sign-in of ${what}`, say`The server asks for no sign-in of each person.`)
  );
  one(
    'description',
    lost(say`Description of ${what}`, say`Add it in iHub by hand if people need it.${more}`)
  );
  one('support_contact', lost(say`Contact for ${what}`, say`iHub has no field for it.${more}`));
  one('owner_contact', lost(say`Owner of ${what}`, say`iHub has no field for it.${more}`));
  one(
    'toolFilter',
    manual(
      say`Allowed tools of ${what}`,
      say`An admin had allowed or blocked some tools for everyone. Allow the same ones in iHub.${more}`
    )
  );
  // The whole list of the server, which is more than the assistant may have used.
  const offered = Array.isArray(config.tools)
    ? config.tools.map(plainText)
    : plainText(config.tools).split(/,\s*/);
  const limited = users.filter(
    ({ tools }) =>
      !tools.some(tool => /^sys__/.test(tool)) &&
      offered.some(name => name && !tools.includes(name))
  );
  one(
    'tools',
    limited.length === 0
      ? info(say`Tools of ${what}`, say`The assistant could use all of them.${more}`)
      : manual(
          say`Tools of ${what}`,
          say`The server offers all of these. ${joined(
            limited.map(({ name, tools }) => say`${name} could use only ${listNames(tools)}.`)
          )} Switch on the same ones in iHub.`
        )
  );
  settleMany(
    context,
    assistant,
    record,
    TECHNICAL_MCP_FIELDS.map(key => base + pointer(key)),
    info(say`Technical settings of ${what}`, say`iHub has its own.`)
  );
  settleMany(
    context,
    assistant,
    record,
    FOUND_MCP_FIELDS.map(key => base + pointer(key)),
    info(
      say`What LibreChat noted about ${what}`,
      say`iHub asks the server itself when an admin connects it.`
    )
  );
  settleByRules(context, record, MCP_RULES, assistant);
}

const MCP_RULES = Object.fromEntries(
  [
    '_id',
    '__v',
    'serverName',
    'normalizedServerName',
    'listingId',
    'author',
    'dbId',
    'source',
    'tenantId',
    'createdAt',
    'updatedAt'
  ].map(key => [key, () => info(say`Bookkeeping of the MCP server`)])
);
