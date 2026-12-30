// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { plainText } from '../../ledger.js';
import { parseXml } from '../../xml.js';
import { maskLines } from './masking.js';
import { glimpse, readYaml } from './yaml.js';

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
/** The file that marks a workspace folder since 2026. */
const LAYOUT_FILE = /(^|\/)agent\.sync\.ya?ml$/i;
/** What only a folder with an agent has beside it. */
const AGENT_FOLDER = /(^|\/)(behaviors|capabilities)\//i;

export const isSolutionFile = path => SOLUTION_FILE.test(path);
export const isWorkspaceFile = path => WORKSPACE_FILE.test(path);

/** Whether the paths hold a workspace, also one without a single `*.mcs.yml`. */
export const isWorkspace = paths =>
  paths.some(isWorkspaceFile) ||
  (paths.some(path => LAYOUT_FILE.test(path)) && paths.some(path => AGENT_FOLDER.test(path)));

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
export const idOf = value => plainText(value).replace(/[{}]/g, '').toLowerCase();

const baseName = path => path.slice(path.lastIndexOf('/') + 1);

/** How many elements and attributes an XML text has at most, counted before it is parsed. */
function valuesInXml(text) {
  let count = 0;
  for (let at = text.indexOf('<'); at >= 0; at = text.indexOf('<', at + 1)) {
    if (text[at + 1] !== '/') count += 1;
  }
  for (let at = text.indexOf('='); at >= 0; at = text.indexOf('=', at + 1)) {
    if (text[at + 1] === '"' || text[at + 1] === "'") count += 1;
  }
  return count;
}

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
    if (/\.xml$/i.test(path)) {
      const text = files.text(path);
      files.spend(valuesInXml(text));
      value = parseXml(text);
    } else if (/\.json$/i.test(path)) {
      value = files.json(path);
      if (value === undefined) throw new Error('Not valid JSON.');
    } else value = parseYamlWithComments(context, path);
    value = prepare ? prepare(value) : value;
  } catch {
    if (!/\.(xml|json)$/i.test(path)) {
      enterUnread(context, path);
      return undefined;
    }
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

/**
 * YAML, with the comment lines at its top (`# Name: …`) kept as `#comments`,
 * and lines whose end the parser took for a remark as `#remarks`.
 */
function parseYamlWithComments({ files, lenient }, path) {
  const text = files.text(path);
  // A file of remarks only is no damaged file, and no empty one.
  const lines = text.split(/\r?\n/).filter(line => line.trim() !== '');
  if (lines.length > 0 && lines.every(line => line.trimStart().startsWith('#'))) {
    return { '#comments': inPieces(text.trim()) };
  }
  const { value, remarks, lenient: without } = readYaml(files, text);
  if (without.length > 0) lenient.set(path, without);
  const comments = /^(?:#.*(?:\r?\n|$))+/.exec(text)?.[0].trim();
  if (!isObject(value)) return value;
  return {
    ...(comments && { '#comments': comments }),
    ...value,
    ...(remarks.length > 0 && { '#remarks': remarks })
  };
}

/** A longer text in pieces: the report cuts a value that is too long. */
const PIECE = 1800;

export function inPieces(text) {
  if (text.length <= PIECE) return text;
  const pieces = [''];
  for (const line of text.split(/(?<=\n)/)) {
    if (pieces.at(-1) && pieces.at(-1).length + line.length > PIECE) pieces.push('');
    pieces[pieces.length - 1] += line;
  }
  return pieces.flatMap(piece => piece.match(new RegExp(`[^]{1,${PIECE}}`, 'g')) ?? []);
}

/**
 * What a report shows of the pieces of a text, when its lines were masked: hidden
 * lines are shorter, so the pieces are found by their lines, not cut again.
 *
 * @param {string} masked - The same text, line by line.
 * @returns {Map<string, string>} Pointer → what is shown there.
 */
export function shownPieces(text, masked) {
  const pieces = inPieces(text);
  if (typeof pieces === 'string') return new Map([['', masked]]);
  const lines = masked.split('\n');
  let at = 0;
  let isInside = false;
  return new Map(
    pieces.map((piece, index) => {
      const ends = piece.split('\n').length - 1;
      // The rest of a line that is longer than a piece is shown with its start.
      const from = isInside ? at + 1 : at;
      const isOpen = !piece.endsWith('\n');
      const shown = lines.slice(from, isOpen ? at + ends + 1 : at + ends);
      at += ends;
      isInside = isOpen;
      return [`/${index}`, shown.join('\n') || '…'];
    })
  );
}

/** A YAML file nobody can parse is entered as its text; `settleUnread` gives it a line. */
function enterUnread(context, path) {
  const text = context.files.text(path);
  context.ledger.addDocument(path, inPieces(text));
  // The same pieces with their keys hidden: what the report shows.
  const shown = shownPieces(text, maskLines(text));
  context.unread.set(path, { ...glimpse(text), shown, isBlank: text.trim() === '' });
}

/** The kind of a part, also of one whose file could not be read. */
export const kindOf = part => plainText(part.data?.value.kind ?? part.unread?.kind);

const kindIn = text => glimpse(text).kind;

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
    if (!/(^|\/)agent\.mcs\.ya?ml$/i.test(path) || kindIn(files.text(path)) === 'AgentDialog')
      continue;
    const prefix = path.slice(0, path.lastIndexOf('/') + 1);
    const inside = [...roots.values()].some(
      root => root.workspace && prefix.startsWith(root.prefix)
    );
    if (!inside) roots.set(prefix, { prefix, workspace: true });
  }
  if (roots.size === 0 && isWorkspace(files.paths)) {
    const marker = files.paths.find(path => LAYOUT_FILE.test(path)) ?? '';
    const prefix = marker.slice(0, marker.lastIndexOf('/') + 1);
    roots.set(prefix, { prefix, workspace: true });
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
      source: dataPath,
      data: dataPath ? dataOf(context, dataPath) : null,
      unread: context.unread.get(dataPath),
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

/** The settings of a skill, which lie in a folder named like it. */
const SKILL_PART = /(?:^|\/)(?:behaviors|skills)\/([^/]+)\/skill\.mcs\.ya?ml$/i;

/** What a folder of a workspace is called in the schema name of its parts. */
const FOLDER_KIND = {
  topics: 'topic',
  actions: 'action',
  knowledge: 'knowledge',
  entities: 'entity',
  skills: 'skill',
  behaviors: 'skill',
  tools: 'tool',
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
  root.connectionFiles = root.paths.filter(path =>
    /^infrastructure\/connections\/[^/]+\.sync\.ya?ml$/i.test(path.slice(root.prefix.length))
  );
  for (const path of root.connectionFiles) enter(context, path);
  // What says how a file beside it is called, and has no settings.
  root.companions = [];
  const parts = root.paths.filter(isWorkspaceFile);

  for (const path of parts) {
    const relative = path.slice(root.prefix.length);
    const value = enter(context, path);
    const unread = context.unread.get(path);
    if (/^settings\.mcs\.ya?ml$/i.test(relative)) {
      if (!isObject(value)) continue;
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
      root.connectionFiles.push(path);
      continue;
    }
    if (!isObject(value) && !unread) continue;
    if (value && Object.keys(value).every(key => key === 'mcs.metadata' || key === '#comments')) {
      root.companions.push({ path, value });
      continue;
    }
    const metadata = isObject(value?.['mcs.metadata']) ? value['mcs.metadata'] : {};
    const base = baseName(path).replace(WORKSPACE_FILE, '');
    const folder = relative.slice(0, relative.lastIndexOf('/') + 1);
    const comment = /^#\s*Name:\s*(.+)$/im.exec(value?.['#comments'] || '')?.[1].trim();
    const isSkill = SKILL_PART.exec(relative);
    root.components.push({
      base,
      folder,
      schema: plainText(metadata.schemaName) || base,
      name: plainText(metadata.componentName) || comment || unread?.name || (isSkill?.[1] ?? base),
      description: plainText(metadata.description),
      bot: null,
      parent: '',
      collection: '',
      off: false,
      meta: null,
      nameAt: metadata.componentName ? [path, '/mcs.metadata/componentName'] : [path, '/#comments'],
      descriptionAt: [path, '/mcs.metadata/description'],
      source: path,
      data: unread ? null : { file: path, value },
      unread,
      attachments: []
    });
  }

  // Tools of a child agent lie in its folder, beside its own file.
  const children = root.components.filter(part => kindOf(part) === 'AgentDialog');
  for (const part of root.components) {
    part.bot = bot.schema;
    const home = children.find(
      child => child !== part && child.folder && part.folder.startsWith(child.folder)
    );
    const kind = FOLDER_KIND[part.folder.split('/').filter(Boolean).at(-1)?.toLowerCase()];
    const hasOwnName = isObject(part.data?.value['mcs.metadata'])
      ? plainText(part.data.value['mcs.metadata'].schemaName) !== ''
      : false;
    if (kindOf(part) === 'AgentDialog' && part.base.toLowerCase() === 'agent') {
      part.schema = `${bot.schema}.agent.${part.folder.split('/').at(-2) || part.base}`;
      if (part.name === part.base) part.name = part.folder.split('/').at(-2) || part.name;
    } else if (kind && !hasOwnName && !part.base.startsWith(`${bot.schema}.`)) {
      part.schema = `${bot.schema}.${kind}.${part.base}`;
    }
    part.home = home;
  }
  for (const part of root.components) if (part.home) part.parent = part.home.schema;
}
