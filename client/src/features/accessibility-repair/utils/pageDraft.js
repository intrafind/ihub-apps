// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The correction of a page while a person works on it: what they see at once,
 * and what is sent when they save. The server checks all of it again.
 *
 * A draft is `{ read, notRead }`. An item of it is one block, or several that
 * the person joined: `{ key, parts, entry, role, texts, box, headRows, headColumns, asText }`.
 */

const TEXT = /^(?:P|H[1-6]|LI|TOCI|Note|Caption|Link)$/;
/** What a text can become. */
const TEXT_ROLES = ['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'Caption'];

export const isText = ({ role }) => TEXT.test(role);
const isTable = ({ role, asText }) => role === 'Table' && !asText;
const widthOf = ({ entry }) =>
  Math.max(...entry.rows.map(row => row.reduce((sum, { colSpan = 1 }) => sum + colSpan, 0)));

const itemOf = entry => ({
  key: entry.id,
  parts: [entry.id],
  entry,
  role: entry.role,
  texts: [entry.text || ''],
  box: entry.box,
  headRows: entry.headRows,
  headColumns: entry.headColumns,
  asText: null
});

/** @param {{ blocks: Object[], notRead: Object[] }} page - From the server. */
export const draftOf = ({ blocks, notRead }) => ({
  read: blocks.map(itemOf),
  notRead: notRead.map(itemOf)
});

/** The roles a person can choose for an item. Its own is one of them. */
export function rolesOf({ role, entry, parts }) {
  // A text that is a picture for now can become a text again.
  if (!isText(entry) || entry.isMixed) return [role];
  const roles = parts.length > 1 ? TEXT_ROLES : [...TEXT_ROLES, 'Figure'];
  return roles.includes(entry.role) ? roles : [entry.role, ...roles];
}

export const canSilence = ({ entry }) => isText(entry) || entry.role === 'Figure';

/** Whether an item can be one with the item after it. */
export function canJoin(read, key) {
  const at = read.findIndex(item => item.key === key);
  const [item, next] = [read[at], read[at + 1]];
  if (!next) return false;
  if (item.entry.isMixed || next.entry.isMixed) return false;
  if (isText(item)) return isText(next);
  return isTable(item) && isTable(next) && widthOf(item) === widthOf(next);
}

const changed = (read, key, change) =>
  read.map(item => (item.key === key ? { ...item, ...change } : item));

/** @param {number} step - -1 up, 1 down. */
export function moved({ read, notRead }, key, step) {
  const at = read.findIndex(item => item.key === key);
  const next = [...read];
  const [item] = next.splice(at, 1);
  next.splice(at + step, 0, item);
  return { read: next, notRead };
}

/** Another role, or other heads of a table. */
export const withChange = ({ read, notRead }, key, change) => ({
  read: changed(read, key, change),
  notRead
});

export function joined({ read, notRead }, key) {
  const at = read.findIndex(item => item.key === key);
  const [item, next] = [read[at], read[at + 1]];
  return {
    read: [
      ...read.slice(0, at),
      { ...item, parts: [...item.parts, ...next.parts], texts: [...item.texts, ...next.texts] },
      ...read.slice(at + 2)
    ],
    notRead
  };
}

export const silenced = ({ read, notRead }, key) => ({
  read: read.filter(item => item.key !== key),
  notRead: [read.find(item => item.key === key), ...notRead]
});

/** Read from now on: after the last block that ends above it. */
export function revealed({ read, notRead }, key) {
  const item = notRead.find(own => own.key === key);
  const at = read.findLastIndex(({ box }) => box[1] >= item.box[3] - 2) + 1;
  return {
    read: [...read.slice(0, at), item, ...read.slice(at)],
    notRead: notRead.filter(own => own.key !== key)
  };
}

/**
 * What the server has to do to get from the page to the draft.
 *
 * @param {{ blocks: Object[] }} page
 * @param {Object} draft
 * @returns {{ order: number[], roles?: Object[], join?: number[][], tables?: Object[] }}
 */
export function correctionOf({ blocks }, { read, notRead }) {
  const wasRead = new Set(blocks.map(({ id }) => id));
  const roles = [
    ...read
      .filter(({ key, role, entry }) => role !== entry.role || !wasRead.has(key))
      .map(({ key, role }) => ({ id: key, role })),
    ...notRead
      .flatMap(({ parts }) => parts)
      .filter(id => wasRead.has(id))
      .map(id => ({ id, role: 'Artifact' }))
  ];
  const join = read.filter(({ parts }) => parts.length > 1).map(({ parts }) => parts);
  const tables = read
    .filter(({ entry }) => entry.role === 'Table')
    .flatMap(({ key, entry, headRows, headColumns, asText }) => {
      if (asText) return [{ id: key, asText }];
      const isSame = headRows === entry.headRows && headColumns === entry.headColumns;
      return isSame ? [] : [{ id: key, headRows, headColumns }];
    });
  return {
    order: read.flatMap(({ parts }) => parts),
    ...(roles.length ? { roles } : {}),
    ...(join.length ? { join } : {}),
    ...(tables.length ? { tables } : {})
  };
}

/** Whether there is anything to save. */
export const isCorrected = (page, draft) =>
  JSON.stringify(correctionOf(page, draft)) !== JSON.stringify(correctionOf(page, draftOf(page)));
