// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { joined, say } from '../../messages.js';
import { asText, canonical, isSecretPath, leavesOf, pointer } from '../../ledger.js';
import { withoutKeysInPaths } from '../../secrets.js';
import { isEmpty, isObject, unescapeKey } from './values.js';

/**
 * What becomes of single fields, and the ways to say so in the report.
 *
 * @module shared/switchover/readers/libreChat/fates
 */

const BOOKKEEPING = say`LibreChat needs it for itself. The app does not.`;
export const info = (what, why = BOOKKEEPING) => ({ what, outcome: 'info', why });
export const lost = (what, why) => ({ what, outcome: 'lost', why });
export const manual = (what, why) => ({ what, outcome: 'manual', why });
export const OFF = say`Switched off.`;

/** A switch: nothing is lost while it is off. */
export const whenOn = (what, why) => value =>
  value === false || value === 'none' || value === 'off' ? info(what, OFF) : lost(what, why);
/** A value that has no effect while it is the usual one. */
const unless = (usual, what, why) => value =>
  usual.includes(value) ? info(what, say`At its usual value.`) : lost(what, why);

const NO_SAMPLING = say`An iHub app has no such setting; the model decides.`;
const NO_LENGTH = say`In iHub this limit belongs to the model and is the same for all apps.`;
/** Three providers, three names for one setting. */
export const THINKING_KEYS = ['reasoning_effort', 'thinkingLevel', 'effort'];

/** Model settings, in `model_parameters` of an agent and at the top of a preset. */
export const PARAMETER_RULES = {
  top_p: unless([1], say`Top P`, NO_SAMPLING),
  topP: unless([1], say`Top P`, NO_SAMPLING),
  topK: () => lost(say`Top K`, NO_SAMPLING),
  presence_penalty: unless([0], say`Presence penalty`, NO_SAMPLING),
  frequency_penalty: unless([0], say`Frequency penalty`, NO_SAMPLING),
  max_tokens: () => lost(say`Longest answer`, NO_LENGTH),
  maxTokens: () => lost(say`Longest answer`, NO_LENGTH),
  max_output_tokens: () => lost(say`Longest answer`, NO_LENGTH),
  maxOutputTokens: () => lost(say`Longest answer`, NO_LENGTH),
  maxContextTokens: () => lost(say`Length of the remembered chat`, NO_LENGTH),
  max_context_tokens: () => lost(say`Length of the remembered chat`, NO_LENGTH),
  fileTokenLimit: () => lost(say`Limit for text from files`, NO_LENGTH),
  stop: () =>
    lost(
      say`Stop words`,
      say`An iHub app cannot end an answer at a certain word. Say it in the instructions.`
    ),
  thinking: value =>
    value === false
      ? info(say`Thinking`, OFF)
      : manual(
          say`Thinking`,
          say`Switch on thinking in the app editor if the model does not think by itself.`
        ),
  thinkingBudget: () =>
    lost(
      say`Thinking budget`,
      say`iHub has thinking levels instead of a budget. Choose one in the app editor.`
    ),
  reasoning_summary: whenOn(say`Summary of the reasoning`, NO_SAMPLING),
  reasoning_mode: unless(['standard'], say`Reasoning mode`, NO_SAMPLING),
  reasoning_context: () => lost(say`Reasoning context`, NO_SAMPLING),
  verbosity: () => lost(say`Verbosity`, say`${NO_SAMPLING} Say it in the instructions.`),
  url_context: whenOn(
    say`Reading of web addresses`,
    say`The model read addresses in a question by itself.`
  ),
  resendFiles: value =>
    value === false
      ? lost(
          say`Files are sent once only`,
          say`iHub keeps the files of a chat for later questions.`
        )
      : info(
          say`Files are sent again with later questions`,
          say`iHub keeps them for later questions too.`
        ),
  resendImages: whenOn(say`Images are sent again`, say`Decided by iHub.`),
  imageDetail: unless(['auto'], say`Image detail`, NO_SAMPLING),
  promptCache: () => info(say`Prompt cache`, say`Changes cost and speed, not the answers.`),
  promptCacheTtl: () => info(say`Prompt cache`, say`Changes cost and speed, not the answers.`),
  stream: value =>
    value === false
      ? lost(say`Answers appear in one piece`, say`iHub shows an answer while it is written.`)
      : info(say`Answers appear while they are written`, say`The same in iHub.`),
  thinkingDisplay: () =>
    lost(say`Display of the thinking`, say`iHub decides what people see of the thinking.`),
  additionalModelRequestFields: () => lost(say`Extra fields sent to the model`, NO_SAMPLING),
  useResponsesApi: () => info(say`OpenAI interface`, say`In iHub this belongs to the model.`),
  disableStreaming: whenOn(
    say`Answers appear in one piece`,
    say`iHub shows an answer while it is written.`
  ),
  region: value =>
    manual(
      say`Region of the model`,
      say`The model ran in ${value}. If the place matters, pick a model in the same region.`
    )
};

export const OWNER_WHY = say`An iHub app has no owner. The administrators look after it.`;
export const CODING_WHY = say`It belongs to the coding workspace of LibreChat, which iHub does not have.`;
export const PICTURE_WHY = say`iHub apps use an icon and a colour. Choose them in the app editor.`;

/** Fields of an agent whose fate depends on nothing else in the export. */
export const AGENT_RULES = {
  _id: () => info(say`Bookkeeping of LibreChat`),
  __v: () => info(say`Bookkeeping of LibreChat`),
  id: () => info(say`ID in LibreChat`),
  author: () => info(say`ID of the owner`, OWNER_WHY),
  created_at: () => info(say`Dates`),
  object: () => info(say`Bookkeeping of LibreChat`),
  updatedBy: () => info(say`Bookkeeping of LibreChat`),
  tenantId: () => info(say`Bookkeeping of LibreChat`),
  createdAt: () => info(say`Dates`),
  updatedAt: () => info(say`Dates`),
  version: () => info(say`Number of versions`),
  actionsHash: () => info(say`Bookkeeping of LibreChat`),
  isEditable: () =>
    info(say`Rights of the person who made the export`, say`It says nothing about the assistant.`),
  access_level: () => info(say`Bookkeeping of LibreChat`),
  favoriteCount: () => info(say`Popularity`, say`iHub counts for itself.`),
  favoriteRaisedAt: () => info(say`Popularity`, say`iHub counts for itself.`),
  mcpServerGrants: () =>
    info(say`Origin of the MCP servers`, say`The servers are listed one by one with their tools.`),
  marketplace: value =>
    value?.disabled === true
      ? lost(
          say`Blocked in the marketplace of LibreChat`,
          say`LibreChat had blocked this assistant. Check it before you switch on the app.`
        )
      : info(
          say`Origin in the marketplace`,
          say`The app has no link to the marketplace of LibreChat.`
        ),
  additional_instructions: () =>
    manual(say`Additional instructions`, say`Add them to the instructions of the app by hand.`),
  runtime: () => info(say`Kind of assistant`, say`Taken from its other settings.`),
  authorName: () => lost(say`Owner`, OWNER_WHY),
  owner_contact: () => lost(say`Owner`, OWNER_WHY),
  support_contact: () => ({
    ...lost(
      say`Contact for questions`,
      say`An iHub app has no contact. Add it to the description by hand.`
    ),
    contact: true
  }),
  avatar: () => lost(say`Picture`, PICTURE_WHY),
  category: unless(['general'], say`Category`, say`Choose a category for the app in iHub.`),
  is_promoted: whenOn(
    say`Shown at the top of the marketplace`,
    say`Arrange the apps in iHub by hand.`
  ),
  recursion_limit: () =>
    lost(say`Limit of steps`, say`iHub has its own limit for the steps of an answer.`),
  hide_sequential_outputs: whenOn(
    say`Hidden answers of earlier assistants`,
    say`An iHub app has no chain of assistants.`
  ),
  end_after_tools: whenOn(
    say`Stops after its tools`,
    say`In iHub the model always writes an answer.`
  ),
  text_only: whenOn(
    say`Images are kept from the model`,
    say`iHub sends images if the model can read them.`
  ),
  allow_parameter_overrides: whenOn(say`Other programs may change its settings`, NO_SAMPLING),
  allow_caller_instructions: whenOn(
    say`Other programs may add instructions`,
    say`It concerns use of the assistant through the LibreChat API.`
  ),
  memory_scope: () =>
    lost(
      say`Memory of its own`,
      say`What the assistant remembered about people is not in an export.`
    ),
  memory_access: whenOn(
    say`Use of memories`,
    say`What LibreChat remembered about people is not in an export.`
  ),
  stateful_code_sessions: whenOn(say`Lasting code sessions`, CODING_WHY),
  stateful_code_environment: () => lost(say`Shared code environment`, CODING_WHY),
  code_environment_id: () => lost(say`Code environment`, CODING_WHY),
  code_environment_ids: () => lost(say`Code environment`, CODING_WHY),
  code_workspace_id: () => lost(say`Code environment`, CODING_WHY),
  code_additional_workspace_ids: () => lost(say`Code environment`, CODING_WHY),
  repositoryInstructions: whenOn(say`Instructions of a code repository`, CODING_WHY),
  git_identity: () => lost(say`Git name`, CODING_WHY),
  skill_authoring_enabled: whenOn(
    say`Writing of skills`,
    say`An iHub app does not write skills for others.`
  ),
  secret_tools: () =>
    manual(
      say`Tools with a stored key`,
      say`The keys stay in LibreChat. An admin has to enter them in iHub.`
    ),
  sdk_runtime: () =>
    lost(
      say`Runs on another system`,
      say`This assistant only passes questions to a remote system. The app cannot do that and answers with a model of its own.`
    ),
  imageEdit: whenOn(say`Editing of images`, say`Pick a model in iHub that creates images.`)
};

export const isSecret = (at, value) => typeof value === 'string' && isSecretPath(at);

/** An address without a key: some servers take it as `?key=…`, `user:password@` or in the path. */
export function addressOf(url) {
  try {
    const parsed = new URL(url);
    const isBare = !parsed.search && !parsed.username && !parsed.password;
    const clean = withoutKeysInPaths(isBare ? url : `${parsed.origin}${parsed.pathname}`, 'KEY');
    return { url: clean, hidden: clean !== url };
  } catch {
    return { url, hidden: false };
  }
}

/** Whether a value stays out of the report: a key, or an address that can hold one. */
export const hidesKey = (at, value) =>
  isSecret(at, value) || (typeof value === 'string' && addressOf(value).hidden);

const VALUE_LENGTH = 80;
/** A value for the text of a line. */
export function inWords(at, value) {
  if (isSecret(at, value)) return '••••';
  const text = asText(typeof value === 'string' ? addressOf(value).url : value)
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > VALUE_LENGTH
    ? `${text.slice(0, VALUE_LENGTH).replace(/[\uD800-\uDBFF]$/, '')}…`
    : text;
}

/**
 * Settle several values with one fate. The report shows them as one line with
 * the first value, so the line names all of them.
 */
export function settleMany(context, assistant, record, pointers, fate) {
  const { ledger } = context;
  const taken = pointers
    .map(at => ({ at, entry: settle(context, assistant, record, at, fate) }))
    .filter(({ entry }) => entry);
  if (taken.length < 2) return;
  const names = taken.map(({ at }) => {
    const name = unescapeKey(at.slice(1)).replace(/\//g, ' › ');
    return fate.outcome === 'info'
      ? name
      : `${name} = ${inWords(at, ledger.valueAt(record.path, record.at + at))}`;
  });
  for (const { entry } of taken) {
    entry.why = joined([fate.why, say`Fields: ${names.join('; ')}.`]);
  }
}

/** The values another record holds too. The rest stays open. */
export function settleSame(context, assistant, record, first, what) {
  const { ledger } = context;
  for (const [at, value] of leavesOf(record.value)) {
    if (isEmpty(value)) continue;
    if (canonical(ledger.valueAt(first.path, first.at + at)) !== canonical(value)) continue;
    settle(context, assistant, record, at, {
      ...info(what, say`The same is in ${first.path}.`),
      secret: hidesKey(at, value)
    });
  }
}

/** Settle every known field that has a value. Fields without a rule stay open. */
export function settleByRules(context, record, rules, assistant, { at = '' } = {}) {
  const object = context.ledger.valueAt(record.path, record.at + at);
  if (!isObject(object)) return;
  const groups = new Map();
  for (const [key, value] of Object.entries(object)) {
    if (!Object.hasOwn(rules, key) || isEmpty(value)) continue;
    const fate = rules[key](value);
    const id = JSON.stringify(fate);
    if (!groups.has(id)) groups.set(id, { fate, pointers: [] });
    groups.get(id).pointers.push(at + pointer(key));
  }
  for (const { fate, pointers } of groups.values()) {
    settleMany(context, assistant, record, pointers, fate);
  }
}

/** Claim a value that is there. An empty one is reported as empty by the ledger. */
export function claim(context, assistant, record, at, slot, what, more) {
  if (isEmpty(context.ledger.valueAt(record.path, record.at + at))) return null;
  return context.ledger.claim(record.path, record.at + at, {
    assistant: assistant.key,
    slot,
    what,
    ...more
  });
}

export function settle(context, assistant, record, at, fate) {
  if (isEmpty(context.ledger.valueAt(record.path, record.at + at))) return null;
  return context.ledger.settle(record.path, record.at + at, {
    assistant: assistant?.key ?? null,
    ...fate
  });
}

/** Somebody without edit rights gets an agent without its tools and files. */
export function nobody(context, does) {
  const partial = context.assistants.filter(one => one.partial).map(({ name }) => name || say`one`);
  return partial.length > 0
    ? say`No assistant in this export ${does}, as far as it shows: ${joined(partial, ', ')} came without tools and files.`
    : say`No assistant in this export ${does}.`;
}
