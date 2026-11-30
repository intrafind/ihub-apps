import i18next from 'i18next';
import enStrings from '../../../shared/i18n/en.json';
import deStrings from '../../../shared/i18n/de.json';
import { abortCauseText } from '../../../client/src/shared/utils/abortCause';
import { reasonText } from '../../../client/src/features/tasks/utils/taskFormat';

// `t` as i18next calls it: a key plus either a default string or options.
const t = (key, options) => {
  const known = {
    'abortCauses.user_stop': 'Stopped from the chat',
    'abortCauses.byYou': 'you',
    'abortCauses.byAdmin': 'an administrator',
    'abortCauses.byUser': 'user {{id}}'
  };
  const text = known[key] ?? (typeof options === 'object' ? options.defaultValue : options) ?? key;
  return typeof options === 'object' && options?.id ? text.replace('{{id}}', options.id) : text;
};

/** A real i18next `t` over the given strings, as the client resolves plurals. */
async function translator(lng, resources) {
  const i18n = i18next.createInstance();
  await i18n.init({ lng, resources: { [lng]: { translation: resources } } });
  return i18n.t.bind(i18n);
}

const cause = (actor, kind = 'user_stop') => ({ kind, message: 'Stopped (server text)', actor });

test('the person who stopped it reads "you"', () => {
  expect(abortCauseText(t, cause({ type: 'user', id: 'u1' }), { userId: 'u1' })).toBe(
    'Stopped from the chat (you)'
  );
});

test('another user is named only to an administrator', () => {
  const stopped = cause({ type: 'user', id: 'u2' });
  expect(abortCauseText(t, stopped, { userId: 'u1' })).toBe('Stopped from the chat');
  expect(abortCauseText(t, stopped, { userId: 'u1', isAdmin: true })).toBe(
    'Stopped from the chat (user u2)'
  );
});

test('an administrator acting on someone else’s work is said so, and the system adds nothing', () => {
  expect(abortCauseText(t, cause({ type: 'admin' }), {})).toBe(
    'Stopped from the chat (an administrator)'
  );
  expect(abortCauseText(t, cause({ type: 'system' }), {})).toBe('Stopped from the chat');
});

test('an administrator actor is named to an administrator and reads "you" to themselves', () => {
  const stopped = cause({ type: 'admin', id: 'root-2' }, 'task_disabled');
  expect(abortCauseText(t, stopped, { userId: 'root-2', isAdmin: true })).toContain('(you)');
  expect(abortCauseText(t, stopped, { userId: 'root-1', isAdmin: true })).toContain(
    '(user root-2)'
  );
  expect(abortCauseText(t, stopped, { userId: 'u1' })).toContain('(an administrator)');
});

test('the owner reads "you" even where the recorded id is a pseudonym', () => {
  const stopped = cause({ type: 'user', id: 'a1b2c3d4', owner: true });
  expect(abortCauseText(t, stopped, { userId: 'alice' })).toBe('Stopped from the chat (you)');
  // An administrator looking at it sees who it was, not "you".
  expect(abortCauseText(t, stopped, { userId: 'root', isAdmin: true })).toBe(
    'Stopped from the chat (user a1b2c3d4)'
  );
});

test('a kind this client has no wording for falls back to the server’s sentence', () => {
  expect(abortCauseText(t, cause({ type: 'system' }, 'from_the_future'), {})).toBe(
    'Stopped (server text)'
  );
});

test('no cause, no text', () => {
  expect(abortCauseText(t, null)).toBe('');
});

test('a stopped run reads its cause instead of "The run was stopped"', () => {
  const reason = {
    code: 'ABORTED',
    message: 'Stopped from the chat',
    cause: cause({ type: 'user', id: 'u1' })
  };
  expect(reasonText(t, reason, { userId: 'u1' })).toBe('Stopped from the chat (you)');
  // A run from before causes were recorded keeps its reason.
  expect(reasonText(t, { code: 'ABORTED', message: 'The run was stopped' })).toBe(
    'The run was stopped'
  );
});

test('a stop at the time limit of an answer names the limit, in the fitting plural', async () => {
  const stopped = value => ({
    kind: 'time_limit',
    message: 'Reached the time limit for an answer',
    actor: { type: 'system' },
    limit: { key: 'runs.interactive.maxWallClockMinutes', value, unit: 'minutes' }
  });
  const en = await translator('en', enStrings);
  const de = await translator('de', deStrings);
  expect(abortCauseText(en, stopped(60), { userId: 'u1' })).toBe(
    'Reached the time limit of 60 minutes for an answer'
  );
  expect(abortCauseText(en, stopped(1), {})).toBe(
    'Reached the time limit of 1 minute for an answer'
  );
  expect(abortCauseText(de, stopped(1), {})).toBe(
    'Zeitlimit von 1 Minute für eine Antwort erreicht'
  );
  expect(abortCauseText(de, stopped(45), {})).toBe(
    'Zeitlimit von 45 Minuten für eine Antwort erreicht'
  );
  // Without this client's wording, the server's sentence.
  const none = await translator('en', {});
  expect(abortCauseText(none, stopped(60), {})).toBe('Reached the time limit for an answer');
});
