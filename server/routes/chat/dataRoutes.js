// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import configCache from '../../configCache.js';
import { authRequired } from '../../middleware/authRequired.js';
import { getAppVersion } from '../../utils/versionHelper.js';
import { buildServerPath } from '../../utils/basePath.js';
import { responseEtag } from '../../utils/etag.js';
import { isValidLanguageCode } from '../../utils/pathSecurity.js';
import { resolveFeatures } from '../../featureRegistry.js';
import { resolveLook } from '../../../shared/looks.js';
import { resolveVoiceModeSettings } from '../../../shared/voiceMode.js';
import {
  chatRetentionSettings,
  isChatHistoryConfigured,
  isChatStorageAvailable,
  isOwnChatExportAllowed
} from '../../services/chat/chatPersistence.js';
import { chatSharingClientConfig } from '../../services/chat/chatSharing.js';
import { scheduledTasksClientConfig } from '../../services/scheduler/tasks/taskPolicy.js';
import { userPromptsClientConfig } from '../../services/prompts/userPromptSettings.js';
import { getUserPromptRepository } from '../../services/prompts/UserPromptRepository.js';
import registerPromptRoutes from '../promptRoutes.js';
import registerProjectRoutes from '../projectRoutes.js';
import { getUserSkillRepository } from '../../services/skills/UserSkillRepository.js';
import { userSkillsClientConfig } from '../../services/skills/userSkillSettings.js';
import { hasSyncedRegistry } from '../../services/skills/marketplaceSkills.js';
import { projectsClientConfig } from '../../services/projects/projectSettings.js';
import { getProjectRepository } from '../../services/projects/ProjectRepository.js';
import { uploadsClientConfig } from '../../services/chatFiles/chatFilePolicy.js';
import { getChatFileRepository } from '../../services/chatFiles/ChatFileRepository.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { hostThemeClientConfig } from '../../utils/embedAuth.js';
import logger from '../../utils/logger.js';
import { getSettings as getAcknowledgementSettings } from '../../services/aiAcknowledgement/aiAcknowledgementService.js';
import { isEuAiActEnabled } from '../../services/euAiAct/conformity.js';
import { isPdfConversionAvailable } from '../../services/pdfConversion/pdfConversion.js';
import { artifactSettings, publicDiagramEditor } from '../../services/artifacts/artifactPolicy.js';
import { appGeneratorSettings } from '../../../shared/appGenerator.js';
import { unverifiedLinkMode } from '../../../shared/sources/answerLinks.js';

/**
 * The default dictation model as the client sees it: its id, and whether it is
 * an enabled transcription model right now.
 *
 * @param {{ modelId?: string }} [dictation] `platform.speech.dictation`
 * @returns {{ modelId: string, available: boolean }}
 */
export function dictationClientConfig(dictation) {
  const modelId = dictation?.modelId || '';
  const { data: models = [] } = configCache.getModels(); // enabled only
  return {
    modelId,
    available: !!modelId && models.some(m => m.id === modelId && m.modelType === 'transcription')
  };
}

/**
 * Client-visible slice of `platform.aiDisclosure`.
 * @param {Object} [aiDisclosure]
 */
export function aiDisclosureClientConfig(aiDisclosure, euAiActEnabled = isEuAiActEnabled()) {
  const notice = aiDisclosure?.firstTurnNotice;
  const text = {};
  for (const [lang, value] of Object.entries(notice?.text || {})) {
    if (typeof value === 'string' && value.trim()) text[lang] = value;
  }
  // The server decides: with the EU AI Act master switch off the notice is off for every app.
  return {
    firstTurnNotice: { enabled: euAiActEnabled && notice?.enabled !== false, text }
  };
}

/**
 * The voice mode platform settings as the client sees them: the non-secret
 * values, clamped to their ranges. The voice style instruction
 * (`systemPrompt`) stays on the server, which is the only one to use it.
 *
 * @param {Object} [voiceMode] `platform.speech.voiceMode`
 * @returns {Object}
 */
export function voiceModeClientConfig(voiceMode) {
  const resolved = resolveVoiceModeSettings({ platform: { speech: { voiceMode } } });
  return {
    enabled: resolved.platformEnabled,
    appDefault: voiceMode?.appDefault === true,
    // As configured: empty follows `speech.tts.defaultModelId`, which the
    // client reads next to it.
    ttsModelId: typeof voiceMode?.ttsModelId === 'string' ? voiceMode.ttsModelId.trim() : '',
    listeningStyle: resolved.listeningStyle,
    bargeIn: resolved.bargeIn,
    endOfTurnSilenceMs: resolved.endOfTurnSilenceMs,
    thinkingLevel: resolved.thinkingLevel,
    maxSessionMinutes: resolved.maxSessionMinutes
  };
}

/**
 * @swagger
 * components:
 *   schemas:
 *     Style:
 *       type: object
 *       description: UI styling configuration
 *       properties:
 *         id:
 *           type: string
 *           example: "default"
 *         name:
 *           type: string
 *           example: "Default Theme"
 *         colors:
 *           type: object
 *           description: Color palette definitions
 *         fonts:
 *           type: object
 *           description: Font configurations
 *         layout:
 *           type: object
 *           description: Layout settings
 *
 *     Prompt:
 *       type: object
 *       description: Prompt template configuration
 *       properties:
 *         id:
 *           type: string
 *           example: "analysis"
 *         name:
 *           type: object
 *           description: Localized prompt names
 *           example: { "en": "Analysis Helper", "de": "Analyse-Helfer" }
 *         description:
 *           type: object
 *           description: Localized prompt descriptions
 *         template:
 *           type: string
 *           description: Prompt template content
 *         variables:
 *           type: array
 *           description: Available template variables
 *           items:
 *             type: object
 *         category:
 *           type: string
 *           example: "productivity"
 *         enabled:
 *           type: boolean
 *           example: true
 *
 *     LocalizedTranslations:
 *       type: object
 *       description: Localized text translations for UI
 *       additionalProperties:
 *         type: string
 *       example:
 *         "common.save": "Save"
 *         "common.cancel": "Cancel"
 *         "app.title": "iHub Apps"
 *
 *     UIConfiguration:
 *       type: object
 *       description: UI customization configuration
 *       properties:
 *         branding:
 *           type: object
 *           description: Brand customization settings
 *         theme:
 *           type: object
 *           description: Theme configuration
 *         layout:
 *           type: object
 *           description: Layout preferences
 *         features:
 *           type: object
 *           description: Feature flags for UI components
 *
 *     PlatformConfiguration:
 *       type: object
 *       description: Platform configuration and settings
 *       properties:
 *         version:
 *           type: string
 *           description: Application version
 *           example: "1.2.3"
 *         computedRefreshSalt:
 *           type: string
 *           description: Cache busting salt
 *           example: "1.2.3.42"
 *         defaultLanguage:
 *           type: string
 *           description: Default language code
 *           example: "en"
 *         auth:
 *           type: object
 *           description: Authentication configuration
 *           properties:
 *             mode:
 *               type: string
 *               enum: ["proxy", "local", "oidc", "anonymous"]
 *         anonymousAuth:
 *           type: object
 *           description: Anonymous access configuration
 *           properties:
 *             enabled:
 *               type: boolean
 *             defaultGroups:
 *               type: array
 *               items:
 *                 type: string
 *         localAuth:
 *           type: object
 *           description: Local authentication settings (sensitive fields excluded)
 *           properties:
 *             enabled:
 *               type: boolean
 *             sessionTimeoutMinutes:
 *               type: number
 *             showDemoAccounts:
 *               type: boolean
 *         oidcAuth:
 *           type: object
 *           description: OIDC authentication configuration (sensitive fields excluded)
 *           properties:
 *             enabled:
 *               type: boolean
 *             providers:
 *               type: array
 *               items:
 *                 type: object
 *         proxyAuth:
 *           type: object
 *           description: Proxy authentication settings
 *           properties:
 *             enabled:
 *               type: boolean
 *         admin:
 *           type: object
 *           description: Admin configuration (sensitive fields excluded)
 *           properties:
 *             pages:
 *               type: object
 *         appGenerator:
 *           type: object
 *           description: |
 *             App drafts with AI. Present only when an administrator chose the
 *             model that prepares a draft; absent means the automatic choice.
 *           properties:
 *             modelId:
 *               type: string
 *               description: The configured draft model; used for callers who may use it
 *
 *     DataError:
 *       type: object
 *       properties:
 *         error:
 *           type: string
 *           description: Error message
 *         requestId:
 *           type: string
 *           description: Unique request identifier for debugging
 *           example: "1640995200000-abc123def"
 */

export default function registerDataRoutes(app) {
  /**
   * @swagger
   * /api/styles:
   *   get:
   *     summary: Get UI styling configuration
   *     description: |
   *       Retrieves the available UI styles and themes for the application.
   *       Styles define color palettes, fonts, and layout configurations that customize the user interface.
   *     tags:
   *       - Configuration
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *       - anonymousAuth: []
   *     responses:
   *       200:
   *         description: UI styles successfully retrieved
   *         content:
   *           application/json:
   *             schema:
   *               type: array
   *               items:
   *                 $ref: '#/components/schemas/Style'
   *             example:
   *               - id: "default"
   *                 name: "Default Theme"
   *                 colors:
   *                   primary: "#3B82F6"
   *                   secondary: "#6B7280"
   *                   background: "#FFFFFF"
   *                 fonts:
   *                   body: "Inter, sans-serif"
   *                   heading: "Inter, sans-serif"
   *                 layout:
   *                   maxWidth: "1200px"
   *                   sidebar: "250px"
   *               - id: "dark"
   *                 name: "Dark Theme"
   *                 colors:
   *                   primary: "#60A5FA"
   *                   secondary: "#9CA3AF"
   *                   background: "#111827"
   *       401:
   *         description: Authentication required
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/DataError'
   *             example:
   *               error: "Authentication required"
   *       500:
   *         description: Internal server error
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/DataError'
   *             examples:
   *               configError:
   *                 summary: Configuration loading error
   *                 value:
   *                   error: "Failed to load styles configuration"
   *               serverError:
   *                 summary: General server error
   *                 value:
   *                   error: "Internal server error"
   */
  app.get(buildServerPath('/api/styles'), authRequired, async (req, res) => {
    // Try to get styles from cache first
    let { data: styles = [] } = configCache.getStyles();

    if (!styles) {
      throw new ServiceError('INTERNAL_ERROR', 'Failed to load styles configuration');
    }
    res.json(styles);
  });

  // The prompt library — global and user prompts behind one /api/prompts
  // (#2519). Registered here, where GET /api/prompts always lived.
  registerPromptRoutes(app);
  registerProjectRoutes(app);

  /**
   * @swagger
   * /api/translations/{lang}:
   *   get:
   *     summary: Get localized translations for UI
   *     description: |
   *       Retrieves localized text translations for the specified language.
   *
   *       **Language Fallback Logic:**
   *       1. Validates language parameter (alphanumeric, 1-10 chars)
   *       2. If full locale (e.g., 'en-US') not supported, falls back to base language ('en')
   *       3. If language not supported, falls back to default platform language
   *       4. If requested language fails to load, attempts fallback to default language
   *       5. Comprehensive error handling with request ID for debugging
   *
   *       **Security Features:**
   *       - Language parameter validation prevents injection attacks
   *       - Suspicious parameters logged for security monitoring
   *       - Request ID tracking for debugging and audit trails
   *     tags:
   *       - Configuration
   *       - Localization
   *     parameters:
   *       - in: path
   *         name: lang
   *         required: true
   *         description: |
   *           Language code (ISO 639-1 format, optionally with region).
   *           Examples: 'en', 'de', 'en-US', 'de-DE'
   *         schema:
   *           type: string
   *           pattern: '^[a-zA-Z0-9-]{1,10}$'
   *           example: "en"
   *     responses:
   *       200:
   *         description: Translations successfully retrieved
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/LocalizedTranslations'
   *             examples:
   *               english:
   *                 summary: English translations
   *                 value:
   *                   "common.save": "Save"
   *                   "common.cancel": "Cancel"
   *                   "common.delete": "Delete"
   *                   "app.title": "iHub Apps"
   *                   "nav.home": "Home"
   *                   "nav.apps": "Applications"
   *                   "auth.login": "Login"
   *                   "auth.logout": "Logout"
   *               german:
   *                 summary: German translations
   *                 value:
   *                   "common.save": "Speichern"
   *                   "common.cancel": "Abbrechen"
   *                   "common.delete": "Löschen"
   *                   "app.title": "iHub Apps"
   *                   "nav.home": "Startseite"
   *                   "nav.apps": "Anwendungen"
   *                   "auth.login": "Anmelden"
   *                   "auth.logout": "Abmelden"
   *               fallback:
   *                 summary: Fallback to default language when requested language unavailable
   *                 value:
   *                   "common.save": "Save"
   *                   "common.cancel": "Cancel"
   *                   "app.title": "iHub Apps"
   *       500:
   *         description: Internal server error or translation loading failure
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/DataError'
   *             examples:
   *               loadError:
   *                 summary: Failed to load translations
   *                 value:
   *                   error: "Failed to load translations for language: de"
   *                   requestId: "1640995200000-abc123def"
   *               serverError:
   *                 summary: General server error with fallback attempt
   *                 value:
   *                   error: "Internal server error"
   *                   requestId: "1640995200000-xyz789abc"
   */
  app.get(buildServerPath('/api/translations/:lang'), async (req, res) => {
    const originalLang = req.params.lang;
    // No id of its own on the log lines: the logger adds the request's
    // `requestId` (the `X-Request-Id` a user quotes) to every line.

    try {
      logger.debug('Translation request', {
        component: 'DataRoutes',
        language: originalLang
      });

      const defaultLang = configCache.getPlatform()?.defaultLanguage || 'en';
      let { lang } = req.params;

      // Validate language parameter using centralized validation
      if (!isValidLanguageCode(lang)) {
        logger.warn('Suspicious language parameter received', {
          component: 'DataRoutes',
          lang
        });
        lang = defaultLang;
      }

      // Language normalization and fallback logic
      const supportedLanguages = configCache.getSupportedLanguages();
      const baseLanguage = lang.split('-')[0].toLowerCase();

      if (!supportedLanguages.includes(lang) && supportedLanguages.includes(baseLanguage)) {
        logger.info('Language not directly supported, falling back to base language', {
          component: 'DataRoutes',
          requestedLang: lang,
          fallbackLang: baseLanguage
        });
        lang = baseLanguage;
      }

      if (!supportedLanguages.includes(lang)) {
        logger.info('Language not supported, falling back to default language', {
          component: 'DataRoutes',
          requestedLang: lang,
          defaultLang
        });
        lang = defaultLang;
      }

      // Try to get translations from cache first. The cache holds
      // { data, etag } entries; the response is the translations themselves.
      let translations = configCache.getLocalizations(lang)?.data;

      if (!translations) {
        logger.warn('Translations not in cache, attempting to load', {
          component: 'DataRoutes',
          lang
        });

        // Try to load and cache the locale
        try {
          await configCache.loadAndCacheLocale(lang);
          translations = configCache.getLocalizations(lang)?.data;
        } catch (loadError) {
          logger.error('Failed to load locale', {
            component: 'DataRoutes',
            lang,
            error: loadError.message,
            stack: loadError.stack
          });
        }
      }

      if (!translations) {
        logger.error('Failed to load translations for language', {
          component: 'DataRoutes',
          lang
        });

        if (lang !== defaultLang) {
          logger.info('Attempting fallback to default language', {
            component: 'DataRoutes',
            defaultLang
          });
          // Try to get default translations from cache first
          let enTranslations = configCache.getLocalizations(defaultLang)?.data;

          if (!enTranslations) {
            // Try to load default language if not in cache
            try {
              await configCache.loadAndCacheLocale(defaultLang);
              enTranslations = configCache.getLocalizations(defaultLang)?.data;
            } catch (fallbackLoadError) {
              logger.error('Failed to load fallback locale', {
                component: 'DataRoutes',
                defaultLang,
                error: fallbackLoadError.message,
                stack: fallbackLoadError.stack
              });
            }
          }

          if (enTranslations) {
            logger.info('Returning fallback translations', {
              component: 'DataRoutes',
              defaultLang
            });
            return res.json(enTranslations);
          }
        }

        throw new ServiceError(
          'INTERNAL_ERROR',
          `Failed to load translations for language: ${lang}`
        );
      }

      logger.debug('Successfully returning translations', {
        component: 'DataRoutes',
        lang
      });
      res.json(translations);
    } catch (error) {
      logger.error('Error fetching translations', {
        component: 'DataRoutes',
        language: originalLang,
        error: error.message,
        stack: error.stack
      });

      try {
        // Try to get default translations from cache first as fallback
        const defaultLang = configCache.getPlatform()?.defaultLanguage || 'en';
        let enTranslations = configCache.getLocalizations(defaultLang)?.data;

        if (!enTranslations) {
          // Try to load default language if not in cache
          try {
            await configCache.loadAndCacheLocale(defaultLang);
            enTranslations = configCache.getLocalizations(defaultLang)?.data;
          } catch (fallbackLoadError) {
            logger.error('Failed to load fallback locale', {
              component: 'DataRoutes',
              error: fallbackLoadError.message,
              stack: fallbackLoadError.stack
            });
          }
        }

        if (enTranslations) {
          logger.info('Returning emergency fallback translations', {
            component: 'DataRoutes'
          });
          return res.json(enTranslations);
        }
      } catch (fallbackError) {
        logger.error('Failed to load fallback translations', {
          component: 'DataRoutes',
          error: fallbackError.message,
          stack: fallbackError.stack
        });
      }

      throw error;
    }
  });

  /**
   * @swagger
   * /api/configs/ui:
   *   get:
   *     summary: Get UI configuration settings
   *     description: |
   *       Retrieves the UI configuration including branding, theme, layout preferences,
   *       and feature flags that control the appearance and behavior of the user interface.
   *
   *       The response adds `look` (`intrafind` or `classic`): the look every client
   *       surface shows, resolved from `theme.look`. A missing look means `intrafind`.
   *
   *       **ETag Support:**
   *       - Response includes ETag header for efficient caching
   *       - Clients can use conditional requests to minimize bandwidth
   *     tags:
   *       - Configuration
   *       - UI
   *     responses:
   *       200:
   *         description: UI configuration successfully retrieved
   *         headers:
   *           ETag:
   *             description: Cache validation header for UI configuration
   *             schema:
   *               type: string
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/UIConfiguration'
   *             example:
   *               branding:
   *                 appName: "iHub Apps"
   *                 logo: "/assets/logo.png"
   *                 favicon: "/assets/favicon.ico"
   *                 primaryColor: "#3B82F6"
   *               theme:
   *                 defaultTheme: "light"
   *                 allowThemeToggle: true
   *                 availableThemes: ["light", "dark", "auto"]
   *               layout:
   *                 sidebar:
   *                   collapsible: true
   *                   defaultCollapsed: false
   *                 header:
   *                   showBreadcrumbs: true
   *                   showUserMenu: true
   *                 footer:
   *                   show: true
   *                   text: "Powered by iHub Apps"
   *               features:
   *                 enableDarkMode: true
   *                 enableNotifications: true
   *                 showWelcomeMessage: true
   *                 enableAdvancedSearch: false
   *       500:
   *         description: Internal server error
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/DataError'
   *             examples:
   *               configError:
   *                 summary: Configuration loading error
   *                 value:
   *                   error: "Failed to load UI configuration"
   *               serverError:
   *                 summary: General server error
   *                 value:
   *                   error: "Internal server error"
   */
  app.get(buildServerPath('/api/configs/ui'), async (req, res) => {
    // Try to get UI config from cache first
    let { data: uiConfig = {}, etag: uiConfigEtag } = configCache.getUI();

    if (!uiConfig) {
      throw new ServiceError('INTERNAL_ERROR', `Failed to load UI configuration`);
    }

    // Get platform config for additional UI-related fields
    const platform = configCache.getPlatform() || {};

    // Get app version using the helper
    const appVersion = getAppVersion();

    // Compute refresh salt combining version and admin-triggered value
    const refreshSalt = platform.refreshSalt || {
      salt: 0,
      lastUpdated: new Date().toISOString()
    };
    const computedSalt = `${appVersion}.${refreshSalt.salt}`;

    // Sanitize admin config - include only pages and encrypted status
    const sanitizedAdmin = platform.admin
      ? {
          pages: platform.admin.pages,
          encrypted: platform.admin.encrypted
        }
      : {};

    // Enhance UI config with additional platform fields needed by frontend
    // The look every client surface shows: IntraFind or Classic, from
    // `theme.look` (shared/looks.js). Resolved here so the Outlook add-in, the
    // extension and Nextcloud resolve it the same way.
    const look = resolveLook(uiConfig.theme);

    const enhancedUiConfig = {
      ...uiConfig,
      version: appVersion,
      computedRefreshSalt: computedSalt,
      defaultLanguage: platform.defaultLanguage,
      admin: sanitizedAdmin,
      look
    };

    // The look follows ui.json alone, so the ui.json ETag covers it.
    res.setHeader('ETag', responseEtag(uiConfigEtag));
    res.json(enhancedUiConfig);
  });

  /**
   * @swagger
   * /api/configs/mimetypes:
   *   get:
   *     summary: Get mimetypes configuration
   *     description: |
   *       Retrieves MIME type mappings and display names for file uploads.
   *       This endpoint provides configuration for supported file formats, extensions, and display names.
   *     tags:
   *       - Configuration
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *       - anonymousAuth: []
   *     responses:
   *       200:
   *         description: Mimetypes configuration retrieved successfully
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 supportedTextFormats:
   *                   type: array
   *                   items:
   *                     type: string
   *                   description: Array of supported MIME types for text/document uploads
   *                 mimeToExtension:
   *                   type: object
   *                   additionalProperties:
   *                     type: string
   *                   description: Mapping from MIME type to file extension(s)
   *                 typeDisplayNames:
   *                   type: object
   *                   additionalProperties:
   *                     type: string
   *                   description: Mapping from MIME type to display name
   *       500:
   *         description: Internal server error
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/DataError'
   */
  app.get(buildServerPath('/api/configs/mimetypes'), async (req, res) => {
    const { data: mimetypesConfig = {}, etag: mimetypesEtag } = configCache.getMimetypes();

    if (!mimetypesConfig) {
      throw new ServiceError('INTERNAL_ERROR', 'Failed to load mimetypes configuration');
    }

    res.setHeader('ETag', responseEtag(mimetypesEtag));
    res.json(mimetypesConfig);
  });

  /**
   * @swagger
   * /api/configs/platform:
   *   get:
   *     summary: Get public platform configuration
   *     description: |
   *       Retrieves public platform configuration without sensitive data.
   *       This endpoint provides general platform settings like features, rate limits, and telemetry.
   *       Authentication-related configuration is available via /api/auth/status endpoint.
   *       This endpoint is publicly accessible for frontend configuration needs.
   *     tags:
   *       - Configuration
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *       - anonymousAuth: []
   *     responses:
   *       200:
   *         description: Public platform configuration retrieved successfully
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/PlatformConfiguration'
   *             example:
   *               defaultLanguage: "en"
   *               features:
   *                 usageTracking: true
   *               requestBodyLimitMB: 50
   *               requestConcurrency: 5
   *       500:
   *         description: Internal server error
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/DataError'
   *             example:
   *               error: "Failed to load platform configuration"
   */
  app.get(buildServerPath('/api/configs/platform'), async (req, res) => {
    // Get platform config from cache
    const platform = configCache.getPlatform();

    if (!platform) {
      throw new ServiceError('INTERNAL_ERROR', 'Failed to load platform configuration');
    }

    // Sanitize platform config - remove all sensitive fields and auth-related data
    // Note: Auth configuration is available via /api/auth/status endpoint
    const sanitizedConfig = {
      defaultLanguage: platform.defaultLanguage,
      features: resolveFeatures(configCache.getFeatures()),
      requestBodyLimitMB: platform.requestBodyLimitMB,
      requestConcurrency: platform.requestConcurrency,
      pdfExport: platform.pdfExport,
      // What the chat does with a link in an answer that no source backs.
      answers: { unverifiedLinks: unverifiedLinkMode(platform.answers?.unverifiedLinks) },
      globalPromptVariables: platform.globalPromptVariables,
      telemetry: platform.telemetry
        ? {
            enabled: platform.telemetry.enabled,
            metrics: platform.telemetry.metrics,
            traces: platform.telemetry.traces,
            logs: platform.telemetry.logs
          }
        : undefined,
      // Chat history. Every chat is stored; `persistence` says whether
      // chats are also *kept* — listed, reopened, shared — or every one is
      // temporary. The feature flag alone does not tell the client — the
      // platform switch and a storage provider that came up have to agree —
      // so the answer is resolved server-side. Always sent as an object (the
      // undefined-stripping below would otherwise hide it), but the client
      // must still treat an absent block as "no persistence" to stay
      // compatible with an older server.
      //
      // One field, because there is only one answer. `chats.enabled` was
      // also sent and added nothing: `isChatHistoryConfigured` already
      // returns false whenever the platform switch is off, so
      // `enabled: true, persistence: false` is the *ordinary* state — the
      // flag off, or storage down — and a client that reached for the
      // obvious-looking name would enable the UI in exactly the cases where
      // nothing gets stored. Nothing read it.
      chats: {
        persistence: isChatHistoryConfigured(configCache.getFeatures(), platform),
        // How long a temporary chat outlives its last activity, for the
        // composer's "deleted after …" note.
        temporaryRetentionHours: chatRetentionSettings(platform).temporaryRetentionHours,
        // Sharing rides on persistence: whether links can be made at all,
        // which audiences an owner may pick and the caps the form has to
        // respect. The server enforces the same caps on create.
        sharing: chatSharingClientConfig(configCache.getFeatures(), platform),
        // Whether people may export the chats of their own (`/api/chat-exports`).
        ownExport: { enabled: isOwnChatExportAllowed(platform) && isChatStorageAvailable() },
        // The web client sends a message through `POST /api/chats/{chatId}/messages`
        // when this says so, and through the app chat POST otherwise (an older
        // server, or the kill switch `platform.runs.chatOnRunService: false`, which
        // lands on the v5.7.2 path, transport included). The rule of
        // `chatOnRunService` in services/run/RunService.js, read here without
        // importing the run service into the config route.
        messagesRoute: platform?.runs?.chatOnRunService !== false
      },
      // Scheduled tasks: on only when the flag, durable chats and the
      // platform switch agree. Whether this user may create tasks is their
      // `permissions.scheduledTasks` on /api/auth/status.
      scheduledTasks: scheduledTasksClientConfig(configCache.getFeatures(), platform),
      // User prompts in the prompt library: whether users may keep their
      // own (which needs the storage provider as well as the switches) and
      // the audiences they may share with. The server enforces the same.
      userPrompts: userPromptsClientConfig(configCache.getFeatures(), platform, {
        storageAvailable: getUserPromptRepository().isAvailable()
      }),
      // User skills: whether users may keep and share skills of their own
      // (the `skills` feature, `platform.userSkills` and the storage
      // provider) and the limits the editor shows. The server enforces them.
      // `marketplace` says whether the library offers skills from the
      // marketplace: switched on, and an enabled registry has a catalog.
      userSkills: userSkillsClientConfig(configCache.getFeatures(), platform, {
        storageAvailable: getUserSkillRepository().isAvailable(),
        marketplaceReady: hasSyncedRegistry(configCache.getRegistries().data)
      }),
      // Projects (#1036): whether admin projects and user projects are on
      // (flags plus the storage provider) and the limits the dialogs show.
      // Whether this user may create or share one is on /api/projects/_config.
      projects: projectsClientConfig(configCache.getFeatures(), platform, {
        storageAvailable: getProjectRepository().isAvailable()
      }),
      // HTML artifacts: the CDN hosts their sandboxed preview may load
      // scripts and stylesheets from. The browser needs the names to build
      // the preview's CSP, so they are sent as configured. `libraryKit`
      // says whether the browser inlines the kit's libraries
      // (shared/artifactLibraries.js) into a preview and a download.
      artifacts: {
        // Whether a chat keeps files at all: an MCP App view is offered
        // `ui/download-file` only then.
        enabled: artifactSettings(platform).enabled,
        scriptHosts: artifactSettings(platform).scriptHosts,
        libraryKit: { enabled: artifactSettings(platform).libraryKit.enabled },
        // Edit in draw.io: the editor a `.drawio` file in a chat opens in.
        // The address only while it is on: an address the policy refused
        // (one with credentials, say) is not sent to every visitor.
        diagramEditor: publicDiagramEditor(artifactSettings(platform).diagramEditor)
      },
      // Whether Word files and presentations can be shown as PDF (`?format=pdf`).
      pdfPreview: { enabled: isPdfConversionAvailable() },
      uploads: uploadsClientConfig(platform, {
        storageAvailable: getChatFileRepository().isAvailable()
      }),
      rateLimit: platform.rateLimit,
      swagger: platform.swagger
        ? {
            enabled: platform.swagger.enabled,
            requireAuth: platform.swagger.requireAuth
          }
        : undefined,
      ssl: platform.ssl
        ? {
            ignoreInvalidCertificates: platform.ssl.ignoreInvalidCertificates
          }
        : undefined,
      cors: platform.cors
        ? {
            methods: platform.cors.methods,
            credentials: platform.cors.credentials
            // Note: origin is intentionally excluded as it may contain internal URLs
          }
        : undefined,
      // Speech-to-text: expose only non-secret fields the client needs.
      // Transcription endpoints stay on their models, server-side (the
      // browser connects to iHub, never to them). dictation.available says
      // whether the default dictation model is an enabled transcription
      // model, so apps that follow the default fall back to the browser
      // instead of failing on a disabled one. Azure host is
      // not a secret and lets the client fall back to a platform default.
      // keyConfigured tells the client whether to fetch a token at all: without
      // a key (on-prem container, air-gapped) it connects to the host directly.
      // defaultService is the platform-wide dictation default apps fall back
      // to when they pick none of their own.
      // tts says whether read aloud is on and with which model; whether this
      // user may use that model is the client's /api/models?type=tts list.
      // voiceMode is the platform side of the spoken conversation with an app
      // (shared/voiceMode.js resolves it against the app's own settings).
      // First-turn AI notice (Art. 50(1)): non-secret, resolved on the client by
      // shared/aiDisclosure.js against the app's own override.
      aiDisclosure: aiDisclosureClientConfig(platform.aiDisclosure),
      // The EU AI Act master switch: the state only, never who or why (admins read
      // the record from /api/admin/eu-ai-act/conformity). Integrators use it to
      // tell "metadata absent because the features are off" from an error.
      euAiAct: { enabled: isEuAiActEnabled() },
      // AI-use acknowledgement (#3326): the switches only; the notice is per user.
      aiAcknowledgement: {
        // Effective value: the admin's setting and the EU AI Act master switch.
        enabled: getAcknowledgementSettings(platform).enabled,
        enforce: platform.aiAcknowledgement?.enforce !== false
      },
      // The host theme bridge (iHub inside iFinder takes iFinder's colours): whether to follow a
      // host's colours, the origins a host may send them from, and extra font names. Not secret:
      // the origins are in the `frame-ancestors` policy of every app page too. Empty origins mean
      // no list is in force; the browser then accepts only iHub's own origin.
      hostTheme: hostThemeClientConfig(platform),
      // App drafts with AI: the model an administrator chose, so the create
      // page names the model a description is sent to. Only the ID; the
      // caller's /api/models list says whether they may use it (if not, the
      // server falls back to the automatic choice, as the page does).
      // Absent when unset, which means the automatic choice.
      appGenerator: appGeneratorSettings(platform).modelId
        ? { modelId: appGeneratorSettings(platform).modelId }
        : undefined,
      speech: platform.speech
        ? {
            defaultService: platform.speech.defaultService,
            tts: platform.speech.tts
              ? {
                  enabled: platform.speech.tts.enabled === true,
                  defaultModelId: platform.speech.tts.defaultModelId || ''
                }
              : undefined,
            voiceMode: platform.speech.voiceMode
              ? voiceModeClientConfig(platform.speech.voiceMode)
              : undefined,
            dictation: dictationClientConfig(platform.speech.dictation),
            azure: platform.speech.azure
              ? {
                  enabled: platform.speech.azure.enabled,
                  host: platform.speech.azure.host,
                  region: platform.speech.azure.region,
                  keyConfigured: !!platform.speech.azure.subscriptionKey
                }
              : undefined
          }
        : undefined
    };

    // Remove undefined fields for cleaner response
    const cleanedConfig = Object.fromEntries(
      Object.entries(sanitizedConfig).filter(([, value]) => value !== undefined)
    );

    res.json(cleanedConfig);
  });
}
