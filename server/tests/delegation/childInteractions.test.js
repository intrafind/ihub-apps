// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A sub-agent asks the person in its parent's chat
 * (`services/delegation/childInteractions.js`): cards on the parent's stream,
 * one answer resumes one sub-agent, no chat grant, no secret question, and the
 * wall clocks stand still while it waits.
 */
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { RunLog } from '../../services/loop/RunLog.js';
import { InteractionService } from '../../services/loop/InteractionService.js';
import { shutdownStorageBootstrap } from '../../storage/bootstrap.js';
import { startTestStorage } from '../helpers/testStorage.js';
import {
  CHILD_INTERACTION_CODES,
  _resetChildInteractions,
  answerHoldsSecret,
  askInParentChat,
  asksForSecret,
  asksBeforeChange,
  childApprovalSeam,
  childQuestionSeam,
  childSurfaceOf,
  endChildInParentChat,
  openChildInteractionFrames,
  validateChildQuestion
} from '../../services/delegation/childInteractions.js';
import {
  createDeadline,
  registerRunClock,
  suspendRunClocks
} from '../../services/loop/runClock.js';
import { SSE_V2_EVENTS } from '../../../shared/runEvents.js';
import { interactionSchema } from '../../services/loop/contracts/interaction.js';
import { resolveToolApproval } from '../../utils/toolApproval.js';

after(async () => {
  await shutdownStorageBootstrap();
});

beforeEach(() => _resetChildInteractions());

const CHAT_ID = 'chat-parent-1';
const PARENT_RUN = 'chat-parentrun-1';

async function setup() {
  await startTestStorage({ prefix: 'child-interactions-' });
  const runLog = new RunLog({ forceEnabled: true, getPlatformConfig: () => ({}) });
  const interactionService = new InteractionService({ runLog });
  const frames = [];
  const emitterFor = (chatId, runId) => ({
    emit: (type, data) => frames.push({ chatId, runId, type, data })
  });
  return { runLog, interactionService, frames, deps: { interactionService, runLog, emitterFor } };
}

function surfaceFor(childRunId, extra = {}) {
  return childSurfaceOf(
    {
      parent: { runId: PARENT_RUN, depth: 0 },
      chatId: CHAT_ID,
      childRunId,
      title: 'Compare the travel policies',
      app: { id: 'concierge', name: { en: 'Concierge', de: 'Concierge' } },
      language: 'en',
      ...extra
    },
    {
      getStreamRun: chatId => (chatId === CHAT_ID ? { runId: PARENT_RUN } : null),
      runLog: { getRunMeta: () => ({ principalId: 'p-alice', identityMode: 'default' }) }
    }
  );
}

/** Wait until `check` holds (the cards are raised asynchronously). */
async function until(check, ms = 2000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

const readTool = {
  id: 'search_docs',
  name: 'Search documents',
  sideEffect: 'read',
  approval: 'always'
};

function approvalInfo(callId) {
  return {
    toolDef: readTool,
    toolId: readTool.id,
    name: readTool.id,
    args: { q: 'travel' },
    call: { id: callId }
  };
}

test('no surface when the parent chat is not streaming the parent run', () => {
  const surface = childSurfaceOf(
    { parent: { runId: PARENT_RUN, depth: 0 }, chatId: CHAT_ID, childRunId: 'subagent-x' },
    { getStreamRun: () => ({ runId: 'another-run' }), runLog: { getRunMeta: () => null } }
  );
  assert.equal(surface, null);
});

test('two sub-agents ask at once: both cards stay open, an answer resumes only its sub-agent', async () => {
  const { interactionService, frames, deps } = await setup();
  const first = surfaceFor('subagent-aaaa');
  const second = surfaceFor('subagent-bbbb');
  const seamA = childApprovalSeam({ surface: first, app: { id: 'concierge' } }, deps);
  const seamB = childApprovalSeam({ surface: second, app: { id: 'concierge' } }, deps);
  const ctx = { iteration: 1, messages: [] };

  let aDone = false;
  let bDone = false;
  const a = seamA.preTool(ctx, approvalInfo('call-a')).then(result => {
    aDone = true;
    return result;
  });
  const b = seamB.preTool(ctx, approvalInfo('call-b')).then(result => {
    bDone = true;
    return result;
  });
  await until(() => openChildInteractionFrames(CHAT_ID, PARENT_RUN).length === 6);

  const raised = frames.filter(f => f.type === SSE_V2_EVENTS.INTERACTION_RAISED);
  assert.equal(raised.length, 2);
  for (const frame of raised) {
    const { interaction } = frame.data;
    assert.equal(frame.chatId, CHAT_ID);
    assert.equal(interaction.runId, frame.runId);
    assert.equal(interaction.source.surfaceChatId, CHAT_ID);
    assert.equal(interaction.source.chatId, undefined);
    assert.equal(interaction.source.subAgent.parentRunId, PARENT_RUN);
    assert.equal(interaction.source.subAgent.runId, frame.runId);
    assert.equal(interaction.source.subAgent.depth, 1);
    assert.equal(interaction.source.subAgent.actsAs, 'user');
    assert.equal(interaction.source.subAgent.appName, 'Concierge');
    assert.equal(interaction.source.subAgent.title, 'Compare the travel policies');
    // No "Allow for this chat" on a sub-agent's card.
    assert.deepEqual(interaction.prompt.displayData.grants, []);
    assert.ok(interactionSchema.safeParse(interaction).success);
  }
  const started = frames.filter(f => f.type === SSE_V2_EVENTS.RUN_STARTED);
  assert.deepEqual(
    started.map(f => [f.runId, f.data.parentRunId]).sort(([x], [y]) => x.localeCompare(y)),
    [
      ['subagent-aaaa', PARENT_RUN],
      ['subagent-bbbb', PARENT_RUN]
    ]
  );

  const cardOfB = raised.find(f => f.runId === 'subagent-bbbb').data.interaction;
  await interactionService.answer(cardOfB.id, { decision: 'approve' }, { channel: 'chat' });
  assert.equal(await b, null, 'the approved call runs');
  assert.equal(bDone, true);
  assert.equal(aDone, false, 'the other sub-agent still waits');
  assert.equal(openChildInteractionFrames(CHAT_ID, PARENT_RUN).length, 3);

  const cardOfA = raised.find(f => f.runId === 'subagent-aaaa').data.interaction;
  await interactionService.answer(
    cardOfA.id,
    { decision: 'reject', reason: 'Not now' },
    { channel: 'chat' }
  );
  const rejected = await a;
  assert.equal(rejected.handled, true);
  assert.equal(JSON.parse(rejected.message.content).code, 'USER_REJECTED');
  assert.equal(openChildInteractionFrames(CHAT_ID, PARENT_RUN).length, 0);
  assert.equal(frames.filter(f => f.type === SSE_V2_EVENTS.RUN_RESUMED).length, 2);
  await interactionService.stop();
});

test('a read tool in mode always is asked for even when the parent chat allowed it', async () => {
  const { interactionService, frames, deps } = await setup();
  // The seam of a sub-agent has no grants to consult: whatever the parent
  // chat holds, the call is put to the person.
  const seam = childApprovalSeam(
    { surface: surfaceFor('subagent-cccc'), app: { id: 'concierge' } },
    deps
  );
  assert.equal(seam.mayTakeOver({}, approvalInfo('call-c')), true);
  const info = approvalInfo('call-c');
  const pending = seam.preTool({ iteration: 0, messages: [] }, info);
  await until(() => frames.some(f => f.type === SSE_V2_EVENTS.INTERACTION_RAISED));
  const { interaction } = frames.find(f => f.type === SSE_V2_EVENTS.INTERACTION_RAISED).data;
  await interactionService.answer(interaction.id, { decision: 'approve' }, { channel: 'chat' });
  assert.equal(await pending, null);
  assert.equal(info.allowedBy, 'approved', 'the change record says a person allowed it');
  await interactionService.stop();
});

test('a tool that needs no approval is not asked for', async () => {
  const { interactionService, frames, deps } = await setup();
  const seam = childApprovalSeam(
    { surface: surfaceFor('subagent-dddd'), app: { id: 'concierge' } },
    deps
  );
  const tool = { id: 'calc', name: 'Calculator', sideEffect: 'read', approval: 'never' };
  const info = { toolDef: tool, toolId: 'calc', name: 'calc', args: {}, call: { id: 'c' } };
  const result = await seam.preTool({ iteration: 0, messages: [] }, info);
  assert.equal(result, null);
  assert.equal(info.allowedBy, 'not_needed');
  assert.equal(frames.length, 0);
  await interactionService.stop();
});

test('a call that may change something asks, unless an admin said that it never asks', () => {
  const installation = approval => ({ installationById: () => ({ id: 'crm', approval }) });
  const asks = (tool, options = {}) =>
    asksBeforeChange(tool, resolveToolApproval(tool, null, null, {}), {
      installationById: () => null,
      ...options
    });
  const crm = sideEffect => ({
    id: 'crm__x',
    sideEffect,
    _integration: { instanceId: 'crm', action: 'x' }
  });
  assert.equal(asks(crm('read')), false);
  assert.equal(asks(crm('write')), true);
  assert.equal(asks({ id: 'm', _mcp: {} }), true, 'an MCP tool that declares nothing');
  assert.equal(asks({ id: 'm', _mcp: { annotations: { readOnlyHint: true } } }), false);
  const never = installation({ default: 'never' });
  assert.equal(asks(crm('write'), never), false, 'the admin chose it');
  assert.equal(asks(crm('destructive'), never), true, 'never for a call that deletes');
  const allowed = sideEffect =>
    asksBeforeChange(
      crm(sideEffect),
      { sideEffect, rule: { decision: 'allow' } },
      { installationById: () => null }
    );
  assert.equal(allowed('write'), false, 'an admin wrote a rule that allows it');
  assert.equal(allowed('destructive'), true, 'a rule does not cover a call that deletes');
});

test('a write the chat would run without asking is put to the person, with what it may do', async () => {
  const { interactionService, frames, deps } = await setup();
  const surface = surfaceFor('subagent-wwww');
  surface.readsOnly = false;
  const seam = childApprovalSeam({ surface, app: { id: 'concierge' } }, deps);
  const tool = { id: 'add_note', name: 'Add note', sideEffect: 'write', approval: 'never' };
  const info = { toolDef: tool, toolId: tool.id, name: tool.id, args: {}, call: { id: 'w' } };
  assert.equal(seam.mayTakeOver({}, info), true);
  const pending = seam.preTool({ iteration: 0, messages: [] }, info);
  await until(() => frames.some(f => f.type === SSE_V2_EVENTS.INTERACTION_RAISED));
  const { interaction } = frames.find(f => f.type === SSE_V2_EVENTS.INTERACTION_RAISED).data;
  assert.equal(interaction.source.subAgent.mayChange, true);
  assert.equal(interaction.source.subAgent.readsOnly, undefined);
  assert.equal(interaction.prompt.displayData.sideEffect, 'write');
  assert.ok(interactionSchema.safeParse(interaction).success);
  await interactionService.answer(
    interaction.id,
    { decision: 'reject', reason: 'No' },
    { channel: 'chat' }
  );
  assert.equal(JSON.parse((await pending).message.content).code, 'USER_REJECTED');
  await interactionService.stop();
});

test('a question of type password is refused; a text question gets the answer', async () => {
  const { interactionService, frames, deps } = await setup();
  const seam = childQuestionSeam({ surface: surfaceFor('subagent-eeee') }, deps);
  const askUser = { id: 'ask_user', interactive: true };
  const refused = await seam.preTool(
    { iteration: 0 },
    {
      toolDef: askUser,
      toolId: 'ask_user',
      name: 'ask_user',
      args: { question: 'What is your password?', input_type: 'password' },
      call: { id: 'q1' }
    }
  );
  assert.equal(refused.handled, true);
  assert.equal(JSON.parse(refused.message.content).code, CHILD_INTERACTION_CODES.QUESTION_REFUSED);
  assert.equal(frames.length, 0, 'nothing is shown for a refused question');

  const asked = seam.preTool(
    { iteration: 1 },
    {
      toolDef: askUser,
      toolId: 'ask_user',
      name: 'ask_user',
      args: { question: 'Which year should I compare?' },
      call: { id: 'q2' }
    }
  );
  await until(() => frames.some(f => f.type === SSE_V2_EVENTS.INTERACTION_RAISED));
  const { interaction } = frames.find(f => f.type === SSE_V2_EVENTS.INTERACTION_RAISED).data;
  assert.equal(interaction.kind, 'question');
  await interactionService.answer(interaction.id, { value: '2025' }, { channel: 'chat' });
  const result = await asked;
  assert.deepEqual(JSON.parse(result.message.content), { status: 'answered', answer: '2025' });
  await interactionService.stop();
});

const askUserTool = { id: 'ask_user', interactive: true };

function question(callId, args) {
  return { toolDef: askUserTool, toolId: 'ask_user', name: 'ask_user', args, call: { id: callId } };
}

test('a text question that asks for a password never reaches the person (#4671)', async () => {
  const { frames, deps } = await setup();
  const seam = childQuestionSeam({ surface: surfaceFor('subagent-pw01') }, deps);
  for (const [index, args] of [
    { question: 'Please type the password of your mailbox.' },
    { question: 'Wie lautet Ihr Kennwort für das Portal?' },
    { question: 'Which one?', options: [{ label: 'My API key', value: 'a' }] }
  ].entries()) {
    const refused = await seam.preTool({ iteration: index }, question(`pw${index}`, args));
    assert.equal(refused.handled, true);
    const body = JSON.parse(refused.message.content);
    assert.equal(body.code, CHILD_INTERACTION_CODES.QUESTION_REFUSED);
    assert.ok(
      !JSON.stringify(body).includes('mailbox'),
      'the refusal does not repeat the question'
    );
  }
  assert.equal(frames.length, 0, 'no card is shown');
});

test('asksForSecret tells a request for a secret from a question about one', () => {
  for (const text of [
    'What is your password?',
    'Bitte nennen Sie Ihr Passwort.',
    'Enter the API key of the service',
    'Wie lauten Ihre Zugangsdaten?',
    'Please give me the PIN',
    'What are your API keys?',
    'Enter your PINs',
    'Dein Benutzerpasswort?',
    'What is your security code?',
    'Send me the verification codes',
    'Where are your recovery codes?',
    'Please paste your access tokens'
  ]) {
    assert.equal(asksForSecret({ question: text }), true, text);
  }
  for (const text of [
    'Which year do you mean?',
    'How many tokens may I use?',
    'Shall I compare the passwordless options?',
    'Which Spanish city: Tangier or Tanger?',
    'What is the token limit of the model?',
    'Is this the standard shopping list?'
  ]) {
    assert.equal(asksForSecret({ question: text }), false, text);
  }
});

test('an answer that holds a secret of the installation is withheld from the sub-agent (#4671)', async () => {
  const { interactionService, frames, deps } = await setup();
  const secret = 'q8Zr2LmXv0Tn5Kp9Wd3Yh7Bs'; // gitleaks:allow (test value)
  assert.equal(answerHoldsSecret({ value: `it is ${secret}` }, [secret]), true);
  assert.equal(answerHoldsSecret({ value: '2025' }, [secret]), false);
  // Everything that is handed on is checked: lists, objects, `data` and numbers.
  assert.equal(answerHoldsSecret({ value: ['a', { note: secret }] }, [secret]), true);
  assert.equal(answerHoldsSecret({ value: 'ok', data: { extra: secret } }, [secret]), true);
  assert.equal(answerHoldsSecret({ value: 1234567890123456 }, ['1234567890123456']), true);
  // Nested deeper than the check looks: withheld, not passed on unchecked.
  const deep = { a: { b: { c: { d: { e: { f: { g: { h: 'x' } } } } } } } };
  assert.equal(answerHoldsSecret({ value: 'ok', data: deep }, [secret]), true);

  const seam = childQuestionSeam(
    { surface: surfaceFor('subagent-pw02') },
    { ...deps, installationSecrets: () => [secret] }
  );
  const asked = seam.preTool({ iteration: 0 }, question('s1', { question: 'Which year?' }));
  await until(() => frames.some(f => f.type === SSE_V2_EVENTS.INTERACTION_RAISED));
  const { interaction } = frames.find(f => f.type === SSE_V2_EVENTS.INTERACTION_RAISED).data;
  await interactionService.answer(interaction.id, { value: `use ${secret}` }, { channel: 'chat' });
  const result = await asked;
  const body = JSON.parse(result.message.content);
  assert.equal(body.code, CHILD_INTERACTION_CODES.ANSWER_WITHHELD);
  assert.ok(!result.message.content.includes(secret));
  await interactionService.stop();
});

test('a card that ran out of time is marked, counted, and says what the sub-agent may do (#4671)', async () => {
  const { interactionService, runLog, frames, deps } = await setup();
  const surface = surfaceFor('subagent-exp1');
  const pending = askInParentChat(
    surface,
    { kind: 'question', prompt: { message: 'Which year?' }, source: { readOutside: true } },
    deps
  );
  await until(() => frames.some(f => f.type === SSE_V2_EVENTS.INTERACTION_RAISED));
  const { interaction } = frames.find(f => f.type === SSE_V2_EVENTS.INTERACTION_RAISED).data;
  assert.equal(interaction.source.subAgent.readsOnly, true);
  assert.equal(interaction.source.subAgent.readOutside, true);
  assert.equal(interaction.source.readOutside, undefined);
  assert.ok(Date.parse(interaction.policy.expiresAt) > Date.now(), 'the card carries its deadline');

  await interactionService.expire(interaction.id);
  assert.equal((await pending).outcome, 'expired');
  assert.equal(surface.unanswered, 1);
  const resumed = frames.find(f => f.type === SSE_V2_EVENTS.RUN_RESUMED);
  assert.equal(resumed.data.unanswered, true);
  assert.equal(resumed.data.interactionId, interaction.id);
  void runLog;
  await interactionService.stop();
});

test('a card that was cancelled is not counted as "not answered in time" (#4671)', async () => {
  const { interactionService, frames, deps } = await setup();
  const surface = surfaceFor('subagent-can1');
  const pending = askInParentChat(
    surface,
    { kind: 'question', prompt: { message: 'Which year?' } },
    deps
  );
  await until(() => frames.some(f => f.type === SSE_V2_EVENTS.INTERACTION_RAISED));
  const { interaction } = frames.find(f => f.type === SSE_V2_EVENTS.INTERACTION_RAISED).data;
  await interactionService.cancel(interaction.id, 'test');
  assert.equal((await pending).outcome, 'expired');
  assert.equal(surface.unanswered, undefined);
  assert.equal(frames.find(f => f.type === SSE_V2_EVENTS.RUN_RESUMED).data.unanswered, undefined);
  await interactionService.stop();
});

test('a wait that fails is not counted as "not answered in time" (#4671)', async () => {
  const { interactionService, frames, deps } = await setup();
  const surface = surfaceFor('subagent-err1');
  const failing = {
    raise: draft => interactionService.raise(draft),
    cancel: (...args) => interactionService.cancel(...args),
    waitForAnswer: () => Promise.reject(new Error('storage is down'))
  };
  const result = await askInParentChat(
    surface,
    { kind: 'question', prompt: { message: 'Which year?' } },
    { ...deps, interactionService: failing }
  );
  assert.equal(result.outcome, 'expired');
  assert.equal(result.timedOut, false);
  assert.equal(surface.unanswered, undefined);
  assert.equal(frames.find(f => f.type === SSE_V2_EVENTS.RUN_RESUMED).data.unanswered, undefined);
  await interactionService.stop();
});

test('validateChildQuestion accepts the ask_user types that take no secret', () => {
  assert.equal(validateChildQuestion({ question: 'Which one?' }).valid, true);
  assert.equal(validateChildQuestion({ question: 'Key?', input_type: 'secret' }).valid, false);
  assert.equal(validateChildQuestion({ question: 'File?', input_type: 'file' }).valid, false);
});

test('stopping the parent cancels the card and the sub-agent goes on without an answer', async () => {
  const { interactionService, frames, deps } = await setup();
  const controller = new AbortController();
  const surface = surfaceFor('subagent-ffff', { signal: controller.signal });
  const pending = askInParentChat(
    surface,
    { kind: 'question', prompt: { message: 'Which year?' } },
    deps
  );
  await until(() => frames.some(f => f.type === SSE_V2_EVENTS.INTERACTION_RAISED));
  const { interaction } = frames.find(f => f.type === SSE_V2_EVENTS.INTERACTION_RAISED).data;
  controller.abort();
  assert.deepEqual(await pending, { outcome: 'stopped' });
  assert.equal((await interactionService.get(interaction.id)).status, 'cancelled');
  assert.equal(openChildInteractionFrames(CHAT_ID, PARENT_RUN).length, 0);
  await interactionService.stop();
});

test('while a sub-agent waits, its slot is given back and taken again', async () => {
  const { interactionService, frames, deps } = await setup();
  const calls = [];
  const surface = surfaceFor('subagent-gggg', {
    onWaitStart: () => calls.push('release'),
    onWaitEnd: () => calls.push('take')
  });
  const pending = askInParentChat(
    surface,
    { kind: 'question', prompt: { message: 'Which year?' } },
    deps
  );
  await until(() => frames.some(f => f.type === SSE_V2_EVENTS.INTERACTION_RAISED));
  assert.deepEqual(calls, ['release']);
  const { interaction } = frames.find(f => f.type === SSE_V2_EVENTS.INTERACTION_RAISED).data;
  await interactionService.answer(interaction.id, { value: '2024' }, { channel: 'chat' });
  await pending;
  assert.deepEqual(calls, ['release', 'take']);
  await interactionService.stop();
});

test('the sub-agent run ends in the parent chat only when a card showed it', () => {
  const frames = [];
  const emitterFor = (chatId, runId) => ({
    emit: (type, data) => frames.push({ runId, type, data })
  });
  const silent = surfaceFor('subagent-hhhh');
  endChildInParentChat(silent, { status: 'completed', finishReason: 'stop' }, { emitterFor });
  assert.equal(frames.length, 0);
  const shown = { ...surfaceFor('subagent-iiii'), announced: true };
  endChildInParentChat(shown, { status: 'completed', finishReason: 'stop' }, { emitterFor });
  assert.deepEqual(frames, [
    {
      runId: 'subagent-iiii',
      type: SSE_V2_EVENTS.RUN_ENDED,
      data: { status: 'completed', finishReason: 'stop' }
    }
  ]);
});

test('the wall clocks of the sub-agent and its parent stand still while it waits', async () => {
  let expired = 0;
  const parent = createDeadline(60, () => (expired += 1));
  const child = createDeadline(60, () => (expired += 1));
  const offParent = registerRunClock('run-parent', parent);
  const offChild = registerRunClock('run-child', child);
  const resume = suspendRunClocks(['run-child', 'run-parent']);
  // A second sub-agent of the same parent waits too.
  const resumeOther = suspendRunClocks(['run-parent']);
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(expired, 0, 'no time passes while the person decides');
  resume();
  assert.ok(child.remainingMs() > 0);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(expired, 1, 'the child goes on and runs out; the parent still waits');
  resumeOther();
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(expired, 2);
  offParent();
  offChild();
});
