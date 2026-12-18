---
description: "Sign users in through a reverse proxy or an external system that passes the user in headers."
audience: admin
type: how-to
adminPage: /admin/auth
---

# External Authentication

This document explains how to configure and use the External Authentication Integration feature in iHub Apps.

## Overview

iHub Apps supports multiple authentication modes and is **fully functional without any authentication by default**:

### **Default Configuration (No Authentication Required)**

- **Anonymous Access**: Users can access all apps, models, and features without logging in
- **Zero Configuration**: Works out of the box with no setup required
- **Full Functionality**: All features available to anonymous users by default

### **Optional Authentication Modes**

The platform supports seven authentication methods:

1. **[JWT Authentication](jwt-authentication.md)** - External JWT tokens (no handshake required)
2. **[OIDC Authentication](oidc-authentication.md)** - Full OpenID Connect flow
3. **Local Authentication** - Built-in user database
4. **Proxy Authentication** - Reverse proxy headers
5. **LDAP Authentication** - Directory server authentication (Active Directory, OpenLDAP)
6. **NTLM Authentication** - Windows integrated authentication (NTLM; Kerberos only through proxy authentication or an OIDC identity provider)
7. **Anonymous** - No authentication (default)

- **Proxy Mode**: Authentication handled by reverse proxy or external service
- **Local Mode**: Built-in username/password authentication
- **OIDC Mode**: OpenID Connect authentication with external providers

The system is designed to be stateless and flexible, supporting both authenticated and anonymous access based on your needs.

## Default Configuration (No Authentication)

**iHub Apps works perfectly without any authentication setup!** This is the default configuration:

```json
{
  "auth": {
    "mode": "proxy"
  },
  "anonymousAuth": {
    "enabled": true,
    "defaultGroups": ["anonymous"]
  },
  "proxyAuth": {
    "enabled": false
  },
  "localAuth": {
    "enabled": false
  },
  "oidcAuth": {
    "enabled": false
  },
  "authorization": {
    "anonymousAccess": true,
    "defaultGroup": "anonymous"
  }
}
```

### What This Means

- **No Login Required**: Users can immediately start using all apps and features
- **Full Access**: Anonymous users have access to all apps, models, and prompts by default
- **Zero Setup**: No configuration files to edit, no authentication providers to set up
- **Admin Panel**: Still accessible via admin authentication (separate from user auth)

### Anonymous User Permissions

By default, anonymous users get access to everything through the `anonymous` group:

```json
{
  "groups": {
    "anonymous": {
      "apps": ["*"],
      "prompts": ["*"],
      "models": ["*"],
      "adminAccess": false
    }
  }
}
```

**To restrict anonymous access**, modify `contents/config/groups.json`:

```json
{
  "groups": {
    "anonymous": {
      "id": "anonymous",
      "name": "Anonymous",
      "description": "Access for unauthenticated users",
      "permissions": {
        "apps": ["chat", "translator"],
        "prompts": ["general"],
        "models": ["gemini-flash"],
        "adminAccess": false
      },
      "mappings": ["anonymous"]
    }
  }
}
```

### When to Enable Authentication

Consider enabling authentication when you need:

- **User Tracking**: Know who is using which features
- **Access Control**: Restrict certain apps/models to specific users or groups
- **Usage Analytics**: Track usage per user or department
- **Corporate Integration**: Connect with existing SSO/identity systems
- **Compliance**: Meet security or audit requirements

## Configuration

### Platform Configuration

Authentication is configured in `contents/config/platform.json`:

```json
{
  "auth": {
    "mode": "proxy"
  },
  "anonymousAuth": {
    "enabled": true,
    "defaultGroups": ["anonymous"]
  },
  "proxyAuth": {
    "enabled": false,
    "userHeader": "X-Forwarded-User",
    "groupsHeader": "X-Forwarded-Groups",
    "trustedProxies": ["10.0.0.5"],
    "sharedSecretRef": "cred_proxy_secret",
    "jwtProviders": [
      {
        "name": "example-provider",
        "header": "Authorization",
        "issuer": "https://example.com",
        "audience": "ihub-apps",
        "jwkUrl": "https://example.com/.well-known/jwks.json"
      }
    ]
  },
  "authorization": {
    "adminGroups": ["admin", "IT-Admin", "Platform-Admin"],
    "userGroups": ["user", "users"],
    "anonymousAccess": true,
    "defaultGroup": "anonymous"
  },
  "localAuth": {
    "enabled": false,
    "usersFile": "contents/config/users.json",
    "sessionTimeoutMinutes": 480,
    "jwtSecret": "${JWT_SECRET}"  // Optional - auto-generated if not provided
  }
}
```

### Environment Variables

You can override configuration using environment variables:

```bash
# Authentication mode
AUTH_MODE=proxy|local|oidc
AUTH_ALLOW_ANONYMOUS=true|false
AUTH_ANONYMOUS_GROUP=anonymous
AUTH_AUTHENTICATED_GROUP=authenticated

# Proxy authentication
PROXY_AUTH_ENABLED=true|false
PROXY_AUTH_USER_HEADER=X-Forwarded-User
PROXY_AUTH_GROUPS_HEADER=X-Forwarded-Groups
PROXY_AUTH_ANONYMOUS_GROUP=anonymous
# Where the identity headers may come from. Without the variable, the
# platform.json list applies (default: loopback, a proxy on the same host or pod).
PROXY_AUTH_TRUSTED_PROXIES=10.0.0.5,loopback
PROXY_AUTH_SHARED_SECRET=change-me

# Local authentication
LOCAL_AUTH_ENABLED=true|false
LOCAL_AUTH_SESSION_TIMEOUT=480
# JWT_SECRET=your-secret-key  # Optional - auto-generated if not provided

# OIDC authentication
OIDC_AUTH_ENABLED=true|false
```

### Group Management

**NEW:** iHub Apps now includes a unified group management system accessible through the admin interface at `/admin/groups`.

#### Admin Interface

- **Create/Edit Groups**: Full UI for managing groups, permissions, and external mappings
- **Permission Assignment**: Visual interface for assigning apps, models, and prompts to groups
- **External Mappings**: Configure how external groups (from OIDC, LDAP, etc.) map to internal groups
- **Wildcard Support**: Easy toggles for "All Apps (_)", "All Models (_)", "All Prompts (\*)"

#### Unified Configuration

Group configuration is now stored in `contents/config/groups.json`:

```json
{
  "groups": {
    "admin": {
      "id": "admin",
      "name": "Admin",
      "description": "Full administrative access to all resources",
      "permissions": {
        "apps": ["*"],
        "prompts": ["*"],
        "models": ["*"],
        "workflows": ["*"],
        "skills": ["*"],
        "adminAccess": true
      },
      "mappings": ["Admins", "IT-Admin", "Platform-Admin"]
    },
    "user": {
      "id": "user",
      "name": "User",
      "description": "Standard user access to common applications",
      "permissions": {
        "apps": ["chat", "translator", "summarizer"],
        "prompts": ["general"],
        "models": ["gpt-3.5-turbo", "gemini-pro"],
        "workflows": ["document-processor"],
        "skills": [],
        "adminAccess": false
      },
      "mappings": ["Users", "Employees", "Staff"]
    }
  }
}
```

#### Supported Permission Types

| Permission Key | Description |
|----------------|-------------|
| `apps` | AI application IDs the group can access (`["*"]` for all) |
| `prompts` | Prompt IDs the group can use |
| `models` | Model IDs the group can select |
| `workflows` | Workflow IDs the group can execute |
| `skills` | Skill names the group can install or use |
| `adminAccess` | Boolean: grants access to the admin panel |

#### Legacy Support

The system maintains backwards compatibility with existing `groupPermissions.json` and legacy `groupMap.json` files. Use the migration script to convert to the new format:

```bash
node scripts/migrate-group-config.js
```

### Group Assignment

iHub Apps provides automatic group assignment for all authenticated users:

#### Automatic Groups

- **Authenticated Group**: All logged-in users automatically receive the `authenticated` group (configurable via `authenticatedGroup` in platform.json)
- **Provider Groups**: OIDC users can receive provider-specific default groups
- **Anonymous Group**: Non-authenticated users receive the `anonymous` group

#### Configuration

Set the authenticated group in `contents/config/platform.json`:

```json
{
  "auth": {
    "authenticatedGroup": "authenticated"
  },
  "anonymousAuth": {
    "enabled": true,
    "defaultGroups": ["anonymous"]
  }
}
```

#### Multi-Group Permission Aggregation

Users can belong to multiple groups simultaneously, and the system automatically aggregates permissions from **all** their groups using Set union logic. This means users see the combined permissions from every group they belong to.

**Example**: A user with groups `["authenticated", "microsoft-users", "hr"]` gets access to:

- Apps from all three groups combined
- Models from all three groups combined
- Prompts from all three groups combined
- Admin access if any group grants it

**Benefits**:

- **Flexible Access**: Users get broader access through multiple group memberships
- **No Conflicts**: Set aggregation ensures no duplicate permissions
- **Additive Permissions**: More groups = more access (never less)

**Testing Multi-Group Aggregation**:

```javascript
// Single group: limited access
const singleGroup = getPermissionsForUser(['google-users']);
// Result: 2 apps, 2 models

// Multiple groups: expanded access
const multiGroup = getPermissionsForUser(['authenticated', 'google-users']);
// Result: 5 apps, 4 models (union of both groups)

// Complex multiple groups: maximum access
const complexGroups = getPermissionsForUser(['authenticated', 'microsoft-users', 'hr']);
// Result: 7 apps, 4 models, 3 prompt types (union of all groups)
```

## Authentication Modes

### 1. Proxy Mode

Authentication is handled by a reverse proxy (nginx, Apache, OAuth2 Proxy, etc.) or pure JWT tokens.

**Configuration:**

```json
{
  "auth": { "mode": "proxy" },
  "proxyAuth": {
    "enabled": true,
    "userHeader": "X-Forwarded-User",
    "groupsHeader": "X-Forwarded-Groups",
    "jwtProviders": [
      {
        "name": "your-provider",
        "header": "Authorization",
        "issuer": "https://your-provider.com",
        "audience": "ihub-apps",
        "jwkUrl": "https://your-provider.com/.well-known/jwks.json"
      }
    ]
  }
}
```

**Authentication Methods:**

#### **Header-Based Authentication (Traditional)**

- `X-Forwarded-User`: User identifier (email or username)
- `X-Forwarded-Groups`: Comma-separated list of groups
- `X-Forwarded-Name`: User's display name (optional)
- `X-Forwarded-Email`: User's email address (optional)

**Example nginx configuration:**

```nginx
location / {
    proxy_pass http://ihub-apps:3000;
    proxy_set_header X-Forwarded-User $remote_user;
    proxy_set_header X-Forwarded-Groups "Users,Employees";
    proxy_set_header X-Forwarded-Name "$http_x_forwarded_name";
    proxy_set_header X-Forwarded-Email "$http_x_forwarded_email";
}
```

#### **Pure JWT Authentication (New)**

Supports authentication using **only JWT tokens** without requiring any headers:

- `Authorization: Bearer <jwt-token>`: JWT token containing all user information

**JWT Token Claims:**

```json
{
  "sub": "user123",
  "preferred_username": "johndoe",
  "email": "john@example.com",
  "name": "John Doe",
  "given_name": "John",
  "family_name": "Doe",
  "groups": ["users", "admins"],
  "iss": "https://your-provider.com",
  "aud": "ihub-apps"
}
```

**User Extraction Priority:**

1. **User ID**: `preferred_username` → `upn` → `email` → `sub`
2. **Name**: JWT `name` → `given_name + family_name` → header `X-Forwarded-Name` → user ID
3. **Email**: JWT `email` → header `X-Forwarded-Email`
4. **Groups**: JWT `groups` array + header `X-Forwarded-Groups` (combined)

#### **Hybrid Mode**

Combines both methods - headers provide base authentication, JWT provides enhanced user data:

```bash
# Headers for basic auth + JWT for enhanced data
curl -H "X-Forwarded-User: user@example.com" \
     -H "X-Forwarded-Groups: basic-users" \
     -H "Authorization: Bearer <jwt-with-detailed-info>" \
     http://localhost:3000/api/auth/status
```

#### **LDAP Group Lookup**

When the reverse proxy identifies the user but cannot forward group memberships (for
example, Kerberos or plain header-based SSO without a directory-aware proxy), proxy
auth can query an LDAP/AD directory server for the user's groups after the fact.

Configure an entry in `ldapAuth.providers` with admin bind credentials and a
`groupSearchBase` (see [LDAP and NTLM Authentication](./ldap-ntlm-authentication.md)),
then reference it from `proxyAuth.ldapGroupLookupProvider`. The bind password
lives in the credential store — set `adminPasswordRef` to the id of a credential
profile (Admin → Credentials), not the password itself:

```json
{
  "auth": { "mode": "proxy" },
  "proxyAuth": {
    "enabled": true,
    "userHeader": "X-Forwarded-User",
    "ldapGroupLookupProvider": "corporate-ldap",
    "ldapGroupLookupCacheTtlSeconds": 600
  },
  "ldapAuth": {
    "enabled": false,
    "providers": [
      {
        "name": "corporate-ldap",
        "url": "ldaps://ldap.example.com:636",
        "adminDn": "cn=service,dc=example,dc=org",
        "adminPasswordRef": "ldap_corporate-ldap",
        "userSearchBase": "ou=people,dc=example,dc=org",
        "usernameAttribute": "sAMAccountName",
        "groupSearchBase": "ou=groups,dc=example,dc=org",
        "groupClass": "group"
      }
    ]
  }
}
```

Notes:

- `ldapAuth.enabled` does not need to be `true` — the provider only has to exist.
- The provider **must** have both `adminDn` and `adminPasswordRef` set; without
  them the lookup is skipped and only the header/JWT groups are used.
- Every lookup binds with that password, so use an `ldaps://` URL, or `ldap://`
  with `"starttls": true` (see [Encrypting the connection](./ldap-ntlm-authentication.md#encrypting-the-connection-ldaps-or-starttls)).
- The user ID is searched as-is against the provider's `usernameAttribute`. If
  the proxy forwards a Kerberos principal such as `alice@CORP.EXAMPLE.COM`, set
  `usernameAttribute` to `userPrincipalName` (this assumes the users' UPN suffix
  matches the Kerberos realm). A principal never matches `sAMAccountName`, so the
  lookup would find no user and add no groups.
- Retrieved LDAP groups are **merged** with groups from `X-Forwarded-Groups` and the
  JWT `groups` claim (deduplicated) before external → internal group mapping via
  `groups.json`.
- Results are cached per user for `ldapGroupLookupCacheTtlSeconds` (default `600`,
  minimum `0`) to avoid an LDAP query on every request. Set to `0` to disable caching.
- If the lookup fails, the user still authenticates with whatever groups the header
  or JWT supplied. While caching is enabled, the groups from the last successful
  lookup keep applying for up to one hour after it; after that, or with the TTL
  at `0`, only the header/JWT groups count. A failed lookup is retried after 30
  seconds at the earliest.

### 2. Local Mode

Built-in username/password authentication.

**Configuration:**

```json
{
  "auth": { "mode": "local" },
  "localAuth": {
    "enabled": true,
    "jwtSecret": "your-secure-secret"
  }
}
```

**User Management:**
Users are stored in `contents/config/users.json`:

```json
{
  "users": {
    "user_admin": {
      "id": "user_admin",
      "username": "admin",
      "email": "admin@example.com",
      "name": "Administrator",
      "groups": ["admin"],
      "active": true,
      "passwordHash": "$2b$12$..."
    }
  },
  "metadata": {
    "version": "2.0.0"
  }
}
```

**Password Security:**
The system uses an enhanced bcryptjs hashing method that incorporates the user ID:

- Each password is combined with the user ID before hashing: `userId:password`
- This ensures every password hash is unique, even if multiple users have the same password
- Prevents rainbow table attacks and password hash copying between users
- Uses bcryptjs with 12 rounds for strong protection

**Demo Users:**

- Username: `admin` (admin group) and `user` (user group)
- iHub ships them without a password. On first start it generates a random password for each and
  writes them to `contents/demo-credentials.txt`; the startup log names the file. To choose them
  yourself, set `IHUB_DEMO_ADMIN_PASSWORD` and `IHUB_DEMO_USER_PASSWORD` before the first start.
- While `showDemoAccounts` is on, the login page shows both accounts with these passwords. A
  password that was changed is no longer shown.

### 3. OIDC Mode

OpenID Connect authentication with external providers like Google, Microsoft, Auth0, and others.

**Configuration:**

```json
{
  "auth": { "mode": "oidc" },
  "oidcAuth": {
    "enabled": true,
    "providers": [
      {
        "name": "google",
        "displayName": "Google",
        "clientId": "${GOOGLE_CLIENT_ID}",
        "clientSecret": "${GOOGLE_CLIENT_SECRET}",
        "authorizationURL": "https://accounts.google.com/o/oauth2/v2/auth",
        "tokenURL": "https://www.googleapis.com/oauth2/v4/token",
        "userInfoURL": "https://www.googleapis.com/oauth2/v2/userinfo"
      }
    ]
  }
}
```

**See [OIDC Authentication Guide](./oidc-authentication.md) for complete configuration instructions.**

### 4. LDAP Authentication

LDAP (Lightweight Directory Access Protocol) authentication integrates with corporate directory servers such as Microsoft Active Directory or OpenLDAP. Users log in with their directory credentials; groups are extracted from the LDAP response and mapped to iHub internal groups.

#### How It Works

1. User submits credentials to `POST /api/auth/ldap/login`
2. `server/middleware/ldapAuth.js` calls the LDAP server via `ldap-authentication`
3. Groups are extracted from the LDAP user object (supports `cn`, `name`, `displayName`, and `dn`-based extraction)
4. External LDAP groups are mapped to internal iHub groups via `groups.json` `mappings`
5. A JWT token is generated and returned to the client

#### Configuration

```json
{
  "auth": { "mode": "local" },
  "ldapAuth": {
    "enabled": true,
    "providers": [
      {
        "name": "corporate-ldap",
        "displayName": "Corporate Directory",
        "url": "ldaps://dc.company.com:636",
        "userSearchBase": "ou=people,dc=company,dc=com",
        "usernameAttribute": "uid",
        "userDn": "uid={{username}},ou=people,dc=company,dc=com",
        "adminDn": "cn=service-account,dc=company,dc=com",
        "adminPassword": "${LDAP_ADMIN_PASSWORD}",
        "groupSearchBase": "ou=groups,dc=company,dc=com",
        "groupClass": "groupOfNames",
        "groupMemberAttribute": "member",
        "defaultGroups": ["authenticated"],
        "sessionTimeoutMinutes": 480
      }
    ]
  }
}
```

#### Multi-Provider Support

Multiple LDAP providers can be configured simultaneously. The provider is selected by passing `?provider=corporate-ldap` to the login endpoint, allowing fallback across multiple directories.

#### Group Mapping

LDAP groups are mapped to iHub groups using the `mappings` array in `groups.json`:

```json
{
  "groups": {
    "admin": {
      "permissions": {
        "apps": ["*"],
        "models": ["*"],
        "prompts": ["*"],
        "workflows": ["*"],
        "skills": ["*"],
        "adminAccess": true
      },
      "mappings": ["Admins", "IT-Admin", "CN=Administrators,OU=Groups"]
    }
  }
}
```

#### Security Notes

- The `adminPassword` field is encrypted at rest using AES-256-GCM (see [Security Guide](security.md))
- TLS options can be configured via the `tlsOptions` field for LDAPS
- Group extraction falls back through multiple LDAP attribute names for compatibility

### 5. NTLM Authentication

NTLM (Windows Integrated Authentication) allows users on domain-joined Windows machines to authenticate transparently using their Windows credentials via the NTLM protocol. This is implemented using the `express-ntlm` package, which relays the NTLM messages to the domain controller over LDAP. Kerberos (`Negotiate`) is not supported; see [LDAP/NTLM Authentication](ldap-ntlm-authentication.md#kerberos) for alternatives.

#### How It Works

1. The browser opens `GET /api/auth/ntlm/login?returnUrl=…`, the only endpoint that runs the NTLM handshake
2. The browser answers iHub's `WWW-Authenticate: NTLM` challenge automatically (no login form required for SSO); `server/middleware/ntlmAuth.js` handles the multi-round handshake
3. The domain controller checks the sign-in; it returns no groups. When `ldapGroupLookupProvider` names an LDAP provider, the user's groups are looked up there
4. Groups are mapped to iHub internal groups, the `authToken` session cookie is set (lifetime `sessionTimeoutMinutes`), and the browser is redirected to `returnUrl?ntlm=success`
5. All further requests are signed in by the session cookie, as with local, LDAP and OIDC sign-in

On failure (domain controller rejected the logon, did not answer within 5 seconds, NTLM disabled, or cooldown after a rejection) the browser is redirected to `/?auth=error&message=…` and the login screen shows the message. API clients use `POST /api/auth/ntlm/login`, which answers JSON or problem+json (403 rejected, 429 cooldown, 503 domain controller timeout).

#### Configuration

```json
{
  "ntlmAuth": {
    "enabled": true,
    "domain": "COMPANY",
    "domainController": "ldaps://dc.company.com:636",
    "ldapGroupLookupProvider": "corporate-ldap",
    "defaultGroups": ["authenticated"],
    "sessionTimeoutMinutes": 480
  }
}
```

`corporate-ldap` is an entry in `ldapAuth.providers` with admin bind credentials and group search; its credentials are configured there. Without `ldapGroupLookupProvider`, NTLM users get only `defaultGroups`.

#### Multiple Provider Co-existence

For a signed-out browser, `GET /api/auth/status` returns `autoRedirect: { provider: 'ntlm', url: '<basePath>/api/auth/ntlm/login' }` when:

- NTLM is the only enabled sign-in method (anonymous access off), or
- The browser has the `ntlmRequested` cookie, set by an earlier Windows sign-in and cleared on logout

The client follows `autoRedirect` (the same mechanism as OIDC `autoRedirect`), so NTLM-only setups sign in without a click and renew the session when the cookie expires. With several methods enabled and no `ntlmRequested` cookie, the login screen shows the forms and a "Windows sign-in" button.

#### Development Notes

Windows sign-in works through `npm run dev` without any flag: the Vite dev proxy keeps the NTLM handshake on one upstream connection per browser connection.

#### Security Notes

- Without `domainController`, every NTLM sign-in is accepted without checking the password; always set it in production
- For production deployments, use LDAPS (`ldaps://`) for the domain controller URL

## API Endpoints

### Authentication Status

```http
GET /api/auth/status
```

Returns current authentication configuration and user status.

### Local Login

```http
POST /api/auth/login
Content-Type: application/json

{
  "username": "admin",
  "password": "<password>"
}
```

### Get Current User

```http
GET /api/auth/user
Authorization: Bearer <token>
```

### Logout

```http
POST /api/auth/logout
Authorization: Bearer <token>
```

## Testing

### Proxy Mode Testing

Test with curl:

```bash
# Test with headers (traditional)
curl -H "X-Forwarded-User: test@example.com" \
     -H "X-Forwarded-Groups: admin,users" \
     -H "X-Forwarded-Name: Test User" \
     -H "X-Forwarded-Email: test@example.com" \
     http://localhost:3000/api/auth/status

# Test with pure JWT (no headers required)
curl -H "Authorization: Bearer <jwt-token>" \
     http://localhost:3000/api/auth/status

# Test hybrid mode (headers + JWT)
curl -H "X-Forwarded-User: test@example.com" \
     -H "X-Forwarded-Groups: basic-users" \
     -H "Authorization: Bearer <jwt-with-enhanced-data>" \
     http://localhost:3000/api/auth/status

# Test JWT with specific claims
# JWT payload: {"sub":"user123","email":"john@example.com","groups":["admin"],"name":"John Doe"}
curl -H "Authorization: Bearer eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9..." \
     http://localhost:3000/api/auth/status
```

### Local Mode Testing

```bash
# Login
curl -X POST http://localhost:3000/api/auth/login \\
     -H "Content-Type: application/json" \\
     -d '{"username":"admin","password":"<password>"}'

# Get user info
curl -H "Authorization: Bearer <token>" \\
     http://localhost:3000/api/auth/user

# Test filtered resources
curl -H "Authorization: Bearer <token>" \\
     http://localhost:3000/api/apps
```

### Configuration Testing

```bash
# Test platform config endpoint
curl http://localhost:3000/api/configs/platform | jq '.auth'

# Test with environment overrides
PROXY_AUTH_ENABLED=true \\
PROXY_AUTH_USER_HEADER=X-Custom-User \\
npm start
```

## Client Integration

### Authentication Context

```jsx
import { AuthProvider, useAuth } from './features/auth';

function App() {
  return (
    <AuthProvider>
      <YourAppComponents />
    </AuthProvider>
  );
}

function SomeComponent() {
  const { user, login, logout, isAuthenticated } = useAuth();

  if (isAuthenticated) {
    return <div>Welcome {user.name}!</div>;
  }

  return <LoginForm />;
}
```

## Security Considerations

1. **JWT Secrets**: Use strong, unique secrets for JWT signing
2. **HTTPS**: Always use HTTPS in production
3. **Token Expiration**: Configure appropriate session timeouts
4. **Group Validation**: Validate group memberships server-side
5. **Password Hashing**: Uses bcryptjs with user ID salt for unique hashes per user
   - Each password hash is unique even if users have the same password
   - Prevents rainbow table attacks and password hash copying between users
   - Uses bcryptjs rounds 12+ for strong security

## Admin Authentication Security

**CRITICAL**: The admin authentication system enforces strict security based on authentication mode:

### Admin Secret Usage Rules

| Authentication Mode | Admin Secret    | Admin Access Method                          |
| ------------------- | --------------- | -------------------------------------------- |
| **Anonymous**       | ✅ **Required** | Admin secret is the only way to access admin |
| **Local**           | ❌ **Disabled** | Only authenticated users with admin groups   |
| **OIDC**            | ❌ **Disabled** | Only authenticated users with admin groups   |
| **Proxy**           | ❌ **Disabled** | Only authenticated users with admin groups   |

### Security Benefits

- **No Bypass Attacks**: Admin secret cannot be used to bypass proper authentication in local/OIDC/proxy modes
- **Mode-Specific Security**: Each authentication mode has appropriate security measures
- **Dynamic Admin Groups**: Admin groups are configurable without hardcoded frontend dependencies
- **Clear Error Messages**: Users receive appropriate guidance based on their authentication status

### Backend Security Implementation

The system automatically:

- Detects the current authentication mode
- Validates user groups against configured admin groups
- Rejects admin secret attempts in non-anonymous modes
- Provides clear error messages for unauthorized access attempts

### Frontend Integration

The admin UI automatically:

- Uses regular authentication tokens for admin users in authenticated modes
- Falls back to admin secret authentication only in anonymous mode
- Shows appropriate forms and error messages based on authentication context
- Handles authentication failures gracefully with proper redirects

## Troubleshooting

### Common Issues

1. **JWT Secret Not Set**
   - Error: "JWT secret not configured"
   - Solution: Set `JWT_SECRET` environment variable

2. **Token Expired**
   - Error: "JWT verification failed"
   - Solution: User needs to login again

3. **Missing Headers**
   - Error: User not authenticated in proxy mode
   - Solution: Check reverse proxy configuration

4. **Permission Denied**
   - Error: "Insufficient permissions"
   - Solution: Check user's group membership and permissions

### Debug Mode

Enable debug logging:

```bash
DEBUG=auth:* npm start
```

## Migration Guide

### From Admin-Only to Full Authentication

1. Update `platform.json` with auth configuration
2. Create group permissions and mapping files
3. Enable authentication mode
4. Update client to use AuthProvider
5. Test authentication flows

### Adding New Groups

1. Add group to `groupPermissions.json`
2. Map external groups in `groupMap.json`
3. Test resource filtering
4. Update client permissions checks

## Quick Start Scenarios

### Scenario 1: Default Setup (No Authentication)

**Goal**: Get started immediately with full functionality

```bash
# Just start the application - no configuration needed!
npm run dev
```

**Result**: All users have full access to all apps, models, and features

---

### Scenario 2: Restricted Anonymous Access

**Goal**: Allow anonymous access but limit which apps/models are available

1. Edit `contents/config/groups.json`:

```json
{
  "groups": {
    "anonymous": {
      "id": "anonymous",
      "name": "Anonymous",
      "description": "Access for unauthenticated users",
      "permissions": {
        "apps": ["chat", "translator", "summarizer"],
        "prompts": ["general"],
        "models": ["gemini-flash", "gpt-3.5-turbo"],
        "adminAccess": false
      },
      "mappings": ["anonymous"]
    }
  }
}
```

2. Restart the application

**Result**: Anonymous users only see specified apps and models

---

### Scenario 3: Enable Local Authentication

**Goal**: Add user accounts with different permission levels

1. Set environment variable:

```bash
export LOCAL_AUTH_ENABLED=true
export JWT_SECRET=your-secure-secret-key
```

2. Update `contents/config/platform.json`:

```json
{
  "auth": { "mode": "local" },
  "localAuth": { "enabled": true }
}
```

3. Start application and use demo accounts:
   - Admin: `admin`, User: `user`
   - On a new installation, the login page shows their passwords, generated on first start and
     also written to `contents/demo-credentials.txt`. A password you preset with
     `IHUB_DEMO_ADMIN_PASSWORD` or `IHUB_DEMO_USER_PASSWORD` is shown but not written there. An
     existing installation keeps the passwords its accounts already have.

**Result**: Login required, different access levels per user group

---

### Scenario 4: Corporate SSO Integration

**Goal**: Use existing corporate authentication

1. Configure reverse proxy (nginx, OAuth2 Proxy, etc.)
2. Update `contents/config/platform.json`:

```json
{
  "auth": { "mode": "proxy" },
  "proxyAuth": { "enabled": true }
}
```

3. Map corporate groups in `contents/config/groups.json` using the "mappings" arrays

**Result**: Users authenticate via corporate SSO, groups mapped to permissions

---

### Scenario 5: Disable Anonymous Access

**Goal**: Require authentication for all access

1. Update `contents/config/platform.json`:

```json
{
  "anonymousAuth": { "enabled": false },
  "authorization": { "anonymousAccess": false }
}
```

**Result**: All users must authenticate to access any features

## Examples

Typical setups:

- nginx proxy configuration
- Docker Compose setup with OAuth2 Proxy
- Kubernetes deployment with ingress auth
- Client integration examples
