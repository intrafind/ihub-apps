// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { asText, canonical } from '../../ledger.js';
import { authResult } from '../../toIhub.js';
import { describeCode, REBUILD } from './code.js';
import { allowListOf, bareAddress, headersOf, isAllowed } from './connections.js';
import { firstText, isObject, isText, listOf, lost } from './values.js';

/**
 * The tools and tool servers of an assistant.
 *
 * @module shared/switchover/readers/openWebUi/tools
 */

export function readModelTools(context, assistant, { model }, settle, claim) {
  const tools = new Map(context.of('tool').map(({ value }) => [value.id, value]));
  listOf(model.meta?.toolIds).forEach((id, index) => {
    const where = `/meta/toolIds/${index}`;
    const server = /^(?:direct_)?server:(?:(mcp|openapi):)?(.+)$/.exec(asText(id));
    if (server) {
      readServer(context, assistant, where, server, settle, claim);
      return;
    }
    const tool = tools.get(id);
    settle(
      where,
      `Tool ${firstText(tool?.name) || asText(id)}`,
      lost(
        [
          'Python code that runs only inside Open WebUI.',
          tool ? describeCode(tool) : 'Its code is not in this export.',
          REBUILD
        ]
          .filter(Boolean)
          .join(' ')
      )
    );
  });
}

function readServer(context, assistant, where, [, kind, id], settle, claim) {
  const found = context.servers.find(
    ({ id: own, copyOf, type }) => own === id && !copyOf && (!kind || kind === type)
  );
  const name = found?.name || id;
  const noun = kind === 'mcp' || found?.type === 'mcp' ? 'MCP server' : 'Tool server';
  const isMcp = noun === 'MCP server';
  if (!found) {
    settle(where, `${noun} ${name}`, {
      outcome: 'manual',
      why: isMcp
        ? `The upload holds only its name. ${WHERE_SERVERS} Connect it in iHub as an integration and add it to the app.`
        : `The upload does not hold its address and API description. ${WHERE_SERVERS} Load it in iHub as an integration and add it to the app.`
    });
    return;
  }
  found.users += 1;
  const { server } = found;
  const address = bareAddress(server.url);
  if (found.off) {
    settle(where, `${noun} ${name}`, {
      outcome: 'changed',
      why: `The connection was switched off in Open WebUI, so the assistant could not use it. The app does not have it either.${address ? ` Its address was ${address}.` : ''}`
    });
    return;
  }
  if (address !== asText(server.url ?? '')) {
    context.ledger.note({
      assistant: assistant.key,
      what: `Address of ${name}`,
      outcome: 'manual',
      why: 'It held parameters or a user name, which can be a password. They were left out: enter them in iHub if the server needs them.'
    });
  }
  const headers = headersOf(context, server);
  const auth = serverAuth(server, headers);
  const allowed = allowListOf(server);
  const extra = headers.filter(header => header !== auth.header);
  const tell = [
    extra.length > 0 &&
      `Open WebUI also sent ${extra.length === 1 ? 'the header' : 'the headers'} ${extra.join(', ')}. Check whether the server needs ${extra.length === 1 ? 'it' : 'them'}.`
  ];
  if (isMcp && address) {
    if (allowed.length > 0) {
      tell.unshift(
        `Open WebUI offered only some of its actions: ${allowed.join(', ')}. Pick the same.`
      );
    }
    if (auth.type !== 'none') tell.unshift(`${signInName(server.auth_type)} was its sign-in.`);
    const index = assistant.mcpServers.length;
    const why = tell.filter(Boolean).join(' ');
    assistant.mcpServers.push({ name, url: address, auth, ...(why && { why }) });
    claim(where, `mcp:${index}`, `MCP server ${name}`, { reference: true });
    return;
  }
  const spec = specOf(context, server);
  if (!isMcp && spec) {
    const { document, left } = narrow(spec, address, allowed);
    found.filtered = allowed.length > 0;
    if (left.length > 0) {
      tell.unshift(
        `Open WebUI held back these functions, and they were left out: ${left.join(', ')}.`
      );
    }
    if (canonical(document.servers) !== canonical(spec.servers)) {
      tell.unshift(`Calls go to ${address}, the address set in Open WebUI.`);
    }
    const index = assistant.actions.length;
    const why = tell.filter(Boolean).join(' ');
    assistant.actions.push({
      name,
      openapi: document,
      auth,
      // Open WebUI runs the tools of a server without asking, unless the assistant says so.
      asksFirst: false,
      ...(why && { why })
    });
    claim(where, `action:${index}`, `Tool server ${name}`, { reference: true });
    context.ledger.note({
      assistant: assistant.key,
      slot: `action:${index}:auth`,
      what: `Sign-in of ${name}${auth.type === 'none' ? '' : ` (${signInName(server.auth_type)})`}`,
      ...authResult(auth)
    });
    return;
  }
  const place = /^https?:/i.test(asText(server.path ?? ''))
    ? bareAddress(server.path)
    : [address.replace(/\/+$/, ''), bareAddress(server.path).replace(/^\/+/, '')]
        .filter(Boolean)
        .join('/');
  settle(where, `${noun} ${name}`, {
    outcome: 'manual',
    why: [
      address
        ? `Open WebUI loaded its API description from ${place}, so it is not in the upload. Load it in iHub from there as an integration and add it to the app.`
        : `The upload names no address for it. ${WHERE_SERVERS}`,
      allowed.length > 0 && `Only some of its functions were offered: ${allowed.join(', ')}.`,
      auth.type !== 'none' && `${signInName(server.auth_type)} was its sign-in.`,
      ...tell
    ]
      .filter(Boolean)
      .join(' ')
  });
}

export const WHERE_SERVERS =
  'An admin finds its settings in Open WebUI under Admin Panel → Settings → External Tools.';

const SIGN_IN_NAMES = {
  bearer: 'A key (Bearer)',
  session: 'The Open WebUI session of the person',
  system_oauth: 'The company sign-in of the person',
  'oauth_2.1': 'OAuth 2.1',
  'oauth_2.1_static': 'OAuth 2.1 with a fixed client'
};

const signInName = (type = 'bearer') =>
  Object.hasOwn(SIGN_IN_NAMES, asText(type)) ? SIGN_IN_NAMES[type] : `"${asText(type)}"`;

/** How a connection signed in. Without a type Open WebUI sends the key. */
function serverAuth({ auth_type: type, key }, headers) {
  if (type === undefined) return { type: isText(key) ? 'bearer' : 'unknown' };
  if (type === 'bearer') return { type: 'bearer' };
  if (type === 'none' || type === null || type === '') {
    if (headers.length === 0) return { type: 'none' };
    return headers.length === 1 ? { type: 'header', header: headers[0] } : { type: 'unknown' };
  }
  if (typeof type === 'string' && /^(session|system_oauth|oauth)/.test(type)) {
    return { type: 'oauth-user' };
  }
  return { type: 'unknown' };
}

/** The API description that stands in the connection itself, or `null`. */
function specOf(context, { spec }) {
  let found = spec;
  if (isText(spec)) {
    try {
      found = context.files.parseYaml(spec);
    } catch {
      return null;
    }
  }
  return isObject(found) && isObject(found.paths) ? found : null;
}

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

/**
 * An API description as Open WebUI used it: every call goes to the address of
 * the connection, and functions it held back are not there.
 */
function narrow(spec, address, allowed) {
  const document = JSON.parse(JSON.stringify(spec));
  const left = [];
  if (address) {
    const [first, ...others] = listOf(document.servers);
    if (others.length > 0 || first?.url !== address) document.servers = [{ url: address }];
  }
  for (const [path, item] of Object.entries(document.paths)) {
    if (!isObject(item)) continue;
    if (address) delete item.servers;
    for (const method of HTTP_METHODS) {
      const operation = item[method];
      if (!isObject(operation)) continue;
      if (address) delete operation.servers;
      const name = asText(operation.operationId ?? '');
      if (allowed.length === 0 || isAllowed(name, allowed)) continue;
      left.push(name || `${method.toUpperCase()} ${path}`);
      delete item[method];
    }
  }
  return { document, left };
}
