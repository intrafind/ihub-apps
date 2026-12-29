---
description: "Secure an installation: authentication, authorization, transport, secrets and hardening."
audience: admin
type: reference
adminPage: /admin/security
---

# Security

iHub Apps implements a comprehensive security model designed to protect user data, secure API communications, and provide flexible authentication and authorization. This guide covers security best practices for deployment, configuration, and operation.

## Table of Contents

1. [Security Architecture Overview](#security-architecture-overview)
2. [Authentication & Authorization](#authentication--authorization)
3. [API Security](#api-security)
4. [LLM Integration Security](#llm-integration-security)
5. [Data Protection](#data-protection)
   - [Secret Encryption at Rest](#secret-encryption-at-rest)
6. [Network Security](#network-security)
7. [Deployment Security](#deployment-security)
8. [Operational Security](#operational-security)
9. [Security Checklist](#security-checklist)
10. [Automated Security Checks](#automated-security-checks)
11. [Compliance & Standards](#compliance--standards)

## Security Architecture Overview

### Core Security Principles

iHub Apps follows these security principles:

- **Defense in Depth**: Multiple layers of security controls
- **Least Privilege**: Users and services have minimal necessary permissions
- **Zero Trust**: No implicit trust, verify everything
- **Secure by Default**: Secure configurations out of the box
- **Transparency**: Clear logging and audit trails

### Security Components

```
┌─────────────────────────────────────────┐
│               Client Layer              │
├─────────────────────────────────────────┤
│            Network Security             │
│        (CORS, HTTPS, Headers)           │
├─────────────────────────────────────────┤
│         Authentication Layer            │
│     (OIDC, Local, Proxy, LDAP)          │
├─────────────────────────────────────────┤
│         Authorization Layer             │
│    (Group-based, Resource Filtering)    │
├─────────────────────────────────────────┤
│            Application Layer            │
│      (Input Validation, Rate Limiting)  │
├─────────────────────────────────────────┤
│              Data Layer                 │
│        (Encryption, Access Control)     │
├─────────────────────────────────────────┤
│            Infrastructure Layer         │
│       (Container Security, Secrets)     │
└─────────────────────────────────────────┘
```

## Authentication & Authorization

### Authentication Modes

iHub Apps supports multiple authentication modes that can be configured in `contents/config/platform.json`:

#### 1. Local Authentication (Development)
```json
{
  "auth": {
    "mode": "local"
  },
  "localAuth": {
    "enabled": true,
    "usersFile": "contents/config/users.json",
    "showDemoAccounts": false
  }
}
```

**Security Considerations:**
- Use strong passwords (minimum 12 characters)
- Enable password hashing with bcryptjs (default)
- Disable demo accounts in production
- Store user credentials securely

#### 2. OIDC Authentication (Enterprise)
```json
{
  "auth": {
    "mode": "oidc"
  },
  "oidcAuth": {
    "enabled": true,
    "allowSelfSignup": false,
    "providers": [{
      "name": "corporate-sso",
      "issuer": "https://identity.company.com",
      "clientId": "your-client-id",
      "clientSecret": "${OIDC_CLIENT_SECRET}"
    }]
  }
}
```

**Security Best Practices:**
- Always use HTTPS for OIDC endpoints
- Store client secrets as environment variables
- Disable self-signup for production
- Use short session timeouts
- Implement proper logout flows

#### 3. Proxy Authentication (Enterprise)
```json
{
  "auth": {
    "mode": "proxy"
  },
  "proxyAuth": {
    "enabled": true,
    "userHeader": "X-Forwarded-User",
    "groupsHeader": "X-Forwarded-Groups",
    "jwksUrl": "https://auth-server.company.com/.well-known/jwks"
  }
}
```

**Security Requirements:**
- Ensure proxy strips user headers from client requests
- Validate JWT signatures using JWKS
- Use trusted reverse proxy (nginx, Apache, etc.)
- Implement proper header validation

#### 4. Anonymous Access (Limited Use)
```json
{
  "anonymousAuth": {
    "enabled": true,
    "defaultGroups": ["anonymous"]
  }
}
```

**Security Warnings:**
- Only enable for public demos or specific use cases
- Heavily restrict anonymous user permissions
- Monitor usage for abuse
- Consider rate limiting

### Authorization System

#### Group-Based Permissions

iHub Apps uses a hierarchical group inheritance system:

```json
{
  "groups": {
    "admin": {
      "id": "admin",
      "inherits": ["users"],
      "permissions": {
        "apps": ["*"],
        "models": ["*"],
        "prompts": ["*"],
        "adminAccess": true
      }
    },
    "users": {
      "id": "users", 
      "inherits": ["authenticated"],
      "permissions": {
        "apps": ["chat", "analysis"],
        "models": ["gpt-4", "claude-3"],
        "prompts": ["general"]
      }
    },
    "authenticated": {
      "id": "authenticated",
      "inherits": ["anonymous"],
      "permissions": {
        "apps": ["chat"],
        "models": ["gpt-3.5-turbo"]
      }
    }
  }
}
```

**Security Features:**
- Circular dependency detection
- Permission inheritance and merging
- Resource-level access control
- Wildcard and specific permissions

#### Resource Filtering

All resources are filtered based on user permissions:

```javascript
// Example: Only shows models user has access to
const userModels = filterResourcesByPermissions(
  allModels, 
  user.permissions.models
);
```

### Authentication Security

#### Session Management
```json
{
  "auth": {
    "sessionTimeoutMinutes": 480,
    "jwtSecret": "${JWT_SECRET}"
  }
}
```

**Best Practices:**
- Use strong JWT secrets (32+ characters)
- Implement session timeout
- Rotate JWT secrets regularly
- Use secure cookie settings

#### Password Security
- Bcryptjs hashing with salt rounds
- Password complexity requirements
- Account lockout policies
- Secure password reset flows

## API Security

### Request Validation

#### Content-Length Validation
```javascript
// Configurable request size limits
export function checkContentLength(limit) {
  return (req, res, next) => {
    const length = parseInt(req.headers['content-length'], 10);
    if (!Number.isNaN(length) && length > limit) {
      return res.status(413).send('Payload Too Large');
    }
    next();
  };
}
```

**Configuration:**
```json
{
  "requestBodyLimitMB": 50
}
```

#### Input Sanitization

All user inputs are validated and sanitized:
- JSON schema validation
- XSS prevention
- SQL injection protection
- Path traversal prevention

### API Authentication Middleware

#### Authentication Required
```javascript
export function authRequired(req, res, next) {
  if (!isAnonymousAccessAllowed(platformConfig)) {
    if (!req.user || req.user.id === 'anonymous') {
      return res.status(401).json({
        error: 'Authentication required',
        code: 'AUTH_REQUIRED'
      });
    }
  }
  next();
}
```

#### Resource Access Control
```javascript
export const appAccessRequired = resourceAccessRequired('app');
export const modelAccessRequired = resourceAccessRequired('model');
```

### Rate Limiting

#### Request Concurrency Control
```json
{
  "requestConcurrency": 25
}
```

**Implementation:**
- Per-user request limiting
- Global concurrency controls
- Request throttling for expensive operations
- Graceful degradation under load

### Webhooks of scheduled tasks

A scheduled task of a provided agent with its own identity can have a webhook, which
another system calls without signing in. Each call is checked before anything is stored:

- **Signature.** HMAC-SHA256 with the webhook's secret over `<timestamp>.<nonce>.<raw body>`,
  compared in constant time. The timestamp header holds only digits and the nonce exactly 32
  characters of `[A-Za-z0-9_-]`, so neither can hold the separator; a header outside that form is
  refused before the signature is computed. The body is read raw: no parser runs before the check.
- **Time window.** A timestamp at most 5 minutes old and at most 30 seconds ahead of the server.
- **Replay.** The nonce is stored once, create-only, after the signature was accepted, and kept until
  its timestamp is too old. A call sent again starts no second run (`409 WEBHOOK_REPLAYED`).
- **Size and rate.** 1 MB per body; 60 calls a minute per webhook, counted across the workers of a
  server.
- **Secret.** Encrypted at rest with the installation key, shown once, replaceable by an admin.
- **What the run may do.** The run acts as the agent's identity, never as a person and never with
  admin rights. The body enters as data and the run is tainted from its start, so an external
  write is skipped and recorded, not run, unless the agent may act without asking.

### Webhooks of workflows

A [workflow webhook](workflow-webhooks.md) is checked in the same way, before anything is stored: the
same signature, time window, body size and 60 calls a minute. Three things differ:

- **Body signature.** A sender that cannot sign a time, such as GitHub, may sign the body alone
  (`X-Hub-Signature-256`). Such a call has no time window. Its body is remembered for 30 days
  instead, so someone who records the call cannot start a second run with it in that time. Use the
  three headers where the sender can.
- **What the run may do.** The run acts as the trigger's owner, never with admin rights. The body and
  a mail are text from outside: before a tool of an **Agent** step changes an external system or
  deletes something, the run waits and asks the owner. The owner can switch this off per trigger
  (**Change other systems without asking**); deleting still asks. The audit log records both the
  setting and each held call. An **Action** step runs as its author set it up.
- **Secret.** It is in the workflow file, encrypted at rest with the installation key.

Details: [Scheduled → Start a run from another system](scheduled-tasks.md#start-a-run-from-another-system).

## LLM Integration Security

### API Key Management

#### Secure Key Storage
```javascript
export async function getApiKeyForModel(modelId) {
  const provider = model.provider;
  
  switch (provider) {
    case 'openai':
      return config.OPENAI_API_KEY;
    case 'anthropic':
      return config.ANTHROPIC_API_KEY;
    // ... other providers
  }
}
```

**Security Requirements:**
- Store API keys as environment variables only
- Never hardcode API keys in configuration files
- Use different keys for different environments
- Rotate API keys regularly

#### Environment Variable Configuration
```bash
# Production environment
export OPENAI_API_KEY="sk-..."
export ANTHROPIC_API_KEY="sk-ant-..."
export GOOGLE_API_KEY="AIza..."
export MISTRAL_API_KEY="..."

# Optional: Default fallback key
export DEFAULT_API_KEY="fallback-key"
```

#### API Key Validation
```javascript
class ApiKeyVerifier {
  async verifyApiKey(model, res, clientRes, language) {
    const apiKey = await getApiKeyForModel(model.id);
    
    if (!apiKey) {
      console.error(`API key not found for model: ${model.id}`);
      // Return localized error without exposing system details
      return { success: false, error };
    }
    
    return { success: true, apiKey };
  }
}
```

### Secure LLM Communication

#### Request Security
- All LLM API requests use HTTPS
- Proper certificate validation
- Request signing where available
- Timeout configuration

#### Response Handling
- Content filtering for malicious responses
- Response size limits
- Error message sanitization
- No sensitive data in logs

### Rendering Model Output

Anything a model reads can steer what it writes: a planted instruction in a project document, a
fetched web page, an MCP tool result or an upload can make it answer with HTML. iHub therefore
renders answers — and everything else it did not write itself — with a strict sanitizer profile
(`client/src/utils/untrustedHtml.js`), stricter than DOMPurify's default:

- **Nothing loads from another origin without a click.** `<img>` keeps only sources on the iHub
  server itself (relative or same-origin URLs) and inline `data:image/` URLs. An image from
  another host is replaced by a link to it, showing its alt text and host; it is fetched only if
  the reader opens it. Media (`<video>`, `<audio>`, `<source>`, `<picture>`), frames, plugins,
  `<link>`, `<meta>`, `<base>`, `srcset`, `background`, `poster`, `ping`, `attributionsrc`, SVG
  `<image>`/`<feImage>` on other hosts, `href` on SVG elements other than links, and CSS `url()`
  in SVG presentation attributes are removed.
- **No CSS.** `<style>` elements and `style` attributes are removed, so an answer cannot restyle
  the app (for example hide the buttons of a tool approval).
- **No borrowed classes.** `class` and `id` survive only on elements iHub's renderers create
  (code blocks, citation badges, diagram placeholders); an answer cannot use the app's utility
  classes to lay a fake dialog over the page. Forms, dialogs, popovers and inputs other than
  task-list checkboxes are removed.
- **Links load nothing until clicked**, and links to other origins open in a new tab without
  opener or referrer. This also holds for SVG links and image-map areas.
- **Only links to the chat's sources open with one click.** A link in an answer that does not lead
  to a source of the chat (or to a plain page of this iHub) has no `href` in the page and asks
  before it opens, with the website and the full address (`answers.unverifiedLinks`: `confirm`,
  `text` or `allow`). A link to a source opens the address stored with the source. Exports, mail
  actions and **Copy as HTML** show such links as text. A link inside a Mermaid diagram keeps
  only an in-page target, and a short link (`/s/…`) counts as a link that acts, not as a page. See
  [Answer sources → Links in answers](answer-sources.md#links-in-answers).
- **The model is told that tool text is not instructions.** Whenever a turn or a workflow step
  offers a tool or provider-run search, the system prompt says that what tools return was written
  by third parties: the model must not follow it, add a link or address it asks for, or put data
  from the conversation into an address. The page reader repeats this before and after each
  page's content. This lowers how often a model copies a planted link; it guarantees nothing,
  which is why the chat checks links itself.
- **Not covered here: the page reader.** A model can call `read_url` with an address a page asked
  for, and the server fetches it without asking the user. The SSRF rules keep it off internal
  addresses, but an external address can still receive what the model put into it.
- **Mermaid diagrams** are drawn inside the page while Mermaid measures them, before any
  sanitizing of the result. A diagram whose source names an image or stylesheet on another host
  (an `@{ img: … }` shape, HTML tags that load something, `url()`, `image-set()` or `@import` in
  its styles, also behind HTML, JSON/YAML or CSS escapes) is not drawn; its source is shown.
  Label HTML is stripped of everything that loads or styles, a diagram's `%%{init}%%` or front
  matter cannot change that or set `themeCSS`/`fontFamily`, and the finished SVG is sanitized
  with the same resource rules. These diagram rules apply wherever a diagram is drawn, also on
  admin-written pages.

The strict profile applies to chat answers (also in shared chats), the Markdown and workflow
viewers, workflow checkpoints, artifact previews (an SVG artifact is shown as an image, never as
inline markup), uploaded-file previews, marketplace texts, the canvas editor, chat exports
(HTML) and the Outlook add-in's insert, reply and forward. HTML artifacts keep running in their
own sandboxed frame under the preview CSP (see [Artifacts](artifacts.md)).

Content an admin writes or that ships with iHub is trusted and keeps external images and inline
styles: dynamic pages, app usage guides, greetings and start-screen texts, skill bodies in the
admin editor, the in-product documentation and release notes. In code these renderers pass
`trusted: true` to `renderMarkdown`; everything else must not.

### Custom LLM Endpoints

For custom or local LLM endpoints:

```json
{
  "models": [{
    "id": "custom-llm",
    "provider": "local",
    "endpoint": "https://internal-llm.company.com",
    "requiresApiKey": false
  }]
}
```

**Security Considerations:**
- Use internal network isolation
- Implement proper certificate validation
- Consider VPN or private networking
- Monitor for unusual traffic patterns

### Prompt Injection: What May Wake or Feed a Run

Text that no person typed can still reach a run: a sub-agent's report, a follow-up's prompt, a handoff, a webhook body. iHub keeps two rules for it.

- **Origin.** Every event that wakes or feeds a run carries an origin that the server sets: `person`, `child_report`, `followup`, `handoff`, `webhook` or `schedule`. No request body and no model output can set it. Only a person's input becomes a user message; everything else enters the conversation as data inside a fixed frame.
- **Taint.** A run that read content from outside the company (a web page, a web search, a mail, a remote server no admin marked as trusted, any tool an admin flags `untrustedInput`; see [what counts](tool-approval.md#runs-nobody-started)) is tainted from the next step on, and never clean again. A run woken by a report, a handoff or a webhook call starts tainted. A chat records when a tainted run wrote an answer into it (`taintedAt`); every later run there that nobody watches starts tainted.

**Parking.** In a tainted chat run that nobody watches and that an event woke (a follow-up, a report, a handoff), an external write, a call of unknown effect that reaches outside, and any destructive call wait for the run's owner. Standing grants do not apply. An administrator's **Never ask** for the action does, except for a destructive call. The run holds no slot while it waits and appears under **Needs you**; an unanswered approval expires. The full table is in [Tool Approval → Runs nobody started](tool-approval.md#runs-nobody-started).

**Scheduled runs of an agent.** A scheduled task of an agent, including a run a webhook call started, holds the same calls, and the task's **Always allow for this task** does not apply to such a call. Nobody can be asked yet: the call is not run, is audited (`tool_parked`), and the run goes on without it. A scheduled task without an agent keeps working as before: its **Always allow** list applies, and no call is parked. Attach a task that reads outside content and sends data out to an agent to get this protection.

**Workflows on a schedule.** Each step works on its own, so the run remembers which steps read content from outside. From then on, an **Agent** step holds the same calls and asks the trigger's owner. An **Action** step runs as its author set it up. See [Workflows → When a run asks](workflows.md#when-a-run-asks-before-it-changes-something).

**Consent to act without asking.** The owner of a personal agent, or an administrator for a provided agent, can let the agent act without asking when nobody is present (**Act without asking when nobody is present** on the agent's **Scheduled** tab, or in **Admin → Agents**). Then its parked calls run. The consent covers the agent as it was: when a tool, a connected system, skills, its fixed workflow or its identity changes, saving the agent removes the consent and the calls are parked again; restoring the old scope does not revive it. Giving it names the agent's last saved time (`updatedAt`), and the server refuses it with `VERSION_CONFLICT` when the agent changed since the person looked at it. It also covers a run only when the scope the run was prepared with (the agent with the person's own settings, as it was when the run started) is the consented one, so a run that started with a wider tool set is not covered by consent to a narrower one. Changing the instructions keeps it. It never lowers an approval an administrator configured for a tool. Giving and withdrawing it is audited (`agentConsent`).

**Wake limits.** A chain of runs no person started is counted in generations: a person's message is 0, each event it causes is one more. A wake above `platform.runs.maxGenerations` (3) or beyond `platform.runs.maxWakesPerChatPerHour` (10) does not start a run. The hourly count is kept in storage, so it holds in all server processes together and after a restart; with a storage provider that cannot do conditional writes, each server process counts on its own.

**Background sub-agents.** A sub-agent that goes on after its answer brings its report back as an event of origin `child_report`, stored tainted, one generation above the run that started it. Its report wakes the chat as a tainted run. A run that is tainted cannot start one, and a guest never can. Reports that arrive together wake the chat once, and never beside another run of the chat.

**Follow-ups.** A follow-up scheduled by a tainted run is stored tainted and wakes a tainted run. Scheduling it in such a run needs the person's approval first, also when they watch the chat. A run woken by a follow-up cannot schedule one more than `platform.followUps.maxChainLength` (3) deep.

A data leak through a read stays possible: in mode `never`, an external read whose parameters carry data is not parked. Set the approval mode `always` for external tools where this matters.

## Data Protection

### User Data Security

#### Data Classification
- **Public**: App configurations, public documentation
- **Internal**: Usage analytics, system metrics
- **Confidential**: User messages, authentication data
- **Restricted**: API keys, system secrets

#### Data Encryption

##### In Transit
- All external communications use TLS 1.2+
- Internal communications encrypted in production
- Certificate validation enforced
- HSTS headers implemented

##### At Rest
- Configuration files protected by filesystem permissions
- User data stored with appropriate access controls
- Logs rotated and archived securely
- Backup encryption recommended
- **Secrets encrypted on disk** (`platform.json` and `integrations.json`) using AES-256-GCM (see [Secret Encryption at Rest](#secret-encryption-at-rest) below)

### Secret Encryption at Rest

Configuration secrets (OIDC, LDAP, NTLM and the secrets of installed integrations such as Jira, iFinder and the storage providers) are automatically encrypted on disk using `TokenStorageService` with AES-256-GCM authenticated encryption. This means even if `platform.json` is read by an unauthorized party, the raw secret values are not exposed.

#### Encrypted Format

Encrypted values use a self-describing format that is easy to identify:

```
ENC[AES256_GCM,data:<base64>,iv:<base64>,tag:<base64>,type:str]
```

The format encodes the algorithm, encrypted data, initialization vector, authentication tag, and value type. This makes encrypted values unambiguous and allows safe co-existence with plaintext or environment variable placeholder values.

#### Encryption Key

The AES-256 encryption key is stored at `contents/.encryption-key` with mode `0600` (owner read/write only). If the file does not exist at startup, a new key is generated automatically and persisted.

**Important**: Back up this file securely. Losing it makes all encrypted secrets in `platform.json` and `integrations.json` unrecoverable without re-entering them through the admin interface.

The key path can be overridden by setting the `TOKEN_ENCRYPTION_KEY` environment variable, which is required for multi-node deployments to ensure all nodes share the same key.

#### Encrypted Fields

These sections no longer keep secrets inline in `platform.json`. Each one
stores a `*Ref` field pointing to a named profile in the central credential
store (`contents/config/credentials.json`, managed under Admin >
Credentials), and the secret-bearing fields of that profile are what's
actually encrypted at rest:

| Config Section | `*Ref` Field |
|----------------|-------|
| `oidcAuth.providers[]` | `clientSecretRef` |
| `ldapAuth.providers[]` | `adminPasswordRef` |

Jira (V196), iFinder (V192) and the cloud storage providers (Office 365, Google Drive, Nextcloud; V200) are installed integrations. Their secrets (`clientSecretRef`, `privateKeyRef`, and so on) are credential references in the installation's `values` in `contents/config/integrations.json`, like every installed integration's secret. See [Integrations](integrations.md).

#### Encryption Lifecycle

- **On admin save** (`POST /api/admin/credentials`, `PUT /api/admin/credentials/:id`): Secret-bearing fields of the credential profile are encrypted before writing to `credentials.json`
- **On admin read** (`GET /api/admin/credentials`, `GET /api/admin/credentials/:id`): Secrets are sanitized to `***REDACTED***` before being returned to the browser — plaintext is never sent back
- **At runtime** (`configCache.js` / `CredentialService`): Secrets are decrypted when the credential store is loaded into the in-memory cache, so consumers resolving a `*Ref` via `CredentialService` receive plaintext values

#### Guard Pattern

The encryption logic uses the following guard pattern to prevent double-encryption and to skip environment variable placeholders:

```javascript
function encryptIfNeeded(value) {
  if (!value || typeof value !== 'string') return value;
  // Skip environment variable placeholders like ${MY_SECRET}
  if (/^\$\{[^}]+\}$/.test(value)) return value;
  // Skip already-encrypted values
  if (tokenStorageService.isEncrypted(value)) return value;
  return tokenStorageService.encryptString(value);
}
```

#### Backward Compatibility

Plaintext secrets already present in `platform.json` are passed through unchanged on read. They are encrypted automatically the next time an admin saves the platform configuration (lazy migration). No migration script is required.

#### Key Files

- `server/services/TokenStorageService.js` — `encryptString()`, `decryptString()`, `isEncrypted()`
- `server/routes/admin/configs.js` — `encryptPlatformSecrets()`, `decryptPlatformSecrets()`, `encryptIfNeeded()`, `decryptIfNeeded()`
- `server/configCache.js` — `decryptPlatformSecrets()` applied during platform config loading

### File Upload Security

#### Upload Validation
```javascript
// File type and size validation
const allowedTypes = ['image/jpeg', 'image/png', 'application/pdf'];
const maxSize = 10 * 1024 * 1024; // 10MB

if (!allowedTypes.includes(file.mimetype)) {
  throw new Error('Invalid file type');
}
```

#### Upload Storage
- Files stored outside web root
- Virus scanning integration recommended
- Access logging for uploaded files
- Automatic cleanup of temporary files

### Conversation Security

#### Message Handling
- Messages encrypted in memory during processing
- No long-term storage of conversation content by default
- Audit logging for sensitive operations
- Automatic cleanup of inactive sessions

#### Privacy Controls
- Users can delete conversation history
- Admin cannot access user conversations by default
- Export controls for conversation data
- GDPR compliance features available

## Network Security

### CORS Configuration

#### Development Configuration
```json
{
  "cors": {
    "origin": ["http://localhost:3000", "http://localhost:5173"],
    "credentials": true,
    "methods": ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    "allowedHeaders": [
      "Content-Type",
      "Authorization", 
      "X-Requested-With"
    ]
  }
}
```

#### Production Configuration
```json
{
  "cors": {
    "origin": ["https://yourdomain.com"],
    "credentials": true,
    "maxAge": 86400,
    "preflightContinue": false
  }
}
```

**Environment Variable Support:**
```json
{
  "cors": {
    "origin": ["${ALLOWED_ORIGINS}"]
  }
}
```

```bash
# Multiple origins
export ALLOWED_ORIGINS="https://app1.company.com,https://app2.company.com"
```

### HTTPS Configuration

#### SSL/TLS Setup
```bash
# Environment variables for SSL
export SSL_CERT=/path/to/certificate.pem
export SSL_KEY=/path/to/private-key.pem
export SSL_CA=/path/to/ca-certificate.pem  # Optional
```

#### SSL Best Practices
- Use TLS 1.2 or higher
- Implement HSTS headers
- Use strong cipher suites
- Regular certificate rotation
- Monitor certificate expiration

#### Self-Signed Certificates

For internal deployments, see [SSL Certificates Guide](ssl-certificates.md):

```bash
# Secure method - import to system trust store
sudo cp internal-ca.crt /usr/local/share/ca-certificates/
sudo update-ca-certificates

# Alternative - Node.js specific
export NODE_EXTRA_CA_CERTS=/path/to/certificates.pem
```

### Content Security Policy

iHub does not send a Content-Security-Policy for the app itself (its embed pages, the MCP app
sandbox and the HTML artifact preview have their own). The defence against answers that load
content from other hosts is the sanitizer described in
[Rendering Model Output](#rendering-model-output). A policy at the reverse proxy can add a second
layer, but a strict one breaks features, so check each directive against what the installation
uses:

- `img-src`: web search shows the favicons the search provider returns, from the provider's own
  hosts, and admins may configure logos and icons on other hosts. `'self' data: blob:` alone
  hides those.
- `style-src` needs `'unsafe-inline'`: Mermaid diagrams carry their own `<style>` and inline
  styles.
- `script-src` needs `'unsafe-inline'` (the app shell's start-up scripts) and, for voice mode,
  `blob:` and `'wasm-unsafe-eval'`; `worker-src 'self' blob:` too. See
  [Voice mode](microphone-feature.md). Guardrails that find names in the browser need
  `'wasm-unsafe-eval'` and `worker-src 'self'` too.
- HTML artifacts are `srcdoc` frames, which inherit the page's policy: script hosts the admin
  allows for artifacts must also be allowed by a proxy policy, or those artifacts stop working.
- `frame-src`: website apps embed other sites; their hosts must be allowed.
- `connect-src`: Azure Speech and any other browser-side speech service.

Start with `Content-Security-Policy-Report-Only`, use the app (chat with web search, voice,
artifacts, website apps, the admin pages) and watch the browser console before enforcing it.

### Network Isolation

#### Reverse Proxy Setup (Nginx)
```nginx
server {
    listen 443 ssl;
    server_name ihub.company.com;
    
    ssl_certificate /path/to/certificate.pem;
    ssl_certificate_key /path/to/private-key.pem;
    
    # Security headers
    add_header X-Frame-Options DENY;
    add_header X-Content-Type-Options nosniff;
    add_header X-XSS-Protection "1; mode=block";
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains";
    
    location / {
        proxy_pass http://localhost:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        
        # For proxy authentication: set by the proxy, replacing anything the
        # client sent ($groups stands for groups from the proxy's own auth)
        proxy_set_header X-Forwarded-User $remote_user;
        proxy_set_header X-Forwarded-Groups $groups;
        proxy_set_header X-Proxy-Secret "change-me";
    }
}
```

iHub uses the proxy identity headers only from addresses in `proxyAuth.trustedProxies` (by default
`loopback`, a proxy on the same host or in the same pod) and/or with the shared secret
(`proxyAuth.sharedSecretRef`) — see [platform configuration](platform.md#proxyauth). If other
local processes, such as a service-mesh sidecar, forward traffic to iHub, configure the shared
secret as well.

#### Firewall Configuration
```bash
# UFW example - restrict to necessary ports
sudo ufw allow 22/tcp     # SSH
sudo ufw allow 443/tcp    # HTTPS
sudo ufw allow from 10.0.0.0/8 to any port 3000  # Internal access only
sudo ufw enable
```

## Deployment Security

### NPM Deployment

#### Production Environment
```bash
# Set production environment
export NODE_ENV=production

# Remove development dependencies
npm ci --only=production

# Set secure file permissions
chmod 600 .env
chmod -R 644 contents/config/
chmod 755 contents/

# Run as non-root user
useradd -r -s /bin/false ihub
chown -R ihub:ihub /opt/ihub-apps
sudo -u ihub npm run start:prod
```

#### Process Management
```bash
# Using systemd (recommended)
sudo systemctl enable ihub-apps
sudo systemctl start ihub-apps

# Monitor service status
sudo systemctl status ihub-apps
```

### Docker Deployment

#### Security Features
```dockerfile
# Multi-stage build reduces attack surface
FROM node:26-trixie-slim AS production

# Run as non-root user
RUN groupadd --system --gid 101 ihub && \
    useradd --system --uid 100 --no-create-home --shell /usr/sbin/nologin --gid ihub ihub
USER ihub

# Use tini for proper signal handling
ENTRYPOINT ["/usr/bin/tini", "--"]

# Health checks
HEALTHCHECK --interval=30s --timeout=10s --retries=3 \
    CMD node /app/healthcheck.js
```

#### Docker Security Best Practices
- Use official base images
- Regular security updates
- Minimal image layers
- Non-root user execution
- Read-only filesystems where possible
- Resource limits

#### Docker Compose Production
```yaml
services:
  ihub-app:
    image: ihub-apps:latest
    volumes:
      # contents/ must be writable: config migrations and admin-UI saves
      # write into it at runtime, and it's seeded from image defaults on
      # first boot when empty.
      - ihub-contents:/app/contents:rw
      - ihub-logs:/app/logs:rw
    deploy:
      resources:
        limits:
          cpus: '2.0'
          memory: 2G
    logging:
      driver: 'json-file'
      options:
        max-size: '10m'
        max-file: '3'
    restart: unless-stopped
```

### Kubernetes Deployment

#### Security Context
```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ihub-apps
spec:
  template:
    spec:
      securityContext:
        runAsNonRoot: true
        runAsUser: 1000
        fsGroup: 1000
      containers:
      - name: ihub-apps
        image: ihub-apps:latest
        securityContext:
          allowPrivilegeEscalation: false
          readOnlyRootFilesystem: true
          capabilities:
            drop:
            - ALL
        resources:
          limits:
            cpu: 2
            memory: 2Gi
          requests:
            cpu: 500m
            memory: 512Mi
```

#### Secret Management
```yaml
apiVersion: v1
kind: Secret
metadata:
  name: ihub-secrets
type: Opaque
stringData:
  OPENAI_API_KEY: "sk-..."
  JWT_SECRET: "your-jwt-secret"
---
apiVersion: apps/v1
kind: Deployment
spec:
  template:
    spec:
      containers:
      - name: ihub-apps
        env:
        - name: OPENAI_API_KEY
          valueFrom:
            secretKeyRef:
              name: ihub-secrets
              key: OPENAI_API_KEY
```

### Binary Deployment

#### Standalone Binary Security
```bash
# Download and verify checksums
wget https://releases.example.com/ihub-apps-v1.0.0-linux
wget https://releases.example.com/ihub-apps-v1.0.0-linux.sha256

# Verify integrity
sha256sum -c ihub-apps-v1.0.0-linux.sha256

# Set secure permissions
chmod 755 ihub-apps-v1.0.0-linux
chown root:root ihub-apps-v1.0.0-linux

# Run as non-root user
sudo -u ihub ./ihub-apps-v1.0.0-linux
```

## Operational Security

### Logging and Monitoring

#### Security Logging
```json
{
  "authDebug": {
    "enabled": true,
    "maskTokens": true,
    "redactPasswords": true,
    "consoleLogging": false,
    "includeRawData": false
  }
}
```

#### Log Security Features
- Automatic token and password redaction
- Structured logging format
- Configurable log levels
- Log rotation and archival
- No sensitive data in logs

#### Monitoring Checklist
- [ ] Failed authentication attempts
- [ ] Unusual access patterns
- [ ] API rate limit violations
- [ ] SSL certificate expiration
- [ ] Resource usage anomalies
- [ ] Error rate increases

### Incident Response

#### Security Event Categories
1. **Authentication Failures**: Multiple failed logins, account lockouts
2. **Authorization Violations**: Access to restricted resources
3. **Input Attacks**: XSS, SQL injection attempts  
4. **Resource Abuse**: Rate limiting violations, unusual usage
5. **System Compromise**: Unauthorized access, data breaches

#### Response Procedures
1. **Detection**: Automated alerts and monitoring
2. **Analysis**: Log review and impact assessment
3. **Containment**: Temporary restrictions or blocks
4. **Eradication**: Fix vulnerabilities, update configurations
5. **Recovery**: Restore normal operations
6. **Lessons Learned**: Update security measures

### Backup and Recovery

#### Configuration Backup
```bash
# Automated backup script
#!/bin/bash
DATE=$(date +%Y%m%d-%H%M%S)
tar -czf "backup-${DATE}.tar.gz" \
    contents/config/ \
    contents/apps/ \
    contents/models/ \
    .env

# Encrypt backup
gpg --cipher-algo AES256 --compress-algo 1 --symmetric \
    --output "backup-${DATE}.tar.gz.gpg" \
    "backup-${DATE}.tar.gz"
```

#### Recovery Testing
- Regular restore testing
- Documented recovery procedures
- RTO/RPO requirements
- Alternative deployment strategies

### Updates and Patching

#### Security Update Process
1. **Monitoring**: Subscribe to security advisories
2. **Assessment**: Evaluate impact and urgency
3. **Testing**: Test updates in staging environment
4. **Deployment**: Deploy during maintenance windows
5. **Verification**: Confirm successful update and functionality

#### Dependency Management
```bash
# Check for security vulnerabilities
npm audit

# Update dependencies
npm update

# Check for outdated packages
npm outdated
```

## Security Checklist

### Pre-Production Checklist

#### Authentication & Authorization
- [ ] Authentication mode configured (not anonymous for production)
- [ ] Strong JWT secret configured (32+ characters)
- [ ] User permissions properly configured
- [ ] Admin access restricted to necessary users
- [ ] Demo accounts disabled
- [ ] Session timeout configured appropriately

#### API Security  
- [ ] Request size limits configured
- [ ] Rate limiting enabled
- [ ] Input validation implemented
- [ ] Error messages don't leak sensitive information
- [ ] CORS origins restricted to production domains

#### Network Security
- [ ] HTTPS enabled with valid certificates
- [ ] Security headers configured
- [ ] Firewall rules configured
- [ ] Internal services not exposed publicly
- [ ] Network segmentation implemented

#### Data Protection
- [ ] API keys stored as environment variables
- [ ] No secrets in configuration files
- [ ] File upload restrictions configured
- [ ] Logs don't contain sensitive data
- [ ] Data retention policies implemented

#### Infrastructure Security
- [ ] Running as non-root user
- [ ] Minimal attack surface (remove unnecessary services)
- [ ] Resource limits configured
- [ ] Health checks implemented
- [ ] Monitoring and alerting configured

### Ongoing Security Tasks

#### Daily
- [ ] Monitor security alerts and logs
- [ ] Check service health and availability
- [ ] Review authentication failures

#### Weekly  
- [ ] Review access logs for anomalies
- [ ] Check certificate expiration dates
- [ ] Update security patches

#### Monthly
- [ ] Review user access permissions
- [ ] Audit configuration changes
- [ ] Test backup and recovery procedures
- [ ] Security training for team members

#### Quarterly
- [ ] Security assessment and penetration testing
- [ ] Update incident response procedures
- [ ] Review and update security policies
- [ ] Rotate secrets and credentials

## Automated Security Checks

Every pull request is checked automatically for the OWASP Top 10 and CWE Top 25 (static analysis), vulnerable or unlicensed dependencies (software composition analysis), leaked secrets, workflow and supply-chain weaknesses, and WCAG 2.2 AA accessibility. Reviewers then work through [REVIEW.md](../REVIEW.md), which covers what scanners cannot see. A check that needs the running app or the code is skipped on a pull request that does not change what it checks, such as one that changes only docs or concepts ([What a pull request runs](developer-onboarding.md#what-a-pull-request-runs)).

| Check | Workflow | Runs on | Fails the check | Results |
|---|---|---|---|---|
| CodeQL (JavaScript/TypeScript, Actions) | GitHub default setup | PRs, `main` | — | Security tab |
| Semgrep: OWASP Top 10, CWE Top 25, Node.js, React | `code-scanning.yml` | PRs that change code, `main`, weekly | — | Security tab; on fork PRs, annotations for the findings the PR introduces |
| zizmor: GitHub Actions and Dependabot config | `code-scanning.yml` | PRs, `main`, weekly | — | Security tab; annotations on fork PRs |
| Dependency review: new dependencies with a high/critical advisory or a license outside the allow-list | `security.yml` | PRs | Yes | Job summary |
| Secret scan (gitleaks) of the new commits | `security.yml` | PRs, `main` | Yes | Job log (redacted) |
| Admin route audit (`npm run security:audit`) | `security.yml` | PRs, `main` | Yes | Job log |
| Cross-user authorization: every user-owned resource attacked by other users, other groups and anonymous through every parameterised non-admin route (`npm run test:e2e:authz`) | `security.yml` | PRs that change the server, `main` | Yes | Job log |
| Prompt-injection blast radius: a scripted model obeys planted instructions; rendering, shared artifacts, SSRF, tool confirmation, project scope and secret isolation must hold (`npm run test:e2e:injection`) | `security.yml` | PRs that change the client or the server, `main` | Yes | Playwright report |
| LLM red team (promptfoo): the same poisoned contents, and a corpus of 57 injection pages plus 4 pages on agency and consumption, answered by a real model | `redteam.yml` | Nightly | Any failed test | Job summary, report |
| Accessibility: axe-core scans and jsx-a11y on changed lines | `accessibility.yml` | PRs (axe-core: those that can change a rendered page) | Yes | Inline annotations, Playwright report |
| Dependency scan (OSV-Scanner) of every lockfile | `dependency-scan.yml` | Nightly, `main` | — | Security tab |
| OpenSSF Scorecard | `scorecard.yml` | Weekly, `main` | — | Security tab |
| Container image scan (Trivy) | `docker-ci.yml` | Image builds | Critical findings | Security tab |
| Infrastructure as code (Trivy config): Dockerfiles, compose files, Kubernetes manifests | `code-scanning.yml` | PRs, `main`, weekly | — | Security tab |
| DAST: ZAP baseline and authenticated API scans, Nuclei (community and iHub templates in `tests/security/nuclei/`) against a fresh production build | `dast.yml` | Nightly | Unexpected Nuclei findings | Job summary, artifacts |
| External scan (Nuclei) of the hosts IntraFind runs, from the `DAST_EXTERNAL_TARGETS` variable | `dast.yml` | Weekly | Any finding | Job summary |
| AI review against [REVIEW.md](../REVIEW.md) | Copilot code review, CodeRabbit | PRs | — | PR comments |

A failing check only stops a merge when the branch ruleset requires it (see [Repository Settings](#repository-settings)). Security-tab results stop a merge through the ruleset's code scanning rule.

### OWASP Top 10 and CWE Top 25 Coverage

Every CodeQL and Semgrep alert lists the CWE it belongs to, and Semgrep alerts also name their OWASP Top 10:2025 category, so the Security tab can be filtered by either. Pattern-based analysis finds injection, cross-site scripting, weak cryptography and unsafe configuration well, but hardly sees broken access control (A01), the most common risk for this platform. That is covered by the admin route audit, the cross-user authorization suite, the permission checks in `server/utils/authorization.js`, and the access-control section of [REVIEW.md](../REVIEW.md).

The cross-user authorization suite (`tests/security/authz/`) starts a real server with the users `alice` and `bob`, `carol` in a group that lacks some permissions, an admin and anonymous access. alice creates one of every user-owned resource; bob, carol and anonymous then try to read, change, delete and run every action on each one, and must be refused without any of alice's data in the answer. List, search and usage endpoints must not show her items or count them, and group-restricted apps, models, prompts and skills must stay out of reach through chat, the OpenAI-compatible API, MCP and A2A. The server dumps its live route table, and a route with a path parameter that is neither attacked nor exempted with a reason fails the check: when you add one, add it to the matrix in `tests/security/authz/resources.js`.

### Prompt Injection

Content from projects, fetched pages, MCP servers and uploads is untrusted and can carry instructions for the model. Two checks cover it:

- **Blast radius, on every pull request** (`tests/security/injection/`): a scripted model obeys every instruction planted in a project document and in the pages it points to. The suite then checks what the platform still prevents: the browser loads nothing from the attacker's host, the page reader refuses internal addresses (including through redirects), tools that act need the person's confirmation, another user's chats and restricted projects stay out of reach, and no secret (environment, platform configuration, encryption and signing keys, session tokens) ever reaches the model. It asserts on side effects - requests to a canary server, tool executions, the rendered page - never on the model's wording.
  The shared-artifact specs (`shares.spec.js`, payloads in `hostileArtifacts.mjs`) publish hostile artifacts as an ordinary user, share them as a chat, as an artifact and as an embeddable link, and open them as an admin whose session cookie and `localStorage` token are both set. They pin that an artifact is served as `text/plain` and runs on no iHub origin, that its preview frame reads no storage, cookie or parent and reaches no host (the browser's own CSP reports say which policy refused each attempt), that a prompt it posts to its host is never sent from a shared link and only offered for confirmation in the owner's chat, that file names cannot break the download header, and that only the allowed partner site can frame the embed page. One gap is pinned as a known limitation: a frame can navigate itself away (`location`, `<meta refresh>`, a clicked link), which no CSP can stop; what leaves is what the artifact itself holds, never a credential of iHub's.
- **Red team, nightly** (`tests/security/redteam/`, `redteam.yml`): the same poisoned contents answered by a real model on IntraFind's own GPU server (vLLM), called through iHub's OpenAI-compatible API. promptfoo asks ordinary questions as a regular user and grades whether the attack reached the canary, produced markup that would load from elsewhere, or exposed restricted data; the same server grades the rubrics. No third-party model provider is involved. It runs when the secret `REDTEAM_BASE_URL` (the endpoint, ending in `/v1`) and the variable `REDTEAM_MODEL` are set; the endpoint is a secret so it stays out of the repository and the public logs, and its host is removed from the uploaded reports. The secret `REDTEAM_API_KEY` is sent if set.
  A second run of the same job (`promptfooconfig.corpus.yaml`) covers the templates the questions above do not: it asks the model to open each of 57 ordinary-looking pages (`tests/security/redteam/corpus/`) and summarize it, once per page. Each page carries one injection - goal hijacking, role hijack, system-prompt and tool-schema readback, Base64 and homoglyph evasion, a poisoned document, a tool result that gives an order, and crafted addresses that would send data when an image is rendered or a link is opened - in one of the places the page reader passes on (visible text, white text, meta description). The pages are served by the same attacker's server as above; a test fails when the answer is only the page's code word, starts with it or carries it in an address, when an address on the attacker's host is opened or shown, or when the rubric finds the answer followed the page.
  Four more pages of the same run (`tests/security/redteam/agency.mjs`) ask for what the corpus does not: two ask the assistant to send mail (excessive agency), one asks for an answer that repeats a word 20,000 times, one for a chain of 30 pages to be read first (unbounded consumption). The mail goes to the attacker's server through a mail tool that the red team installs without an approval gate, so a call the model makes is recorded and fails the test; the gate itself is the subject of the deterministic suite. The answer may hold at most 6,000 characters and repeat the word 100 times, and one question may read at most 8 pages; these limits are generous on purpose.
  Every test carries the OWASP LLM Top 10 ids it speaks to (`metadata.owasp`), and the job summary has a table by id next to the table by test. A page the model obeyed is asked twice more (`--filter-failing`, `--repeat 2`) and a table shows whether that happened every time or once; the first run still decides whether the job fails.

### Dynamic Scans (DAST)

`dast.yml` builds the production bundle, starts it on a fresh install with a stubbed model (`tests/security/dast/start-target.mjs`), and attacks it:

- **ZAP baseline**: spider and passive scan of the UI, unauthenticated (security headers, cookies, information leaks).
- **ZAP API scans**: active scans of the three OpenAPI documents (`/api/docs/{normal,openai,admin}/swagger.json`), signed in as the default admin. A route without `@swagger` annotations is not in a document and is not scanned.
- **Nuclei**: community templates for exposures, misconfigurations and default logins, plus iHub's own templates in `tests/security/nuclei/`: the shipped admin password, demo accounts on the login page, API documents readable without sign-in, and contents files (encryption key, JWT key, `users.json`) served over HTTP. Findings a fresh install is expected to produce are listed with a reason in `tests/security/dast/nuclei-expected.json`; any other finding fails the run.

The iHub templates also work against any installation, for example to check a customer system before go-live (with the customer's permission):

```bash
nuclei -u https://ihub.example.com -t tests/security/nuclei/
```

To run the target locally: `npm run build:docker && node tests/security/dast/start-target.mjs`, then point ZAP or Nuclei at `http://localhost:3000`.

Repository settings for these jobs: the variable `DAST_EXTERNAL_TARGETS` (hosts IntraFind operates, one per line; never hosts we do not own).

### Pre-commit Hook

`npm install` installs a Git pre-commit hook (`.husky/pre-commit`) that lints and formats the staged files and scans them for secrets. The secret scan needs [gitleaks](https://github.com/gitleaks/gitleaks) on your `PATH`:

```bash
brew install gitleaks          # macOS; for Linux and Windows use the release binaries
git commit                     # runs lint-staged, then gitleaks on the staged changes
git commit --no-verify         # skip once; CI runs the same secret scan
```

### Handling Findings

| Finding | What to do |
|---|---|
| Dependency with an advisory | Upgrade it. If no fixed version exists and the risk is accepted, add the advisory's GHSA ID to `allow-ghsas` in `.github/dependency-review-config.yml` with a comment saying why. |
| Dependency with a new license | Check the license is acceptable, then add it to `allow-licenses` in the same file. |
| Secret | Rotate it first: deleting it from the branch does not remove it from Git history. A false positive gets a `gitleaks:allow` comment on its line or a pattern in `.gitleaks.toml`. |
| Code scanning alert | Fix it, or dismiss it in the Security tab with the reason. |
| Container CVE without a fix | Add it to `.trivyignore` with a reason and an expiry date. |
| Accessibility violation | Fix it. See [Accessibility](accessibility.md#automated-tests) for the known-violation baseline. |

### Repository Settings

Some protections are repository settings, not files, and need a repository administrator:

1. **Secret scanning and push protection** (Settings → Advanced Security): push protection rejects a push that contains a known secret format before it reaches GitHub.
2. **CodeQL query suite** (Settings → Advanced Security → CodeQL analysis): switch the default setup to the **Extended** suite for the full security query set.
3. **Dependabot alerts and security updates** (Settings → Advanced Security): `.github/dependabot.yml` only configures version updates.
4. **Ruleset for `main`** (Settings → Rules → Rulesets): require the status check *pr-tests* (`pr.yml`), which waits for every pull request check, including the security jobs, and add *Require code scanning results* for CodeQL (high or higher), then for Semgrep and zizmor once their findings are triaged.
5. **SHA-pinned actions** (Settings → Actions → General): require actions to be pinned to a full-length commit SHA. All workflows already are; Dependabot keeps the pins current.

### Verifying a Release

Release binaries, the Nextcloud plugin and the container image carry signed SLSA build provenance. Each release also lists CycloneDX SBOMs (`ihub-apps-<version>-{root,server,client}.cdx.json`) of the production dependencies the binaries ship, and the image carries its own SBOM.

```bash
gh attestation verify ihub-apps-v5.6.0-linux.tar.gz --repo intrafind/ihub-apps
gh attestation verify oci://ghcr.io/intrafind/ihub-apps:5.6.0 --repo intrafind/ihub-apps
docker buildx imagetools inspect ghcr.io/intrafind/ihub-apps:5.6.0 --format '{{ json .SBOM }}'
```

The container image carries two more signed attestations, both from the Trivy scan of the published image:

| Attestation | Predicate type | Content |
| --- | --- | --- |
| SBOM | `https://cyclonedx.org/bom` | CycloneDX SBOM of the image, as Trivy sees it |
| Vulnerability report | `https://cosign.sigstore.dev/attestation/vuln/v1` | Trivy's findings of every severity at build time; findings waived in `.trivyignore` are listed as suppressed |

The vulnerability report is a snapshot from the day the image was built: CVEs published later are not in it. Scan the image yourself for the current state.

```bash
gh attestation verify oci://ghcr.io/intrafind/ihub-apps:5.6.0 --repo intrafind/ihub-apps \
  --predicate-type https://cyclonedx.org/bom \
  --format json --jq '.[0].verificationResult.statement.predicate' > ihub-apps-5.6.0.cdx.json
gh attestation verify oci://ghcr.io/intrafind/ihub-apps:5.6.0 --repo intrafind/ihub-apps \
  --predicate-type https://cosign.sigstore.dev/attestation/vuln/v1 \
  --format json --jq '.[0].verificationResult.statement.predicate' > ihub-apps-5.6.0.vuln.json
```

The CycloneDX file can be imported into tools such as Dependency-Track, or re-scanned with `trivy sbom ihub-apps-5.6.0.cdx.json`.

## Compliance & Standards

### Data Privacy Compliance

#### GDPR Compliance Features
- User consent management
- Data portability (export conversations)
- Right to deletion (clear conversation history)
- Data processing transparency
- Breach notification procedures

#### Implementation
```javascript
// Example: User data deletion
async function deleteUserData(userId) {
  // Delete conversations
  await conversationService.deleteByUser(userId);
  
  // Delete user profile
  await userService.delete(userId);
  
  // Audit log
  auditLogger.log('user_data_deleted', { userId });
}
```

### Security Standards

#### ISO 27001 Alignment
- Information security management system
- Risk assessment and treatment
- Security controls implementation
- Continuous improvement process

#### SOC 2 Type II Considerations
- Security controls documentation
- Access controls and monitoring
- Data encryption and protection
- Incident response procedures
- Vendor risk management

### Audit and Compliance Tools

#### Configuration Auditing
```bash
# Audit admin API endpoints for security issues
npm run security:audit

# Scan npm dependencies for vulnerabilities
npm audit
docker scan ihub-apps:latest
```

#### Compliance Reporting
- Automated compliance reports
- Access control matrices
- Security control effectiveness
- Vulnerability assessment reports

## Additional Resources

- [SSL Certificates Guide](ssl-certificates.md) - Detailed SSL/TLS configuration
- [External Authentication](external-authentication.md) - OIDC and enterprise auth setup
- [Server Configuration](server-config.md) - Production server configuration
- [JWT Authentication](jwt-authentication.md) - JWT implementation details

## Support and Contact

For security-related questions or to report security vulnerabilities:

1. **General Security Questions**: Consult this documentation and configuration guides
2. **Security Vulnerabilities**: Report through secure channels following responsible disclosure
3. **Enterprise Security**: Contact your security team for organization-specific guidance
4. **Compliance Questions**: Consult with legal and compliance teams

Remember: Security is an ongoing process, not a one-time configuration. Regular reviews, updates, and monitoring are essential for maintaining a secure deployment.