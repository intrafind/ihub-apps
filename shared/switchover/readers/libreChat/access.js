// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { inLanguage, joined, say } from '../../messages.js';
import { asText, pointer } from '../../ledger.js';
import { claim, info, lost, manual, settle, settleByRules, settleMany } from './fates.js';
import { parseFile } from './records.js';
import { baseName, isEmpty, isObject, isText, listNames, listOf, textOf } from './values.js';

/**
 * Who may use an assistant, and the groups and roles behind it.
 *
 * @module shared/switchover/readers/libreChat/access
 */

/** LibreChat adds up what somebody may do in one number. */
function levelOf(bits) {
  if (typeof bits !== 'number') return say`the export does not say what they may do`;
  const level =
    (bits & 12 && say`may use, change and share it`) ||
    (bits & 2 && say`may use and change it`) ||
    (bits & 1 && say`may use it`) ||
    say`may do nothing with it`;
  return bits & 16 ? say`${level}, and see how it is used` : level;
}
const LEVEL_OF_ROLE = { viewer: 1, commenter: 1, editor: 3, manager: 7, owner: 15 };
const roleLevel = role =>
  levelOf(
    LEVEL_OF_ROLE[
      asText(role ?? '')
        .split('_')
        .at(-1)
    ]
  );

/** Names of people and groups. Of the people only the name is read, never the rest. */
export function collectPeople(context) {
  const { files, of } = context;
  const people = new Map();
  const add = (id, name) => {
    if (isText(id) && isText(name) && !people.has(id)) people.set(id, name);
  };
  for (const path of files.paths) {
    if (!/^(?:.*\.)?users\.(json|jsonl|ndjson)$/i.test(baseName(path))) continue;
    const root = parseFile(files, path);
    for (const user of listOf(Array.isArray(root) ? root : root?.users)) {
      add(user?._id, [user?.name, user?.username, user?.email].find(isText));
    }
  }
  for (const { value } of of.group) add(value._id, value.name);
  for (const { value } of of.permissions) {
    for (const one of listOf(value.principals)) add(one?.id, one?.name);
  }
  for (const { value } of [...of.agent, ...of.skill, ...of.promptGroup]) {
    add(value.author, value.authorName || value.owner_contact?.name);
  }
  context.people = people;
}

const KIND_OF_PRINCIPAL = { user: say`person`, group: say`group`, role: say`role` };

/** One right as `{ who, level }`, from the database or from an answer of the server. */
function grantOf(context, { type, id, name, email, level }) {
  if (type === 'public') return { who: say`everyone on the LibreChat server`, level };
  const known =
    textOf(name) || textOf(email) || context.people.get(id) || (type === 'role' && textOf(id));
  const kind = KIND_OF_PRINCIPAL[textOf(type)] || (type ? asText(type) : say`someone`);
  return { who: say`${kind} ${known || say`with the ID ${asText(id ?? '')}`}`, level };
}

/** Every right in the export: `{ resourceType, resourceId, grants, record }`. */
function grantsOf(context) {
  context.grants ??= [
    ...context.of.acl.map(record => ({
      record,
      type: record.value.resourceType,
      id: record.value.resourceId,
      grants: [
        {
          at: '',
          principal: record.value.principalType,
          principalId: record.value.principalId,
          ...grantOf(context, {
            type: record.value.principalType,
            id: record.value.principalId,
            level: levelOf(record.value.permBits)
          }),
          until: record.value.expiredAt
        }
      ]
    })),
    ...context.of.permissions.map(record => ({
      record,
      type: record.value.resourceType,
      id: record.value.resourceId,
      grants: [
        ...(record.value.public === true
          ? [
              {
                at: '/public',
                principal: 'public',
                ...grantOf(context, {
                  type: 'public',
                  level: roleLevel(record.value.publicAccessRoleId)
                })
              }
            ]
          : []),
        ...listOf(record.value.principals).flatMap((one, index) =>
          isObject(one)
            ? [
                {
                  at: `/principals/${index}`,
                  principal: one.type,
                  principalId: one.id,
                  ...grantOf(context, {
                    ...one,
                    level: say`${roleLevel(one.accessRoleId)}${one.viewInsights === true ? say`, and see how it is used` : ''}`
                  })
                }
              ]
            : []
        )
      ]
    }))
  ];
  return context.grants;
}

/** The name first: it is what the report shows of the line. */
const PRINCIPAL_FIELDS = [
  'name',
  'id',
  'type',
  'email',
  'source',
  'avatar',
  'description',
  'idOnTheSource',
  'accessRoleId',
  'viewInsights',
  'isAdmin',
  'memberCount'
];

/** Give the values of one right their line. */
function settleGrant(context, assistant, { path, at: base }, { at }, fate) {
  const record = { path, at: base };
  if (at === '/public') {
    settleMany(context, assistant, record, ['/public', '/publicAccessRoleId'], fate);
  } else if (at) {
    for (const key of PRINCIPAL_FIELDS) {
      settle(context, assistant, record, at + pointer(key), fate);
    }
  } else {
    // The line already says all four in words.
    for (const key of ['principalId', 'principalType', 'permBits', 'roleId', 'expiredAt']) {
      settle(context, assistant, record, pointer(key), fate);
    }
  }
}

export function readAccess(context, assistant, main, copies) {
  const agent = main.value;
  const all = [main, ...copies];
  const ids = new Set(all.flatMap(({ value }) => [value._id, value.id]).filter(isText));
  const isOwn = ({ id, record }) =>
    ids.has(id) || (!isText(id) && [...ids].some(own => record.path.includes(own)));
  const said = new Map();
  for (const entry of grantsOf(context).filter(isOwn)) {
    const { record, type, grants } = entry;
    if (type !== 'agent' && type !== 'remoteAgent' && type !== undefined) continue;
    record.used = true;
    record.owner = assistant;
    for (const grant of grants) {
      const { who, level, until } = grant;
      const ends = isText(until) ? say` It ends on ${until}.` : '';
      if (type === 'remoteAgent') {
        const byOwner = grant.principal === 'user' && grant.principalId === agent.author;
        settleGrant(
          context,
          assistant,
          record,
          grant,
          byOwner
            ? info(say`Use by other programs (owner only)`, say`LibreChat sets it for every agent.`)
            : lost(
                say`Use by other programs: ${who}`,
                say`Their programs could use this assistant through the LibreChat API (${level}). Set up API access in iHub if a program needs it.${ends}`
              )
        );
        continue;
      }
      const owner = grant.principal === 'user' && grant.principalId === agent.author;
      const right = say`${owner ? say`owner, ` : ''}${level}${isText(until) ? say`, until ${until}` : ''}`;
      const key = inLanguage(who, 'en');
      const rights = said.get(key)?.rights || new Map();
      said.set(key, { who, rights: rights.set(inLanguage(right, 'en'), right) });
      settleGrant(
        context,
        assistant,
        record,
        grant,
        info(
          say`Sharing with ${who}`,
          say`The line "Sharing" of this assistant has it too: ${right}.`
        )
      );
    }
    settleByRules(context, record, ACL_RULES, assistant);
  }
  const has = key => all.some(({ value }) => !isEmpty(value[key]));
  const isPublic = all.some(({ value }) => value.isPublic === true);
  const known = said.size > 0;
  const parts = [
    isPublic &&
      !said.has('everyone on the LibreChat server') &&
      say`everyone on the LibreChat server`,
    ...[...said.values()].map(
      ({ who, rights }) =>
        say`${who} (${joined([...rights.values()], say`; elsewhere in the export: `)})`
    ),
    listOf(agent.projectIds).length > 0 && say`everyone the server shared it with (older setting)`,
    agent.isCollaborative === true && say`others could change it`
  ].filter(Boolean);
  const missing = say`Save the answer of /api/permissions/agent/{_id} to see the names, or look at the sharing window of the agent in LibreChat`;
  assistant.access = joined(
    [
      joined(parts, '; ') ||
        (agent.isPublic === false ? say`not public` : say`the export does not say`),
      ...(known ? [] : [missing])
    ],
    '. '
  );
  if (['isPublic', 'projectIds', 'isCollaborative'].some(has)) {
    for (const key of ['/isPublic', '/projectIds', '/isCollaborative']) {
      claim(context, assistant, main, key, 'access', say`Sharing`, { reference: true });
    }
  } else noteSharing(context, assistant);
}

export function noteSharing({ ledger }, assistant) {
  ledger.note({
    assistant: assistant.key,
    what: say`Sharing`,
    outcome: 'manual',
    why: say`Who may use it is set per group in iHub. Before: ${assistant.access}.`
  });
}

/** Rights on prompts, servers, skills and assistants that are not in the export. */
export function settleOtherSharing(context) {
  const { of } = context;
  const nameOf = (type, id) => {
    const find = (kind, key) => of[kind].find(({ value }) => value._id === id)?.value[key];
    if (type === 'promptGroup') return [say`Prompt`, find('promptGroup', 'name')];
    if (type === 'mcpServer') return [say`MCP server`, find('mcp', 'serverName')];
    if (type === 'skill') return [say`Skill`, find('skill', 'name')];
    if (type === 'agent' || type === 'remoteAgent') return [say`Assistant`, null];
    return [type ? say`LibreChat ${asText(type)}` : say`Item of LibreChat`, null];
  };
  for (const { record, type, id, grants } of grantsOf(context)) {
    if (record.used) continue;
    const [kind, name] = nameOf(type, id);
    const thing = say`${kind} ${name || say`with the ID ${asText(id ?? '')}`}`;
    const why = name
      ? say`Set the access in iHub per group once it is there.`
      : say`Nothing in this export has this ID. Set the access in iHub per group if you move it.`;
    for (const grant of grants) {
      settleGrant(
        context,
        null,
        record,
        grant,
        lost(say`Sharing of ${thing} with ${grant.who}`, say`In LibreChat: ${grant.level}. ${why}`)
      );
    }
    settleByRules(context, record, ACL_RULES, null);
  }
  for (const record of of.group) {
    const { value } = record;
    const count = value.memberIds.length;
    const things = grantsOf(context)
      .filter(({ grants }) => grants.some(({ principalId }) => principalId === value._id))
      .map(({ id }) => of.agent.find(entry => entry.value._id === id)?.value.name);
    const opens = listNames([...new Set(things)]);
    const fate = manual(
      say`Group ${value.name}`,
      say`It had ${count} ${count === 1 ? say`member` : say`members`}. ${
        opens ? say`It could use ${opens}. ` : ''
      }Groups are not imported. Create it under Admin → Groups and give it the apps.`
    );
    for (const key of ['name', 'description', 'email', 'memberIds']) {
      settle(context, null, record, pointer(key), fate);
    }
    settleByRules(context, record, GROUP_RULES, null);
  }
  for (const { path, at, value } of of.role) {
    context.ledger.settle(
      path,
      at,
      lost(
        say`Rights of the role ${value.name}`,
        say`What people with this role could do on the LibreChat server. Set the rights per group under Admin → Groups.`
      )
    );
  }
}

const GROUP_RULES = Object.fromEntries(
  [
    '_id',
    '__v',
    'avatar',
    'source',
    'idOnTheSource',
    'tenantId',
    'createdAt',
    'updatedAt',
    'searchTokens',
    'nameTokens'
  ].map(key => [key, () => info(say`Bookkeeping of the group`)])
);

const ACL_RULES = Object.fromEntries(
  [
    '_id',
    '__v',
    'resourceType',
    'resourceId',
    'principalModel',
    'grantedBy',
    'grantedAt',
    'createdAt',
    'updatedAt',
    'inheritedFrom',
    'tenantId',
    'revision',
    'public'
  ].map(key => [key, () => info(say`Bookkeeping of the sharing`)])
);
