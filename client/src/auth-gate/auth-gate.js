// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Auth Gate — Lightweight pre-auth application for ihub-apps.
 *
 * Runs as an IIFE before the React bundle loads. Checks authentication status
 * via /api/auth/status and either loads the main application or shows a login UI.
 *
 * Depends on:
 * - window.__BASE_PATH__ (set by inline script in index.html)
 * - or, for <ihub-app api-base> in a host page (src/embed/authGate.js):
 *   window.__IHUB_SERVER_URL__, the absolute address of the iHub server, and
 *   window.__AUTH_GATE_ELEMENT__ (the app is already loaded, like in dev mode)
 *   and window.__IHUB_PACKAGE_ASSET_URL__ (path => URL of one of the
 *   package's static files, or null)
 * - __authGateI18n.t() (inlined by Vite plugin from i18n.js)
 * - #auth-gate-root (div in index.html)
 * - #auth-gate-data (JSON element injected by Vite plugin in production)
 *
 * Security: All dynamic text is sanitized via escapeHtml()/escapeAttr()
 * before DOM insertion. Only static template strings and escaped values
 * are used with innerHTML for rendering the login UI.
 */
/* global __authGateI18n */
(function authGate() {
  'use strict';

  var t = __authGateI18n.t;
  // Where the iHub server is: its own base path on a page it delivered, its
  // absolute address when the app is embedded as <ihub-app api-base> elsewhere.
  var SERVER_BASE = window.__IHUB_SERVER_URL__ || window.__BASE_PATH__ || '';
  var API_BASE = SERVER_BASE + '/api';
  // The client's own files (icons, logos): from the server on its own page, part
  // of the host's build for <ihub-app>. Uploads always come from the server.
  function packageAssetUrl(path) {
    var resolve = window.__IHUB_PACKAGE_ASSET_URL__;
    return resolve ? resolve(path) : null;
  }
  var ROOT_ID = 'auth-gate-root';
  var DATA_ID = 'auth-gate-data';
  // In dev mode and in an element embed the app's code is already loaded:
  // after sign-in the gate only hides itself.
  var IS_DEV = !!window.__AUTH_GATE_DEV_MODE__ || !!window.__AUTH_GATE_ELEMENT__;

  // In <ihub-app> `authToken` may be the host page's own token (utils/authTokenKey.js).
  var TOKEN_KEY = window.__AUTH_GATE_ELEMENT__ ? 'ihub.authToken' : 'authToken';

  // localStorage key for the last successfully logged-in username, used to
  // pre-fill the field when the user opted into "Remember me".
  var REMEMBERED_USERNAME_KEY = 'ihub_rememberedUsername';

  // --- State ---
  var authConfig = null;
  var gateUI = null;
  var currentError = null;
  var isSubmitting = false;
  var selectedAuthMethod = null; // 'local' | 'ldap' | null
  var isOverlayMode = false; // Track if gate is shown as overlay
  // Set while the gate is mounted inside a caller-supplied container (e.g. the
  // setup wizard) instead of the full-page #auth-gate-root: { container, onSuccess }.
  var embedded = null;

  // --- Public API ---
  window.__authGate = {
    show: showGate,
    hide: hideGate,
    recheck: recheckSession,
    isVisible: function () {
      var root = document.getElementById(ROOT_ID);
      return root && !root.classList.contains('ag-hidden');
    }
  };

  // --- Session Expiry Listener ---
  window.addEventListener('showAuthGate', function (e) {
    var detail = (e && e.detail) || {};
    // Don't re-show if already visible (prevents race condition in dev mode
    // where React fires tokenExpired while gate is already showing login form)
    if (window.__authGate.isVisible()) return;
    showGate({ overlay: true, reason: detail.reason });
  });

  // --- ESC Key Listener for Overlay Mode ---
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && isOverlayMode && window.__authGate.isVisible()) {
      hideGate();
    }
  });

  // --- Bootstrap ---
  checkAuthAndDecide();

  // =========================================================================
  // Core Flow
  // =========================================================================

  function checkAuthAndDecide() {
    var root = document.getElementById(ROOT_ID);
    if (!root) return loadApp(); // No gate root = skip gate

    // Show loading state
    renderLoading(root);

    // 1. Check URL params for callbacks
    var params = new URLSearchParams(window.location.search);

    // OIDC callback: ?oidc=success&provider=... (the session is the httpOnly cookie)
    if (params.get('oidc') === 'success') {
      handleOidcCallback();
      return;
    }

    // NTLM callback: ?ntlm=success
    if (params.get('ntlm') === 'success') {
      handleNtlmCallback();
      return;
    }

    // A provider callback that failed comes back as ?auth=error&message=...
    // Say so, instead of a login screen that looks as if nothing happened, and
    // do not send the browser straight back to the provider. Only our own text
    // is shown, so a crafted link cannot put words on the login screen; the
    // server's message goes to the console (and the server log has the details).
    var signInFailed = params.get('auth') === 'error';
    if (signInFailed) {
      console.warn('Auth gate: sign-in failed:', params.get('message') || '(no details)');
      currentError = t('signInFailed');
      cleanUrlParams(['auth', 'message']);
    }

    // 2. Fetch auth status
    fetchAuthStatus()
      .then(function (data) {
        authConfig = data;
        gateUI = data.gateUI || null;

        // Already authenticated
        if (data.authenticated) {
          loadApp();
          return;
        }

        // A shared chat link decides its own audience server-side: a public
        // share opens with nobody signed in, and the page itself sends a
        // viewer to the login when the link needs one. Gating it here would
        // demand a sign-in before the server ever got to say "public".
        if (isSharedChatPath()) {
          loadApp();
          return;
        }

        // Anonymous auth enabled — load app directly
        if (data.anonymousAuth && data.anonymousAuth.enabled) {
          loadApp();
          return;
        }

        // Proxy auth enabled — proxy handles auth upstream, load app
        if (data.authMethods && data.authMethods.proxy && data.authMethods.proxy.enabled) {
          loadApp();
          return;
        }

        // Auto-redirect to OIDC provider
        var isLogoutPage = params.get('logout') === 'true';
        // An identity provider refuses to be shown in a frame (X-Frame-Options / frame-ancestors),
        // so inside a frame the person starts the sign-in with a click, which opens a popup. That
        // is only so while the sign-in in a frame is set up (`embedSignIn`); without it, nothing
        // changes and the redirect stays, for a provider that allows framing. Windows sign-in
        // stays on this page and may redirect.
        var framedProviderRedirect =
          data.embedSignIn &&
          isFramed() &&
          data.autoRedirect &&
          data.autoRedirect.provider !== 'ntlm';
        // Embedded as <ihub-app> in a host page: never send the host's page to the provider.
        if (
          data.autoRedirect &&
          !isLogoutPage &&
          !signInFailed &&
          !framedProviderRedirect &&
          !window.__AUTH_GATE_ELEMENT__
        ) {
          if (shouldAutoRedirect(autoRedirectKey(data.autoRedirect.provider))) {
            markAutoRedirectAttempt(autoRedirectKey(data.autoRedirect.provider));
            var returnUrl = getEffectiveReturnUrl();
            var sep = data.autoRedirect.url.indexOf('?') !== -1 ? '&' : '?';
            window.location.href =
              data.autoRedirect.url + sep + 'returnUrl=' + encodeURIComponent(returnUrl);
            return;
          }
        }

        // Show login UI
        renderAuthUI(root);

        // Framed: auto-redirect means starting the popup sign-in instead. Without a click a
        // browser usually blocks the popup (unless popups are allowed for the host site); then
        // the login UI stays, without an error, and the button starts it. The attempt is noted
        // under a key of its own, and only once a popup opened (see openFramedPopup): the frame
        // can share its sessionStorage with iHub opened directly in the same tab (same site),
        // and a blocked popup must neither hold off that page's redirect nor the next reload.
        if (
          framedProviderRedirect &&
          !isLogoutPage &&
          !signInFailed &&
          shouldAutoRedirect(framedAutoRedirectKey(data.autoRedirect.provider))
        ) {
          handleFramedOidcLogin(data.autoRedirect.provider, true);
        }
      })
      .catch(function (err) {
        renderError(root, err.message || t('serverError'));
      });
  }

  // =========================================================================
  // API
  // =========================================================================

  /**
   * Whether the page being opened is a shared chat (`/share/<id>`), relative
   * to the deployment base path.
   */
  function isSharedChatPath() {
    // In <ihub-app> the app's route is in the hash; the path is the host page's.
    if (window.__AUTH_GATE_ELEMENT__) return window.location.hash.indexOf('#/share/') === 0;
    var base = window.__BASE_PATH__ || '';
    var pathname = window.location.pathname || '';
    var relative = base && pathname.indexOf(base) === 0 ? pathname.slice(base.length) : pathname;
    return relative.indexOf('/share/') === 0;
  }

  /**
   * For <ihub-app>, when the host page adds the element again: the session may
   * have ended, or the new route may need no sign-in, since the gate decided.
   * A failed request changes nothing; the app reports it.
   */
  function recheckSession() {
    fetchAuthStatus().then(
      function (data) {
        authConfig = data;
        gateUI = data.gateUI || null;
        var methods = data.authMethods || {};
        var mayOpen =
          data.authenticated ||
          isSharedChatPath() ||
          (data.anonymousAuth && data.anonymousAuth.enabled) ||
          (methods.proxy && methods.proxy.enabled);
        var visible = window.__authGate.isVisible();
        if (mayOpen && visible) hideGate();
        if (!mayOpen && !visible) showGate();
      },
      function () {}
    );
  }

  function fetchAuthStatus() {
    var headers = { Accept: 'application/json' };
    var token = getStoredToken();
    if (token) {
      headers['Authorization'] = 'Bearer ' + token;
    }

    return fetch(API_BASE + '/auth/status', {
      method: 'GET',
      credentials: 'include',
      headers: headers
    })
      .then(function (res) {
        if (!res.ok) throw new Error(t('serverError'));
        return res.json();
      })
      .then(function (data) {
        // The server did not accept the stored token (expired, left over from
        // before sign-in moved to the cookie, another installation's); any
        // session came from the cookie. Forget it, so it is never sent in front
        // of the cookie again.
        if (data && data.bearerTokenRejected) removeToken();
        return data;
      });
  }

  function postLogin(endpoint, body) {
    return fetch(API_BASE + endpoint, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(body)
    }).then(function (res) {
      return res.json();
    });
  }

  // =========================================================================
  // Callback Handlers
  // =========================================================================

  function handleOidcCallback() {
    // The provider callback set the httpOnly session cookie. A token left in
    // localStorage by an earlier session would shadow it: the server reads the
    // Authorization header before the cookie, so an expired or other user's
    // token makes this sign-in look like it never happened.
    removeToken();

    // Clean URL
    cleanUrlParams(['oidc', 'provider']);

    // Verify authentication
    fetchAuthStatus()
      .then(function (data) {
        if (data.authenticated) {
          loadApp();
        } else {
          // The cookie did not authenticate the user
          authConfig = data;
          var root = document.getElementById(ROOT_ID);
          renderAuthUI(root);
        }
      })
      .catch(function () {
        loadApp(); // Optimistic — let React handle it
      });
  }

  function handleNtlmCallback() {
    // Same as the OIDC callback: the new session is the cookie, so a stored
    // token from an earlier session must not be sent in front of it.
    removeToken();

    // Clean URL
    cleanUrlParams(['ntlm']);

    // Verify authentication
    fetchAuthStatus()
      .then(function (data) {
        if (data.authenticated) {
          loadApp();
        } else {
          authConfig = data;
          var root = document.getElementById(ROOT_ID);
          renderAuthUI(root);
        }
      })
      .catch(function () {
        loadApp();
      });
  }

  // =========================================================================
  // App Loading
  // =========================================================================

  function loadApp() {
    var root = document.getElementById(ROOT_ID);

    if (IS_DEV) {
      // In dev mode, just hide the gate — module scripts are already in HTML
      if (root) {
        root.classList.add('ag-fade-out');
        setTimeout(function () {
          root.classList.add('ag-hidden');
          root.textContent = '';
          // Show the React root
          var appRoot = document.getElementById('root');
          if (appRoot) appRoot.style.display = '';
          // Signal React to refresh auth state (e.g. after login via gate)
          window.dispatchEvent(new CustomEvent('authGateSuccess'));
        }, 200);
      }
      return;
    }

    // Production: inject Vite assets from the data element
    var dataEl = document.getElementById(DATA_ID);
    if (!dataEl) {
      // No data element = gate was not properly set up, just hide
      if (root) {
        root.classList.add('ag-hidden');
        root.textContent = '';
      }
      return;
    }

    var assets;
    try {
      assets = JSON.parse(dataEl.textContent);
    } catch (e) {
      console.error('Auth gate: failed to parse asset data', e);
      if (root) {
        root.classList.add('ag-hidden');
        root.textContent = '';
      }
      return;
    }

    function isSafeAssetUrl(url) {
      return typeof url === 'string' && /^[./]/.test(url) && !url.includes('//');
    }

    // Inject stylesheets
    (assets.stylesheets || []).forEach(function (href) {
      if (!isSafeAssetUrl(href)) return; // validates relative-only URLs, blocks open redirects
      var link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href; // lgtm[js/xss-through-dom] -- isSafeAssetUrl enforces same-origin relative paths
      document.head.appendChild(link);
    });

    // Inject font stylesheets (deferred until after auth to avoid ~500KB on login page)
    (assets.fontStylesheets || []).forEach(function (href) {
      if (!isSafeAssetUrl(href)) return; // validates relative-only URLs, blocks open redirects
      var link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href; // lgtm[js/xss-through-dom] -- isSafeAssetUrl enforces same-origin relative paths
      document.head.appendChild(link);
    });

    // Inject font style block (body font-family and variable font support)
    if (assets.fontStyleBlock) {
      var style = document.createElement('style');
      style.textContent = assets.fontStyleBlock;
      document.head.appendChild(style);
    }

    // Inject modulepreload hints
    (assets.preloads || []).forEach(function (href) {
      if (!isSafeAssetUrl(href)) return; // validates relative-only URLs, blocks open redirects
      var link = document.createElement('link');
      link.rel = 'modulepreload';
      link.href = href; // lgtm[js/xss-through-dom] -- isSafeAssetUrl enforces same-origin relative paths
      document.head.appendChild(link);
    });

    // Inject module scripts (entry points)
    (assets.scripts || []).forEach(function (src) {
      if (!isSafeAssetUrl(src)) return; // validates relative-only URLs, blocks open redirects
      var script = document.createElement('script');
      script.type = 'module';
      script.src = src; // lgtm[js/xss-through-dom] -- isSafeAssetUrl enforces same-origin relative paths
      document.body.appendChild(script);
    });

    // Fade out and hide the gate
    if (root) {
      root.classList.add('ag-fade-out');
      setTimeout(function () {
        root.classList.add('ag-hidden');
        root.textContent = '';
      }, 200);
    }
  }

  // =========================================================================
  // Gate Visibility
  // =========================================================================

  function showGate(options) {
    options = options || {};
    var root;
    invalidateFramedAttempt();

    if (options.container) {
      // Embedded mode: render inline into the caller's container. No backdrop,
      // close button, or header; the host page provides the surrounding chrome.
      if (embedded && embedded.container !== options.container) {
        hideGate();
      }
      root = options.container;
      root.classList.add('ag-embedded');
      embedded = { container: root, onSuccess: options.onSuccess, reason: options.reason };
      root.textContent = '';
      isOverlayMode = false;
    } else {
      embedded = null;
      root = document.getElementById(ROOT_ID);
      if (!root) return;
      root.classList.remove('ag-hidden', 'ag-fade-out');
      root.textContent = '';
    }

    if (embedded) {
      // handled above
    } else if (options.overlay) {
      root.classList.add('ag-overlay');
      isOverlayMode = true;
    } else {
      isOverlayMode = false;
    }

    // Re-fetch auth status and show UI
    renderLoading(root);
    // Ignore a response that arrives after the embedded gate was replaced or hidden.
    var requestEmbedded = embedded;
    fetchAuthStatus()
      .then(function (data) {
        if (requestEmbedded && embedded !== requestEmbedded) return;
        authConfig = data;
        gateUI = data.gateUI || null;
        if (data.authenticated) {
          if (embedded) {
            finishEmbedded();
            return;
          }
          hideGate();
          window.dispatchEvent(new CustomEvent('authGateSuccess'));
          return;
        }
        currentError = options.reason === 'tokenExpired' ? t('sessionExpired') : null;
        renderAuthUI(root);
      })
      .catch(function (err) {
        if (requestEmbedded && embedded !== requestEmbedded) return;
        renderError(root, err.message || t('serverError'));
      });
  }

  // Embedded login completed: refresh React auth state and notify the host.
  function finishEmbedded() {
    var current = embedded;
    var onSuccess = current && current.onSuccess;
    window.dispatchEvent(new CustomEvent('authGateSuccess'));
    if (typeof onSuccess === 'function') onSuccess();
    // The host may keep the gate mounted (e.g. it rejects a non-admin login and
    // offers sign-out). Reset the submitted form so it is usable again; if the
    // host unmounted the gate in the meantime, there is nothing to render.
    if (embedded === current && authConfig && !isSubmitting) renderAuthUI(current.container);
  }

  function hideGate() {
    invalidateFramedAttempt();
    if (embedded) {
      embedded.container.textContent = '';
      embedded.container.classList.remove('ag-embedded');
      embedded = null;
      return;
    }
    var root = document.getElementById(ROOT_ID);
    if (!root) return;
    root.classList.add('ag-fade-out');
    setTimeout(function () {
      root.classList.add('ag-hidden');
      root.classList.remove('ag-overlay');
      root.textContent = '';
      isOverlayMode = false;
    }, 200);
  }

  // =========================================================================
  // Rendering — uses safe DOM construction with escaped values
  // =========================================================================

  function renderLoading(root) {
    // Build loading UI via DOM API
    var card = createElement('div', 'ag-card');
    var wrap = createElement('div', 'ag-loading');
    wrap.setAttribute('role', 'status');
    wrap.setAttribute('aria-live', 'polite');
    wrap.appendChild(createElement('div', 'ag-loading-spinner'));
    var text = createElement('div', 'ag-loading-text');
    text.textContent = t('loading');
    wrap.appendChild(text);
    card.appendChild(wrap);
    root.textContent = '';
    root.appendChild(card);
  }

  function renderError(root, message) {
    var card = createElement('div', 'ag-card');
    if (!embedded) card.appendChild(buildHeader());

    var errDiv = createElement('div', 'ag-error');
    errDiv.setAttribute('role', 'alert');
    errDiv.textContent = message;
    card.appendChild(errDiv);

    var retryBtn = createElement('button', 'ag-btn ag-btn-primary');
    retryBtn.textContent = t('retry');
    retryBtn.addEventListener('click', function () {
      if (embedded) {
        showGate({ container: embedded.container, onSuccess: embedded.onSuccess });
        return;
      }
      checkAuthAndDecide();
    });
    card.appendChild(retryBtn);

    root.textContent = '';
    root.appendChild(card);
  }

  function buildHeader() {
    var appName = (gateUI && gateUI.appName) || 'iHub Apps';
    var logoUrl = gateUI && gateUI.logoUrl;

    var header = createElement('div', 'ag-header');

    // Close button (only in overlay mode)
    if (isOverlayMode) {
      var closeBtn = createElement('button', 'ag-close-btn');
      closeBtn.setAttribute('type', 'button');
      closeBtn.setAttribute('aria-label', t('close', 'Close'));
      closeBtn.textContent = '\u00D7'; // × symbol
      closeBtn.addEventListener('click', function () {
        hideGate();
      });
      header.appendChild(closeBtn);
    }

    // Logo — use configured logo or fall back to app icon
    // Prepend base path for root-relative logo URLs so they work behind a subpath proxy,
    // unless the URL already starts with it (same rule as utils/assetUrl.js).
    var packagedLogo = logoUrl ? packageAssetUrl(logoUrl) : null;
    var hasBase =
      SERVER_BASE !== '' &&
      (logoUrl === SERVER_BASE || (logoUrl || '').indexOf(SERVER_BASE + '/') === 0);
    if (packagedLogo) {
      logoUrl = packagedLogo;
    } else if (logoUrl && logoUrl.charAt(0) === '/' && logoUrl.charAt(1) !== '/' && !hasBase) {
      logoUrl = SERVER_BASE + logoUrl;
    }
    var logoDiv = createElement('div', 'ag-logo');
    var img = document.createElement('img');
    img.src =
      logoUrl ||
      packageAssetUrl('/icons/apps-svg-logo.svg') ||
      SERVER_BASE + '/icons/apps-svg-logo.svg';
    img.alt = '';
    logoDiv.appendChild(img);
    header.appendChild(logoDiv);

    var h1 = document.createElement('h1');
    h1.className = 'ag-app-name';
    h1.textContent = appName;
    header.appendChild(h1);

    var sub = document.createElement('p');
    sub.className = 'ag-subtitle';
    sub.textContent = t('signIn');
    header.appendChild(sub);

    return header;
  }

  function renderAuthUI(root) {
    if (!authConfig || !authConfig.authMethods) {
      renderError(root, t('serverError'));
      return;
    }

    var methods = authConfig.authMethods;
    // Embedded as <ihub-app> in a host page: no OIDC or Windows sign-in, they
    // would send the host's page to the provider.
    var canNavigate = !window.__AUTH_GATE_ELEMENT__;
    var hasOidc =
      canNavigate &&
      methods.oidc &&
      methods.oidc.enabled &&
      methods.oidc.providers &&
      methods.oidc.providers.length > 0;
    var hasNtlm = canNavigate && methods.ntlm && methods.ntlm.enabled;
    var hasLocal = methods.local && methods.local.enabled;
    var hasLdap = methods.ldap && methods.ldap.enabled;
    var hasUsernamePassword = hasLocal || hasLdap;

    // Count auth method groups for separator logic
    var methodCount = (hasOidc ? 1 : 0) + (hasNtlm ? 1 : 0) + (hasUsernamePassword ? 1 : 0);

    // When primary auth mode is local or LDAP, show username/password first
    var isLocalPrimary = authConfig.authMode === 'local' || authConfig.authMode === 'ldap';

    var card = createElement('div', 'ag-card');
    if (!embedded) card.appendChild(buildHeader());

    // Error message
    if (currentError) {
      var errDiv = createElement('div', 'ag-error');
      errDiv.setAttribute('role', 'alert');
      errDiv.textContent = currentError;
      card.appendChild(errDiv);
    }

    // A sign-in popup is open: the person finishes it there.
    if (framedPending) {
      var pendingDiv = createElement('div', 'ag-info');
      pendingDiv.setAttribute('role', 'status');
      pendingDiv.textContent = t('signInInProgress');
      card.appendChild(pendingDiv);
    }

    // Helper: append OIDC provider buttons
    function appendOidcSection() {
      if (!hasOidc) return;
      methods.oidc.providers.forEach(function (provider) {
        var btn = createElement('button', 'ag-btn ag-btn-outline');
        var icon = createElement('span', 'ag-btn-icon');
        icon.textContent = getProviderIcon(provider.name);
        btn.appendChild(icon);
        btn.appendChild(document.createTextNode(provider.displayName || provider.name));
        btn.addEventListener('click', function () {
          handleOidcLogin(provider.name);
        });
        card.appendChild(btn);
      });
    }

    // Helper: append NTLM button
    function appendNtlmSection() {
      if (!hasNtlm) return;
      var ntlmBtn = createElement('button', 'ag-btn ag-btn-outline');
      var ntlmIcon = createElement('span', 'ag-btn-icon');
      ntlmIcon.textContent = '\uD83D\uDD12'; // lock icon
      ntlmBtn.appendChild(ntlmIcon);
      ntlmBtn.appendChild(document.createTextNode(t('windowsAuth')));
      if (methods.ntlm.domain) {
        var domainHint = createElement('span', 'ag-domain-hint');
        domainHint.textContent = '(' + methods.ntlm.domain + ')';
        ntlmBtn.appendChild(domainHint);
      }
      ntlmBtn.addEventListener('click', handleNtlmLogin);
      card.appendChild(ntlmBtn);
    }

    // Default order: prepend OIDC and NTLM before username/password.
    // When local/LDAP is primary AND username/password is available, those sections
    // are appended after the username/password block instead (see below).
    if (!isLocalPrimary || !hasUsernamePassword) {
      if (hasOidc) {
        appendOidcSection();
        if (methodCount > 1) {
          card.appendChild(buildDivider());
        }
      }

      // NTLM second (default order)
      if (hasNtlm) {
        appendNtlmSection();
        if (hasUsernamePassword) {
          card.appendChild(buildDivider());
        }
      }
    }

    // Username/Password Auth
    if (hasUsernamePassword) {
      if (hasLocal && hasLdap && !selectedAuthMethod) {
        // Method selection
        var localBtn = createElement('button', 'ag-btn ag-btn-outline');
        var localIcon = createElement('span', 'ag-btn-icon');
        localIcon.textContent = '\uD83D\uDD11'; // key icon
        localBtn.appendChild(localIcon);
        localBtn.appendChild(document.createTextNode(t('localAuth')));
        localBtn.addEventListener('click', function () {
          selectedAuthMethod = 'local';
          currentError = null;
          renderAuthUI(root);
        });
        card.appendChild(localBtn);

        var ldapBtn = createElement('button', 'ag-btn ag-btn-outline');
        var ldapIcon = createElement('span', 'ag-btn-icon');
        ldapIcon.textContent = '\uD83C\uDFE2'; // office icon
        ldapBtn.appendChild(ldapIcon);
        ldapBtn.appendChild(document.createTextNode(t('ldapAuth')));
        ldapBtn.addEventListener('click', function () {
          selectedAuthMethod = 'ldap';
          currentError = null;
          renderAuthUI(root);
        });
        card.appendChild(ldapBtn);
      } else {
        // Login form
        var authMethod = selectedAuthMethod || (hasLocal ? 'local' : 'ldap');

        // Back button
        if (selectedAuthMethod && hasLocal && hasLdap) {
          var backBtn = createElement('button', 'ag-btn-link');
          backBtn.textContent = '\u2190 ' + t('backToMethods');
          backBtn.addEventListener('click', function () {
            selectedAuthMethod = null;
            currentError = null;
            renderAuthUI(root);
          });
          card.appendChild(backBtn);
        }

        var form = document.createElement('form');
        form.id = 'ag-login-form';

        // LDAP provider dropdown
        if (authMethod === 'ldap' && methods.ldap.providers && methods.ldap.providers.length > 1) {
          var providerGroup = createElement('div', 'ag-form-group');
          var providerLabel = createElement('label', 'ag-label');
          providerLabel.textContent = t('ldapProvider');
          providerLabel.setAttribute('for', 'ag-provider');
          providerGroup.appendChild(providerLabel);

          var select = document.createElement('select');
          select.className = 'ag-select';
          select.id = 'ag-provider';
          select.name = 'provider';

          var defaultOpt = document.createElement('option');
          defaultOpt.value = '';
          defaultOpt.textContent = t('autoDetect');
          select.appendChild(defaultOpt);

          methods.ldap.providers.forEach(function (p) {
            var opt = document.createElement('option');
            opt.value = p.name;
            opt.textContent = p.displayName || p.name;
            select.appendChild(opt);
          });
          providerGroup.appendChild(select);
          form.appendChild(providerGroup);
        }

        // Username field
        var usernameGroup = createElement('div', 'ag-form-group');
        var usernameLabel = createElement('label', 'ag-label');
        usernameLabel.textContent = t('username');
        usernameLabel.setAttribute('for', 'ag-username');
        usernameGroup.appendChild(usernameLabel);

        var usernameInput = document.createElement('input');
        usernameInput.className = 'ag-input';
        usernameInput.type = 'text';
        usernameInput.id = 'ag-username';
        usernameInput.name = 'username';
        usernameInput.placeholder = t('usernamePlaceholder');
        usernameInput.required = true;
        usernameInput.autocomplete = 'username';
        // Pre-fill from the remembered username when "Remember me" was used.
        var rememberedUsername = getRememberedUsername();
        if (rememberedUsername) {
          usernameInput.value = rememberedUsername;
        }
        usernameGroup.appendChild(usernameInput);
        form.appendChild(usernameGroup);

        // Password field
        var passwordGroup = createElement('div', 'ag-form-group');
        var passwordLabel = createElement('label', 'ag-label');
        passwordLabel.textContent = t('password');
        passwordLabel.setAttribute('for', 'ag-password');
        passwordGroup.appendChild(passwordLabel);

        var passwordInput = document.createElement('input');
        passwordInput.className = 'ag-input';
        passwordInput.type = 'password';
        passwordInput.id = 'ag-password';
        passwordInput.name = 'password';
        passwordInput.placeholder = t('passwordPlaceholder');
        passwordInput.required = true;
        passwordInput.autocomplete = 'current-password';
        passwordGroup.appendChild(passwordInput);
        form.appendChild(passwordGroup);

        // Remember me — pre-fills the username on the next visit (checked by default)
        var rememberGroup = createElement('div', 'ag-checkbox-row');
        var rememberInput = document.createElement('input');
        rememberInput.className = 'ag-checkbox';
        rememberInput.type = 'checkbox';
        rememberInput.id = 'ag-remember';
        rememberInput.name = 'rememberMe';
        rememberInput.checked = true;
        var rememberLabel = createElement('label', 'ag-checkbox-label');
        rememberLabel.setAttribute('for', 'ag-remember');
        rememberLabel.textContent = t('rememberMe');
        rememberGroup.appendChild(rememberInput);
        rememberGroup.appendChild(rememberLabel);
        form.appendChild(rememberGroup);

        // Submit button
        var submitBtn = createElement('button', 'ag-btn ag-btn-primary');
        submitBtn.type = 'submit';
        submitBtn.id = 'ag-submit-btn';
        submitBtn.textContent = t('signIn');
        form.appendChild(submitBtn);

        form.addEventListener('submit', function (e) {
          e.preventDefault();
          handleFormSubmit(root);
        });

        card.appendChild(form);

        // Demo accounts
        // The server sends them only while they are listed, each with the
        // password this installation generated or was given on first start.
        var demoAccounts = (hasLocal && methods.local.demoAccounts) || [];
        if (demoAccounts.length && methods.local.showDemoAccounts && authMethod === 'local') {
          var demo = createElement('div', 'ag-demo');
          var heading = document.createElement('div');
          heading.textContent = t('demoAccounts');
          demo.appendChild(heading);
          for (var i = 0; i < demoAccounts.length; i++) {
            var line = document.createElement('div');
            line.appendChild(document.createTextNode(demoAccounts[i].username + ' / '));
            var secret = createElement('code', 'ag-demo-password');
            secret.textContent = demoAccounts[i].password;
            line.appendChild(secret);
            demo.appendChild(line);
          }
          card.appendChild(demo);
        }

        // Auto-focus: jump to the password when the username was pre-filled
        // from "Remember me", otherwise focus the username field.
        setTimeout(function () {
          if (usernameInput.value && passwordInput) {
            passwordInput.focus();
          } else {
            usernameInput.focus();
          }
        }, 50);
      }
    }

    // When local/LDAP is primary: append NTLM and OIDC AFTER the username/password section
    if (isLocalPrimary && hasUsernamePassword) {
      if (hasNtlm) {
        card.appendChild(buildDivider());
        appendNtlmSection();
      }
      if (hasOidc) {
        card.appendChild(buildDivider());
        appendOidcSection();
      }
    }

    // No auth methods
    if (!hasOidc && !hasNtlm && !hasUsernamePassword) {
      var noAuth = createElement('div', '');
      noAuth.style.textAlign = 'center';
      noAuth.style.color = 'var(--ag-text-secondary)';
      noAuth.style.padding = '20px 0';
      var p1 = document.createElement('p');
      p1.textContent = t(canNavigate ? 'noAuthMethods' : 'signInOnServer');
      noAuth.appendChild(p1);
      var p2 = document.createElement('p');
      p2.textContent = canNavigate ? t('contactAdmin') : SERVER_BASE;
      p2.style.fontSize = '13px';
      p2.style.marginTop = '8px';
      noAuth.appendChild(p2);
      card.appendChild(noAuth);
    }

    root.textContent = '';
    root.appendChild(card);
  }

  // =========================================================================
  // Login Handlers
  // =========================================================================

  function handleFormSubmit(root) {
    if (isSubmitting) return;

    var usernameEl = root.querySelector('#ag-username');
    var passwordEl = root.querySelector('#ag-password');
    var providerEl = root.querySelector('#ag-provider');
    var rememberEl = root.querySelector('#ag-remember');

    var username = usernameEl ? usernameEl.value.trim() : '';
    var password = passwordEl ? passwordEl.value : '';
    var provider = providerEl ? providerEl.value : '';
    // Default to remembering when the checkbox isn't rendered (mirrors the
    // checked-by-default behavior of the form).
    var rememberMe = rememberEl ? rememberEl.checked : true;

    if (!username || !password) return;

    isSubmitting = true;
    currentError = null;

    // Update button to loading state
    var submitBtn = root.querySelector('#ag-submit-btn');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '';
      var spinner = createElement('span', 'ag-spinner');
      submitBtn.appendChild(spinner);
      submitBtn.appendChild(document.createTextNode(t('signingIn')));
    }

    // Disable inputs
    setFormDisabled(root, true);

    var authMethod =
      selectedAuthMethod ||
      (authConfig.authMethods.local && authConfig.authMethods.local.enabled ? 'local' : 'ldap');
    var endpoint = authMethod === 'local' ? '/auth/local/login' : '/auth/ldap/login';
    var body = { username: username, password: password };
    if (authMethod === 'ldap' && provider) {
      body.provider = provider;
    }

    postLogin(endpoint, body)
      .then(function (data) {
        isSubmitting = false;

        if (data.user) {
          // Token is set as HTTP-only cookie by the server for security (XSS protection)
          // Store token in localStorage only if provided (for backward compatibility)
          if (data.token) {
            storeToken(data.token);
          }
          currentError = null;

          // Persist (or clear) the remembered username per the checkbox.
          saveRememberedUsername(rememberMe ? username : '');

          // Clean ?logout=true from URL so the app doesn't think we just logged out
          cleanUrlParams(['logout']);

          if (embedded) {
            finishEmbedded();
            return;
          }

          // Dispatch success event so React app refreshes its auth state
          window.dispatchEvent(new CustomEvent('authGateSuccess'));

          if (root.classList.contains('ag-overlay')) {
            hideGate();
          } else {
            loadApp();
          }
        } else {
          currentError = data.detail || t('invalidCredentials');
          renderAuthUI(root);
        }
      })
      .catch(function () {
        isSubmitting = false;
        currentError = t('connectionError');
        renderAuthUI(root);
      });
  }

  function handleOidcLogin(providerName) {
    if (isFramed() && authConfig && authConfig.embedSignIn) {
      handleFramedOidcLogin(providerName);
      return;
    }
    // Store return URL
    var returnUrl = getEffectiveReturnUrl();
    try {
      sessionStorage.setItem('authReturnUrl', returnUrl);
    } catch (e) {
      /* ignore */
    }

    var url =
      API_BASE +
      '/auth/oidc/' +
      encodeURIComponent(providerName) +
      '?returnUrl=' +
      encodeURIComponent(returnUrl);
    window.location.href = url;
  }

  function handleNtlmLogin() {
    var returnUrl = getEffectiveReturnUrl();
    var url = API_BASE + '/auth/ntlm/login?returnUrl=' + encodeURIComponent(returnUrl);
    window.location.href = url;
  }

  // =========================================================================
  // Sign-in in a frame
  // =========================================================================
  //
  // An identity provider such as Microsoft Entra ID refuses to be shown in a frame, so when this
  // page is framed (iHub inside iFinder or a portal) the sign-in runs in a popup. The popup hands
  // this page a one-time code, and the verifier needed to redeem it never left this page. The
  // response to the redeem request sets the session as an HttpOnly cookie that belongs to this
  // frame: no token ever reaches script. See server/utils/embedAuth.js.

  var FRAMED_MESSAGE_KIND = 'ihub.embedAuth.code';
  var framedPrepared = null; // Promise of { verifier, challenge }
  var framedReady = null; // the same, once it has resolved, so a click can open the popup at once
  var framedPending = null; // { popup, verifier, timer, onMessage, closedSince } while a popup is open
  // Which sign-in attempt is the current one. A popup, and the redeem that follows its message,
  // belong to the gate that opened them: showing or hiding the gate starts a new count, so an
  // earlier attempt that is still on its way ends without touching the gate that is there now.
  var framedAttempt = 0;

  function isFramed() {
    try {
      return window.self !== window.top;
    } catch (e) {
      // Reading window.top can throw in a sandboxed context; such a page is framed.
      return true;
    }
  }

  function currentRoot() {
    return embedded ? embedded.container : document.getElementById(ROOT_ID);
  }

  function base64Url(bytes) {
    var binary = '';
    for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  /**
   * Make a PKCE verifier and its S256 challenge ahead of the click. A popup only opens inside
   * the click that asked for it, and hashing is asynchronous, so it is done before.
   */
  function prepareFramedSignIn() {
    if (framedPrepared) return framedPrepared;
    framedPrepared = new Promise(function (resolve, reject) {
      try {
        var bytes = new Uint8Array(32);
        window.crypto.getRandomValues(bytes);
        var verifier = base64Url(bytes);
        window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)).then(function (
          digest
        ) {
          resolve({ verifier: verifier, challenge: base64Url(new Uint8Array(digest)) });
        }, reject);
      } catch (e) {
        reject(e);
      }
    });
    framedPrepared.then(
      function (prepared) {
        framedReady = prepared;
      },
      function () {
        framedPrepared = null;
      }
    );
    return framedPrepared;
  }

  function showFramedError(message) {
    currentError = message;
    var root = currentRoot();
    if (root && authConfig) renderAuthUI(root);
  }

  function handleFramedOidcLogin(providerName, auto) {
    if (framedPending) {
      try {
        framedPending.popup.focus();
      } catch (e) {
        /* ignore */
      }
      return;
    }
    if (!authConfig || !authConfig.embedSignIn) {
      showFramedError(t('embedSignInDisabled'));
      return;
    }
    if (framedReady) {
      openFramedPopup(framedReady, providerName, auto);
      return;
    }
    prepareFramedSignIn().then(
      function (prepared) {
        openFramedPopup(prepared, providerName, auto);
      },
      function () {
        if (!auto) showFramedError(t('embedSignInUnavailable'));
      }
    );
  }

  function openFramedPopup(prepared, providerName, auto) {
    var url =
      SERVER_BASE +
      '/embed-auth/complete?challenge=' +
      encodeURIComponent(prepared.challenge) +
      (providerName ? '&provider=' + encodeURIComponent(providerName) : '');
    var popup = null;
    try {
      popup = window.open(url, 'ihub-embed-signin', 'popup=yes,width=480,height=720');
    } catch (e) {
      popup = null;
    }
    if (!popup) {
      // An automatic attempt is expected to be blocked: the button is already there.
      if (!auto) showFramedError(t('signInPopupBlocked'));
      return;
    }

    if (auto) markAutoRedirectAttempt(framedAutoRedirectKey(providerName));

    // A verifier is for one popup. Make the next one now, so that a second click opens its popup
    // at once as well.
    framedReady = null;
    framedPrepared = null;
    prepareFramedSignIn();

    var pending = {
      popup: popup,
      verifier: prepared.verifier,
      timer: null,
      onMessage: null,
      closedSince: 0,
      attempt: ++framedAttempt
    };
    pending.onMessage = function (event) {
      // The popup is a page of iHub itself: nobody else may hand this page a code.
      if (event.origin !== window.location.origin || event.source !== pending.popup) return;
      var data = event.data;
      if (!data || data.kind !== FRAMED_MESSAGE_KIND || typeof data.code !== 'string') return;
      endFramedPending();
      redeemFramedCode(data.code, pending.verifier, pending.attempt);
    };
    window.addEventListener('message', pending.onMessage);
    // A person who closes the popup has cancelled. The grace period lets a message that was posted
    // just before the popup closed itself arrive first.
    pending.timer = setInterval(function () {
      if (!pending.popup.closed) return;
      if (!pending.closedSince) {
        pending.closedSince = Date.now();
        return;
      }
      if (Date.now() - pending.closedSince > 1000) {
        endFramedPending();
        showFramedError(t('signInWindowClosed'));
      }
    }, 500);
    framedPending = pending;

    currentError = null;
    var root = currentRoot();
    if (root && authConfig) {
      renderAuthUI(root);
      // One popup at a time; the notice says what to do.
      setFormDisabled(root, true);
    }
  }

  function endFramedPending() {
    if (!framedPending) return;
    window.removeEventListener('message', framedPending.onMessage);
    clearInterval(framedPending.timer);
    framedPending = null;
  }

  /** Called when the gate is shown again or hidden: whatever sign-in attempt was running is over. */
  function invalidateFramedAttempt() {
    framedAttempt++;
    endFramedPending();
  }

  function redeemFramedCode(code, verifier, attempt) {
    // The gate this attempt belongs to may be gone by now (see framedAttempt): then the attempt
    // ends quietly, whatever the server answered.
    var current = function () {
      return attempt === framedAttempt;
    };
    fetch(API_BASE + '/auth/embed-codes/_redeem', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ code: code, codeVerifier: verifier })
    })
      .then(function (res) {
        if (!current()) return null;
        if (!res.ok) throw new Error('redeem failed');
        // A token left in localStorage would be sent in front of the new session cookie.
        removeToken();
        return fetchAuthStatus();
      })
      .then(function (data) {
        if (!data || !current()) return;
        authConfig = data;
        if (!data.authenticated) {
          // The code was accepted but the browser did not keep or send the cookie: a browser or
          // policy that blocks cookies in a frame altogether.
          showFramedError(t('embedSignInCookieBlocked'));
          return;
        }
        currentError = null;
        cleanUrlParams(['logout']);
        if (embedded) {
          finishEmbedded();
          return;
        }
        window.dispatchEvent(new CustomEvent('authGateSuccess'));
        var root = document.getElementById(ROOT_ID);
        if (root && root.classList.contains('ag-overlay')) {
          hideGate();
        } else {
          loadApp();
        }
      })
      .catch(function () {
        if (current()) showFramedError(t('signInFailed'));
      });
  }

  // Have the verifier ready by the time somebody clicks.
  if (isFramed()) prepareFramedSignIn();

  // =========================================================================
  // Auto-Redirect Logic
  // =========================================================================

  // The keys start with `autoRedirect_`, which the app clears once the user is signed in.
  function autoRedirectKey(provider) {
    return 'autoRedirect_' + provider;
  }

  function framedAutoRedirectKey(provider) {
    return 'autoRedirect_framed_' + provider;
  }

  function shouldAutoRedirect(key) {
    try {
      var last = sessionStorage.getItem(key);
      if (!last) return true;
      // Only redirect if last attempt was > 5 minutes ago
      return Date.now() - parseInt(last, 10) > 5 * 60 * 1000;
    } catch (e) {
      return true;
    }
  }

  function markAutoRedirectAttempt(key) {
    try {
      sessionStorage.setItem(key, Date.now().toString());
    } catch (e) {
      /* ignore */
    }
  }

  // Resolve the returnUrl to forward to OIDC/NTLM. If the current URL already
  // carries a returnUrl query parameter (e.g. from /api/oauth/authorize
  // redirecting to /login?returnUrl=...), preserve it so the post-auth flow
  // lands back on the original request. Otherwise falls back to the current
  // URL including its query string, so params like ?prefill=...&send=true
  // (auto-send links) survive an OIDC/NTLM round trip for logged-out users.
  // Same-origin only to avoid open-redirect via the auth provider.
  function getEffectiveReturnUrl() {
    try {
      var params = new URLSearchParams(window.location.search);
      var existing = params.get('returnUrl');
      if (existing) {
        try {
          var resolved = new URL(existing, window.location.origin);
          if (resolved.origin === window.location.origin) {
            return resolved.toString();
          }
        } catch (e) {
          /* invalid URL — fall through */
        }
      }
    } catch (e) {
      /* ignore */
    }
    return window.location.href;
  }

  // =========================================================================
  // Token Management
  // =========================================================================

  function getStoredToken() {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch (e) {
      return null;
    }
  }

  function storeToken(token) {
    try {
      localStorage.setItem(TOKEN_KEY, token);
    } catch (e) {
      /* ignore */
    }
  }

  function removeToken() {
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch (e) {
      /* ignore */
    }
  }

  function getRememberedUsername() {
    try {
      return localStorage.getItem(REMEMBERED_USERNAME_KEY) || '';
    } catch (e) {
      return '';
    }
  }

  function saveRememberedUsername(username) {
    try {
      if (username) {
        localStorage.setItem(REMEMBERED_USERNAME_KEY, username);
      } else {
        localStorage.removeItem(REMEMBERED_USERNAME_KEY);
      }
    } catch (e) {
      // Storage may be unavailable (e.g. privacy mode); silently degrade.
    }
  }

  // =========================================================================
  // Utilities
  // =========================================================================

  function cleanUrlParams(paramsToRemove) {
    var url = new URL(window.location.href);
    paramsToRemove.forEach(function (p) {
      url.searchParams.delete(p);
    });
    var clean = url.pathname + (url.search || '') + (url.hash || '');
    window.history.replaceState({}, document.title, clean);
  }

  function setFormDisabled(root, disabled) {
    var inputs = root.querySelectorAll('.ag-input, .ag-select, .ag-btn, .ag-checkbox');
    inputs.forEach(function (el) {
      el.disabled = disabled;
    });
  }

  function createElement(tag, className) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    return el;
  }

  function buildDivider() {
    var div = createElement('div', 'ag-divider');
    var span = createElement('span', 'ag-divider-text');
    span.textContent = t('or');
    div.appendChild(span);
    return div;
  }

  function getProviderIcon(name) {
    var n = (name || '').toLowerCase();
    if (n.indexOf('google') !== -1) return '\uD83D\uDD0D';
    if (n.indexOf('microsoft') !== -1 || n.indexOf('azure') !== -1) return '\uD83C\uDFE2';
    if (n.indexOf('github') !== -1) return '\uD83D\uDCBB';
    return '\uD83D\uDD11';
  }
})();
