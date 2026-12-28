// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The planning assistant is the way to a planning agent: a template of the
 * agent form in planned mode. The two legacy `claude-style-agent` workflows
 * stay shipped switched off, so nothing new starts on the old path.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AGENT_TEMPLATES,
  PLANNING_ASSISTANT,
  formOfTemplate,
  offeredTemplates
} from '../../client/src/features/agents/utils/agentTemplates.js';
import { agentContentSchema } from '../validators/agentDefinitionSchema.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const readJson = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));

const LEGACY_WORKFLOWS = [
  'server/tests/fixtures/legacy-workflows/claude-style-agent.json',
  'server/tests/fixtures/legacy-workflows/claude-style-agent-phased.json'
];

/** A `t` over one language file of the shared translations. */
function translator(language) {
  const messages = readJson(`shared/i18n/${language}.json`);
  return key => {
    const value = key.split('.').reduce((node, part) => node?.[part], messages);
    assert.equal(typeof value, 'string', `${language}: ${key} is translated`);
    return value;
  };
}

describe('planning assistant', () => {
  const template = AGENT_TEMPLATES.find(entry => entry.id === PLANNING_ASSISTANT);

  it('is a planned agent that needs planned mode', () => {
    assert.ok(template);
    assert.equal(template.feature, 'agentPlannedMode');
    assert.equal(template.form.mode, 'planned');
    assert.equal(offeredTemplates(() => false).length, 0);
    assert.deepEqual(
      offeredTemplates(feature => feature === 'agentPlannedMode').map(entry => entry.id),
      [PLANNING_ASSISTANT]
    );
  });

  for (const language of ['en', 'de']) {
    it(`fills a form the server stores as a planned agent (${language})`, () => {
      const empty = { integrations: [], projects: [], mode: 'free' };
      const form = formOfTemplate(template, empty, translator(language));
      const stored = agentContentSchema.parse({
        name: form.name,
        goal: form.goal,
        description: form.description,
        instructions: form.instructions,
        mode: form.mode,
        planApproval: form.planApproval,
        tools: { webSearch: form.webSearch, upload: form.upload, integrations: [], projects: [] }
      });
      assert.equal(stored.mode, 'planned');
      assert.deepEqual(stored.planApproval, { required: false, coversLaterChanges: true });
      assert.ok(stored.instructions.length > 100);
    });
  }
});

describe('legacy claude-style-agent workflows', () => {
  for (const file of LEGACY_WORKFLOWS) {
    it(`ships ${path.basename(file)} switched off`, () => {
      assert.equal(readJson(file).enabled, false);
    });
  }
});
