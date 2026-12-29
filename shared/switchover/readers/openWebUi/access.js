// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { asText } from '../../ledger.js';
import { isObject, isText, listOf, plural } from './values.js';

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
  const add = (ids, names, one, many, page) => {
    const all = [...new Set(ids.map(asText))];
    const known = all.filter(id => names.has(id)).map(id => names.get(id));
    const unknown = all.filter(id => !names.has(id));
    if (known.length > 0) parts.push(`the ${plural(known, one, many)} ${known.join(', ')}`);
    if (unknown.length > 0) {
      parts.push(
        `${unknown.length} ${plural(unknown, one, many)} known here only by ID (${unknown.join(', ')}; ${page} in Open WebUI shows the names)`
      );
    }
  };
  add(groupIds, context.groups, 'group', 'groups', 'Admin Panel → Users → Groups');
  add(personIds, context.people, 'person', 'people', 'Admin Panel → Users');
  return parts.join(' and ');
}

/**
 * Up to 0.7 `access_control: null` means everyone and `{}` nobody else; from
 * 0.8 an empty `access_grants` list means nobody else. Mixing them up would
 * open private assistants, so the key decides.
 */
export function describeAccess(context, value) {
  const everyone = 'everyone who can sign in';
  const nobody = 'private: only its owner and the administrators';
  const say = (read, write, others = []) =>
    [read || nobody, write && `it could be edited by ${write}`, ...others]
      .filter(Boolean)
      .join('; ');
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
      return [whoIs(context, ids('group'), ids('user')), ...more].filter(Boolean).join(' and ');
    };
    const rights = new Set(all.map(grant => grant.permission));
    const others = [...rights]
      .filter(right => right !== 'read' && right !== 'write')
      .map(right => `the right "${asText(right)}" had ${of(right)}`);
    return say(of('read'), of('write'), others);
  }
  if (!('access_control' in value)) return '';
  if (value.access_control === null) return everyone;
  const of = rule => whoIs(context, listOf(rule?.group_ids), listOf(rule?.user_ids));
  return say(of(value.access_control?.read), of(value.access_control?.write));
}

export const ACCESS_KEYS = ['access_grants', 'access_control'];
