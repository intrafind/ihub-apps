---
description: "Sign users in against LDAP or Active Directory, or with Windows (NTLM) authentication."
audience: admin
type: how-to
adminPage: /admin/auth
---

# LDAP and NTLM Authentication

This document describes how to configure and use LDAP and NTLM/Windows authentication in iHub Apps.

## Overview

iHub Apps supports enterprise authentication through:

- **LDAP Authentication**: Connect to LDAP servers including Active Directory
- **NTLM Authentication**: Windows Integrated Authentication using NTLM protocol

Both authentication methods integrate with the existing group-based permission system and support JWT token generation for stateless operation.

### Unified Login Support

As of version 4.2.0, the standard `/api/auth/login` endpoint supports both local and LDAP authentication automatically. This means:

- **Username/password forms work with LDAP** - When LDAP is the only authentication method enabled, users can log in using the standard login form
- **Automatic fallback** - The system tries local authentication first (if enabled), then automatically falls back to LDAP
- **Provider selection** - Users can optionally specify which LDAP provider to use when multiple are configured
- **Seamless user experience** - No need to know which authentication backend is being used

## LDAP Authentication

### Features

- Support for generic LDAP servers and Active Directory
- Multiple LDAP provider configurations
- Group mapping and inheritance
- Secure connection options (TLS/SSL)
- Flexible user search patterns

### Configuration

A provider needs three things: where the directory is, where its entries live,
and which kind of directory it is. Everything else is derived from those.

```json
{
  "ldapAuth": {
    "enabled": true,
    "providers": [
      {
        "name": "corporate-ldap",
        "displayName": "Corporate LDAP",
        "url": "ldaps://ldap.example.com:636",
        "preset": "openldap",
        "baseDn": "dc=example,dc=org",
        "adminDn": "cn=admin,dc=example,dc=org",
        "adminPasswordRef": "ldap_corporate-ldap",
        "defaultGroups": ["ldap-users"]
      }
    ]
  }
}
```

That is the whole configuration. From `baseDn` and `preset`, iHub resolves:

| Resolved value             | For this example                       |
| -------------------------- | -------------------------------------- |
| `userSearchBase`           | `dc=example,dc=org`                    |
| `groupSearchBase`          | `dc=example,dc=org`                    |
| `usernameAttribute`        | `uid`                                  |
| `userDn`                   | `uid={{username}},dc=example,dc=org`   |
| `groupClass`               | `groupOfNames`                         |
| `groupMemberAttribute`     | `member`                               |
| `groupMemberUserAttribute` | `dn`                                   |

Any of them can still be set explicitly, and an explicit value always wins — so a
directory that keeps users and groups in separate subtrees just names those two:

```json
{
  "baseDn": "dc=example,dc=org",
  "userSearchBase": "ou=people,dc=example,dc=org",
  "groupSearchBase": "ou=groups,dc=example,dc=org"
}
```

> [!IMPORTANT]
> **Upgrading:** nothing changes for a provider that spells every field out.
> `baseDn` and `preset` are additions, not replacements, and a provider without
> them resolves exactly as it did before — including group search staying off
> when no `groupSearchBase` is set.

### Directory Presets

`preset` selects the attribute names that differ between directory products. It
never overrides a value you set yourself.

| Preset                     | `usernameAttribute` | `groupClass`   | id attributes                  | e-mail attributes         |
| -------------------------- | ------------------- | -------------- | ------------------------------ | ------------------------- |
| `openldap` (default)       | `uid`               | `groupOfNames` | `uid`, `sAMAccountName`, `cn`  | `mail`, `email`           |
| `activeDirectory`          | `sAMAccountName`    | `group`        | `sAMAccountName`, `uid`, `cn`  | `mail`, `userPrincipalName` |

Both presets use `member` / `dn` for group membership.

### Active Directory Configuration

```json
{
  "name": "active-directory",
  "displayName": "Active Directory",
  "url": "ldaps://ad.example.com:636",
  "preset": "activeDirectory",
  "baseDn": "dc=example,dc=com",
  "adminDn": "svc-ihub@example.com",
  "adminPasswordRef": "ldap_active-directory",
  "domain": "EXAMPLE",
  "defaultGroups": ["ad-users"]
}
```

### Attribute Mapping

The user id, display name and e-mail come from the first LDAP attribute in the
preset's list that actually carries a value. Override a slot when the directory
uses something else — a single attribute name or an ordered list:

```json
{
  "attributeMapping": {
    "id": "employeeNumber",
    "email": ["mail", "userPrincipalName"]
  }
}
```

The connection test (below) reports which attribute each field was taken from.

### Bind Credentials

The bind password lives in the credential store, not in the provider: set
`adminPasswordRef` to the id of a credential profile (Admin → Credentials). The
profile's value may itself be an `${ENV_VAR}` placeholder or an `ENC[...]`
encrypted value. See [Value Encryption Tool](./value-encryption-tool.md).

Without `adminDn`, no service account is used and the user is bound directly as
`userDn`. Group membership is then only visible if the directory lets users
search it themselves.

### Testing a Login

Admin → Authentication → LDAP has a **Test a login** panel on every provider. It
runs the configuration that is currently in the form — saved or not — and
reports, step by step:

1. **Effective configuration** — every resolved value, and whether it was typed
   or derived
2. **Connect to directory** — TCP/TLS reachability, including certificate trust
3. **Bind and find the user** — the bind account and the entry that matched
4. **Verify the password** — only when a password is supplied
5. **Attributes read and mapped** — the entry's attributes, and which one became
   the id, the name and the e-mail
6. **LDAP groups** — the groups the directory returned
7. **Internal groups** — what those map to via `groups.json`, which LDAP groups
   have no mapping, and the final group list
8. **Resulting iHub user** — the user that would be created, and what it grants

The test creates no session, persists no user and issues no token. With a bind
account configured the password is optional: everything except step 4 can be
checked without knowing anyone's password.

The same run is available as an API call:

```bash
curl -X POST https://ihub.example.com/api/admin/auth/ldap/_test \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"providerName": "corporate-ldap", "username": "jdoe"}'
```

### Searching the Directory in Chat

A configured provider can also serve **people search** in the chat: **Use for
people search** on the provider opens the install wizard of the LDAP people
directory integration with the provider selected, so the new directory reuses
its URL, base DN, preset and bind account. Searching needs a bind account, since
iHub never keeps users' passwords. See [People Directory Search](people-directory-search.md).

### Configuration Options

| Option                     | Description                                          | Required | Default                                              |
| -------------------------- | ---------------------------------------------------- | -------- | ---------------------------------------------------- |
| `name`                     | Unique identifier for the LDAP provider              | Yes      | -                                                    |
| `displayName`              | Human-readable name                                  | No       | Same as `name`                                       |
| `url`                      | LDAP server URL (`ldaps://host:636`, or `ldap://host:389` with `starttls`) | Yes | - |
| `starttls`                 | Upgrade an `ldap://` connection to TLS before binding | No      | `false`                                              |
| `preset`                   | `openldap` or `activeDirectory`                      | No       | `openldap`                                           |
| `baseDn`                   | Root DN of the directory                             | No\*     | -                                                    |
| `adminDn`                  | DN of the bind (service) account                     | No       | -                                                    |
| `adminPasswordRef`         | Id of the credential profile with the bind password  | No       | -                                                    |
| `userSearchBase`           | Base DN for user searches                            | No\*     | `baseDn`                                             |
| `usernameAttribute`        | Attribute to match username                          | No       | Preset (`uid` / `sAMAccountName`)                    |
| `userDn`                   | User DN template, used when no `adminDn` is set      | No       | `<usernameAttribute>={{username}},<userSearchBase>`  |
| `domain`                   | NetBIOS/short domain name (e.g. `CONTOSO`)           | No       | Detected from AD `msDS-PrincipalName`                |
| `groupSearchBase`          | Base DN for group searches                           | No       | `baseDn`; without either, no groups are read         |
| `groupClass`               | LDAP class for groups                                | No       | Preset (`groupOfNames` / `group`)                    |
| `groupMemberAttribute`     | Group attribute listing members                      | No       | `member`                                             |
| `groupMemberUserAttribute` | User attribute that group entries reference          | No       | `dn`                                                 |
| `attributeMapping`         | Which attributes become id / name / email            | No       | Preset                                               |
| `defaultGroups`            | Default groups for authenticated users               | No       | `[]`                                                 |
| `sessionTimeoutMinutes`    | JWT token timeout                                    | No       | `480`                                                |
| `tlsOptions`               | TLS connection options                               | No       | `{}`                                                 |

\* Either `baseDn` or `userSearchBase` must be set.

#### Encrypting the connection: `ldaps://` or StartTLS

Every login sends the user's password to the directory, and every group lookup
sends the bind password. Over a plain `ldap://` connection both cross the
network unencrypted. Use one of these instead:

1. **`ldaps://host:636`** (recommended). The connection is TLS from the first
   byte. `starttls` is ignored here.
2. **`ldap://host:389` with `"starttls": true`.** iHub connects in plain text,
   upgrades the connection with the LDAP StartTLS operation, and only then
   binds. The server must support StartTLS, which Active Directory and OpenLDAP
   do once they have a TLS certificate. If the server refuses the upgrade, the
   login fails rather than falling back to plain text.

```json
{
  "name": "corporate-ldap",
  "url": "ldap://ldap.example.com:389",
  "starttls": true,
  "baseDn": "dc=example,dc=org"
}
```

In both cases the server certificate is checked against the host name in `url`.
For a certificate from a private or internal CA, make the CA trusted on the iHub
server (see [SSL Certificates](ssl-certificates.md)), or put it in
`tlsOptions.ca`. The admin option **Allow self-signed / internal CA
certificates** (`tlsOptions.rejectUnauthorized: false`) also works, but it
switches the certificate check off entirely.

The connection test on **Admin → Authentication** warns about any provider that
still uses `ldap://` without StartTLS.

#### The `domain` field

Some integrations identify users as `DOMAIN\username` rather than by email —
iFinder does, via its `domain\username` JWT subject. NTLM gets that short
(NetBIOS) domain name from the protocol handshake. LDAP has no equivalent, so
it comes from one of two places:

1. **This field.** Set it to the NetBIOS name, e.g. `EXAMPLE` for
   `dc=example,dc=com`. Required for OpenLDAP and any non-AD directory.
2. **Detection.** Left empty against Active Directory, iHub reads the
   `msDS-PrincipalName` attribute of the authenticated user, which AD returns
   in `DOMAIN\sAMAccountName` form, and takes the domain from it.

A configured value always wins. When the directory reports a different one, the
mismatch is logged and the configured value is used — an admin who typed a
domain has stated what the downstream system expects to see.

Note that the NetBIOS name is set when the domain is created and is **not**
reliably the first `dc=` component: it is capped at 15 characters and can be
chosen freely. Detection reads what AD actually stores; guessing from the DN
does not.

If neither source yields a domain, integrations configured for
`domain\username` fail with an error naming this field, rather than sending a
bare account name under a setting that promises a qualified one.

## NTLM Authentication

### Features

- Windows Integrated Authentication
- Automatic user and group information extraction
- Domain-aware authentication
- Session cookie after sign-in, so only the sign-in itself is a logon at the domain controller

### Configuration

Add NTLM configuration to your `contents/config/platform.json`:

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

### Configuration Options

| Option                  | Description                                                    | Required | Default |
| ----------------------- | -------------------------------------------------------------- | -------- | ------- |
| `enabled`               | Enable NTLM authentication                                     | Yes      | `false` |
| `domain`                | Windows domain name                                            | No       | -       |
| `domainController`          | URL of the domain controller that checks the sign-in (e.g., `ldaps://dc.example.com:636`). **Without it, every NTLM sign-in is accepted without checking the password.** | Yes      | -       |
| `debug`                 | Enable debug logging                                           | No       | `false` |
| `defaultGroups`         | Default groups for authenticated users                         | No       | `[]`    |
| `sessionTimeoutMinutes` | Lifetime of the session cookie issued at sign-in               | No       | `480`   |
| `ldapGroupLookupProvider` | Name of an LDAP provider to use for group lookup (see below) | No       | -       |

NTLM sign-in returns only the user name and domain. Groups come from `ldapGroupLookupProvider`; without it, NTLM users get only `defaultGroups`. The display name is the login name and the email is empty.

### Sign-In Flow

The NTLM handshake runs only on `/api/auth/ntlm/login`. The browser opens `GET /api/auth/ntlm/login?returnUrl=…`, answers the NTLM challenge, and on success receives iHub's `authToken` session cookie and is redirected to `returnUrl?ntlm=success`. Every other request, API calls and pages alike, is signed in by that cookie, the same way as after a local, LDAP or OIDC sign-in. Each NTLM handshake is a logon at the domain controller, so a wrong password counts as one failed logon, not one per request.

- **Automatic sign-in**: when NTLM is the only enabled sign-in method (anonymous access off), or when the browser signed in with Windows before (`ntlmRequested` cookie, cleared on logout), `GET /api/auth/status` returns `autoRedirect` to the NTLM login and the client follows it without a click. This also renews the session when the cookie expires.
- **Several methods enabled**: the user clicks "Windows sign-in" on the login screen.
- **Failure**: when the domain controller rejects the logon, does not answer within 5 seconds, or the account is in the cooldown below, the browser is redirected to `/?auth=error&message=…` and the login screen shows the message.
- **Cooldown**: after a rejection, the account's next NTLM answers are held back for 60 seconds (429) so they do not count as further failed logons. This also works when the browser sends no domain (a machine outside the domain); express-ntlm then uses `domain`.

### How the Sign-In Is Checked

iHub does not check the NTLM response itself. It passes the browser's NTLM messages to the domain controller in `domainController` as an LDAP bind, and the domain controller decides. Every NTLM variant the domain controller accepts works, including NTLMv2-only domains. There is no NTLM version after NTLMv2.

Because the sign-in is relayed over LDAP, the domain controller's LDAP hardening applies to it:

- **LDAP signing required** (the default for new Windows Server 2025 domains): use `ldaps://`. An encrypted connection meets the signing requirement; iHub cannot sign a relayed bind itself.
- **LDAP channel binding** (`LdapEnforceChannelBinding`): with `2` ("Always"), a relayed sign-in over `ldaps://` is refused, because the browser's NTLM message cannot carry the binding for iHub's connection to the domain controller. With `1` ("When supported", the default for new Windows Server 2025 domains), it is refused when the browser sends a channel binding of its own, which a browser reaching iHub over HTTPS can do: that binding names iHub's certificate, not the domain controller's. Use one of the alternatives below.
- **NTLM restricted or denied in the domain**: NTLM cannot work. Use one of the alternatives below.

### Kerberos

iHub's Windows sign-in is NTLM only; it does not accept Kerberos (`Negotiate`). For Kerberos single sign-on:

- Put a reverse proxy that handles Kerberos in front of iHub (for example Apache with `mod_auth_gssapi`, or IIS) and use [proxy authentication](external-authentication.md) with `ldapGroupLookupProvider` for groups.
- Or sign in through an identity provider that does Windows single sign-on (ADFS, Keycloak with Kerberos, Entra ID) using OIDC — see the [ADFS guide](ADFS-AUTHENTICATION-GUIDE.md).

### LDAP Group Lookup for NTLM Users

NTLM sign-in returns no group memberships: the domain controller only checks the password. To give NTLM users their directory groups, configure an LDAP provider for group lookup. NTLM handles identity verification while LDAP provides group memberships.

#### How It Works

1. User authenticates via NTLM (identity verification)
2. During login, the system queries the configured LDAP provider for the user's group memberships using admin bind credentials (no user password needed)
3. LDAP groups are merged with any groups from NTLM and mapped to internal groups via `groups.json`

The LDAP group lookup only happens during login (session start), not on every request.

#### Configuration

1. Configure an LDAP provider in `ldapAuth.providers` with admin credentials and group search settings. Note: `ldapAuth.enabled` does not need to be `true` — the providers are accessible for group lookup regardless.

2. Set `ldapGroupLookupProvider` in your `ntlmAuth` config to the LDAP provider's `name`:

```json
{
  "ldapAuth": {
    "enabled": false,
    "providers": [
      {
        "name": "corporate-ad",
        "displayName": "Corporate Active Directory",
        "url": "ldaps://ad.example.com:636",
        "preset": "activeDirectory",
        "baseDn": "dc=example,dc=com",
        "adminDn": "svc-ihub@example.com",
        "adminPasswordRef": "ldap_corporate-ad"
      }
    ]
  },
  "ntlmAuth": {
    "enabled": true,
    "domain": "EXAMPLE",
    "domainController": "ldaps://dc.example.com:636",
    "ldapGroupLookupProvider": "corporate-ad",
    "defaultGroups": ["ntlm-users"]
  }
}
```

#### Requirements

- The LDAP provider **must** have `adminDn` and `adminPasswordRef` configured (admin bind is used since the user's password is not available during NTLM auth)
- The LDAP provider **must** have `baseDn` or `groupSearchBase` set, or no group membership is read
- The `usernameAttribute` must match the NTLM username format — `preset: "activeDirectory"` sets it to `sAMAccountName`

Use the provider's **Test a login** panel to confirm all three before relying on
it: with a bind account configured it needs no password, which is exactly the
situation NTLM group lookup runs in.

#### Graceful Fallback

If the LDAP group lookup fails for any reason (connection error, user not found, misconfiguration), NTLM authentication still succeeds. The user will be assigned groups from NTLM (if any) plus the configured `defaultGroups`.

### Platform Requirements

NTLM authentication has specific platform requirements:

- **Windows Server**: Best compatibility and full feature support
- **Linux/Unix**: Limited support, may require additional configuration
- **Network**: Direct connection required (no proxy support)

## Group Configuration

### Default Groups

The system includes predefined groups for LDAP and NTLM users:

```json
{
  "ldap-users": {
    "id": "ldap-users",
    "name": "LDAP Users",
    "description": "Default permissions for LDAP authenticated users",
    "inherits": ["authenticated"],
    "permissions": {
      "apps": ["translator", "summarizer"],
      "prompts": ["general", "writing"],
      "models": ["gpt-3.5-turbo", "gpt-4", "claude-4-sonnet"],
      "adminAccess": false
    }
  },
  "ntlm-users": {
    "id": "ntlm-users",
    "name": "NTLM Users",
    "description": "Default permissions for NTLM authenticated users",
    "inherits": ["authenticated"],
    "permissions": {
      "apps": ["chat", "translator", "email-composer"],
      "prompts": ["general", "writing"],
      "models": ["gpt-3.5-turbo", "gpt-4", "claude-4-sonnet"],
      "adminAccess": false
    }
  }
}
```

### Group Mapping

Both LDAP and NTLM support automatic group mapping. Groups from the authentication provider are mapped to internal groups using the `mappings` field in `contents/config/groups.json`.

#### How Group Mapping Works

1. **LDAP groups are extracted** during authentication from the `memberOf` attribute
2. **External groups are mapped** to internal groups using the `mappings` configuration
3. **Permissions are assigned** based on the user's internal groups
4. **Admin access is granted** if the user is in a group with `adminAccess: true`

#### Configuration Example

To map LDAP groups to the admin role, edit `contents/config/groups.json`:

```json
{
  "groups": {
    "admins": {
      "id": "admins",
      "name": "Admins",
      "description": "Full administrative access to all resources",
      "permissions": {
        "apps": ["*"],
        "prompts": ["*"],
        "models": ["*"],
        "adminAccess": true
      },
      "mappings": ["IT-Admin", "IT-Admins", "Domain Admins", "Administrators"]
    },
    "users": {
      "id": "users",
      "name": "Users",
      "description": "Standard user access",
      "permissions": {
        "apps": ["*"],
        "prompts": ["*"],
        "models": ["*"],
        "adminAccess": false
      },
      "mappings": ["Domain Users", "Employees", "Staff"]
    }
  }
}
```

**Important Notes**:
- Group names are **case-sensitive** - "IT-Admin" ≠ "it-admin"
- Multiple LDAP groups can map to the same internal group
- One LDAP group can map to multiple internal groups
- The `mappings` array should contain exact LDAP group names

#### Assigning Admin Role via LDAP

To give admin access to users based on their LDAP group membership:

1. Add their LDAP group name to the `admins` group's `mappings` array
2. Ensure `"adminAccess": true` is set in the admins group permissions
3. Users in those LDAP groups will automatically get admin access

#### Troubleshooting Group Mapping

If group mapping isn't working:

1. **Check server logs** for group extraction and mapping information:
   ```
   [LDAP Auth] Extracted N LDAP groups for user: ["Group1", "Group2", ...]
   [LDAP Auth] Mapped N LDAP groups to M internal groups: ["admins", "users", ...]
   ```

2. **Verify LDAP groups are retrieved**:
   - Configure `groupSearchBase` in your LDAP provider
   - Set correct `groupClass` (e.g., `groupOfNames` for OpenLDAP, `group` for AD)

3. **Check for unmapped groups** in logs:
   ```
   [Authorization] External group "GroupName" has no mapping in groups configuration
   ```

4. **Ensure exact case match** - LDAP group names must match exactly in `mappings`

For detailed troubleshooting, see [LDAP Group Lookup and Mapping → Troubleshooting](LDAP-GROUP-LOOKUP-QUICKSTART.md#troubleshooting).

## API Endpoints

### Universal Login (Recommended)

The `/api/auth/login` endpoint now supports both local and LDAP authentication automatically. It will try local authentication first (if enabled), then fall back to LDAP authentication.

#### Login with Auto-Detection

```http
POST /api/auth/login
Content-Type: application/json

{
  "username": "john.doe",
  "password": "password123"
}
```

#### Login with Specific LDAP Provider

```http
POST /api/auth/login
Content-Type: application/json

{
  "username": "john.doe",
  "password": "password123",
  "provider": "corporate-ldap"
}
```

**Note**: The `provider` parameter is optional. If not specified and multiple LDAP providers are configured, the system will try each provider until one succeeds.

### NTLM Authentication

#### Login (requires Windows authentication)

```http
GET /api/auth/ntlm/login?returnUrl=/
```

Browser sign-in. Sets the session cookie and redirects to `returnUrl?ntlm=success`; on failure redirects to `/?auth=error&message=…`.

```http
POST /api/auth/ntlm/login
```

Sign-in for API clients. Sets the session cookie and answers `{ user, expiresIn }`; on failure answers problem+json with 403 (rejected), 429 (cooldown after a rejection) or 503 (domain controller did not answer).

### Authentication Status

Get information about all available authentication methods:

```http
GET /api/auth/status
```

## Client Integration

### JavaScript Example

```javascript
// Universal login (works with both local and LDAP)
async function login(username, password, provider = null) {
  const requestBody = { username, password };
  if (provider) {
    requestBody.provider = provider; // Optional: specify LDAP provider
  }

  const response = await fetch('/api/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(requestBody)
  });

  const result = await response.json();
  if (result.success) {
    localStorage.setItem('auth_token', result.token);
    return result.user;
  }
  throw new Error(result.error);
}

// NTLM login (automatic with Windows authentication)
// Sets the authToken session cookie; send later requests with credentials: 'include'
async function loginNtlm() {
  const response = await fetch('/api/auth/ntlm/login', {
    method: 'POST',
    credentials: 'include' // Important for NTLM
  });

  const result = await response.json();
  if (response.ok) {
    return result.user;
  }
  throw new Error(result.detail);
}

// Use token for API calls
async function makeAuthenticatedRequest(url) {
  const token = localStorage.getItem('auth_token');
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`
    }
  });
  return response.json();
}
```

## Troubleshooting

### LDAP Issues

1. **Username/Password Form Not Showing (RESOLVED in v4.2.0)**
   - **Previous Issue**: When only LDAP was enabled, the username/password form would not appear
   - **Resolution**: The login form now appears when either local auth OR LDAP auth is enabled
   - **Note**: Upgrade to v4.2.0+ to use the unified login endpoint

2. **Connection Errors**
   - Verify LDAP server URL and port (636 for `ldaps://`, 389 for `ldap://` with StartTLS)
   - Check network connectivity
   - Ensure TLS/SSL configuration is correct
   - With `starttls`, check that the server supports StartTLS on that port
   - A "Hostname/IP does not match certificate's altnames" error means `url` names a host the certificate was not issued for

3. **Authentication Failures**
   - Verify admin DN and password
   - Check user search base and username attribute
   - Test with a simple LDAP client (e.g., `ldapsearch`)
   - Check server logs for detailed error messages (with generic responses to clients for security)

3. **Group Mapping Issues**
   - Check group search base configuration
   - Verify group class setting
   - Review LDAP server logs

4. **Multiple LDAP Providers**
   - If you have multiple LDAP providers, the system will try each one in order
   - Optionally specify a provider using the `provider` parameter in the login request
   - Check logs to see which provider is being attempted

### NTLM Issues

1. **Not Working on Linux**
   - NTLM works best on Windows servers
   - Check domain configuration

2. **403 Forbidden after the browser sent its credentials** (the browser lands on the login screen with an error message)
   - The domain controller refused the relayed sign-in (wrong credentials, or its LDAP hardening — see [How the Sign-In Is Checked](#how-the-sign-in-is-checked))
   - The log entry `NTLM Auth: 403 Forbidden from express-ntlm` says why: `ldapResultCode` is the LDAP result, `adErrorCode` the Active Directory error code, and `hint` what it means. The common codes:

     | `adErrorCode` | Meaning |
     | ------------- | ------- |
     | `80090346` | LDAP channel binding: the browser bound the sign-in to iHub's HTTPS certificate, which does not match the `ldaps://` connection. See [Kerberos](#kerberos) |
     | `8009030c` | Logon denied: wrong password, NTLM blocked by policy, or an account that may not use NTLM (for example a member of Protected Users). Event 4625 on the domain controller gives the reason |
     | `52e` | Wrong user name or password |
     | `532`, `533`, `701`, `773`, `775` | Password expired, account disabled, account expired, password must be changed, account locked out |

     `ldapResultCode` `8` (`strongerAuthRequired`) means the domain controller requires LDAP signing: use `ldaps://`.
   - Use `ldaps://` for `domainController`
   - Channel binding (`LdapEnforceChannelBinding` `1` or `2`) or NTLM restricted at the domain controller: see [Kerberos](#kerberos) for alternatives

3. **429 or 503 during sign-in**
   - 429: the domain controller rejected this account within the last 60 seconds; iHub holds back further attempts so they do not count as failed logons. Wait and sign in again
   - 503: the domain controller did not answer within 5 seconds; check that it is reachable from the server

4. **500 Internal Server Error during sign-in**
   - Usually the second NTLM message arrived on a different connection than the first, or the domain controller could not be reached
   - NTLM authenticates the TCP connection, and iHub remembers the signed-in user per connection. Connect clients directly, or use a proxy that keeps one dedicated backend connection per client connection. Never put NTLM behind a shared or pooled upstream connection: it can hand one user's sign-in to another
   - Otherwise sign in at the proxy and use [proxy authentication](external-authentication.md)

5. **Connection Refused**
   - Ensure no proxy between client and server
   - Verify domain controller is accessible
   - Check Windows authentication settings

6. **Groups Not Retrieved**
   - Set `ldapGroupLookupProvider` to an LDAP provider; NTLM sign-in itself returns no groups
   - Check that provider's admin bind credentials and group search settings
   - Review user account settings

### Common Issues

1. **JWT Token Errors**
   - Verify JWT secret configuration
   - Check token expiration settings
   - Ensure consistent JWT configuration

2. **Permission Denied**
   - Review group mappings
   - Check user group membership
   - Verify permissions configuration

## Security Considerations

### LDAP Security

- Encrypt the connection: use `ldaps://`, or `ldap://` with `starttls` (see [Encrypting the connection](#encrypting-the-connection-ldaps-or-starttls))
- Limit admin account permissions
- Use service accounts with minimal privileges
- Regularly rotate passwords

### NTLM Security

- NTLM is considered legacy and Microsoft plans to disable it by default; prefer Kerberos through a proxy or an identity provider (see [Kerberos](#kerberos))
- Ensure secure network channels
- Monitor for NTLM relay attacks
- Use strong domain policies

### General Security

- Use strong JWT secrets
- Set appropriate token expiration times
- Monitor authentication logs
- Implement rate limiting
- Use HTTPS in production

## Dependencies

This feature requires the following npm packages:

```json
{
  "ldap-authentication": "^3.3.4",
  "express-ntlm": "^2.7.0"
}
```

## Compatibility

### LDAP Compatibility

- OpenLDAP
- Microsoft Active Directory
- Apache Directory Server
- Oracle Internet Directory
- IBM Security Directory Server

### NTLM Compatibility

- Windows Server 2016+
- Windows 10+
- Limited Linux support (testing required)

## Migration Guide

### From passport-ldapauth

The new implementation uses `ldap-authentication` instead of the deprecated `passport-ldapauth`. Update your configuration:

```javascript
// Old configuration
{
  server: {
    url: 'ldap://localhost:389',
    bindDN: 'cn=root',
    bindCredentials: 'secret',
    searchBase: 'ou=passport-ldapauth',
    searchFilter: '(uid={{username}})'
  }
}

// New configuration
{
  url: 'ldap://localhost:389',
  adminDn: 'cn=root',
  adminPassword: 'secret',
  userSearchBase: 'ou=passport-ldapauth',
  usernameAttribute: 'uid'
}
```

### From passport-windowsauth

The new NTLM implementation provides similar functionality with better maintenance:

```javascript
// Domain plus the domain controller that checks the sign-in;
// groups come from an LDAP provider named in ldapGroupLookupProvider
{
  domain: 'EXAMPLE',
  domainController: 'ldaps://dc.example.com:636',
  ldapGroupLookupProvider: 'corporate-ldap'
}
```
