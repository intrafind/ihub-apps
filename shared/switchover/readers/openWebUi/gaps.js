// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { joined, say } from '../../messages.js';
import { asText, pointer } from '../../ledger.js';
import { NAME_IT } from './knowledgeFiles.js';
import { WHERE_SERVERS } from './tools.js';
import { baseName, firstText, hidesSetting, listOf } from './values.js';

/**
 * What no export shows.
 *
 * @module shared/switchover/readers/openWebUi/gaps
 */

export function noteGaps(context, models) {
  const { ledger } = context;
  for (const { path, value } of context.of('valves')) {
    const owner = [...context.of('tool'), ...context.of('function')].find(record =>
      baseName(path).includes(record.value.id)
    );
    for (const key of Object.keys(value)) {
      ledger.settle(path, pointer(key), {
        what: say`Setting ${key} of ${owner ? firstText(owner.value.name, owner.value.id) : say`a tool`}`,
        outcome: 'lost',
        why: say`It belongs to Python code that is not moved. Enter it again if you rebuild the tool.`,
        secret: hidesSetting
      });
    }
  }
  noteUnplaced(context);
  noteLeftOut(context);
  if (context.assistants.length === 0) {
    ledger.note({
      what: say`Assistants`,
      why:
        models.length > 0
          ? say`These files hold settings of base models, but no assistant. In Open WebUI, assistants are exported under Workspace → Models.`
          : say`These files hold no assistant. In Open WebUI, export the models too (Workspace → Models).`
    });
    return;
  }
  if (context.of('function').length === 0) {
    ledger.note({
      what: say`Filters for all assistants`,
      outcome: 'manual',
      why: say`An admin can set up filters that change every question and answer of all assistants. The models export does not mention them. Look under Admin Panel → Functions, or add the functions export here.`
    });
  }
  if (models.every(({ model }) => model.base_model_id)) {
    ledger.note({
      what: say`Settings of base models`,
      outcome: 'manual',
      why: say`The models export leaves out what admins set on the base models themselves, such as instructions for people who use no assistant. Look under Admin Panel → Settings → Models.`
    });
  }
}

/** File lists and ZIPs that belong to a knowledge base nobody can name, or that were joined by content. */
function noteUnplaced(context) {
  const { ledger, unplaced } = context;
  for (const { path, records, names } of unplaced.lists) {
    const open = records.filter(record => !record.placed);
    ledger.note({
      file: path,
      record: path,
      what: say`File list ${path}`,
      why: say`Cannot tell which knowledge base it belongs to: a file list does not say so. It names ${open.length} ${open.length === 1 ? say`file` : say`files`}: ${[...names].join(', ')}. ${NAME_IT}`
    });
  }
  for (const { path, paths } of unplaced.archives) {
    ledger.note({
      file: path,
      record: path,
      what: say`ZIP file ${path}`,
      why: say`Cannot tell which knowledge base it belongs to: neither its name nor its files say so. It holds ${paths.length} ${paths.length === 1 ? say`file` : say`files`}: ${paths.map(baseName).join(', ')}. ${NAME_IT}`
    });
  }
  for (const { path, base, guess } of context.joinedByContent) {
    ledger.note({
      file: path,
      record: say`Knowledge base ${base.name}`,
      what: say`${path} belongs to the knowledge base ${base.name}`,
      outcome: 'manual',
      why: say`It does not say so. It was taken for this one because it has the same files as ${guess}. Check it.`
    });
  }
}

/** Settings no export button writes, for the servers and knowledge bases the assistants use. */
function noteLeftOut(context) {
  const { ledger } = context;
  const usersOf = new Map();
  const models = context.of('model').map(({ value }) => value.info || value);
  for (const model of models) {
    for (const id of listOf(model.meta?.toolIds)) {
      const server = /^(?:direct_)?server:(?:(?:mcp|openapi):)?(.+)$/.exec(asText(id))?.[1];
      if (!server || context.servers.some(entry => entry.id === server)) continue;
      const names = usersOf.get(server) || new Set();
      usersOf.set(server, names.add(firstText(model.name, model.id)));
    }
  }
  for (const [server, names] of usersOf) {
    ledger.note({
      record: say`Tool server ${server}`,
      what: say`Tool server ${server}, settings`,
      outcome: 'manual',
      why: say`Used by ${[...names].join(', ')}. The export button leaves out its address, kind of sign-in, headers, keys, OAuth client and scope, which functions are allowed, whether it is on, and who may use it. ${WHERE_SERVERS} Write them down before you switch Open WebUI off.`
    });
  }
  const recorded = new Set(context.of('knowledge').map(({ value }) => value.id));
  for (const base of context.bases.values()) {
    if (base.users === 0) continue;
    const listed = Boolean(base.listed);
    if (recorded.has(base.id) && listed) continue;
    const missing = [
      !recorded.has(base.id) && !base.told && say`who may use it`,
      !listed && say`its folders`
    ].filter(Boolean);
    if (missing.length === 0) continue;
    ledger.note({
      record: say`Knowledge base ${base.name}`,
      what: say`Knowledge base ${base.name}, settings`,
      outcome: 'manual',
      why: say`The upload does not show ${joined(missing, say` and `)}. Look under Workspace → Knowledge in Open WebUI before you switch it off.`
    });
  }
}
