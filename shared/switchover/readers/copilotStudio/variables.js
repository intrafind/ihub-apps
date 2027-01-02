// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { joined, say } from '../../messages.js';
import { leavesOf } from '../../ledger.js';
import { listed } from '../support.js';
import { enter, isObject, textOf } from './load.js';

/**
 * Settings of the environment a connector reads in place of a value:
 * `"host": "@environmentVariables(\"new_Host\")"`.
 *
 * @module shared/switchover/readers/copilotStudio/variables
 */

const REFERENCE = /@\{?environmentVariables\(\s*\\?["']([\w. -]{1,200})\\?["']\s*\)\}?/gi;

/** The value of a secret stands in a vault; what the export has is only its address. */
const SECRET_TYPE = '100000005';

const namesIn = text => [...text.matchAll(REFERENCE)].map(([, name]) => name);

/** Schema name → `{ name, value }` for every setting a solution brings along. */
export function loadVariables(context, root) {
  const variables = new Map();
  const entryOf = folder => {
    const key = folder.toLowerCase();
    if (!variables.has(key)) variables.set(key, { name: folder, value: '' });
    return variables.get(key);
  };
  for (const path of root.paths) {
    const [, folder, file] =
      /^environmentvariabledefinitions\/([^/]+)\/([^/]+)$/i.exec(path.slice(root.prefix.length)) ??
      [];
    if (!folder) continue;
    if (/^environmentvariabledefinition\.xml$/i.test(file)) {
      const record = enter(context, path)?.environmentvariabledefinition;
      if (!isObject(record)) continue;
      const entry = entryOf(textOf(record['@schemaname']) || folder);
      entry.name = textOf(record.displayname) || entry.name;
      if (textOf(record.type) === SECRET_TYPE) entry.isSecret = true;
      else entry.value ||= textOf(record.defaultvalue).trim();
    } else if (/^environmentvariablevalues\.json$/i.test(file)) {
      const record = enter(context, path)?.environmentvariablevalues?.environmentvariablevalue;
      const own = textOf([record].flat()[0]?.value).trim();
      // What is set counts more than the default.
      if (own) entryOf(folder).value = own;
    }
  }
  return variables;
}

/** An address without the user name and the password in front of a setting that stands for the host. */
function withoutSignIn(text) {
  const at = text.search(/@\{?environmentVariables\(/i);
  if (at < 0) return text;
  const [scheme] = /^[a-z][\w+.-]*:\/\//i.exec(text) ?? [''];
  const before = text.slice(scheme.length, at);
  // `api.@{environmentVariables("x")}` has a part of the host there.
  const isSignIn = text[at + 1] !== '{' || before.includes(':');
  const host = isSignIn ? '' : before.slice(before.lastIndexOf('@') + 1);
  return before.includes('/') ? text : scheme + host + text.slice(at);
}

/** An address with its settings filled in. `missing` are those without a value. */
function filled(text, variables, used) {
  return text.replace(REFERENCE, (match, name) => {
    const { value = '', isSecret } = variables.get(name.toLowerCase()) ?? {};
    const isKnown = value !== '' && !isSecret && !/[\s"'<>{}@]/.test(value);
    used.set(name, isKnown ? value : '');
    return isKnown ? value : match;
  });
}

/**
 * The description of a connector with the values of the settings its address
 * names. An address that lacks one is left out: nobody could reach it.
 *
 * @returns {{document: object, address?: Map<string, string>, isOpen?: boolean}}
 *   `address` has the settings of the address and their values, `isOpen` says that one has none.
 */
export function withVariables(document, variables) {
  if (!isObject(document)) return { document };
  const used = new Map();
  const fill = text =>
    typeof text === 'string' ? filled(withoutSignIn(text), variables, used) : text;
  const host = fill(document.host);
  const own = {
    ...document,
    ...('host' in document && {
      host:
        typeof host === 'string'
          ? host.replace(/^https?:\/\//i, '').replace(/(?<!\/)\/+$/, '')
          : host
    }),
    ...('basePath' in document && { basePath: fill(document.basePath) }),
    ...(Array.isArray(document.servers) && {
      servers: document.servers.map(server =>
        isObject(server) ? { ...server, url: fill(server.url) } : server
      )
    })
  };
  if (used.size === 0) return { document };
  const isOpen = [...used.values()].includes('');
  if (isOpen) for (const key of ['host', 'basePath', 'servers']) delete own[key];
  return { document: own, address: used, isOpen };
}

const nameOf = (variables, name) => {
  const title = variables.get(name.toLowerCase())?.name;
  return title && title !== name ? `${title} (${name})` : name;
};

/** Where an address that is a setting stands, for an admin who has to enter it. */
export const whereIsAddress = ({ address, written }, variables) =>
  say`The address of the server is a setting of the environment: ${listed(
    [...address].filter(([, value]) => value === '').map(([name]) => nameOf(variables, name))
  )}. Its value is not in the export. The connector has it as ${written}. Look the setting up in Power Apps under Solutions.`;

/** Lines on the settings a connector reads: those of its address, and any other. */
export function noteVariables({ ledger }, assistant, connector, variables, what, integration) {
  const about = {
    assistant: assistant?.key ?? null,
    outcome: 'manual',
    file: connector.definition
  };
  if (connector.address && !(connector.isOpen && integration === 'said')) {
    const values = [...connector.address].filter(([, value]) => value !== '');
    ledger.note({
      ...about,
      what: say`${what}: address of the server`,
      why: connector.isOpen
        ? joined([
            whereIsAddress(connector, variables),
            integration === 'made' &&
              say`Enter the address in the integration before you switch it on.`
          ])
        : say`The address uses settings of the environment. Their values in the export were put in: ${listed(
            values.map(([name, value]) => `${nameOf(variables, name)} = ${value}`)
          )}. Check that they are right for the people who use the app.`
    });
  }
  const others = [connector.definition, connector.parameters, connector.policies]
    .filter(file => file && ledger.has(file))
    .flatMap(file => leavesOf(ledger.valueAt(file) ?? null))
    .flatMap(([, value]) => (typeof value === 'string' ? namesIn(value) : []))
    .filter(name => !connector.address?.has(name));
  if (others.length > 0) {
    ledger.note({
      ...about,
      what: say`${what}: settings of the environment it reads`,
      why: say`The connector reads these settings: ${listed(
        [...new Set(others)].map(name => nameOf(variables, name))
      )}. iHub does not know them. Look them up in Power Apps under Solutions and enter their values where the integration needs them.`
    });
  }
}

/** The address as the connector has it, in words. */
export const addressAsWritten = document =>
  document.host
    ? `${withoutSignIn(textOf(document.host))}${textOf(document.basePath)}`
    : withoutSignIn(textOf(document.servers?.[0]?.url));
