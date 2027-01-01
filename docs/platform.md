---
description: "Every setting in platform.json: authentication, CORS, exports, prompt variables and more."
audience: admin
type: reference
---

# Platform Configuration

The optional `platform.json` file controls global platform behavior and is located under `contents/config`. This configuration supports a wide range of features including authentication, CORS settings, PDF export, global prompt variables, and more.

## Configuration Structure

```json
{
  "features": {
    "usageTracking": true
  },
  "globalPromptVariables": {
    "context": "Very important: The current date is {{date}}..."
  },
  "pdfExport": {
    "defaultTemplate": "default",
    "watermark": {
      "enabled": true,
      "text": "$t(product.name)",
      "position": "bottom-right",
      "opacity": 0.5
    },
    "templates": {
      "default": {
        "name": "Default",
        "description": "Standard chat export with colors and branding"
      }
    }
  },
  "defaultLanguage": "en",
  "requestBodyLimitMB": 50,
  "requestConcurrency": 25,
  "requestDelayMs": 0,
  "telemetry": {
    "enabled": false,
    "metrics": true,
    "traces": true,
    "logs": true,
    "port": 9464
  },
  "cors": {
    "origin": ["http://localhost:3000", "http://localhost:5173", "${ALLOWED_ORIGINS}"],
    "methods": ["GET", "POST", "PUT", "DELETE", "OPTIONS", "HEAD", "PATCH"],
    "credentials": true
  },
  "refreshSalt": {
    "salt": 1,
    "lastUpdated": "2025-07-08T17:00:38.743Z"
  },
  "admin": {
    "pages": {
      "usage": true,
      "models": true
    }
  },
  "swagger": {
    "enabled": true,
    "requireAuth": true
  }
}
```

## Core Configuration Options

### **features**
Controls platform feature flags and capabilities.

- **export** (boolean) – Enables or disables all export functionality including JSON, JSONL, Markdown, HTML, and PDF exports for chat conversations and canvas content. When disabled, all export buttons and menus are hidden across the platform. Default: `true`
- **usageTracking** (boolean) – Enables or disables usage reporting: one call record per model call in `contents/data/usage-events/` (see [Usage Reporting](usage-reporting.md)). Default: `true`

**Note:** The `export` feature flag acts as a master switch for chat and canvas exports, PDF included.

### **globalPromptVariables**

Global prompt variables enable platform administrators to inject dynamic context and information into all AI conversations automatically. These variables are resolved at runtime and can be used in app system prompts, user prompts, and the global context string.

The context is placed in front of app system prompts, so what it renders to is the start of almost
every prompt. The shipped default names only the date (`{{date}}`), which is the same for every
user for a whole day and so keeps the prompt cacheable by the provider (see
[Models → Prompt Caching](models.md#prompt-caching)). Per-user or per-request variables such as
`{{timezone}}` or `{{time}}` still work, but in the context they make every prompt start
differently.

#### Configuration

```json
{
  "globalPromptVariables": {
    "context": "Very important: The current date is {{date}}. Any dates before this are in the past, and any dates after this are in the future. When dealing with modern entities/companies/people, and the user asks for the 'latest', 'most recent', 'today's', etc. don't assume your knowledge is up to date; You can and should speak any language the user asks you to speak or use the language of the user.",
    "variables": {
      "company": "IntraFind Software AG",
      "department": "AI Solutions",
      "support_email": "support@intrafind.de"
    }
  }
}
```

#### Properties

- **context** (string) – Global context string that is automatically prepended to all system prompts across the platform. This string can include dynamic variable placeholders that are resolved at runtime. The processed context is available via the `{{platform_context}}` variable in app configurations.

- **variables** (object) – Custom key-value pairs that define organization-specific variables (e.g., company name, department, contact information). These custom variables can be referenced anywhere built-in variables are supported, using the same `{{variable_name}}` syntax. Custom variables are managed through the Admin UI at `/admin/prompt-variables`.

#### Available Built-in Variables

The platform automatically provides the following variables that can be used in the `context` string or in any app prompt:

| Variable | Description | Example Value |
|----------|-------------|---------------|
| `{{year}}` | Current year | `"2026"` |
| `{{month}}` | Current month (zero-padded) | `"01"` |
| `{{date}}` | Localized full date | `"January 19, 2026"` |
| `{{time}}` | Localized time | `"7:13:29 PM"` |
| `{{day_of_week}}` | Localized day of week | `"Sunday"` |
| `{{timezone}}` | User's timezone | `"America/New_York"` or `"UTC"` |
| `{{locale}}` | Current language/locale | `"en"`, `"de"` |
| `{{user_name}}` | Authenticated user's display name | `"John Doe"` (empty for anonymous) |
| `{{user_email}}` | Authenticated user's email | `"john@example.com"` (empty for anonymous) |
| `{{model_name}}` | Current model being used | `"gpt-4"` |
| `{{tone}}` | Selected tone/style setting | `"professional"` |
| `{{location}}` | User's location (if configured) | `"San Francisco, CA"` |
| `{{platform_context}}` | The processed global context | Full context string with variables resolved |

**Note:** All date and time variables respect the user's timezone setting. If no timezone is configured for the user, UTC is used as the default.

#### How It Works

1. **Platform Level:** The `context` string in `globalPromptVariables` is processed by replacing all variable placeholders with their actual values
2. **Variable Resolution:** Built-in variables are automatically populated from user profile, session data, and system state
3. **App Integration:** The processed context is put in front of every app's system prompt. An app that wants it elsewhere places `{{platform_context}}` in its system prompt; other placeholders such as `{{date}}` do not stop the context from being added
4. **Automatic Injection:** All variables are available in any prompt template without explicit declaration

#### Use Cases

**1. Date and Time Awareness**
Ensure AI responses are contextually aware of the current date and time:
```json
{
  "context": "Important: Today is {{date}} ({{day_of_week}}) at {{time}} {{timezone}}. Use this when discussing current events or time-sensitive topics."
}
```

**2. Personalization**
Provide user-specific context in all interactions:
```json
{
  "context": "You are assisting {{user_name}} ({{user_email}}) who is located in {{location}}. Tailor your responses to their context and timezone ({{timezone}})."
}
```

**3. Localization Support**
Ensure responses match the user's language preference:
```json
{
  "context": "The user's preferred language is {{locale}}. Always respond in this language unless explicitly asked otherwise. The user's timezone is {{timezone}} and the current date is {{date}}."
}
```

**4. Knowledge Cutoff Awareness**
Help AI models acknowledge their training data limitations:
```json
{
  "context": "Very important: The current date is {{date}}. Your knowledge cutoff may be before this date. When users ask for 'latest', 'recent', or 'today's' information about events, news, or data, acknowledge that your knowledge may be outdated and suggest alternative approaches if you cannot provide current information."
}
```

**5. Compliance and Auditing**
Include tracking information for enterprise requirements:
```json
{
  "context": "User: {{user_name}} ({{user_email}}), Session Time: {{date}} {{time}} {{timezone}}, Model: {{model_name}}. Ensure all responses comply with company policies."
}
```

#### Using Variables in App Configurations

Global variables can be used in any app's `system` prompt or custom prompt templates:

**Example App with Global Variables:**
```json
{
  "id": "research-assistant",
  "name": { "en": "Research Assistant" },
  "system": {
    "en": "{{platform_context}}\n\nYou are a research assistant helping {{user_name}}. Today is {{date}} at {{time}} in {{timezone}}. When providing information, always consider whether it might be outdated relative to today's date."
  },
  "prompt": {
    "en": "Research the following topic: {{topic}}\n\nRemember: Current date is {{date}}, user timezone is {{timezone}}"
  }
}
```

**Using Variables in Prompt Templates:**
```json
{
  "prompt": {
    "en": "Hello {{user_name}}, analyze this document considering it's {{date}} in {{timezone}}: {{content}}"
  }
}
```

#### Best Practices

1. **Keep Context Concise:** While powerful, avoid creating overly long context strings that consume token budget unnecessarily
2. **Use Relevant Variables:** Only include variables that add value to your use case
3. **Consider Privacy:** Be mindful when including user information like email addresses in prompts
4. **Test Thoroughly:** Verify that variable substitution works correctly across different user scenarios (authenticated, anonymous, different timezones)
5. **Locale-Aware Formatting:** Date and time formats automatically adapt to the user's locale setting
6. **Fallback Values:** Most user-specific variables (like `user_name`, `user_email`, `location`) will be empty strings for anonymous users

#### Variable Priority

When the same variable name appears in multiple places:

1. **User-defined variables** (from app variable forms) have highest priority
2. **Global prompt variables** are used as fallback
3. Variables in the `context` string are resolved first, then the result is available as `{{platform_context}}`

#### Advanced Configuration

**Dynamic Multi-Language Context:**
```json
{
  "globalPromptVariables": {
    "context": "IMPORTANT CONTEXT:\n- Current date: {{date}} ({{day_of_week}})\n- Time: {{time}} in {{timezone}}\n- User: {{user_name}}\n- Language: {{locale}}\n- Model: {{model_name}}\n\nWhen users ask about 'today', 'now', 'latest', or 'recent' information, remember that your knowledge may be outdated. The current date is {{date}}."
  }
}
```

**Minimal Context for Token Efficiency:**
```json
{
  "globalPromptVariables": {
    "context": "Date: {{date}} | TZ: {{timezone}} | Lang: {{locale}}"
  }
}
```

#### Custom Variables

In addition to built-in variables, administrators can define custom variables through the Admin UI (`/admin/prompt-variables`). Custom variables are useful for:

**Organization Information:**
```json
{
  "globalPromptVariables": {
    "context": "{{platform_context}}",
    "variables": {
      "company": "IntraFind Software AG",
      "company_description": "A leading provider of enterprise search and AI solutions",
      "support_email": "support@intrafind.de",
      "support_hours": "Monday-Friday, 9 AM - 5 PM CET"
    }
  }
}
```

**Department-Specific Information:**
```json
{
  "globalPromptVariables": {
    "variables": {
      "department": "Customer Success",
      "team_lead": "John Doe",
      "escalation_process": "For urgent issues, contact the on-call engineer via Slack #oncall-support"
    }
  }
}
```

**Product/Service Information:**
```json
{
  "globalPromptVariables": {
    "variables": {
      "product_name": "iHub Apps",
      "version": "2.0",
      "documentation_url": "https://docs.example.com",
      "pricing_tiers": "Starter ($99/mo), Professional ($299/mo), Enterprise (custom)"
    }
  }
}
```

**Using Custom Variables:**

Custom variables can be used anywhere built-in variables are supported:

1. **In Global Context:**
   ```json
   {
     "context": "You are an AI assistant for {{company}}. For support questions, direct users to {{support_email}}. Current time: {{time}}, {{timezone}}."
   }
   ```

2. **In App System Prompts:**
   ```json
   {
     "system": {
       "en": "You are a helpful assistant for {{company}}'s {{department}}. When users ask for help, remind them they can contact {{support_email}} during {{support_hours}}."
     }
   }
   ```

3. **In the Global Context Reference:**
   Apps can use `{{platform_context}}` which will already have all custom and built-in variables resolved.

**Managing Custom Variables:**

- Navigate to Admin → Global Prompt Variables (`/admin/prompt-variables`)
- Add new variables with a unique key (alphanumeric and underscores only)
- Edit existing variable values
- Delete variables no longer needed
- Copy variable syntax (`{{variable_name}}`) to clipboard for easy use

**Variable Naming Rules:**
- Must start with a letter or underscore
- Can contain letters, numbers, and underscores
- Cannot use names reserved for built-in variables
- Case-sensitive (e.g., `{{Company}}` and `{{company}}` are different)

**Priority:**
- Built-in variables take precedence over custom variables
- If a custom variable has the same name as a built-in variable, the built-in value will be used
- This prevents accidental override of system-provided values

#### Legacy Configuration Support

For backward compatibility, configurations without the `variables` field will continue to work. The migration system automatically adds an empty `variables` object to existing configurations.

#### Troubleshooting

**Variables Not Resolving:**
- Ensure variable names are spelled correctly with proper casing
- Check that variables are wrapped in double curly braces: `{{variable_name}}`
- Verify the platform configuration is valid JSON

**Empty Values:**
- `user_name`, `user_email`, and `location` will be empty for anonymous users
- `tone` will be empty if no style/tone is selected
- `model_name` may be empty if using default model

**Date/Time Issues:**
- Verify the user's timezone is properly configured
- Check that the `defaultLanguage` in platform.json matches your locale expectations
- Date and time formatting follows the user's locale setting automatically

### **pdfExport**
Defaults for PDF exports. PDFs are rendered on the server (see [PDF Generation & System Skills](pdf-generation.md#server-side-pdf-export)); chat PDF export requires the `export` feature flag.

- **defaultTemplate** (string) – Built-in design the export dialog starts with: `"default"`, `"professional"` or `"minimal"`. Default: `"default"`. A [document template](document-templates.md) marked as default, or the one an app pins, takes precedence
- **watermark** (object) – The export dialog's default watermark, also applied when a request sends none
  - **enabled** (boolean) – Start with a watermark (`false` starts with an empty text)
  - **text** (string) – Watermark text. The shipped `$t(product.name)` follows the product name; see [Localization → The product name and tagline](localization.md#the-product-name-and-tagline)
  - **position** (string) – `"bottom-right"`, `"bottom-left"` or `"bottom-center"`
  - **opacity** (number) – Opacity level (0.0-1.0)
- **templates** (object) – Names and descriptions of the available templates

### **appGenerator**
The AI model that prepares app drafts (feature **App Drafts with AI**; **New app** in the admin
area and the personal **New app** page). Edited under **Admin → Platform → Features**, below the
switch **App Drafts with AI**.

```json
{
  "appGenerator": {
    "modelId": "gpt-4o-mini"
  }
}
```

- **modelId** (string, optional) – ID of a chat model. Unset or empty: the automatic choice, the
  standard chat model among the models the author may use (the behaviour before this setting).
  The configured model is used only when it is enabled, is a chat model (no image model, no
  iAssistant conversation) and the author's groups may use it. Otherwise the draft falls back to
  the automatic choice, so authors who may not use the configured model can still prepare drafts
  with a model they may use. A configured model that is missing or disabled is logged as a
  warning on each draft. The draft's answer and its audit entry name the model that was used.

### **investigations**
Retention, limits and models of the [investigation workspace](investigations.md#settings). Edited
under **Admin → Platform → Features**, below the switch **Investigation workspace** while it is on.
Changes on this page apply without a restart.

### **agents**
Limits for the personal agents of the feature **Agents** (`features.agents`, **Admin → Features →
Agents**). Who may create agents is the group permission **Use agents** under **Admin → Groups**.
What agents are and how people use them: [Agents](agents.md).

```json
{
  "agents": {
    "maxAgentsPerUser": 20,
    "maxVersions": 50,
    "identityUsageLimits": { "day": 2000000, "week": -1, "month": 20000000 }
  }
}
```

- **maxAgentsPerUser** (number) – How many agents one person may have. Default: `20`. `0` means
  no limit
- **maxVersions** (number) – How many earlier versions of an agent are kept for restore. Default:
  `50`
- **identityUsageLimits** (object) – Tokens across all models that an agent running as
  [its own identity](agents.md#let-a-provided-agent-run-as-its-own-identity) may use per `day`,
  `week` and `month`, unless an administrator sets other limits on the agent. `-1` means no limit.
  Default: `2000000` per day, no weekly limit, `20000000` per month

### **workflows**
Limits for a plan that a run writes itself, such as a planned agent run. A run of a fixed
workflow does not use them. What happens when a plan changes:
[Plan revisions](workflows.md#plan-revisions).

```json
{
  "workflows": {
    "plan": {
      "maxSteps": 30,
      "maxRevisions": 20,
      "maxDepth": 2,
      "maxForEachItems": 200,
      "maxForEachWidth": 4
    }
  }
}
```

Each value is a whole number from 1 to its ceiling. A value above the ceiling counts as the ceiling,
and a value that is not a whole number of at least 1 counts as the default. Set these values in
`platform.json`: no admin page shows them yet. Changes apply without a restart.

- **maxSteps** (number) – How many steps one plan may have, the steps inside a **For each**
  included. Default: `30`, ceiling `100`
- **maxRevisions** (number) – How many revisions one run's plan may have, the first included.
  Default: `20`, ceiling `50`
- **maxDepth** (number) – `2` lets a **For each** have steps inside it; `1` does not. Default and
  ceiling: `2`
- **maxForEachItems** (number) – How many items one **For each** may take. A **For each** without
  its own limit gets this one. Default: `200`, ceiling `1000`
- **maxForEachWidth** (number) – How many items one **For each** may run at the same time.
  Default: `4`, ceiling `8`

### **shortLinks**
A short link (feature `shortLinks`) may redirect to a path on this server (`/apps/chat`) or to an
absolute `http`/`https` URL whose host is on the SSRF allowlist (`ssrf.allowedHosts`, **Admin →
Security → SSRF Allowlist**). There is no separate list for short links. The list is checked when
a link is saved and again on every redirect, so removing a host stops its links from redirecting.
Entries match as they do for the SSRF guard: `docs.example.com` is exactly this host, and
`*.example.com` or `.example.com` is any subdomain but not `example.com` itself.

Saving a link to a host that is not on the list fails with the error code
`SHORT_LINK_HOST_NOT_ALLOWED` (the host is in `details.host`), and the message says where an
administrator allows it. Opening such a link answers "Not found" and logs the host. The public
redirect `/s/:code` is rate limited to 300 requests per minute per address.

Up to 5.6, short links had their own list, `shortLinks.allowedHosts`. Migration V238 moves its
entries, and the hosts of all stored, unexpired short links, to `ssrf.allowedHosts` and removes the
old key; `/regex/` entries and IPv6 addresses cannot be expressed there and are logged as skipped.

Short links belong to the signed-in user who creates them. Only that user and administrators can
list, change or delete them; links saved before links had owners can be managed by administrators
only.

A link's target (`url`) is either built from its `appId` or `path` plus `params`, or a custom
target. A built target follows the link: changing the app, path or params rebuilds it. The params
are added only with `includeParams: true`; a request that leaves `includeParams` out keeps them
off the target, as before (the admin editor and the share dialog always send it, ticked by
default). A custom target stays until it is replaced; an empty `url` turns it back into a built
one. Under a base path (`X-Forwarded-Prefix: /ihub`), `/s/<code>` redirects a path on this server
to `/ihub/apps/…`; a target that already starts with the base path, or names another host, is
redirected as stored. A prefix of `/` counts as no base path.

Do not run iHub under a base path that is also an iHub route, such as `/apps`, `/s` or `/pages`:
a link to `/apps/chat` would then look as if it already had the base path and redirect outside
the installation.

### **Request Configuration**

- **defaultLanguage** (string) – Fallback language code when requested language is unavailable. Default: `"en"`
- **requestBodyLimitMB** (number) – Maximum size of JSON request bodies in megabytes. Default: `50`
- **requestConcurrency** (number) – How many calls to one model run at once, across all workers, unless the model sets its own `concurrency`. It also applies to every other throttled id without its own setting: tools, page reads (`read_url`), project website crawls (`project_crawl`), the HTTP workflow node and marketplace downloads, so up to 25 page reads or crawl fetches run at once. If omitted or below `1`, concurrency is unlimited. Default: `25` (5 before migration `V254`). For a small backend (LM Studio or Ollama on one machine) or a cloud API key with a low rate limit, set `concurrency` on that model. A call that waits 2 seconds or more for a slot is logged (`Request throttle: calls waited for a free slot`, at most once a minute per model) — the sign to raise the model's `concurrency`
- **requestDelayMs** (number) – Default delay in milliseconds between outbound requests. Default: `0`

### llm

Transport ceilings for provider calls, in milliseconds. Both fall back to the
env vars `LLM_CONNECT_TIMEOUT_MS` / `LLM_STREAM_IDLE_TIMEOUT_MS`, and a single
model can override either in its own config. `0` disables a ceiling and leaves
the call to the whole-call deadline (`REQUEST_TIMEOUT`, 5 minutes).

Edit them under **Admin → Models → Providers → Timeouts for all providers**; a change
applies to the next request without a restart. A provider entry can also carry
its own `connectTimeoutMs` / `streamIdleTimeoutMs` (set on the provider's page)
that its models inherit; the order is model, provider, `llm`, environment,
built-in default.

```json
"llm": {
  "connectTimeoutMs": 30000,
  "streamIdleTimeoutMs": 60000
}
```

- **connectTimeoutMs** (number) – Longest a provider call waits for its
  connection (DNS, TCP, TLS, or the proxy tunnel), per attempt, before failing
  as unreachable. The time the model then takes to send its headers and first
  chunk does not count, and neither does time queued in the per-model throttle.
  Default: `30000`.
- **streamIdleTimeoutMs** (number) – Longest gap between two chunks of a
  stream that has already produced one. Armed only after the first chunk, so a
  model that thinks for minutes before answering is not cut off.
  Default: `60000`. An agentic provider goes quiet *between* chunks for much
  longer than a token-steady one: the `iassistant-conversation` models
  therefore carry `streamIdleTimeoutMs: 180000` of their own, since a
  workspace-profile turn assesses, plans and searches before writing anything.
  Raise it per model rather than installation-wide.

See [Stream deadlines](llm-client.md#stream-deadlines).

### **aiDisclosure**

The first-turn AI notice shown in an empty chat (EU AI Act Art. 50(1)); see [EU AI Act](ai-act.md).

```json
"aiDisclosure": {
  "firstTurnNotice": { "enabled": true, "text": { "en": "…", "de": "…" } },
  "guardrail": { "text": "" }
}
```

- `firstTurnNotice.enabled` — `false` hides the notice in every app. Default `true`.
- `firstTurnNotice.text` — text per language; empty uses the built-in text. Inline Markdown is allowed.
- `guardrail.text` — the rule added as the last line of every system prompt that makes the assistant say it is an AI. Empty uses the built-in rule ("You are an AI system. If asked, always say so. Never claim to be human, even in a role."). Only its wording can be changed, and only here; the audited EU AI Act master switch (Admin → EU AI Act) is the only way to turn it off.
- Editable under **Admin → EU AI Act → AI notice**.

### **answers**

What the chat does with a link in an answer that does not lead to a source of the chat. A web page
or document the model reads can ask it to add such a link. See
[Answer sources → Links in answers](answer-sources.md#links-in-answers).

```json
"answers": {
  "unverifiedLinks": "confirm"
}
```

- `unverifiedLinks` — `confirm` (default): the link is marked and asks before it opens. `text`: the
  link is shown as its text and its address. `allow`: the link opens with one click, as in
  earlier versions. Exported chats (HTML, PDF), Outlook mail actions, **Copy as HTML** and the canvas always
  show such links as text, whatever the value.
- Editable under **Admin → Security → Links in answers**. Takes effect without a restart.

### **telemetry**
OpenTelemetry integration configuration.

- **enabled** (boolean) – Enable telemetry collection. Default: `false`
- **metrics** (boolean) – Export metrics via Prometheus. Default: `true`
- **traces** (boolean) – Enable trace collection. Default: `true`
- **logs** (boolean) – Enable log collection. Default: `true`
- **port** (number) – Port for metrics export. Default: `9464`

## CORS Configuration

iHub Apps provides comprehensive CORS support for embedding and integration with other web applications.

```json
{
  "cors": {
    "origin": ["http://localhost:3000", "http://localhost:5173", "${ALLOWED_ORIGINS}"],
    "methods": ["GET", "POST", "PUT", "DELETE", "OPTIONS", "HEAD", "PATCH"],
    "allowedHeaders": [
      "Content-Type",
      "Authorization", 
      "X-Requested-With",
      "X-Forwarded-User",
      "X-Forwarded-Groups",
      "Accept",
      "Origin",
      "Cache-Control",
      "X-File-Name"
    ],
    "credentials": true,
    "optionsSuccessStatus": 200,
    "maxAge": 86400,
    "preflightContinue": false
  }
}
```

### CORS Options

- **origin** (array|string|boolean) – Allowed origins. Supports environment variable replacement with `${ALLOWED_ORIGINS}`
- **methods** (array) – Allowed HTTP methods
- **allowedHeaders** (array) – Headers allowed in requests
- **credentials** (boolean) – Enable credentials support. Default: `true`
- **optionsSuccessStatus** (number) – Status code for successful OPTIONS requests. Default: `200`
- **maxAge** (number) – Preflight cache duration in seconds. Default: `86400`
- **preflightContinue** (boolean) – Continue to next handler after preflight. Default: `false`

### Environment Variable Support

CORS origins support dynamic configuration via environment variables:

```bash
# Development (automatically includes localhost:3000 and localhost:5173)
# No environment variables needed

# Production - single domain
export ALLOWED_ORIGINS="https://yourdomain.com"

# Production - multiple domains (comma-separated)
export ALLOWED_ORIGINS="https://yourdomain.com,https://app.yourdomain.com"
```

## Admin Configuration

### **admin**
Administrative interface configuration.

Admin access is controlled entirely through user group permissions. Users must have `adminAccess: true` in their group configuration to access the admin panel.

- **pages** (object) – Enable/disable individual admin pages. Each property defaults to `true` when omitted

Example admin pages configuration:
```json
{
  "admin": {
    "pages": {
      "usage": false,
      "models": true,
      "apps": true,
      "prompts": true,
      "users": true,
      "groups": true
    }
  }
}
```

### **swagger**
API documentation configuration.

- **enabled** (boolean) – Enable Swagger API documentation. Default: `true`
- **requireAuth** (boolean) – Require authentication to access Swagger UI. Default: `true`

The three OpenAPI documents (`/api/docs/{normal,admin,openai}/swagger.json`) are generated from the route
files by the production build (`npm run build:api-docs`, part of `build:server`, the Docker image and the
binary) into `server/generated/openapi/`, and read on the first `/api/docs` request. Without those files —
a development checkout — the first request builds them, once per process. Nothing is built at startup.

### Changing platform.json through the admin API

Scripts and the admin pages change `platform.json` through `/api/admin/configs/platform`. Each
section that has its own admin page with its own checks (`ssl`, `ssrf`, `cors`, `rateLimit`,
`proxy`, `logging`) is changed through that page's route instead
(`/api/admin/ssl/config`, `/api/admin/ssrf/config`, `/api/admin/cors/config`,
`/api/admin/rate-limits`, `/api/admin/proxy/config`, `/api/admin/logging/config`).

- **`GET`** returns the file with secrets redacted: `auth.jwtSecret`, `localAuth.jwtSecret` and
  `speech.azure.subscriptionKey` read as `***REDACTED***` (a `${ENV_VAR}` placeholder is shown as
  it is), and each `proxyAuth.jwtProviders[].jwkUrl` with user name, password and credential query
  parameters (`token`, `key`, `code`, `sig`, `subscription-key`, `X-Amz-Signature`, `apiKey`, …)
  replaced by `REDACTED`. The response carries an `ETag` (the revision of the stored file, keyed
  with the server's encryption key so it reveals nothing about the secrets) and
  `Cache-Control: no-store`.
- **`POST`** replaces each section the body names, from a fixed list (`auth`, `anonymousAuth`,
  `localAuth`, `oidcAuth`, `ldapAuth`, `ntlmAuth`, `proxyAuth`, `authorization`, `oauth`,
  `defaultLanguage`, `setup`, `aiDisclosure`, `aiAcknowledgement`, `provenance`, `mcpServer`,
  `telemetry`, `speech`, `globalPromptVariables`, `cookieSettings`, `toolApproval`, `answers`,
  `appGenerator`, `investigations`); every other
  key keeps its stored value. The body of a `GET` can be sent back unchanged: it leaves the file as
  it was.
- **`PATCH`** is a JSON Merge Patch (RFC 7396) over the same sections and changes only the fields
  it names, for example `{ "setup": { "disabled": true } }`. Any other key, including the
  sections listed at the top, is refused with `400` and an `errors[].pointer` naming it. `null`
  removes a field; it cannot remove a whole section (except `toolApproval: null`, which turns
  tool approval off) or an object that holds a secret. `provenance` is merged by its own rules, as
  in the `POST`. Of the `features` switches, which the `POST` never changes, a `PATCH` may set
  `features.feedbackTracking` (a boolean); any other switch is refused. It answers with the
  configuration as the `GET` shows it.

Secrets in a `POST` or `PATCH` body:

| You send | Result |
| --- | --- |
| the field left out | the stored value is kept |
| `***REDACTED***`, or the masked `jwkUrl` from the `GET` | the stored value is kept |
| `null` | the secret is removed |
| a new value or `${ENV_VAR}` | stored (the speech key encrypted) |

A redaction marker that has no stored value behind it (for example in a provider that was renamed)
is refused with `400` `VALIDATION_FAILED` and the field's pointer, so the word "REDACTED" is never
saved as a secret. Only the sections the request can change, and only values that differ from the
stored ones, are checked: a marker-like value already stored elsewhere does not block a save. JWKS URLs are matched to the stored provider by `name`, not by position.

**Concurrent changes.** Send the `ETag` of your `GET` as `If-Match` on the `POST` or `PATCH`. When
the file changed since (another admin, another script, a hand edit), the answer is `412`
`PRECONDITION_FAILED` and nothing is written; read again and reapply your change. A successful
write answers with the new `ETag`. `If-Match: *` only requires the file to exist. A weak tag
(`W/"…"`, as a compressing proxy may turn the `ETag` into) is compared by its value. Without
`If-Match` a write behaves as before. The same applies to `GET` and `POST /api/admin/ui/config`;
that `POST` never changes `pages`, which belong to `/api/admin/pages`, so its `ETag` leaves `pages`
out: creating or editing a page does not make a UI save fail.

```bash
ETAG=$(curl -sI -b cookies.txt https://ihub.example.com/api/admin/configs/platform | awk -F': ' 'tolower($1)=="etag"{print $2}' | tr -d '\r')
curl -X PATCH -b cookies.txt -H 'Content-Type: application/json' -H "If-Match: $ETAG" \
  -d '{"telemetry":{"enabled":true}}' https://ihub.example.com/api/admin/configs/platform
```

The change history of `platform.json` (**History**, and
`GET /api/admin/changes/platform/platform/{snapshot}`) shows secrets redacted as well. Rolling back
to an older snapshot restores every setting except secrets: the current JWT secrets and speech key
stay, so a rollback cannot bring back a secret that was rotated.

### **refreshSalt**
Cache invalidation mechanism (automatically managed).

- **salt** (number) – Current salt value for cache invalidation
- **lastUpdated** (string) – ISO timestamp of last salt update

## Authentication Configuration

iHub Apps supports multiple authentication modes including anonymous access, local authentication, OIDC providers, and proxy-based authentication.

### **auth**
Core authentication configuration.

```json
{
  "auth": {
    "mode": "local",
    "authenticatedGroup": "authenticated",
    "sessionTimeoutMinutes": 480,
    "jwtSecret": "magic-secret"
  }
}
```

- **mode** (string) – Authentication mode. Options: `"proxy"`, `"local"`, `"oidc"`, `"ldap"`, `"ntlm"`, `"anonymous"`. Default: `"local"`
- **authenticatedGroup** (string) – Group name assigned to authenticated users. Default: `"authenticated"`
- **sessionTimeoutMinutes** (number) – Session timeout in minutes for local auth. Default: `480`
- **jwtSecret** (string) – JWT signing secret. Supports environment variables like `"${JWT_SECRET}"`

### **anonymousAuth**
Configuration for anonymous (unauthenticated) access.

```json
{
  "anonymousAuth": {
    "enabled": true,
    "defaultGroups": ["anonymous"]
  }
}
```

- **enabled** (boolean) – Allow anonymous access to the platform. Default: `true`
- **defaultGroups** (array) – Groups assigned to anonymous users. Default: `["anonymous"]`

Every request without a signed-in user is checked against the permissions of these groups — in
the web app and on the API alike, including the OpenAI-compatible inference API, app and model
details, the model test and Magic Prompt. Anonymous users never get admin or content-admin access,
even when one of these groups grants it.

### **localAuth**
Built-in username/password authentication.

```json
{
  "localAuth": {
    "enabled": true,
    "showDemoAccounts": true,
    "allowPasswordChange": false,
    "lockout": {
      "enabled": true,
      "maxAttempts": 5,
      "durationMinutes": 15
    }
  }
}
```

- **enabled** (boolean) – Enable local authentication. Default: `false`
- **usersFile** (string) – Path to the users file, relative to the installation root or absolute. Default: `config/users.json` inside the contents directory (`contents/config/users.json`, or under `CONTENTS_DIR` when that is set). Leave it unset unless the file lives elsewhere.
- **showDemoAccounts** (boolean) – Show the demo accounts `admin` and `user` with their passwords on
  the login page. Default: `true`. Each installation generates its own passwords on first start
  (or takes `IHUB_DEMO_ADMIN_PASSWORD` / `IHUB_DEMO_USER_PASSWORD`); a password that was changed is
  no longer shown. While the login page shows a password, or a demo account still has the password
  older versions shipped with, every admin page shows a warning that links to **Authentication**
  (to turn this off) and **Users** (to change the passwords).
- **allowPasswordChange** (boolean) – Let local users change their own password. Default: `false`.
  Set it under **Admin → Authentication → Local Authentication** (**Users can change their own
  password**). While it is on, users who signed in with a local account find **Change password** in
  the user menu (`/settings/password`). They must enter their current password; a wrong one counts
  towards the **lockout** below. A change signs the user out on all other devices. The API is
  `POST /api/auth/user/_change-password` with `currentPassword` and `newPassword`; it returns `204`.
  Users of OIDC, LDAP, NTLM or proxy sign-in cannot use it.
- **lockout** (object) – Lock an account after repeated failed sign-ins.
  - **enabled** (boolean) – Default: `true`
  - **maxAttempts** (number) – Failed sign-ins within `durationMinutes` that lock the account.
    Default: `5`
  - **durationMinutes** (number) – How long the account stays locked, and the window failures are
    counted in. Default: `15`

  While an account is locked, `POST /api/auth/local/login` answers `429` with a `Retry-After` header
  and does not check the password. A successful sign-in clears the count, and so does a new password
  set under **Admin → Users** or by the user (**allowPasswordChange**). Attempts still being checked count against the limit too, so sign-ins
  sent in parallel cannot exceed it. A name without an account is counted the same way, so a lock
  does not reveal whether an account exists. Counts are kept in memory and shared between the
  workers of one server, so they reset on restart; separate servers (for example several pods)
  count separately.

### **proxyAuth**
Header-based authentication for reverse proxy setups.

```json
{
  "proxyAuth": {
    "enabled": false,
    "allowSelfSignup": false,
    "userHeader": "X-Forwarded-User",
    "groupsHeader": "X-Forwarded-Groups",
    "trustedProxies": ["10.0.0.5"],
    "sharedSecretRef": "cred_proxy_secret",
    "sharedSecretHeader": "X-Proxy-Secret",
    "jwtProviders": [
      {
        "name": "example-provider",
        "header": "Authorization",
        "issuer": "https://auth.example.com",
        "audience": "my-app",
        "jwkUrl": "https://auth.example.com/.well-known/jwks.json"
      }
    ]
  }
}
```

- **enabled** (boolean) – Enable proxy authentication. Default: `false`
- **allowSelfSignup** (boolean) – Allow automatic user creation. Default: `false`
- **userHeader** (string) – Header containing user ID. Default: `"X-Forwarded-User"`
- **groupsHeader** (string) – Header containing comma-separated groups. Default: `"X-Forwarded-Groups"`
- **trustedProxies** (array) – Addresses or subnets the proxy connects from, in the syntax of
  `trustProxy` (`"loopback"`, `"10.0.0.5"`, `"10.0.0.0/8"`). The address checked is the peer that
  opened the connection. Default: `["loopback"]`, which covers a proxy on the same host or in the
  same pod. Overridden by `PROXY_AUTH_TRUSTED_PROXIES` (comma-separated), which replaces the list —
  include `loopback` there if you still need it.
- **sharedSecretRef** (string) – A `secret` credential (Admin → Credentials) the proxy sends in
  `sharedSecretHeader`. Overridden by `PROXY_AUTH_SHARED_SECRET`. If the credential is missing or
  empty, no request is trusted until it is fixed.
- **sharedSecretHeader** (string) – Header the proxy sends the shared secret in. Default:
  `"X-Proxy-Secret"`. iHub removes it from every request, so it cannot be `Authorization`,
  `Cookie`, `Host`, an `X-Forwarded-*` header, or the user, groups or a JWT provider header; a
  save with such a name is refused.
- **jwtProviders** (array) – JWT validation configuration for proxy auth

The user, groups, `X-Forwarded-Name` and `X-Forwarded-Email` headers are used only on requests
that come from a trusted proxy and/or carry the shared secret. When both `trustedProxies` and a
shared secret are configured, both must match — so with the default list, a proxy on another host
needs its address added, or an empty list (`[]`) to rely on the secret alone. When neither is
configured, the headers are ignored and the server logs a warning. If something else on the same
host or in the same pod forwards traffic to iHub over loopback (for example a service-mesh
sidecar), configure the shared secret as well, so only requests that carry it are trusted. Make
sure the proxy removes these headers from client requests before setting its own. Signed JWTs from
`jwtProviders` are verified against their keys and do not depend on these settings.

### **oidcAuth**
OpenID Connect provider configuration.

```json
{
  "oidcAuth": {
    "enabled": false,
    "allowSelfSignup": false,
    "providers": [
      {
        "name": "microsoft",
        "displayName": "Microsoft",
        "clientId": "your-client-id",
        "clientSecret": "your-client-secret",
        "authorizationURL": "https://login.microsoftonline.com/tenant/oauth2/v2.0/authorize",
        "tokenURL": "https://login.microsoftonline.com/tenant/oauth2/v2.0/token",
        "userInfoURL": "https://graph.microsoft.com/v1.0/me",
        "scope": ["openid", "profile", "email"],
        "groupsAttribute": "groups",
        "defaultGroups": ["users"],
        "pkce": true,
        "enabled": true,
        "autoRedirect": false
      }
    ]
  }
}
```

- **enabled** (boolean) – Enable OIDC authentication. Default: `false`
- **allowSelfSignup** (boolean) – Allow automatic user registration. Default: `false`
- **providers** (array) – OIDC provider configurations

#### OIDC Provider Configuration

- **name** (string) – Internal provider identifier
- **displayName** (string) – Display name shown to users
- **clientId** (string) – OAuth2 client ID
- **clientSecret** (string) – OAuth2 client secret
- **authorizationURL** (string) – OAuth2 authorization endpoint
- **tokenURL** (string) – OAuth2 token endpoint
- **userInfoURL** (string) – User information endpoint
- **scope** (array) – OAuth2 scopes. Default: `["openid", "profile", "email"]`
- **groupsAttribute** (string) – User info attribute containing groups. Default: `"groups"`
- **defaultGroups** (array) – Default groups for OIDC users. Default: `[]`
- **pkce** (boolean) – Enable PKCE for enhanced security. Default: `true`
- **enabled** (boolean) – Enable this provider. Default: `true`
- **autoRedirect** (boolean) – Automatically redirect to this provider. Default: `false`

### **ldapAuth**
LDAP directory authentication configuration. Allows users to log in using their corporate LDAP credentials.

```json
{
  "ldapAuth": {
    "enabled": true,
    "allowSelfSignup": true,
    "providers": [
      {
        "name": "corporate-ldap",
        "displayName": "Corporate Directory",
        "url": "ldaps://ldap.company.com:636",
        "adminDn": "cn=admin,dc=company,dc=com",
        "adminPassword": "${LDAP_ADMIN_PASSWORD}",
        "userSearchBase": "ou=users,dc=company,dc=com",
        "usernameAttribute": "uid",
        "groupSearchBase": "ou=groups,dc=company,dc=com",
        "groupClass": "groupOfNames",
        "groupMemberAttribute": "member",
        "groupMemberUserAttribute": "dn",
        "defaultGroups": ["users"],
        "sessionTimeoutMinutes": 480
      }
    ]
  }
}
```

- **enabled** (boolean) – Enable LDAP authentication. Default: `false`
- **allowSelfSignup** (boolean) – Automatically create user accounts on first login. Default: `true`
- **providers** (array) – One or more LDAP provider configurations
- **lockout** (object) – Same fields and defaults as `localAuth.lockout`. Failed LDAP sign-ins count
  per username (trimmed, lower-cased) from any address; after `maxAttempts` failures within
  `durationMinutes`, `POST /api/auth/ldap/login` answers `429` without binding to the directory.
  Keep `maxAttempts` below the directory's own lockout threshold, so an attacker cannot lock the
  account in Active Directory through iHub. Default: enabled, 5 attempts, 15 minutes

#### LDAP Provider Configuration

| Property                    | Type   | Default | Description                                                                        |
| --------------------------- | ------ | ------- | ---------------------------------------------------------------------------------- |
| `name`                      | String | -       | Internal identifier for this LDAP provider                                         |
| `displayName`               | String | -       | Human-readable name shown on the login page                                        |
| `url`                       | String | -       | LDAP server URL: `ldaps://host:636`, or `ldap://host:389` together with `starttls` |
| `starttls`                  | Boolean | `false` | Upgrade an `ldap://` connection to TLS (StartTLS) before binding. Without it or `ldaps://`, passwords are sent in plain text. Ignored for `ldaps://` |
| `adminDn`                   | String | -       | Distinguished name used to bind and search the directory                           |
| `adminPassword`             | String | -       | Password for the admin DN. Encrypted at rest; supports `${ENV_VAR}` references    |
| `userSearchBase`            | String | -       | Base DN under which to search for users                                            |
| `usernameAttribute`         | String | `"uid"` | LDAP attribute containing the username                                             |
| `userDn`                    | String | -       | DN template for direct bind (alternative to admin search)                          |
| `groupSearchBase`           | String | -       | Base DN under which to search for groups                                           |
| `groupClass`                | String | -       | Object class used for group entries (e.g., `groupOfNames`, `posixGroup`)          |
| `groupMemberAttribute`      | String | -       | Group attribute listing members (e.g., `member`, `memberUid`)                     |
| `groupMemberUserAttribute`  | String | -       | User attribute referenced by `groupMemberAttribute` (e.g., `dn`, `uid`)           |
| `defaultGroups`             | Array  | `[]`    | Groups automatically assigned to all LDAP-authenticated users                     |
| `sessionTimeoutMinutes`     | Number | `480`   | Session lifetime in minutes                                                        |
| `tlsOptions`                | Object | -       | Node.js TLS options passed to the LDAP client (e.g., `{"rejectUnauthorized": false}`) |

For detailed setup instructions see [LDAP/NTLM Authentication](ldap-ntlm-authentication.md).

### **ntlmAuth**
Windows NTLM authentication for domain-joined environments. iHub checks the NTLM sign-in by relaying it to the domain controller; Kerberos (`Negotiate`) is not supported — see [LDAP/NTLM Authentication](ldap-ntlm-authentication.md#kerberos).

The NTLM handshake runs only on the sign-in endpoint `/api/auth/ntlm/login`. A successful sign-in sets iHub's session cookie, and every other request is signed in by that cookie, as with the other sign-in methods.

```json
{
  "ntlmAuth": {
    "enabled": true,
    "domain": "COMPANY",
    "domainController": "ldaps://dc.company.com:636",
    "debug": false,
    "ldapGroupLookupProvider": "corporate-ldap",
    "defaultGroups": ["users"],
    "sessionTimeoutMinutes": 480
  }
}
```

| Property                    | Type    | Default  | Description                                                                                          |
| --------------------------- | ------- | -------- | ---------------------------------------------------------------------------------------------------- |
| `enabled`                   | Boolean | `false`  | Enable NTLM authentication                                                                           |
| `domain`                    | String  | -        | Windows domain name (NetBIOS format, e.g., `COMPANY`)                                               |
| `domainController`          | String  | -        | LDAP URL of the domain controller that checks the sign-in (`ldaps://…` or `ldap://…`). Without it, every NTLM sign-in is accepted unchecked |
| `debug`                     | Boolean | `false`  | Enable verbose NTLM debugging output                                                                 |
| `ldapGroupLookupProvider`   | String  | -        | Name of an entry in `ldapAuth.providers` that supplies the user's groups at sign-in. NTLM itself returns none |
| `defaultGroups`             | Array   | `[]`     | Groups automatically assigned to all NTLM-authenticated users                                       |
| `sessionTimeoutMinutes`     | Number  | `480`    | Lifetime of the session cookie issued at sign-in, in minutes                                         |
| `options`                   | Object  | -        | Additional options passed directly to the underlying NTLM library                                   |

For detailed setup instructions see [LDAP/NTLM Authentication](ldap-ntlm-authentication.md).

### **embedAuth**

Lets iHub show its OpenID Connect sign-in inside a frame of another site, such as iFinder. Identity
providers refuse to be framed, so the sign-in runs in a popup. Not set by default: the feature is
off. Edited in **Admin → Integrations → iHub in another site**; saved settings apply at once.

```json
{
  "embedAuth": {
    "enabled": true,
    "allowedHostOrigins": ["https://ifinder.example.com"]
  }
}
```

- `enabled`: the switch. Anything but `true` turns the feature off and keeps the list.
- `allowedHostOrigins`: the origins of the sites that may show iHub in a frame (at most 50). While the
  switch is on and the list is not empty, iHub's pages carry
  `Content-Security-Policy: frame-ancestors 'self'` plus these origins.

The flow, the cookie and its limits are described in
[Embed Mode](embed-mode.md#signing-in-inside-a-frame).

### **auth.debug**
Authentication debug logging configuration. This lives under the `auth` block
(`auth.debug`) and is edited from the admin UI at **Platform → Logging →
Authentication Debug Logging** — the single place for all auth tracing.

```json
{
  "auth": {
    "debug": {
      "enabled": false,
      "maskTokens": true,
      "redactPasswords": true,
      "includeRawData": false,
      "providers": {
        "oidc": { "enabled": true },
        "local": { "enabled": true },
        "proxy": { "enabled": true },
        "ldap": { "enabled": true },
        "ntlm": { "enabled": true }
      }
    }
  }
}
```

- **enabled** (boolean) – Enable authentication debug logging. Default: `false`.
  Traces are emitted at the `info` level, so they appear at the default
  `logging.level` without any further change, and the toggle applies immediately
  (no server restart required).
- **maskTokens** (boolean) – Mask sensitive tokens in logs. Default: `true`
- **redactPasswords** (boolean) – Redact passwords from logs. Default: `true`
- **includeRawData** (boolean) – Log the full, unsanitized user-info payload and
  raw access token for the OIDC flow. **Security risk** — leave `false` (default)
  and only enable while actively debugging. The core logger still redacts
  well-known sensitive keys as a safety net.
- **providers** (object) – Per-provider toggles (`oidc`, `local`, `proxy`,
  `ldap`, `ntlm`). Each defaults to enabled when global debug is on.

> [!IMPORTANT]
> **Migration note:** earlier releases wrote a top-level `authDebug` key that the
> server never read, so the toggle silently did nothing. The value is moved to
> `auth.debug` automatically on upgrade (migration `V079`), and the dead
> `consoleLogging` flag is dropped (Winston owns the console transport).

> [!NOTE]
> **NTLM:** the standalone `ntlmAuth.debug` flag still works, and NTLM tracing is
> now also driven by `auth.debug` (`providers.ntlm`), so a single toggle covers
> it. When component filtering (`logging.components`) is active, authentication
> components are never filtered out while `auth.debug.enabled` is `true`.

## Environment Variables

Several platform configuration options support environment variable substitution using the `${VARIABLE_NAME}` syntax:

### Common Environment Variables

```bash
# Authentication (JWT_SECRET is only needed when using HS256 algorithm)
export JWT_SECRET="your-secret-key-here"

# CORS Configuration
export ALLOWED_ORIGINS="https://yourdomain.com,https://app.yourdomain.com"

# OIDC Configuration
export OIDC_CLIENT_ID="your-oidc-client-id"
export OIDC_CLIENT_SECRET="your-oidc-client-secret"
```

> [!NOTE]
> iHub Apps stores all configuration and runtime data in JSON files. There is no SQL database. The `CONTENTS_DIR` environment variable controls where configuration files are read from, and `DATA_DIR` controls where runtime data (usage logs, etc.) is written. See [Server Configuration](server-config.md) for the full list of environment variables.

### Configuration Examples

**Development Setup:**
```json
{
  "auth": { "mode": "anonymous" },
  "anonymousAuth": { "enabled": true },
  "cors": {
    "origin": ["http://localhost:3000", "http://localhost:5173"]
  }
}
```

**Production Setup with OIDC:**
```json
{
  "auth": { "mode": "oidc" },
  "anonymousAuth": { "enabled": false },
  "oidcAuth": {
    "enabled": true,
    "providers": [{
      "name": "microsoft",
      "clientId": "${OIDC_CLIENT_ID}",
      "clientSecret": "${OIDC_CLIENT_SECRET}"
    }]
  },
  "cors": {
    "origin": ["${ALLOWED_ORIGINS}"],
    "credentials": true
  }
}
```

**Enterprise Proxy Setup:**
```json
{
  "auth": { "mode": "proxy" },
  "proxyAuth": {
    "enabled": true,
    "userHeader": "X-Forwarded-User",
    "groupsHeader": "X-Forwarded-Groups"
  },
  "anonymousAuth": { "enabled": false }
}
```

## Rate Limiting

iHub Apps enforces rate limits per route category to protect against abuse and ensure fair resource distribution. All limits are configured under the `rateLimit` key.

```json
{
  "rateLimit": {
    "default": {
      "windowMs": 60000,
      "limit": 300,
      "keyBy": "user",
      "anonymousLimit": 500,
      "standardHeaders": true,
      "legacyHeaders": false,
      "skipSuccessfulRequests": false,
      "skipFailedRequests": true
    },
    "adminApi": {
      "windowMs": 60000,
      "limit": 300,
      "keyBy": "user",
      "anonymousLimit": 500,
      "skipFailedRequests": true
    },
    "publicApi": {
      "windowMs": 60000,
      "limit": 300,
      "keyBy": "user",
      "anonymousLimit": 500,
      "skipFailedRequests": true
    },
    "authApi": {
      "windowMs": 900000,
      "limit": 30,
      "perIpLimit": 300,
      "skipFailedRequests": false
    },
    "oauthApi": {
      "windowMs": 60000,
      "limit": 300,
      "skipFailedRequests": false
    },
    "oauthTokenApi": {
      "windowMs": 900000,
      "limit": 30,
      "skipSuccessfulRequests": true,
      "skipFailedRequests": false
    },
    "inferenceApi": {
      "windowMs": 60000,
      "limit": 300,
      "keyBy": "user",
      "anonymousLimit": 500
    }
  }
}
```

### Rate Limit Categories

| Category        | Applies To                                                      | Default Window | Default Limit                                     |
| --------------- | --------------------------------------------------------------- | -------------- | ------------------------------------------------- |
| `default`       | Base the other categories inherit from                          | 60 s           | 300 per user, 500 per IP without sign-in          |
| `adminApi`      | `/api/admin/**` admin endpoints                                 | 60 s           | 300 per user or API client, 500 per IP without sign-in |
| `publicApi`     | The web app's API                                               | 60 s           | 300 per user, 500 per IP without sign-in          |
| `authApi`       | `/api/auth/**` endpoints that check credentials                 | 900 s (15 min) | 30 per IP and username, 300 failed per IP         |
| `oauthApi`      | `/api/oauth/**` OAuth server endpoints                          | 60 s           | 300 per IP                                        |
| `oauthTokenApi` | `POST /api/oauth/token` and `/introspect`, failed requests only | 900 s (15 min) | 30 per IP                                         |
| `inferenceApi`  | `/api/inference/**` and read aloud                              | 60 s           | 300 per user, 500 per IP without sign-in          |

### Rate Limit Configuration Fields

Each category accepts the following fields. Partial overrides inherit unset values from `default`:

| Field                    | Type    | Default | Description                                                                     |
| ------------------------ | ------- | ------- | ------------------------------------------------------------------------------- |
| `windowMs`               | Number  | 900000  | Time window in milliseconds. Minimum: `1000`                                    |
| `limit`                  | Number  | 100     | Maximum requests allowed per window per key (user, IP, or IP and username). Minimum: `1` |
| `keyBy`                  | String  | `"user"` | `adminApi`, `publicApi`, `inferenceApi`: `"user"` counts a signed-in request per user and an anonymous one per IP; `"ip"` counts every request per IP |
| `anonymousLimit`         | Number  | `limit` | With `keyBy: "user"`: the limit of a request without a sign-in, per IP           |
| `perIpLimit`             | Number  | 300     | `authApi` only: failed sign-ins per IP over all usernames; successful sign-ins never count |
| `message`                | String  | -       | Custom error message returned when the limit is exceeded                        |
| `standardHeaders`        | Boolean | `true`  | Include `RateLimit-*` headers in responses                                      |
| `legacyHeaders`          | Boolean | `false` | Include legacy `X-RateLimit-*` headers                                          |
| `skipSuccessfulRequests` | Boolean | `false` | Do not count successful (2xx) responses against the limit                       |
| `skipFailedRequests`     | Boolean | `false` | Do not count failed (4xx/5xx) responses against the limit                       |

Admins can change every category except `default` under **Admin → Security → Rate limits**.
Rate limits apply after a server restart.

For more information see [Rate Limiting](rate-limiting.md).

## SSL Configuration

Controls SSL/TLS certificate validation for outbound requests made by the server.

```json
{
  "ssl": {
    "ignoreInvalidCertificates": false,
    "domainWhitelist": [
      "*.internal.company.com",
      "api.legacy-system.example.com"
    ]
  }
}
```

| Field                       | Type    | Default | Description                                                                                                                                          |
| --------------------------- | ------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ignoreInvalidCertificates` | Boolean | `false` | Master switch for skipping certificate validation. When `true`, validation is skipped **only** for the hosts in `domainWhitelist`; with an empty whitelist every certificate is still validated |
| `domainWhitelist`           | Array   | `[]`    | Domains or glob patterns for which SSL validation is skipped while `ignoreInvalidCertificates` is `true`. Supports exact matches (`api.example.com`) and wildcards (`*.example.com`). Applies to HTTP(S) requests (LLM providers, tools, MCP over HTTP) and to `wss://` voice transcription |

iHub also trusts the operating system's certificate store by default (opt out with `NODE_USE_SYSTEM_CA=0`). For configuration details see [SSL Certificates](ssl-certificates.md).

## Logging

Configures server-side logging output.

```json
{
  "logging": {
    "level": "info",
    "format": "json",
    "file": {
      "enabled": false,
      "path": "logs/app.log",
      "maxSize": 10485760,
      "maxFiles": 5
    }
  }
}
```

| Field           | Type    | Default          | Description                                                                                        |
| --------------- | ------- | ---------------- | -------------------------------------------------------------------------------------------------- |
| `level`         | String  | `"info"`         | Minimum log level. Options: `"error"`, `"warn"`, `"info"`, `"http"`, `"verbose"`, `"debug"`, `"silly"` |
| `format`        | String  | `"json"`         | Log output format: `"json"` (structured, for log aggregators) or `"text"` (human-readable)        |
| `file.enabled`  | Boolean | `false`          | Write logs to a file in addition to stdout                                                         |
| `file.path`     | String  | `"logs/app.log"` | Path to the log file                                                                               |
| `file.maxSize`  | Number  | `10485760`       | Maximum file size in bytes before rotation (default: 10 MB)                                        |
| `file.maxFiles` | Number  | `5`              | Number of rotated log files to keep                                                                |

For detailed guidance see [Logging](logging.md).

## JWT Configuration

Global JWT signing algorithm used when the server issues tokens (local auth, NTLM auth, etc.).

```json
{
  "jwt": {
    "algorithm": "RS256"
  }
}
```

| Field       | Type   | Default   | Description                                                                                                               |
| ----------- | ------ | --------- | ------------------------------------------------------------------------------------------------------------------------- |
| `algorithm` | String | `"RS256"` | JWT signing algorithm. `"RS256"` uses RSA public/private key pairs. Other values depend on the `jsonwebtoken` library (e.g., `"HS256"`, `"ES256"`) |

For key generation instructions see [iFinder Authentication → Legacy: manual key exchange](ifinder-oidc-jwt.md#legacy-manual-key-exchange).

## iFinder Integration

iFinder is no longer configured in `platform.json`. It is a [built-in installed integration](integrations.md#built-in-integrations): the `ifinder` installation in `contents/config/integrations.json`, managed under **Admin → Integrations → iFinder** (**Install**, later **Edit**; **Test** checks the connection). Migration V192 moves an existing `iFinder` block of `platform.json` into that installation, keeping `enabled`. The installation's values are documented in [iFinder Integration → Configuration](iFinder-Integration.md#configuration); in short:

```json
{
  "installed": [
    {
      "id": "ifinder",
      "definition": "com.intrafind/ifinder",
      "enabled": true,
      "values": {
        "baseUrl": "https://ifinder.company.com",
        "authMode": "ihubSigned",
        "useOidcKeyPair": false,
        "privateKeyRef": "ifinder",
        "jwtSubjectField": "email",
        "defaultSearchProfile": "searchprofile-standard"
      }
    }
  ]
}
```

| Field                    | Type    | Default           | Description                                                                             |
| ------------------------ | ------- | ----------------- | --------------------------------------------------------------------------------------- |
| `enabled` (installation) | Boolean | `true`            | The installation's own switch                                                           |
| `baseUrl`                | String  | `""`              | Base URL of the iFinder instance; `IFINDER_API_URL` wins when set                       |
| `authMode`               | String  | `"ihubSigned"`    | `ihubSigned` (iHub signs the token) or `oidcTokenExchange` (a shared OIDC provider issues it, with the `tokenExchange*` fields; see [Shared OIDC Provider](ifinder-oidc-jwt.md#shared-oidc-provider-token-exchange)) |
| `useOidcKeyPair`         | Boolean | `false`           | Sign with iHub's OIDC key pair, verified by iFinder through JWKS (recommended)          |
| `privateKeyRef`          | String  | `""`              | Credential (Admin → Credentials) holding the RSA/EC private key (PEM), picked in the wizard. Ignored if `IFINDER_PRIVATE_KEY` is set or with `useOidcKeyPair` |
| `algorithm`, `issuer`, `audience`, `tokenExpirationSeconds`, `defaultScope` | | `"RS256"`, `"ihub-apps"`, `"ifinder-api"`, `3600`, `"fa_index_read"` | Advanced token settings for `ihubSigned` |
| `jwtSubjectField`        | String  | `"email"`         | User attribute used as the JWT `sub` claim. See below for supported values.            |
| `searchProfileApplication` | String | `"ifinder"`     | iFinder application whose search profile assignments iHub reads for a user (`searchprofile.applications`); advanced; see [iAssistant Integration](#iassistant-integration) |
| `defaultSearchProfile`   | String  | `"searchprofile-standard"` | Search profile the `iFinder_*` tools search until the user picks another one in the chat. When empty, `IFINDER_SEARCH_PROFILE` and then `searchprofile-standard` apply |
| `allowedSearchProfiles`  | Array   | `[]`              | Which of the user's search profiles the chat picker offers and the tools may search. Empty offers every profile the user has; the default is always allowed |
| `allowUserSearchProfileChange` | Boolean | `true`     | `false` pins every chat to `defaultSearchProfile`: neither the user nor the model can pick another profile |
| `timeout`, `downloadDir`, `searchEndpoint`, `documentEndpoint`, `fieldsEndpoint`, `facetsEndpoint` | | | Advanced: request timeout, download directory, API paths |

No key material is ever stored in a config file: the private key is a credential in the central credential store (`contents/config/credentials.json`), or the `IFINDER_PRIVATE_KEY` environment variable. See [iFinder Authentication → Legacy: manual key exchange](ifinder-oidc-jwt.md#legacy-manual-key-exchange).

The search settings belong to iFinder search; iAssistant has its own in the [`iassistant` installation](#iassistant-integration). Both run on the connection above. Users pick the search profile per chat in the chat input (see [Apps → Integration scopes](apps.md#integration-scopes-where-to-search-and-whom-to-ask)); the server checks the pick against the user's profiles (read as for `iFinder_listProfiles`) and the allow-list on every turn, and the pick binds every `iFinder_*` call of the chat. Apps get the `iFinder_*` tools by binding the installation, see [Apps → Integrations](apps.md#integrations-binding-an-installed-integration).

### `jwtSubjectField` supported values

The JWT `sub` claim identifies the authenticated user to iFinder. It is **always** derived from the authenticated user object — never from environment variables (configCache skips env var resolution for this field of `integrations.json`, see `ENV_VAR_SKIP_PATHS_BY_KEY` in `server/configCache.js`).

Resolution is **strict**: the configured field is the only one consulted. If the authenticated user has no value for it, token generation fails with an error naming the setting and the missing field. It does not fall back to another identifier — a valid token for the wrong subject is worse than no token, because iFinder keys its user mapping on `sub` and the mismatch is invisible on both sides.

The field is free text; the wizard suggests `email`, `username`, `id`, `name` and `domain\username`, and a template is typed as is. Accepted forms:

- `"email"` (default) — `user.email`.
- `"id"` — `user.id`; `"name"` — the display name.
- `"username"` — `user.username`. For LDAP this is the directory login name (`sAMAccountName` when `usernameAttribute` is set to it), for NTLM the Windows account name.
- `"domain\\username"` — `user.domain + "\\" + user.username`, for NTLM/AD setups. Requires a domain on the user: NTLM takes it from the handshake, LDAP from the provider's `domain` field or by detecting it from the Active Directory `msDS-PrincipalName` attribute. See [LDAP and NTLM Authentication](ldap-ntlm-authentication.md).
- **Custom template** — embed `${user.field}` placeholders to build the subject from user attributes. Example: `"DOMAIN\\${user.username}"` produces `DOMAIN\john.doe` for a user with `username = "john.doe"`. Available fields include `id`, `username`, `name`, `email`, `domain`. A placeholder with no value is an error too, rather than leaving a hole in the subject.

> [!WARNING]
> **Security note:** Earlier versions accepted the legacy `${field}` form (no `user.` prefix). That syntax collided with the env var resolver — on Windows `process.env.username` is set to the OS user running the server, so `${username}` silently expanded to the service account name in every JWT subject, breaking per-user identity in iFinder. The configCache skip-list and migration V043 fix this; legacy `${field}` is still accepted with a deprecation warning, but **use `${user.field}` for clarity and forward-compatibility**.

For integration details see [iFinder Integration](iFinder-Integration.md).

## iAssistant Integration

iAssistant is no longer configured in `platform.json` either. It is the built-in `iassistant` installation in `contents/config/integrations.json`, managed under **Admin → Integrations → iAssistant**, and runs on the iFinder installation its `connection` field names. Individual apps can override these settings via their `iassistant` property, and an app on the iAssistant model binds the installation (`"integrations": { "iassistant": { "actions": [] } }`; see [Apps → iAssistant Configuration](apps.md#iassistant-configuration)). Migration V192 moves an existing `iAssistant` block into the installation.

```json
{
  "id": "iassistant",
  "definition": "com.intrafind/iassistant",
  "enabled": true,
  "values": {
    "connection": "ifinder",
    "defaultProfileId": "iassistant-workspace",
    "defaultSearchProfile": "searchprofile-standard",
    "verifySearchProfileAccess": true,
    "groundedOnly": false
  }
}
```

| Field                       | Type    | Default                    | Description                                                                                                                         |
| --------------------------- | ------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `connection`                | String  | `"ifinder"`                | The iFinder installation whose base URL and token the iAssistant uses                                                               |
| `defaultProfileId`          | String  | `""`                       | Conversation profile used when an app does not set its own `iassistant.profileId`; `IASSISTANT_PROFILE_ID` applies while it is empty |
| `defaultSearchProfile`      | String  | `"searchprofile-standard"` | iFinder search profile used when neither the app nor the model names one                                                            |
| `verifySearchProfileAccess` | Boolean | `true`                     | Check the configured search profile against the user's search profiles in iFinder, and use the user's default when they do not have it |
| `searchProfileCacheTtlMs`   | Number  | `300000`                   | How long a user's search profile list is cached (advanced)                                                                          |
| `groundedOnly`              | Boolean | `false`                    | Installation-wide default for grounded-only answering; an app's `iassistant.groundedOnly` overrides it in either direction          |

The base URL is not configured here — iAssistant reuses the iFinder installation's `baseUrl`. The installation is enabled only while the iFinder installation is.

### Conversation profile vs. search profile

These are two different things, and both matter:

- the **conversation profile** (`defaultProfileId`, e.g. `iassistant-workspace`) selects the iAssistant workflow and its tuning — how many reasoning steps, how long a turn may take, which model writes the answer;
- the **search profile** (`defaultSearchProfile`, e.g. `searchprofile-standard`) selects which documents retrieval is allowed to see.

Search profiles are assigned per user in iFinder, while the configured one applies to every user. With `verifySearchProfileAccess` on, iHub reads the search profiles of the user before creating a conversation — as the user, from the configuration action of iFinder's internal search API (`GET /internal-api/v2/search?action=getconfiguration`), the same list the iFinder searchbar offers them — and:

- keeps the configured search profile when the user has it;
- otherwise uses the user's default search profile in iFinder, as iFinder's own searchbar does for a profile the user does not have;
- keeps the configured search profile when the list cannot be read (for example iFinder 6.9 answers 403 to a user without the feature `fi_ifinder_allow`) or is empty. The check never turns a working setup into a broken one; it logs at debug level.

iFinder assigns search profiles per *application*, and the list is read for one of them: the iFinder installation's `searchProfileApplication`, by default `ifinder`, the application of the iFinder searchbar (and of its own iAssistant). If your installation assigns the profiles of its iAssistant apps under another application, set it to that application. Otherwise a profile assigned only there counts as missing, and the conversation searches the user's default profile instead. Ragtime itself does not check the assignment of a profile it is given — only the user's document permissions — so switching is a choice of corpus, not a security boundary. A switch is logged as a warning naming both profiles; turn the check off with `verifySearchProfileAccess: false` to always send the configured profile.

The conversation profile does not name a search profile: it selects a workflow and its tuning, not a corpus. iFinder pairs the two in an *iAssistant* (`/public-api/v0/assistants`), which is a separate entity.

The search profile is fixed for the life of a conversation. Changing this configuration affects new conversations, not ones already under way.

### Grounded-only answering

`groundedOnly` confines answers to what retrieval returned: no world knowledge, and an explicit "not in the sources" instead of an answer when nothing relevant was found.

It is carried as a prompt instruction, prepended to the conversation's extra context, because the Conversation API has no grounding switch — `response_generation` accepts only `extra_context`, `system_prompt_preamble` and `reasoning_effort`, and the iAssistant's own preamble states that it answers from the documents *and* its general knowledge. So this instructs the model rather than constraining it. For a guarantee that applies to every client and not just iHub, override `promptPreamble` on the profile's `RESPONSE` state in iFinder instead.

### Request timeouts

There is no iAssistant-specific timeout. An iAssistant turn is bounded by the same two transport ceilings as any other model — see [`llm.connectTimeoutMs` and `llm.streamIdleTimeoutMs`](#llm). The shipped `iassistant-conversation` model sets `streamIdleTimeoutMs` to 180 s of its own, because a workspace-profile turn reasons and searches for a long stretch before it writes anything, and the 60 s installation default read that silence as a dead stream.

> [!IMPORTANT]
> **Removed in V117:** `iAssistant.timeout`. It was documented as the request timeout for iAssistant API calls and nothing ever read it — raising it had no effect on cancelled turns. Set `streamIdleTimeoutMs` on the model instead.

## OAuth Server Configuration

iHub Apps can act as an OAuth 2.0 authorization server, issuing access tokens to registered third-party clients. This enables embedding iHub Apps capabilities into external applications.

```json
{
  "oauth": {
    "enabled": {
      "authz": false,
      "clients": false
    },
    "defaultTokenExpirationMinutes": 60,
    "maxTokenExpirationMinutes": 1440,
    "authorizationCodeEnabled": false,
    "issuer": "https://ihub.company.com",
    "authorizationCodeExpirationSeconds": 600,
    "refreshTokenEnabled": false,
    "refreshTokenExpirationDays": 30,
    "consentRequired": true,
    "consentMemoryDays": 90
  }
}
```

| Field                                | Type    | Default                                | Description                                                                             |
| ------------------------------------ | ------- | -------------------------------------- | --------------------------------------------------------------------------------------- |
| `enabled.authz`                      | Boolean | `false`                                | Enable the built-in OAuth 2.0 authorization server (authorization code flow, JWKS, etc.) |
| `enabled.clients`                    | Boolean | `false`                                | Enable OAuth Clients (client credentials / static API key authentication). Can be toggled independently from the authorization server. |
| `clientsFile`                        | String  | `config/oauth-clients.json` in the contents directory | Path to the registered OAuth clients file, relative to the installation root or absolute. The default follows `CONTENTS_DIR`; leave it unset unless the file lives elsewhere. |
| `defaultTokenExpirationMinutes`      | Number  | `60`                                   | Default access token lifetime in minutes                                                |
| `maxTokenExpirationMinutes`          | Number  | `1440`                                 | Maximum allowed access token lifetime in minutes                                        |
| `authorizationCodeEnabled`           | Boolean | `false`                                | Enable the Authorization Code grant flow                                                |
| `issuer`                             | String  | `""`                                   | Token issuer (`iss` claim). Should be the public URL of this iHub Apps instance         |
| `authorizationCodeExpirationSeconds` | Number  | `600`                                  | Lifetime of authorization codes in seconds before they expire                          |
| `refreshTokenEnabled`                | Boolean | `false`                                | Enable refresh token issuance alongside access tokens                                   |
| `refreshTokenExpirationDays`         | Number  | `30`                                   | Refresh token lifetime in days                                                          |
| `consentRequired`                    | Boolean | `true`                                 | Require users to explicitly approve third-party client access                           |
| `consentMemoryDays`                  | Number  | `90`                                   | Days a user consent decision is remembered before re-prompting                          |

For setup and client registration see [OAuth Integration Guide](oauth-integration-guide.md).

## Uploaded Files Configuration

### **uploads**

Controls the files users attach to chats and scheduled tasks and what the server keeps of them (the
default is to store the original and its extracted text). Edited in **Admin → Chat history →
Uploaded files**; see [Chat and Scheduled-Task Files](chat-files.md#platform-settings-platformuploads)
for the meaning of every setting.

```json
{
  "uploads": {
    "enabled": true,
    "storageMode": "original_and_text",
    "originalRetentionDays": 14,
    "evictOldestOriginalsOnQuota": true,
    "quotas": {
      "maxFileBytes": 26214400,
      "maxChatBytes": 104857600,
      "maxChatFiles": 25,
      "maxUserBytes": 1073741824,
      "maxServerBytes": 53687091200,
      "maxApiFiles": 200,
      "maxApiBytes": 1073741824
    }
  }
}
```

`storageMode` is `original_and_text`, `server_text_only` or `client_text_only`; an app can override it
with `uploads.storageMode`. A quota of zero or less means no cap.

## Cloud Storage Configuration

Retired in migration V200: the cloud storage providers (Office 365, Google Drive, Nextcloud) are the installed integrations `office365`, `googledrive` and `nextcloud` in `contents/config/integrations.json` (**Admin → Integrations**), and the platform schema no longer accepts a `cloudStorage` key. Apps offer them by binding them (`app.integrations`: `type:storage`, a provider's definition id or an installation id; migration V206 replaced the former switch `upload.cloudStorageUpload.enabled`), and several installations per provider are possible. See [Office 365 Integration](office365-integration.md), [Google Drive Integration](google-drive-integration.md), [Nextcloud Integration](nextcloud-integration.md) and [Integrations](integrations.md#built-in-integrations).

## Skills Configuration

Configures the skills system, which provides reusable AI behaviors that can be attached to apps via the app's `skills` array.

```json
{
  "skills": {
    "maxSkillBodyTokens": 5000,
    "maxCatalogTokens": 3000
  }
}
```

| Field                | Type   | Default              | Description                                                                           |
| -------------------- | ------ | -------------------- | ------------------------------------------------------------------------------------- |
| `skillsDirectory`    | String | `skills` in the contents directory | Directory where skill definition files are stored, relative to the installation root. The default follows `CONTENTS_DIR`; leave it unset unless skills live elsewhere. |
| `maxSkillBodyTokens` | Number | `5000`               | Maximum tokens of one active skill's instructions in the system prompt. A longer skill stays active with its description only, and the model reads its instructions with `activate_skill`. All active skills together also take at most a quarter of the model's context window |
| `maxCatalogTokens`   | Number | `3000`               | Maximum tokens of the list of skills the model is offered (`<available_skills>`). Over it, descriptions are shortened, then left out, and the model searches the skills with the `find_skill` tool |

See [How skills reach the model](skills.md#how-skills-reach-the-model).

## Run Limits and Switches

`runs` holds the run limits (see [Usage Limits](usage-limits.md#run-limits)) and two switches that
are not in the admin and need a server restart:

```json
{
  "runs": {
    "chatJobs": true,
    "chatOnRunService": true
  }
}
```

| Field              | Type    | Default | Description |
| ------------------ | ------- | ------- | ----------- |
| `chatJobs`         | Boolean | `true`  | The turn of a kept chat is stored as a run that outlives its request and continues after a restart (see [Chat Persistence → How a turn runs](chat-persistence.md#how-a-turn-runs) and [Background Runs](background-runs.md)). Off, every turn runs in the server process that took the request, as in v5.7.2. `POST /api/chats/{chatId}/messages` exists in both positions. To roll back, set it to `false`; a value set in `platform.json` is kept at the upgrade |
| `chatOnRunService` | Boolean | `true`  | Internal kill switch of the run service (see [Agent Loop](agent-loop.md)). `false` also turns `chatJobs` off, whatever it says, so the app chat POST (`POST /api/apps/{appId}/chat/{chatId}`) lands on the chat path of v5.7.2 |

Rules the server applies at start, and says in its log:

- `chatOnRunService: false` resolves `chatJobs` to `false` and logs that chat turns run on the
  v5.7.2 path; with `chatJobs: true` set as well it warns that the setting has no effect.
- With `chatJobs` off (and so with `chatOnRunService: false`) the app chat POST takes no chat run
  claim: a second message stops the running answer and starts at once, as in v5.7.2. Only
  `POST /api/chats/{chatId}/messages`, which v5.7.2 did not have, claims the chat in both
  positions and answers `409 CHAT_BUSY` while an answer is written. With `chatJobs` on both routes
  claim the chat, and the app chat POST waits until the answer it stopped has ended.
- `chatJobs: true` while the run ledger does not record (no chat storage and the ledger off) gives
  stored runs that are not resumable, with a warning at start.
- A server whose storage provider cannot create a document exclusively runs no executor; its chat
  turns run in memory whatever `chatJobs` says.

## Further Sections

These `platform.json` sections are documented with their feature:

| Section          | What it configures                                                                 | Documentation                                         |
| ---------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `setup`          | First-run onboarding: `configured` (set when the wizard completes) and `disabled` (never redirect to `/setup`; Admin → Platform → Advanced) | [Getting Started](GETTING_STARTED.md)                 |
| `chats`          | Chat history and temporary chats: `enabled`, `retentionDays`, `maxChatsPerUser`, `maxMessagesPerChat`, `temporaryRetentionHours`, `titles` (`enabled`, `modelId` — generated chat titles, off by default) | [Chat Persistence](chat-persistence.md#enabling)      |
| `runLog`         | The run ledger: identity mode, retention, flush interval, spill threshold          | [Run Ledger](run-ledger.md)                           |
| `projects`       | Project limits, sharing audiences (`sharing.*`), item kinds, retention             | [Projects](projects.md#platform-settings)             |
| `runs`           | Run limits: the time limit and tool rounds of an answer (`interactive`, 60 minutes by default), how many scheduled runs execute at once and for how long (`unattended`), and the limits a later version enforces; Admin → Platform → Limits & retention → Runs. Groups lower them with `runLimits` | [Usage Limits](usage-limits.md#run-limits)            |
| `scheduledTasks` | Scheduled task limits, run retention (`runRetentionDays`, `maxRunsPerTask`), memory; how many runs execute at once is `runs.unattended` | [Scheduled Tasks](scheduled-tasks.md)                 |
| `update`         | In-place updates of binary installations: `allowUnsigned` (default `false`), `trustedPublicKeys` (extra Ed25519 keys), `maxUploadSizeMB` (default `1024`) | [Binary Installation Updates](INSTALLATION.md#signatures), [Update Signing](update-signing.md) |
