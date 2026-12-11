// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { PlatformConfigContext, usePlatformConfig } from './platformConfigContextValue';
import {
  fetchAuthStatus,
  fetchUIConfig,
  fetchPlatformConfig,
  invalidateAuthStatusCache,
  invalidatePlatformConfigCache,
  invalidateUIConfigCache
} from '../../api';

export { PlatformConfigContext, usePlatformConfig };

export function PlatformConfigProvider({ children }) {
  const [platformConfig, setPlatformConfig] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadConfig = async () => {
    try {
      setIsLoading(true);

      // On refresh (not initial load) drop the cached responses first instead
      // of bypassing the cache: bypassing left the stale entries in place for
      // every other consumer, so a refresh here did not help the sidebar or
      // the "/" redirect. Refetching normally repopulates them.
      if (platformConfig !== null) {
        invalidateAuthStatusCache();
        invalidateUIConfigCache();
        invalidatePlatformConfigCache();
      }

      // Fetch auth status, UI config, and platform config in parallel
      const [authStatus, uiConfig, platformCfg] = await Promise.all([
        fetchAuthStatus(),
        fetchUIConfig(),
        fetchPlatformConfig()
      ]);

      // Combine all configs into a single object that matches the previous platform config structure
      const combinedConfig = {
        // Auth-related fields from auth status
        auth: {
          mode: authStatus.authMode
        },
        anonymousAuth: authStatus.anonymousAuth,
        localAuth: authStatus.authMethods?.local,
        proxyAuth: authStatus.authMethods?.proxy,
        oidcAuth: authStatus.authMethods?.oidc,
        ldapAuth: authStatus.authMethods?.ldap,
        ntlmAuth: authStatus.authMethods?.ntlm,

        // Cloud storage configuration from auth status
        cloudStorage: authStatus.cloudStorage,

        // Jira integration status from auth status
        jira: authStatus.jira,

        // UI-related fields from UI config
        admin: uiConfig.admin,
        version: uiConfig.version,
        computedRefreshSalt: uiConfig.computedRefreshSalt,
        defaultLanguage: uiConfig.defaultLanguage,

        // Durable chats: whether a conversation will actually be remembered.
        // Resolved server-side from the feature flag, the platform switch and a
        // storage provider that came up — `useChatPersistence()` gates the whole
        // history UI on it, so it has to survive this hand-assembled object.
        chats: platformCfg.chats,

        // First-turn AI notice (Art. 50(1)): enabled + text, resolved by
        // shared/aiDisclosure.js against the app's override.
        aiDisclosure: platformCfg.aiDisclosure,

        // AI-use acknowledgement (#3326): only the switches. The notice itself is
        // per user and language, from /api/eu-ai-act/acknowledgements/me.
        aiAcknowledgement: platformCfg.aiAcknowledgement,

        // The EU AI Act master switch: `{ enabled }` only. Dropping it here would make
        // every client read the features as on.
        euAiAct: platformCfg.euAiAct,

        // Provenance records (#3327): retention, store switch and who may call the lookup.
        provenance: platformCfg.provenance,

        // Voice input: backend switches, the Azure host / keyConfigured flag and
        // the platform-wide defaults (dictation service, transcription model)
        // that apps fall back to. Dropping it here silently broke all of them.
        speech: platformCfg.speech,

        // Scheduled tasks: on only when the flag, durable chats and the
        // platform switch agree (resolved server-side), plus the limits the
        // task form respects. Whether this user may create tasks is their
        // `permissions.scheduledTasks`.
        scheduledTasks: platformCfg.scheduledTasks,

        // Whether users may keep prompts of their own, and whom they may
        // share them with (#2519). Absent on an older server: no user prompts.
        userPrompts: platformCfg.userPrompts,

        // The same for personal skills: whether users may keep skills of their
        // own (skills feature on, platform switch on, storage up), the limits
        // the skill editor respects and whom they may share them with. Absent
        // on an older server: no personal skills.
        userSkills: platformCfg.userSkills,

        // Projects (#1036): whether admin and user projects are on (flags plus
        // the storage provider) and the limits the dialogs show. Every
        // projects gate reads it — the sidebar entry, the `/projects` routes,
        // the chat's project controls — so without it the feature is hidden.
        projects: platformCfg.projects,

        // The iFinder search page (/search), from the auth status: whether it
        // is set up and this user's groups grant iFinder. The sidebar entry
        // and the route read it; absent on an older server.
        ifinderSearch: authStatus.ifinderSearch,

        // Uploaded chat files: whether the server keeps them (the `enabled`
        // flag already folds in a storage provider that came up), what it keeps
        // (`storageMode`) and the quotas. The composer pre-uploads documents only
        // when this is present — without it every file travels inline with the
        // message, the server keeps its text only, and the Files drawer has no
        // uploaded file to list.
        uploads: platformCfg.uploads,

        // HTML artifacts: the CDN hosts the admin allows their sandboxed preview to load
        // scripts and stylesheets from (`artifacts.scriptHosts`). `ArtifactPreview` builds the
        // preview's CSP from it; dropped here, the CSP carries no host and a library such as
        // Chart.js is blocked even though the server and the skill allow it.
        artifacts: platformCfg.artifacts,

        // App drafts with AI: the draft model an administrator chose (`{ modelId }`).
        // Both create pages name it in the line under the description box; absent
        // means the automatic choice.
        appGenerator: platformCfg.appGenerator,

        // Platform features and settings
        features: platformCfg.features,
        // Build a boolean lookup map from the resolved features array
        featuresMap: Array.isArray(platformCfg.features)
          ? platformCfg.features.reduce((map, f) => {
              map[f.id] = f.enabled;
              return map;
            }, {})
          : platformCfg.features || {},

        // Additional auth status fields
        autoRedirect: authStatus.autoRedirect,

        // Setup wizard state
        setup: authStatus.setup
      };

      setPlatformConfig(combinedConfig);
      setError(null);
    } catch (e) {
      console.error('Error fetching platform configuration:', e);
      setError('Failed to load platform configuration');
    } finally {
      setIsLoading(false);
    }
  };

  const refreshConfig = () => {
    void loadConfig();
  };

  useEffect(() => {
    void loadConfig();
  }, []);

  return (
    <PlatformConfigContext.Provider value={{ platformConfig, isLoading, error, refreshConfig }}>
      {children}
    </PlatformConfigContext.Provider>
  );
}

export default PlatformConfigContext;
