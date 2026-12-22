// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Approval requests: people blocked by automatic model routing ask
 * for a model to be approved for one chat (#2900, concept "Review by an
 * admin").
 *
 *   GET  /api/admin/routing-reviews               every request, open first, without the shared copy
 *   GET  /api/admin/routing-reviews/:id           one request with the shared copy and what was found
 *   GET  /api/admin/routing-reviews/:id/files/:fileId  the original of a file the copy names, as a download
 *   POST /api/admin/routing-reviews/:id/_approve  { note? }                → the request
 *   POST /api/admin/routing-reviews/:id/_reject   { rejectReason, note? }  → the request
 *
 * Admins see and decide every request. Members of a reviewer group
 * (`review.reviewers`, #4515) see and decide only the requests in their
 * scope; any other request answers 404, as if it did not exist.
 *
 * Reading a request's shared copy is an audit entry of its own (`read`), as
 * is each download of an original and every decision (`requestDecision`). Nobody decides their own request.
 * An approval lets the chat use the model up to the level the admin saw for
 * `review.approvalDays`; the shared copy is deleted `review.retentionDays`
 * after the decision.
 *
 * @module routes/admin/routingReviews
 */
import configCache from '../../configCache.js';
import { buildServerPath } from '../../utils/basePath.js';
import { createHash } from 'node:crypto';
import { logAudit, logAuditDurably } from '../../services/AuditLogService.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { recordRoutingReview } from '../../telemetry/metrics.js';
import { notifyRoutingReviewDecided } from '../../services/notifications/producers.js';
import { getChatRepository } from '../../services/chat/ChatRepository.js';
import { servedMediaType } from '../../services/artifacts/artifactPolicy.js';
import { setUserFileContentType } from '../../utils/activeContentHeaders.js';
import { buildContentDisposition } from '../../utils/safeContentDisposition.js';
import {
  getRoutingReviewService,
  isReviewId,
  REJECT_REASONS,
  REVIEW_LIMITS,
  REVIEW_STATUSES
} from '../../services/routing/RoutingReviewService.js';
import { inReviewerScope } from '../../services/routing/reviewers.js';
import { routingReviewerAuth } from '../../middleware/routingReviewerAuth.js';
import { detectPatterns } from '../../../shared/guardrails/detect.js';
import { BUILTIN_KINDS } from '../../../shared/guardrails/kinds.js';

const BUILTIN = new Set(BUILTIN_KINDS);

/** Whether the caller acts as an administrator or as a member of a reviewer group. */
function actingAsOf(req) {
  return req.reviewerScopes === 'all' ? 'admin' : 'reviewer';
}

/** The scope check `decide()` runs on the record it writes. */
function scopeCheckOf(req) {
  return req.reviewerScopes === 'all'
    ? null
    : review => inReviewerScope(review, req.reviewerScopes);
}

/** A request outside the caller's scope is answered as if it did not exist. */
function inScopeOrNull(req, review) {
  return review && inReviewerScope(review, req.reviewerScopes) ? review : null;
}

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
  const { content, requester, ...rest } = review;
  return {
    ...rest,
    // Who asked; their groups stay on the server (reviewer scopes read them).
    requester: { id: requester?.id, name: requester?.name },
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
   *       200: { description: "{ items, nextCursor: null, openCount, levelNames }" }
   */
  app.get(buildServerPath('/api/admin/routing-reviews'), routingReviewerAuth, async (req, res) => {
    const language = languageOf(req);
    const items = (
      await getRoutingReviewService().list({
        retentionDays: reviewSettings().retentionDays
      })
    ).filter(review => inReviewerScope(review, req.reviewerScopes));
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      items: items.map(review => listView(review, language)),
      nextCursor: null,
      openCount: items.filter(review => review.status === REVIEW_STATUSES.OPEN).length,
      // The levels' names by id, for a reviewer who cannot read the routing settings.
      levelNames: Object.fromEntries(
        (configCache.getModelRouting?.()?.levels || []).map(({ id, name }) => [id, name])
      )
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
  app.get(
    buildServerPath('/api/admin/routing-reviews/:id'),
    routingReviewerAuth,
    async (req, res) => {
      const id = reviewIdOf(req);
      const review = inScopeOrNull(
        req,
        await getRoutingReviewService().get(id, {
          retentionDays: reviewSettings().retentionDays
        })
      );
      if (!review) throw new ServiceError('REVIEW_NOT_FOUND', 'Approval request not found');
      if (review.content) {
        logAudit({
          req,
          action: 'read',
          resource: 'modelRouting',
          resourceId: review.id,
          summary: 'Read the chat shared with an approval request',
          details: { chatId: review.chatId, status: review.status, actingAs: actingAsOf(req) }
        });
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ...listView(review, languageOf(req)),
        content: review.content,
        findings: findingsOf(review.content, review.kinds),
        ownRequest: review.requester.id === String(req.user?.id)
      });
    }
  );

  /**
   * @swagger
   * /api/admin/routing-reviews/{id}/files/{fileId}:
   *   get:
   *     summary: Download the original of a file the shared copy names
   *     description: >
   *       Only files of the shared copy, in the version shared, and only while
   *       the copy is kept. The original comes from the chat; the file is sent
   *       only after its download is written to the audit log.
   *     tags:
   *       - Admin - Model routing
   *     responses:
   *       200: { description: The file, as an attachment }
   *       404: { description: No such request, or the copy names no such file }
   *       410: { description: The chat no longer keeps the original, or it changed since (ORIGINAL_DISCARDED) }
   *       503: { description: The audit log could not record the download (REVIEW_AUDIT_UNAVAILABLE) }
   */
  app.get(
    buildServerPath('/api/admin/routing-reviews/:id/files/:fileId'),
    routingReviewerAuth,
    async (req, res) => {
      const id = reviewIdOf(req);
      const { fileId } = req.params;
      const { retentionDays } = reviewSettings();
      const service = getRoutingReviewService();
      // Only a file the person shared, in the version they shared, and only
      // while the copy is kept.
      const sharedFile = review =>
        (review?.content?.messages || [])
          .flatMap(message => message.files || [])
          .find(file => file.fileId === fileId) || null;
      const review = inScopeOrNull(req, await service.get(id, { retentionDays }));
      if (!review) throw new ServiceError('REVIEW_NOT_FOUND', 'Approval request not found');
      const shared = sharedFile(review);
      if (!shared) throw new ServiceError('NOT_FOUND', 'File not found');
      const repository = getChatRepository();
      const original = await repository
        .fileStore()
        .getOriginal(repository.fileScope(review.chatId), fileId);
      if (!original) {
        throw new ServiceError('ORIGINAL_DISCARDED', 'The chat no longer keeps this file');
      }
      if (original.discarded) {
        throw new ServiceError('ORIGINAL_DISCARDED', 'The original file is no longer available');
      }
      // The chat may have replaced the file since (a refreshed email or page
      // keeps its id): never hand out bytes the person did not share.
      const sha256 = createHash('sha256').update(original.data).digest('hex');
      if (!shared.sha256 || shared.sha256 !== sha256) {
        throw new ServiceError(
          'ORIGINAL_DISCARDED',
          'The file changed after the approval request was shared'
        );
      }
      // Withdrawn or deleted while the file was read: the access has ended.
      // Filed again since, the record may lie outside the caller's scope now.
      if (!sharedFile(inScopeOrNull(req, await service.get(id, { retentionDays })))) {
        throw new ServiceError('REVIEW_NOT_FOUND', 'Approval request not found');
      }
      // The file leaves only once its download is on disk in the audit log.
      try {
        await logAuditDurably({
          req,
          action: 'read',
          resource: 'modelRouting',
          resourceId: review.id,
          summary: 'Downloaded a file shared with an approval request',
          details: {
            chatId: review.chatId,
            fileId,
            status: review.status,
            actingAs: actingAsOf(req)
          }
        });
      } catch {
        throw new ServiceError(
          'REVIEW_AUDIT_UNAVAILABLE',
          'The audit log is not available, so the file was not released'
        );
      }
      // Always a download, under the type the person declared: an HTML or SVG
      // file must never run in the admin's browser.
      setUserFileContentType(res, servedMediaType(original.mimeType));
      res.setHeader('Content-Length', String(original.data.length));
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Disposition', buildContentDisposition(original.name));
      // Served as an attachment with nosniff (and a sandbox CSP for active types):
      // never rendered as HTML in the admin's page.
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
      return res.send(original.data);
    }
  );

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
    routingReviewerAuth,
    async (req, res) => {
      const id = reviewIdOf(req);
      const note = noteOf(req);
      const review = await getRoutingReviewService().decide(id, {
        decision: REVIEW_STATUSES.APPROVED,
        admin: req.user,
        note,
        approvalDays: reviewSettings().approvalDays,
        authorize: scopeCheckOf(req)
      });
      recordRoutingReview({ outcome: 'approved', decidedAs: actingAsOf(req) });
      logAudit({
        req,
        action: 'requestDecision',
        resource: 'modelRouting',
        resourceId: review.id,
        summary: `Approved ${review.modelId} for a chat of ${review.requester.id} until ${review.approvedUntil}`,
        details: {
          modelId: review.modelId,
          level: review.level,
          chatId: review.chatId,
          actingAs: actingAsOf(req)
        }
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
    routingReviewerAuth,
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
        rejectReason,
        authorize: scopeCheckOf(req)
      });
      recordRoutingReview({ outcome: 'rejected', decidedAs: actingAsOf(req) });
      logAudit({
        req,
        action: 'requestDecision',
        resource: 'modelRouting',
        resourceId: review.id,
        summary: `Rejected ${review.modelId} for a chat of ${review.requester.id} (${rejectReason})`,
        details: {
          modelId: review.modelId,
          level: review.level,
          chatId: review.chatId,
          actingAs: actingAsOf(req)
        }
      });
      void tellRequester(review);
      res.json(listView(review, languageOf(req)));
    }
  );
}
