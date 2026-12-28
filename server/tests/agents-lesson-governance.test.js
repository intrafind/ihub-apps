// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a member of Governance reads of the lesson checks of a provided agent
 * (`services/agents/lessonGovernance.js`, `services/agents/lessonView.js`): the
 * reason of a run of the agent's own identity, and of a person's chat only
 * through an open access; each read audited before it is shown; a publisher
 * who is no member sees verdicts only.
 *
 * Run: node --test server/tests/agents-lesson-governance.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { governanceReasons } = await import('../services/agents/lessonGovernance.js');
const { checkView } = await import('../services/agents/lessonView.js');

const AGENT = { id: 'agt_0123456789abcdef0123456789abcdef' };
const MEMBER = { id: 'user-gov', isGovernance: true };
const PUBLISHER = { id: 'user-pub' };
const IDENTITY_OWNER = 'owner-of-identity';

const LESSON = {
  id: 'lsn_0000000000000001',
  text: 'Ask which customer is meant.',
  proposedAt: '2026-12-21T00:00:00.000Z',
  check: {
    status: 'done',
    text: 'Ask which customer is meant.',
    proposedAt: '2026-12-21T00:00:00.000Z',
    verdict: 'better',
    better: 3,
    same: 0,
    worse: 0,
    cases: [
      { chatId: 'chat-identity', verdict: 'better', reason: 'It names the customer.' },
      { chatId: 'chat-grace', verdict: 'better', reason: 'It asks first.' },
      { chatId: 'chat-ada', verdict: 'better', reason: 'Shorter.' }
    ]
  }
};

function deps({ accessFor, audit, chats } = {}) {
  const audits = [];
  const store = {
    'chat-identity': { id: 'chat-identity', ownerId: IDENTITY_OWNER },
    'chat-grace': { id: 'chat-grace', ownerId: 'owner-grace' },
    'chat-ada': { id: 'chat-ada', ownerId: 'owner-ada' }
  };
  return {
    audits,
    chats: chats || { getChat: async id => store[id] || null },
    identityOwner: async () => IDENTITY_OWNER,
    accessFor:
      accessFor ||
      (async (user, { ownerId }) => (ownerId === 'owner-grace' ? { id: 'gac_grace' } : null)),
    audit:
      audit ||
      (async entry => {
        audits.push(entry);
      })
  };
}

describe('lesson checks read by Governance', () => {
  it('shows a member the reasons of identity runs, and of a person only through an open access', async () => {
    const d = deps();
    const readable = await governanceReasons(MEMBER, AGENT, [LESSON], d);
    assert.deepEqual([...readable].sort(), ['chat-grace', 'chat-identity']);
    assert.deepEqual(
      d.audits.map(({ resource, resourceId, accessId, durable }) => ({
        resource,
        resourceId,
        accessId,
        durable
      })),
      [
        {
          resource: 'chatLessonCheck',
          resourceId: 'chat-identity',
          accessId: undefined,
          durable: true
        },
        {
          resource: 'chatLessonCheck',
          resourceId: 'chat-grace',
          accessId: 'gac_grace',
          durable: undefined
        }
      ]
    );
    const view = checkView(LESSON, { links: false, governance: readable });
    assert.deepEqual(view.cases, [
      { verdict: 'better', reason: 'It names the customer.', viaGovernance: true },
      { verdict: 'better', reason: 'It asks first.', viaGovernance: true },
      { verdict: 'better' }
    ]);
  });

  it('shows a publisher who is no member verdicts only, and reads no chat for them', async () => {
    let chatReads = 0;
    const d = deps({
      chats: {
        getChat: async () => {
          chatReads += 1;
          return null;
        }
      }
    });
    const readable = await governanceReasons(PUBLISHER, AGENT, [LESSON], d);
    assert.equal(chatReads, 0, 'no chat is read for a publisher who is no member');
    assert.equal(readable.size, 0);
    assert.equal(d.audits.length, 0);
    assert.deepEqual(checkView(LESSON, { links: false, governance: readable }).cases, [
      { verdict: 'better' },
      { verdict: 'better' },
      { verdict: 'better' }
    ]);
  });

  it('shows no reason whose read cannot be audited, or whose chat is gone or tainted', async () => {
    const audited = deps({
      audit: async () => {
        throw Object.assign(new Error('disk full'), { code: 'SERVICE_UNAVAILABLE' });
      }
    });
    assert.equal((await governanceReasons(MEMBER, AGENT, [LESSON], audited)).size, 0);

    const gone = deps({
      chats: {
        getChat: async id =>
          id === 'chat-identity'
            ? { id, ownerId: IDENTITY_OWNER, taintedAt: '2026-12-20T00:00:00.000Z' }
            : null
      }
    });
    const readable = await governanceReasons(MEMBER, AGENT, [LESSON], gone);
    assert.equal(readable.has('chat-grace'), false, 'a deleted chat is not read');
    assert.equal(readable.has('chat-identity'), false, 'a tainted chat is not read');
    assert.equal(gone.audits.length, 0);
  });

  it('marks no case without a reason, even when another lesson made its chat readable', () => {
    const other = {
      ...LESSON,
      check: { ...LESSON.check, cases: [{ chatId: 'chat-identity', verdict: 'same' }] }
    };
    assert.deepEqual(
      checkView(other, { links: false, governance: new Set(['chat-identity']) }).cases,
      [{ verdict: 'same' }]
    );
  });

  it('reads nothing for a check that is not done', async () => {
    const d = deps();
    const failed = { ...LESSON, check: { ...LESSON.check, status: 'failed' } };
    assert.equal((await governanceReasons(MEMBER, AGENT, [failed], d)).size, 0);
    assert.equal(d.audits.length, 0);
  });
});
