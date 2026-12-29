// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { pointer } from '../../ledger.js';
import { whoIs } from './access.js';
import { listOf, lost, settleKeys } from './values.js';

/**
 * Groups and people.
 *
 * @module shared/switchover/readers/openWebUi/people
 */

export function readGroup(context, { path, value, at }) {
  const { ledger } = context;
  const what = say`Group ${value.name}`;
  const fate = {
    outcome: 'manual',
    why: say`iHub takes groups from your sign-in system. Set up this group there or in iHub, and choose its apps.`
  };
  for (const key of ['name', 'description', 'member_count', 'permissions', 'data']) {
    ledger.settle(path, at + pointer(key), { what, ...fate });
  }
  const members = [
    ...listOf(value.user_ids),
    ...context
      .of('person')
      .filter(person => listOf(person.value.group_ids).includes(value.id))
      .map(person => person.value.id)
  ];
  ledger.settle(path, `${at}/user_ids`, {
    what: say`${what}, members`,
    ...fate,
    why: say`Members: ${whoIs(context, [], members) || say`none`}. ${fate.why}`
  });
  settleKeys(ledger, path, at, null, say`Bookkeeping of Open WebUI`, [
    'id',
    'parent_group_id',
    'user_id',
    'created_at',
    'updated_at'
  ]);
}

/** An account. iHub takes people from the sign-in system; only what they typed in themselves is lost. */
export function readPerson(context, { path, value, at }) {
  const { ledger } = context;
  const what = say`Person ${value.name}`;
  settleKeys(
    ledger,
    path,
    at,
    null,
    what,
    ['name', 'email', 'username', 'role', 'group_ids', 'groups', 'is_active'],
    say`iHub takes people and their groups from your sign-in system.`
  );
  settleKeys(ledger, path, at, null, say`${what}, bookkeeping of Open WebUI`, [
    'id',
    'profile_image_url',
    'presence_state',
    'status_emoji',
    'status_message',
    'status_expires_at',
    'last_active_at',
    'updated_at',
    'created_at'
  ]);
  for (const key of Object.keys(value)) {
    ledger.settle(path, at + pointer(key), {
      what: say`${what}, ${key}`,
      ...lost(say`Personal settings of Open WebUI are not moved. Values are not shown here.`),
      secret: true
    });
  }
}
