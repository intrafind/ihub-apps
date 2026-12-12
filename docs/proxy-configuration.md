---
description: "Send iHub's outbound HTTP and HTTPS traffic through a corporate proxy, and check that it really goes through it."
audience: admin
type: how-to
---

# Proxy Configuration

This page explains how to send iHub's outbound HTTP and HTTPS traffic through a proxy, and how to
verify that it does.

## Overview

iHub Apps supports routing HTTP and HTTPS requests through a proxy server. This is useful when
your infrastructure requires all outbound connections to go through a corporate proxy.

> [!NOTE]
> This is the **outbound** proxy iHub uses for egress. It is unrelated to two
> similarly named settings: `proxyAuth` (inbound login via headers set by a
> reverse proxy, see [Authentication](external-authentication.md)) and
> `trustProxy` (how many inbound proxy hops to trust when resolving the client
> IP).

## Configuration

Proxy settings can be configured in multiple ways:

### 1. Admin UI (Recommended)

**Admin → Security → Outbound Proxy** edits the same settings without touching
any file:

- Switch proxying on or off, and set the HTTP and HTTPS proxy URLs
- Maintain the bypass list and the selective-proxy URL patterns, with invalid
  regular expressions flagged as you type
- See, per field, whether the value in effect comes from `platform.json` or from
  the environment
- Run a connectivity test against the settings on screen — saved or not — which
  reports how the URL is routed, whether the proxy itself answers, the HTTP
  status and timings, and a classified failure with a suggested next step

Saved changes take effect immediately; no restart is needed. Proxy URLs are
**encrypted at rest** in `platform.json` and the password is masked as
`***REDACTED***` everywhere it is displayed, logged or returned by the API —
leave the mask in place when saving to keep the stored password.

### 2. Platform Configuration

A fresh installation has **no `proxy` block at all** in
`contents/config/platform.json`, and nothing is proxied until you add one (or set
the environment variables below). Add it by hand, or let the admin UI write it:

```json
{
  "proxy": {
    "enabled": true,
    "http": "http://proxy.example.com:8080",
    "https": "http://proxy.example.com:8080",
    "noProxy": "localhost,127.0.0.1,.local"
  }
}
```

### 3. Environment Variables

Set the following environment variables in your `.env` file (`config.env` in the binary
distribution):

```bash
HTTP_PROXY=http://proxy.example.com:8080
HTTPS_PROXY=http://proxy.example.com:8080
NO_PROXY=localhost,127.0.0.1,.local
```

### Configuration Priority

The system checks for proxy settings in the following order:

1. Platform configuration (`platform.json`)
2. Application environment variables (`.env`, or `config.env` in the binary distribution)
3. System environment variables

A field in `platform.json` may also hold an `${ENV_VAR}` placeholder (for
example `"https": "${HTTPS_PROXY}"`), which is resolved from the environment when
the configuration is loaded. If the variable is not set, the placeholder is
**ignored** rather than used as a proxy URL, and the admin UI says so next to the
field. Placeholders survive a save from the admin UI.

## Configuration Options

### `proxy.enabled`

- **Type**: Boolean
- **Default**: `true` (and an absent `proxy` block means the same thing)
- **Description**: Master switch for all outbound requests. Set it to `false` to go
  direct even when a proxy URL is configured here **or** in the environment —
  that is the only way to ignore `HTTP_PROXY`/`HTTPS_PROXY`.

  On its own this flag proxies nothing: with no `proxy.http`, `proxy.https` or
  environment variable set, every request goes direct whether it is `true` or
  absent. **Admin → Security → Outbound Proxy** says which of the three states
  an installation is in — routed through a named proxy, no proxy in use, or
  switched off.

### `proxy.http`

- **Type**: String
- **Description**: HTTP proxy URL for HTTP requests (e.g., `http://proxy.example.com:8080`)

### `proxy.https`

- **Type**: String
- **Description**: HTTPS proxy URL for HTTPS requests (e.g., `http://proxy.example.com:8080`)

### `proxy.noProxy`

- **Type**: Comma-separated string **or** array of strings — both are accepted and
  normalized to the same list
- **Description**: Hosts that should bypass the proxy
- **Examples**:
  - `"localhost,127.0.0.1"` or `["localhost", "127.0.0.1"]` - Bypass for local addresses
  - `.example.com` - Bypass for subdomains of example.com (not `example.com` itself)
  - `*.internal.local` - Same as `.internal.local`

Entry semantics:

| Entry             | Matches                              | Does not match                  |
| ----------------- | ------------------------------------ | ------------------------------- |
| `api.example.com` | exactly that hostname                | subdomains                      |
| `.example.com`    | `api.example.com`, `a.b.example.com` | `example.com`                   |
| `*.example.com`   | same as `.example.com`               | `example.com`, `notexample.com` |

**Not supported** (unlike some `NO_PROXY` implementations): CIDR ranges
(`10.0.0.0/8`), IP ranges, `host:port` entries (`example.com:8080`), and the
catch-all `*`. To disable proxying entirely, set `proxy.enabled` to `false`.

### `proxy.urlPatterns`

- **Type**: Array of strings (regex patterns)
- **Description**: Optional allowlist of regular expressions tested against the
  address of the request as iHub writes it, cut at the first `?` or `#`
  (`https://api.openai.com/v1/chat/completions`), so without the query string
  and the fragment. A query string can hold what a user typed, such as a search, so
  it never decides the route. When the list is **empty, every URL is proxied**. When it has
  entries, **only** URLs matching at least one pattern are proxied and everything
  else goes direct.
- **Example**: `["api\\.openai\\.com", "api\\.anthropic\\.com"]`
- Patterns are compiled independently. An entry that is not a valid regular
  expression is skipped with a warning naming it, and the remaining patterns are
  still evaluated. The admin UI and the config API reject uncompilable patterns
  before they are saved.
- `noProxy` is evaluated first: a host in the bypass list goes direct even if it
  matches a pattern.

## Proxy Authentication

If your proxy requires authentication, include credentials in the proxy URL:

```json
{
  "proxy": {
    "http": "http://username:password@proxy.example.com:8080",
    "https": "http://username:password@proxy.example.com:8080"
  }
}
```

Credentials saved through the admin UI are encrypted at rest (the stored value
looks like `ENC[AES256_GCM,...]`, decrypted at runtime with the key in
`contents/.encryption-key`). A plaintext URL written by hand keeps working and is
encrypted the next time the configuration is saved from the admin UI. Passwords
are never returned by the API or written to the log in the clear; a proxy
answering `407` is reported as "the proxy requires authentication" by the
connectivity test.

## Examples

### Basic Corporate Proxy

```json
{
  "proxy": {
    "enabled": true,
    "http": "http://10.151.2.26:8080",
    "https": "http://10.151.2.26:8080",
    "noProxy": "localhost,127.0.0.1"
  }
}
```

### Proxy with Authentication

```json
{
  "proxy": {
    "enabled": true,
    "http": "http://user:pass@proxy.company.com:8080",
    "https": "http://user:pass@proxy.company.com:8080",
    "noProxy": "localhost,127.0.0.1,.internal,.local"
  }
}
```

### Selective Proxy for LLM APIs Only

```json
{
  "proxy": {
    "enabled": true,
    "https": "http://proxy.example.com:8080",
    "urlPatterns": [
      "api\\.openai\\.com",
      "api\\.anthropic\\.com",
      "generativelanguage\\.googleapis\\.com",
      "api\\.mistral\\.ai"
    ]
  }
}
```

## What Uses Proxy?

When a proxy is configured, these outbound requests go through it (subject to `noProxy` and
`urlPatterns`):

1. **LLM API requests**: OpenAI, Anthropic, Google, Mistral and other model providers
2. **Web search**: the Brave and Staan search APIs, and the SearXNG instance you configured (an instance on the internal network needs a proxy bypass)
3. **Integrations**: Jira, Entra, iFinder and other external integrations
4. **Tools**: web content extraction, screenshot tools and similar

Without a proxy, iHub uses direct connections; there is no proxy-related log output per request.

## Verify the proxy

### 1. Check what is configured

**Admin → Security → Outbound Proxy** shows the settings in effect and where each value comes from
(`platform.json` or the environment). Without the admin UI:

- Look for a top-level `proxy` block (`enabled`, `http`, `https`, `noProxy`, `urlPatterns`) in
  `contents/config/platform.json`. It is unrelated to the `proxyAuth` setting in the same file.
- Check `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` in `.env` / `config.env` and in the shell
  environment of the server process.
- Read the server log from startup. Component `HttpConfig` logs `Proxy configuration loaded` with
  the proxy URLs and the bypass list it found (passwords redacted), or `No proxy configured` if
  nothing is set anywhere.

After editing `platform.json` or the environment by hand, restart the server. Changes saved in the
admin UI apply immediately.

### 2. Run the connectivity test

**Admin → Security → Outbound Proxy → Test connectivity** probes one URL with the settings on
screen, saved or not. It reports the routing decision, whether the proxy answers, the HTTP status
and timings, and a classification with a next step (see [Admin API](#admin-api) for the list). Use
the URL of the service that fails, for example your LLM provider's API host.

### 3. Watch the requests in the log

Make a request that leaves iHub, such as a chat with a cloud model. For every outbound request,
component `HttpConfig` logs one of these `info` messages:

| Message                             | Meaning                                                                 |
| ----------------------------------- | ----------------------------------------------------------------------- |
| `Using proxy for URL`               | The request goes through the proxy (`proxyUrl`, `url`).                 |
| `Bypassing proxy for URL`           | The host is in `noProxy`; the request goes direct.                      |
| `URL does not match proxy patterns` | `urlPatterns` is set and the URL matches none; the request goes direct. |

```json
{
  "component": "HttpConfig",
  "level": "info",
  "message": "Using proxy for URL",
  "proxyUrl": "http://proxy.example.com:8080",
  "url": "https://api.openai.com/v1/chat/completions"
}
```

If the request succeeds and the log shows `Using proxy for URL`, the proxy works. A
`ConnectTimeoutError` after `Using proxy for URL` means the proxy or its allow-list is in the way;
see [Troubleshooting](#troubleshooting).

### 4. Reproduce a failing request outside iHub

To tell whether the proxy or the destination is the problem, send the same request directly and
through the proxy with `curl`, then through iHub's own code. The example uses Brave Search; the
pattern works for any integration if you swap the URL, headers and variable names.

In the running server, the Brave key comes from the credential the **Brave Search** engine
installation references (**Admin → Integrations → Web search**), or from `BRAVE_SEARCH_API_KEY`
when it references none. The engine's **Test** button runs the same live search through the
server. The commands below pass the key as an environment variable either way. Run them from the
iHub install directory (the one containing `server/`), since the last one imports a file by
relative path.

**Linux / macOS:**

```bash
# What's configured?
grep -A8 '"proxy"' contents/config/platform.json
env | grep -i _proxy

# Direct request to Brave (bypasses the proxy), the same request iHub sends
curl -sS -v --connect-timeout 10 --max-time 20 \
  -H "X-Subscription-Token: YOUR_BRAVE_API_KEY" \
  -H "Accept: application/json" \
  "https://api.search.brave.com/res/v1/web/search?q=test"

# Same request, explicitly through the proxy iHub is configured to use
curl -sS -v --connect-timeout 10 --max-time 20 \
  -x "http://your-proxy:8080" \
  -H "X-Subscription-Token: YOUR_BRAVE_API_KEY" \
  -H "Accept: application/json" \
  "https://api.search.brave.com/res/v1/web/search?q=test"

# Best fidelity: run the request through iHub's own code (same proxy
# agent, retry and SSL logic the live server uses) and print the result
BRAVE_SEARCH_API_KEY="YOUR_BRAVE_API_KEY" \
HTTPS_PROXY="http://your-proxy:8080" \
node --input-type=module -e "
import braveSearch from './server/tools/braveSearch.js';
const result = await braveSearch({ query: 'test', maxResults: 3 });
console.log(JSON.stringify(result, null, 2));
"
```

**Windows (Command Prompt):** set variables with `set NAME=value && command`, and use double
quotes, since cmd does not treat `'` as a quote character.

```bat
:: What's configured?
findstr /I "proxy" contents\config\platform.json
set | findstr /I _proxy

:: Direct request to Brave (bypasses the proxy)
curl -sS -v --connect-timeout 10 --max-time 20 -H "X-Subscription-Token: YOUR_BRAVE_API_KEY" -H "Accept: application/json" "https://api.search.brave.com/res/v1/web/search?q=test"

:: Same request, explicitly through the proxy iHub is configured to use
curl -sS -v --connect-timeout 10 --max-time 20 -x "http://your-proxy:8080" -H "X-Subscription-Token: YOUR_BRAVE_API_KEY" -H "Accept: application/json" "https://api.search.brave.com/res/v1/web/search?q=test"

:: Best fidelity: run the request through iHub's own code and print the result
set BRAVE_SEARCH_API_KEY=YOUR_BRAVE_API_KEY && set HTTPS_PROXY=http://your-proxy:8080 && node --input-type=module -e "import braveSearch from './server/tools/braveSearch.js'; const result = await braveSearch({ query: 'test', maxResults: 3 }); console.log(JSON.stringify(result, null, 2));"
```

Compare the runs:

| Result                                           | Where the problem is                                                                                                                                                          |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Direct succeeds fast, proxied hangs or times out | The proxy, or its domain allow-list.                                                                                                                                          |
| Both hang                                        | Not the proxy: check firewall, DNS and egress rules on that host.                                                                                                             |
| Both succeed                                     | The proxy is fine. Check the affected host's configuration: `proxy.noProxy` or `proxy.urlPatterns` can exclude one domain (such as Brave's) while everything else is proxied. |

### 5. Test against a local proxy (optional)

To see iHub's traffic arrive at a proxy you control, run a local one such as `mitmproxy`:

```bash
pip install mitmproxy
mitmproxy -p 8080
```

Then point iHub at it:

```json
{
  "proxy": {
    "enabled": true,
    "http": "http://localhost:8080",
    "https": "http://localhost:8080"
  }
}
```

Remove `localhost` from `noProxy` for this test, or the bypass list skips the proxy.

## Admin API

All three endpoints require admin authentication and are documented in the
OpenAPI spec under the **Admin - Proxy** tag.

| Endpoint                      | Purpose                                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------------------------- |
| `GET /api/admin/proxy/config` | The stored block, the configuration in effect, and the origin of each field. Passwords redacted.  |
| `PUT /api/admin/proxy/config` | Validate and store the block, then refresh the cache. Encrypts URLs; keeps `${ENV_VAR}` verbatim. |
| `POST /api/admin/proxy/_test` | Probe one URL. Body: `{ "url": "...", "timeoutMs": 10000, "config": { ... } }`.                   |

The test endpoint answers with the routing decision (`proxied`, `bypassed`,
`excluded`, `disabled`, `direct`), whether the proxy answered at TCP level, the
HTTP status, timings split between the proxy connection and the request, and a
`classification` with a `nextStep`:

| Classification        | Meaning                                                     |
| --------------------- | ----------------------------------------------------------- |
| `ok`                  | The target answered with a non-error status                 |
| `http_error`          | Transport worked; the target returned 4xx/5xx               |
| `proxy_unreachable`   | No TCP connection to the proxy                              |
| `proxy_auth_required` | The proxy answered `407`                                    |
| `proxy_dns_failure`   | The proxy hostname does not resolve                         |
| `dns_failure`         | The target hostname does not resolve                        |
| `tls_failure`         | Certificate verification failed                             |
| `timeout`             | No response within the timeout                              |
| `target_unreachable`  | Direct connection to the target refused                     |
| `request_failed`      | Anything else — see the server log (component `HttpConfig`) |

The test honors the SSRF allowlist: a target that resolves to a private IP is
refused unless the host is listed in `ssrf.allowedHosts` (Admin → Security →
SSRF Allowlist). It also applies the same SSL decision the real request would —
so a host covered by `ssl.ignoreInvalidCertificates` plus `ssl.domainWhitelist`
is not reported as a TLS failure the live traffic never sees, and the result says
when certificate validation was relaxed. Redirects are not followed and no
response body is fetched or returned. Passing `config` probes a draft
configuration; nothing is saved.

## Troubleshooting

The quickest check is **Admin → Security → Outbound Proxy → Test connectivity**:
it names the routing decision, whether the proxy itself answers, and what to
check next. The scenarios below are what its classifications mean in practice.

### Proxy Connection Timeout

If you see timeout errors like:

```
ConnectTimeoutError: Connect Timeout Error (attempted address: api.example.com:443)
```

Check that:

1. The proxy is reachable from the iHub host: `curl -x http://your-proxy:8080 https://api.openai.com`
2. The proxy URL is correct, and the proxy is running and accepting connections
3. Your firewall allows connections to the proxy
4. The proxy allows HTTPS through the `CONNECT` method, and does not block the target domain; some
   corporate proxies block AI API domains
5. Proxy credentials are correct (if required). URL-encode special characters in the username and
   password

Then [reproduce the request outside iHub](#4-reproduce-a-failing-request-outside-ihub) to see which
side fails.

### SSL Certificate Issues

If you encounter SSL certificate errors with your proxy, you can configure the application to skip
certificate validation for specific hosts. `ignoreInvalidCertificates` only takes effect for the
hosts listed in `domainWhitelist`; with an empty whitelist every certificate is still validated
(see [SSL Certificates](ssl-certificates.md)):

```json
{
  "ssl": {
    "ignoreInvalidCertificates": true,
    "domainWhitelist": ["llm.internal.example.com"]
  },
  "proxy": {
    "enabled": true,
    "https": "http://proxy.example.com:8080"
  }
}
```

> [!WARNING]
> Only use `ignoreInvalidCertificates` in development or when you trust your proxy server.

### Debugging Proxy Issues

The per-request `HttpConfig` messages in [Watch the requests in the log](#3-watch-the-requests-in-the-log)
show the routing decision for every URL. For protocol-level detail, start the server with Node.js
debug output:

```bash
NODE_DEBUG=http,https,fetch node server/server.js
```

## Security Notes

1. **Credentials in configuration:** proxy URLs saved through the admin UI are encrypted; still
   restrict file permissions on `platform.json` and `contents/.encryption-key`.
2. **Environment variables:** an alternative to keeping proxy credentials in `platform.json` at
   all, either directly or through an `${ENV_VAR}` placeholder.
3. **Certificate checks:** relax them only for whitelisted hosts you trust, see
   [SSL Certificate Issues](#ssl-certificate-issues).
4. **Proxy logs:** the proxy can log all traffic that passes through it, including API requests.
