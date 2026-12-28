// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The list of workflows a new user sees (#4652): the shipped names fit a card
 * and differ, the office examples run, a card says what a workflow needs, and
 * migration V299 gives an updated installation the same texts.
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import configCache from '../configCache.js';
import { workflowRequirements } from '../services/workflow/workflowRequirements.js';
import { workflowConfigSchema } from '../validators/workflowConfigSchema.js';
import { createAgentStep } from '../services/workflow/v2/steps/AgentStep.js';
import { createExtractStep } from '../services/workflow/v2/steps/ExtractStep.js';
import { up } from '../migrations/V299__short_names_for_shipped_workflows.js';
import { runToEnd, shipped } from './helpers/shippedStepsRun.js';

const DIR = new URL('../defaults/workflows/', import.meta.url);
const ALL = fs.readdirSync(DIR).map(file => shipped(file.replace(/\.json$/, '')));

describe('the shipped workflows', () => {
  for (const language of ['en', 'de']) {
    it(`have short names that differ, and say what a person gets (${language})`, () => {
      const names = ALL.map(workflow => workflow.name[language]);
      assert.equal(new Set(names).size, names.length);
      for (const workflow of ALL) {
        assert.ok(workflow.name[language].length <= 50, workflow.name[language]);
        assert.doesNotMatch(
          workflow.description[language],
          /built from steps|rebuil|aus schritten|neubau/i,
          workflow.id
        );
      }
    });
  }

  it('are valid and have an icon and a colour', () => {
    for (const workflow of ALL) {
      const parsed = workflowConfigSchema.safeParse(workflow);
      assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
      assert.ok(workflow.icon && workflow.color, workflow.id);
    }
  });
});

/** A model that answers each step by its id. */
const scripted = answers => ({
  async runSegment(runId, spec) {
    const answer = answers[spec.stepId];
    return { status: 'ok', runId, text: typeof answer === 'function' ? answer(spec) : answer };
  }
});
const executors = service => ({
  extract: createExtractStep({ runService: service }),
  'agent-step': createAgentStep({ runService: service })
});
const file = content => [{ fileName: 'notes.txt', fileType: 'text/plain', content }];

describe('the office examples', () => {
  it('summary-and-reply gives the summary, the requests and a reply', async () => {
    const { state } = await runToEnd({
      workflow: shipped('summary-and-reply'),
      startData: { document: file('Please send the offer by Friday.'), position: 'Yes' },
      executors: executors(
        scripted({
          read: JSON.stringify({ summary: 'They want an offer.', requests: ['Offer by Friday'] }),
          reply: spec => `Dear all, ${spec.values.position}.`
        })
      )
    });
    assert.equal(state.status, 'completed', JSON.stringify(state.error));
    assert.equal(
      state.results.reply.text,
      'They want an offer.\n\n- Offer by Friday\n\n---\n\nDear all, Yes.\n'
    );
  });

  const minutes = answers =>
    runToEnd({
      workflow: shipped('meeting-minutes'),
      startData: { notes: file('We buy the desk. Ada orders it.') },
      executors: executors(
        scripted({
          read: JSON.stringify({
            topics: ['Desk'],
            decisions: ['Buy it'],
            tasks: [{ what: 'Order', who: 'Ada' }]
          }),
          write: '# Minutes'
        })
      ),
      answers
    });

  it('meeting-minutes saves the text the person approved', async () => {
    const { state, questions } = await minutes([
      { decision: 'approve', text: '# Minutes, checked' }
    ]);
    assert.equal(state.status, 'completed', JSON.stringify(state.error));
    assert.equal(questions.length, 1);
    assert.equal(state.results.minutes.text, '# Minutes, checked\n');
  });

  it('meeting-minutes saves nothing the person rejected', async () => {
    const { state } = await minutes([{ decision: 'reject' }]);
    assert.equal(state.status, 'completed', JSON.stringify(state.error));
    assert.equal(state.results.minutes ?? null, null);
  });
});

describe('what a workflow needs', () => {
  const getModels = configCache.getModels;
  const getIntegrations = configCache.getIntegrations;
  afterEach(() => {
    configCache.getModels = getModels;
    configCache.getIntegrations = getIntegrations;
  });
  const withModel = provider => {
    configCache.getModels = () => ({
      data: [{ id: 'main', provider, default: true, enabled: true }]
    });
    configCache.getIntegrations = () => ({ data: { installed: [] } });
  };

  it('names web search, there when the model searches itself', () => {
    withModel('openai');
    assert.deepEqual(workflowRequirements(shipped('research-assistant')), [
      { kind: 'webSearch', available: false }
    ]);
    withModel('anthropic');
    assert.deepEqual(workflowRequirements(shipped('research-assistant')), [
      { kind: 'webSearch', available: true }
    ]);
  });

  it('names iFinder, and nothing for a workflow that needs only a model', () => {
    withModel('openai');
    assert.deepEqual(workflowRequirements(shipped('corpus-analysis')), [
      { kind: 'ifinder', available: false }
    ]);
    for (const id of ['summary-and-reply', 'meeting-minutes', 'document-analysis']) {
      assert.deepEqual(workflowRequirements(shipped(id)), []);
    }
    assert.deepEqual(workflowRequirements({ nodes: [] }), []);
  });
});

describe('migration V299', () => {
  it('renames an unchanged workflow and leaves an admin’s texts alone', async () => {
    const old = {
      ...shipped('topic-deep-dive'),
      name: {
        en: 'Topic deep dive: outline, analyse each section, report',
        de: 'Themen-Tiefenanalyse: gliedern, jeden Abschnitt analysieren, berichten'
      },
      description: { en: 'Our own text', de: 'Unser Text' },
      triggers: [{ id: 'daily', type: 'schedule', cron: '0 7 * * *' }]
    };
    delete old.icon;
    delete old.color;
    const files = { 'workflows/topic-deep-dive.json': structuredClone(old) };
    let writes = 0;
    const ctx = {
      fileExists: async path => path in files,
      readJson: async path => structuredClone(files[path]),
      readDefaultJson: async path => shipped(path.split('/')[1].replace('.json', '')),
      writeJson: async (path, data) => {
        writes += 1;
        files[path] = data;
      },
      log: () => {},
      warn: () => {}
    };
    await up(ctx);
    const next = shipped('topic-deep-dive');
    assert.deepEqual(files['workflows/topic-deep-dive.json'], {
      ...old,
      name: next.name,
      icon: next.icon,
      color: next.color
    });
    await up(ctx);
    assert.equal(writes, 1, 'a second run changes nothing');
  });
});
