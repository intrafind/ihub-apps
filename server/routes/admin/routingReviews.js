// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Approval requests: people blocked by automatic model routing ask
 * for a model to be approved for one chat (#2900, concept "Review by an
 * admin").
 *
 *   GET  /api/admin/routing-reviews               every request, open first, without the shared copy
 *   GET  /api/admin/routing-reviews/:id           one request with the shared copy and what was found
 *   POST /api/admin/routing-reviews/:id/_approve  { note? }                → the request
 *   POST /api/admin/routing-reviews/:id/_reject   { rejectReason, note? }  → the request
 *
 * Reading a request's shared copy is an audit entry of its own (`read`), as
 * is every decision (`requestDecision`). Nobody decides their own request.
 * An approval lets the chat use the model up to the level the admin saw for
 * `review.approvalDays`; the shared copy is deleted `review.retentionDays`
 * after the decision.
 *
 * @module routes/admin/routingReviews
 */
import configCache from '../../configCache.js';
import { adminAuth } from '../../middleware/adminAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { logAudit } from '../../services/AuditLogService.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { recordRoutingReview } from '../../telemetry/metrics.js';
import { notifyRoutingReviewDecided } from '../../services/notifications/producers.js';
import {
  getRoutingReviewService,
  isReviewId,
  REJECT_REASONS,
  REVIEW_LIMITS,
  REVIEW_STATUSES
} from '../../services/routing/RoutingReviewService.js';
import { detectPatterns } from '../../../shared/guardrails/detect.js';
import { BUILTIN_KINDS } from '../../../shared/guardrails/kinds.js';

const BUILTIN = new Set(BUILTIN_KINDS);

function reviewSettings() {
  const review = configCache.getModelRouting?.()?.review || {};
  return { approvalDays: review.approvalDays ?? 7, retentionDays: review.retentionDays ?? 30 };
}

function reviewIdOf(req) {
  const { id } = req.params;
  if (!isReviewId(id)) throw new ServiceError('REVIEW_NOT_FOUND', 'Approval request not found');
  return id;
}

/** The note an admin added: optional, bounded. Throws a 400 when invalid. */
function noteOf(req) {
  const note = req.body?.note;
  if (note === undefined || note === null || note === '') return null;
  if (typeof note !== 'string' || note.length > REVIEW_LIMITS.note) {
    throw new ServiceError(
      'VALIDATION_FAILED',
      `note must be a string of at most ${REVIEW_LIMITS.note} characters`
    );
  }
  return note;
}

/**
 * Where the detectors found what raised the level: ranges into each message
 * and file text, by kind. Only the built-in kinds the request names; values
 * are not repeated, the page marks the ranges of the text it shows.
 */
function findingsOf(content, kinds) {
  const patterns = (kinds || []).filter(kind => BUILTIN.has(kind));
  if (!content || patterns.length === 0) return [];
  const detectors = [{ type: 'builtin', patterns }];
  const rangesOf = text =>
    detectPatterns(text || '', detectors).findings.map(({ kind, start, end }) => ({
      kind,
      start,
      end
    }));
  return content.messages.map(message => ({
    content: rangesOf(message.content),
    files: (message.files || []).map(file => rangesOf(file.text))
  }));
}

/** A model's name, for the page. */
function modelNameOf(modelId, language) {
  const model = (configCache.getModels?.()?.data || []).find(entry => entry.id === modelId);
  const name = model?.name;
  if (!name) return modelId;
  if (typeof name === 'string') return name;
  return name[language] || name.en || Object.values(name)[0] || modelId;
}

function languageOf(req) {
  const lang = typeof req.query.lang === 'string' ? req.query.lang : '';
  const header = req.headers['accept-language'];
  const raw =
    lang || (typeof header === 'string' ? header.split(',')[0].split(';')[0].trim() : '') || 'en';
  return /^[a-z]{2}(-[A-Z]{2})?$/.test(raw) ? raw.slice(0, 2) : 'en';
}

/** The request without its shared copy, as the list shows it. */
function listView(review, language) {
  const { content, ...rest } = review;
  return {
    ...rest,
    modelName: modelNameOf(review.modelId, language),
    hasContent: content === undefined ? Boolean(review.hasContent) : Boolean(content)
  };
}

/** Tell the person who asked that their request was decided; never fails the decision. */
function tellRequester(review) {
  const models = configCache.getModels?.(true)?.data || [];
  const model = models.find(entry => entry?.id === review.modelId);
  return notifyRoutingReviewDecided(review, { modelName: model?.name });
}

export default function registerAdminRoutingReviewRoutes(app) {
  /**
   * @swagger
   * /api/admin/routing-reviews:
   *   get:
   *     summary: Approval requests of automatic model routing
   *     tags:
   *       - Admin - Model routing
   *     responses:
   *       200: { description: "{ items, nextCursor: null, openCount }" }
   */
  app.get(buildServerPath('/api/admin/routing-reviews'), adminAuth, async (req, res) => {
    const language = languageOf(req);
    const items = await getRoutingReviewService().list({
      retentionDays: reviewSettings().retentionDays
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      items: items.map(review => listView(review, language)),
      nextCursor: null,
      openCount: items.filter(review => review.status === REVIEW_STATUSES.OPEN).length
    });
  });

  /**
   * @swagger
   * /api/admin/routing-reviews/{id}:
   *   get:
   *     summary: One approval request with the chat the person shared
   *     description: Each read of a shared copy is written to the audit log.
   *     tags:
   *       - Admin - Model routing
   *     responses:
   *       200: { description: "The request with content, findings and ownRequest" }
   *       404: { description: No such request }
   */
  app.get(buildServerPath('/api/admin/routing-reviews/:id'), adminAuth, async (req, res) => {
    const id = reviewIdOf(req);
    const review = await getRoutingReviewService().get(id, {
      retentionDays: reviewSettings().retentionDays
    });
    if (!review) throw new ServiceError('REVIEW_NOT_FOUND', 'Approval request not found');
    if (review.content) {
      logAudit({
        req,
        action: 'read',
        resource: 'modelRouting',
        resourceId: review.id,
        summary: 'Read the chat shared with an approval request',
        details: { chatId: review.chatId, status: review.status }
      });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...listView(review, languageOf(req)),
      content: review.content,
      findings: findingsOf(review.content, review.kinds),
      ownRequest: review.requester.id === String(req.user?.id)
    });
  });

  /**
   * @swagger
   * /api/admin/routing-reviews/{id}/_approve:
   *   post:
   *     summary: Approve the model for the chat
   *     tags:
   *       - Admin - Model routing
   *     responses:
   *       200: { description: The request }
   *       403: { description: Your own request (REVIEW_OWN_REQUEST) }
   *       404: { description: No such request }
   *       409: { description: Already decided or withdrawn (REVIEW_CLOSED) }
   */
  app.post(
    buildServerPath('/api/admin/routing-reviews/:id/_approve'),
    adminAuth,
    async (req, res) => {
      const id = reviewIdOf(req);
      const note = noteOf(req);
      const review = await getRoutingReviewService().decide(id, {
        decision: REVIEW_STATUSES.APPROVED,
        admin: req.user,
        note,
        approvalDays: reviewSettings().approvalDays
      });
      recordRoutingReview({ outcome: 'approved' });
      logAudit({
        req,
        action: 'requestDecision',
        resource: 'modelRouting',
        resourceId: review.id,
        summary: `Approved ${review.modelId} for a chat of ${review.requester.id} until ${review.approvedUntil}`,
        details: { modelId: review.modelId, level: review.level, chatId: review.chatId }
      });
      void tellRequester(review);
      res.json(listView(review, languageOf(req)));
    }
  );

  /**
   * @swagger
   * /api/admin/routing-reviews/{id}/_reject:
   *   post:
   *     summary: Reject the request, with a reason from a short list
   *     tags:
   *       - Admin - Model routing
   *     responses:
   *       200: { description: The request }
   *       400: { description: Unknown rejectReason }
   *       403: { description: Your own request (REVIEW_OWN_REQUEST) }
   *       404: { description: No such request }
   *       409: { description: Already decided or withdrawn (REVIEW_CLOSED) }
   */
  app.post(
    buildServerPath('/api/admin/routing-reviews/:id/_reject'),
    adminAuth,
    async (req, res) => {
      const id = reviewIdOf(req);
      const note = noteOf(req);
      const rejectReason = req.body?.rejectReason;
      if (!REJECT_REASONS.includes(rejectReason)) {
        throw new ServiceError(
          'VALIDATION_FAILED',
          `rejectReason must be one of ${REJECT_REASONS.join(', ')}`
        );
      }
      const review = await getRoutingReviewService().decide(id, {
        decision: REVIEW_STATUSES.REJECTED,
        admin: req.user,
        note,
        rejectReason
      });
      recordRoutingReview({ outcome: 'rejected' });
      logAudit({
        req,
        action: 'requestDecision',
        resource: 'modelRouting',
        resourceId: review.id,
        summary: `Rejected ${review.modelId} for a chat of ${review.requester.id} (${rejectReason})`,
        details: { modelId: review.modelId, level: review.level, chatId: review.chatId }
      });
      void tellRequester(review);
      res.json(listView(review, languageOf(req)));
    }
  );
}
