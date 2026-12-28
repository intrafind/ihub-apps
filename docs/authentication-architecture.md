---
description: "How iHub's authentication modes, sessions and group inheritance work inside the server."
audience: developer
type: concept
---

# Authentication Architecture

## Overview

iHub Apps implements a sophisticated, multi-layered authentication system that supports:
- **Anonymous access** (no authentication)
- **Local authentication** (username/password)
- **LDAP authentication** (directory services)
- **NTLM/Windows authentication** (integrated Windows authentication)
- **OIDC/OAuth2** (OpenID Connect providers)
- **Proxy authentication** (reverse proxy headers)
- **JWT-based tokens** (stateless API authentication)

The system is designed for enterprise environments with flexible deployment options, including subpath deployment and base URL handling.

---

## Key Architecture Components

### 1. Server-Side Entry Point

**File**: `/server/server.js`

The server initializes in this order:
1. Load platform configuration from `contents/config/platform.json`
2. Initialize configuration cache
3. Register middleware via `setupMiddleware(app, platformConfig)`
4. Register authentication routes (`/api/auth/*`)
5. Register API routes with base path support

### 2. Middleware Setup & Chain

**File**: `/server/middleware/setup.js`

The authentication middleware chain is configured in `setupMiddleware()`:

```javascript
app.use(
  createAuthChain([
    proxyAuth,              // Step 1: Check proxy headers
    teamsAuthMiddleware,    // Step 2: Teams authentication
    jwtAuthMiddleware,      // Step 3: JWT token validation
    localAuthMiddleware,    // Step 4: Local auth placeholder
    ldapAuthMiddleware,     // Step 5: LDAP auth placeholder
    ntlmAuthMiddleware      // Step 6: NTLM handshake, /api/auth/ntlm/login only
  ])
);
```

**Critical Detail**: The middleware chain is wrapped in `createAuthChain()` which:
- Skips auth for static assets and SPA routes
- Runs middleware in sequence until one sets `req.user`
- Allows middleware to silently pass (not setting `req.user`) for optional authentication

After the auth chain completes, a final middleware enhances the user with permissions:
```javascript
app.use((req, res, next) => {
  if (req.user && !req.user.permissions) {
    req.user = enhanceUserWithPermissions(req.user, authConfig, platformConfig);
  }
  next();
});
```

---

## Authentication Flows by Method

### Authentication Method 1: NTLM (Windows Integrated Authentication)

**Files**: 
- `/server/middleware/ntlmAuth.js`
- `/server/routes/auth.js` (GET and POST /api/auth/ntlm/login)
- `/docs/ldap-ntlm-authentication.md`

#### NTLM Configuration

Add to `contents/config/platform.json`:

```json
{
  "ntlmAuth": {
    "enabled": true,
    "domain": "EXAMPLE",
    "domainController": "ldaps://dc.example.com:636",
    "debug": false,
    "ldapGroupLookupProvider": "corporate-ldap",
    "defaultGroups": ["ntlm-users"],
    "sessionTimeoutMinutes": 480
  }
}
```

#### NTLM Authentication Flow

The NTLM handshake runs only on the sign-in endpoint `/api/auth/ntlm/login` (GET for the browser,
POST for API clients). Every other request, API calls and SPA pages alike, is signed in by iHub's
own `authToken` session cookie, the same way as after a local, LDAP or OIDC sign-in. Each NTLM
handshake is a logon at the domain controller, so keeping it on one endpoint means a wrong password
counts as one failed logon, not one per API call.

1. **Browser starts the sign-in**
   - The auth gate or the login screen sends the browser to
     `GET /api/auth/ntlm/login?returnUrl=…`
   - `GET /api/auth/status` returns `autoRedirect: { provider: 'ntlm', url: '<basePath>/api/auth/ntlm/login' }`
     for a signed-out browser when NTLM is the only enabled sign-in method (anonymous off), or when
     the browser has the `ntlmRequested` cookie (it signed in with Windows before; logout clears
     it). The client follows `autoRedirect` without a click, the same mechanism as OIDC
     `autoRedirect`, and also when the session cookie expires. With several methods enabled, the
     user clicks "Windows sign-in" on the login screen.

2. **NTLM Middleware Processing** (`ntlmAuthMiddleware`)

   a. **Login path only**
   ```javascript
   if (!ntlmAuth.enabled || !isNtlmLoginPath(req.path)) {
     return next(); // all other requests: session cookie (jwtAuthMiddleware)
   }
   ```

   b. **Express-NTLM Middleware Invocation**
   ```javascript
   const ntlmMiddleware = getNtlmMiddleware(ntlmAuth);
   ntlmMiddleware(req, res, (err) => {
     // express-ntlm populates req.ntlm if authenticated
     // may send 401 challenge with WWW-Authenticate header
   });
   ```

3. **NTLM Challenge-Response**
   - express-ntlm sends HTTP 401 with `WWW-Authenticate: NTLM` header
   - Browser responds with NTLM negotiation token
   - express-ntlm relays the messages to the domain controller, which accepts or rejects the logon
   - If the browser sends no domain (a machine outside the domain), express-ntlm uses
     `ntlmAuth.domain`
   - After a rejection, the account's next NTLM answers are held back for 60 seconds (429) so they
     do not count as further failed logons

4. **Session start** (`processNtlmLogin`)
   - Builds the user from `req.ntlm`, looks up groups (below) and persists the user
   - Always issues the `authToken` session cookie; its lifetime is `ntlmAuth.sessionTimeoutMinutes`
     (default 480)
   - Sets the `ntlmRequested=1` cookie
   - GET redirects to `returnUrl?ntlm=success`; POST answers JSON

   On any failure (domain controller rejected the logon, did not answer within 5 seconds, NTLM
   disabled, cooldown after a rejection) GET redirects to `/?auth=error&message=…`, which the auth
   gate shows on its login screen. POST answers problem+json with the failure status (403 rejected,
   429 cooldown, 503 domain controller timeout).

5. **Group Lookup**
   - express-ntlm returns only `UserName`, `DomainName`, `Workstation` and `Authenticated`; it
     never reads groups
   - When `ldapGroupLookupProvider` names an entry in `ldapAuth.providers`, the server queries
     that provider for the user's groups at sign-in (`lookupLdapGroupsForUser`)
   - Without it the user gets only `defaultGroups`

6. **Group Mapping**
   ```javascript
   const mappedGroups = mapExternalGroups(groups); // Uses groups.json mappings
   user.groups = mappedGroups;
   ```

#### NTLM in Development vs Production

**Development Mode** (`npm run dev`):
```
Client (5173) --> Vite Proxy --> Server (3000)
    └─ The proxy keeps each browser connection on one upstream connection,
       so the NTLM handshake on /api/auth/ntlm/login works without any flag
```

**Production Mode**:
```
Client Browser --HTTPS--> Server
    └─ NTLM challenge-response only on /api/auth/ntlm/login
    └─ All other requests use the authToken session cookie
    └─ Works only in Windows environments
    └─ Requires domain controller accessibility
```

#### NTLM Group Retrieval

`domainController` only checks the sign-in: express-ntlm relays the NTLM messages to it as an LDAP
bind and reports success or failure. Groups come from a separate LDAP provider:
1. **Configure an LDAP provider** in `ldapAuth.providers` with admin bind credentials and group
   search (`ldapAuth.enabled` can stay `false`)
2. **Name it** in `ntlmAuth.ldapGroupLookupProvider`
3. The server looks up the user's groups in that provider at sign-in and maps them through
   `groups.json`

---

### Authentication Method 2: Proxy Authentication

**Files**: `/server/middleware/proxyAuth.js`

#### Configuration

```json
{
  "proxyAuth": {
    "enabled": true,
    "userHeader": "x-forwarded-user",
    "groupsHeader": "x-forwarded-groups",
    "jwtProviders": [
      {
        "name": "external-provider",
        "header": "authorization",
        "jwkUrl": "https://auth.example.com/.well-known/jwks.json",
        "issuer": "https://auth.example.com",
        "audience": "api"
      }
    ]
  }
}
```

#### Flow

1. Reverse proxy (nginx, Apache, etc.) sets headers:
   - `X-Forwarded-User: username`
   - `X-Forwarded-Groups: group1,group2,group3`
   - `Authorization: Bearer <token>` (optional, for JWT validation)

2. Server extracts user from headers
3. JWT tokens validated if jwtProviders configured
4. User enhanced with permissions based on groups

---

### Authentication Method 3: Local Authentication

**Files**: `/server/middleware/localAuth.js`

#### Configuration

```json
{
  "localAuth": {
    "enabled": true,
    "usersFile": "contents/config/users.json",
    "showDemoAccounts": true,
    "sessionTimeoutMinutes": 480
  }
}
```

#### Flow

1. **POST /api/auth/login**
   ```javascript
   {
     "username": "user123",
     "password": "<password>"
   }
   ```

2. **Server authenticates** against users.json
3. **JWT token generated**
4. **HttpOnly cookie set**: `authToken`
5. **Token returned** in response for backward compatibility

#### JWT Token Structure

```javascript
{
  sub: "username",          // User ID
  id: "username",
  username: "username",
  name: "User Name",
  email: "user@example.com",
  groups: ["authenticated", "users"],
  authMode: "local",
  iat: <timestamp>,
  exp: <timestamp>,
  iss: "ihub-apps",
  maxAge: "7d"
}
```

---

### Authentication Method 4: LDAP Authentication

**Files**: `/server/middleware/ldapAuth.js`

#### Configuration

```json
{
  "ldapAuth": {
    "enabled": true,
    "providers": [
      {
        "name": "corporate-ldap",
        "displayName": "Corporate LDAP",
        "url": "ldaps://ldap.example.com:636",
        "adminDn": "${LDAP_ADMIN_DN}",
        "adminPassword": "${LDAP_ADMIN_PASSWORD}",
        "userSearchBase": "ou=people,dc=example,dc=org",
        "usernameAttribute": "uid",
        "userDn": "uid={{username}},ou=people,dc=example,dc=org",
        "groupSearchBase": "ou=groups,dc=example,dc=org",
        "groupClass": "groupOfNames",
        "defaultGroups": ["ldap-users"],
        "sessionTimeoutMinutes": 480
      }
    ]
  }
}
```

#### Flow

1. **POST /api/auth/login** (Unified endpoint supports both local and LDAP)
   ```javascript
   {
     "username": "john.doe",
     "password": "<password>",
     "provider": "corporate-ldap"  // optional: specific LDAP provider
   }
   ```

2. **LDAP authentication** using `ldap-authentication` library
3. **Group extraction** from LDAP directory
4. **JWT token generated** with groups
5. **HttpOnly cookie set**

---

## Client-Side Authentication

### API Client Configuration

**Files**: 
- `/client/src/api/client.js`
- `/client/src/utils/runtimeBasePath.js`

#### Dynamic Base Path Detection

The client detects the base path at runtime:

```javascript
// client/src/utils/runtimeBasePath.js
// The list of known top-level routes used to detect the base path at runtime.
// If a path segment matches one of these, everything before it is the base path.
const knownRoutes = [
  'apps',      // App listing and individual app routes
  'admin',     // Admin panel routes
  'auth',      // Authentication routes
  'login',     // Login page
  'chat',      // Direct chat routes
  'pages',     // Dynamic pages
  'prompts',   // Prompts listing
  'settings',  // Settings pages
  'teams',     // Microsoft Teams routes
  'workflows', // Workflow management
  's',         // Short links
  'setup'      // First-run setup wizard
];
```

**Why?** Allows the same build to run at any subpath without build-time configuration.

#### API Client Setup

```javascript
// client/src/api/client.js
const API_URL = import.meta.env.VITE_API_URL || buildApiUrl('');

const apiClient = axios.create({
  baseURL: API_URL,
  timeout: 30000,
  withCredentials: true,  // CRITICAL for NTLM & cookies
  headers: {
    'Content-Type': 'application/json'
  }
});

// Request interceptor
apiClient.interceptors.request.use(config => {
  const authToken = localStorage.getItem('authToken');
  if (authToken) {
    config.headers['Authorization'] = `Bearer ${authToken}`;
  }
  return config;
});
```

#### Token Handling

**Preferred**: HttpOnly cookies (set by server)
- Browser sends automatically with every request
- Not accessible to JavaScript (more secure)
- Used for streaming requests (SSE)

**Fallback**: LocalStorage (backward compatibility)
- Stored manually by legacy code
- Accessible to JavaScript
- Sent as `Authorization: Bearer <token>` header
- Deleted by the auth gate and `AuthContext` when `GET /api/auth/status` answers
  `bearerTokenRejected: true` (the server could not use it, see below)

---

## JWT Authentication Middleware

**File**: `/server/middleware/jwtAuth.js`

### How JWT Validation Works

1. **Token Source Detection** (in order of preference):
   - Authorization header (`Authorization: Bearer <token>`), so an explicit token (Office add-in,
     browser extension, Teams tab) wins over the browser's session cookie
   - HttpOnly cookie (`req.cookies.authToken`)

   When the header carries one of iHub's own session tokens that cannot be used (expired, signed
   by another installation, its user deleted or disabled, its sign-in method switched off) and the
   request also carries the session cookie, the cookie decides. Browsers that signed in before the
   OIDC callback stopped putting the token in the URL still send such a token from localStorage;
   without the fallback it hid every fresh sign-in. A header token never removes the cookie, and
   `GET /api/auth/status` reports it with `bearerTokenRejected: true` so the client deletes it.
   OAuth tokens (`oauth_*` auth modes) never fall back to the cookie: their clients refresh them,
   and their per-client restrictions stay in force.

2. **Token Validation**:
   ```javascript
   const decoded = jwt.verify(token, jwtSecret, {
     issuer: 'ihub-apps',
     maxAge: '7d'
   });
   ```

3. **User Object Reconstruction** (depends on `authMode`):
   ```javascript
   // For local auth tokens
   if (decoded.authMode === 'local') {
     user = {
       id: decoded.sub || decoded.username,
       username: decoded.username,
       name: decoded.name,
       email: decoded.email,
       groups: decoded.groups,
       authMode: 'local'
     };
   }
   
   // For LDAP tokens
   else if (decoded.authMode === 'ldap') {
     user = {
       id: decoded.username,
       name: decoded.name || decoded.displayName,
       email: decoded.email || decoded.mail,
       groups: decoded.groups,
       authMode: 'ldap'
     };
   }
   ```

4. **req.user Set** for downstream middleware

---

## Authorization & Permission System

**File**: `/server/utils/authorization.js`

### Group Inheritance System

Groups are hierarchical with inheritance:

```json
{
  "groups": {
    "admin": {
      "id": "admin",
      "inherits": ["users"],
      "permissions": {
        "apps": ["*"],
        "prompts": ["*"],
        "models": ["*"],
        "adminAccess": true
      }
    },
    "users": {
      "id": "users",
      "inherits": ["authenticated"],
      "permissions": {
        "apps": ["translator", "summarizer"],
        "prompts": ["general"],
        "models": ["gpt-3.5-turbo", "gpt-4"],
        "adminAccess": false
      }
    },
    "authenticated": {
      "id": "authenticated",
      "inherits": ["anonymous"],
      "permissions": {}
    },
    "anonymous": {
      "id": "anonymous",
      "permissions": {
        "apps": ["public-chat"]
      }
    }
  }
}
```

Besides `apps`, `prompts` and `models`, a group may carry `workflows`,
`skills` and `integrations`. There is no tool grant (removed in #3275): the
tools are the actions of the integrations, and the MCP gateway offers those of
the integrations a group is granted — see
[MCP Integration](mcp-integration.md#who-sees-which-tool).

`integrations` lists the installed integrations members may use: `*`,
installation ids (`x500bund`), definition ids (`com.intrafind/ldap-directory`)
and type keys (`type:people-directory`, `type:web-search`, `type:storage`).
It is resolved with inheritance like `apps`, exposed as
`req.user.permissions.integrations`, and checked on top of every app binding
(`services/integrations/integrationAccess.js`). A delegated token (OAuth
client acting for a user, personal API key) keeps its owner's list; a machine
OAuth client gets `*`, bounded by its allowed apps. See
[Integrations → Who may use an integration](integrations.md#who-may-use-an-integration).

### Inheritance Resolution

At server startup:
```javascript
const resolvedGroups = resolveGroupInheritance(groupsConfig);
```

1. **Circular Dependency Detection**: Throws error if cycles detected
2. **Permission Merging**: Child groups merge parent permissions
3. **Caching**: Resolved groups cached for runtime performance

### User Permission Enhancement

After authentication:
```javascript
const authConfig = platformConfig.auth || {};
req.user = enhanceUserWithPermissions(req.user, authConfig, platformConfig);
```

This adds to `req.user`:
- `permissions`: { apps, prompts, models, workflows, skills, tools, integrations }
- `isAdmin`: true/false
- Resolved group permissions

### Agent Permissions

Agents (feature `agents`, preview, off) are gated by two group permissions and by the permission
for unattended work. A permission has effect only while the feature is on
(`server/services/agents/agentAccess.js`).

| Permission | Admin label | What it allows | After an upgrade |
| --- | --- | --- | --- |
| `agents` | Use agents | Create agents of one's own and chat with them | `admins`, `users`, `authenticated` |
| `publishAgents` | Publish agents | Provide agents for other users; `adminAccess` implies it | `admins` |
| `agentSharing` | Share agents | Share one's own agents with users and groups, who use them as themselves | `admins`, `users`, `authenticated` |
| `scheduledTasks` | Scheduled Tasks | Let an agent run while nobody is present (schedule, webhook, follow-up) | unchanged |

Anonymous users, OAuth clients, agent principals and third-party apps holding a user-delegated
token (`oauth_authorization_code`) never hold agents, whatever their groups say. A personal API key
acts as its user. A delegated token never publishes agents. The run service refuses a run that
belongs to an agent (`RunContext.agentId`) with `AGENTS_NOT_ALLOWED` when the principal may not use
agents, and with `AGENT_UNATTENDED_NOT_ALLOWED` when the run starts with nobody present and the
principal lacks `scheduledTasks`. Migration V289 seeds the two keys for the built-in groups,
and V290 seeds `agentSharing`.

Someone an agent is shared with chats with it as themselves: their own rights, connections, chats
and memory, and a capability only when the owner may use it too
(`server/services/agents/agentSharing.js`). Only the owner changes, shares or deletes it. A share
holds only while the owner may still use and share agents, checked against a snapshot of the
owner's groups taken when they last shared or opened the agent; otherwise the agent shows as
suspended to its members. Sharing reaches users and groups, never everyone, and never through a
personal API key or a delegated token.

A provided agent with its own identity (`identity.mode: "own"`, set by an admin only) runs its
scheduled tasks as a service principal `agent:<agentId>` (`server/services/agents/agentIdentity.js`).
It holds only the groups the admin chose; groups with `adminAccess` or `contentAdmin`, own or
inherited, are refused on save and dropped at run time, and it never publishes agents. Its token
use counts against limits of its own (`agents.identityUsageLimits` in `platform.json` by default).
The people and groups in `chatAccess` read its chats and runs, and may stop a run and answer its
questions; an admin outside that list may read and cancel, but not answer.

### Content Admins and Group Access

A group with `permissions.contentAdmin: true` may use the admin area for apps,
prompts, skills, workflows and projects (`middleware/contentAdminAuth.js`) without
`adminAccess`. In the marketplace it may browse, install, update, uninstall and
detach apps, prompts, skills and workflows; models, agents, integrations and the
registries stay with full admins (`routes/admin/marketplace.js`).
Content admins may also change which groups can use a piece of content — the
`apps`, `prompts`, `skills` and `workflows` lists above — through
`GET`/`PUT /api/admin/content-access/:type/:id` (`routes/admin/contentAccess.js`,
logic in `utils/contentAccess.js`), but only for the groups they belong to and
for every group that inherits from one of those.

- The seed is `req.user.groups` minus the implicit `authenticated` (or the
  configured `auth.authenticatedGroup`) and `anonymous` groups. A content
  admin in `sales` manages `sales` and every group whose `inherits` chain
  reaches `sales`; `users`, which `sales` inherits from, is out of reach.
- A full admin (`adminAccess`) manages every group.
- Only the content lists are written. `models`, `adminAccess`,
  `contentAdmin`, `mappings` and `inherits` are never touched by this endpoint.
- A revoke from a group holding `"*"` for the type is refused; the wildcard has
  to be replaced by an explicit list in the group editor.
- A content admin manages only the content their groups grant
  (`utils/contentAdminScope.js`): the admin lists of apps and prompts are
  filtered, and opening, changing, publishing, ordering or deleting other
  content, or its **Group access** card, returns 403 `FORBIDDEN`. The check
  comes before the lookup, so an unknown id looks the same. New content a
  content admin creates is granted to their own content-admin groups
  (`services/contentAdminGrant.js`).
- Every changed group gets a change-history snapshot and an audit entry, the
  same as an edit in **Admin → Groups**.

---

## Base Path & URL Handling

### Server-Side Base Path

**File**: `/server/utils/basePath.js`

```javascript
export const getBasePath = () => {
  const headerName = process.env.BASE_PATH_HEADER || 'x-forwarded-prefix';

  // Auto-detect from current request's X-Forwarded-Prefix header
  if (global.currentRequest) {
    const detectedPath = global.currentRequest.headers[headerName.toLowerCase()];
    if (detectedPath && isValidBasePath(detectedPath)) return detectedPath;
  }

  return '';
};
```

Routes are built with base path:
```javascript
registerAuthRoutes(app);
// Results in: /subpath/api/auth/login (if basePath = '/subpath')
```

### Client-Side Base Path

**File**: `/client/src/utils/runtimeBasePath.js`

```javascript
// Detected at runtime from window.location.pathname
const API_URL = import.meta.env.VITE_API_URL || buildApiUrl(''); 
// Results in correct path automatically
```

---

## Development Environment (localhost:3000 & localhost:5173)

### Port Mapping

```
localhost:5173 (Vite Dev Server)
    ├─ Serves React components
    ├─ Proxies /api/* to localhost:3000
    └─ Proxies /auth/* to localhost:3000

localhost:3000 (Express Server)
    ├─ Serves API endpoints
    ├─ Serves static content (production fallback)
    └─ Runs authentication middleware
```

### Vite Proxy Configuration

Vite automatically proxies API requests to the server. The proxy keeps each browser connection on one upstream connection, so the NTLM handshake on `/api/auth/ntlm/login` works through `npm run dev` without any flag.

### CORS Configuration

**Development**: Automatically includes `localhost:3000` and `localhost:5173`
**Production**: Controlled via `ALLOWED_ORIGINS` environment variable

```json
{
  "cors": {
    "origin": ["http://localhost:3000", "http://localhost:5173", "${ALLOWED_ORIGINS}"],
    "credentials": true
  }
}
```

---

## Authentication Flow Diagram

```
┌─────────────────────────────────────────────────────────────────┐
│                        REQUEST ARRIVES                          │
└────────────────────────────┬────────────────────────────────────┘
                             │
                             ▼
┌─────────────────────────────────────────────────────────────────┐
│                  setupMiddleware() Chain                        │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │ Is this a static asset request?                        │  │
│  │ /assets/*, /vite/*, /@vite/*, /*.js, /*.css, etc.     │  │
│  └────────────┬───────────────────────────────────────────┘  │
│               │ NO                                              │
│               ▼                                                 │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │              Run Auth Middleware Chain                  │  │
│  │                                                          │  │
│  │ 1. proxyAuth()        ─────► Check X-Forwarded-User   │  │
│  │      │ Sets req.user? ─► CONTINUE                       │  │
│  │      │ No user? ─────────┐                              │  │
│  │      ▼                     │                              │  │
│  │ 2. teamsAuthMiddleware()   │ Continue if no user      │  │
│  │      │ Sets req.user? ─► CONTINUE                       │  │
│  │      │ No? ───────────────┐                              │  │
│  │      ▼                     │                              │  │
│  │ 3. jwtAuthMiddleware()     │ Continue if no user      │  │
│  │      │ Cookie: authToken?  │                            │  │
│  │      │ Header: Bearer?     │                            │  │
│  │      │ Valid JWT? ────► req.user = decoded            │  │
│  │      │ No? ───────────────┐                              │  │
│  │      ▼                     │                              │  │
│  │ 4. localAuthMiddleware()   │ Continue if no user      │  │
│  │      │ (placeholder)       │                            │  │
│  │      ▼                     │                              │  │
│  │ 5. ldapAuthMiddleware()    │ Continue if no user      │  │
│  │      │ (placeholder)       │                            │  │
│  │      ▼                     │                              │  │
│  │ 6. ntlmAuthMiddleware()    │ Continue if no user      │  │
│  │      │                     │                            │  │
│  │      │ Path is /api/auth/ntlm/login?                     │  │
│  │      │ No ──► continue (session cookie, step 3)           │  │
│  │      │ Yes ───────────┐                                   │  │
│  │      ▼                │                                   │  │
│  │      Apply express-ntlm middleware                     │  │
│  │      │                │    │                            │  │
│  │      │ NTLM Challenge?    │                            │  │
│  │      │ ──► 401 + WWW-Authenticate header              │  │
│  │      │ Authenticated?     │                            │  │
│  │      │ ──► login route: processNtlmLogin()             │  │
│  │      │      │ Extract from req.ntlm                    │  │
│  │      │      │ LDAP group lookup, map groups            │  │
│  │      │      │ Set authToken + ntlmRequested cookies    │  │
│  │      │      ▼                                           │  │
│  │      │ Continue to next                                │  │
│  │      └────────┬───────────────────────────────────────┘  │
│  └──────────────┼──────────────────────────────────────────┘  │
│                 │                                              │
│                 ▼                                              │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │    Enhance User with Permissions (if req.user exists)   │  │
│  │    req.user = enhanceUserWithPermissions(...)           │  │
│  │    ├─ Add resolved group permissions                    │  │
│  │    ├─ Add isAdmin flag                                  │  │
│  │    └─ Cache for performance                             │  │
│  └────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
                             │
                             ▼
┌─────────────────────────────────────────────────────────────────┐
│                    ROUTE HANDLER                                │
│         (uses req.user and req.user.permissions)                │
└─────────────────────────────────────────────────────────────────┘
```

---

## CORS & Credentials

### CORS Headers for NTLM

```
Access-Control-Allow-Origin: http://localhost:3000
Access-Control-Allow-Credentials: true
Access-Control-Allow-Headers: Content-Type, Authorization, X-Forwarded-User, X-Forwarded-Groups
```

**Critical**: `credentials: true` in axios is required for NTLM to work:
```javascript
const apiClient = axios.create({
  withCredentials: true  // Must send cookies & auth headers
});
```

---

## Environment Variables

### Server Configuration

```bash
# Authentication
LDAP_ADMIN_PASSWORD=<ldap-bind-password>

# JWT (optional - auto-generated if not provided)
# JWT_SECRET=your-secret-key

# Base Path (auto-detected from X-Forwarded-Prefix header — no env vars needed)
BASE_PATH_HEADER=x-forwarded-prefix   # Optional, customize header name for detection

# CORS
ALLOWED_ORIGINS=https://yourdomain.com,https://app.yourdomain.com

# Proxy Auth
PROXY_AUTH_ENABLED=false
PROXY_AUTH_USER_HEADER=x-forwarded-user
PROXY_AUTH_GROUPS_HEADER=x-forwarded-groups

# Development
NODE_ENV=development
```

### Client Configuration

```bash
# Development
VITE_API_URL=/api                     # Optional, defaults to runtime detection
```

---

## API Endpoints

### Authentication

- **POST /api/auth/login** - Universal authentication (supports both local and LDAP)
- **GET /api/auth/ntlm/login?returnUrl=…** - Windows sign-in for the browser; sets the session cookie and redirects (the only endpoint that runs the NTLM handshake)
- **POST /api/auth/ntlm/login** - Windows sign-in for API clients; answers JSON or problem+json
- **GET /api/auth/status** - Get auth status and available methods
- **GET /api/auth/user** - Get current user info
- **POST /api/auth/logout** - Clear authentication cookie

### Group-Protected Routes

Routes can be protected with authorization middleware:
```javascript
import { createAuthorizationMiddleware } from '../utils/authorization.js';

app.post('/api/admin/users', 
  createAuthorizationMiddleware({ requireAdmin: true }),
  handler
);
```

---

## Troubleshooting NTLM

### Issue: NTLM not working in development

**Solution**: NTLM works through the Vite proxy without any flag. Check:
1. `ntlmAuth.enabled` is `true` and the server was restarted after the change
2. The login screen message after `/?auth=error&message=…`: the domain controller rejected the
   logon, did not answer within 5 seconds, or the account is in the 60-second cooldown after a
   rejection
3. The browser sends Windows credentials to the dev host (intranet zone or allow list)

### Issue: Groups not retrieved

**Cause**: No `ldapGroupLookupProvider` set — NTLM sign-in itself returns no groups

**Solution**:
1. Configure an LDAP provider in `ldapAuth.providers` with admin bind credentials and group search
2. Set `ntlmAuth.ldapGroupLookupProvider` to its `name`
3. Verify the LDAP server is accessible from the server

### Issue: NTLM on non-Windows server

**Limitation**: NTLM requires Windows Server (or Samba) for proper functionality
**Alternative**: Use LDAP authentication instead

---

## Summary

The iHub Apps authentication system is designed for enterprise flexibility:

1. **Multiple auth methods** coexist without conflicts
2. **Middleware chain** allows graceful fallback
3. **JWT tokens** provide stateless operation
4. **Group inheritance** creates flexible permission hierarchies
5. **Runtime base path detection** supports subpath deployment
6. **CORS support** enables secure cross-origin integration
7. **Development-friendly**: Windows sign-in works through the Vite proxy

The system properly handles the localhost:3000 (server) ↔ localhost:5173 (client) relationship through CORS, Vite proxying, and explicit credentials configuration.

