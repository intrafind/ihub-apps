// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where a file that is an answer of another chat comes from ("Use in app…" on
 * an answer, `chatAnswerAccess.js`), as a transcript keeps it with the file.
 *
 * The stored file has the full origin on `meta.answer`, the question included.
 * A message's attachment descriptor keeps less: the app, the chat title and the
 * time. Not the question, the model or the chat id: a share of the receiving
 * chat carries its descriptors, and the file name already names the chat.
 *
 * @module services/chat/answerOrigin
 */

const MAX_CHARS = 200;

const text = value =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, MAX_CHARS) : null;

/**
 * An app name as the app list has it: a string, or a map of languages to strings.
 *
 * @param {unknown} name
 * @returns {string|Object|null}
 */
function appNameOf(name) {
  if (typeof name === 'string') return text(name);
  if (!name || typeof name !== 'object' || Array.isArray(name)) return null;
  const kept = {};
  for (const [lang, value] of Object.entries(name).slice(0, 20)) {
    if (/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(lang) && text(value)) kept[lang] = text(value);
  }
  return Object.keys(kept).length > 0 ? kept : null;
}

/**
 * The part of an answer's origin a message's attachment descriptor keeps.
 *
 * @param {unknown} answer - `meta.answer` of a stored file, or a descriptor's `answer`.
 * @returns {{appId?: string, appName?: string|Object, chatTitle?: string, answeredAt?: string,
 *   shared?: true}|null}
 */
export function attachmentAnswerOrigin(answer) {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return null;
  const appId = text(answer.appId);
  const appName = appNameOf(answer.appName);
  const chatTitle = text(answer.chatTitle);
  const answeredAt = text(answer.answeredAt);
  return {
    ...(appId ? { appId } : {}),
    ...(appName ? { appName } : {}),
    ...(chatTitle ? { chatTitle } : {}),
    ...(answeredAt ? { answeredAt } : {}),
    ...(answer.shared === true ? { shared: true } : {})
  };
}
