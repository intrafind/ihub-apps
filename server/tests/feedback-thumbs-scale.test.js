// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Thumbs feedback (iAssistant patterns, #4224): the app setting
 * `features.feedbackStyle`, the `scale` the feedback API accepts, and the
 * rating an iAssistant answer reaches iFinder with (thumbs: ±100).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { appConfigSchema } from '../validators/appConfigSchema.js';
import { feedbackSchema } from '../validators/index.js';
import { toIfinderRating } from '../utils/ifinderFeedbackRating.js';
import { buildRollup } from '../services/usage/rollup.js';

const app = features => ({
  id: 'chat',
  name: { en: 'Chat' },
  description: { en: 'Chat' },
  color: '#4F46E5',
  icon: 'chat',
  features
});

const feedback = extra => ({
  messageId: 'msg-1',
  appId: 'chat',
  chatId: 'chat-1',
  rating: 5,
  ...extra
});

describe('features.feedbackStyle', () => {
  it('accepts thumbs and stars and keeps them', () => {
    for (const style of ['thumbs', 'stars']) {
      const result = appConfigSchema.safeParse(app({ feedbackStyle: style }));
      assert.equal(result.success, true);
      assert.equal(result.data.features.feedbackStyle, style);
    }
  });

  it('is optional', () => {
    const result = appConfigSchema.safeParse(app({ feedback: true }));
    assert.equal(result.success, true);
    assert.equal(result.data.features.feedbackStyle, undefined);
  });

  it('rejects any other style', () => {
    assert.equal(appConfigSchema.safeParse(app({ feedbackStyle: 'smileys' })).success, false);
  });
});

describe('feedbackSchema scale', () => {
  it('accepts thumbs, stars and no scale', () => {
    for (const scale of ['thumbs', 'stars', null, undefined]) {
      assert.equal(feedbackSchema.body.safeParse(feedback({ scale })).success, true);
    }
  });

  it('takes only 1 or 5 with the thumbs scale', () => {
    assert.equal(
      feedbackSchema.body.safeParse(feedback({ scale: 'thumbs', rating: 1 })).success,
      true
    );
    for (const rating of [2, 3, 4.5]) {
      assert.equal(
        feedbackSchema.body.safeParse(feedback({ scale: 'thumbs', rating })).success,
        false
      );
    }
    assert.equal(
      feedbackSchema.body.safeParse(feedback({ scale: 'stars', rating: 3 })).success,
      true
    );
  });

  it('rejects an unknown scale', () => {
    assert.equal(feedbackSchema.body.safeParse(feedback({ scale: 'emoji' })).success, false);
  });
});

describe('toIfinderRating', () => {
  it('maps thumbs to ±100', () => {
    assert.equal(toIfinderRating(5, 'thumbs'), 100);
    assert.equal(toIfinderRating(1, 'thumbs'), -100);
  });

  it('maps stars linearly, as before', () => {
    assert.equal(toIfinderRating(1), -75);
    assert.equal(toIfinderRating(1, 'stars'), -75);
    assert.equal(toIfinderRating(2.5), 0);
    assert.equal(toIfinderRating(5), 100);
    assert.equal(toIfinderRating(0.5), -100);
  });
});

describe('feedback rollup: the latest rating per message', () => {
  const fb = (ts, rating, mk) => ({
    v: 2,
    ts,
    type: 'feedback',
    app: 'chat',
    rating,
    ...(mk ? { mk } : {})
  });

  it('counts a changed thumb once, with its latest rating', () => {
    const rollup = buildRollup([
      fb('2026-12-01T10:00:00Z', 5, 'conv_a'),
      fb('2026-12-01T10:05:00Z', 1, 'conv_a'),
      fb('2026-12-01T10:06:00Z', 5, 'conv_b')
    ]);
    assert.equal(rollup.feedback.count, 2);
    assert.equal(rollup.feedback.ratings[1], 1);
    assert.equal(rollup.feedback.ratings[5], 1);
    assert.equal(rollup.feedback.byApp.chat[1], 1);
  });

  it('counts every record written before the message key existed', () => {
    const rollup = buildRollup([fb('2026-12-01T10:00:00Z', 5), fb('2026-12-01T10:01:00Z', 5)]);
    assert.equal(rollup.feedback.count, 2);
  });
});
