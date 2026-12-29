// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { joined, say } from '../../messages.js';
import { asText } from '../../ledger.js';
import { isObject, isText, listOf } from './values.js';

/**
 * Who may use a thing, in words.
 *
 * @module shared/switchover/readers/openWebUi/access
 */

/** ID → name of every person the upload names, in the list of people or as the owner of a thing. */
export function peopleIn(context) {
  const found = new Map();
  const add = person => {
    if (isObject(person) && isText(person.id) && isText(person.name)) found.set(person.id, person);
  };
  for (const { value } of context.records) add(value?.user);
  for (const { value } of context.of('person')) add(value);
  const namesakes = new Map();
  for (const { name } of found.values()) namesakes.set(name, (namesakes.get(name) || 0) + 1);
  return new Map(
    [...found].map(([id, { name, email }]) => [
      id,
      namesakes.get(name) > 1 && isText(email) ? `${name} (${email})` : name
    ])
  );
}

/** Groups and people as a list of names, or `''`. An ID the upload has no name for is given as it is. */
export function whoIs(context, groupIds, personIds) {
  const parts = [];
  const add = (ids, names, [one, many, idOne, idMany], page) => {
    const all = [...new Set(ids.map(asText))];
    const known = all.filter(id => names.has(id)).map(id => names.get(id));
    const unknown = all.filter(id => !names.has(id));
    if (known.length > 0) parts.push(say`${known.length === 1 ? one : many} ${known.join(', ')}`);
    if (unknown.length > 0) {
      parts.push(
        say`${unknown.length === 1 ? idOne : say`${unknown.length} ${idMany}`} known here only by ID (${unknown.join(', ')}; ${page} in Open WebUI shows the names)`
      );
    }
  };
  add(
    groupIds,
    context.groups,
    [say`the group`, say`the groups`, say`1 group`, say`groups`],
    say`Admin Panel → Users → Groups`
  );
  add(
    personIds,
    context.people,
    [say`the person`, say`the people`, say`1 person`, say`people`],
    say`Admin Panel → Users`
  );
  return joined(parts, say` and `);
}

/**
 * Up to 0.7 `access_control: null` means everyone and `{}` nobody else; from
 * 0.8 an empty `access_grants` list means nobody else. Mixing them up would
 * open private assistants, so the key decides.
 */
export function describeAccess(context, value) {
  const everyone = say`everyone who can sign in`;
  const nobody = say`private: only its owner and the administrators`;
  const tell = (read, write, others = []) =>
    joined([read || nobody, write && say`it could be edited by ${write}`, ...others], '; ');
  if (Array.isArray(value.access_grants)) {
    const all = value.access_grants.filter(isObject);
    const of = permission => {
      const grants = all.filter(grant => grant.permission === permission);
      if (grants.some(g => g.principal_id === '*' || g.principal_type === 'anyone')) {
        return everyone;
      }
      const ids = type => grants.filter(g => g.principal_type === type).map(g => g.principal_id);
      const more = grants
        .filter(g => !['group', 'user'].includes(g.principal_type))
        .map(g => `${asText(g.principal_type)} ${asText(g.principal_id)}`);
      return joined([whoIs(context, ids('group'), ids('user')), ...more], say` and `);
    };
    const rights = new Set(all.map(grant => grant.permission));
    const others = [...rights]
      .filter(right => right !== 'read' && right !== 'write')
      .map(right => say`the right "${asText(right)}" had ${of(right)}`);
    return tell(of('read'), of('write'), others);
  }
  if (!('access_control' in value)) return '';
  if (value.access_control === null) return everyone;
  const of = rule => whoIs(context, listOf(rule?.group_ids), listOf(rule?.user_ids));
  return tell(of(value.access_control?.read), of(value.access_control?.write));
}

export const ACCESS_KEYS = ['access_grants', 'access_control'];
