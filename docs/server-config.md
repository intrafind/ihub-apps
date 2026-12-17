---
description: "Command-line options and environment variables for running the iHub server."
audience: admin
type: reference
---

# Server Configuration

This section covers environment variables and options for running the iHub Apps server.

## Automatic Configuration Setup

**New Feature**: iHub Apps automatically creates default configuration files when the server starts for the first time!

### How It Works

1. **First Startup Detection**: Server checks if the `CONTENTS_DIR` is empty or doesn't exist
2. **Automatic Copy**: If empty, copies the entire default configuration from `server/defaults`
3. **Demo passwords**: The demo accounts `admin` and `user` ship without a password. The server generates a random one for each and writes them to `contents/demo-credentials.txt` (on Linux and macOS readable by the server's user only; on Windows it takes the folder's permissions); the log names the file. While `localAuth.showDemoAccounts` is on, the login page shows them too. Change the passwords under **Admin → Users** before others can reach iHub.
4. **Ready to Use**: Server continues startup with the new configuration files
5. **Subsequent Startups**: Setup is skipped when configuration already exists

### Benefits

- ✅ **Zero Configuration**: No manual setup required for new installations
- ✅ **Consistent Defaults**: All deployments start with the same baseline
- ✅ **Non-Destructive**: Never overwrites existing configuration files
- ✅ **Environment Agnostic**: Works in development, production, and packaged binaries

### Custom Contents Directory

The automatic setup respects your `CONTENTS_DIR` setting:

```bash
# Server will auto-setup in custom directory
CONTENTS_DIR=/path/to/my-config npm run dev
```

### Console Output

**First startup:**
```
🔍 Checking if initial setup is required...
📦 Contents directory is empty, performing initial setup...
📋 Copying default configuration to contents
✅ Default configuration copied successfully
```

**Subsequent startups:**
```
🔍 Checking if initial setup is required...
✅ Contents directory already exists, skipping initial setup
```

## Environment Variables

The server reads settings from the environment or a `.env` file such as `config.env`.

| Variable                   | Description                                                       | Default                                          |
| -------------------------- | ----------------------------------------------------------------- | ------------------------------------------------ |
| `PORT`                     | Port the HTTP server listens on                                   | `3000`                                           |
| `HOST`                     | Host interface to bind to. Use `0.0.0.0` to listen on all interfaces (recommended), then access via `localhost` or `127.0.0.1` in your browser. **Never access via `http://0.0.0.0:*` as browsers will reject cookies.** | `0.0.0.0`                                        |
| `NODE_ENV`                 | Runtime environment (`development`, `production`, `test`). Affects cookie security flags, debug logging, and cache TTLs. | – |
| `REQUEST_TIMEOUT`          | LLM request timeout in milliseconds                               | `300000`                                         |
| `LLM_TRANSIENT_RETRIES`    | How often a transient provider failure (429, 5xx, network) is retried with backoff before an LLM call fails. `WORKFLOW_LLM_TRANSIENT_RETRIES` is still honoured. | `3`                                              |
| `LLM_CONNECT_TIMEOUT_MS`   | Longest a provider call waits for its connection (DNS, TCP, TLS) before failing as unreachable, per attempt. The time the model takes to its first chunk and time queued in the per-model throttle do not count. `0` disables it. Overridable per installation via `llm.connectTimeoutMs` in `platform.json` (Admin → Models → Providers), per provider and per model via `connectTimeoutMs`. See [Stream deadlines](llm-client.md#stream-deadlines). | `30000` |
| `LLM_STREAM_IDLE_TIMEOUT_MS` | Longest gap between two chunks of a stream that has already produced one, before the turn is ended. Armed only after the first chunk, so a model that thinks for minutes is not cut off. `0` disables it. Overridable via `llm.streamIdleTimeoutMs` (Admin → Models → Providers), a provider's and a model's `streamIdleTimeoutMs`. | `60000` |
| `UV_THREADPOOL_SIZE`       | Size of the libuv threadpool that runs DNS lookups, file I/O and crypto. iHub sets `16` when the variable is unset (Node's own default is `4`, which lets two hung DNS lookups stall every outbound request). Must come from the environment or `.env`; it is read once at startup. | `16`                                             |
| `DNS_LOOKUP_TIMEOUT_MS`    | Longest an outbound connection waits for a hostname lookup before failing with a DNS error. `0` disables the limit. See [Outbound DNS guard](llm-client.md#outbound-dns-guard). | `5000`                                           |
| `DNS_NEGATIVE_CACHE_MS`    | How long a failed or overdue hostname lookup is remembered so new requests to that host fail immediately instead of queueing another lookup. `0` disables it. | `30000`                                          |
| `LLM_DEBUG_DUMP_ALL`       | Set to `1` to write every outbound LLM request body to `contents/data/debug/llm-request/` (auth headers and URL keys redacted). Diagnostics only. | –                                                |
| `WORKERS`                  | Number of Node.js cluster workers (alias: `NUM_WORKERS`). Set to `1` to disable clustering. Unset: sized from the container memory limit, `4` without one. See [Scaling with Multiple Workers](scaling.md#sizing-from-the-container). | derived (`4` without a memory limit) |
| `NUM_WORKERS`              | Number of Node.js cluster workers (alias of `WORKERS`)            | derived (`4` without a memory limit) |
| `OPENAI_API_KEY`           | API key for OpenAI models                                         | –                                                |
| `ANTHROPIC_API_KEY`        | API key for Anthropic models                                      | –                                                |
| `MISTRAL_API_KEY`          | API key for Mistral models                                        | –                                                |
| `GOOGLE_API_KEY`           | API key for Google models                                         | –                                                |
| `OPENROUTER_API_KEY`       | API key for the shipped OpenRouter provider, used when no key is stored under **Admin → Providers** | –                                                |
| `DEFAULT_API_KEY`          | Fallback API key used when a model specific key is missing        | –                                                |
| `LOCAL_API_KEY`            | Generic API key for local models                                  | –                                                |
| `CONTENTS_DIR`             | Contents directory, absolute or relative to the installation root | `contents`                                       |
| `DATA_DIR`                 | Directory for storing application data                            | `data`                                           |
| `APP_ROOT_DIR`             | Override the application root path when running packaged binaries | –                                                |
| `NODE_EXTRA_CA_CERTS`      | PEM file with extra CA certificates to trust for outbound HTTPS. Node reads it at process start: the binaries' `config.env` works (the launcher starts the server with it), but a `.env` read by `npm start` comes too late, so set it in the environment there. See [SSL Certificates](ssl-certificates.md). | – |
| `NODE_USE_SYSTEM_CA`       | iHub trusts the operating system's certificate store by default; set to `0` to turn that off. See [SSL Certificates](ssl-certificates.md#method-1b-operating-system-certificate-store-default). | – |
| `BRAVE_SEARCH_API_KEY`     | API key of the Brave Search engine, used when the `brave` installation (**Admin → Integrations → Web search**) references no credential, or the referenced one is empty | –                                                |
| `STAAN_API_KEY`            | API key of the Staan engine, used when the `staan` installation references no credential, or the referenced one is empty | –                                                |
| `BRAVE_SEARCH_ENDPOINT`    | Custom Brave Search API endpoint                                  | `https://api.search.brave.com/res/v1/web/search` |

For Model Context Protocol (MCP) servers, see [MCP Integration](mcp-integration.md). The legacy `MCP_SERVER_URL` env var was removed; existing installs were auto-migrated by V042 into `mcpServers.json`, which V193 in turn moved into `contents/config/integrations.json` (**Admin → Integrations**).
| `HTTP_PROXY`               | HTTP proxy URL for external requests                              | –                                                |
| `HTTPS_PROXY`              | HTTPS proxy URL for external requests                             | –                                                |
| `NO_PROXY`                 | Comma-separated list of hosts that bypass the proxy               | –                                                |
| `MAGIC_PROMPT_MODEL`       | Default model for the magic prompt feature                        | `gpt-3.5-turbo`                                  |
| `MAGIC_PROMPT_PROMPT`      | Default prompt used to refine user input                          | `Improve the following prompt.`                  |
| `AUTH_MODE`                | Login flow (`proxy`, `local`, `oidc`)                             | `proxy`                                          |
| `PROXY_AUTH_ENABLED`       | Enable proxy authentication mode                                  | `false`                                          |
| `PROXY_AUTH_USER_HEADER`   | Header containing the authenticated user ID                       | `X-Forwarded-User`                               |
| `PROXY_AUTH_GROUPS_HEADER` | Optional header with comma separated group names                  | –                                                |
| `PROXY_AUTH_JWKS`          | JSON Web Key Set URL for verifying forwarded JWTs                 | –                                                |
| `PROXY_AUTH_JWT_HEADER`    | Header containing the JWT if not using `Authorization`            | `Authorization`                                  |
| `PROXY_AUTH_TRUSTED_PROXIES` | Comma-separated addresses/subnets the proxy connects from; the identity headers are used only from these. Replaces `proxyAuth.trustedProxies` (default `loopback`) | – |
| `PROXY_AUTH_SHARED_SECRET` | Secret the proxy sends in `proxyAuth.sharedSecretHeader` (default `X-Proxy-Secret`); the identity headers are used only with it | – |
| `JWT_SECRET`               | HMAC secret for signing JWTs. **Only required when `jwt.algorithm` is `HS256`.** RS256 (the default) uses auto-generated RSA key files instead. | – |
| `IHUB_DEMO_ADMIN_PASSWORD` | Password the demo account `admin` gets on first start. Without it, a random one is generated and written to `contents/demo-credentials.txt`. Ignored once the account has a password. Like a generated one, the login page shows it while **Show Demo Accounts in Login Form** is on, so don't use it for a password you want to keep secret. | random |
| `IHUB_DEMO_USER_PASSWORD`  | The same for the demo account `user`. | random |
| `JWT_PRIVATE_KEY`          | PEM-encoded RSA private key for RS256 JWT signing. Overrides the auto-generated key stored at `contents/.jwt-private-key.pem`. | – |
| `JWT_PUBLIC_KEY`           | PEM-encoded RSA public key for RS256 JWT verification. Overrides the auto-generated key stored at `contents/.jwt-public-key.pem`. | – |
| `BASE_PATH_HEADER`         | Header name used for automatic base path detection from the reverse proxy. The server reads this header to determine the deployment subpath (e.g., `/ihub`). Works automatically with both stripping and non-stripping reverse proxies. | `x-forwarded-prefix` |
| `AZURE_CLIENT_ID`          | Azure app registration client ID. Fallback for the **Entra ID directory** installation (`entra`) when its client ID field is empty; see [Tool Calling → entraPeopleSearch](tool-calling.md#entrapeoplesearch). The Office 365 storage integration does not read it. | – |
| `AZURE_CLIENT_SECRET`      | Azure app registration client secret. Fallback for the Entra ID directory installation (`entra`) when it has no client secret credential. | – |
| `AZURE_TENANT_ID`          | Azure tenant ID. Fallback for the Entra ID directory installation (`entra`) when its tenant ID field is empty. | – |
| `NO_VERSION_CHECK`         | Skip the release lookup against `api.github.com` entirely (alias: `IHUB_NO_VERSION_CHECK`). Truthy: `1`, `true`, `yes`, `on`. See [Update Procedures](INSTALLATION.md#update-procedures). | – |
| `VERSION_CHECK_TIMEOUT_MS` | Abort deadline in milliseconds for the release lookup (alias: `IHUB_VERSION_CHECK_TIMEOUT_MS`). Clamped to 500–60000. | `1000` |

The concurrency of outbound requests is configured via `requestConcurrency` in `contents/config/platform.json` (default `25` calls per model at once) and can be overridden per model (`concurrency`) or tool. If the value is omitted or below `1`, requests are not throttled.
The delay between requests can be adjusted with `requestDelayMs` in the same configuration files. A value of `0` disables the delay.

### Example: Enabling Proxy Authentication

Add a `proxyAuth` section to `platform.json`:

```json
{
  "proxyAuth": {
    "enabled": true,
    "userHeader": "X-Forwarded-User",
    "groupsHeader": "X-Forwarded-Groups",
    "jwtProviders": [
      {
        "header": "Authorization",
        "issuer": "https://login.example.com/",
        "audience": "ihub-apps",
        "jwkUrl": "https://login.example.com/.well-known/jwks.json"
      }
    ]
  }
}
```

### OpenAI-Compatible Proxy

The server exposes configured models via an OpenAI compatible API. It reuses the same authentication mechanism as the rest of the application (`proxy`, `local`, `jwt`, or `oidc`).

Authenticated requests can call `/api/inference/v1/chat/completions` and `/api/inference/v1/models` using any OpenAI compatible client. Model access is filtered based on the user's permissions.

For a complete walkthrough — setup, credential issuance, and client/SDK examples (curl, Python, JavaScript, LangChain) — see [OpenAI-Compatible API](openai-compatible-api.md).

## SSL Configuration

To enable HTTPS you must provide certificate files via environment variables:

| Variable   | Description                        |
| ---------- | ---------------------------------- |
| `SSL_KEY`  | Path to the private key file       |
| `SSL_CERT` | Path to the certificate file       |
| `SSL_CA`   | Path to an optional CA certificate |
| `SSL_PFX`  | Path to a PKCS#12 (`.pfx` / `.p12`) bundle, as an alternative to `SSL_KEY` and `SSL_CERT` |
| `SSL_PFX_PASSPHRASE` | Passphrase of the PFX file, if it has one |

When `SSL_KEY` and `SSL_CERT` (or `SSL_PFX`) are set the server starts in HTTPS mode. If both a PEM pair and `SSL_PFX` are set, the PEM files are used. For a complete walkthrough of serving iHub Apps over HTTPS — native TLS, reverse proxy termination, secure cookies, Docker, and troubleshooting — see [Running with SSL/HTTPS](ssl-https-setup.md).

### External Services with Self-Signed Certificates

If iHub Apps needs to communicate with external services using self-signed SSL certificates (such as custom LLM endpoints, internal APIs, or authentication providers), see the [SSL Certificates Guide](ssl-certificates.md) for configuration options.

## HTTP/HTTPS Proxy Configuration

iHub Apps supports routing all external HTTP/HTTPS requests through a proxy server. This is essential for corporate environments where direct internet access is restricted.

### Configuration Methods

Proxy configuration can be provided through:
1. **Admin UI** — Admin → Security → Outbound Proxy, including a connectivity
   test. See [Proxy Configuration](proxy-configuration.md).
2. **Environment Variables** (simple setups)
3. **Platform Configuration** (`contents/config/platform.json`) for advanced features

### Environment Variables

```bash
# Basic proxy configuration
HTTP_PROXY=http://proxy.company.com:8080
HTTPS_PROXY=http://proxy.company.com:8080
NO_PROXY=localhost,127.0.0.1,.local,.company.com
```

The `NO_PROXY` variable accepts:
- **Exact hostnames**: `localhost`, `api.internal.com`
- **Domain suffixes**: `.company.com` (matches all subdomains, not the bare domain)
- **Wildcard domains**: `*.internal.com` (same as `.internal.com`)

CIDR ranges, `host:port` entries and the catch-all `*` are **not** supported.

### Platform Configuration

For advanced proxy features, configure in `contents/config/platform.json`:

```json
{
  "proxy": {
    "enabled": true,
    "http": "http://proxy.company.com:8080",
    "https": "http://proxy.company.com:8080",
    "noProxy": "localhost,127.0.0.1,.local,.company.com",
    "urlPatterns": [
      ".*\\.atlassian\\.net.*",
      ".*\\.openai\\.com.*"
    ]
  }
}
```

**Configuration Options**:
- `enabled` (boolean): Enable/disable proxy globally (default when absent: `true`,
  so `HTTP_PROXY`/`HTTPS_PROXY` from the environment apply without a `proxy` block)
- `http` (string): HTTP proxy URL — an `${ENV_VAR}` placeholder is also accepted
- `https` (string): HTTPS proxy URL — same
- `noProxy` (string **or** array of strings): Bypass list, either comma-separated
  (`"localhost,.local"`) or as an array (`["localhost", ".local"]`)
- `urlPatterns` (array): Regex patterns for selective proxy (empty = all URLs), tested
  against the URL without its query string and fragment

Proxy URLs saved from the admin UI are encrypted at rest and their passwords are
redacted in API responses and logs.

### Use Cases

#### All External Traffic Through Proxy
```json
{
  "proxy": {
    "enabled": true,
    "http": "http://proxy.company.com:8080",
    "https": "http://proxy.company.com:8080",
    "noProxy": "localhost,.local"
  }
}
```

#### Proxy Only for Specific Services
```json
{
  "proxy": {
    "enabled": true,
    "https": "http://proxy.company.com:8080",
    "urlPatterns": [
      ".*\\.atlassian\\.net.*",
      ".*\\.openai\\.com.*"
    ]
  }
}
```

This configuration proxies only Atlassian (Jira) and OpenAI requests.

### What Gets Proxied

When enabled, the proxy configuration applies to:
- **LLM Providers**: OpenAI, Anthropic, Google, Mistral, custom endpoints
- **Authentication**: OIDC, OAuth2, Azure AD, LDAP
- **Integrations**: Jira, Microsoft Graph (Entra ID)
- **Tools**: Web search (Brave, Staan, SearXNG), web content extraction
- **Sources**: External URL sources, iFinder integrations

### Troubleshooting

Enable debug logging to see proxy decisions:
```bash
DEBUG=proxy node server/server.js
```

Check console output for proxy-related messages:
- `Using proxy http://proxy:8080 for URL: https://...`
- `Bypassing proxy for URL: https://localhost...`
- `URL does not match proxy patterns: https://...`


## Example

Run the production build with four workers on port 8080:

```bash
PORT=8080 HOST=127.0.0.1 WORKERS=4 npm run start:prod
```

Four workers is the default without a container memory limit (in a container,
the count and each worker's heap follow the memory limit); set `WORKERS=1` to fall back to a single
process (recommended in development because hot reloaders and breakpoints
behave badly across forked children). See
[Scaling with Multiple Workers](scaling.md) for details on the sticky-session
cluster, tuning guidance, and the limitations to be aware of.
