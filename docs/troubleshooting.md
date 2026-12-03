---
description: "Diagnose and fix common problems with installation, sign-in, models and deployment."
audience: admin
type: troubleshooting
---

# Troubleshooting

This guide helps you diagnose and resolve common issues with iHub Apps. It starts with quick fixes by symptom, for users and admins, and continues with detailed sections on installation, configuration, authentication, runtime, and deployment.

## Quick fixes by symptom

Start here when you see a problem but do not yet know the cause. Each entry lists the likely causes and fixes, and links to the detailed section or page. The error names in `code` come from the API's [error responses](error-responses.md); the message text is localized, so the wording you see may differ from the examples below.

### Sign-in fails with "Invalid credentials"

**If you are a user**

- Check the user name and password, then try again. The local and LDAP logins answer `401 Invalid credentials` when they do not match.
- If every sign-in attempt is refused with `429`, the sign-in limiter (`rateLimit.authApi`, which covers `/api/auth`, including the local and LDAP logins) has been reached for your network address. Wait for the window to pass (15 minutes in the shipped configuration) and try once more. If it keeps happening for many users, see [Everything returns 429](#everything-returns-429): a shared address behind a proxy without the right `trustProxy` is the usual cause.

**If you are an admin**

- Confirm `auth.authMode` and the enabled `auth.authMethods` in `contents/config/platform.json` match the login you expect. See [Login Failures](#login-failures).
- For local accounts, check that the entry in `users.json` has a `passwordHash`. The same section describes the rehash utility.
- For SSO, see [OIDC/SSO Authentication Problems](#oidcsso-authentication-problems). For LDAP, see [LDAP group lookup and mapping](LDAP-GROUP-LOOKUP-QUICKSTART.md#troubleshooting).

### A model is unavailable or answers with an error

**If you are a user**

- Pick another model in the model selector, or retry after a moment. Errors such as `MODEL_DISABLED` ("This model is switched off."), `MODEL_ACCESS_DENIED` ("You do not have access to this model.") and `QUOTA_EXCEEDED` ("Your usage limit is reached.") are decided by your administrator, not by a fault on your side.
- If the message says the provider could not be reached or did not answer in time (`TIMEOUT`, HTTP 504), retry later and tell your admin if it persists.

**If you are an admin**

- Check that the model has `enabled: true` in Admin → Models (a disabled model is hidden), and that the user's group lists it in `permissions.models`. See [Models](models.md) and [Permission Denied (403) Errors](#permission-denied-403-errors).
- Check the provider's API key and network reach from the server. See [Chat/LLM Request Failures](#chatllm-request-failures) and [LLM Provider Problems](#llm-provider-problems).
- If the user hit a budget, review [usage limits](usage-limits.md).

### A response stops in the middle

**If you are a user**

- Send the request again. A stream is also ended with an error when the provider stops sending data (see the deadlines below), so a cut-off answer is usually a provider problem, not a problem with your text.
- The chat also marks an answer as cut off when the provider reports that the model reached its output limit (finish reason `length`). Shorten the request or ask for the rest in a follow-up message.
- If the answer ends with "Request timed out. The operation may have taken longer than expected.", the browser got no reply to your message and the server did not confirm that it is working on it. Behind a reverse proxy the same situation can end with "A server error occurred. Please try again later." instead. Open the chat again before you send the message a second time: if the server did receive it, the answer is there or still being written. Tell your admin if it happens repeatedly.

**If you are an admin**

- The server ends a model call when the provider does not connect within 30 s (60 s for image models), does not send the first chunk within the call's `timeoutMs` (5 minutes), or is silent for 60 s between two chunks (`STREAM_IDLE_TIMEOUT`). See [Stream deadlines](llm-client.md#stream-deadlines).
- A reverse proxy in front of iHub that buffers or times out streams can also cut a response. See [Production reverse proxy guide](production-reverse-proxy-guide.md) and [Chat/LLM Request Failures](#chatllm-request-failures).
- An answer that takes longer than five minutes is not cut off by the browser. The request that sends a message is answered when the answer is complete; the browser gives it up after five minutes, and a reverse proxy may answer it with 502 or 504 before that. The browser then asks the server whether the answer is still being worked on (`GET /api/apps/{appId}/chat/{chatId}/status`) and keeps showing it. A check that fails, or gets no answer within 5 seconds, is repeated after 1, 2 and 4 seconds, so the browser decides after 27 seconds at the latest. An answer whose start the browser has already received is kept on screen in any case. Otherwise, when the server says that nothing is running or all four checks fail, the answer ends with an error text. Which one depends on how the reply was lost: "Request timed out. The operation may have taken longer than expected." when the browser gave the request up after five minutes, "A server error occurred. Please try again later." when a reverse proxy answered it with 502 or 504 (this second text is English in every language). If users report the first text, look for failed requests to `/status` in the logs of the reverse proxy. If they report the second, look there for 502 or 504 on the request that sent the message (`POST /api/apps/{appId}/chat/{chatId}`) and compare the proxy's read timeout with the [Production reverse proxy guide](production-reverse-proxy-guide.md). None of this stops the answer on the server. With the feature **Chat answers on one connection** (`chatPostStream`) the answer arrives on the request that sent the message, so there is no separate reply to lose; the browser sets no overall time limit on that connection, only a limit of 60 seconds without data.

### File upload fails

**If you are a user**

- Check the size. Each file type has its own limit (by default 20 MB for documents, 10 MB for images, 20 MB for audio, 50 MB for video). The message names the limit that applied.
- If the message says file uploads are switched off (`UPLOADS_DISABLED`) or the app shows no upload button, the app or the platform does not allow uploads. Ask your admin.

**If you are an admin**

- The app's `upload` section sets the type and `maxFileSizeMB`; see [File upload size limits](file-upload-feature.md#size-limits).
- The server also applies `platform.uploads` quotas (per file, chat, user and server; the code default for one file, `quotas.maxFileBytes`, is 25 MB) and `requestBodyLimitMB` (50 MB by default). A file refused with `413` (`UPLOAD_TOO_LARGE`, `PAYLOAD_TOO_LARGE`) usually hit one of these. See [Chat files](chat-files.md#platform-settings-platformuploads).
- A `413` with an HTML page instead of a JSON body, and no entry in the iHub log, comes from a reverse proxy in front of iHub. Images are the first to fail because nginx allows only 1 MB by default. Raise `client_max_body_size` (nginx), `proxy-body-size` (ingress-nginx; other ingress controllers have their own setting) or the equivalent of your proxy; see [Request Body Size](production-reverse-proxy-guide.md#request-body-size).

### Unexpectedly signed out

**If you are a user**

- Sign in again. A session ends when its token expires.
- If you are signed out repeatedly within a short time, tell your admin.

**If you are an admin**

- The session length is `auth.sessionTimeoutMinutes` in `platform.json`. Raise it if sessions are too short. Changes to platform and auth settings need a server restart.
- With several servers, every instance must share the same configuration and signing secret. See [Multi-server deployment](multi-server-deployment.md).
- If a client sends its own token (browser extension, Teams tab) together with the cookie, see [Authentication architecture](authentication-architecture.md) for which one wins.

### No access to an app or feature

**If you are a user**

- A `403` with `APP_ACCESS_DENIED`, `MODEL_ACCESS_DENIED` or `FORBIDDEN` means your account's groups do not include it. Ask your admin for the right group. Signing in may give you more groups than staying anonymous.

**If you are an admin**

- Check the user's groups, then the group's `permissions` (apps, models, and so on) and its `inherits` chain in `groups.json`. See [Permission Denied (403) Errors](#permission-denied-403-errors).
- If anonymous users get `401`, check `auth.anonymousAuth` in `platform.json`. See [Anonymous Authentication Issues](#anonymous-authentication-issues).

### Everything returns 429

**If you are a user**

- Wait a minute and retry. `429` means too many requests came from your network address; the response carries a `Retry-After` header.
- A `QUOTA_EXCEEDED` answer is a different thing: your token budget is used up. The **My usage** panel in the user menu shows the budget closest to its limit and when it resets; it only appears when usage data is available.

**If you are an admin**

- If the whole platform answers `429`, probes fail, or all users share one counter, follow [Everything Returns 429 / Health Probes Fail](#everything-returns-429--health-probes-fail): set `trustProxy` to your number of proxy hops and point health probes at `/api/health`.
- To change the limits, see [rate limiting](rate-limiting.md). For budgets, see [usage limits](usage-limits.md).

### Integration says sign in again

**If you are a user**

- Use the **Connect** card in the chat (it offers **Reconnect** when a connection expired or lacks a permission), or **Settings → Integrations**, and sign in at the service. Your access expired, was revoked, or lacks a permission. After a connect from the chat card, iHub continues the request that was waiting, once, without a message from you; if it waited longer than 15 minutes, or you sent another message meanwhile, it is not run and you ask again. See [Integrations](integrations.md#connections).

**If you are an admin**

- The error code is `INTEGRATION_AUTH_REQUIRED`. A connection becomes `expired` when the vendor refuses the refresh token, and `needs-reconnect` when the installation was repointed to another server or client. Users then connect again. See [Integrations](integrations.md).
- If users cannot reconnect, check the installation's OAuth client settings in Admin → Integrations, for example after the client secret was rotated. A refresh that fails because of a client problem an admin can fix keeps the tokens and reports the integration as temporarily unavailable. A scheduled run that meets this error fails with the same code and shows a **Reconnect** link.
- If the sign-in redirect fails, the browser returns with `integration_error=<code>`; the codes are listed in [Integrations](integrations.md).

---


## Table of Contents

1. [Quick fixes by symptom](#quick-fixes-by-symptom)
2. [Installation Issues](#installation-issues)
3. [Configuration Problems](#configuration-problems)
4. [Authentication Troubles](#authentication-troubles)
5. [Runtime Errors](#runtime-errors)
6. [Performance Problems](#performance-problems)
7. [Source Handlers Issues](#source-handlers-issues)
8. [LLM Provider Problems](#llm-provider-problems)
9. [Browser/Client Issues](#browserclient-issues)
10. [SSL/TLS Certificate Issues](#ssltls-certificate-issues)
11. [Docker/Deployment Issues](#dockerdeployment-issues)
12. [Development Environment](#development-environment)

---

## Installation Issues

### Node.js Version Incompatibility

**Symptoms:**
- `npm install` fails with module compatibility errors
- Syntax errors mentioning unsupported JavaScript features
- Module import/export errors

**Solution:**
```bash
# Check Node.js version
node --version

# Required: Node.js 24.15 or higher
# Install using Node Version Manager (recommended)
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.0/install.sh | bash
nvm install 24
nvm use 24
```

**Prevention:**
- Always check Node.js version requirements before installation
- Use `.nvmrc` file to lock Node.js version for consistency

### Dependency Installation Failures

**Symptoms:**
```bash
npm ERR! code EACCES
npm ERR! Error: EACCES: permission denied
```

**Solutions:**

1. **Permission Issues (Linux/macOS):**
```bash
# Fix npm permissions
sudo chown -R $(whoami) ~/.npm
sudo chown -R $(whoami) /usr/local/lib/node_modules

# Or use npm's built-in fix
npm config set prefix ~/.npm-global
export PATH=~/.npm-global/bin:$PATH
```

2. **Network/Proxy Issues:**
```bash
# Clear npm cache
npm cache clean --force

# Configure proxy if behind corporate firewall
npm config set proxy http://proxy.company.com:8080
npm config set https-proxy http://proxy.company.com:8080
```

3. **Platform-specific Dependencies:**
```bash
# Rebuild native modules
npm rebuild

# Install with platform-specific flags (M1 Mac)
npm install --platform=darwin --arch=arm64
```

### Playwright Browser Installation Issues

**Symptoms:**
- Browser tests fail with "Browser not found" errors
- Playwright commands hang or timeout

**Solution:**
```bash
# Install all browsers
npx playwright install

# Install specific browser
npx playwright install chromium

# With dependencies (Linux)
npx playwright install-deps
```

**Common Environment Variables:**
```bash
# Force browser download
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=false
export PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
```

---

## Configuration Problems

### JSON Syntax Errors

**Symptoms:**
```
❌ Failed to load: /path/to/config.json
SyntaxError: Unexpected token } in JSON at position 123
```

**Debugging Steps:**

1. **Validate JSON Syntax:**
```bash
# Use built-in Node.js validation
node -e "console.log(JSON.parse(require('fs').readFileSync('contents/config/platform.json')))"

# Use jq for better error messages
jq . contents/config/platform.json
```

2. **Common JSON Mistakes:**
- Trailing commas: `{"key": "value",}` ❌ → `{"key": "value"}` ✅
- Unquoted keys: `{key: "value"}` ❌ → `{"key": "value"}` ✅
- Single quotes: `{'key': 'value'}` ❌ → `{"key": "value"}` ✅
- Missing commas: `{"a": 1 "b": 2}` ❌ → `{"a": 1, "b": 2}` ✅

### Schema Validation Errors

**Symptoms:**
```
⚠️  Invalid source configuration for source-id: 
[
  {
    "code": "invalid_type",
    "expected": "string",
    "received": "undefined",
    "path": ["name"],
    "message": "Required"
  }
]
```

**Solutions:**

1. **App Configuration Errors:**
```json
// ❌ Missing required fields
{
  "id": "my-app"
  // Missing name, description, color, icon, system
}

// ✅ Minimum valid configuration
{
  "id": "my-app",
  "name": {"en": "My App"},
  "description": {"en": "App description"},
  "color": "#3B82F6",
  "icon": "MessageSquare",
  "system": {"en": "You are a helpful assistant"}
}
```

2. **Model Configuration Errors:**
```json
// ❌ Invalid language code
{
  "name": {
    "english": "GPT-4"  // Should be "en"
  }
}

// ✅ Correct language codes
{
  "name": {
    "en": "GPT-4",
    "de": "GPT-4",
    "es": "GPT-4"
  }
}
```

3. **Source Configuration Errors:**
```json
// ❌ Missing required fields
{
  "id": "my-source"
  // Missing name, type, handler
}

// ✅ Complete source configuration
{
  "id": "my-source",
  "name": "My Source",
  "type": "static",
  "handler": "staticText",
  "config": {
    "content": "Source content here"
  },
  "enabled": true
}
```

### Environment Variable Issues

**Symptoms:**
- Server starts but features don't work
- API calls fail with authentication errors
- Configuration values show as `${UNDEFINED_VAR}`

**Debugging Steps:**

1. **Check Environment Variables:**
```bash
# List all environment variables
printenv | grep -E "(API_KEY|SECRET|TOKEN)"

# Check specific variables
echo "OpenAI Key: ${OPENAI_API_KEY:0:10}..." # Shows first 10 characters
echo "Anthropic Key: ${ANTHROPIC_API_KEY:0:10}..."
```

2. **Common Missing Variables:**
```bash
# Required for LLM providers
export OPENAI_API_KEY="sk-..."
export ANTHROPIC_API_KEY="sk-ant-..."
export GOOGLE_AI_API_KEY="AI..."

# Required for authentication
export JWT_SECRET="your-secret-key"

# Optional but recommended
export REQUEST_TIMEOUT="60000"
export CORS_ORIGIN="https://yourdomain.com"
```

3. **Environment File Loading:**
```bash
# Check if .env file exists and is readable
ls -la .env
cat .env | grep -v "^#" | grep -v "^$"

# Verify environment loading in Node.js
node -e "require('dotenv').config(); console.log('JWT_SECRET exists:', !!process.env.JWT_SECRET);"
```

---

## Authentication Troubles

### Everything Returns 429 / Health Probes Fail

**Symptoms:**

- The whole platform looks wedged: the SPA never gets past loading, health
  probes stop passing, and the container may be restarted by the orchestrator
- `/api/auth/status` answers `429 Too Many Requests`
- Often starts right after an SSO or OAuth/MCP sign-in flow

**Cause:**

The auth rate limiter is tight on purpose — 30 requests / 15 minutes in the
shipped `platform.json` — because it guards password guessing. Two things can turn
it into a self-inflicted outage:

1. Something polls a read-only endpoint in the `/api/auth` namespace —
   `/api/auth/status` is the usual one, since it is both the SPA's bootstrap call
   and a natural liveness probe. Read-only auth endpoints are exempt from the
   credential limiter as of 5.5.0; on older versions they were not.
2. `trustProxy` is lower than the real number of proxy hops, so `req.ip` resolves
   to the inner proxy and **every user shares one counter**.

**Debugging Steps:**

```bash
# Is the limiter the one rejecting? Look at the window and remaining budget.
curl -si https://your-ihub/api/auth/status | grep -i 'ratelimit\|^HTTP'

# Does req.ip differ per client? If every log line shows the same address
# while real clients differ, the hop count is too low.
npm run logs | grep '"ip"' | tail
```

**Solutions:**

1. Set the hop count to match your topology (`platform.json`):

```json
{
  "trustProxy": 2
}
```

2. Point liveness/readiness probes at `/api/health`, which is not rate limited.

3. Raise the window if your deployment legitimately needs more credential
   attempts — see [rate limiting](rate-limiting.md).

### Login Failures

**Symptoms:**
- Users cannot log in despite correct credentials
- "Invalid credentials" errors for valid users
- Login form redirects back to login page

**Debugging Steps:**

1. **Check Authentication Mode:**
```bash
# Verify auth configuration in platform.json
jq '.auth.authMode' contents/config/platform.json
```

2. **Local Authentication Issues:**
```bash
# Check users configuration
jq '.users | keys' contents/config/users.json

# Verify password hashes exist
jq '.users[].passwordHash' contents/config/users.json
```

**Common Solutions:**

- **Password Hash Missing:** Run password rehashing utility:
```bash
cd server
node utils/rehashPasswords.js --passwords='{"user_demo_admin":"password123","user_demo_user":"password123"}'
```

- **Wrong Auth Mode:** Update `platform.json`:
```json
{
  "auth": {
    "authMode": "local",  // or "proxy", "oidc"
    "authMethods": {
      "local": {
        "enabled": true
      }
    }
  }
}
```

### Permission Denied (403) Errors

**Symptoms:**
- Users can log in but get 403 errors accessing resources
- Admin pages show "Insufficient permissions"
- API endpoints return forbidden errors

**Debugging Steps:**

1. **Check User Groups:**
```bash
# Verify user group assignments in users.json (entries are keyed by user id)
jq '.users[] | select(.username == "alice") | .internalGroups' contents/config/users.json

# Check group permissions in groups.json
jq '.groups."admins".permissions' contents/config/groups.json
```

2. **Verify Group Inheritance:**
```bash
# Check inheritance chain
jq '.groups."admins".inherits' contents/config/groups.json
```

**Solutions:**

1. **Add User to Admin Group:**
```json
// In contents/config/users.json
{
  "users": {
    "user_alice": {
      "internalGroups": ["admins", "users"]  // Add the admins group
    }
  }
}
```

2. **Fix Group Permissions:**
```json
// In contents/config/groups.json
{
  "groups": {
    "admins": {
      "permissions": {
        "apps": ["*"],
        "prompts": ["*"],
        "models": ["*"],
        "adminAccess": true  // Required for admin pages
      }
    }
  }
}
```

### Anonymous Authentication Issues

**Symptoms:**
- Anonymous users get 401 errors unexpectedly
- Anonymous access works inconsistently

**Solution:**
```json
// In contents/config/platform.json
{
  "auth": {
    "anonymousAuth": {
      "enabled": true,
      "defaultGroups": ["anonymous"]
    }
  }
}
```

### OIDC/SSO Authentication Problems

**Symptoms:**
- OIDC redirect loops
- "Invalid state" errors
- Users cannot complete SSO flow

**Debugging Steps:**

1. **Check OIDC Configuration:**
```json
// In contents/config/platform.json
{
  "auth": {
    "authMode": "oidc",
    "authMethods": {
      "oidc": {
        "enabled": true,
        "providers": [{
          "id": "azure",
          "name": "Azure AD",
          "issuer": "https://login.microsoftonline.com/tenant-id/v2.0",
          "clientId": "your-client-id",
          "clientSecret": "${OIDC_CLIENT_SECRET}",
          "scope": "openid profile email"
        }]
      }
    }
  }
}
```

2. **Verify Environment Variables:**
```bash
echo "OIDC Secret: ${OIDC_CLIENT_SECRET:0:10}..."
```

**Common Issues:**
- **Wrong Redirect URI:** Must match exactly in OIDC provider settings
- **Certificate Issues:** OIDC requires HTTPS in production
- **Scope Problems:** Ensure required scopes are configured
- **"Sign-in did not complete" on the login screen:** the provider callback failed (for example
  a new user while `allowSelfSignup` is off, or a state that could not be verified). The reason is
  in the server log (components `OidcAuth`, `OidcLoginState`) and in the browser console.

---

## Runtime Errors

### Server Startup Failures

**Symptoms:**
- Server exits immediately after starting
- Port already in use errors
- Module loading errors

**Debugging Steps:**

1. **Check Port Availability:**
```bash
# Check if port 3000 is in use
lsof -i :3000
netstat -tulpn | grep :3000

# Kill process using port
kill $(lsof -t -i:3000)
```

2. **Verify Server Configuration:**
```bash
# Test server startup with timeout
timeout 10s node server/server.js || echo "Server startup check completed"

# Check for syntax errors
node --check server/server.js
```

3. **Check File Permissions:**
```bash
# Verify contents directory is readable
ls -la contents/
chmod -R 755 contents/
```

**Common Solutions:**

- **Port Conflicts:** Change port in environment:
```bash
export PORT=3001
```

- **Missing Contents Directory:**
```bash
mkdir -p contents/{config,apps,models,pages,prompts,sources}
```

- **Permission Issues:**
```bash
chmod +x server/server.js
chown -R $USER:$USER contents/
```

### Configuration Cache Failures

**Symptoms:**
```
❌ Failed to initialize configuration cache: Error message
⚠️  Server will continue with file-based configuration loading
```

**Debugging Steps:**

1. **Check Configuration Files:**
```bash
# Verify all required config files exist
ls -la contents/config/
find contents/config/ -name "*.json" -exec echo "Checking: {}" \; -exec jq . {} \;
```

2. **Check File Permissions:**
```bash
# Ensure config files are readable
chmod 644 contents/config/*.json
```

**Solution:**
- Configuration cache failures are not fatal
- Server continues with direct file loading
- Fix underlying configuration issues to restore caching

### Chat/LLM Request Failures

**Symptoms:**
- Chat responses fail with timeout errors
- "Model not available" errors
- Streaming responses cut off abruptly

**Debugging Steps:**

1. **Check API Keys:**
```bash
# Test OpenAI connection
curl -H "Authorization: Bearer $OPENAI_API_KEY" \
     https://api.openai.com/v1/models

# Test Anthropic connection
curl -H "x-api-key: $ANTHROPIC_API_KEY" \
     https://api.anthropic.com/v1/messages
```

2. **Check Network Connectivity:**
```bash
# Test DNS resolution
nslookup api.openai.com
ping -c 3 api.openai.com

# Test proxy settings
curl -v https://api.openai.com/v1/models
```

**Common Solutions:**

- **API Key Issues:** Verify keys are valid and have sufficient credits
- **Rate Limiting:** Implement exponential backoff and retry logic
- **Timeout Issues:** Increase `REQUEST_TIMEOUT` environment variable
- **Proxy Issues:** Configure proxy settings in environment

### Admin Start Page Shows Only Grey Loading Boxes

**Symptoms:**
- `/admin` renders animated grey placeholders and never loads the dashboard
- Typically on installations without outbound internet access

**Cause:**

The dashboard's update check contacts `api.github.com`. Where a firewall drops
packets instead of refusing them, the connection never completes. Before 5.5.0
the page waited for that request, so it stayed on its loading placeholders until
the operating system's TCP timeout — minutes later.

**Debugging Steps:**

```bash
# Should answer immediately, even with no internet access
curl -s -w '\n%{time_total}s\n' -b "authToken=$TOKEN" \
     http://localhost:3000/api/admin/version/check-update
```

A failed or timed-out check is reported in the response's `error` field; a check
still running comes back as `"checking": true` with no result yet. Both are
normal and neither blocks the page.

**Solutions:**

- Upgrade to 5.5.0 or later — the check is bounded and no longer blocks the page.
- Set `NO_VERSION_CHECK=true` to skip the release lookup entirely on air-gapped
  installations.
- Raise `VERSION_CHECK_TIMEOUT_MS` (default `1000`) if GitHub is reachable but
  slow, for example through a strict proxy — a check that times out means no
  "update available" badge, nothing worse.
- Check the server log for `component: VersionCheck` warnings to see what the
  lookup reported.

---

## Performance Problems

### Slow Response Times

**Symptoms:**
- Chat responses take > 30 seconds to start
- API endpoints respond slowly
- UI becomes unresponsive

**Debugging Steps:**

1. **Check System Resources:**
```bash
# Monitor system performance
htop
iostat -x 1
free -h

# Check Node.js process
ps aux | grep node
```

2. **Check Configuration Cache:**
```bash
# Verify cache is working (should see cache hit messages)
grep "cache" server/logs/*.log
```

**Solutions:**

1. **Enable Configuration Caching:**
- Ensure configuration files are valid JSON
- Check file permissions for cache directory

2. **Optimize Request Handling:**
```bash
# Increase worker processes
export WORKERS=4

# Adjust request timeout
export REQUEST_TIMEOUT=30000
```

3. **Database/Storage Optimization:**
- Clean up old conversation data
- Archive unused configuration files

### Memory Issues

**Symptoms:**
- Node.js process crashes with OOM errors
- System becomes unresponsive
- Gradual memory increase over time

**Debugging Steps:**

1. **Monitor Memory Usage:**
```bash
# Check Node.js memory usage
node -e "console.log(process.memoryUsage())"

# Monitor over time
watch -n 5 "ps aux | grep node | grep -v grep"
```

2. **Check for Memory Leaks:**
```bash
# Look for unclosed connections
lsof -p $(pgrep node) | grep -i tcp
```

**Solutions:**

- **Increase Memory Limit:**
```bash
export NODE_OPTIONS="--max-old-space-size=4096"
```

- **Monitor for Leaks:** Use heap snapshots for detailed analysis
- **Restart Schedule:** Implement automatic restarts for production

---

## Projects Issues

### A project's documents do not reach the model

**Symptoms:**
- The answer shows the amber **Project not available** chip
- A document stays in "Waiting" or "Extracting"
- A linked project is missing from an app's knowledge

**Debugging Steps:**

1. **Check the document status** on the project page (Admin → Projects, or the user's project
   page): a failed document shows its reason (no text layer, scanner rejected, too large).
2. **Check the link:** the app, workflow or agent must list the project in `projects`, and the
   project must be enabled. Admin projects are reachable only through such a link.
3. **Check the flags and the membership:** user projects need the `userProjects` feature flag;
   using an existing project takes membership (or ownership), while the `projects` group
   permission is only needed to create one. A project the running user may not use is skipped
   silently.
4. **Look for interrupted extraction:** a document still waiting or extracting after
   `platform.projects.ingest.staleAfterMinutes` (30 by default), for example because the server
   restarted, is marked interrupted. The check runs shortly after startup and every 15 minutes, so
   a restart does not mark documents at once. An interrupted **upload** cannot be retried, since
   its original file is not kept: remove it and upload or paste it again. **Retry** and
   **Refresh** apply to documents picked from a cloud drive, which are read again from their
   source.

```bash
# Admin projects on disk
ls contents/projects/

# Extraction and scan failures
grep -i "project" server/logs/*.log | grep -i "fail\|reject\|interrupted"
```

See [Projects](projects.md) for statuses, limits and settings.

## LLM Provider Problems

### "Could not connect to provider … within N ms — endpoint unreachable"

**Symptoms:**

- A call fails with `{"error":"Could not connect to provider google within
  30000 ms — endpoint unreachable …","code":"TIMEOUT"}` (HTTP 504).
- In chat, the same failure reads *"The google endpoint for model X could not be
  reached: it did not answer the connection attempt."*

**Cause:**

The connect ceiling bounds establishing the connection to the provider — DNS,
TCP, the TLS handshake, or the proxy's tunnel — so an unreachable host fails
fast instead of hanging on the 5-minute whole-call deadline (see
[Stream deadlines](llm-client.md#stream-deadlines)). It fired, so no connection
came up in time: the host is down, blackholed (a VPN-only endpoint with the VPN
down), blocked by a firewall, or the configured proxy is not answering.

Older builds printed *"Provider … sent no response headers within N ms"*: their
ceiling also covered the wait for the response headers, which Google withholds
until the first chunk is ready. A Gemini model with a large prompt or high
thinking level, and every image model, then failed although the endpoint was
reachable. On such a build, raise `connectTimeoutMs` on the affected model (it
overrides the platform value), or set it to `0`.

**Solutions:**

1. Check reach from the server: `curl -v` the model URL from the iHub host or
   pod, through the same proxy (`HTTPS_PROXY`) iHub uses.
2. If the endpoint is reachable but slow to accept connections, raise the
   ceiling per installation or for the one model:

```json
// contents/config/platform.json — the installation default (30000 as shipped)
{ "llm": { "connectTimeoutMs": 45000 } }

// contents/models/<model>.json — just this model (overrides the platform value)
{ "connectTimeoutMs": 60000 }
```

Both are editable in Admin → Models (Connect Timeout) and Admin → Models →
Providers → Timeouts for all providers, so neither needs a hand-edited file.

Raise `platform.requestConcurrency` (or the model's own `concurrency`) if
batches are queueing longer than you expect.

3. If the endpoint is genuinely unreachable, the server log names the URL it
   tried (secrets redacted) alongside the model and provider. Check DNS, the
   proxy and VPN reachability of that host from the server — not from your
   workstation.

### API Key Issues

**Symptoms:**
- 401 Unauthorized responses from LLM APIs
- "Invalid API key" errors
- Authentication failures in provider-specific adapters

**Debugging Steps:**

1. **Verify API Keys Format:**
```bash
# OpenAI keys start with 'sk-'
echo "${OPENAI_API_KEY:0:3}"  # Should show 'sk-'

# Anthropic keys start with 'sk-ant-'
echo "${ANTHROPIC_API_KEY:0:7}"  # Should show 'sk-ant-'

# Google AI keys start with 'AI'
echo "${GOOGLE_AI_API_KEY:0:2}"  # Should show 'AI'
```

2. **Test API Keys:**
```bash
# Test OpenAI
curl -H "Authorization: Bearer $OPENAI_API_KEY" \
     https://api.openai.com/v1/models | jq '.data[0].id'

# Test Anthropic
curl -X POST https://api.anthropic.com/v1/messages \
     -H "x-api-key: $ANTHROPIC_API_KEY" \
     -H "Content-Type: application/json" \
     -H "anthropic-version: 2023-06-01" \
     -d '{"model":"claude-3-haiku-20240307","max_tokens":10,"messages":[{"role":"user","content":"Hi"}]}'
```

**Solutions:**
- Regenerate API keys from provider dashboards
- Verify keys have sufficient credits/usage limits
- Check API key scopes and permissions

### Rate Limiting Issues

**Symptoms:**
- 429 "Too Many Requests" errors
- Requests fail during high usage periods
- Intermittent API failures

**Debugging:**
```bash
# Check for rate limit errors in logs
grep -i "rate.*limit\|429\|quota" server/logs/*.log
```

**Solutions:**

1. **Implement Rate Limiting:**
```javascript
// Add to model configuration
{
  "rateLimits": {
    "requestsPerMinute": 60,
    "tokensPerMinute": 10000
  }
}
```

2. **Add Retry Logic:**
- Implement exponential backoff
- Queue requests during rate limit periods
- Use multiple API keys for higher limits

### Model Availability Issues

**Symptoms:**
- "Model not found" errors
- Requests fail for specific models
- Models show as unavailable in UI

**Debugging Steps:**

1. **Check Model Configuration:**
```bash
# Verify model exists in models.json
jq '.models[] | select(.id == "problematic-model")' contents/config/models.json
```

2. **Test Model Availability:**
```bash
# Check available models via API
curl -H "Authorization: Bearer $OPENAI_API_KEY" \
     https://api.openai.com/v1/models | jq '.data[] | .id' | grep "gpt-4"
```

**Solutions:**
- Update model IDs to match provider's current offerings
- Remove deprecated models from configuration
- Check model access permissions in provider account

---

## Browser/Client Issues

### JavaScript Loading Errors

**Symptoms:**
- Blank white screen on load
- Console errors about missing modules
- React components fail to render

**Debugging Steps:**

1. **Check Browser Console:**
```javascript
// Open browser console (F12) and look for:
// - Module loading errors
// - Network request failures
// - React/JavaScript runtime errors
```

2. **Verify Asset Loading:**
```bash
# Check if assets are built
ls -la client/dist/

# Verify Vite build process
cd client && npm run build
```

**Solutions:**

1. **Clear Browser Cache:**
- Hard refresh: Ctrl+Shift+R (Chrome/Firefox)
- Clear application data in DevTools
- Disable browser cache during development

2. **Rebuild Client Assets:**
```bash
cd client
rm -rf dist/ node_modules/
npm install
npm run build
```

### CORS Issues

**Symptoms:**
- API requests fail with CORS errors
- "Access-Control-Allow-Origin" errors in browser console
- Requests work in Postman but fail in browser

**Debugging:**
```javascript
// Check browser console for CORS errors:
// "Access to fetch at 'http://...' has been blocked by CORS policy"
```

**Solutions:**

1. **Configure CORS Origins:**
```json
// In contents/config/platform.json
{
  "cors": {
    "origin": [
      "http://localhost:3000",
      "http://localhost:5173",
      "https://yourdomain.com"
    ]
  }
}
```

2. **Environment-based Origins:**
```bash
# Set allowed origins via environment
export ALLOWED_ORIGINS="https://app.yourdomain.com,https://admin.yourdomain.com"
```

### React Component Rendering Issues

**Symptoms:**
- Dynamic page components fail to load
- JSX compilation errors
- Babel transformation failures

**Debugging Steps:**

1. **Check Component Syntax:**
```jsx
// Ensure proper UserComponent structure
function UserComponent(props) {
  const { React, useState, useEffect, t, navigate, user } = props;
  
  return <div>Component content</div>;
}
// No export statement needed
```

2. **Check Babel Loading:**
```javascript
// Browser console should show Babel loaded successfully
// Look for errors in network tab for Babel CDN requests
```

**Solutions:**
- Fix JSX syntax errors in component files
- Ensure component follows required naming convention
- Check Babel CDN availability and fallbacks

---

## SSL/TLS Certificate Issues

### Custom CA/PKI Certificate Problems

**Symptoms:**
- `UNABLE_TO_VERIFY_LEAF_SIGNATURE` errors when calling external services
- `certificate verify failed` errors from Node.js
- SSL handshake failures with internal/corporate services
- TLS connection errors in enterprise environments with custom PKI

**Root Cause:**
Node.js cannot build a trust chain to a Certificate Authority (CA) it knows about. This commonly occurs in corporate environments with private/internal CAs that aren't included in Node.js's default trust store.

**Debugging Steps:**

1. **Identify Certificate Issues:**
```bash
# Test connection to the problematic service
openssl s_client -connect your.internal.host:443 -servername your.internal.host -showcerts

# Check if server provides full certificate chain
openssl s_client -connect your.internal.host:443 -servername your.internal.host -showcerts | grep -E "s:|i:"

# Verify certificate chain completeness
curl -v https://your.internal.host/api
```

2. **Check Current Certificate Trust:**
```bash
# View Node.js's default CAs (truncated output expected)
node -e "console.log(require('tls').rootCertificates.length + ' root certificates loaded')"

# Test specific certificate verification
node -e "
const https = require('https');
https.get('https://your.internal.host/api', (res) => {
  console.log('Success:', res.statusCode);
}).on('error', (err) => {
  console.error('Error:', err.message);
});
"
```

> [!TIP]
> **First check the OS certificate store.** On Node 24.5 or later iHub trusts the operating system's
> certificate store by default, unless `NODE_USE_SYSTEM_CA=0` is set or Node was started with an
> explicit CA option. When the startup log says `Added the operating system certificate store to
> the trusted CAs`, a company CA installed in the OS needs no further setup; when it does not, use
> one of the solutions below. See
> [SSL Certificates → Operating System Certificate Store](ssl-certificates.md#method-1b-operating-system-certificate-store-default).
> The solutions below are for a CA that is not in the OS store.

### Solution 1: NODE_EXTRA_CA_CERTS (Recommended)

**Process-wide Trust Store Enhancement:**

This is the cleanest and most secure solution. It adds your custom CA(s) to Node.js's trust store without disabling TLS verification.

1. **Obtain Certificate Chain:**
```bash
# Extract server certificate chain
echo | openssl s_client -connect your.internal.host:443 -servername your.internal.host -showcerts 2>/dev/null | sed -n '/BEGIN CERTIFICATE/,/END CERTIFICATE/p' > server-chain.pem

# Or get CA certificate from your IT department
# Save as company-ca.pem containing:
# - Root CA certificate
# - Any intermediate CA certificates
```

2. **Create CA Certificate File:**
```bash
# Example company-ca.pem content:
-----BEGIN CERTIFICATE-----
[Your Root CA Certificate Base64 Content]
-----END CERTIFICATE-----
-----BEGIN CERTIFICATE-----
[Your Intermediate CA Certificate Base64 Content (if applicable)]
-----END CERTIFICATE-----
```

3. **Configure NODE_EXTRA_CA_CERTS:**

**For Development:**
```bash
# Linux/macOS
export NODE_EXTRA_CA_CERTS=/path/to/company-ca.pem
node server/server.js

# Windows (PowerShell)
$env:NODE_EXTRA_CA_CERTS="C:\path\to\company-ca.pem"
node server/server.js

# Windows (CMD)
set NODE_EXTRA_CA_CERTS=C:\path\to\company-ca.pem
node server/server.js
```

**For Production (.env file):**
```bash
# Add to your .env file
NODE_EXTRA_CA_CERTS=/etc/ssl/certs/company-ca.pem

# Or absolute path
NODE_EXTRA_CA_CERTS=/opt/ihub-apps/certs/company-ca.pem
```

**For Binary/Standalone Deployments:**
```bash
# In config.env for binary distribution
NODE_EXTRA_CA_CERTS=/path/to/company-ca.pem

# Or set as system environment variable
export NODE_EXTRA_CA_CERTS=/etc/ssl/certs/company-ca.pem
./ihub-apps-binary
```

4. **Verify Configuration:**
```bash
# Test that the custom CA is trusted
NODE_EXTRA_CA_CERTS=/path/to/company-ca.pem node -e "
const https = require('https');
console.log('Testing connection with custom CA...');
https.get('https://your.internal.host/api', (res) => {
  console.log('✅ Success! Status:', res.statusCode);
  console.log('Certificate verified successfully');
}).on('error', (err) => {
  console.error('❌ Error:', err.message);
});
"
```

### Solution 2: Programmatic Certificate Trust

**For specific HTTP clients or limited scope:**

1. **Native fetch/undici:**
```javascript
import fs from 'node:fs';
import { Agent, setGlobalDispatcher } from 'undici';

const ca = fs.readFileSync('/etc/ssl/certs/company-ca.pem', 'utf8');

// Process-wide configuration
setGlobalDispatcher(new Agent({ connect: { ca } }));

// Or per-request:
const dispatcher = new Agent({ connect: { ca } });
const response = await fetch('https://your.internal.host/api', { dispatcher });
```

2. **Axios/native https:**
```javascript
const fs = require('fs');
const https = require('https');
const axios = require('axios');

const agent = new https.Agent({
  ca: fs.readFileSync('/etc/ssl/certs/company-ca.pem', 'utf8'),
  // Keep verification enabled (default: true)
  rejectUnauthorized: true
});

const response = await axios.get('https://your.internal.host/api', { 
  httpsAgent: agent 
});
```

### Solution 3: System-wide CA Trust (Optional)

**Adding CA to Operating System trust store:**

1. **Linux (Ubuntu/Debian):**
```bash
# Copy CA certificate to system CA directory
sudo cp company-ca.pem /usr/local/share/ca-certificates/company-ca.crt

# Update system CA bundle
sudo update-ca-certificates

# Configure Node.js to use system CAs
export NODE_OPTIONS="--use-openssl-ca"
node server/server.js
```

2. **Linux (RHEL/CentOS):**
```bash
# Copy CA certificate
sudo cp company-ca.pem /etc/pki/ca-trust/source/anchors/company-ca.crt

# Update trust bundle
sudo update-ca-trust extract

# Use with Node.js
export NODE_OPTIONS="--use-openssl-ca"
```

3. **Windows:**
```bash
# Import to Windows Certificate Store (Run as Administrator)
certlm.msc  # Open certificate manager
# Import to "Trusted Root Certification Authorities"

# Or use PowerShell
Import-Certificate -FilePath "company-ca.pem" -CertStoreLocation "Cert:\LocalMachine\Root"
```

### Docker/Container Considerations

**For containerized deployments:**

1. **Copy CA into container:**
```dockerfile
# In Dockerfile
COPY company-ca.pem /etc/ssl/certs/company-ca.pem
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/company-ca.pem
```

2. **Mount CA as volume:**
```yaml
# docker-compose.yml
services:
  server:
    volumes:
      - ./certs/company-ca.pem:/etc/ssl/certs/company-ca.pem:ro
    environment:
      - NODE_EXTRA_CA_CERTS=/etc/ssl/certs/company-ca.pem
```

3. **Update system CA in container:**
```dockerfile
# Multi-stage approach
COPY company-ca.pem /usr/local/share/ca-certificates/company-ca.crt
RUN update-ca-certificates
ENV NODE_OPTIONS="--use-openssl-ca"
```

### Certificate Chain Validation

**Ensure complete certificate chain:**

1. **Verify Server Certificate Chain:**
```bash
# Check if server provides intermediates
openssl s_client -connect your.internal.host:443 -servername your.internal.host -showcerts | grep -E "s:|i:"

# Expected output should show chain: Server -> Intermediate(s) -> Root
```

2. **Test Certificate Chain:**
```bash
# Verify chain with custom CA
openssl verify -CAfile company-ca.pem server-cert.pem
```

### Common Mistakes to Avoid

**❌ DO NOT disable TLS verification:**
```bash
# NEVER do this - it's insecure
export NODE_TLS_REJECT_UNAUTHORIZED=0
```

**❌ DO NOT use server certificate as CA:**
```bash
# Wrong: Using server cert instead of CA cert
NODE_EXTRA_CA_CERTS=server-certificate.pem  # ❌
```

**✅ DO use proper CA certificate:**
```bash
# Correct: Using issuing CA certificate(s)
NODE_EXTRA_CA_CERTS=company-root-ca.pem     # ✅
```

### Troubleshooting Certificate Issues

1. **Verify Certificate Format:**
```bash
# Check certificate format and validity
openssl x509 -in company-ca.pem -text -noout

# Check if multiple certificates in file
grep -c "BEGIN CERTIFICATE" company-ca.pem
```

2. **Test Certificate Authority:**
```bash
# Verify CA can validate the server certificate
openssl verify -CAfile company-ca.pem -untrusted intermediate.pem server.pem
```

3. **Debug Node.js TLS:**
```bash
# Enable TLS debugging
export NODE_DEBUG=tls
node server/server.js
```

### Binary/Standalone Application Configuration

**For pre-built binary distributions:**

1. **Using config.env:**
```bash
# In config.env file alongside binary
NODE_EXTRA_CA_CERTS=/path/to/company-ca.pem
REQUEST_TIMEOUT=60000
```

2. **Command Line:**
```bash
# Set environment variable before running binary
export NODE_EXTRA_CA_CERTS=/etc/ssl/certs/company-ca.pem
./ihub-apps-linux

# Windows
set NODE_EXTRA_CA_CERTS=C:\certs\company-ca.pem
ihub-apps.exe
```

3. **Systemd Service (Linux):**
```ini
# /etc/systemd/system/ihub-apps.service
[Unit]
Description=iHub Apps
After=network.target

[Service]
Type=simple
User=ihub
WorkingDirectory=/opt/ihub-apps
ExecStart=/opt/ihub-apps/ihub-apps-linux
Environment=NODE_EXTRA_CA_CERTS=/etc/ssl/certs/company-ca.pem
Environment=NODE_ENV=production
Restart=always

[Install]
WantedBy=multi-user.target
```

### Prevention and Best Practices

1. **Certificate Management:**
- Keep CA certificates updated with IT security team
- Monitor certificate expiration dates
- Test certificate changes in staging environment
- Document certificate sources and update procedures

2. **Configuration Management:**
- Use consistent certificate paths across environments
- Store certificates securely with appropriate permissions (644)
- Backup certificate files as part of deployment artifacts
- Version control certificate update procedures

3. **Monitoring:**
```bash
# Monitor certificate expiration
openssl x509 -in company-ca.pem -noout -dates

# Set up alerts for certificate expiration
# Add to monitoring scripts or cron jobs
```

This solution ensures secure communication with corporate/internal services while maintaining proper TLS verification practices.

---

### Container Build Failures

**Symptoms:**
- Docker build fails with dependency errors
- Out of disk space during build
- Network timeouts during package installation

**Debugging Steps:**

1. **Build with Verbose Output:**
```bash
docker build --no-cache --progress=plain -t ihub-apps .
```

2. **Check Docker Resources:**
```bash
# Check available disk space
docker system df
docker system prune -f  # Clean up unused resources

# Check memory limits
docker info | grep -i memory
```

**Solutions:**

1. **Dependency Issues:**
```bash
# Clean build cache
docker builder prune -f

# Build with specific Node.js version
docker build --build-arg NODE_VERSION=18 -t ihub-apps .
```

2. **Resource Issues:**
```bash
# Increase Docker memory limit (Docker Desktop)
# Settings → Resources → Memory → 4GB+

# Clean up Docker system
docker system prune -af
```

### Container Runtime Issues

**Symptoms:**
- Container starts but immediately exits
- Health checks fail
- Container cannot access external services

**Debugging Steps:**

1. **Check Container Logs:**
```bash
# View container logs
docker logs ihub-apps-server

# Follow logs in real-time
docker logs -f ihub-apps-server

# Check exit code
docker ps -a | grep ihub-apps
```

2. **Test Container Environment:**
```bash
# Execute shell in running container
docker exec -it ihub-apps-server /bin/bash

# Check environment variables
docker exec ihub-apps-server printenv

# Test network connectivity
docker exec ihub-apps-server curl -I https://api.openai.com
```

**Solutions:**

1. **Environment Variable Issues:**
```bash
# Ensure .env file is properly loaded
docker run --env-file .env ihub-apps

# Check variable format
grep -v '^#' .env | grep -v '^$'
```

2. **Network Issues:**
```bash
# Check Docker network
docker network ls
docker network inspect bridge

# Test DNS resolution
docker exec ihub-apps-server nslookup api.openai.com
```

### Docker Compose Issues

**Symptoms:**
- Services fail to start in correct order
- Service communication failures
- Volume mounting problems

**Debugging Steps:**

1. **Check Service Status:**
```bash
# View all service status
docker-compose ps

# Check specific service logs
docker-compose logs server
docker-compose logs -f server  # Follow logs
```

2. **Validate Compose File:**
```bash
# Validate docker-compose.yml syntax
docker-compose config

# Validate specific environment
docker-compose -f docker-compose.prod.yml config
```

**Solutions:**

1. **Service Dependencies:**
```yaml
# Ensure proper service dependencies in docker-compose.yml
services:
  server:
    depends_on:
      - database  # If using database
```

2. **Volume Issues:**
```bash
# Check volume mounts
docker-compose exec server ls -la /app/contents/

# Fix volume permissions
docker-compose exec server chown -R node:node /app/contents/
```

---

## Development Environment

### Hot Reload Not Working

**Symptoms:**
- Changes to client code don't reflect in browser
- Vite dev server not detecting file changes
- Server doesn't restart on file changes

**Debugging Steps:**

1. **Check Vite Development Server:**
```bash
# Verify Vite is running
curl http://localhost:5173

# Check Vite configuration
cat client/vite.config.js
```

2. **Check File Watcher Limits (Linux):**
```bash
# Check current limit
cat /proc/sys/fs/inotify/max_user_watches

# Increase limit
echo fs.inotify.max_user_watches=524288 | sudo tee -a /etc/sysctl.conf
sudo sysctl -p
```

**Solutions:**

1. **Restart Development Environment:**
```bash
# Stop all development processes
npm run stop

# Clear caches and restart
rm -rf client/node_modules/.vite/
npm run dev
```

2. **Check Port Conflicts:**
```bash
# Ensure ports 3000 and 5173 are available
lsof -i :3000
lsof -i :5173
```

### ESLint/Formatting Issues

**Symptoms:**
- Code fails linting checks
- Inconsistent code formatting
- Pre-commit hooks fail

**Debugging Steps:**

1. **Check ESLint Configuration:**
```bash
# Test ESLint on specific file
npx eslint client/src/App.jsx

# Check ESLint configuration
cat eslint.config.js
```

2. **Check Prettier Configuration:**
```bash
# Test Prettier formatting
npx prettier --check client/src/App.jsx

# Show what would be formatted
npx prettier --list-different .
```

**Solutions:**

1. **Fix Linting Issues:**
```bash
# Auto-fix ESLint issues
npm run lint:fix

# Auto-format with Prettier
npm run format:fix
```

2. **Update Configuration:**
```bash
# Regenerate lock files
rm -rf node_modules package-lock.json
npm install

# Update ESLint and Prettier
npm update eslint prettier
```

### Test Failures

**Symptoms:**
- Unit tests fail after code changes
- Integration tests timeout
- Test coverage drops unexpectedly

**Debugging Steps:**

1. **Run Specific Tests:**
```bash
# Test specific LLM adapter
npm run test:adapters

# Test authentication
cd server && node tests/authentication-security.test.js
```

2. **Check Test Configuration:**
```bash
# Verify test environment variables
cat .env.test

# Check test database/config state
ls -la contents/test/
```

**Solutions:**

- Update test fixtures after configuration changes
- Ensure test environment variables are set
- Reset test database/configuration between runs

---

## Prevention and Best Practices

### Regular Maintenance

1. **Monitor Logs:**
```bash
# Set up log rotation
logrotate /path/to/logs/server.log

# Monitor error patterns
tail -f server/logs/error.log | grep -E "(ERROR|FATAL)"
```

2. **Health Checks:**
```bash
# Automated health check script
#!/bin/bash
curl -f http://localhost:3000/api/health || exit 1
curl -f http://localhost:3000/api/status || exit 1
```

3. **Configuration Validation:**
```bash
# Regular configuration validation
npm run validate:config

# Automated backup before changes
cp -r contents/ "contents-backup-$(date +%Y%m%d)"
```

### Monitoring and Alerting

1. **System Metrics:**
- CPU and memory usage trends
- API response times
- Error rate thresholds
- Disk space monitoring

2. **Application Metrics:**
- Configuration load times
- Authentication success rates
- LLM API response times
- Cache hit ratios

3. **Log Analysis:**
- Error pattern detection
- Performance regression identification
- Security event monitoring
- Usage analytics

### Documentation Updates

- Keep troubleshooting guide updated with new issues
- Document environment-specific configurations
- Maintain runbooks for common operational tasks
- Update error message catalog

---

## Getting Help

### Debug Information Collection

When reporting issues, include:

1. **Environment Information:**
```bash
# System information
uname -a
node --version
npm --version
docker --version

# Application version
git rev-parse HEAD
```

2. **Configuration Samples:**
```bash
# Sanitized configuration (remove secrets)
jq 'del(.auth.jwt.secret, .auth.oidc.clientSecret)' contents/config/platform.json
```

3. **Error Logs:**
```bash
# Recent error logs
tail -100 server/logs/error.log

# Specific error context
grep -A 10 -B 10 "error-message" server/logs/server.log
```

### Support Channels

- **Issues**: GitHub repository issues section
- **Documentation**: Check docs/ directory for specific topics
- **Community**: Discussion forums and community channels
- **Enterprise**: Dedicated support channels for enterprise installations

### Creating Effective Bug Reports

1. **Clear Problem Statement**: Describe what you expected vs. what happened
2. **Reproducible Steps**: Exact sequence to reproduce the issue
3. **Environment Details**: OS, Node.js version, deployment method
4. **Error Messages**: Complete error messages and stack traces
5. **Configuration**: Relevant configuration snippets (sanitized)
6. **Workarounds**: Any temporary solutions discovered

This troubleshooting guide covers the most common issues encountered with iHub Apps. Regular updates based on user feedback and new deployment scenarios will keep it current and useful for the community.

---

## Related Documentation

For more specific guidance, consult these related documentation files:

- [Installation Guide](INSTALLATION.md) - Detailed installation procedures
- [Docker Quick Reference](DOCKER-QUICK-REFERENCE.md) - Docker-specific troubleshooting
- [External Authentication](external-authentication.md) - Authentication setup and troubleshooting
- [Security Guide](security.md) - Security configuration and common issues
- [Server Configuration](server-config.md) - Production server setup
- [Configuration Validation](configuration-validation.md) - Config file validation
- [Developer Onboarding](developer-onboarding.md) - Development environment setup
- [Architecture Overview](architecture.md) - System architecture understanding