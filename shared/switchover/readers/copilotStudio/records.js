// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { leavesOf, plainText } from '../../ledger.js';
import { attempt, listed } from '../support.js';
import { fate } from './agent.js';
import { each, enter, idOf, isObject, textOf } from './load.js';
import { secretsIn } from './masking.js';

/**
 * Records of a solution with a folder of their own: columns with files a
 * knowledge source searches, connectors as actions, and any kind nobody knows.
 *
 * @module shared/switchover/readers/copilotStudio/records
 */

const relativeTo = (root, path) => path.slice(root.prefix.length);

/** `[path, record]` of every file `<folder>/<name>/<kind>.xml`. */
function recordsIn(context, root, folder, kind) {
  const pattern = new RegExp(`^${folder}/([^/]+)/[^/]+\\.xml$`, 'i');
  return root.paths.flatMap(path => {
    const [, key] = pattern.exec(relativeTo(root, path)) ?? [];
    const record = key && enter(context, path)?.[kind];
    return isObject(record) ? [{ path, key, record }] : [];
  });
}

/** A lookup such as `<entityid><logicalname>…` as text, or `''`. */
const inside = (value, ...keys) =>
  isObject(value) ? keys.map(key => textOf(value[key])).find(Boolean) || '' : textOf(value);

function readFileSearches(context, root) {
  const searches = recordsIn(context, root, 'dvfilesearchs', 'dvfilesearch');
  const tables = recordsIn(context, root, 'dvfilesearchentities', 'dvfilesearchentity');
  const columns = recordsIn(context, root, 'dvfilesearchattributes', 'dvfilesearchattribute');
  const all = [...searches, ...tables, ...columns];
  if (all.length === 0) return;
  const tableOf = ({ record }) => inside(record.entitylogicalname) || inside(record.logicalname);
  const names = columns.map(({ record }) =>
    [
      inside(record.entityid, 'logicalname', 'name'),
      inside(record.attributelogicalname) || inside(record.name)
    ]
      .filter(Boolean)
      .join('.')
  );
  const found = [...new Set(names.length > 0 ? names : tables.map(tableOf))].filter(Boolean);
  const title =
    found.length > 0
      ? say`Columns with files a knowledge source searches: ${listed(found)}`
      : say`Columns with files a knowledge source searches`;
  for (const { path } of all) {
    fate(
      context,
      null,
      [path, ''],
      title,
      'lost',
      say`The agent searched the files in these columns of Dataverse tables. The export holds only the names of the columns, and iHub has no access to Dataverse. Download the files that matter and add them to the project of the app.`,
      { group: 'dvfilesearch' }
    );
  }
}

const textsIn = record =>
  leavesOf(record ?? null).flatMap(([, value]) => {
    const text = plainText(value);
    return text ? [text.toLowerCase(), idOf(text)] : [];
  });

/** Connectors as actions: the record, its operations and their parameters are one line each. */
function readPlugins(context, root) {
  const { file, value } = root.customizations ?? {};
  const at = '/ImportExportXml/aipluginoperationparameters/aipluginoperationparameter';
  const parameters = each(value?.aipluginoperationparameters?.aipluginoperationparameter, at).map(
    ([record, place]) => ({ path: file, at: place, record })
  );
  const operations = recordsIn(context, root, 'aipluginoperations', 'aipluginoperation');
  const plugins = recordsIn(context, root, 'aiplugins', 'aiplugin').map(plugin => ({
    ...plugin,
    names: [plugin.key, plugin.record['@name'], plugin.record.name, plugin.record['@aipluginid']]
      .map(name => idOf(textOf(name)))
      .filter(Boolean),
    operations: []
  }));
  const namesOf = ({ key, record }) =>
    [key, record['@name'], record['@aipluginoperationid']]
      .map(name => idOf(textOf(name)))
      .filter(Boolean);
  const pluginOf = ({ key = '', record }) => {
    const texts = new Set(textsIn(record));
    const byName = plugins.find(({ names }) => names.some(name => texts.has(name)));
    const byKey = plugins.find(({ names }) =>
      names.some(name => key.toLowerCase().startsWith(name))
    );
    return byName ?? byKey ?? (plugins.length === 1 ? plugins[0] : undefined);
  };
  for (const operation of operations) {
    // The parameters name both the plugin and the operation.
    const own = parameters.filter(({ record }) => {
      const texts = new Set(textsIn(record));
      return namesOf(operation).some(name => texts.has(name));
    });
    operation.plugin = own.map(pluginOf).find(Boolean) ?? pluginOf(operation);
    operation.plugin?.operations.push(operation);
    for (const parameter of own) parameter.plugin = operation.plugin;
  }
  for (const parameter of parameters) parameter.plugin ??= pluginOf(parameter);

  const settle = (plugin, places) => {
    const { record = {}, operations: own = [] } = plugin ?? {};
    const name = textOf(record.humanname) || textOf(record.modelname) || plugin?.key;
    const connector = root.connectors.get(
      idOf(inside(record.connectorid, 'connectorid', '@connectorid', 'name'))
    );
    const steps = own.map(({ record: operation, key }) => {
      const title = textOf(operation.name) || textOf(operation.referencedoperationid) || key || '';
      const asks = /^(1|true)$/i.test(textOf(operation.isconsequential));
      return asks ? say`${title} (asked first)` : title;
    });
    const what = !name
      ? say`Operations of connectors as actions`
      : connector
        ? say`Connector "${connector.name}" as the action "${name}"`
        : say`Connector as the action "${name}"`;
    const list = steps.length > 0 ? say` Its operations: ${listed(steps)}.` : '';
    const why = say`The solution describes how an agent may call this connector.${list} A tool of an agent that uses it has a line of its own, which says whether it moved. If the app needs more of these operations, add an integration for the service.`;
    for (const [path, below] of places) {
      if (!path) continue;
      fate(context, null, [path, below], what, 'manual', why, {
        group: `aiplugin ${plugin?.path ?? ''}`,
        secret: secretsIn(context.ledger.valueAt(path))
      });
    }
  };
  for (const plugin of [...plugins, undefined]) {
    const isOwn = one => one.plugin === plugin;
    settle(plugin, [
      [plugin?.path, ''],
      ...operations.filter(isOwn).map(({ path }) => [path, '']),
      ...parameters.filter(isOwn).map(({ path, at: place }) => [path, place])
    ]);
  }
}

/** The records this importer knows by their folder, all kinds at once. */
export function readRecords(context, root) {
  for (const [what, read] of [
    [say`Columns with files a knowledge source searches`, readFileSearches],
    [say`Operations of connectors as actions`, readPlugins]
  ]) {
    attempt(context, { places: [], what }, () => read(context, root));
  }
}

const NAMES = [
  '@name',
  'name',
  '@schemaname',
  'schemaname',
  'displayname',
  'uniquename',
  '@uniquename'
];

/** An XML file nobody knows: shown with its fields, so that a new kind of record hides nothing. */
export function readUnknownRecord(context, root, path) {
  const value = enter(context, path);
  // A damaged file has its line already.
  if (value === undefined) return;
  const relative = relativeTo(root, path);
  const parts = relative.split('/');
  const tag = isObject(value) ? Object.keys(value).find(key => isObject(value[key])) : undefined;
  const record = tag ? value[tag] : {};
  const name = NAMES.map(key => textOf(record[key])).find(Boolean) || parts.at(-2) || parts.at(-1);
  const kind = parts.length > 1 ? parts[0] : tag || relative;
  fate(
    context,
    null,
    [path, ''],
    say`Record of kind "${kind}": ${name}`,
    'lost',
    say`This importer does not know this kind of record, so nothing of it was moved. The details show its fields. It is no knowledge for an app; check in Copilot Studio or Power Apps what the agent used it for.`,
    { secret: secretsIn(value) }
  );
}
