// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import {
  answerMcpAppToolApproval,
  buildMcpAppSandboxUrl,
  callMcpAppTool,
  fetchMcpAppResource,
  readMcpAppResource,
  reportMcpAppHandshake,
  saveMcpAppViewFile
} from '../../../api/endpoints/mcpApps';
import {
  McpAppHostBridge,
  MCP_APPS_PROTOCOL_VERSION,
  RPC_ERRORS,
  RpcError,
  downloadItemsFromParams,
  isOpenableUrl,
  messageTextFromParams
} from './McpAppHostBridge';
import {
  HOST_DISPLAY_MODES,
  buildHostContext,
  containerDimensions,
  currentTheme,
  hostStyles
} from './hostContext';
import { setMcpAppModelContext } from './modelContextStore';
import ApprovalCard from '../components/ApprovalCard';
import { buildToolApproval } from '../runToMessage';
import { toolApprovalAnswer } from '../toolApprovalAnswer';
import { embeddedViewResource, selectViewHtml } from './embeddedViewHtml';
import { useArtifactViewer } from '../contexts/ArtifactViewerContext';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { artifactDisplayName, formatBytes } from '../utils/artifactFiles';
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../../../shared/utils/buttonTokens';

/** Inline views grow with their content up to this height (px). */
const INLINE_MAX_HEIGHT = 720;
const INLINE_MIN_HEIGHT = 60;
const INITIAL_HEIGHT = 200;
/**
 * The chat bubble sizes to its content, so a percentage width would collapse
 * the view; a fixed preferred width capped at the bubble's makes the bubble
 * grow to fit a view and still fit narrow screens.
 */
const VIEW_WRAPPER_CLASS = 'my-2 w-[48rem] max-w-full';
/** Height of the bar above a fullscreen view. */
const FULLSCREEN_BAR_HEIGHT = 44;

/** A view's resource is fetched once per app + tool for this long. */
const RESOURCE_TTL_MS = 5 * 60 * 1000;
const resourceCache = new Map();

function loadResource(appId, toolId) {
  const key = `${appId}::${toolId}`;
  const cached = resourceCache.get(key);
  if (cached && Date.now() - cached.at < RESOURCE_TTL_MS) return cached.promise;
  const promise = fetchMcpAppResource(appId, toolId);
  resourceCache.set(key, { promise, at: Date.now() });
  promise.catch(() => resourceCache.delete(key));
  return promise;
}

function errorMessage(error) {
  return error?.response?.data?.detail || error?.message || 'Request failed';
}

/**
 * Whether the server answered "connect this MCP server first" (per-user
 * sign-in). It answers 409, not 401, so the iHub session is left alone.
 */
function isMcpAuthRequired(error) {
  return error?.response?.data?.code === 'INTEGRATION_AUTH_REQUIRED';
}

/**
 * The sandbox page must share iHub's origin: it takes the host's origin from
 * its own URL. When the API is served elsewhere (an API base override, e.g. a
 * browser extension) views cannot be hosted.
 */
function isSameOriginUrl(url) {
  try {
    return new URL(url, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

/**
 * One MCP App view (SEP-1865) inside a chat answer.
 *
 * Renders the server's `ui://` HTML in a double-iframe sandbox — iHub's
 * sandbox page in an opaque-origin iframe, the view inside it — and acts as
 * the view's host: answers `ui/initialize` with theme, locale and layout,
 * delivers the tool input and result, proxies `tools/call` and
 * `resources/read` to the view's own MCP server, and handles links, follow-up
 * messages, model-context updates, size changes and fullscreen.
 *
 * Tool data is delivered once the view says it is ready. The specification's
 * way is the `ui/initialize` request followed by `ui/notifications/initialized`.
 * Views written against the older mcp-ui protocol never send those; they post
 * a plain `{ type: "appReady" }` instead and read the tool result's `_meta`
 * (`mcpui.dev/ui-initial-render-data`). Such a view is treated as initialized
 * when `appReady` arrives — unless it already started the `ui/initialize`
 * handshake, which then stays the only trigger — so the same tool input and
 * result reach it exactly once. The fallback is reported to the server so
 * admins can see which servers rely on it.
 *
 * The HTML is the tool's declared `ui://` resource as `resources/read` returns
 * it — unless the tool result embeds that same resource (same URI) with its
 * own inline HTML, as servers that bake the call's data into the page do; then
 * that copy is rendered, under the same CSP, permissions and sandbox (see
 * `embeddedViewHtml`). When the result only arrives after the static copy is
 * already showing, the sandbox is reloaded once with the embedded copy. A tool
 * that declares no view but embeds a `ui://` page in its result
 * (`view.embedded`) renders that page, with the CSP domains it declares and no
 * device permissions.
 *
 * @param {Object} props
 * @param {Object} props.view - View descriptor (see features/chat/mcpApps/mcpAppViewList)
 * @param {string} props.appId - iHub app of the chat
 * @param {string} props.chatId
 * @param {{sendMessage: (text: string) => void, isProcessing: boolean, toolApprovals?: boolean, saveFiles?: boolean}|null} [props.host] -
 *   What the surrounding chat lets the view do beyond its iframe: `sendMessage`
 *   posts a user message (`ui/message`), `isProcessing` says a turn is running,
 *   `toolApprovals` that the chat shows the approval card for a view's call to
 *   a tool that needs approval (#2945; without it such a call is refused),
 *   `saveFiles` that the chat keeps the files a view hands over
 *   (`ui/download-file`) on the answer, after the user confirmed; without it
 *   the view is not offered the capability.
 *   Surfaces without a composer (shared chats, compare mode) pass
 *   nothing and the view is told the feature is unavailable.
 */
function McpAppView({ view, appId, chatId, host = null }) {
  const { t, i18n } = useTranslation();
  const iframeRef = useRef(null);
  const containerRef = useRef(null);
  const bridgeRef = useRef(null);
  const [fetchedResource, setFetchedResource] = useState(null);
  const [fetchError, setFetchError] = useState(null);
  const [needsConnect, setNeedsConnect] = useState(false);
  const [height, setHeight] = useState(INITIAL_HEIGHT);
  const [displayMode, setDisplayMode] = useState('inline');

  // Latest values for the long-lived message handlers.
  const viewRef = useRef(view);
  viewRef.current = view;
  const hostRef = useRef(host);
  hostRef.current = host;
  const chatIdRef = useRef(chatId);
  chatIdRef.current = chatId;

  // A view's call that waits for the user's approval (#2945): the card shown
  // below the view, and how to hand the decision's result back to the view.
  // One approval waits at a time: a second gated call while the card is
  // shown is refused (its interaction lapses on the server), so neither call
  // is left without an answer.
  const [pendingApproval, setPendingApproval] = useState(null);
  const approvalWaitRef = useRef(null);
  const waitForApproval = useCallback((interaction, toolRef) => {
    if (approvalWaitRef.current) {
      return Promise.reject(
        new Error('Another call of this view is waiting for approval. Try again after it.')
      );
    }
    return new Promise(resolve => {
      approvalWaitRef.current = { resolve, toolRef };
      setPendingApproval(buildToolApproval(interaction));
    });
  }, []);
  const decideApproval = useCallback(async answer => {
    const decided = toolApprovalAnswer(answer);
    const waiting = approvalWaitRef.current;
    if (!decided || !waiting) return;
    approvalWaitRef.current = null;
    setPendingApproval(prev => (prev ? { ...prev, decision: decided.outcome } : prev));
    let result;
    try {
      result = await answerMcpAppToolApproval({
        ...waiting.toolRef,
        interactionId: decided.approvalResponse.interactionId,
        decision: decided.approvalResponse.decision
      });
    } catch (error) {
      result = { content: [{ type: 'text', text: errorMessage(error) }], isError: true };
    }
    waiting.resolve(result);
  }, []);
  // A file the view hands over (`ui/download-file`): the confirmation shown
  // below the view, one at a time, and the files saved from this view since it
  // opened (a reopened chat shows them as the answer's files instead).
  const viewer = useArtifactViewer();
  const [pendingDownload, setPendingDownload] = useState(null);
  const downloadWaitRef = useRef(null);
  const [savedFiles, setSavedFiles] = useState([]);
  const waitForDownload = useCallback(items => {
    if (downloadWaitRef.current) {
      return Promise.reject(
        new RpcError(RPC_ERRORS.HOST, 'Another file of this view is waiting to be saved')
      );
    }
    return new Promise(resolve => {
      downloadWaitRef.current = { resolve, items };
      setPendingDownload({ items, saving: false, error: null });
    });
  }, []);
  const cancelDownload = useCallback(() => {
    const waiting = downloadWaitRef.current;
    if (!waiting) return;
    downloadWaitRef.current = null;
    setPendingDownload(null);
    waiting.resolve({ isError: true });
  }, []);
  // The chat's file lists and its header controls learn of the new files.
  const filesSaved = useCallback(() => {
    viewer?.filesChanged?.();
    hostRef.current?.onFilesSaved?.();
  }, [viewer]);
  const confirmDownload = useCallback(async () => {
    const waiting = downloadWaitRef.current;
    if (!waiting) return;
    setPendingDownload(prev => (prev ? { ...prev, saving: true, error: null } : prev));
    const current = viewRef.current;
    const saved = [];
    try {
      for (const item of waiting.items) {
        saved.push(
          await saveMcpAppViewFile({
            chatId: chatIdRef.current,
            appId,
            toolId: current.toolId,
            callId: current.callId,
            content: item.content
          })
        );
      }
    } catch (error) {
      if (saved.length > 0) setSavedFiles(prev => [...prev, ...saved]);
      // The rest stays in the card: the user can try again or cancel.
      waiting.items = waiting.items.slice(saved.length);
      setPendingDownload(prev =>
        prev ? { ...prev, items: waiting.items, saving: false, error: errorMessage(error) } : prev
      );
      if (saved.length > 0) filesSaved();
      return;
    }
    downloadWaitRef.current = null;
    setPendingDownload(null);
    setSavedFiles(prev => [...prev, ...saved]);
    filesSaved();
    waiting.resolve({});
  }, [appId, filesSaved]);
  // A view that goes away leaves no request without an answer.
  useEffect(
    () => () => {
      downloadWaitRef.current?.resolve({ isError: true });
      downloadWaitRef.current = null;
    },
    []
  );

  const displayModeRef = useRef(displayMode);
  displayModeRef.current = displayMode;
  const localeRef = useRef(i18n.language);
  localeRef.current = i18n.language;

  // Per-connection protocol state, reset whenever the bridge is rebuilt.
  const protocolRef = useRef(null);

  // A view of a tool that declares none has no `resources/read` copy: it is
  // the page the result embeds.
  const embeddedResource = useMemo(
    () =>
      view.embedded && !view.payloadOmitted
        ? embeddedViewResource({
            resourceUri: view.resourceUri,
            toolResult: view.toolResult,
            toolName: view.toolName,
            toolId: view.toolId,
            serverId: view.serverId
          })
        : null,
    [
      view.embedded,
      view.payloadOmitted,
      view.resourceUri,
      view.toolResult,
      view.toolName,
      view.toolId,
      view.serverId
    ]
  );
  const resource = view.embedded ? embeddedResource : fetchedResource;
  const loadError =
    view.embedded && !view.payloadOmitted && !embeddedResource
      ? t('mcpApps.embeddedMissing', 'The tool result holds no view page.')
      : fetchError;

  // A view keeps its app and tool for its whole life (it is keyed by its call
  // id), so the resource is loaded once per mount.
  useEffect(() => {
    if (view.embedded) return undefined;
    let cancelled = false;
    loadResource(appId, view.toolId).then(
      data => {
        if (!cancelled) setFetchedResource(data);
      },
      error => {
        if (cancelled) return;
        if (isMcpAuthRequired(error)) setNeedsConnect(true);
        else setFetchError(errorMessage(error));
      }
    );
    return () => {
      cancelled = true;
    };
  }, [appId, view.toolId, view.embedded]);

  // What the sandbox renders: the embedded copy from the tool result, or the
  // `resources/read` copy. `source` keys the iframe, so switching to the
  // embedded copy (the result arrived after the view opened) loads it afresh.
  const viewHtml = useMemo(
    () => selectViewHtml(resource, { resourceUri: view.resourceUri, toolResult: view.toolResult }),
    [resource, view.resourceUri, view.toolResult]
  );
  const html = viewHtml?.html ?? null;
  const htmlSource = viewHtml?.source ?? 'resource';

  const sandboxUrl = useMemo(
    () => (resource ? buildMcpAppSandboxUrl(resource.csp) : null),
    [resource]
  );
  const sandboxUsable = !sandboxUrl || isSameOriginUrl(sandboxUrl);

  const dimensions = useCallback(() => {
    const width = containerRef.current?.clientWidth || 0;
    return displayModeRef.current === 'fullscreen'
      ? containerDimensions({
          displayMode: 'fullscreen',
          width: window.innerWidth,
          height: window.innerHeight - FULLSCREEN_BAR_HEIGHT
        })
      : containerDimensions({ displayMode: 'inline', width, maxHeight: INLINE_MAX_HEIGHT });
  }, []);

  /** Push a partial host context once the view is initialized. */
  const notifyContext = useCallback(partial => {
    const state = protocolRef.current;
    if (!state?.initialized) return;
    bridgeRef.current?.notify('ui/notifications/host-context-changed', partial);
  }, []);

  /**
   * Deliver whatever tool data the view has not seen yet: the input once, then
   * the result — or a cancellation when the call failed without one.
   */
  const flushToolData = useCallback(() => {
    const bridge = bridgeRef.current;
    const state = protocolRef.current;
    const current = viewRef.current;
    if (!bridge || !state?.initialized) return;
    if (!state.inputSent && current.args) {
      bridge.notify('ui/notifications/tool-input', { arguments: current.args });
      state.inputSent = true;
    }
    if (state.resultSent || state.cancelledSent) return;
    if (current.toolResult) {
      bridge.notify('ui/notifications/tool-result', current.toolResult);
      state.resultSent = true;
    } else if (current.cancelled || current.status === 'error') {
      bridge.notify('ui/notifications/tool-cancelled', {
        reason: current.cancelled ? 'Tool call failed' : 'Tool call ended with an error'
      });
      state.cancelledSent = true;
    }
  }, []);

  // The bridge lives as long as the resource and its HTML (and so the iframe) do.
  useEffect(() => {
    if (!resource || html == null || !sandboxUsable) return undefined;
    const iframe = iframeRef.current;
    if (!iframe) return undefined;

    const state = {
      resourceSent: false,
      /** 'spec' once `ui/initialize` arrived, 'legacy' once `appReady` did; null before either. */
      handshake: null,
      initialized: false,
      inputSent: false,
      resultSent: false,
      cancelledSent: false,
      appModes: null
    };
    protocolRef.current = state;

    const toolRef = { appId, toolId: viewRef.current.toolId };
    const bridge = new McpAppHostBridge({
      // The sandbox runs in an opaque origin, so it cannot be addressed by
      // origin; the target is this specific iframe's window.
      post: message => iframe.contentWindow?.postMessage(message, '*'),
      requests: {
        'ui/initialize': params => {
          if (!state.handshake) state.handshake = 'spec';
          const modes = params?.appCapabilities?.availableDisplayModes;
          state.appModes = Array.isArray(modes) ? modes : null;
          return {
            protocolVersion: MCP_APPS_PROTOCOL_VERSION,
            hostInfo: { name: 'ihub-apps', version: '1.0.0' },
            hostCapabilities: {
              openLinks: {},
              serverTools: {},
              serverResources: {},
              logging: {},
              // Files the view hands over are kept in the chat (after the user
              // confirmed), not put on disk: only where the chat keeps them.
              ...(hostRef.current?.saveFiles === true && chatIdRef.current
                ? { downloadFile: {} }
                : {}),
              sandbox: { permissions: resource.permissions || {}, csp: resource.csp || {} }
            },
            hostContext: buildHostContext({
              callId: viewRef.current.callId,
              tool: resource.tool,
              locale: localeRef.current,
              displayMode: displayModeRef.current,
              dimensions: dimensions()
            })
          };
        },
        ping: () => ({}),
        'tools/call': async params => {
          if (typeof params.name !== 'string' || !params.name) {
            throw new RpcError(RPC_ERRORS.INVALID_PARAMS, 'Missing tool name');
          }
          try {
            const result = await callMcpAppTool({
              ...toolRef,
              name: params.name,
              args: params.arguments,
              chatId: chatIdRef.current,
              toolApprovalCapable: hostRef.current?.toolApprovals === true
            });
            // A tool that needs approval (#2945): the chat shows the card
            // below the view; the view's call waits for the decision.
            if (result?.awaitingApproval && result.interaction) {
              return await waitForApproval(result.interaction, toolRef);
            }
            return result;
          } catch (error) {
            throw new RpcError(RPC_ERRORS.HOST, errorMessage(error));
          }
        },
        'resources/read': async params => {
          if (typeof params.uri !== 'string' || !params.uri) {
            throw new RpcError(RPC_ERRORS.INVALID_PARAMS, 'Missing resource URI');
          }
          try {
            return await readMcpAppResource({ ...toolRef, uri: params.uri });
          } catch (error) {
            throw new RpcError(RPC_ERRORS.HOST, errorMessage(error));
          }
        },
        'ui/open-link': params => {
          if (!isOpenableUrl(params.url)) {
            throw new RpcError(RPC_ERRORS.INVALID_PARAMS, 'Invalid URL');
          }
          window.open(params.url, '_blank', 'noopener,noreferrer');
          return {};
        },
        'ui/message': params => {
          const text = messageTextFromParams(params);
          if (!text) throw new RpcError(RPC_ERRORS.INVALID_PARAMS, 'Message has no text');
          const chat = hostRef.current;
          if (typeof chat?.sendMessage !== 'function') {
            throw new RpcError(RPC_ERRORS.HOST, 'Sending messages is not available here');
          }
          if (chat.isProcessing) {
            throw new RpcError(RPC_ERRORS.HOST, 'The chat is busy');
          }
          chat.sendMessage(text);
          return {};
        },
        'ui/download-file': async params => {
          if (hostRef.current?.saveFiles !== true || !chatIdRef.current) {
            throw new RpcError(RPC_ERRORS.HOST, 'Saving files is not available here');
          }
          const parsed = downloadItemsFromParams(params);
          if (parsed.refused === 'links') {
            throw new RpcError(RPC_ERRORS.INVALID_PARAMS, 'Linked files are not supported');
          }
          if (parsed.refused) throw new RpcError(RPC_ERRORS.INVALID_PARAMS, 'Invalid content');
          return waitForDownload(parsed.items);
        },
        'ui/update-model-context': params => {
          const current = viewRef.current;
          setMcpAppModelContext(chatId, current.callId, current.toolId, params);
          return {};
        },
        'ui/request-display-mode': params => {
          const mode = params.mode;
          const allowed =
            HOST_DISPLAY_MODES.includes(mode) && (!state.appModes || state.appModes.includes(mode));
          if (allowed) setDisplayMode(mode);
          return { mode: allowed ? mode : displayModeRef.current };
        }
      },
      notifications: {
        'ui/notifications/sandbox-proxy-ready': () => {
          if (state.resourceSent) return;
          state.resourceSent = true;
          if (htmlSource === 'embedded') {
            console.info(
              '[MCP App]',
              viewRef.current.toolName,
              'renders the view HTML embedded in its tool result'
            );
          }
          bridge.notify('ui/notifications/sandbox-resource-ready', {
            html,
            permissions: resource.permissions || {},
            title: viewRef.current.toolName
          });
        },
        'ui/notifications/initialized': () => {
          if (state.initialized) return;
          if (!state.handshake) state.handshake = 'spec';
          state.initialized = true;
          flushToolData();
        },
        'ui/notifications/size-changed': params => {
          const next = Number(params.height);
          if (!Number.isFinite(next)) return;
          setHeight(Math.min(INLINE_MAX_HEIGHT, Math.max(INLINE_MIN_HEIGHT, Math.ceil(next))));
        },
        'notifications/message': params => {
          console.debug('[MCP App]', viewRef.current.toolName, params?.level, params?.data);
        }
      },
      legacy: {
        // mcp-ui's "I am ready" — the only handshake views written before MCP
        // Apps know. A view that already began `ui/initialize` is spec-driven
        // and is not initialized early by this.
        appReady: () => {
          if (state.initialized || state.handshake) return;
          state.handshake = 'legacy';
          state.initialized = true;
          const current = viewRef.current;
          console.info(
            '[MCP App]',
            current.toolName,
            'uses the legacy mcp-ui handshake (appReady); tool data delivered without ui/initialize'
          );
          reportMcpAppHandshake({ appId, toolId: current.toolId, handshake: 'legacy' }).catch(
            () => {}
          );
          flushToolData();
        }
      }
    });
    bridgeRef.current = bridge;

    const onMessage = event => {
      if (event.source !== iframe.contentWindow) return;
      bridge.handleMessage(event.data);
    };
    window.addEventListener('message', onMessage);

    return () => {
      window.removeEventListener('message', onMessage);
      // Best effort: the iframe goes away with this component, so there is no
      // waiting for the answer the specification lets the host wait for. A
      // legacy view does not know the request and would only let it time out.
      if (state.initialized && state.handshake === 'spec') {
        bridge.request('ui/resource-teardown', { reason: 'View closed' }).catch(() => {});
      }
      bridge.close();
      bridgeRef.current = null;
      protocolRef.current = null;
    };
  }, [
    resource,
    html,
    htmlSource,
    sandboxUsable,
    appId,
    chatId,
    dimensions,
    flushToolData,
    waitForDownload
  ]);

  // New tool data (the call finished while the view was open).
  useEffect(() => {
    flushToolData();
  }, [view.args, view.toolResult, view.cancelled, view.status, flushToolData]);

  // Theme follows iHub's dark-mode switch.
  useEffect(() => {
    const observer = new MutationObserver(() => {
      notifyContext({ theme: currentTheme(), styles: hostStyles() });
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class']
    });
    return () => observer.disconnect();
  }, [notifyContext]);

  useEffect(() => {
    notifyContext({ locale: i18n.language });
  }, [i18n.language, notifyContext]);

  // Width changes (window resize, sidebar) and display mode switches.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    let lastWidth = 0;
    const observer = new ResizeObserver(() => {
      const width = el.clientWidth;
      if (width === lastWidth) return;
      lastWidth = width;
      notifyContext({ containerDimensions: dimensions() });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [resource, dimensions, notifyContext]);

  useEffect(() => {
    notifyContext({ displayMode, containerDimensions: dimensions() });
  }, [displayMode, dimensions, notifyContext]);

  useEffect(() => {
    if (displayMode !== 'fullscreen') return undefined;
    const onKey = event => {
      if (event.key === 'Escape') setDisplayMode('inline');
    };
    const onResize = () => notifyContext({ containerDimensions: dimensions() });
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [displayMode, dimensions, notifyContext]);

  const name = view.toolName || view.toolId;
  const caption = (
    <div className="flex items-center gap-1.5 mb-1 text-xs text-gray-500 dark:text-gray-400">
      <Icon name="cube" size="sm" className="shrink-0" />
      <span className="truncate">
        {t('mcpApps.caption', 'Interactive view · {{name}}', { name })}
      </span>
      {view.status === 'running' && (
        <Icon name="spinner" size="sm" className="shrink-0 animate-spin" />
      )}
    </div>
  );

  const notice = (icon, text) => (
    <div className={VIEW_WRAPPER_CLASS}>
      {caption}
      <div className="flex items-start gap-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/60 px-3 py-2 text-sm text-gray-600 dark:text-gray-300">
        <Icon name={icon} size="sm" className="mt-0.5 shrink-0" />
        <span>{text}</span>
      </div>
    </div>
  );

  if (view.payloadOmitted) {
    return notice(
      'information-circle',
      t(
        'mcpApps.payloadOmitted',
        'This interactive view was too large to keep and cannot be shown again.'
      )
    );
  }
  if (needsConnect) {
    return notice(
      'lock-closed',
      t(
        'mcpApps.authRequired',
        'Connect this server with your own account to see its interactive view.'
      )
    );
  }
  if (loadError) {
    return notice(
      'warning',
      t('mcpApps.loadFailed', 'The interactive view could not be loaded: {{error}}', {
        error: loadError
      })
    );
  }
  if (!sandboxUsable) {
    return notice(
      'information-circle',
      t('mcpApps.unsupportedSurface', 'Interactive views are not available in this window.')
    );
  }
  if (!resource) {
    return (
      <div className={VIEW_WRAPPER_CLASS}>
        {caption}
        <div
          className="flex items-center justify-center gap-2 rounded-lg border border-gray-200 dark:border-gray-700 text-sm text-gray-500 dark:text-gray-400"
          style={{ height: INITIAL_HEIGHT }}
        >
          <Icon name="spinner" size="sm" className="animate-spin" />
          <span>{t('mcpApps.loading', 'Loading interactive view…')}</span>
        </div>
      </div>
    );
  }

  const fullscreen = displayMode === 'fullscreen';
  // A file the view hands over: kept in the chat once the user says so.
  const fileConfirmation = pendingDownload ? (
    <ViewFileConfirmation
      pending={pendingDownload}
      onSave={confirmDownload}
      onCancel={cancelDownload}
    />
  ) : null;
  const bordered = resource.prefersBorder !== false;
  return (
    <div className={VIEW_WRAPPER_CLASS}>
      {caption}
      <div
        ref={containerRef}
        className={
          fullscreen
            ? 'fixed inset-0 z-[100] flex flex-col bg-white dark:bg-gray-900'
            : `relative w-full overflow-hidden rounded-lg ${
                bordered
                  ? 'border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800'
                  : ''
              }`
        }
        role={fullscreen ? 'dialog' : undefined}
        aria-modal={fullscreen ? 'true' : undefined}
        aria-label={fullscreen ? name : undefined}
      >
        {fullscreen && (
          <div
            className="flex shrink-0 items-center justify-between gap-2 border-b border-gray-200 dark:border-gray-700 px-3 text-sm text-gray-700 dark:text-gray-200"
            style={{ height: FULLSCREEN_BAR_HEIGHT }}
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <Icon name="cube" size="sm" className="shrink-0" />
              <span className="truncate">{name}</span>
            </span>
            <button
              type="button"
              onClick={() => setDisplayMode('inline')}
              className="rounded-sm p-1 hover:bg-gray-100 dark:hover:bg-gray-800"
              aria-label={t('mcpApps.exitFullscreen', 'Exit full screen')}
              title={t('mcpApps.exitFullscreen', 'Exit full screen')}
            >
              <Icon name="x-mark" size="md" />
            </button>
          </div>
        )}
        <iframe
          key={htmlSource}
          ref={iframeRef}
          src={sandboxUrl}
          title={t('mcpApps.frameTitle', 'Interactive view: {{name}}', { name })}
          // No allow-same-origin: the sandbox and the view run in an opaque
          // origin and cannot reach iHub's DOM, cookies or storage.
          sandbox="allow-scripts allow-forms"
          allow={resource.allow || undefined}
          referrerPolicy="no-referrer"
          className="block w-full border-0 bg-transparent"
          style={fullscreen ? { flex: '1 1 auto', height: 'auto' } : { height }}
        />
        {/* Fullscreen covers the chat: the question goes into the dialog. */}
        {fullscreen && fileConfirmation && (
          <div className="shrink-0 px-3 pb-3">{fileConfirmation}</div>
        )}
      </div>
      {/* A call of the view that waits for the user's approval: shown by
          the chat, not by the view (#2945). */}
      {pendingApproval && (
        <ApprovalCard approval={pendingApproval} onDecide={decideApproval} allowChatGrant={false} />
      )}
      {!fullscreen && fileConfirmation}
      {savedFiles.length > 0 && (
        <SavedViewFiles files={savedFiles} onOpen={viewer?.openArtifact || null} />
      )}
    </div>
  );
}

/**
 * The confirmation for files a view hands over (`ui/download-file`).
 */
function ViewFileConfirmation({ pending, onSave, onCancel }) {
  const { t } = useTranslation();
  const { items, saving, error } = pending;
  const announce = useAnnounce();
  const errorText = error
    ? t('mcpApps.saveFiles.failed', 'Could not save: {{error}}', { error })
    : '';
  useEffect(() => {
    if (errorText) announce(errorText);
  }, [announce, errorText]);
  return (
    <div
      role="group"
      aria-label={t('mcpApps.saveFiles.label', 'Save files from the view')}
      className="mt-2 rounded-lg border border-line bg-surface-inset px-3 py-2 text-sm text-fg-secondary-strong"
    >
      <p className="flex items-start gap-2">
        <Icon name="download" size="sm" className="mt-0.5 shrink-0" />
        <span>
          {t(
            'mcpApps.saveFiles.question',
            'The view wants to save {{count}} files to this chat. You can then download them or use them in another app.',
            { count: items.length }
          )}
        </span>
      </p>
      <ul className="mt-1 ml-6 list-disc text-xs text-fg-muted-strong">
        {items.map(item => (
          <li key={`${item.name}:${item.bytes}`}>
            <span className="font-medium break-all">{item.name}</span>
            {item.bytes > 0 && <span> · {formatBytes(item.bytes)}</span>}
          </li>
        ))}
      </ul>
      {error && <p className="mt-1 ml-6 text-xs text-danger">{errorText}</p>}
      <div className="mt-2 ml-6 flex flex-wrap gap-2">
        <button type="button" onClick={onSave} disabled={saving} className={PRIMARY_BUTTON}>
          {saving && <Icon name="spinner" size="sm" className="animate-spin" />}
          {t('mcpApps.saveFiles.save', 'Save to chat')}
        </button>
        <button type="button" onClick={onCancel} disabled={saving} className={SECONDARY_BUTTON}>
          {t('common.cancel', 'Cancel')}
        </button>
      </div>
    </div>
  );
}

/**
 * The files saved from a view since it opened, each opening in the workspace pane.
 */
function SavedViewFiles({ files, onOpen }) {
  const { t } = useTranslation();
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-fg-muted-strong">
      <span className="flex items-center gap-1">
        <Icon name="check-circle" size="sm" className="shrink-0 text-success" />
        {t('mcpApps.saveFiles.saved', 'Saved to this chat:')}
      </span>
      {files.map(file =>
        onOpen ? (
          <button
            key={file.id}
            type="button"
            onClick={() => onOpen(file)}
            className="inline-flex max-w-full items-center gap-1 rounded-md border border-line px-2 py-0.5 hover:bg-sunken-hover"
            title={t('mcpApps.saveFiles.open', 'Open {{name}}', {
              name: artifactDisplayName(file)
            })}
          >
            <Icon name="document-text" size="sm" className="shrink-0" />
            <span className="truncate">{artifactDisplayName(file)}</span>
          </button>
        ) : (
          <span key={file.id} className="truncate">
            {artifactDisplayName(file)}
          </span>
        )
      )}
    </div>
  );
}

export default McpAppView;
