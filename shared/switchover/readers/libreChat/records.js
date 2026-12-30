// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { asText, pointer } from '../../ledger.js';
import { isObject } from './values.js';

/**
 * Which record of an export is what: agents, presets, tools, files, chats, …
 *
 * @module shared/switchover/readers/libreChat/records
 */

const AGENT_FIELDS = [
  'provider',
  'model_parameters',
  'tool_kwargs',
  'conversation_starters',
  'author',
  'instructions'
];

/** Fields no other product has in an assistant. */
const OWN_FIELDS = [
  'model_parameters',
  'tool_resources',
  'tool_kwargs',
  'agent_ids',
  'end_after_tools',
  'hide_sequential_outputs',
  'recursion_limit'
];

/** An agent somebody wrote down or cut out, without its ID. */
const isAgentWithoutId = value =>
  !('id' in value) &&
  !('_id' in value) &&
  typeof value.name === 'string' &&
  typeof value.instructions === 'string' &&
  (OWN_FIELDS.some(key => key in value) ||
    (typeof value.provider === 'string' && typeof value.model === 'string'));
const isAgent = value =>
  isObject(value) &&
  ((typeof value.id === 'string' &&
    value.id.startsWith('agent_') &&
    AGENT_FIELDS.some(key => key in value)) ||
    isAgentWithoutId(value));
/** An entry of an agent's history: the whole agent, often without any ID. */
const isSnapshot = value =>
  isObject(value) &&
  !('_id' in value) &&
  !('presetId' in value) &&
  typeof value.provider === 'string' &&
  'model' in value &&
  ['instructions', 'tools', 'model_parameters', 'conversation_starters'].some(key => key in value);
function isHistory(value) {
  if (!Array.isArray(value) || value.length === 0 || !value.every(isSnapshot)) return false;
  const ids = value.map(entry => entry.id).filter(Boolean);
  if (value.length === 1) return ids.length === 0;
  return new Set(ids).size <= 1;
}
const isFileRecord = value =>
  isObject(value) && typeof value.file_id === 'string' && typeof value.filename === 'string';
const isChat = value =>
  isObject(value) &&
  typeof value.conversationId === 'string' &&
  ['messages', 'messagesTree', 'messageId', 'endpoint'].some(key => key in value);
const isPreset = value =>
  isObject(value) &&
  'endpoint' in value &&
  ['presetId', 'promptPrefix', 'chatGptLabel', 'modelLabel'].some(key => key in value);
const isAction = value =>
  isObject(value) && typeof value.action_id === 'string' && isObject(value.metadata);
const isPromptGroup = value =>
  isObject(value) &&
  typeof value.name === 'string' &&
  ('productionId' in value || isObject(value.productionPrompt));
const isPrompt = value =>
  isObject(value) && typeof value.prompt === 'string' && 'groupId' in value && !('from' in value);
/** A skill: a list entry comes without `body`, the text. */
const isSkill = value =>
  isObject(value) &&
  typeof value.name === 'string' &&
  typeof value.description === 'string' &&
  !('productionId' in value) &&
  (typeof value.body === 'string' ||
    [
      'fileCount',
      'alwaysApply',
      'userInvocable',
      'disableModelInvocation',
      'allowedTools',
      'displayTitle',
      'frontmatter'
    ].some(key => key in value));
const isSkillFile = value =>
  isObject(value) && typeof value.relativePath === 'string' && typeof value.filename === 'string';
const isSkillVersion = value =>
  isObject(value) && typeof value.skillId === 'string' && 'fromVersion' in value;
/** The answer of `/api/permissions/{type}/{id}`: who may use one thing. */
const isPermissions = value =>
  isObject(value) &&
  Array.isArray(value.principals) &&
  ('resourceId' in value || 'resourceType' in value || 'public' in value);
const isGroup = value =>
  isObject(value) && typeof value.name === 'string' && Array.isArray(value.memberIds);
const isRole = value =>
  isObject(value) &&
  typeof value.name === 'string' &&
  isObject(value.permissions) &&
  Object.values(value.permissions).every(isObject);
const isAcl = value =>
  isObject(value) && 'resourceType' in value && 'principalType' in value && 'permBits' in value;
const isAccessRole = value => isObject(value) && 'accessRoleId' in value && 'permBits' in value;
/** What LibreChat adds to a server it has looked at. Without edit rights the address is left out. */
const MCP_ANSWER_FIELDS = ['toolFunctions', 'initDuration', 'requiresOAuth', 'inspectionFailed'];
const isMcpServer = value =>
  isObject(value) &&
  ((typeof value.serverName === 'string' && isObject(value.config)) ||
    (typeof value.type === 'string' &&
      /^(stdio|sse|websocket|streamable-http|http)$/.test(value.type) &&
      ['url', 'command', ...MCP_ANSWER_FIELDS].some(key => key in value)) ||
    (typeof value.url === 'string' && MCP_ANSWER_FIELDS.some(key => key in value)));

export const KINDS = [
  ['agent', isAgent],
  ['history', isHistory],
  ['permissions', isPermissions],
  ['skillVersion', isSkillVersion],
  ['skillFile', isSkillFile],
  ['file', isFileRecord],
  ['chat', isChat],
  ['preset', isPreset],
  ['action', isAction],
  ['promptGroup', isPromptGroup],
  ['prompt', isPrompt],
  ['group', isGroup],
  ['skill', isSkill],
  ['role', isRole],
  ['acl', isAcl],
  ['accessRole', isAccessRole],
  ['mcp', isMcpServer]
];
/** Kinds that only LibreChat writes. The others are read when one of these is there too. */
const PROOF = new Set(['agent', 'preset', 'action', 'promptGroup', 'acl']);
/** Said of every ID, date and counter, so that no line comes without a reason. */
export const isProof = ({ kind, value }) =>
  PROOF.has(kind) ||
  (kind === 'history' && value.some(({ id }) => asText(id).startsWith('agent_')));

export function findRecords(root) {
  const found = [];
  const visit = (value, at, depth) => {
    if (depth > 5 || value === null || typeof value !== 'object') return;
    const kind = KINDS.find(([, is]) => is(value))?.[0];
    if (kind) {
      found.push({ kind, value, at });
      return;
    }
    for (const [key, child] of Object.entries(value)) visit(child, at + pointer(key), depth + 1);
  };
  visit(root, '', 0);
  return found;
}

/**
 * `{"$oid": x}`, `{"$date": x}` and the number forms of a database export as plain values. What
 * has none of them is not copied.
 */
function plain(value) {
  if (Array.isArray(value)) {
    const items = value.map(plain);
    return items.some((item, index) => item !== value[index]) ? items : value;
  }
  if (!isObject(value)) return value;
  const keys = Object.keys(value);
  if (keys.length === 1) {
    const [key] = keys;
    if (key === '$oid') return value.$oid;
    if (key === '$date') return plain(value.$date);
    if (['$numberInt', '$numberLong', '$numberDouble', '$numberDecimal'].includes(key)) {
      return Number(value[key]);
    }
  }
  const entries = keys.map(key => [key, plain(value[key])]);
  return entries.some(([key, entry]) => entry !== value[key]) ? Object.fromEntries(entries) : value;
}

/** A JSON file, or one JSON document per line, which is what `mongoexport` writes by default. */
export function parseFile(files, path) {
  if (!/\.(json|jsonl|ndjson)$/i.test(path)) return undefined;
  const root = files.json(path);
  if (root !== undefined) return plain(root);
  return files.jsonLines(path)?.map(plain);
}
