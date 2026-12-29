// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { collectPeople } from './libreChat/access.js';
import { readAgent } from './libreChat/agents.js';
import { readChats } from './libreChat/chats.js';
import { groupAgents, groupById, openDocuments, ownRecords } from './libreChat/documents.js';
import { readLeftovers } from './libreChat/leftovers.js';
import { collectUsers } from './libreChat/mcp.js';
import { readPreset } from './libreChat/presets.js';
import { findRecords, isProof, parseFile } from './libreChat/records.js';
import { PRODUCT, textOf } from './libreChat/values.js';

/**
 * LibreChat has no export of agents, so they come from one of three places:
 *
 * 1. **API answers** saved as JSON: the agent list, `/agents/{id}/expanded`,
 *    `/versions`, `/agents/actions`, `/files/agent/{id}`, presets, prompts.
 * 2. **Database collections** from `mongoexport` (a JSON array, or one
 *    document per line): `agents`, `actions`, `files`, `presets`, …
 * 3. **Preset files** of the Export button, one JSON object each.
 *
 * `librechat.yaml` adds the addresses of MCP servers, and exported chats (or
 * the `messages` collection) add questions with the answers people got.
 *
 * Skills, groups and the answers of `/permissions/…` add what an agent only
 * points at. iHub has no import for them here, so the report says where each
 * text is and what a person has to do with it.
 *
 * All of them can be dropped together, with the original files named
 * `<file_id>_<name>`. What describes the same assistant twice becomes one app:
 * the most complete record is read, and the others are compared with it.
 *
 * @module shared/switchover/readers/libreChat
 */

export const libreChat = {
  id: PRODUCT,
  label: 'LibreChat',

  detect(files) {
    return files.paths.some(path => {
      const root = parseFile(files, path);
      return root !== undefined && findRecords(root).some(isProof);
    });
  },

  read(files, ledger) {
    const context = {
      files,
      ledger,
      assistants: [],
      contents: [],
      of: {},
      specs: new Map(),
      takenContents: new Set()
    };
    openDocuments(context);
    const agents = groupAgents(context);
    const presets = groupById(
      context.of.preset,
      ({ value, path, at }) => textOf(value.presetId) || path + at
    );
    context.names = new Map(
      [...agents, ...presets].map(([id, { main }]) => [
        id,
        textOf(main.value.name) || textOf(main.value.title)
      ])
    );
    collectPeople(context);
    collectUsers(context, [...agents, ...presets]);
    for (const [id, group] of agents) readAgent(context, id, group);
    for (const [id, group] of presets) readPreset(context, id, group);
    readChats(context);
    readLeftovers(context);
    ownRecords(context);
    return context.assistants;
  }
};
