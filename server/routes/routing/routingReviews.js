// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A person's own approval requests of automatic model routing (#2900):
 *
 *   GET  /api/routing-reviews?chatId=…           the caller's request for a chat → { items, nextCursor }
 *   GET  /api/routing-reviews/:reviewId           one of the caller's requests
 *   POST /api/routing-reviews/:reviewId/_withdraw take it back; the shared copy is deleted
 *
 * A request is filed with the blocked message itself (`clearanceOverride`
 * `{ kind: 'review', reason }` on the chat message), so it holds exactly what
 * the turn would have sent; these routes only read and withdraw it.
 *
 * Security: signed-in people only (the anonymous principal is refused);
 * someone else's request reads as absent. The requester never sees the shared
 * copy again nor who decided, only the outcome, the reason and the note.
 *
 * @module routes/routing/routingReviews
 */
import express from 'express';
import { authRequired } from '../../middleware/authRequired.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { logAudit } from '../../services/AuditLogService.js';
import { recordRoutingReview } from '../../telemetry/metrics.js';
import {
  getRoutingReviewService,
  isReviewId,
  publicReviewOf
} from '../../services/routing/RoutingReviewService.js';
import configCache from '../../configCache.js';

const router = express.Router();

/** Chat ids as the chat routes accept them. */
const CHAT_ID = /^[^\s/\\]{1,200}$/;

function isAnonymous(user) {
  return !user?.id || user.id === 'anonymous';
}

function retentionDays() {
  return configCache.getModelRouting?.()?.review?.retentionDays;
}

/** The caller's request, or a 404. */
async function ownReview(req) {
  if (isAnonymous(req.user)) throw new ServiceError('AUTH_REQUIRED', 'Authentication required');
  const { reviewId } = req.params;
  const review = isReviewId(reviewId)
    ? await getRoutingReviewService().get(reviewId, { retentionDays: retentionDays() })
    : null;
  if (!review || review.requester.id !== String(req.user.id)) {
    throw new ServiceError('REVIEW_NOT_FOUND', 'Approval request not found');
  }
  return review;
}

/**
 * @swagger
 * /api/routing-reviews:
 *   get:
 *     summary: The caller's approval request for a chat
 *     description: At most one item, the request the caller filed for the chat (open or closed).
 *     tags:
 *       - Model routing
 *     parameters:
 *       - name: chatId
 *         in: query
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "{ items: [review], nextCursor: null }" }
 *       400: { description: No valid chatId }
 *       401: { description: Not signed in }
 */
router.get('/', authRequired, async (req, res) => {
  if (isAnonymous(req.user)) throw new ServiceError('AUTH_REQUIRED', 'Authentication required');
  const chatId = typeof req.query.chatId === 'string' ? req.query.chatId : '';
  if (!CHAT_ID.test(chatId)) throw new ServiceError('VALIDATION_FAILED', 'chatId is required');
  const review = await getRoutingReviewService().getForChat(req.user.id, chatId, {
    retentionDays: retentionDays()
  });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items: review ? [publicReviewOf(review)] : [], nextCursor: null });
});

/**
 * @swagger
 * /api/routing-reviews/{reviewId}:
 *   get:
 *     summary: One of the caller's approval requests
 *     tags:
 *       - Model routing
 *     responses:
 *       200: { description: The request, as the requester sees it }
 *       401: { description: Not signed in }
 *       404: { description: No such request for this user }
 */
router.get('/:reviewId', authRequired, async (req, res) => {
  const review = await ownReview(req);
  res.setHeader('Cache-Control', 'no-store');
  res.json(publicReviewOf(review));
});

/**
 * @swagger
 * /api/routing-reviews/{reviewId}/_withdraw:
 *   post:
 *     summary: Withdraw an open approval request
 *     description: The shared copy of the chat is deleted at once.
 *     tags:
 *       - Model routing
 *     responses:
 *       200: { description: The withdrawn request }
 *       404: { description: No such request for this user }
 *       409: { description: Already decided or withdrawn (REVIEW_CLOSED) }
 */
router.post('/:reviewId/_withdraw', authRequired, async (req, res) => {
  const review = await ownReview(req);
  const withdrawn = await getRoutingReviewService().withdraw(review.id, req.user);
  recordRoutingReview({ outcome: 'withdrawn' });
  logAudit({
    req,
    action: 'withdraw',
    resource: 'modelRouting',
    resourceId: withdrawn.id,
    summary: 'A person withdrew their approval request; the shared copy was deleted'
  });
  res.json(publicReviewOf(withdrawn));
});

export default router;
