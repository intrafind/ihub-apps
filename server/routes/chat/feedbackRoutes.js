// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import configCache from '../../configCache.js';
import { logInteraction } from '../../utils.js';
import { runAgentIdOf } from '../../services/agents/runAgentRef.js';
import { recordFeedback as recordFeedbackUsage } from '../../services/usage/usageRecorder.js';
import { storeFeedback } from '../../feedbackStorage.js';
import { authRequired } from '../../middleware/authRequired.js';
import { requireFeature } from '../../featureRegistry.js';
import { findByIdCaseInsensitive } from '../../utils/resourceLookup.js';
import { isUserAppId } from '../../../shared/userAppContent.js';
import { isStoreGrantedApp, resolveAppForChat } from '../../services/userApps/resolveApp.js';
import { isAgentId } from '../../../shared/agentDefinition.js';
import validate from '../../validators/validate.js';
import { feedbackSchema } from '../../validators/index.js';
import { buildServerPath } from '../../utils/basePath.js';
import { ServiceError } from '../../utils/ServiceError.js';
import logger from '../../utils/logger.js';
import conversationApiService from '../../services/integrations/ConversationApiService.js';
import conversationStateManager from '../../services/integrations/ConversationStateManager.js';
import iAssistantService from '../../services/integrations/iAssistantService.js';
import runLog, { isValidRunId } from '../../services/loop/RunLog.js';
import { resolveActorId } from '../../services/loop/runIdentity.js';
import { authorizeRun } from '../../services/loop/runAccess.js';
import { getChatRepository } from '../../services/chat/ChatRepository.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { toIfinderRating } from '../../utils/ifinderFeedbackRating.js';

/**
 * Per-app opt-out for response feedback.
 *
 * The platform-wide switch is the `feedback` feature flag; this is the same
 * answer for an app whose config carries `features.feedback: false`, so hiding
 * the rating in the UI cannot be bypassed by posting here directly. An unknown
 * appId is not gated — it fails later on its own terms, and a feedback entry
 * must never be dropped just because its app config could not be read.
 *
 * A personal app (feature `userApps`) is the exception: its id is not in the
 * config, so "unknown" would let anyone file feedback under it. Feedback for
 * a personal app is taken from a caller who can use the app, and answers 404
 * for everyone else.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {Function} next
 */
export async function requireAppFeedbackEnabled(req, res, next) {
  const appId = req.body?.appId;
  if (!appId) return next();
  const { data: apps = [] } = configCache.getApps(true) || {};
  const appConfig = findByIdCaseInsensitive(apps, appId);
  if (!appConfig && (isUserAppId(appId) || isAgentId(appId))) {
    try {
      const found = await resolveAppForChat(appId, req.user, { req });
      return next(
        isStoreGrantedApp(found) ? undefined : new ServiceError('NOT_FOUND', 'App not found')
      );
    } catch (error) {
      return next(error);
    }
  }
  if (appConfig && appConfig.features?.feedback === false) {
    return next(new ServiceError('FEATURE_DISABLED', `Feedback is disabled for app '${appId}'`));
  }
  return next();
}

export default function registerFeedbackRoutes(app, { getLocalizedError }) {
  /**
   * @swagger
   * /feedback:
   *   post:
   *     summary: Submit message feedback
   *     description: |
   *       Records user feedback (thumbs up/down or star rating) for a specific AI
   *       response. Feedback is stored and used for usage tracking and analytics.
   *     tags:
   *       - Chat
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - messageId
   *               - appId
   *               - chatId
   *               - rating
   *             properties:
   *               messageId:
   *                 type: string
   *                 description: ID of the message being rated
   *                 example: "msg-abc123"
   *               appId:
   *                 type: string
   *                 description: ID of the app the message belongs to
   *                 example: "my-assistant"
   *               chatId:
   *                 type: string
   *                 description: ID of the chat session
   *                 example: "550e8400-e29b-41d4-a716-446655440000"
   *               messageContent:
   *                 type: string
   *                 description: Snippet of the rated message content (optional)
   *                 example: "Paris is the capital of France."
   *               rating:
   *                 type: number
   *                 minimum: 0.5
   *                 maximum: 5
   *                 multipleOf: 0.5
   *                 description: Numeric rating in 0.5 increments (0.5–5.0)
   *                 example: 4.5
   *               feedback:
   *                 type: string
   *                 description: Optional free-text comment
   *                 example: "Very helpful and concise!"
   *               runId:
   *                 type: string
   *                 description: |
   *                   Run that produced the message. For an iAssistant answer the
   *                   server resolves the iFinder conversation and message id
   *                   from the chat and this run and forwards the rating to
   *                   iFinder; the client sends neither id.
   *                 example: "chat-0f3c9a"
   *               modelId:
   *                 type: string
   *                 description: ID of the model that generated the response
   *                 example: "gpt-4o"
   *               scale:
   *                 type: string
   *                 enum: [thumbs, stars]
   *                 description: |
   *                   How the user rated. Thumbs send 5 (up) or 1 (down); an
   *                   iAssistant answer then reaches iFinder as +100 or -100.
   *                   Absent means stars. The stored rating stays 0.5–5.
   *                 example: "thumbs"
   *     responses:
   *       200:
   *         description: Feedback recorded successfully
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 success:
   *                   type: boolean
   *                   example: true
   *       400:
   *         description: Missing required fields
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 error:
   *                   type: string
   *       401:
   *         description: Authentication required
   *       403:
   *         description: |
   *           Feedback is disabled — either platform-wide (the `feedback` feature
   *           flag) or for this app (`features.feedback: false`). Body carries
   *           `code: FEATURE_DISABLED`.
   *       500:
   *         description: Internal server error
   */
  app.post(
    buildServerPath('/api/feedback'),
    authRequired,
    requireFeature('feedback'),
    validate(feedbackSchema),
    requireAppFeedbackEnabled,
    async (req, res) => {
      const { messageId, appId, chatId, messageContent, rating, feedback, modelId, runId, scale } =
        req.body;
      const defaultLang = configCache.getPlatform()?.defaultLanguage || 'en';
      const language = req.headers['accept-language']?.split(',')[0] || defaultLang;
      // The agent that answered, for its activity; only from a run the caller may rate.
      let agentId = null;
      if (!messageId || !rating || !appId || !chatId) {
        const errorMessage = await getLocalizedError('missingFeedbackFields', {}, language);
        throw new ServiceError('BAD_REQUEST', errorMessage);
      }

      // Feedback is a human event on the run that produced the message — only
      // on a run the caller owns (the `feedback` intent of /api/runs/:runId/*:
      // an admin reading somebody else's chat writes nothing into its run) and
      // only when that run belongs to this chat. Anything else is ignored;
      // the feedback itself is still stored below.
      let ratedRunId = null;
      if (runId && isValidRunId(runId)) {
        try {
          const access = await authorizeRun(runId, req.user, { intent: 'feedback' });
          const runChatId = access.meta?.refs?.chatId;
          if (access.ok && access.meta?.kind === 'chat' && runChatId === chatId) {
            agentId = runAgentIdOf(access.meta.refs);
            // Apart from the entry in the ledger: neither depends on the other.
            try {
              // Not stored with the rating when the message is one of another run.
              // The page may name an answer by its stored id, by the id of its
              // question or by one only the page knows, so an unknown id passes.
              const { messages } = (await getChatRepository()?.getMessages(chatId)) || {};
              const ofAnotherRun = (messages || []).some(
                message =>
                  (message.id === messageId || message.clientMessageId === messageId) &&
                  message.runId !== runId
              );
              if (!ofAnotherRun) ratedRunId = runId;
            } catch (error) {
              logger.debug('Feedback stored without its run', {
                component: 'feedbackRoutes',
                runId,
                error: error.message
              });
            }
            // The run may live on another worker: continue its persisted sequence.
            await runLog.appendRecovered(
              runId,
              RUN_LOG_EVENTS.HUMAN_EVENT,
              {
                kind: 'feedback',
                messageId,
                rating,
                ...(feedback ? { message: String(feedback) } : {}),
                by: await resolveActorId(req.user, {
                  mode: access.meta?.identityMode || runLog.identityMode()
                }),
                at: new Date().toISOString()
              },
              { kind: access.meta?.kind || 'chat' }
            );
          } else {
            logger.debug('Feedback human/event skipped: run not accessible for this chat', {
              component: 'feedbackRoutes',
              runId,
              chatId,
              status: access.status || null
            });
          }
        } catch (ledgerErr) {
          logger.debug('Feedback human/event not recorded', {
            component: 'feedbackRoutes',
            runId,
            error: ledgerErr.message
          });
        }
      }

      // The iAssistant conversation this chat belongs to and the iFinder id of
      // the rated answer are server facts — the client never sees them. The
      // durable read, not the cache-only `getState`: with WORKERS>1 in
      // non-sticky mode the conversation may have been created on another
      // worker, and a per-model `baseUrl` override would then route this
      // feedback to the wrong endpoint.
      const conversationState = await conversationStateManager.loadState(chatId, {
        ownerId: req.user?.id ?? null
      });
      const conversationId = conversationState?.conversationId || null;
      const ifinderMessageId = conversationStateManager.getResponseMessageId(
        conversationState,
        runId
      );

      // An iAssistant answer is also routed to iFinder
      let ifinderFeedbackSent = false;
      if (conversationId && ifinderMessageId) {
        try {
          const state = conversationState;
          const serviceConfig = iAssistantService.getConfig();
          const baseUrl = state?.baseUrl || serviceConfig?.baseUrl;

          if (baseUrl && req.user && req.user.id !== 'anonymous') {
            // 0.5–5 to −100…+100; thumbs are ±100 (utils/ifinderFeedbackRating.js)
            const ifinderRating = toIfinderRating(rating, scale);

            // Send feedback to iFinder API
            await conversationApiService.sendFeedback(conversationId, ifinderMessageId, {
              user: req.user,
              baseUrl,
              rating: ifinderRating,
              comment: feedback || undefined
            });

            ifinderFeedbackSent = true;
            logger.info('Feedback sent to iFinder API', {
              component: 'feedbackRoutes',
              conversationId,
              messageId: ifinderMessageId,
              rating: ifinderRating
            });
          }
        } catch (ifinderError) {
          // Log error but continue with local storage
          logger.error('Failed to send feedback to iFinder API', {
            component: 'feedbackRoutes',
            error: ifinderError,
            conversationId,
            messageId: ifinderMessageId
          });
        }
      }

      const userSessionId = req.headers['x-session-id'];
      await logInteraction('feedback', {
        messageId,
        appId,
        modelId,
        sessionId: chatId,
        userSessionId,
        user: req.user,
        responseType: 'feedback',
        feedback: {
          messageId,
          rating,
          comment: feedback || '',
          contentSnippet: messageContent ? messageContent.substring(0, 300) : '',
          ifinderFeedbackSent
        }
      });
      storeFeedback({
        messageId,
        appId,
        chatId,
        modelId,
        rating,
        comment: feedback || '',
        contentSnippet: messageContent ? messageContent.substring(0, 300) : '',
        conversationId,
        ifinderMessageId,
        baseUrl: conversationState?.baseUrl || iAssistantService.getConfig()?.baseUrl,
        scale: scale || null,
        runId: ratedRunId
      });
      await recordFeedbackUsage({
        user: req.user,
        appId,
        modelId,
        conversationId: chatId,
        messageId,
        agentId,
        rating
      });
      logger.info('Feedback received', {
        component: 'feedbackRoutes',
        messageId,
        chatId,
        rating,
        ifinderFeedbackSent
      });
      return res.status(204).end();
    }
  );
}
