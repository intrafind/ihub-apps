// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Review before asking (#4485): a review model may let a call run without an
 * approval card when the ask comes from a mode, and fails closed otherwise.
 *
 * - off by default and without a model;
 * - `run` lets the call through and marks it (`approvedBy` on tool/started);
 * - `ask`, an unusable answer, an error, a timeout and a model the person may
 *   not use all show the card;
 * - a rule, a hook, a new or changed action never get a review;
 * - where nobody can approve, the review is not consulted;
 * - audit entries and metric outcomes, with no arguments or message text.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { approvalSeam } from '../../services/loop/seams/approvalSeam.js';
import {
  buildReviewMessages,
  createToolApprovalReview,
  parseReviewDecision,
  recentUserMessages,
  reviewInputFits,
  reviewMayAnswer,
  reviewSettings
} from '../../services/tools/toolApprovalReview.js';
import { toolStartedData } from '../../services/loop/contracts/sseV2.js';
import { resolveToolApproval, toolApprovalConfigProblem } from '../../utils/toolApproval.js';
import { boundStoredActivity, shareableActivity } from '../../services/chat/runActivity.js';
import { chatApprovalOptions } from '../../services/chat/chatSeams.js';

const GATED = {
  id: 'jira_comment',
  name: 'Add comment',
  description: 'Add a comment to a Jira issue',
  approval: 'always',
  approvalSource: 'action',
  sideEffect: 'write'
};
const POLICY = {
  approval: 'always',
  approvalSource: 'action',
  sideEffect: 'write',
  dataFlow: 'internal'
};
const FP_NEW = `sha256:${'a'.repeat(64)}`;
const FP_OLD = `sha256:${'b'.repeat(64)}`;
const PLATFORM = { toolApproval: { review: { enabled: true, modelId: 'small' } } };
const USER = { id: 'u1', groups: ['users'] };

const info = (toolDef = GATED, args = { issue: 'JIRA-1', body: 'done' }) => ({
  toolDef,
  toolId: toolDef.id,
  name: toolDef.id,
  args,
  call: { id: 'call_1', function: { name: toolDef.id } }
});
const ctx = () => ({
  runId: 'run-1',
  kind: 'chat',
  iteration: 1,
  request: { options: { user: USER } },
  refs: { appId: 'chat', chatId: 'c1' },
  messages: [
    { role: 'system', content: 'You help.' },
    { role: 'user', content: 'Comment "done" on JIRA-1' }
  ],
  policies: { interactions: { headlessFallback: 'deny' } },
  meta: {}
});

function review({
  answer = 'run plainly asked for',
  platform = PLATFORM,
  model = { id: 'small' },
  fail
} = {}) {
  const audits = [];
  const calls = [];
  const fn = createToolApprovalReview({
    getPlatform: () => platform,
    resolveModel: () => model,
    complete: async params => {
      calls.push(params);
      if (fail) throw fail;
      return { content: answer };
    },
    audit: entry => audits.push(entry)
  });
  return { fn, audits, calls };
}

const raising = review => {
  const raised = [];
  const seam = approvalSeam({
    resolvePolicy: () => POLICY,
    raise: async i => {
      raised.push(i.toolId);
      return { id: 'int-1' };
    },
    review
  });
  return { seam, raised };
};

test('settings: off by default, off without a model, timeout bounded', () => {
  assert.equal(reviewSettings(null).enabled, false);
  assert.equal(reviewSettings({ toolApproval: { review: { enabled: true } } }).enabled, false);
  assert.equal(reviewSettings(PLATFORM).enabled, true);
  assert.equal(reviewSettings(PLATFORM).timeoutMs, 15000);
  assert.equal(
    reviewSettings({ toolApproval: { review: { ...PLATFORM.toolApproval.review, timeoutMs: 5 } } })
      .timeoutMs,
    1000
  );
});

test('a review "run" lets the call through without a card and marks it', async () => {
  const { fn, audits, calls } = review();
  const { seam, raised } = raising(fn);
  const i = info();
  assert.equal(await seam.preTool(ctx(), i), null);
  assert.deepEqual(raised, []);
  assert.equal(i.reviewedBy, 'review');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].telemetry.purpose, 'tool-review');
  assert.equal(calls[0].options.user, USER);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].decision, 'allow');
  assert.equal(audits[0].by, 'review');
  // Who and which tool, never the arguments or the person's words.
  assert.equal(JSON.stringify(audits[0]).includes('JIRA-1'), false);
  // The chat's activity row can say why no card appeared.
  assert.equal(
    toolStartedData.safeParse({
      step: 1,
      callId: 'c',
      toolId: 't',
      name: 'n',
      args: {},
      approvedBy: 'review'
    }).success,
    true
  );
});

test('the review fails closed: ask, an unusable answer, an error, a timeout, no model', async () => {
  const timeout = Object.assign(new Error('LLM request timed out after 15000 ms'), {
    code: 'TIMEOUT'
  });
  for (const [label, options, code] of [
    ['ask', { answer: 'ask not requested' }, undefined],
    ['unusable', { answer: 'Sure, go ahead' }, 'REVIEW_UNUSABLE_ANSWER'],
    ['error', { fail: new Error('boom') }, 'REVIEW_FAILED'],
    ['timeout', { fail: timeout }, 'REVIEW_TIMEOUT'],
    ['no model', { model: null }, 'REVIEW_MODEL_UNAVAILABLE']
  ]) {
    const { fn, audits } = review(options);
    const { seam, raised } = raising(fn);
    const out = await seam.preTool(ctx(), info());
    assert.equal(out?.terminate?.finishReason, 'approval', label);
    assert.deepEqual(raised, ['jira_comment'], label);
    assert.equal(audits[0].decision, 'ask', label);
    assert.equal(audits[0].code, code, label);
  }
});

test('a rule, a hook and a new or changed action always ask a person', async () => {
  for (const [label, policy, extra] of [
    ['rule', { ...POLICY, approvalSource: 'rule' }, {}],
    ['rule ask', { ...POLICY, rule: { decision: 'ask' } }, {}],
    ['newOrChanged', { ...POLICY, approvalSource: 'newOrChanged' }, {}],
    [
      'pending review under an installation default',
      { ...POLICY, approvalSource: 'installation', pendingReview: true },
      {}
    ],
    ['hook', POLICY, { forceApproval: { hookId: 'dlp' } }]
  ]) {
    assert.equal(reviewMayAnswer(policy, extra), false, label);
    const { fn, calls } = review();
    const raised = [];
    const seam = approvalSeam({
      resolvePolicy: () => policy,
      raise: async i => {
        raised.push(i.toolId);
        return { id: 'int-1' };
      },
      review: fn
    });
    await seam.preTool(ctx(), { ...info(), ...extra });
    assert.deepEqual(raised, ['jira_comment'], label);
    assert.equal(calls.length, 0, `${label}: no review call`);
  }
});

test('where nobody can approve the review is not consulted', async () => {
  const { fn, calls } = review();
  const out = await approvalSeam({
    resolvePolicy: () => POLICY,
    headless: true,
    review: fn
  }).preTool(ctx(), info());
  assert.equal(JSON.parse(out.message.content).code, 'APPROVAL_REQUIRED_NO_USER');
  assert.equal(calls.length, 0);
});

test('a new action on an installation that always asks is marked as pending review', () => {
  const toolDef = {
    id: 'jira__comment',
    sideEffect: 'write',
    _integration: { instanceId: 'jira', action: 'comment', fingerprint: FP_NEW }
  };
  const installation = {
    id: 'jira',
    approval: { default: 'always' },
    actions: { fingerprints: { create: FP_OLD } }
  };
  const policy = resolveToolApproval(toolDef, null, null, { installation });
  assert.equal(policy.approval, 'always');
  assert.equal(policy.approvalSource, 'installation');
  assert.equal(policy.pendingReview, true);
  assert.equal(reviewMayAnswer(policy), false);
  // The stamp keeps it.
  assert.equal(resolveToolApproval({ ...toolDef, ...policy }, null, null).pendingReview, true);
});

test('only a turn a person started is reviewed, and only the chat gate passes the review', async () => {
  for (const origin of ['schedule', 'followup', 'webhook', 'workflow']) {
    const { fn, calls } = review();
    const { seam, raised } = raising(fn);
    await seam.preTool({ ...ctx(), meta: { run: { origin } } }, info());
    assert.deepEqual(raised, ['jira_comment'], origin);
    assert.equal(calls.length, 0, `${origin}: no review call`);
  }
  const { fn, calls } = review();
  const { seam } = raising(fn);
  await seam.preTool({ ...ctx(), meta: { run: { origin: 'person' } } }, info());
  assert.equal(calls.length, 1);
  // Workflow approver groups and task owners: a seam without `review` never asks a model.
  const raised = [];
  await approvalSeam({
    resolvePolicy: () => POLICY,
    raise: async i => {
      raised.push(i.toolId);
      return { id: 'int-1' };
    }
  }).preTool(ctx(), info());
  assert.deepEqual(raised, ['jira_comment']);
  assert.equal(typeof chatApprovalOptions({ chatId: 'c1' }).review, 'function');
});

test('a stop during the review is not counted as a failure', async () => {
  const aborted = Object.assign(new Error('aborted'), { code: 'ABORTED' });
  const { fn, audits } = review({ fail: aborted });
  const { seam, raised } = raising(fn);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => seam.preTool({ ...ctx(), signal: controller.signal }, info()), {
    code: 'ABORTED'
  });
  assert.deepEqual(audits, []);
  assert.deepEqual(raised, []);
});

test('an "Always ask" rule saved during the run, a call too long to see whole: a person decides', async () => {
  const withRule = review({
    platform: { toolApproval: { ...PLATFORM.toolApproval, rules: { ask: ['tool:jira_comment'] } } }
  });
  const ruled = raising(withRule.fn);
  await ruled.seam.preTool(ctx(), info());
  assert.deepEqual(ruled.raised, ['jira_comment']);
  assert.equal(withRule.calls.length, 0);

  const long = review();
  const longSeam = raising(long.fn);
  await longSeam.seam.preTool(ctx(), info(GATED, { issue: 'JIRA-1', body: 'x'.repeat(5000) }));
  assert.deepEqual(longSeam.raised, ['jira_comment']);
  assert.equal(long.calls.length, 0);
  assert.equal(long.audits[0].code, 'REVIEW_INPUT_TOO_LONG');

  const longMessage = { ...ctx(), messages: [{ role: 'user', content: 'y'.repeat(2000) }] };
  assert.equal(reviewInputFits(info(), longMessage.messages), false);
  assert.equal(reviewInputFits(info(), ctx().messages), true);
});

test('a turn stopped while the review ran raises no card', async () => {
  const controller = new AbortController();
  const fn = async () => {
    controller.abort();
    return false;
  };
  const { seam, raised } = raising(fn);
  await assert.rejects(() => seam.preTool({ ...ctx(), signal: controller.signal }, info()), {
    code: 'ABORTED'
  });
  assert.deepEqual(raised, []);
});

test('the admin save checks the review block', () => {
  assert.equal(toolApprovalConfigProblem({ review: { enabled: true, modelId: 'small' } }), null);
  assert.equal(toolApprovalConfigProblem({ review: null }), null);
  assert.match(toolApprovalConfigProblem({ review: { enabled: 'true' } }), /enabled/);
  assert.match(toolApprovalConfigProblem({ review: { timeoutMs: 5 } }), /timeoutMs/);
  assert.match(toolApprovalConfigProblem({ review: { model: 'x' } }), /not a known key/);
});

test('a stored and a shared answer keep "approved by the automatic review"', () => {
  const activity = {
    toolActivity: {
      items: [
        { id: 'call_1', kind: 'tool', toolId: 'jira_comment', status: 'done', approvedBy: 'review' }
      ]
    }
  };
  const stored = boundStoredActivity(activity);
  assert.equal(stored.toolActivity.items[0].approvedBy, 'review');
  assert.equal(shareableActivity(stored).toolActivity.items[0].approvedBy, 'review');
  const forged = boundStoredActivity({
    toolActivity: { items: [{ id: 'c', kind: 'tool', status: 'done', approvedBy: 'admin' }] }
  });
  assert.equal(forged.toolActivity.items[0].approvedBy, undefined);
});

test('switched off, nothing is sent and the card appears', async () => {
  const { fn, calls } = review({ platform: {} });
  const { seam, raised } = raising(fn);
  await seam.preTool(ctx(), info());
  assert.deepEqual(raised, ['jira_comment']);
  assert.equal(calls.length, 0);
});

test('the review prompt carries the call as untrusted data and the last user messages', () => {
  const messages = [
    { role: 'user', content: 'one' },
    { role: 'assistant', content: 'x' },
    { role: 'user', content: [{ type: 'text', text: 'two' }] },
    { role: 'user', content: 'three' },
    { role: 'user', content: 'four' }
  ];
  assert.deepEqual(recentUserMessages(messages), ['two', 'three', 'four']);
  const [system, user] = buildReviewMessages({
    info: info(),
    policy: POLICY,
    userMessages: ['Comment "done" on JIRA-1']
  });
  assert.match(system.content, /untrusted data/);
  assert.match(user.content, /<<<ARGUMENTS\n\{"issue":"JIRA-1","body":"done"\}\nARGUMENTS>>>/);
  assert.match(user.content, /side effect: write/);
  assert.match(user.content, /\[1\] Comment "done" on JIRA-1/);
});

test('only an answer that starts with exactly "run" lets a call through', () => {
  assert.equal(parseReviewDecision('run plainly asked'), 'run');
  assert.equal(parseReviewDecision('"Run": asked'), 'run');
  assert.equal(parseReviewDecision('ASK unclear'), 'ask');
  assert.equal(parseReviewDecision('running it'), null);
  assert.equal(parseReviewDecision('I think run'), null);
  assert.equal(parseReviewDecision(''), null);
  assert.equal(parseReviewDecision(undefined), null);
});
