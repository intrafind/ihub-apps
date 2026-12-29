// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { parseXml } from '../../xml.js';

/**
 * The two shapes a Copilot Studio agent leaves the product in, read into the
 * same records:
 *
 * - a **solution** (ZIP of Power Platform): `bots/`, `botcomponents/`, and
 *   what the tools need around them;
 * - a **workspace** folder (`*.mcs.yml`) of the Visual Studio Code extension
 *   or `pac copilot clone`.
 *
 * @module shared/switchover/readers/copilotStudio/load
 */

const SOLUTION_FILE =
  /^(.*?)(?:bots\/[^/]+\/bot|botcomponents\/[^/]+\/botcomponent|botcomponentcollections\/[^/]+\/botcomponentcollection)\.xml$/i;
const WORKSPACE_FILE = /\.mcs\.ya?ml$/i;

export const isSolutionFile = path => SOLUTION_FILE.test(path);
export const isWorkspaceFile = path => WORKSPACE_FILE.test(path);

export const isObject = value =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** One element or a list of them, as a list with the pointer of each. */
export function each(value, at) {
  if (Array.isArray(value)) return value.map((item, index) => [item, `${at}/${index}`]);
  return value === undefined || value === '' ? [] : [[value, at]];
}

/** The text of an XML element, whether or not it has attributes. */
export function textOf(value) {
  if (typeof value === 'string') return value;
  if (!isObject(value)) return '';
  return value['#text'] ?? value['@default'] ?? '';
}

/** An ID as every file can be asked for it: `{A-B}` in one is `a-b` in the next. */
export const idOf = value =>
  String(value ?? '')
    .replace(/[{}]/g, '')
    .toLowerCase();

const baseName = path => path.slice(path.lastIndexOf('/') + 1);

/**
 * Enter a file in the ledger, parsed by its kind. A file that should be
 * readable and is not is a loss with its reason.
 *
 * @returns {unknown} The parsed value, or `undefined`.
 */
export function enter(context, path, prepare) {
  const { files, ledger } = context;
  if (ledger.has(path)) return ledger.valueAt(path);
  let value;
  try {
    if (/\.xml$/i.test(path)) value = parseXml(files.text(path));
    else if (/\.json$/i.test(path)) {
      value = files.json(path);
      if (value === undefined) throw new Error('Not valid JSON.');
    } else value = parseYamlWithComments(files, files.text(path));
    value = prepare ? prepare(value) : value;
  } catch {
    ledger.addFile(path, files.bytes(path));
    ledger.settle(path, '', {
      what: say`File ${baseName(path)}`,
      outcome: 'lost',
      why: say`This file is damaged: it cannot be read. Export the agent again.`
    });
    return undefined;
  }
  ledger.addDocument(path, value ?? null);
  return value;
}

/** YAML, with the comment lines at its top (`# Name: …`) kept as `#comments`. */
function parseYamlWithComments(files, text) {
  const value = files.parseYaml(text);
  const comments = /^(?:#.*(?:\r?\n|$))+/.exec(text)?.[0].trim();
  return comments && isObject(value) ? { '#comments': comments, ...value } : value;
}

/** Where solutions and workspaces start in an upload: `[{ prefix, workspace }]`. */
export function findRoots(files) {
  const roots = new Map();
  for (const path of files.paths) {
    const match = SOLUTION_FILE.exec(path);
    if (match) roots.set(match[1], { prefix: match[1], workspace: false });
  }
  for (const path of files.paths) {
    if (/(^|\/)settings\.mcs\.ya?ml$/i.test(path)) {
      const prefix = path.slice(0, path.lastIndexOf('/') + 1);
      if (!roots.has(prefix)) roots.set(prefix, { prefix, workspace: true });
    }
  }
  // Without its settings file, a workspace starts where its agent file is.
  for (const path of files.paths) {
    if (!/(^|\/)agent\.mcs\.ya?ml$/i.test(path) || files.yaml(path)?.kind === 'AgentDialog')
      continue;
    const prefix = path.slice(0, path.lastIndexOf('/') + 1);
    const inside = [...roots.values()].some(
      root => root.workspace && prefix.startsWith(root.prefix)
    );
    if (!inside) roots.set(prefix, { prefix, workspace: true });
  }
  if (roots.size === 0 && files.paths.some(isWorkspaceFile)) {
    roots.set('', { prefix: '', workspace: true });
  }
  // The longest prefix first: a file belongs to the innermost root.
  const list = [...roots.values()].sort((a, b) => b.prefix.length - a.prefix.length);
  for (const root of list) root.paths = [];
  for (const path of files.paths) {
    list.find(root => path.startsWith(root.prefix))?.paths.push(path);
  }
  return list.reverse();
}

/** A path in a solution, whatever its upper and lower case. */
export function findPath(root, relative) {
  const wanted = `${root.prefix}${String(relative).replace(/^\//, '')}`.toLowerCase();
  return root.paths.find(path => path.toLowerCase() === wanted);
}

export function loadSolution(context, root) {
  const inRoot = pattern => root.paths.filter(path => pattern.test(path.slice(root.prefix.length)));
  root.bots = [];
  root.components = [];
  root.collections = [];

  for (const path of inRoot(/^bots\/[^/]+\/bot\.xml$/i)) {
    const bot = enter(context, path)?.bot;
    if (!isObject(bot)) continue;
    const configPath = findPath(
      root,
      path.slice(root.prefix.length).replace(/bot\.xml$/i, 'configuration.json')
    );
    const config = configPath && enter(context, configPath);
    root.bots.push({
      schema: bot['@schemaname'] || path.split('/').at(-2),
      name: textOf(bot.name),
      nameAt: [path, '/bot/name'],
      record: { file: path, at: '/bot', value: bot },
      config: isObject(config) ? { file: configPath, at: '', value: config } : null
    });
  }

  for (const path of inRoot(/^botcomponents\/[^/]+\/botcomponent\.xml$/i)) {
    const entry = enter(context, path)?.botcomponent;
    if (!isObject(entry)) continue;
    const folder = path.slice(0, path.lastIndexOf('/') + 1);
    const dataPath = root.paths.find(p => p.toLowerCase() === `${folder}data`.toLowerCase());
    const links = root.paths.find(
      p => p.toLowerCase() === `${folder}dependencies.json`.toLowerCase()
    );
    if (links) enter(context, links);
    root.components.push({
      schema: entry['@schemaname'] || path.split('/').at(-2),
      type: entry.componenttype,
      name: textOf(entry.name),
      description: textOf(entry.description),
      bot: textOf(entry.parentbotid?.schemaname),
      parent: textOf(entry.parentbotcomponentid?.schemaname),
      collection: textOf(entry.parentbotcomponentcollectionid?.schemaname),
      off: entry.statecode === '1',
      meta: { file: path, at: '/botcomponent', value: entry },
      nameAt: [path, '/botcomponent/name'],
      descriptionAt: [path, '/botcomponent/description'],
      data: dataPath ? dataOf(context, dataPath) : null,
      attachments: root.paths.filter(p => p.startsWith(folder) && /\/filedata\//i.test(p)),
      links
    });
  }

  for (const path of inRoot(/^botcomponentcollections\/[^/]+\/botcomponentcollection\.xml$/i)) {
    const entry = enter(context, path)?.botcomponentcollection;
    if (isObject(entry)) {
      const settings = `${path.slice(0, path.lastIndexOf('/') + 1)}configuration.json`;
      const config = root.paths.find(p => p.toLowerCase() === settings.toLowerCase());
      if (config) enter(context, config);
      root.collections.push({
        schema: entry['@schemaname'] || path.split('/').at(-2),
        name: textOf(entry.name),
        file: path,
        config
      });
    }
  }
}

function dataOf(context, file) {
  const value = enter(context, file);
  return isObject(value) ? { file, value } : null;
}

/** What a folder of a workspace is called in the schema name of its parts. */
const FOLDER_KIND = {
  topics: 'topic',
  actions: 'action',
  knowledge: 'knowledge',
  entities: 'entity',
  skills: 'skill',
  agents: 'agent',
  trigger: 'ExternalTriggerComponent',
  triggers: 'ExternalTriggerComponent',
  variables: 'GlobalVariableComponent'
};

export function loadWorkspace(context, root) {
  root.components = [];
  root.collections = [];
  const bot = { schema: '', name: '', record: null, config: null };
  root.bots = [bot];
  const parts = root.paths.filter(isWorkspaceFile);

  for (const path of parts) {
    const relative = path.slice(root.prefix.length);
    const value = enter(context, path);
    if (!isObject(value)) continue;
    if (/^settings\.mcs\.ya?ml$/i.test(relative)) {
      Object.assign(bot, {
        schema: value.schemaName || '',
        name: value.displayName || '',
        nameAt: [path, '/displayName'],
        record: { file: path, at: '', value },
        config: isObject(value.configuration)
          ? { file: path, at: '/configuration', value: value.configuration }
          : null
      });
      continue;
    }
    if (/^connectio?n?references\.mcs\.ya?ml$/i.test(relative)) {
      root.connectionFile = path;
      continue;
    }
    const metadata = isObject(value['mcs.metadata']) ? value['mcs.metadata'] : {};
    const base = baseName(path).replace(WORKSPACE_FILE, '');
    const folder = relative.slice(0, relative.lastIndexOf('/') + 1);
    const comment = /^#\s*Name:\s*(.+)$/im.exec(value['#comments'] || '')?.[1].trim();
    root.components.push({
      base,
      folder,
      schema: base,
      name: metadata.componentName || comment || base,
      description: metadata.description || '',
      bot: null,
      parent: '',
      collection: '',
      off: false,
      meta: null,
      nameAt: metadata.componentName ? [path, '/mcs.metadata/componentName'] : [path, '/#comments'],
      descriptionAt: [path, '/mcs.metadata/description'],
      data: { file: path, value },
      attachments: []
    });
  }

  // Tools of a child agent lie in its folder, beside its own file.
  const children = root.components.filter(part => part.data.value.kind === 'AgentDialog');
  for (const part of root.components) {
    part.bot = bot.schema;
    const home = children.find(
      child => child !== part && child.folder && part.folder.startsWith(child.folder)
    );
    const kind = FOLDER_KIND[part.folder.split('/').filter(Boolean).at(-1)?.toLowerCase()];
    if (part.data.value.kind === 'AgentDialog' && part.base.toLowerCase() === 'agent') {
      part.schema = `${bot.schema}.agent.${part.folder.split('/').at(-2) || part.base}`;
      if (part.name === part.base) part.name = part.folder.split('/').at(-2) || part.name;
    } else if (kind && !part.base.startsWith(`${bot.schema}.`)) {
      part.schema = `${bot.schema}.${kind}.${part.base}`;
    }
    part.home = home;
  }
  for (const part of root.components) if (part.home) part.parent = part.home.schema;
}
