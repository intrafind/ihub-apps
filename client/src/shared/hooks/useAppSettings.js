// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useRef } from 'react';
import { saveAppSettings, loadAppSettings } from '../../utils/appSettings';
import { fetchModels, fetchStyles } from '../../api';
import { filterModelsForApp, pickInitialModelForApp } from '../../utils/modelFiltering';
import { useUIConfig } from '../contexts/UIConfigContext';
import { appDefaultToolRefs } from '../utils/boundIntegrationRefs';
import useIntegrationDefaults from '../../features/integrations/picker/useIntegrationDefaults';

/**
 * Custom hook for managing app settings across chat and canvas modes
 * Provides shared state management for model, style, output format, etc.
 *
 * Three layers, applied in this order, each overriding the last:
 *
 * 1. the app's own defaults — for the integrations (`enabledTools`, web
 *    search, scopes) the user's default for the app, which the server keeps
 *    (`GET /api/integrations/preferences`, #2923) so it follows the user to
 *    another browser;
 * 2. what this browser last used for the app (`sessionStorage`): model,
 *    style, output format and the other answering settings, but no longer the
 *    integrations — those are the chat's own, and a change in one chat must
 *    not reach the next one;
 * 3. `chatSettings` — what the chat being opened was last answered with.
 *
 * The third layer only exists for a stored chat. Reopening one used to come
 * back with the app's defaults, so a chat the user had turned websearch on for
 * silently answered the next question without it. Applying it last, inside the
 * same effect as the other two, is what keeps it applied: the effect re-runs
 * whenever the app or the model list settles, and anything applied outside it
 * would be overwritten the next time it did.
 *
 * All three layers are applied **once per chat**, not on every re-run of the
 * effect. The chat's snapshot is frozen at the moment the chat was hydrated, so
 * a re-run re-applies a stale value on top of whatever the user has since
 * chosen: switch the interface language mid-chat and the app is refetched, the
 * effect re-runs on the new object, and the websearch toggle the user just
 * turned off comes back on because the chat document still says it was on. The
 * signature below is what stops that — a different app, leaving a chat that had
 * stored settings, and those settings arriving are what re-initialize, and
 * nothing else does.
 *
 * @param {string} appId - App id.
 * @param {Object} app - App configuration.
 * @param {Object} [options]
 * @param {Object|null} [options.chatSettings] - Settings stored on the chat being
 *   opened, or null for a new or non-persisted chat.
 * @param {boolean} [options.withTranscription=false] - Offer transcription models
 *   in the model list too (the chat, where one answers an audio file with its
 *   transcript).
 * @param {boolean} [options.isolated=false] - Skip layer 2 and the user's
 *   integration default, and leave the page alone: nothing this browser or the
 *   server saved for the app is read or written, and the header color is not
 *   changed. The admin app editor's test panel uses it so a test starts from
 *   the app's own defaults, as a new user would see it.
 */
/** Whether a value is a stored scope map (`{ [integrationId]: scopeId }`). */
function isScopeMap(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function useAppSettings(
  appId,
  app,
  { chatSettings = null, isolated = false, withTranscription = false } = {}
) {
  const { setHeaderColor } = useUIConfig();

  // Configuration states
  const [selectedModel, setSelectedModel] = useState(null);
  const [selectedStyle, setSelectedStyle] = useState('normal');
  const [selectedOutputFormat, setSelectedOutputFormat] = useState('markdown');
  const [sendChatHistory, setSendChatHistory] = useState(true);
  const [ephemeral, setEphemeral] = useState(false);
  const [thinkingEnabled, setThinkingEnabled] = useState(null);
  const [thinkingLevel, setThinkingLevel] = useState(null);
  const [thinkingThoughts, setThinkingThoughts] = useState(null);
  const [enabledTools, setEnabledTools] = useState([]);
  const [websearchEnabled, setWebsearchEnabled] = useState(false);
  // Off: the person wants no sub-agents in this chat. On leaves it to the model.
  const [subAgentsEnabled, setSubAgentsEnabled] = useState(true);
  // Per-message host-context toggles. The Outlook taskpane and the
  // browser extension declare which toggles to surface via
  // EmbeddedHostAdapter.contextToggles; this is the user-visible state
  // map. Empty object in the main web app — no toggles render there.
  const [hostContextFlags, setHostContextFlags] = useState({});
  const [imageAspectRatio, setImageAspectRatio] = useState('1:1');
  const [imageQuality, setImageQuality] = useState('Medium');
  // The scope picked per integration (#3050), `{ ifinder: 'contracts' }`.
  // Empty means each integration's default; `useIntegrationScopes` checks a
  // value against what the integration still offers.
  const [integrationScopes, setIntegrationScopes] = useState({});
  // The search attached per integration, which its tools search inside
  // (`{ ifinder: { name, query, searchProfile, filters } }`). The chat's own:
  // a new chat starts without one, and the browser does not keep it.
  const [integrationSearches, setIntegrationSearches] = useState({});

  // The user's default for the app's integrations (server-side, #2923).
  const integrationDefaults = useIntegrationDefaults(app?.id ?? appId, {
    enabled: Boolean(app) && !isolated
  });
  const defaultsLoading = integrationDefaults.loading;
  const defaultPreferences = integrationDefaults.preferences;

  // Models and styles data
  const [models, setModels] = useState([]);
  const [styles, setStyles] = useState([]);

  // Loading states
  const [modelsLoading, setModelsLoading] = useState(true);
  const [stylesLoading, setStylesLoading] = useState(true);

  // Load models and styles
  useEffect(() => {
    const loadModelsAndStyles = async () => {
      try {
        setModelsLoading(true);
        setStylesLoading(true);

        const [modelsData, stylesData] = await Promise.all([
          fetchModels({ withTranscription, withRouters: true }),
          fetchStyles()
        ]);

        setModels(modelsData || []);
        setStyles(stylesData || []);
      } catch (error) {
        console.error('Failed to load models and styles:', error);
      } finally {
        setModelsLoading(false);
        setStylesLoading(false);
      }
    };

    void loadModelsAndStyles();
  }, [withTranscription]);

  // The app these settings belong to. `appId` is what was *asked* for, and
  // following a link to another app changes it a render before the fetch that
  // replaces `app` resolves — so for that gap the two disagree, and anything
  // keyed on `appId` alone reads and writes the next app's settings while the
  // values in hand are still the previous app's.
  const settingsAppId = app?.id ?? appId;

  // What the last initialization was for — see the signature note in the hook
  // doc. A ref rather than state: nothing renders from it, and it has to be
  // readable by the very effect run that sets it.
  const initializedForRef = useRef(null);
  // The app whose settings have been applied, readable during render (the ref above is not):
  // `selectedModel` still names the previous app's model for the render in which a new app has
  // loaded and this effect has not run yet. A consumer that depends on the selected model waits
  // until this names its app.
  const [settingsInitializedFor, setSettingsInitializedFor] = useState(null);
  // Whether the settings applied last included the opened chat's own: the turn
  // of a reopened chat has to wait for them (its model, its tools).
  const [chatSettingsApplied, setChatSettingsApplied] = useState(false);

  // Initialize settings from app data when app loads
  useEffect(() => {
    if (!app || modelsLoading || defaultsLoading) return;

    // Set header color. Above the signature check on purpose: it is an
    // idempotent side effect on a context another page may have changed, not
    // part of resolving the user's settings.
    if (app.color && !isolated) {
      setHeaderColor(app.color);
    }

    // Keyed by the loaded app, not the requested one: initializing during the
    // gap described above would resolve the next app's saved settings against
    // the previous app's config, and then mark the app initialized so the real
    // one never applied its own defaults when it arrived.
    const initFor = {
      appId: settingsAppId,
      // The snapshot's *presence*, not its identity. Opening a chat runs this
      // twice — once before its stored settings have arrived, once after — and
      // both runs have to initialize. Re-reading the same chat afterwards (the
      // incognito toggle re-hydrates it) hands back an equal snapshot under a
      // new identity, and re-applying that is exactly the regression above.
      hasChatSettings: Boolean(chatSettings)
    };
    const previous = initializedForRef.current;
    if (
      previous &&
      previous.appId === initFor.appId &&
      previous.hasChatSettings === initFor.hasChatSettings
    ) {
      return;
    }
    initializedForRef.current = initFor;

    // Pick the initial model from the set of models that are actually
    // compatible with the app (allowedModels, tools requirement, settings
    // filter). Without this filter the initial selection could land on a
    // model that's excluded by the app — and since the model selector
    // auto-hides when only one compatible model remains, the user would
    // never see the mismatch but the chat would behave as if the wrong
    // model was selected (e.g. image generation controls and vision
    // uploads disappear because the resolved model doesn't support them).
    const initialModel = pickInitialModelForApp(models, app);

    // Initialize with app defaults
    const initialState = {
      selectedModel: initialModel,
      selectedStyle: app.preferredStyle || 'normal',
      selectedOutputFormat: app.preferredOutputFormat || 'markdown',
      sendChatHistory: true,
      ephemeral: app.ephemeral ?? false,
      thinkingEnabled: app.thinking?.enabled ?? null,
      thinkingLevel: app.thinking?.level ?? null,
      thinkingThoughts: app.thinking?.thoughts ?? null,
      // The user's default for the app when the server answered one, else
      // the app's own: every tool reference on, except the integrations the
      // app only makes available.
      enabledTools: Array.isArray(defaultPreferences?.enabledTools)
        ? defaultPreferences.enabledTools
        : appDefaultToolRefs(app),
      websearchEnabled:
        typeof defaultPreferences?.websearchEnabled === 'boolean'
          ? defaultPreferences.websearchEnabled
          : (app.websearch?.enabledByDefault ?? false),
      imageAspectRatio: app.imageGeneration?.aspectRatio || '1:1',
      imageQuality: app.imageGeneration?.quality || 'Medium',
      integrationScopes: isScopeMap(defaultPreferences?.integrationScopes)
        ? defaultPreferences.integrationScopes
        : {}
    };

    // Set initial states
    setSelectedModel(initialState.selectedModel);
    setSelectedStyle(initialState.selectedStyle);
    setSelectedOutputFormat(initialState.selectedOutputFormat);
    setSendChatHistory(initialState.sendChatHistory);
    setEphemeral(initialState.ephemeral);
    setThinkingEnabled(initialState.thinkingEnabled);
    setThinkingLevel(initialState.thinkingLevel);
    setThinkingThoughts(initialState.thinkingThoughts);
    setEnabledTools(initialState.enabledTools);
    setWebsearchEnabled(initialState.websearchEnabled);
    setSubAgentsEnabled(true);
    setImageAspectRatio(initialState.imageAspectRatio);
    setImageQuality(initialState.imageQuality);
    setIntegrationScopes(initialState.integrationScopes);
    setIntegrationSearches({});

    // Load saved settings and override defaults if available
    const savedSettings = isolated ? null : loadAppSettings(settingsAppId);
    if (savedSettings) {
      // Only restore the saved model if it's still compatible with the
      // current app config — otherwise we'd resurrect a stale selection
      // (e.g. after the admin tightened allowedModels) and bypass the
      // initial-model logic above.
      const compatibleModels = filterModelsForApp(models, app);
      if (
        savedSettings.selectedModel &&
        compatibleModels.some(m => m.id === savedSettings.selectedModel)
      )
        setSelectedModel(savedSettings.selectedModel);
      if (savedSettings.selectedStyle) setSelectedStyle(savedSettings.selectedStyle);
      if (savedSettings.selectedOutputFormat)
        setSelectedOutputFormat(savedSettings.selectedOutputFormat);
      if (savedSettings.sendChatHistory !== undefined)
        setSendChatHistory(savedSettings.sendChatHistory);
      if (savedSettings.ephemeral !== undefined) setEphemeral(savedSettings.ephemeral);
      if (savedSettings.thinkingEnabled !== undefined)
        setThinkingEnabled(savedSettings.thinkingEnabled);
      if (savedSettings.thinkingLevel !== undefined) setThinkingLevel(savedSettings.thinkingLevel);
      if (savedSettings.thinkingThoughts !== undefined)
        setThinkingThoughts(savedSettings.thinkingThoughts);
      if (savedSettings.hostContextFlags && typeof savedSettings.hostContextFlags === 'object')
        setHostContextFlags(savedSettings.hostContextFlags);
      if (savedSettings.imageAspectRatio !== undefined)
        setImageAspectRatio(savedSettings.imageAspectRatio);
      if (savedSettings.imageQuality !== undefined) setImageQuality(savedSettings.imageQuality);
    }

    // The chat's own settings are the last word. Only the keys it actually
    // recorded: a chat that never mentioned a style keeps the app's.
    if (chatSettings && typeof chatSettings === 'object') {
      if (chatSettings.style) setSelectedStyle(chatSettings.style);
      if (chatSettings.outputFormat) setSelectedOutputFormat(chatSettings.outputFormat);
      if (typeof chatSettings.sendChatHistory === 'boolean')
        setSendChatHistory(chatSettings.sendChatHistory);
      if (typeof chatSettings.thinkingEnabled === 'boolean')
        setThinkingEnabled(chatSettings.thinkingEnabled);
      if (typeof chatSettings.thinkingLevel === 'string')
        setThinkingLevel(chatSettings.thinkingLevel);
      if (typeof chatSettings.thinkingThoughts === 'boolean')
        setThinkingThoughts(chatSettings.thinkingThoughts);
      if (Array.isArray(chatSettings.enabledTools)) setEnabledTools(chatSettings.enabledTools);
      if (typeof chatSettings.websearchEnabled === 'boolean')
        setWebsearchEnabled(chatSettings.websearchEnabled);
      if (typeof chatSettings.subAgentsEnabled === 'boolean')
        setSubAgentsEnabled(chatSettings.subAgentsEnabled);
      if (chatSettings.imageAspectRatio) setImageAspectRatio(chatSettings.imageAspectRatio);
      if (chatSettings.imageQuality) setImageQuality(chatSettings.imageQuality);
      // Where the chat searched and whom it asked: a reopened chat continues
      // there, not in the app's default.
      if (isScopeMap(chatSettings.integrationScopes))
        setIntegrationScopes(chatSettings.integrationScopes);
      // The search the chat searches inside, until the user removes it.
      if (isScopeMap(chatSettings.integrationSearches))
        setIntegrationSearches(chatSettings.integrationSearches);
      // The model the chat last used, but only if the app still allows it —
      // the same guard the browser-saved selection gets above.
      if (chatSettings.modelId) {
        const stillAllowed = filterModelsForApp(models, app);
        if (stillAllowed.some(m => m.id === chatSettings.modelId))
          setSelectedModel(chatSettings.modelId);
      }
    }

    // Batched with the setters above: the render that shows this app's model shows this too.
    setSettingsInitializedFor(settingsAppId);
    setChatSettingsApplied(Boolean(chatSettings));
  }, [
    app,
    settingsAppId,
    chatSettings,
    setHeaderColor,
    models,
    modelsLoading,
    isolated,
    defaultsLoading,
    defaultPreferences
  ]);

  // Save settings when they change — once initialized, so the hook's first
  // values never replace what the browser kept before it was read. Other keys
  // of the entry stay (the integration state stays until its one-time import).
  useEffect(() => {
    if (app && !isolated && !modelsLoading && !defaultsLoading) {
      saveAppSettings(settingsAppId, {
        ...loadAppSettings(settingsAppId),
        selectedModel,
        selectedStyle,
        selectedOutputFormat,
        sendChatHistory,
        ephemeral,
        thinkingEnabled,
        thinkingLevel,
        thinkingThoughts,
        hostContextFlags,
        imageAspectRatio,
        imageQuality
      });
    }
  }, [
    settingsAppId,
    app,
    isolated,
    modelsLoading,
    defaultsLoading,
    selectedModel,
    selectedStyle,
    selectedOutputFormat,
    sendChatHistory,
    ephemeral,
    thinkingEnabled,
    thinkingLevel,
    thinkingThoughts,
    hostContextFlags,
    imageAspectRatio,
    imageQuality
  ]);

  // Settings object for easy passing to components
  const settings = {
    selectedModel,
    selectedStyle,
    selectedOutputFormat,
    sendChatHistory,
    ephemeral,
    thinkingEnabled,
    thinkingLevel,
    thinkingThoughts,
    enabledTools,
    websearchEnabled,
    subAgentsEnabled,
    hostContextFlags,
    imageAspectRatio,
    imageQuality,
    integrationScopes,
    integrationSearches
  };

  // Setters object for easy passing to components
  const setters = {
    setSelectedModel,
    setSelectedStyle,
    setSelectedOutputFormat,
    setSendChatHistory,
    setEphemeral,
    setThinkingEnabled,
    setThinkingLevel,
    setThinkingThoughts,
    setEnabledTools,
    setWebsearchEnabled,
    setSubAgentsEnabled,
    setHostContextFlags,
    setImageAspectRatio,
    setImageQuality,
    setIntegrationScopes,
    setIntegrationSearches
  };

  return {
    // Settings state
    ...settings,

    // Setters
    ...setters,

    // Data
    models,
    styles,

    // Loading states
    modelsLoading,
    stylesLoading,

    // The app the settings above were last initialized for (null before the first)
    settingsInitializedFor,
    chatSettingsApplied,

    // Convenience objects
    settings,
    setters
  };
}

export default useAppSettings;
