// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The fixed texts of a run's end (`services/agents/endTexts.js`): each has a
 * code, and each code has an English and a German text for the agent page.
 *
 * Run: `node --test server/tests/agent-end-texts.test.js`
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  END_ACTIONS,
  END_RESULTS,
  actionCodeOf,
  resultCodeOf
} from '../services/agents/endTexts.js';
import { fallbackEnd } from '../services/agents/agentRunEnd.js';
import { endOfPlanRun } from '../services/agents/planTools.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const texts = language =>
  JSON.parse(fs.readFileSync(path.join(here, '../../shared/i18n', `${language}.json`), 'utf8'))
    .agents.endText;

describe('agents: the fixed texts of a run end', () => {
  it('finds the code of a fixed text and none for a text the agent wrote', () => {
    assert.equal(resultCodeOf(END_RESULTS.run_failed), 'run_failed');
    assert.equal(resultCodeOf(` ${END_RESULTS.plan_stopped} `), 'plan_stopped');
    assert.equal(actionCodeOf(END_ACTIONS.answer_in_chat), 'answer_in_chat');
    assert.equal(resultCodeOf('The report is sent.'), null);
    assert.equal(actionCodeOf('Give me access to the folder.'), null);
    assert.equal(resultCodeOf(undefined), null);
    assert.equal(actionCodeOf(null), null);
  });

  it('gives every text one code', () => {
    assert.equal(new Set(Object.values(END_RESULTS)).size, Object.keys(END_RESULTS).length);
    assert.equal(new Set(Object.values(END_ACTIONS)).size, Object.keys(END_ACTIONS).length);
  });

  for (const language of ['en', 'de']) {
    it(`has a text in ${language} for every code, and no text without a code`, () => {
      const translated = texts(language);
      assert.deepEqual(Object.keys(translated.result).sort(), Object.keys(END_RESULTS).sort());
      assert.deepEqual(Object.keys(translated.action).sort(), Object.keys(END_ACTIONS).sort());
      for (const text of [
        ...Object.values(translated.result),
        ...Object.values(translated.action)
      ]) {
        assert.ok(typeof text === 'string' && text.trim() !== '');
      }
    });
  }

  it('keeps the English texts of the client in step with the ones the agent reads', () => {
    const english = texts('en');
    assert.deepEqual(english.result, { ...END_RESULTS });
    assert.deepEqual(english.action, { ...END_ACTIONS });
  });

  it('knows the texts of a run that failed, waits or had its plan stopped', () => {
    const failed = fallbackEnd({ status: 'error' });
    assert.equal(resultCodeOf(failed.result), 'run_failed');
    assert.equal(actionCodeOf(failed.action), 'send_task_again');
    const waits = fallbackEnd({ status: 'paused' });
    assert.equal(resultCodeOf(waits.result), 'run_waits');
    assert.equal(actionCodeOf(waits.action), 'answer_in_chat');
    assert.equal(resultCodeOf(fallbackEnd({ status: 'success', content: '' }).result), 'run_ended');
    assert.equal(resultCodeOf(fallbackEnd({ status: 'success', content: 'Sent.' }).result), null);
    const plan = endOfPlanRun({ status: 'failed' });
    assert.equal(resultCodeOf(plan.result), 'plan_failed');
    assert.equal(actionCodeOf(plan.action), 'see_plan_stop');
  });
});
