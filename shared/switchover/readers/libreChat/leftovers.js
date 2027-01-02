// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { settleOtherSharing } from './access.js';
import { info, lost, nobody, PICTURE_WHY, settle, settleByRules } from './fates.js';
import { FILE_METADATA_RULES, FILE_RULES } from './files.js';
import { mcpName } from './mcp.js';
import { settlePrompts } from './prompts.js';
import { hintOnServerFile } from './server.js';
import { settleSettings } from './settings.js';
import { settleSkills, skillOfFile } from './skills.js';
import { settleSecrets, withoutScheme } from './tools.js';
import { baseName, textOf } from './values.js';

/**
 * Everything in the upload no assistant took.
 *
 * @module shared/switchover/readers/libreChat/leftovers
 */

/** The name of the assistant an uploaded picture shows, or `undefined` when it is no such picture. */
function pictureOwner({ of }, path) {
  const name = baseName(path);
  // LibreChat stores it as `agent-<id>-avatar-<time>.png`.
  const id = /^agent-(agent_[\w-]+)-avatar-\d+\.\w+$/.exec(name)?.[1];
  const owner = of.agent.find(({ value }) => {
    const stored = textOf(value.avatar?.filepath ?? value.avatar).split('?')[0];
    return value.id === id || (stored !== '' && baseName(stored) === name);
  });
  return owner ? textOf(owner.value.name) : id && '';
}

export function readLeftovers(context) {
  const { files, ledger, of } = context;
  settlePrompts(context);
  settleSkills(context);
  settleOtherSharing(context);

  const whole = (records, fate) => {
    for (const { path, at, value } of records) ledger.settle(path, at, fate(value));
  };
  for (const record of of.file) {
    if (!record.used) {
      const skill = skillOfFile(context, record.value.file_id);
      if (skill) {
        settle(
          context,
          null,
          record,
          '/filename',
          info(
            say`File ${record.value.filename}`,
            say`It belongs to the skill ${skill}. See its lines.`
          )
        );
        settle(
          context,
          null,
          record,
          '/text',
          info(say`Text of a file as LibreChat read it`, say`The skill has the file itself.`)
        );
        settleByRules(context, record, FILE_RULES, null);
        settleByRules(context, record, FILE_METADATA_RULES, null, { at: '/metadata' });
      } else {
        ledger.settle(
          record.path,
          record.at,
          lost(
            say`File ${record.value.filename}`,
            say`${nobody(context, say`uses this file`)} People attached it to a chat, or it is left over.`
          )
        );
      }
      continue;
    }
    settle(
      context,
      null,
      record,
      '/text',
      info(
        say`Text of a file as LibreChat read it`,
        say`The original file or a copy of this text was used.`
      )
    );
    settleByRules(context, record, FILE_RULES, null);
    settleByRules(context, record, FILE_METADATA_RULES, null, { at: '/metadata' });
  }
  for (const record of of.action.filter(({ used }) => !used)) {
    const name = withoutScheme(record.value.metadata.domain) || record.value.action_id;
    settleSecrets(context, null, record, name);
    ledger.settle(
      record.path,
      record.at,
      lost(
        say`Action ${name}`,
        context.names.has(record.value.agent_id)
          ? say`It was made for "${context.names.get(record.value.agent_id)}", which does not use it any more. It was not moved.`
          : say`${nobody(context, say`uses this tool`)} It was not moved.`
      )
    );
  }
  for (const record of of.mcp.filter(({ used }) => !used)) {
    settleSettings(
      context,
      null,
      record,
      '',
      lost(
        say`MCP server ${mcpName(record)}`,
        say`${nobody(context, say`uses this server`)} Connect it in iHub by hand if you need it.`
      )
    );
  }
  whole(of.accessRole, () =>
    info(say`Roles of LibreChat`, say`Names of its access levels. iHub has groups of its own.`)
  );
  whole(of.chat, () => ({
    ...lost(
      say`Old chats`,
      say`Chats or messages in the export: ${of.chat.length}. iHub does not take over old chats.`
    ),
    secret: true
  }));

  for (const path of context.contents) {
    if (ledger.has(path)) continue;
    ledger.addFile(path, files.bytes(path));
    if (/\.bson(\.gz)?$/i.test(path)) {
      ledger.settle(
        path,
        '',
        lost(
          say`Database file ${baseName(path)}`,
          say`This importer cannot read the BSON files of mongodump. Export the collection with mongoexport as JSON.`
        )
      );
    } else if (hintOnServerFile(files.only([path]))) {
      ledger.settle(
        path,
        '',
        lost(say`Settings of the server (${baseName(path)})`, hintOnServerFile(files.only([path])))
      );
    } else if (pictureOwner(context, path) !== undefined) {
      const owner = pictureOwner(context, path) || say`an assistant`;
      ledger.settle(path, '', lost(say`Picture of ${owner} (file)`, PICTURE_WHY));
    } else if (of.file.some(({ value }) => baseName(path).startsWith(value.file_id))) {
      ledger.settle(
        path,
        '',
        lost(say`File ${baseName(path)}`, nobody(context, say`uses this file`))
      );
    }
  }
}
