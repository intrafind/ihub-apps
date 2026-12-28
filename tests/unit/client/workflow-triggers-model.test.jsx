// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The "When it runs" model: a schedule preset is a cron pattern and back, a
 * new trigger gets a free id, and a save sends only what an editor may set.
 */
import { mailInput } from '../../../server/services/workflow/triggers/mailInput.js';
import {
  MAIL_INPUTS,
  absoluteUrl,
  cronOf,
  newTrigger,
  newTriggerId,
  presetOf,
  triggersToSave,
  webhookExample,
  withMailInputs
} from '../../../client/src/features/workflows/editor/triggers/triggerModel';

describe('cronOf and presetOf', () => {
  it.each([
    [{ preset: 'hourly' }, '0 * * * *'],
    [{ preset: 'daily', time: '06:30' }, '30 6 * * *'],
    [{ preset: 'weekdays', time: '08:00' }, '0 8 * * 1-5'],
    [{ preset: 'weekly', time: '17:05', weekday: '5' }, '5 17 * * 5']
  ])('%o is %s, and back', (choice, cron) => {
    expect(cronOf(choice)).toBe(cron);
    expect(presetOf(cron)).toMatchObject(choice);
  });

  it('keeps any other pattern as custom', () => {
    expect(presetOf('*/15 * * * *')).toMatchObject({ preset: 'custom', cron: '*/15 * * * *' });
    expect(presetOf('0 25 * * *').preset).toBe('custom');
    expect(cronOf({ preset: 'custom', cron: ' 0 6 1 * * ' })).toBe('0 6 1 * *');
  });

  it('falls back to 08:00 and Monday for a bad time or day', () => {
    expect(cronOf({ preset: 'weekly', time: '99:99', weekday: '9' })).toBe('0 8 * * 1');
  });
});

describe('new triggers', () => {
  it('takes the first free id of the kind', () => {
    const triggers = [{ id: 'schedule' }, { id: 'schedule-2' }, { id: 'webhook' }];
    expect(newTriggerId(triggers, 'schedule')).toBe('schedule-3');
    expect(newTriggerId([], 'webhook')).toBe('webhook');
  });

  it('never reuses the id of a saved trigger that was removed before the save', () => {
    expect(newTriggerId([], 'webhook', ['webhook'])).toBe('webhook-2');
    expect(newTrigger([], 'webhook', new Set(['webhook', 'webhook-2']))).toEqual({
      id: 'webhook-3',
      type: 'webhook'
    });
  });

  it('starts a schedule on weekdays at 08:00 and a webhook without a secret', () => {
    expect(newTrigger([], 'schedule')).toMatchObject({
      id: 'schedule',
      type: 'schedule',
      cron: '0 8 * * 1-5'
    });
    expect(newTrigger([], 'webhook')).toEqual({ id: 'webhook', type: 'webhook' });
  });
});

describe('triggersToSave', () => {
  it('leaves out what the server shows beside a trigger', () => {
    const saved = triggersToSave([
      {
        id: 'hook',
        type: 'webhook',
        hasSecret: true,
        secret: 'never-sent-back-0000',
        owner: { id: 'admin', name: 'Admin' },
        paused: { reason: 'admin' },
        lastOutcome: 'started'
      },
      { id: 'nightly', type: 'schedule', cron: '0 2 * * *', timezone: 'Europe/Berlin' }
    ]);
    expect(saved).toEqual([
      { id: 'hook', type: 'webhook' },
      { id: 'nightly', type: 'schedule', cron: '0 2 * * *', timezone: 'Europe/Berlin' }
    ]);
    expect(triggersToSave(undefined)).toEqual([]);
  });
});

describe('absoluteUrl', () => {
  it('puts the origin in front of a path, and keeps a full address', () => {
    expect(absoluteUrl('/api/workflows/a/webhooks/b', 'https://ihub.example')).toBe(
      'https://ihub.example/api/workflows/a/webhooks/b'
    );
    expect(absoluteUrl('https://other.example/api/x', 'https://ihub.example')).toBe(
      'https://other.example/api/x'
    );
  });
});

describe('withMailInputs', () => {
  const steps = [
    { id: 'start', kind: 'start', inputs: { mailText: { type: 'text', required: true } } },
    { id: 'reply', kind: 'agent' }
  ];
  const mail = { id: 'mail', type: 'mail' };

  it('adds the inputs a mail fills when a mail trigger is added', () => {
    const next = withMailInputs({ steps }, [], [mail]);
    expect(Object.keys(next.steps[0].inputs).sort()).toEqual(Object.keys(MAIL_INPUTS).sort());
    expect(next.steps[0].inputs.mailText).toEqual({ type: 'text', required: true });
    expect(next.steps[1]).toBe(steps[1]);
  });

  it('leaves the steps alone on any other change', () => {
    const workflow = { steps };
    expect(withMailInputs(workflow, [mail], [{ ...mail, mailbox: 'me' }])).toBe(workflow);
    expect(withMailInputs(workflow, [mail], [])).toBe(workflow);
    expect(withMailInputs(workflow, [], [{ id: 's', type: 'schedule' }])).toBe(workflow);
  });

  it('names the inputs as the server fills them', () => {
    expect(Object.keys(MAIL_INPUTS).sort()).toEqual(Object.keys(mailInput({})).sort());
  });
});

describe('webhookExample', () => {
  it('is a signed call of the address', () => {
    const example = webhookExample('https://ihub.example.com/api/workflows/a/webhooks/b');
    expect(example).toContain("curl -X POST 'https://ihub.example.com/api/workflows/a/webhooks/b'");
    expect(example).toContain('printf \'%s.%s.%s\' "$ts" "$nonce" "$body"');
    expect(example).toContain('X-iHub-Signature: sha256=$sig');
  });
});
