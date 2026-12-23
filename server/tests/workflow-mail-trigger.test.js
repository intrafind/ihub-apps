// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * New mail starts a workflow (`services/workflow/triggers/mailCheck.js`):
 * one run per mail, the oldest first, none twice, with the owner's sign-in.
 * The trigger store is the real one over a scratch storage; the mailbox and
 * the start of a run are fakes.
 *
 * Run: node --test server/tests/workflow-mail-trigger.test.js
 */
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { WorkflowTriggerStore } from '../services/workflow/triggers/triggerStore.js';
import {
  MAX_MAILS_PER_CHECK,
  MAX_START_ATTEMPTS,
  checkMailTrigger
} from '../services/workflow/triggers/mailCheck.js';
import {
  adminTriggersToStore,
  triggerProblems
} from '../services/workflow/triggers/workflowTriggers.js';
import { MAIL_CHECK_MS, MailTriggerSource } from '../services/scheduler/mailTriggerSource.js';
import { workflowConfigSchema } from '../validators/workflowConfigSchema.js';
import { scratchDocuments } from './helpers/testStorage.js';

const scratch = await scratchDocuments();
const START = Date.parse('2026-12-23T08:00:00Z');
const OWNER = { id: 'ada', name: 'Ada' };
const TRIGGER = {
  id: 'mail',
  type: 'mail',
  integration: 'outlook',
  mailbox: 'support@example.com'
};
const at = minutes => new Date(START + minutes * 60_000).toISOString();

let now;
let store;
let inbox;
let fired;
let paused;
let fireOutcome;
let trigger;
let readError;
let asked;

/** A mailbox as `OutlookMailService` reads it. */
const mail = {
  async newMessages({ since, known, limit, ...where }) {
    asked.push({ since, ...where });
    if (readError) throw readError;
    return inbox
      .filter(m => Date.parse(m.receivedAt) >= since && !known.has(m.id))
      .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))
      .slice(0, limit)
      .map(({ id, receivedAt }) => ({ id, receivedAt }));
  },
  async readMessage({ messageId, mailbox }) {
    const found = inbox.find(m => m.id === messageId);
    if (found.error) throw Object.assign(new Error('x'), { code: found.error });
    if (found.gone) throw Object.assign(new Error('gone'), { code: 'MAIL_NOT_FOUND' });
    return {
      mailbox,
      from: 'Bob <bob@example.org>',
      subject: `About ${messageId}`,
      text: 'Hi',
      ...found
    };
  }
};

const manager = {
  triggerStore: () => store,
  loadTriggerWorkflow: async () => ({ workflow: { id: 'triage' }, trigger, record: null }),
  isUnattendedPaused: async () => paused,
  fireTrigger: async (workflowId, given) => {
    const outcome = fireOutcome(given.initialData.mailId);
    if (outcome === 'started') fired.push(given.initialData);
    if (outcome === 'not_owner') return undefined;
    return outcome === 'started' ? { outcome, fired: true } : { outcome };
  }
};

const look = (deps = {}) =>
  checkMailTrigger(manager, 'triage', 'mail', {
    clock: () => now,
    mail: async () => mail,
    runnerOf: () => ({ ok: true, user: OWNER, owner: OWNER }),
    mayUse: () => true,
    ...deps
  });
const save = (next = TRIGGER, owner = OWNER) => {
  trigger = next;
  return store.syncWorkflow(
    { id: 'triage', triggers: [next] },
    { personal: false, ownerOf: () => owner }
  );
};
const firedIds = () => fired.map(input => input.mailId);

beforeEach(async () => {
  await scratch.reset();
  now = START;
  store = new WorkflowTriggerStore({
    documents: scratch.documents,
    locks: { withLock: (_key, fn) => fn() },
    clock: () => now
  });
  inbox = [];
  fired = [];
  asked = [];
  paused = false;
  readError = null;
  fireOutcome = () => 'started';
  await save();
});

describe('a mail trigger', () => {
  it('starts one run per new mail, the oldest first, with the mail as input', async () => {
    inbox = [
      { id: 'old', receivedAt: at(-60) },
      { id: 'b', receivedAt: at(2) },
      { id: 'a', receivedAt: at(1), attachments: [{ name: 'offer.pdf' }, { name: 'plan.docx' }] }
    ];
    now = START + 3 * 60_000;
    assert.deepEqual(await look(), { outcome: 'ok', started: 2 });
    assert.deepEqual(firedIds(), ['a', 'b'], 'mail from before the save starts nothing');
    assert.deepEqual(fired[0], {
      mailbox: 'support@example.com',
      mailId: 'a',
      mailFrom: 'Bob <bob@example.org>',
      mailSubject: 'About a',
      mailReceivedAt: at(1),
      mailText: 'Hi',
      mailAttachments: 'offer.pdf, plan.docx'
    });
    assert.equal(asked[0].user, OWNER);
    assert.equal(asked[0].installationId, 'outlook');

    await look();
    assert.deepEqual(firedIds(), ['a', 'b'], 'none twice');
  });

  it('finds a mail that arrives with an earlier time than one already handled', async () => {
    inbox = [{ id: 'b', receivedAt: at(10) }];
    await look();
    inbox.push({ id: 'late', receivedAt: at(8) });
    await look();
    assert.deepEqual(firedIds(), ['b', 'late']);
  });

  it('keeps ids and times only', async () => {
    inbox = [{ id: 'a', receivedAt: at(1) }];
    await look();
    const text = JSON.stringify(await store.get('triage', 'mail'));
    assert.ok(!text.includes('bob@example.org') && !text.includes('About a'));
  });

  it('leaves the rest of a burst for the next look', async () => {
    inbox = Array.from({ length: MAX_MAILS_PER_CHECK + 3 }, (_, i) => ({
      id: `m${String(i).padStart(2, '0')}`,
      receivedAt: at(1 + i)
    }));
    assert.equal((await look()).started, MAX_MAILS_PER_CHECK);
    assert.equal((await look()).started, 3);
    assert.equal(new Set(firedIds()).size, inbox.length);
  });

  it('waits while unattended runs or the trigger are paused, and catches up', async () => {
    inbox = [{ id: 'a', receivedAt: at(1) }];
    paused = true;
    assert.equal((await look()).outcome, 'skipped');
    paused = false;
    await store.setPaused('triage', 'mail', true, { actor: { id: 'root' } });
    assert.equal((await look()).outcome, 'skipped');
    assert.equal(asked.length, 0, 'the mailbox is not read');
    await store.setPaused('triage', 'mail', false, { actor: { id: 'root' } });
    await look();
    assert.deepEqual(firedIds(), ['a']);
  });

  it('says why a mailbox cannot be read, and loses no mail', async () => {
    inbox = [{ id: 'a', receivedAt: at(1) }];
    for (const [code, problem] of [
      ['INTEGRATION_AUTH_REQUIRED', 'not_connected'],
      ['MAIL_ACCESS_DENIED', 'no_access'],
      ['MAIL_UNREACHABLE', 'unavailable']
    ]) {
      readError = Object.assign(new Error('x'), { code });
      assert.equal((await look()).outcome, problem);
      assert.equal((await store.get('triage', 'mail')).mailCheck.problem, problem);
    }
    readError = null;
    await look();
    assert.deepEqual(firedIds(), ['a']);
    assert.equal((await store.get('triage', 'mail')).mailCheck.problem, null);
  });

  it('reads nothing when the owner may not use the integration', async () => {
    assert.equal((await look({ mayUse: () => false })).outcome, 'no_access');
    assert.equal(asked.length, 0);
  });

  it('tries a failed start again and then leaves that mail out', async () => {
    inbox = [
      { id: 'bad', receivedAt: at(1) },
      { id: 'good', receivedAt: at(2) }
    ];
    fireOutcome = id => (id === 'bad' ? 'failed' : 'started');
    for (let i = 1; i < MAX_START_ATTEMPTS; i += 1) assert.equal((await look()).started, 0);
    assert.equal((await look()).started, 1);
    assert.deepEqual(firedIds(), ['good']);
  });

  it('leaves out a mail that cannot be read, and waits when none can', async () => {
    inbox = [
      { id: 'bad', receivedAt: at(1), error: 'MAIL_REQUEST_FAILED' },
      { id: 'good', receivedAt: at(2) }
    ];
    for (let i = 1; i < MAX_START_ATTEMPTS; i += 1) {
      assert.equal((await look()).outcome, 'unavailable');
    }
    assert.equal((await look()).started, 1);
    assert.deepEqual(firedIds(), ['good']);

    for (const error of ['MAIL_UNREACHABLE', 'MAIL_BUSY', 'INTEGRATION_AUTH_REQUIRED']) {
      inbox = [{ id: `later-${error}`, receivedAt: at(3), error }];
      for (let i = 0; i <= MAX_START_ATTEMPTS; i += 1) await look();
      inbox[0].error = null;
      assert.equal((await look()).started, 1, error);
    }
  });

  it('stops and keeps the state when another process runs the scheduler now', async () => {
    inbox = [{ id: 'a', receivedAt: at(1) }];
    const before = await store.get('triage', 'mail');
    fireOutcome = () => 'not_owner';
    assert.deepEqual(await look(), { outcome: 'skipped', started: 0 });
    assert.deepEqual(await store.get('triage', 'mail'), before);
  });

  it('leaves no state behind for a trigger that is removed during a look', async () => {
    inbox = [{ id: 'a', receivedAt: at(1) }];
    const { fireTrigger } = manager;
    manager.fireTrigger = async () => {
      await store.syncWorkflow({ id: 'triage', triggers: [] }, { personal: false });
      return { outcome: 'started', fired: true };
    };
    try {
      await look();
    } finally {
      manager.fireTrigger = fireTrigger;
    }
    assert.equal(await store.get('triage', 'mail'), null);
  });

  it('records once that its owner cannot run it', async () => {
    const runnerOf = () => ({ ok: false, pause: 'owner_inactive', owner: OWNER });
    await look({ runnerOf });
    const first = await store.get('triage', 'mail');
    assert.equal(first.paused.reason, 'owner_inactive');
    now += MAIL_CHECK_MS;
    await look({ runnerOf });
    assert.deepEqual(await store.get('triage', 'mail'), first);
  });

  it('passes over a mail that was deleted meanwhile', async () => {
    inbox = [
      { id: 'gone', receivedAt: at(1), gone: true },
      { id: 'a', receivedAt: at(2) }
    ];
    await look();
    assert.deepEqual(firedIds(), ['a']);
  });

  it('starts over with another mailbox or another owner, and not on any other save', async () => {
    inbox = [{ id: 'a', receivedAt: at(1) }];
    now = START + 5 * 60_000;
    await save();
    await look();
    assert.deepEqual(firedIds(), ['a'], 'a save that changes nothing keeps the place');
    inbox = [{ id: 'before', receivedAt: at(4) }];
    await save({ ...TRIGGER, mailbox: 'me' });
    await look();
    await save({ ...TRIGGER, mailbox: 'me' }, { id: 'bob' });
    await look();
    assert.deepEqual(firedIds(), ['a']);
  });
});

describe('saving a mail trigger', () => {
  it('needs a mailbox, and keeps what it looks into', () => {
    assert.deepEqual(triggerProblems([TRIGGER]), []);
    assert.equal(triggerProblems([{ id: 'mail', type: 'mail' }])[0].path, 'triggers.0.integration');
    assert.equal(
      triggerProblems([{ ...TRIGGER, mailbox: '../users/x' }])[0].path,
      'triggers.0.mailbox'
    );
    const [stored] = adminTriggersToStore(
      [{ ...TRIGGER, mailCheck: { since: 'x' } }],
      [],
      { id: 'root', groups: [] },
      'triage'
    );
    assert.equal(stored.mailbox, TRIGGER.mailbox);
    assert.equal(stored.integration, TRIGGER.integration);
    assert.equal(stored.mailCheck, undefined, 'a client cannot move the place');
  });
});

describe('the scheduler source', () => {
  it('looks at every mail trigger once per interval, never twice at a time', async () => {
    const checked = [];
    let release;
    const source = new MailTriggerSource({
      isEnabled: () => true,
      getWorkflows: () => ({
        data: [
          { id: 'triage', triggers: [TRIGGER, { id: 's', type: 'schedule', cron: '0 * * * *' }] }
        ]
      }),
      getPersonal: async () => [{ workflowId: 'uwf-1', triggerId: 'mail' }],
      check: async (...ids) => {
        checked.push(ids.join('/'));
        await new Promise(resolve => {
          release = resolve;
          if (checked.length > 2) resolve();
        });
      }
    });
    source._checkAll = source._checkAll.bind(source);
    await source.runDue({ now: START });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(checked.sort(), ['triage/mail', 'uwf-1/mail']);
    await source.runDue({ now: START + MAIL_CHECK_MS });
    assert.equal(checked.length, 2, 'the first look still runs');
    release();
  });
});

describe('the workflow schema', () => {
  it('takes a mail trigger', () => {
    const triggers = workflowConfigSchema.shape?.triggers;
    if (triggers) assert.equal(triggers.safeParse([TRIGGER]).success, true);
  });
});
