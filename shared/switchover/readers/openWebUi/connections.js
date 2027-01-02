// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { asText, canonical, pointer } from '../../ledger.js';
import { withoutKeysInPaths } from '../../secrets.js';
import { ACCESS_KEYS, describeAccess } from './access.js';
import { firstText, isObject, isText, listOf, lost, SWITCHED_OFF } from './values.js';

/**
 * The connections to tool servers in the server configuration.
 *
 * @module shared/switchover/readers/openWebUi/connections
 */

/** An address without what can be a password in it: its parameters, a user name, a key in the path. */
export const bareAddress = url =>
  withoutKeysInPaths(
    asText(url ?? '')
      .replace(/[?#].*$/, '')
      .replace(/^(\w+:\/\/)[^/@]*@/, '$1'),
    'KEY'
  );

/** The connections of every configuration in the upload; `at` is where each stands. */
export function indexServers(context) {
  context.servers = [];
  const known = new Map();
  for (const { path, value, at } of context.of('config')) {
    const [listAt, list] = [
      ['/TOOL_SERVER_CONNECTIONS', value.TOOL_SERVER_CONNECTIONS],
      [pointer('tool_server.connections'), value['tool_server.connections']],
      ['/tool_server/connections', value.tool_server?.connections]
    ].find(([, found]) => Array.isArray(found)) || ['', []];
    list.forEach((server, index) => {
      if (!isObject(server)) return;
      const id = asText(server.info?.id || server.id || index);
      const name = firstText(server.info?.name, server.name) || id;
      const type = server.type === 'mcp' ? 'mcp' : 'openapi';
      const entry = {
        ...{ id, index, name, type, server, path, at: at + listAt + pointer(index) },
        noun: type === 'mcp' ? say`MCP server` : say`Tool server`,
        off: server.config?.enable === false,
        users: 0
      };
      const same = known.get(`${id}\n${canonical(server)}`);
      if (same) entry.copyOf = same;
      else known.set(`${id}\n${canonical(server)}`, entry);
      context.servers.push(entry);
      context.ledger.record(path, entry.at, { name: say`${entry.noun} ${name}` });
    });
  }
}

/** After the assistants: what each connection held, setting by setting. */
export function readConfigs(context) {
  const { ledger } = context;
  for (const entry of context.servers) readConnection(context, entry);
  for (const { path, value, at } of context.of('config')) {
    for (const key of Object.keys(value)) {
      ledger.settle(path, at + pointer(key), {
        what: say`Server setting ${key}`,
        outcome: 'lost',
        why: say`A setting of the whole Open WebUI server, not of one assistant. This tool moves assistants only.`,
        secret: true
      });
    }
  }
}

const HEADER_WHY = say`It was sent with every call. Its value can be a password, so it is not shown. If the server needs it, an admin has to set it up again in iHub.`;

/** The names of the headers a connection sends, whether they are stored as an object or as JSON. */
export function headersOf(context, { headers }) {
  let found = headers;
  if (isText(found)) {
    try {
      found = context.files.parseYaml(found);
    } catch {
      return [];
    }
  }
  return isObject(found) ? Object.keys(found) : [];
}

/** Which functions a connection offers: names, or `!name` for one it holds back. */
export function allowListOf({ config }) {
  const list = config?.function_name_filter_list;
  return (isText(list) ? list.split(',') : listOf(list))
    .map(name => asText(name).trim())
    .filter(Boolean);
}

/** As Open WebUI compares them: by the end of the name. */
export function isAllowed(name, list) {
  const allowed = list.filter(entry => !entry.startsWith('!'));
  const blocked = list.filter(entry => entry.startsWith('!')).map(entry => entry.slice(1).trim());
  if (allowed.length > 0 && !allowed.some(end => name.endsWith(end))) return false;
  return !blocked.some(end => end && name.endsWith(end));
}

function readConnection(context, entry) {
  const { ledger } = context;
  const { server, path, at, name, noun, users, off, copyOf } = entry;
  const about = say`${noun} ${name}`;
  if (copyOf) {
    ledger.settle(path, at, {
      what: say`${about}, second copy`,
      outcome: 'info',
      why: say`The same as in ${copyOf.path}.`,
      secret: true
    });
    return;
  }
  const used = users > 0;
  /** Nothing is to be done for a connection that is not moved. */
  const settle = (where, what, fate, more) =>
    ledger.settle(path, at + where, {
      what: say`${about}: ${what}`,
      ...(off && fate.outcome === 'manual' ? unused : fate),
      ...more
    });
  const manual = why => ({ outcome: 'manual', why });
  const unused = lost(
    off
      ? say`The connection was switched off, so no assistant could use it. It is not moved.`
      : say`No assistant in this export uses this connection, so it is not moved. An admin can set it up in iHub as an integration.`
  );
  const moved = { outcome: 'info', why: say`See the assistants that use it.` };
  const again = used && !off;

  const cleanUrl = bareAddress(server.url);
  settle(
    '/url',
    say`address`,
    again
      ? cleanUrl === asText(server.url ?? '')
        ? moved
        : manual(
            say`Moved as ${cleanUrl}. It held a part that can be a password, such as a user name, a parameter or a key in the path. Enter it in iHub if the server needs it.`
          )
      : unused,
    { secret: cleanUrl !== asText(server.url ?? '') }
  );
  const cleanPath = bareAddress(server.path);
  settle('/path', say`place of the API description`, again ? moved : unused, {
    secret: cleanPath !== asText(server.path ?? '')
  });
  settle('/spec', say`API description`, again ? moved : unused);
  settle('/spec_type', say`where the API description comes from`, { outcome: 'info', why: '' });
  settle('/type', say`kind of server`, { outcome: 'info', why: say`See the address.` });
  settle(
    '/auth_type',
    say`kind of sign-in (${asText(server.auth_type ?? '')})`,
    again
      ? { outcome: 'info', why: say`See the assistants that use it.` }
      : manual(say`Choose the same kind if you set up this server in iHub.`)
  );
  settle('/key', say`key`, manual(say`Keys are not taken over. An admin enters it once in iHub.`), {
    secret: true
  });
  if (isObject(server.headers)) {
    for (const header of Object.keys(server.headers)) {
      settle(`/headers${pointer(header)}`, say`header ${header}`, manual(HEADER_WHY), {
        secret: true
      });
    }
  }
  settle(
    '/headers',
    headersOf(context, server).length > 0
      ? say`headers ${headersOf(context, server).join(', ')}`
      : say`headers`,
    manual(HEADER_WHY),
    { secret: true }
  );
  settle(
    '/forward_cookies',
    say`cookies of the person are passed on`,
    server.forward_cookies
      ? lost(say`iHub sends no cookies of a person to a server.`)
      : SWITCHED_OFF
  );
  settle(
    '/config/enable',
    off ? say`switched off` : say`switched on`,
    off
      ? { outcome: 'changed', why: say`No assistant could use it, so it was not added to any app.` }
      : { outcome: 'info', why: say`It was on.` }
  );
  const allowed = allowListOf(server);
  settle(
    '/config/function_name_filter_list',
    say`allowed functions`,
    entry.filtered
      ? { outcome: 'changed', why: say`Only these were taken over: ${allowed.join(', ')}.` }
      : manual(
          say`Only some functions were offered: ${allowed.join(', ')} ("!" means: not this one). Choose the same actions in iHub.`
        )
  );
  for (const key of ACCESS_KEYS) {
    for (const [where, holder] of [
      ['/config', server.config],
      ['', server]
    ]) {
      if (!isObject(holder) || !(key in holder)) continue;
      settle(
        where + pointer(key),
        say`who could use it`,
        manual(
          say`Before: ${describeAccess(context, { [key]: holder[key] })}. In iHub, set per group who may use the integration.`
        )
      );
    }
  }
  settle('/info/id', say`ID`, { outcome: 'info', why: '' });
  settle('/id', say`ID`, { outcome: 'info', why: '' });
  settle('/info/name', say`name`, again ? moved : unused);
  settle('/name', say`name`, again ? moved : unused);
  settle(
    '/info/description',
    say`description`,
    again
      ? lost(say`The integration in iHub gets no description. Add it there if it helps people.`)
      : unused
  );
  if (isObject(server.info)) {
    for (const key of Object.keys(server.info).filter(field => /oauth|client|scope/i.test(field))) {
      settle(
        `/info${pointer(key)}`,
        say`OAuth setting ${key}`,
        manual(say`Not taken over. An admin has to enter it again when connecting the server.`),
        { secret: true }
      );
    }
  }
  for (const key of Object.keys(server)) {
    const inside = isObject(server[key]) ? Object.keys(server[key]) : [];
    for (const child of ['config', 'info'].includes(key) ? inside : []) {
      settle(`/${key}${pointer(child)}`, say`setting ${key} › ${child}`, UNKNOWN_SETTING, {
        secret: true
      });
    }
    settle(pointer(key), say`setting ${key}`, UNKNOWN_SETTING, { secret: true });
  }
}

const UNKNOWN_SETTING = {
  outcome: 'lost',
  why: say`This importer does not know this setting. Its value is not shown, because it can be a password.`
};
