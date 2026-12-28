// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What an export of chats looks like, version 1 (`docs/chat-export.md`): the JSON and the
 * Markdown file of a chat, the overview and the README. Pure: everything is handed in.
 *
 * A change of the JSON that a reader has to know raises `CHAT_EXPORT_FORMAT_VERSION`.
 *
 * @module services/chatExport/chatExportFormat
 */
import { CHAT_EXPORT_FORMAT, CHAT_EXPORT_FORMAT_VERSION } from './chatExportSettings.js';

const HEAD = Object.freeze({ format: CHAT_EXPORT_FORMAT, version: CHAT_EXPORT_FORMAT_VERSION });

const compact = object =>
  Object.fromEntries(
    Object.entries(object).filter(([, value]) => value !== undefined && value !== null)
  );

/** What kind of chat it is, for somebody who does not know iHub's fields. */
function kindOf(chat) {
  if (chat.kind === 'delegate') return 'sub-agent';
  if (chat.temporary === true) return 'temporary';
  return 'chat';
}

const ratingOf = entry =>
  entry
    ? compact({
        value: entry.rating,
        scale: entry.scale || 'stars',
        comment: entry.comment || undefined,
        at: entry.timestamp
      })
    : undefined;

/**
 * One message. The fields a reader needs have a name of their own; what else iHub stored with
 * the message is under `details` as it is.
 */
function messageOf(message, { model, rating, pathOf }) {
  const {
    id,
    role,
    content,
    ts,
    runId,
    truncated,
    model: usedModel,
    sources,
    activity,
    attachments,
    artifacts,
    ...details
  } = message;
  const { toolActivity, ...otherActivity } = activity || {};
  const files = (list, origin) =>
    (Array.isArray(list) ? list : []).map(file =>
      compact({ id: file?.id, name: file?.name, origin, path: pathOf(file?.id) })
    );
  const allFiles = [...files(attachments, 'uploaded'), ...files(artifacts, 'made')];
  return compact({
    id,
    role,
    at: ts,
    text: content ?? '',
    // iHub stores a very long text up to a limit; this says that it did.
    cut: truncated,
    model: role === 'assistant' ? usedModel || model || undefined : undefined,
    runId,
    sources: sources?.items?.length ? sources.items : undefined,
    toolCalls: toolActivity?.items?.length ? toolActivity.items : undefined,
    files: allFiles.length ? allFiles : undefined,
    rating: ratingOf(rating),
    details:
      Object.keys(details).length || Object.keys(otherActivity).length
        ? { ...details, ...(Object.keys(otherActivity).length ? { activity: otherActivity } : {}) }
        : undefined
  });
}

/**
 * The JSON of one chat.
 *
 * @param {Object} params
 * @param {Object} params.chat - The stored chat
 * @param {Object[]} params.messages - The stored messages
 * @param {Object} params.person - Whose chat it is (`peopleOf`)
 * @param {Object[]} params.files - `{ id, name, origin, path? , missing? }`
 * @param {(message: Object) => Object|null} params.ratingOfMessage
 */
export function chatJson({ chat, messages, person, files, ratingOfMessage }) {
  const paths = new Map(files.map(({ id, path }) => [id, path]));
  return {
    ...HEAD,
    ...compact({
      id: chat.id,
      title: chat.title,
      kind: kindOf(chat),
      parentChatId: chat.parentChatId,
      person,
      appId: chat.appId,
      agent: chat.agent,
      model: chat.modelId,
      projectId: chat.projectId,
      createdAt: chat.createdAt,
      lastMessageAt: chat.lastMessageAt,
      settings: chat.settings,
      variables: chat.variables,
      metadata: chat.metadata
    }),
    messages: messages.map(message =>
      messageOf(message, {
        model: chat.modelId,
        rating: ratingOfMessage(message),
        pathOf: id => paths.get(id)
      })
    ),
    files
  };
}

const ROLES = { user: 'Person', assistant: 'Answer' };

const line = value =>
  String(value ?? '')
    .replaceAll(/\s+/g, ' ')
    .trim();

/** One message as Markdown lines. */
function messageMarkdown(message) {
  const out = ['', '---', '', `## ${ROLES[message.role] || line(message.role)}, ${message.at}`];
  out.push('', message.text);
  if (message.cut) out.push('', '*iHub stored only the first part of this text.*');
  for (const file of message.files || []) {
    const where = file.path ? ` (${file.path})` : '';
    out.push('', `File: ${line(file.name || file.id)}${where}`);
  }
  if (message.sources) {
    const sources = message.sources.map(({ url, title, id }) => {
      const link = typeof url === 'string' ? ` <${url}>` : '';
      return `- ${line(title || id)}${link}`;
    });
    out.push('', 'Sources:', '', ...sources);
  }
  if (message.rating) {
    const { value, scale, comment } = message.rating;
    const said = comment ? `. ${line(comment)}` : '';
    out.push('', `Rating (${scale}): ${value}${said}`);
  }
  return out;
}

/** The same chat to read: the JSON of {@link chatJson} as Markdown. */
export function chatMarkdown(json) {
  const person = json.person.name || json.person.id;
  const out = [
    `# ${line(json.title) || 'Chat without a title'}`,
    '',
    `- Person: ${line(person)}`,
    json.appId && `- App: ${line(json.appId)}`,
    json.model && `- Model: ${line(json.model)}`,
    json.kind === 'temporary' && '- Temporary chat',
    json.parentChatId && `- Sub-agent of the chat ${json.parentChatId}`,
    `- Started: ${json.createdAt ?? 'unknown'}`,
    `- Last message: ${json.lastMessageAt ?? 'unknown'}`,
    ...json.messages.flatMap(messageMarkdown)
  ].filter(entry => typeof entry === 'string');
  const missing = json.files.filter(file => file.missing);
  if (missing.length) {
    const names = missing.map(file => `- ${line(file.name || file.id)}`);
    out.push('', '---', '', 'Files that no longer exist:', '', ...names);
  }
  return `${out.join('\n')}\n`;
}

/** The overview of an export, in its last ZIP file. */
export function overviewJson({ record, counts, parts, retention, ihubVersion }) {
  return {
    ...HEAD,
    ...compact({
      ihubVersion,
      createdAt: new Date().toISOString(),
      startedBy: record.ownerName,
      scope: record.scope,
      person: record.scope === 'all' ? null : { id: record.userId, name: record.personName },
      period: compact({ from: record.from, to: record.to })
    }),
    zipFiles: parts,
    ...counts,
    retention
  };
}

/** The README of an export. */
export const readmeOf = ({ scope }) => `# Export of chats from iHub

This export is a set of ZIP files. Unpack all of them into the same folder.${
  scope === 'own' ? '' : ' All have the same\npassword.'
}

- \`overview.json\`: what the export holds, for which period, and how long iHub keeps chats and
  files. It is in the last ZIP file.
- \`people.json\`: whose chats these are.
- \`chats/<date>_<id>/chat.md\`: a chat to read.
- \`chats/<date>_<id>/chat.json\`: the same chat with all its data.
- \`chats/<date>_<id>/files/\`: the files people uploaded and the files iHub made.

With a chosen period, each chat that began before its end and was last used after its start is
here, always as a whole. iHub deletes chats and files after
some time, so what was deleted before the export is not here. When only the text of an uploaded
file is left, the export holds the text (\`.txt\`). \`chat.json\` names every file that is gone.
${
  scope === 'own'
    ? '\nSome apps do not allow exports. Their chats are not here; `overview.json` counts them as\n`leftOutChats`.\n'
    : ''
}`;
