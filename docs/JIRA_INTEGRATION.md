---
description: "Let models search, read and update Jira issues on behalf of the user."
audience: admin
type: how-to
adminPage: /admin/integrations
---

# Jira Integration

The JIRA Connector provides comprehensive integration with Atlassian JIRA, enabling AI assistants to search, read, and manage JIRA tickets on behalf of users.

## Features

### Core Functionality
- **Search Tickets**: Search and list JIRA tickets using JQL queries
- **Ticket Details**: Retrieve detailed ticket information including comments and history
- **Comment Management**: Add comments to tickets with user confirmation
- **Status Management**: Get available transitions and change ticket status
- **Attachment Access**: Download and access ticket attachments
- **Create Tickets**: Create a ticket in a project. This action is off until an admin switches it on
- **Settings per Project**: An admin decides for each project whether iHub may read and change it, only read it, or not use it
- **User-Scoped Access**: Users can only access tickets they have permissions for

### Security & Authentication
- **OAuth2 PKCE Flow**: Secure user authentication with JIRA
- **Encrypted Token Storage**: AES-256-GCM encryption for stored tokens
- **Automatic Token Refresh**: Seamless token renewal for uninterrupted access
- **Permission Inheritance**: Respects user's native JIRA permissions
- **Audit Trail**: All operations performed in user's name for compliance

## Configuration

Jira is the built-in installed integration **Atlassian Jira** (`com.intrafind/jira`), installed
once as `jira` under **Admin → Integrations**. The installation holds the OAuth app's
client id and secret and the redirect URI; every user then connects their own Atlassian account
once (OAuth 2.0 with PKCE), and all calls run as that user. Nothing about Jira lives in
`platform.json` any more (migration V196 moved it), and there is no separate Jira page under
**Admin → Integrations**.

### Atlassian OAuth Application Setup

1. **Go to the Atlassian Developer Console**:
   [https://developer.atlassian.com/console/myapps/](https://developer.atlassian.com/console/myapps/)
   and sign in.
2. **Create an OAuth 2.0 (3LO) app**: "Create" → "OAuth 2.0 integration", for example
   "iHub Apps Jira Integration".
3. **Authorization**: add the callback URL
   `https://<your iHub>/api/integrations/jira/callback` (development:
   `http://localhost:5173/api/integrations/jira/callback`). It is an alias of iHub's one
   integration callback `…/api/integrations/oauth/callback`; registering that one instead (and
   entering it as the installation's Redirect URI) works as well.
4. **Permissions**: `read:jira-user`, `read:jira-work`, `write:jira-work` and `offline_access`
   (required for refresh tokens).
5. **Copy the client id and the client secret** for the installation below.

The integration uses Atlassian's central OAuth endpoints (`https://auth.atlassian.com/authorize`,
`https://auth.atlassian.com/oauth/token`); API calls go to
`https://api.atlassian.com/ex/jira/{cloudId}/rest/api/3/` with the user's cloud id.

### The installation

1. Store the client secret as a credential of type **secret** under **Admin → Integrations →
   Credentials**.
2. Open **Admin → Integrations → Atlassian Jira** and fill in:
   - **OAuth client ID** (`clientId`)
   - **OAuth client secret** (`clientSecretRef`): the credential from step 1
   - **Redirect URI** (`redirectUri`): the callback URL registered in the Atlassian app. Empty
     means it is derived from each request as the browser sees it: scheme and host from the
     `X-Forwarded-Proto` / `X-Forwarded-Host` headers of a trusted proxy (else the request's
     own), the base path (`X-Forwarded-Prefix`), then `/api/integrations/jira/callback` — for
     example `https://ihub.example.com/ihub/api/integrations/jira/callback`. The authorize
     redirect and the token exchange send the same derived value. Set the field when the derived
     URL is not the one registered in the Atlassian app (an unusual proxy setup).
   - **Jira site URL** (`siteUrl`): your Atlassian Cloud site, for reference and links
3. **Test** checks the client id and secret, the redirect URI (for an empty field it shows the
   URL derived from your own request, which is the one to register), that `auth.atlassian.com` is
   reachable through the outbound proxy, and lists how many users are connected. The OAuth flow
   itself needs a browser, so each user connects from the chat or from **Settings →
   Integrations**.
4. Enable the installation and save; no restart is needed. Who may use Jira is decided by the
   groups, not the installation: grant it under **Admin → Groups → a group → Integrations** (see
   [Who may use an integration](integrations.md#who-may-use-an-integration)).

The installation's **Connections** button lists the users who connected their Atlassian account
(from the connection index, with each connection's status) and lets an admin disconnect one (the
tokens are deleted; the audit log records `connection.revoke`). Changing the OAuth client id ends
every user's connection: tokens issued to the old client are deleted and users connect again. The "users connected" count on the
installed list follows connects and disconnects as they happen and is re-counted from the token
files in the background at most every 30 seconds, so every cluster worker shows the same number.

### Settings per project

You decide in which Jira projects chats, agents and workflows may work. Until you change something,
iHub may read and change every project that the person's own Jira account allows.

1. Open **Admin → Integrations → Atlassian Jira**. The **Projects** card lists the projects that
   **your own** Jira account sees. If you are not connected yet, select **Connect Jira** first.
2. Set **All other projects**. It holds for every project without its own setting, also for projects
   that are created later. For a short list of allowed projects, choose **Not used** here.
3. Set the access for single projects:

   | Setting | What iHub may do |
   | --- | --- |
   | **Read and change** | Search, read, comment, change the status and, if switched on, create issues |
   | **Read only** | Search and read |
   | **Not used** | Nothing. Issues of the project are missing from searches, and iHub refuses to open them |

4. Set whose content the project holds. **From outside** fits a customer portal: after an unwatched
   run read such an issue, it asks before it changes another system. See
   [Tool Approval](tool-approval.md).
5. Select **Save Changes**.

Good to know:

- These settings only take rights away. Nobody gets more than their own Jira account allows.
- A setting counts for the project an issue is in now, also when somebody uses an old key of the
  issue or of the project. It also stays when somebody renames the project's key in Jira.
- Every refused action is in the audit log (**Admin → Audit log**).
- If most projects are **Not used**, a search can stop before it found every allowed issue. The
  result then says that there may be more.
- A project with a setting that your account does not see stays in the list, with a note.
- The settings do not cover a person who opens an attachment link in the browser. That person uses
  their own Jira rights.
- The settings hold for this built-in integration, not for Atlassian's own server
  (**Atlassian Rovo**).

In `contents/config/integrations.json` the settings are `projectSettings` of the installation:

```json
{
  "id": "jira",
  "projectSettings": {
    "defaultAccess": "read",
    "projects": {
      "DEMO": { "id": "10001", "name": "Demo product", "access": "write" },
      "PORTAL": { "id": "10002", "name": "Customer portal", "content": "outside" }
    }
  }
}
```

`id` is the number Jira gives the project. Without it, a setting is lost when the project's key is
renamed. The admin page fills it in.

### Apps

An app binds the installation under **Admin → Apps → Edit → Installed integrations**, or in
JSON:

```json
"integrations": { "jira": { "actions": ["searchTickets", "getTicket"] } }
```

Leave `actions` out for all actions that are switched on. The tools keep their ids (`jira_searchTickets`,
`jira_getTicket`, `jira_addComment`, `jira_getTransitions`, `jira_transitionTicket`,
`jira_getAttachment`), so prompts are unchanged. An app has no `tools` list any more:
the binding is the only way in (migration V229 turned remaining `jira` / `jira_*` entries into bindings). An app that binds Jira is
offered only while the installation is enabled.

### Environment variables

`TOKEN_ENCRYPTION_KEY` (the key the token store encrypts user tokens with) still applies. The
former `JIRA_*` variables are not read; the installation is the configuration.

## Usage

### Available Functions

#### listProjects
List the projects the user can see, with their keys. Projects an admin left out are not in the list.

```javascript
{
  "query": "demo"
}
```

#### searchTickets
Search for JIRA tickets using JQL queries.

```javascript
{
  "jql": "assignee = currentUser() AND status = Open",
  "maxResults": 50
}
```

#### getTicket
Get detailed information about a specific ticket.

```javascript
{
  "issueKey": "PROJ-123",
  "includeComments": true
}
```

#### createTicket
Create a ticket. The action is off by default: switch on **Create an issue** under
**Admin → Integrations → Atlassian Jira → Settings → Actions**.

```javascript
{
  "projectKey": "PROJ",
  "summary": "Printer on the second floor is broken",
  "description": "Reported by mail.",
  "issueType": "Task",
  "labels": ["hardware"]
}
```

Without `issueType` it creates a **Task**. If the project has no such type, the action returns the
types it has. Fields that a project requires beyond these are not supported.

#### addComment
Add a comment to a ticket (requires confirmation).

```javascript
{
  "issueKey": "PROJ-123",
  "comment": "Updated the documentation as requested",
  "requireConfirmation": true
}
```

#### getTransitions
Get available status transitions for a ticket.

```javascript
{
  "issueKey": "PROJ-123"
}
```

#### transitionTicket
Change the status of a ticket (requires confirmation).

```javascript
{
  "issueKey": "PROJ-123",
  "transitionId": "21",
  "comment": "Issue resolved",
  "requireConfirmation": true
}
```

#### getAttachment
Download ticket attachments. `issueKey` is needed once an admin set anything
[per project](#settings-per-project), because Jira does not say which project an attachment
belongs to.

```javascript
{
  "attachmentId": "12345",
  "issueKey": "PROJ-123",
  "returnBase64": false
}
```

## Authentication Flow

### OAuth 2.0 Flow Details

1. **Initial Request**: User attempts to use a Jira tool without a connection (the app binds the `jira` installation)
2. **Connect card**: the tool answers `INTEGRATION_AUTH_REQUIRED` before calling Atlassian, and the chat shows the one Connect card of every integration: why iHub needs to act as the user in Jira, the permissions (the enabled actions as read / write), that the sign-in is at `auth.atlassian.com`, **Connect** and **Not now** (also under **Settings → Integrations**). Connect calls `POST /api/integrations/jira/_connect` with the current chat as return URL.
3. **OAuth Initiation**: 
   - Generates PKCE code verifier and challenge for enhanced security
   - Redirects to: `https://auth.atlassian.com/authorize`
   - Required parameters:
     - `audience=api.atlassian.com` (mandatory for Atlassian Cloud)
     - `prompt=consent` (ensures offline_access is granted)
     - `access_type=offline` (requests refresh token)
4. **User Authorization**: 
   - User logs into Atlassian account
   - Grants permissions to iHub Apps
   - Must approve offline_access for automatic token refresh
5. **Token Exchange**: 
   - Callback receives authorization code
   - Exchanges code for tokens at `https://auth.atlassian.com/oauth/token`
   - Receives access token (1 hour) and refresh token
6. **Token Storage**: 
   - Tokens encrypted using AES-256-GCM
   - Stored in `contents/integrations/jira/`
   - Automatic refresh before expiration
7. **API Access**: 
   - Discovers user's cloudId from accessible resources
   - Makes API calls to `https://api.atlassian.com/ex/jira/{cloudId}/rest/api/3/`
8. **Back in the chat**: the callback returns to the same chat (`?integration_connected=jira`) and the chat retries the request that needed the connection once. See [Integrations → The connect flow for users](integrations.md#the-connect-flow-for-users).

## Error Handling

The JIRA connector provides comprehensive error handling:

- **INTEGRATION_AUTH_REQUIRED** (`integration: "jira"`, `reason: not_connected | expired`): the
  user needs to connect (or reconnect) their JIRA account; the result carries the `connectUrl`
  (`/api/integrations/jira/_connect`) and is returned before any call to Atlassian.
  It replaces the former `JIRA_AUTH_REQUIRED`. A scheduled run whose owner has no Jira
  connection fails with the same code when it calls a Jira tool.
- **Authentication Expired**: Automatic token refresh or re-authentication prompt; the tokens are
  deleted when Atlassian refuses the refresh token (including its `403 unauthorized_client`
  "refresh_token is invalid"), a temporary failure keeps them; after repeated failures iHub backs
  off and finally asks the user to reconnect
- **Permission Denied**: Clear messages about access limitations
- **API Errors**: Meaningful error messages from JIRA API
- **Network Issues**: Graceful handling of connectivity problems

## Security Features

- **User Context**: All operations performed with user's JIRA permissions
- **No Privilege Escalation**: Users limited to their normal JIRA access
- **Encrypted Storage**: Tokens encrypted at rest using AES-256-GCM
- **Automatic Cleanup**: Expired tokens automatically refreshed or removed
- **Audit Compliance**: Native JIRA audit trail shows actual user actions

## Implementation Details

### Technical Architecture

#### Core Components
- **JiraService**: Core service handling OAuth and API operations
- **TokenStorageService**: Centralized encrypted token management
- **Tool Wrapper**: Unified tool interface following iHub Apps patterns
- **Route Integration**: OAuth flow endpoints for authentication
- **Error Handling**: Comprehensive error responses with auth prompts

#### Key Technical Details
- **PKCE Support**: Implements Proof Key for Code Exchange for enhanced security
- **API Version**: Uses JIRA REST API v3 (latest stable version)
- **Cloud Gateway**: All API calls routed through `api.atlassian.com`
- **Token Isolation**: JIRA tokens are stored per user in their own encrypted file (`contents/integrations/jira/<user>.json`), separate from the user's iHub sign-in. The sign-in runs through iHub's shared OAuth client and connection service: the `state` names a single-use, server-side flow bound to the user who started it, which also keeps the PKCE verifier (see [Integrations → Connections](integrations.md#connections)).
- **Token Refresh**: Automatic refresh with 2-minute buffer before expiration
- **Encryption**: AES-256-GCM for token storage with context-aware keys

### Files Structure
```
server/
├── services/integrations/JiraService.js    # Core JIRA service
├── tools/jira.js                           # Tool wrapper
├── routes/integrations/jira.js             # The attachment proxy, the connection test, the /callback alias
├── routes/integrations/oauthIntegrationFactory.js # The vendor-registered callback aliases
├── routes/integrations/userIntegrations.js # GET /api/integrations, POST /api/integrations/:id/_connect|_reconnect|_disconnect
├── routes/integrations/oauthCallback.js    # The one integration OAuth callback
└── services/integrations/auth/             # Shared OAuth client and connection service

server/
├── defaults/integration-definitions/com.intrafind__jira/   # The built-in definition (fields, actions)
└── services/integrations/protocols/native/connectors/jira/ # The connector behind the installation

contents/
├── config/integrations.json                # The `jira` installation (client id, secret reference, redirect URI)
└── integrations/jira/                      # Token storage (encrypted), one file per user
```

## Troubleshooting

### Common Issues

#### 1. OAuth Configuration Issues

**"JIRA OAuth configuration incomplete"**
- Ensure all environment variables are set correctly
- Verify OAuth app is created in Atlassian Developer Console (not JIRA instance)
- Check that redirect URI matches exactly (including protocol and port); with an empty
  **Redirect URI** field, **Test** on the installation shows the URL derived from your request

**404 Error on Authorization**
- ❌ Wrong: `https://your-site.atlassian.net/oauth/authorize`
- ✅ Correct: `https://auth.atlassian.com/authorize`
- Ensure using Atlassian's centralized OAuth endpoints

**Missing `audience` Parameter**
- The `audience=api.atlassian.com` parameter is mandatory
- Without it, Atlassian will reject the authorization request

#### 2. Token Refresh Issues

**No Refresh Token Received**
- **Problem**: Users need to reconnect every hour
- **Symptoms**: 
  - Server logs: `No refresh token available - user needs to reconnect`
  - Token data missing `refreshToken` field
- **Causes**:
  - App not configured for offline access in Atlassian
  - User denied offline_access during consent
  - `offline_access` scope not included in request
- **Solutions**:
  - Ensure `offline_access` scope is in OAuth request
  - User must grant all permissions during authorization
  - Check app has offline access enabled in Developer Console
  - Re-authenticate with proper consent

**Token Expiration Handling**
- Tokens expire after 1 hour
- System refreshes automatically with 2-minute buffer
- If Atlassian refuses the refresh token, the user must reconnect; a network error or an
  Atlassian outage keeps the connection and the call reports Jira as temporarily unavailable

#### 3. API Access Issues

**"Permission denied"**
- User doesn't have access to requested JIRA resources
- Verify user's JIRA permissions in JIRA admin
- Check if user can access the resource directly in JIRA

**"Invalid JQL query"**
- Verify JQL syntax is correct
- Ensure fields exist and user has permission to query them
- Test query directly in JIRA's issue search

**CloudId Discovery Failed**
- User may not have access to any JIRA sites
- Check user is part of at least one Atlassian site
- Verify OAuth app is installed on the JIRA instance

#### 4. Connection Issues

**SSL/TLS Errors**
- Verify network allows HTTPS to:
  - `https://auth.atlassian.com`
  - `https://api.atlassian.com`
  - Your JIRA instance URL

**Rate Limiting**
- Default: 100 requests per 15 minutes per user
- Monitor server logs for rate limit warnings
- Adjust `JIRA_RATE_LIMIT_*` environment variables if needed

### Testing the Integration

1. **Start Development Server**: 
   ```bash
   npm run dev
   ```

2. **Navigate to JIRA Assistant**: 
   ```
   http://localhost:5173/apps/jira-assistant
   ```

3. **Test Connection**:
   - Ask: "Show me my assigned tickets"
   - Connection prompt should appear
   - Click "Connect JIRA Account"
   - Complete OAuth flow
   - Tickets should display

### Debug Mode

Enable detailed logging:
```bash
# In your .env file
DEBUG=jira:*

# Or when starting the server
DEBUG=jira:* npm run dev
```

Monitor server console for:
- OAuth flow details
- Token refresh attempts
- API request/response data
- Error details with stack traces

## Compliance & Audit

- All JIRA operations appear in native JIRA audit logs
- User authentication preserves individual accountability
- No system-level access that bypasses user permissions
- Encrypted token storage meets enterprise security requirements
- Comprehensive logging for all integration activities

## Important Implementation Notes

### Atlassian Cloud vs Server/Data Center
- This integration is designed for **Atlassian Cloud** (SaaS)
- Uses OAuth 2.0 (3LO) - Three-Legged OAuth
- Not compatible with JIRA Server or Data Center (on-premise)
- Server/DC would require different authentication (Basic Auth, OAuth 1.0a, or PAT)

### Known Limitations
- **Token Refresh**: Some Atlassian configurations may not provide refresh tokens despite requesting `offline_access`. This is a known Atlassian limitation.
- **PKCE Support**: Atlassian Cloud may not fully honor PKCE parameters, but the implementation includes them for compatibility
- **Rate Limits**: JIRA APIs have rate limits that vary by endpoint and subscription tier
- **Attachment Size**: Large attachments may timeout or exceed memory limits

### Best Practices
1. **Always request `offline_access`** scope for refresh tokens
2. **Monitor token refresh logs** to identify authentication issues early
3. **Test OAuth flow** after any Atlassian app configuration changes
4. **Keep redirect URIs synchronized** between environments and Atlassian console
5. **Use production encryption keys** - never reuse development keys in production