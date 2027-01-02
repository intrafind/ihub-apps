// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { asText, pointer } from '../../ledger.js';
import { ACCESS_KEYS, describeAccess } from './access.js';
import { firstText, listOf, settleKeys, SWITCHED_OFF } from './values.js';

/**
 * Skills.
 *
 * @module shared/switchover/readers/openWebUi/skills
 */

export const SKILL_WHY = say`iHub reads skills in the same format. Import it under Admin → Skills and add it to the apps that need it.`;

export function readModelSkills(context, { model }, settle) {
  const skills = new Map(context.of('skill').map(({ value }) => [value.id, value]));
  listOf(model.meta?.skillIds).forEach((id, index) => {
    const skill = skills.get(id);
    const what = say`Skill ${firstText(skill?.name) || asText(id)}`;
    if (skill?.is_active === false) {
      settle(`/meta/skillIds/${index}`, what, {
        outcome: 'info',
        why: say`It was switched off in Open WebUI, so the assistant did not use it.`
      });
      return;
    }
    settle(`/meta/skillIds/${index}`, what, {
      outcome: 'manual',
      why: skill
        ? say`The app starts without this skill. ${SKILL_WHY}`
        : say`Its text is not in this export. Export it in Open WebUI (Workspace → Skills), import it in iHub under Admin → Skills and add it to the app.`
    });
  });
}

export function readSkill(context, { path, value, at }) {
  const { ledger } = context;
  const fate =
    value.is_active === false
      ? SWITCHED_OFF
      : {
          outcome: 'manual',
          why: say`iHub reads skills in the same format. Export this one from Open WebUI as a ZIP file, import it under Admin → Skills and add it to the apps that need it.`
        };
  const what = say`Skill ${value.name}`;
  for (const key of ['name', 'description', 'content', 'files', 'meta', 'is_active']) {
    ledger.settle(path, at + pointer(key), { what, ...fate });
  }
  for (const key of ACCESS_KEYS) {
    ledger.settle(path, at + pointer(key), {
      what: say`${what}, who could use it`,
      outcome: fate.outcome === 'info' ? 'info' : 'manual',
      why: say`Before: ${describeAccess(context, value)}. In iHub, set per group which skills it may use.`
    });
  }
  settleKeys(ledger, path, at, null, say`Bookkeeping of Open WebUI`, [
    'id',
    'user_id',
    'updated_at',
    'created_at',
    'user',
    'write_access'
  ]);
}
