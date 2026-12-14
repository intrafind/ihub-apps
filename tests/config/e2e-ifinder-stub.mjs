// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
/**
 * A stand-in for iFinder's web UI, for the walkthrough and end-to-end tests of
 * the iFinder search page (`/search`). It is not the iFinder UI: it serves the
 * same files the real one does and behaves like it at the edges iHub relies on.
 *
 * - `GET /js/entrypoint.js`: a script that defines `window.IFS.initClient` and
 *   the elements `<ifs-app-bar>` (the app buttons, fixed to the window's left
 *   edge with `<body>` padded for it, as iFinder's stylesheet does) and
 *   `<ifs-app-main>` (a search field and the results), as the iFinder
 *   searchbar bundle does. Each request asks the
 *   `jwtTokenProvider` iHub passed for a token and sends it as a bearer token.
 * - `GET /js/entrypoint.css`, `GET /configs/config.json`.
 * - `GET /internal-api/v2/search?query=…`: checks the bearer token the way
 *   iFinder does in the keyless setup (signature against iHub's
 *   `/.well-known/jwks.json`, issuer, expiry) and answers who it signed in
 *   and three made-up documents. A missing or bad token gets 401.
 * - CORS for any origin, as iFinder's `searchbar.api.cors.whitelist` allows
 *   iHub's address.
 */
import http from 'node:http';
import crypto from 'node:crypto';

const ENTRYPOINT = `
(function () {
  var script = document.currentScript;
  var css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = script.dataset.location || new URL('/js/entrypoint.css', script.src).href;
  document.head.appendChild(css);

  var options = null;
  var listeners = [];

  function query() {
    return new URLSearchParams(window.location.search).get('searchTerm') || '';
  }

  function search(term) {
    return options.callbacks.jwtTokenProvider().then(function (token) {
      return fetch(options.customConfig['ajax.baseUrl'] + 'internal-api/v2/search?query=' +
        encodeURIComponent(term), {
        mode: 'cors',
        credentials: options.withCredentials ? 'include' : 'omit',
        headers: { Authorization: 'Bearer ' + token }
      });
    }).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    });
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  }

  // Like iFinder's app bar: a column of app buttons, fixed at the window's
  // left edge (along the bottom on a phone); see STYLES.
  class AppBar extends HTMLElement {
    connectedCallback() {
      this.replaceChildren();
      var nav = el('nav', 'ifs-stub-apps');
      nav.setAttribute('aria-label', 'iFinder apps');
      var home = el('a', 'ifs-stub-app', 'iF');
      home.href = window.location.pathname;
      home.setAttribute('aria-label', 'iFinder home');
      home.setAttribute('data-testid', 'ifinder-app-bar-home');
      nav.append(home);
      this.append(nav);
    }
  }

  // The search field and the results, as iFinder's main view holds them.
  class AppMain extends HTMLElement {
    connectedCallback() {
      var self = this;
      this.replaceChildren();
      var form = el('form', 'ifs-stub-bar');
      form.setAttribute('role', 'search');
      var brand = el('span', 'ifs-stub-brand', 'iFinder');
      var input = el('input', 'ifs-stub-input');
      input.type = 'search';
      input.name = 'searchTerm';
      input.placeholder = 'Search in iFinder';
      input.setAttribute('aria-label', 'Search in iFinder');
      input.value = query();
      var button = el('button', 'ifs-stub-button', 'Search');
      button.type = 'submit';
      form.append(brand, input, button);
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        // The searchbar keeps the view in the query string and leaves the path alone.
        window.history.pushState(null, '', window.location.pathname + '?app=app-search&searchTerm=' +
          encodeURIComponent(input.value));
        listeners.forEach(function (listener) { listener(input.value); });
      });
      this.results = el('div', 'ifs-stub-results');
      this.append(form, this.results);
      this.listener = function (term) { self.show(term); };
      listeners.push(this.listener);
      this.show(query());
    }
    disconnectedCallback() {
      listeners = listeners.filter(function (listener) { return listener !== this.listener; }, this);
    }
    show(term) {
      var results = this.results;
      results.replaceChildren(el('p', 'ifs-stub-status', 'Searching…'));
      search(term).then(function (result) {
        var who = el('p', 'ifs-stub-user', 'Signed in to iFinder as ' + result.user);
        who.setAttribute('data-testid', 'ifinder-user');
        var heading = el('h2', 'ifs-stub-heading', term ? result.hits.length + (result.hits.length === 1 ? ' result' : ' results') + ' for "' + term + '"' : 'Recent documents');
        var list = el('ul', 'ifs-stub-hits');
        result.hits.forEach(function (hit) {
          var item = el('li', 'ifs-stub-hit');
          item.append(el('strong', '', hit.title), el('span', '', hit.source), el('p', '', hit.snippet));
          list.append(item);
        });
        results.replaceChildren(who, heading, list);
      }, function (error) {
        results.replaceChildren(el('p', 'ifs-stub-error', 'iFinder refused the request: ' + error.message));
      });
    }
  }

  window.IFS = {
    initClient: function (clientOptions) {
      options = clientOptions;
      return fetch(clientOptions.configurl, { mode: 'cors', credentials: 'omit' }).then(function () {
        if (!customElements.get('ifs-app-bar')) customElements.define('ifs-app-bar', AppBar);
        if (!customElements.get('ifs-app-main')) customElements.define('ifs-app-main', AppMain);
      });
    }
  };
})();
`;

const STYLES = `
:root {
  --ifs-primary-color: #0f4c81;
  --ifs-font-color__standard: #1f2937;
  --ifs-font-color__light: #475569;
  --ifs-font-color__lightest: #64748b;
  --ifs-border-color: #e5e7eb;
  --ifs-control-border-color: #cbd5e1;
  --ifs-page-color-background: #fff;
  --ifs-font__standard: system-ui, sans-serif;
  --ifs-border-radius: 6px;
  --ifs-stub-button-color: var(--ifs-primary-color);
  --ifs-app-bar-width: 72px;
}
/* iFinder's app bar rules, which assume a page of iFinder's own: fixed to the
   window, and <body> padded to make room for it. */
ifs-app-bar { position: fixed; left: 0; bottom: 0; z-index: 5; width: 100vw; height: 56px; background: #f3f4f6; border-top: 1px solid var(--ifs-border-color); }
@media (min-width: 480px) {
  body:has(ifs-app-bar) { padding-left: var(--ifs-app-bar-width); }
  ifs-app-bar { top: 0; height: 100vh; width: var(--ifs-app-bar-width); border-top: 0; border-right: 1px solid var(--ifs-border-color); }
}
.ifs-stub-apps { display: flex; justify-content: center; padding: 8px; }
.ifs-stub-app { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 8px; background: var(--ifs-primary-color); color: #fff; font: 700 14px var(--ifs-font__standard); text-decoration: none; }
.ifs-stub-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 16px 24px; border-bottom: 1px solid var(--ifs-border-color); font-family: var(--ifs-font__standard); background: var(--ifs-page-color-background); }
.ifs-stub-brand { font-weight: 700; color: var(--ifs-primary-color); font-size: 18px; }
.ifs-stub-input { flex: 1; min-width: 0; max-width: 640px; padding: 8px 12px; border: 1px solid var(--ifs-control-border-color); border-radius: var(--ifs-border-radius); font-size: 15px; }
.ifs-stub-button { padding: 8px 16px; background: var(--ifs-stub-button-color); color: #fff; border: 0; border-radius: var(--ifs-border-radius); font-size: 15px; }
ifs-app-main { display: block; min-height: 100vh; font-family: var(--ifs-font__standard); color: var(--ifs-font-color__standard); background: var(--ifs-page-color-background); }
.ifs-stub-results { padding: 16px 24px; }
.ifs-stub-user { font-size: 13px; color: var(--ifs-font-color__light); margin: 0 0 12px; }
.ifs-stub-heading { font-size: 16px; font-weight: 600; margin: 0 0 12px; }
.ifs-stub-hits { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; max-width: 760px; }
.ifs-stub-hit { border: 1px solid var(--ifs-border-color); border-radius: 8px; padding: 12px 16px; }
.ifs-stub-hit strong { display: block; color: var(--ifs-primary-color); }
.ifs-stub-hit span { font-size: 12px; color: var(--ifs-font-color__lightest); }
.ifs-stub-hit p { margin: 6px 0 0; font-size: 14px; }
`;

const HITS = [
  {
    title: 'Travel expense policy 2026',
    source: 'SharePoint · HR',
    snippet: 'Rules for booking trains and flights, the daily allowances and how to file a claim.'
  },
  {
    title: 'Onboarding checklist for new employees',
    source: 'Confluence · People',
    snippet: 'What to prepare before the first day, the accounts to request and who to meet.'
  },
  {
    title: 'Q3 project status report',
    source: 'File share · PMO',
    snippet: 'Milestones reached, the open risks and the budget forecast for the next quarter.'
  }
];

function base64urlJson(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

/**
 * Verify an RS256 token against iHub's JWKS and the issuer iFinder trusts.
 * Returns its claims or throws.
 * @param {string} token
 * @param {string} ihubUrl
 * @param {string} issuer
 */
async function verify(token, ihubUrl, issuer) {
  const [head, body, signature] = String(token).split('.');
  if (!head || !body || !signature) throw new Error('not a JWT');
  const header = base64urlJson(head);
  const claims = base64urlJson(body);
  if (header.alg !== 'RS256') throw new Error(`unexpected alg ${header.alg}`);
  const response = await fetch(`${ihubUrl}/.well-known/jwks.json`);
  const { keys = [] } = await response.json();
  const jwk = keys.find(key => key.kid === header.kid) || keys[0];
  if (!jwk) throw new Error('no key at the JWKS endpoint');
  const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const valid = crypto.verify(
    'RSA-SHA256',
    Buffer.from(`${head}.${body}`),
    key,
    Buffer.from(signature, 'base64url')
  );
  if (!valid) throw new Error('bad signature');
  if (claims.iss !== issuer) throw new Error(`unexpected issuer ${claims.iss}`);
  if (!claims.exp || claims.exp * 1000 < Date.now()) throw new Error('expired');
  return claims;
}

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
}

/**
 * Start the stand-in.
 * @param {{port: number, ihubUrl: string, issuer?: string}} options - `ihubUrl` is
 *   where the stand-in fetches iHub's JWKS from; `issuer` the `iss` it accepts
 *   (iHub's default issuer unless set)
 * @returns {Promise<{url: string, requests: Array<{path: string, user: string|null}>, close: () => Promise<void>}>}
 */
export async function startIFinderStub({ port, ihubUrl, issuer = 'ihub-apps' }) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    cors(req, res);
    const url = new URL(req.url, `http://localhost:${port}`);
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }
    if (url.pathname === '/js/entrypoint.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(ENTRYPOINT);
      return;
    }
    if (url.pathname === '/js/entrypoint.css') {
      res.writeHead(200, { 'Content-Type': 'text/css' }).end(STYLES);
      return;
    }
    if (url.pathname === '/configs/config.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
      return;
    }
    if (url.pathname === '/internal-api/v2/search') {
      const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      try {
        const claims = await verify(token, ihubUrl, issuer);
        requests.push({ path: url.pathname, user: claims.sub });
        const term = (url.searchParams.get('query') || '').toLowerCase();
        const hits = term
          ? HITS.filter(hit => `${hit.title} ${hit.snippet}`.toLowerCase().includes(term))
          : HITS;
        res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ user: claims.sub, hits: hits.length ? hits : HITS.slice(0, 1) }));
      } catch (error) {
        requests.push({ path: url.pathname, user: null });
        res.writeHead(401, { 'Content-Type': 'text/plain' }).end(error.message);
      }
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise(resolve => server.close(() => resolve()))
  };
}
