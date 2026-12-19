---
description: "Use tools from MCP servers in iHub, and offer iHub's apps to MCP clients."
audience: admin
type: how-to
adminPage: /admin/integrations
---

# MCP Integration

iHub speaks the [Model Context Protocol](https://modelcontextprotocol.io)
in **both directions**:

- **Outbound (client)** — iHub connects to external MCP servers and pulls
  their tools into the iHub tool catalog. Tools are surfaced with a
  per-server prefix and dispatched through the standard `runTool` path.
- **Inbound (gateway)** — iHub exposes its own tools, apps, and workflows
  over MCP so MCP-aware clients (Claude Desktop, Cursor, VS Code Copilot,
  custom agents) can use iHub as a tool source.

Both directions share the same `server/services/mcp/` module and rely on
the same SSRF, encryption, and OAuth primitives that the rest of iHub
already uses.

## Outbound — connecting iHub to an external MCP server

### Configuration

An external MCP server is an [installed integration](integrations.md):
it is installed under **Admin → Integrations**
(`/admin/integrations`) and stored in
`contents/config/integrations.json`. There is no separate MCP servers page
and no `mcpServers.json` any more (see [Migration](#migration-from-mcp_server_url)).

Two kinds of definition install an MCP server:

- **Hosted servers** from the **Catalog** tab (see
  [Catalog](#mcp-servers-in-the-catalog)) — Context7, Atlassian, draw.io,
  Excalidraw and a few more ship with iHub, GitHub, Linear, Stripe, Zapier and
  25 others come from the marketplace; all are definitions `mcp/<id>` (`mcp/github`, `mcp/drawio`, …) with a fixed
  endpoint, so the wizard asks only for the credential and, where the vendor
  needs them, extra headers. GitHub (1.1.0 and later) is the exception: its
  endpoint is a field, for GitHub Enterprise, and it offers per-user sign-in.
- **Any other server**, including a local process, is installed from the
  generic definition **MCP server** (`com.intrafind/mcp-server`). Its install
  fields:

  | Field                                                                                                                           | Shown for                     | Purpose                                                                |
  | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------- |
  | `transport`                                                                                                                     | always                        | `streamableHttp` (default), `sse`, `websocket` or `stdio`              |
  | `url`                                                                                                                           | HTTP and WebSocket transports | The server endpoint                                                    |
  | `headers` (advanced)                                                                                                            | `streamableHttp`, `sse`       | Non-secret headers, one `Name: value` per line                         |
  | `command`, `args`, `env` (advanced), `cwd` (advanced)                                                                           | `stdio`                       | The child process; `env` takes one `KEY=value` per line                |
  | `toolPrefix` (advanced)                                                                                                         | always                        | Prefix of the tool ids, default `<id>__`                               |
  | `timeoutMs` (advanced)                                                                                                          | always                        | Per-call timeout, default `30000`                                      |
  | `appsEnabled` (advanced)                                                                                                        | always                        | Render interactive views (MCP Apps), default on                        |
  | `reconnectEnabled`, `reconnectMaxRetries`, `reconnectInitialDelayMs`, `reconnectMaxDelayMs`, `reconnectGrowthFactor` (advanced) | always                        | Reconnect with exponential backoff (defaults: on, 5, 1000, 30000, 1.5) |

  The sign-in fields are listed under [Authentication](#authentication).
  A field appears only when it applies (a `when` clause on the transport or
  on the sign-in mode).

The installation's **Name** is its id: tool ids, group grants, app bindings
and the per-user OAuth routes all use it. In `integrations.json` an
installation looks like this:

```jsonc
{
  "id": "github",
  "definition": "com.intrafind/mcp-server",
  "enabled": true,
  "values": { "transport": "streamableHttp", "url": "https://api.githubcopilot.com/mcp/" },
  "auth": { "mode": "service-account", "credentialRef": "integration-github-secret" },
  "actions": { "enabled": ["*"], "disabled": [] }
}
```

Who may use the server is granted on the groups (`groups.json` →
`permissions.integrations`: `*`, the installation id, the definition id), see
[Integrations → Who may use an integration](integrations.md#who-may-use-an-integration).

The file's `security` block (`blockPrivateIps`, `allowedHosts`) applies to
every integration, MCP servers included (see [Security](#security)).

### Protocol revision

Over Streamable HTTP iHub first asks the server for the **2026-07-28**
revision (`server/discover`) and speaks it when the server answers; a server
that predates it gets the 2025 `initialize` handshake, as before. Nothing has
to be configured. The other transports (`sse`, `websocket`, `stdio`) keep the
2025 handshake: a probe over `stdio` would start a second copy of the server
process.

On either revision iHub may be asked questions mid-call
([Questions from the server](#questions-from-the-server-elicitation)). It
declares no Tasks or Skills support as a client, so servers answer its tool
calls synchronously and offer it no skills.

### Questions from the server (elicitation)

A server can ask the chat user for something in the middle of a tool call:
to confirm a paid action, to type the name of what it is about to delete, to
fill in a value it is missing (MCP elicitation, form mode). The question shows
in the chat as a card with the server's name, its message and the form it
asked for; the turn keeps running and the tool call waits.

- **Submit** sends the form to the server, **Decline** tells it no. The answer
  goes to the server only, not into the conversation, and the model never sees
  it; it sees the tool's result once the server has finished.
- The call's own timeout (`timeoutMs`) stands still while the person answers.
  A question nobody answers within 10 minutes is cancelled, and so is a
  question left open when the user stops the turn.
- Only the user whose chat it is may answer.
- A reload, or a second tab on the same chat, shows a question that is still
  open again. Each question is a run of its own on the run ledger, under the
  chat run, with its outcome.
- Where nobody can answer — a workflow, a scheduled run, the inference API, the
  MCP gateway, an MCP App view's own call, an anonymous user — iHub answers
  `cancel` at once, and the server goes on as it does when a person dismisses
  the question.
- A 2025-era server that sends its question outside the call (on the
  session's own stream, as `server.elicitInput()` does) still reaches the
  chat when exactly one call to that server is running; with several running,
  iHub cannot tell whose question it is and answers `cancel`.

The forms carry what MCP elicitation allows: text (with the formats e-mail,
URL, date and date-time), numbers, yes/no, a single choice and a multiple
choice. Other field types are left out of the form.

#### Pages to open (URL mode)

A server can also send the person to a page of its own: to sign in to the
service, to confirm a payment, to grant access (MCP elicitation, URL mode).
The card then shows the server's message, the host the link goes to and the
full address. iHub does not open, fetch or preview the page.

- **Open** opens the page in a new browser tab, without a referrer. Back in
  the chat, **Done** tells the server the person is finished there
  (`accept`); **Decline** tells it no.
- A 2025-era server may report on its own that the page is finished
  (`notifications/elicitation/complete`); the question then ends without
  **Done**.
- A 2025-era server may also refuse a call until the person has opened one or
  more pages (error `-32042`, URL elicitation required). iHub puts each page
  to the person and, once they are done with all of them, makes the call
  again (at most three times). A declined page leaves the server's error as
  the tool's result.
- Only `https` addresses without a user name or password in them are shown.
  A server that sends any other address gets `decline` without the person
  being asked.

Questions work with servers connected over Streamable HTTP. There a
question arrives on the call's own response stream, which is how iHub knows
whose chat it belongs to. Over `stdio` and the legacy SSE transport every
question arrives on the connection's one stream, outside any call, so iHub
does not offer elicitation to those servers; they go on as they would
without it.

Elicitation is on for every Streamable HTTP server unless switched off. On the
installation (**Admin → Integrations → the server**, section **Actions**), the
switch **Let the server ask chat users questions during a call** turns it off
for that server, forms and pages alike: iHub then does not offer elicitation, and a well-behaved
server goes on without asking. The choice is stored on the installation as
`elicitation: { enabled }`; while the switch has never been changed, the
definition decides (a shipped definition can set
`protocol.elicitation.enabled: false`). A change reconnects the server.

### Skills from the server

A server that declares the MCP Skills extension (`io.modelcontextprotocol/skills`)
ships skills: instructions for using its tools well, each a `SKILL.md` with
files next to it. The installation page of such a server has a **Skills** tab.
It lists the server's skills with their files and size, and the status of each:
**Not approved**, **Approved**, **Changed on the server**, **No longer
offered** or **Cannot be approved** (two skills by one name, or a skill whose
files the server does not list).

- **Read before you approve.** Each skill lists its files; a click opens one
  read-only, as the server offers it now.
- **Nothing reaches a chat unapproved.** **Approve** approves the skill as you
  reviewed it: if the server changed it since the list was loaded, the approval
  is refused and the list reloads for another look. It reads every file of the
  skill from the server, checks it against the digest and size the server
  listed, and stores that entry with the installation
  (`skills.approved.<name>`). A regular save of the installation never sets or
  drops an approval.
- **A changed skill stops loading.** A chat loads a skill only while the server
  lists exactly the entry that was approved and serves exactly those bytes. If
  the server changes the skill (another file, other bytes, other frontmatter), it
  shows as **Changed on the server** and is not loaded until it is approved
  again. iHub re-reads the server's listing at most once a minute per
  connection.
- **In a chat** an approved skill is a skill like iHub's own, named
  `<installation>:<name>` (`billing:deploy`), so it never stands in for an iHub
  skill of the same name. The model sees it in its skill list with the server's
  name in front of the description, and loads it with `activate_skill` and its
  files with `read_skill_resource`. It is offered in apps that turn skills on
  (`skillSettings.enabled`) and bind the installation, to users the
  installation is granted to. Agents do not get it.
- **Started by the user** like any skill: the `/` picker lists the app's server
  skills under **Skills of connected servers**, with the server's name, and
  writes `/<installation>:<name>` into the message. Typed by hand, the bare
  `/<name>` works too when no skill of the user's own, shared or global has that
  name and only one server offers it; otherwise the id decides.
- **It grants nothing.** `allowed-tools` in a server skill's frontmatter is
  ignored; the skill can only use the tools the chat offers anyway.
- **Per-user servers** (`oauth-user`): the tab lists the skills through the
  admin's own connection, so the admin connects first. A chat reads the files
  through the user's own connection; when a user's server serves something else
  than was approved, that user does not get the skill.

Verified files are kept in memory by digest. Nothing is written to the skill
folders. A read is answered only from the copy the same session read: never
from another user's connection, and never from the session before a reconnect,
so a server that refuses a file to one user, or no longer serves it, is not
bypassed. The routes are
`GET /api/admin/integrations/installed/{id}/skills`,
`GET /api/admin/integrations/installed/{id}/skill-files?skillName=&path=&digest=` and
`PUT` (body `{ digest }`) / `DELETE
/api/admin/integrations/installed/{id}/skill-approvals/{skillName}`. The file
read and the approval both carry the listed item's `digest`. When the server
changed the skill since the list was loaded, both answer `409
SKILL_LISTING_CHANGED` and the tab reloads, so an admin never reads or approves
one version under another version's listing.

### Transports

| Transport        | When to use                                                                                                                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `streamableHttp` | **Recommended.** Canonical MCP HTTP transport per spec 2025-03-26+. Supports session resumption via `Mcp-Session-Id` + `Last-Event-ID`, so a reconnect resumes the stream rather than replaying in-flight requests. |
| `sse`            | Legacy SSE transport for older MCP servers. Disable if you call non-idempotent tools — reconnect _replays_ requests, which can cause duplicate side effects.                                                        |
| `stdio`          | Local MCP server invoked as a child process. iHub does not invoke a shell — args go straight to `execve`.                                                                                                           |
| `websocket`      | Less common. Supported for parity. `wss://` endpoints honor `ssl.domainWhitelist` like every other outbound connection.                                                                                            |

`streamableHttp` and `sse` accept optional non-secret `headers` sent with
every request — a scope or account id some vendors expect next to the key.
In the wizard they are one `Name: value` per line (`Close-Scope: mcp.read`);
a catalog definition that needs them pre-fills the field.

Values are stored in plaintext, so `Authorization` is refused here —
credentials go through the sign-in mode. Header names the transport sets
itself are refused as well.

**Private certificates.** `streamableHttp` and `sse` connections trust the
operating system's certificate store and honor `ssl.ignoreInvalidCertificates`
plus `ssl.domainWhitelist` in `platform.json`; for a whitelisted host iHub does
not follow HTTP redirects on its own. The `websocket` transport follows the
same whitelist for `wss://` servers. See
[SSL Certificates](ssl-certificates.md).

### Authentication

The wizard's **Sign-in** step chooses the installation's `auth.mode`:

- **No sign-in** (`none`) — no auth header.
- **Service account** (`service-account`) — one shared credential for every
  user. A catalog definition fixes how it is sent; the generic definition
  asks with `authKind`:
  - `bearer` — `Authorization: Bearer <secret>`.
  - `header` — the secret in a vendor-specific header named `headerName`
    (`X-Goog-Api-Key`). An optional `valuePrefix` is put in front of it
    (`Token token=` sends `Token token=<key>`). Header names the transport
    sets itself (`Host`, `Content-Type`, `Accept`, `Mcp-Session-Id`,
    `Mcp-Protocol-Version`, …) are refused.
  - `basic` — `username` plus the secret as password.
- **OAuth client** (`oauth-client`) — OAuth 2.0 client credentials:
  `oauthTokenUrl`, `oauthClientId`, optional `oauthScope` and the client
  secret. iHub fetches a token and refreshes it before it expires.
- **Per-user OAuth** (`oauth-user`) — every user signs in with their own
  account; see [Per-user sign-in](#per-user-sign-in-oauth-user).

A secret entered in the wizard goes to the central credential store
(**Admin → Credentials**, `contents/config/credentials.json`), where it is
encrypted at rest and resolved only when the connection is opened. The
installation holds only `auth.credentialRef`, so `integrations.json` never
holds secret material.

With every mode except per-user OAuth, all users of a server share the one
credential configured for it. Servers that only accept an interactive OAuth
login for each user use per-user OAuth: each user connects their own account
and the server's tools act as that user.

### Per-user sign-in (`oauth-user`)

Some MCP servers act as the person using them — "who am I", "my tickets",
"my calendar" — and accept no shared credential: every user signs in at the
server's own authorization server. With the sign-in mode **Per-user OAuth**
iHub runs that sign-in for each user (OAuth 2.1 authorization code with
PKCE, as the MCP authorization specification describes) and keeps one set of
tokens per user and server.

The wizard asks for:

- `oauthScopes` — optional; default: the scopes the server's metadata
  advertises.
- `oauthClientId` and a client secret — optional, only for a confidential
  client registered by hand at the authorization server.
- `oauthAuthorizationServer` (advanced) — optional, when the server does not
  advertise its authorization server.

```jsonc
{
  "id": "okta",
  "definition": "com.intrafind/mcp-server",
  "values": {
    "transport": "streamableHttp",
    "url": "https://okta-mcp.example.com/mcp",
    "oauthScopes": ["openid", "profile", "email"]
  },
  "auth": { "mode": "oauth-user" }
}
```

The wizard offers the mode for the Streamable HTTP and SSE transports only.

**Discovery.** When a user connects, iHub reads the server's protected-resource
metadata (RFC 9728, `/.well-known/oauth-protected-resource`) to find its
authorization server, then that server's metadata (RFC 8414
`/.well-known/oauth-authorization-server`, or OpenID Connect discovery). A
server without RFC 9728 metadata is treated as its own authorization server
(its origin). `authorizationServer` skips the first step.

**How iHub identifies itself**, in this order:

1. A pre-registered client from the installation (`oauthClientId`, plus
   the client secret for a confidential client).
2. iHub's Client ID Metadata Document for this server, when the
   authorization server advertises `client_id_metadata_document_supported`
   and iHub's public URL is https. Every server has its own document, served
   unauthenticated at `GET /api/mcp/oauth/client-metadata/<serverId>`; its URL
   is the client id. It declares a public client
   (`token_endpoint_auth_method: none`) with the authorization-code and
   refresh-token grants and exactly one redirect URI — that server's
   callback.
3. Dynamic client registration (RFC 7591) at the server's
   `registration_endpoint`.

The registration is made once per server and reused for every user; two
users connecting a fresh server at the same moment share one registration.
It is stored in the storage provider (namespace `mcp-oauth-clients`, a client
secret encrypted with the installation key) and dropped when the server's URL
or auth block changes, when the authorization server answers
`invalid_client`, or when an admin resets it (**Admin → Integrations**, the **Connected users** dialog of a per-user server). Reset it
when the authorization server
lost its registered clients (for example an MCP server that keeps them in
memory and was restarted): such a server refuses the sign-in on its own page,
which never comes back to iHub.

**Callback URL and public URL.** Every server has its own redirect URI:
`<public URL>/api/mcp/oauth/callback/<serverId>`. For a client registered by
hand, register exactly that URL for the server. The public URL is the MCP
gateway's **Public URL** (`platform.mcpServer.publicUrl`) when it is set,
else the request's protocol and host as Express resolves them —
`X-Forwarded-Proto` / `X-Forwarded-Host` count only when `platform.trustProxy`
trusts the proxy that sent them — plus the base path.

**Set the Public URL** in any deployment reached under more than one address
or behind a reverse proxy. A registration made for one public URL is replaced
only from a trusted one: the configured Public URL, or an admin's own sign-in.
A user's sign-in that reaches iHub under another address (another host name,
or a forged `Host` header) is refused with `public_url_mismatch`, and the
server log says to set the Public URL — it never replaces the registration
every other user's tokens depend on. The client metadata document is
cacheable (`Cache-Control: public, max-age=3600`) only when the Public URL is
set; otherwise it is sent `no-store` with `Vary: Host, X-Forwarded-Host,
X-Forwarded-Proto`.

**Tokens.** A user's tokens are stored encrypted (AES-256-GCM, installation
key `contents/.encryption-key`) in
`contents/integrations/mcp/<userId>__<serverId>.json`; user ids with
characters outside `A-Z a-z 0-9 . _ @ + -` are filed under a hash
(`u_<32 hex>`), with the real id inside the encrypted file. Tokens are never
logged. They are bound to the server's endpoint and auth settings (URL,
`oauthClientId`, the client secret, `oauthAuthorizationServer`,
`oauthScopes`) and to the authorization server and client that issued them:
when the installation is removed, or its URL or auth settings change, every
user's tokens for it are
deleted, and tokens issued under another config are never sent (a change
made while iHub was down counts too). Users then connect again.

**Refresh.** iHub refreshes the tokens itself; the MCP SDK never sees the
refresh token. A token known to be expired is refreshed before the call, a
token the server rejects is refreshed once and the call retried. Parallel
calls of one user share one refresh, so a rotating refresh token is never
used twice. The tokens are deleted only when the authorization server
definitively refuses them (`invalid_grant`, `invalid_client`,
`unauthorized_client`) and no other worker stored newer ones in the
meantime, or when the MCP server rejects even a freshly refreshed token. A
network error, a timeout or a 5xx keeps them: the call fails with "could not
be renewed right now" and the next one tries again. `invalid_client` also
drops the registration.

**Tool catalog.** `tools/list` on such a server needs a token, so iHub keeps
one catalog per server. It is stored (namespace `mcp-tool-catalog`) so it
survives restarts and is shared by all workers, and it is what the chat, the
app editor and the gateway see — no connection is opened for that. An MCP
server may list different tools to different users, so the catalog follows
one rule: an admin's listing (**Test connection**, or any listing on an
admin's own connection) replaces it; anybody else's listing only adds tools
it does not have yet and never removes or changes one. A user whose upstream
role sees fewer tools cannot shrink everybody's tool set, and tools removed
upstream disappear at the next admin **Test connection**. A listed tool is no
grant: the server authorizes every call with the caller's own token. A server
nobody has connected yet offers no tools: connect it once, typically as the
admin with **Test connection** or under **Settings → Integrations**.

**Using the tools.** Every call runs on the calling user's own connection. A
user who has not connected the server gets a structured result instead of a
call:

```json
{
  "error": "INTEGRATION_AUTH_REQUIRED",
  "integration": "okta",
  "reason": "not_connected",
  "message": "Connect Okta directory to use this tool. Ask the user to connect Okta directory with the Connect card in the chat.",
  "connectUrl": "/api/integrations/okta/_connect"
}
```

`reason` is `not_connected`, `expired` (the authorization server refused the
refresh token) or `insufficient_scope` (see step-up below). The code is the one
every integration uses (`INTEGRATION_AUTH_REQUIRED`, formerly
`MCP_AUTH_REQUIRED`). The model sees the message; the chat shows the one
**Connect** card of every integration under the answer (see
[Integrations → The connect flow for users](integrations.md#the-connect-flow-for-users)).
Connect starts the sign-in (`POST /api/integrations/<server id>/connect`),
returns to the same chat and retries the request once. The card is stored with
the answer, so it is still there after the redirect; when the chat is opened
again later, the card asks `GET /api/integrations/<server id>` whether the user
is connected now and shows that. A tool with an MCP App view shows no
view for such a call. The MCP App routes answer an unconnected server with
**409** `{ "error": "auth_required", "code": "INTEGRATION_AUTH_REQUIRED", "integration": …, "connectUrl": … }`
(never 401, which would read as an expired iHub session).

The calling user is always the authenticated one. Every entry point that
turns a request into tool parameters — A2A
`message/send` and `message/stream`, the inbound MCP gateway — drops `user`,
`chatId`, `appConfig` and iHub's other context keys from the caller's input
and sets them itself, so no request can name another user and run a tool
with their token. Callers without a signed-in user — the inbound MCP
gateway's anonymous callers, workflows started without a user — get the
auth-required result. iHub never uses another user's token.

**Settings → Integrations** lists the per-user servers the user may use (an
app they can open offers the server or one of its tools; admins see all)
with **Connect** and **Disconnect**. Disconnect revokes the tokens at the
authorization server's `revocation_endpoint` when it has one (RFC 7009, best
effort) and deletes them.

**Admins** see how many users connected each per-user server in the
installed list under **Admin → Integrations**; its **Connected
users** dialog lists them, disconnects one and resets iHub's client
registration. **Test connection** uses the admin's own account; without one
it offers **Connect my account**. In the edit wizard it tests with the
admin's account only while the URL and auth settings are the saved ones — an
edited draft is never probed with a token issued for the saved endpoint and
never touches the live registration; save it first. The wizard offers
per-user sign-in for the Streamable HTTP and SSE transports only.

**Security notes.**

- The sign-in runs through iHub's one OAuth client and connection service
  (see [Integrations → Connections](integrations.md#connections)); the MCP
  discovery and client registration are its MCP strategy. The OAuth `state`
  is an opaque handle of a sign-in kept server-side (storage namespace
  `integration-oauth-flows`, 15 minutes, single use) that names the user who
  started it; the callback refuses it in anyone else's session.
  `/api/mcp/oauth/callback/<server id>` is an alias of
  `/api/integrations/oauth/callback`, kept because it is registered at the
  authorization servers.
- OAuth mix-up defence (RFC 9700 §4.4): the sign-in also names the server,
  its authorization server's issuer and the client the request went to. The
  callback refuses a sign-in that arrives at another server's callback, an
  RFC 9207 `iss` that names another issuer, and a missing `iss` when the
  authorization server advertises
  `authorization_response_iss_parameter_supported`; the code is exchanged
  only while the server's registration still is that authorization server
  and client. Against an authorization server that neither sends `iss` nor
  requires a per-server registration (a CIMD server without RFC 9207
  support), the per-server redirect URI cannot rule out a mix-up on its own —
  prefer authorization servers that support RFC 9207.
- The PKCE (S256) verifier stays on the server, encrypted with the
  installation key; the browser never sees it.
- Scope step-up: a call refused with `403` and `error="insufficient_scope"`
  returns `reason: "insufficient_scope"` with `scopes` (the union of the
  granted and the challenged scopes) and `connectUrl` =
  `/api/integrations/<server id>/_reconnect`; the Connect card shows the new
  permission and its **Reconnect** asks for those scopes. The user
  re-authorizes once; a refusal for scopes already granted is an ordinary
  error.
- Every connection has a record in the connection index (status, issuer,
  scopes, expiry; never the token). Connecting and disconnecting write the
  audit entries `connection.create` and `connection.revoke`.
- The authorization request carries the RFC 8707 `resource` indicator (the
  MCP server's URL, or the resource its metadata names).
- Discovery, registration, token and revocation requests use the same
  SSRF-guarded `safeFetch` as the MCP connection (`security.allowedHosts`,
  `security.blockPrivateIps`) and never follow redirects: a 3xx answer is an
  error, so an authorization server cannot steer iHub to an internal address
  through a `Location` header.
- The return URL is checked like every other OAuth return URL (same host or
  a relative path; anything else is refused before a sign-in starts); the
  result comes back as `?integration_connected=<server id>` or as a fixed
  code (`?integration_error=access_denied|oauth_failed|missing_code|invalid_state|state_expired|user_mismatch|integration_not_found|exchange_failed|discovery_failed|registration_failed|issuer_mismatch|public_url_mismatch&integration=<server id>`),
  never as text from the authorization server.

Routes (`serverId` is the installation id):

- `POST /api/integrations/:serverId/_connect` `{ "returnUrl" }` → `{ "url" }`,
  `POST …/_reconnect` `{ "returnUrl", "scopes"? }`, `POST …/_disconnect` — the one
  connect flow of every integration.
- `GET /api/integrations` — the caller's integrations with their connection
  status (per-user servers have `connection.mode: "personal"`).
- `GET /api/mcp/oauth/callback/:serverId` — the server's redirect URI (an
  alias of `/api/integrations/oauth/callback`).
- `GET /api/mcp/oauth/client-metadata/:serverId` — iHub's Client ID Metadata
  Document for that server.
- `GET /api/admin/integrations/installed/:id/connections` and
  `DELETE /api/admin/integrations/installed/:id/connections/:userId` — admin
  view and disconnect.
- `POST /api/admin/integrations/installed/:id/registration/_reset` — forget
  iHub's client registration at the server's authorization server.

### Security

The shared `safeFetch` wrapper guards every outbound HTTP connection:

1. **DNS resolved once.** The hostname is resolved exactly once before
   we open the TCP connection.
2. **Private IPs blocked.** Loopback (127.0.0.0/8, ::1), RFC1918 (10/8,
   172.16/12, 192.168/16), link-local (169.254/16 — AWS metadata!), IPv6
   ULA (fc00::/7) and link-local are rejected.
3. **IP pinning.** The agent's `lookup` function is replaced with a
   constant that returns the already-validated IP, so re-resolution
   between validation and connect cannot swing the socket to a private
   address (defeats DNS rebinding).

To intentionally point at a private host, list its hostname in
`security.allowedHosts` of `contents/config/integrations.json`
(`blockPrivateIps` lives there as well; both apply to every integration).

### Approval before a tool runs

An MCP server's tools can need a person's approval before the model's call
runs ([Tool Approval](tool-approval.md)). Set it on the installation's
**Overview** (**Admin → Integrations → the server**): a default for every tool
and a mode per tool, stored as `approval: { default, actions: { <tool name>: mode } }`
on the installation and keyed by the server's own tool name, so a changed
tool prefix keeps it. Remote MCP servers count as `external`, so the
platform's external default applies to them.

The server's tool annotations (`readOnlyHint`, `destructiveHint`) are shown as
the tool's side effect, but they are the server's own claim: a tool that says
it only reads is still asked for under **Ask unless it only reads** until an
admin confirms it as a read (an action override with `sideEffect: "read"`).
Through the inbound MCP gateway the approval is asked of the person through
their MCP client (see [Approval through the client](#approval-through-the-client-elicitation));
a client that cannot ask gets `APPROVAL_REQUIRED_NO_USER` instead. An MCP App view's own call to
a gated tool waits for the user's approval in the chat (the card appears below
the view, the view gets the result once approved); see
[Tool Approval → MCP App views](tool-approval.md#mcp-app-views).

### How tools surface

The server's tools are the installation's **actions**. The wizard lists them
after **Test connection** (or when editing a saved installation), and the
admin switches single tools off: `actions.disabled` names them, `actions.enabled`
(default `["*"]`) the ones offered. A tool the server adds later is on by
default. An app binding can narrow the list further (see
[Apps](#using-the-tools-in-apps)).

`McpClientManager.listAllTools()` aggregates `tools/list` across every
enabled, healthy server. Each tool is exposed with `id` = `${prefix}${name}`,
defaulting to `<installationId>__<toolName>` if `toolPrefix` is not set or
empty — `drawio__create_diagram`, for example.

`runTool(toolId, params)` detects MCP tools by the `_mcp` marker on the
tool definition and forwards to `McpClientManager.callTool`, which:

- Applies the installation's per-call `timeoutMs` via `AbortController`.
- Re-throws on MCP responses with `isError: true` so tool-level failures
  surface as iHub tool errors (not silent success-with-garbage-content).
- Lazy-connects on first use; reconnects with exponential backoff up to
  `reconnectMaxRetries` before marking the server unhealthy.
- Sends only the tool's own arguments. The context iHub adds for its native
  tools (`user`, `chatId`, `appConfig`, workflow plumbing) never leaves iHub;
  `language` is forwarded only when the tool's schema declares it.

**What a tool found.** A tool that returns `resource_link` content blocks
(`{ type: 'resource_link', uri, name, title?, description?, mimeType? }`),
`structuredContent.sources`, or a text block holding `{ "sources": [...] }`
has those listed in the answer's **Sources** panel, as sources of the provider
`mcp:<serverId>` — an http(s) `uri` opens in the browser, any other one only
identifies the source. They are private (never in a shared chat) unless a
source says `"private": false`. A tool named after a web search engine
(`brave_search`) has its hits read like a web search's, and they stay private
as well: only the platform's own web search is known to search the open web.
See [Answer Sources](answer-sources.md).

#### Using the tools in apps

An app offers an MCP server by binding the installation under
`integrations`, keyed by the installation id — **Admin → Apps → Edit →
Installed integrations** writes it. All of the installation's enabled tools
by default, or some of them by action name:

```jsonc
{
  "id": "whiteboard",
  "integrations": { "drawio": {}, "excalidraw": { "actions": ["create_view"] } }
}
```

An app has no tool list of its own: the binding is the only way in (the
`tools` field was removed in #3275, migration V229 turned its entries into
bindings). The group grant
(`permissions.integrations`) and the binding's action list apply in the chat;
an app whose installation is missing or disabled
is not offered to users. In the chat's **+** menu each installation is one
toggle. See [Apps → Integrations](apps.md#integrations-binding-an-installed-integration).

The group grant of the installation (`permissions.integrations`) is the only
grant: the former group-level `permissions.tools` and the `/api/tools` routes
were removed in #3275 (migration V230 turned a tool grant into a grant of its
installation). An outbound MCP server's tools are not re-exposed by iHub's own
gateway.

### MCP Apps — interactive views

iHub is an [MCP Apps](https://modelcontextprotocol.io/docs/extensions/apps)
host (extension `io.modelcontextprotocol/ui`, specification 2026-01-26). A
server that supports it declares an HTML view as a `ui://` resource and points
a tool at it with `_meta.ui.resourceUri`; when the model calls that tool, the
view renders inline in the chat answer, next to the text reply.

iHub ships two example apps to try it with, both **disabled**:
**draw.io Diagrams** (`drawio-diagrams`) and **Excalidraw Sketches**
(`excalidraw-sketches`). They bind the installations `drawio` and
`excalidraw` (definitions `mcp/drawio` and `mcp/excalidraw`), which ship
**disabled** as well, so nothing contacts these public endpoints until an
admin opts in. To try one, enable the installation under **Admin →
Integrations**, then the app under **Admin → Apps**; while the
installation is disabled the app is not offered.

In `integrations.json` the installations look like this:

```jsonc
{
  "installed": [
    {
      "id": "drawio",
      "definition": "mcp/drawio",
      "enabled": false,
      "values": {},
      "auth": { "mode": "none" }
    },
    {
      "id": "excalidraw",
      "definition": "mcp/excalidraw",
      "enabled": false,
      "values": {},
      "auth": { "mode": "none" }
    }
  ]
}
```

An app binds them, all tools or some:

```jsonc
{
  "id": "whiteboard",
  "integrations": { "drawio": {}, "excalidraw": { "actions": ["create_view", "read_me"] } }
}
```

Both servers can also be self-hosted (`jgraph/drawio-mcp` on Docker Hub, or
`excalidraw/excalidraw-mcp` from source). For draw.io, enter the internal URL
in **Server URL** of the **draw.io** installation, with an optional bearer token;
see [Self-hosted draw.io diagrams](drawio-self-hosted.md). For Excalidraw,
install the generic **MCP server** definition with the internal URL. In both
cases list the hostname in `security.allowedHosts`.

#### Enabling and disabling

Per installation, under **Admin → Integrations → (the installation) → Edit**:
**Show the server's interactive views in the chat**. It starts with what the
definition says (`protocol.apps.enabled`, on unless the definition switches
it off) and is stored as the installation's `apps: { "enabled": false }` only
once you change it. The generic **MCP server** definition sets it in its own
field instead, `appsEnabled` (**Render MCP App views in the chat**, advanced,
on by default). The order is: the installation's switch, then the definition,
then the `appsEnabled` field, then on. When on, iHub advertises the
extension in `initialize`:

```json
{
  "capabilities": {
    "extensions": { "io.modelcontextprotocol/ui": { "mimeTypes": ["text/html;profile=mcp-app"] } }
  }
}
```

When off the extension is not advertised, no view renders, and a
well-behaved server returns text only (draw.io, for example, returns an
"open in draw.io" link instead; GitHub's server runs `issue_write` and
`create_pull_request` directly instead of showing its own form). Changing the toggle reconnects the server,
because capabilities are negotiated once per connection. **Test connection**
in the wizard marks each tool that renders a view.

#### Tool visibility

`_meta.ui.visibility` decides who may call a tool:

| Visibility                   | Offered to the model | Callable by the server's views |
| ---------------------------- | -------------------- | ------------------------------ |
| omitted / `["model", "app"]` | yes                  | yes                            |
| `["model"]`                  | yes                  | no                             |
| `["app"]`                    | **never**            | yes                            |

App-only tools (Excalidraw's `save_checkpoint`, for example) are hidden from
the model even when MCP Apps are disabled. The installation's actions
(`actions.enabled` / `actions.disabled`) restrict what the model is offered
and which model-visible tools a view may call; app-only
tools exist only to serve the server's own views and stay callable by them.
A view can never call a tool of a different server.

#### Sandbox

A view is untrusted HTML. It renders in a double iframe:

1. The chat embeds `GET /api/mcp-apps/sandbox` with
   `sandbox="allow-scripts allow-forms"` — deliberately **without**
   `allow-same-origin`, so the page runs in an opaque origin: it cannot read
   iHub's DOM, cookies or storage, and iHub's session is never exposed. The
   page refuses to run anywhere else, and `frame-ancestors 'self'` stops other
   sites from embedding it.
2. The sandbox page writes the view into an inner frame, which inherits the
   page's `Content-Security-Policy` header. The header is built server-side
   from the domains the resource declares in `_meta.ui.csp` (sanitized: no
   keywords, wildcards-only or directive breaks). Nothing else is reachable:
   no `'self'`, `connect-src 'none'` and `frame-src 'none'` unless declared,
   `object-src 'none'` always.
3. Permissions a resource requests (`camera`, `microphone`, `geolocation`,
   `clipboardWrite`) become the iframes' `allow` attribute.

The specification's reference layout puts the sandbox on a second origin with
`allow-same-origin`. A self-hosted iHub has one origin, so iHub gets the
separation from the opaque origin instead. The one visible difference: views
cannot use `localStorage`/`sessionStorage` (the reference apps handle that).
Views are not rendered where the API is served from a different origin than
the page (an API base override, such as the browser extension).

**Troubleshooting — a view stays blank or a map never appears.** The sandbox
blocks every origin the resource did not declare, so a view that loads an
external script (the Google Maps or ArcGIS JavaScript API, a CDN-hosted
library) renders empty unless its `ui://` resource lists those origins in
`_meta.ui.csp`: `resourceDomains` for scripts, styles, images and fonts,
`connectDomains` for `fetch`/XHR/WebSocket targets, `frameDomains` for nested
iframes (draw.io's `embed.diagrams.net`, for example). The browser console of
the chat page shows the blocked request as a Content-Security-Policy
violation naming the missing origin. This is the server author's declaration
to fix; iHub does not add origins on its own, and hosts that apply no CSP will
happily render a view whose declaration is incomplete.

#### What a view can do

| Method                                                           | iHub behaviour                                                                                                                                                                                |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ui/initialize`                                                  | Host info, capabilities and context: theme, style variables, locale, time zone, `inline`/`fullscreen` display modes, container size, the tool definition                                      |
| `ui/notifications/tool-input` / `tool-result` / `tool-cancelled` | The call's arguments, then its full `CallToolResult` (`structuredContent` and `_meta` included — the model only ever sees `content`), or a cancellation when the call failed without a result |
| `tools/call`                                                     | Proxied to the view's own server, subject to visibility                                                                                                                                       |
| `resources/read`                                                 | Proxied to the view's own server                                                                                                                                                              |
| `ui/open-link`                                                   | Opens `http(s)` links in a new tab (`noopener`)                                                                                                                                               |
| `ui/message`                                                     | Posts the text as the user's next chat message; refused while a turn is running                                                                                                               |
| `ui/download-file`                                                | Saves the file to the chat after the user confirms below the view (see [Saving files](#saving-files)); offered only in a stored chat of a signed-in user                                       |
| `ui/update-model-context`                                        | The latest update per view is added to the next turn's prompt as an `<mcp_app_context>` block (text and structured content; never stored or shown)                                            |
| `ui/request-display-mode`                                        | `inline` or `fullscreen` (a full-window overlay with a close button); `pip` is not offered                                                                                                    |
| `ui/notifications/size-changed`                                  | Inline views grow with their content, up to 720 px                                                                                                                                            |
| `ui/notifications/host-context-changed`                          | Sent on theme, language, width and display-mode changes                                                                                                                                       |
| `ui/resource-teardown`                                           | Sent when the view is removed                                                                                                                                                                 |

Requests are rate-limited per view, and the server logs every call a view
makes (`component: McpApps`).

**Views without the `ui/initialize` handshake.** The specification delivers
the tool input and result only after the view has sent `ui/initialize` and
`ui/notifications/initialized`. Views written against the older
[mcp-ui](https://mcpui.dev) protocol never do; they post a plain
`{ "type": "appReady" }` message and read their data from the tool result's
`_meta["mcpui.dev/ui-initial-render-data"]`. iHub accepts that message as the
view's "ready" signal when no `ui/initialize` has arrived, and then delivers
the same `tool-input` and `tool-result` notifications (the full result, `_meta`
included) exactly once. A view that started `ui/initialize` is not initialized
early by an `appReady` it also happens to send. Each use of this fallback is
logged on the server (`component: McpApps`, `handshake: legacy`, with the
server and tool), so admins can see which servers still depend on it.

**Views whose data is baked into the HTML.** Some servers declare
`_meta.ui.resourceUri` on the tool but put the call's data into the page
itself: the tool result carries an embedded resource item
(`{ "type": "resource", "resource": { "uri", "mimeType", "text" } }`) for the
same `ui://` URI whose HTML sets the data inline (the Langdock Cookbook
ServiceNow `render_ticket` injects `window.TICKET_DATA`). The static copy from
`resources/read` has no data and would render empty, so iHub renders the
embedded copy instead — only when its `uri` is exactly the tool's declared
`resourceUri`, its `mimeType` is `text/html` or `text/html;profile=mcp-app`,
it carries the HTML as `text` or base64 `blob`, and it is within the same 5 MB cap as
`resources/read` HTML (in practice the 1 MB view payload limit under
_Persistence_ applies first). Otherwise the `resources/read` copy is used. Nothing
else changes: the CSP, permissions, sandbox and bridge still come from the
declared resource as `resources/read` returns it (the embedded item's own
`_meta` is ignored). The embedded HTML travels in the tool result the view
already receives and is stored with it (see _Persistence_); when the result
only arrives after the view opened, the sandbox is reloaded once with the
embedded copy. An embedded page under a different URI than the declared one
is not rendered.

**Views of tools that declare none.** mcp-ui servers often declare no
`_meta.ui.resourceUri` at all and return the view only inside the tool
result: an embedded resource item with a `ui://` URI and `text/html` (or
`text/html;profile=mcp-app`) HTML. On a server with MCP Apps enabled, iHub
renders the first such item as the call's view (the SSE `tool/completed`
frame and the stored answer mark it `embedded: true`; there is no
`tool/started` announcement, since nothing says in advance that the tool has
one). Its rules:

- The view is the embedded page alone; there is no `resources/read` copy
  (`GET /api/mcp-apps/resource` answers 404 for such a tool).
- The page loads only from the origins its own `_meta.ui.csp` declares
  (sanitized as for a declared resource). It never gets device permissions
  (camera, microphone, geolocation, clipboard): only a declared resource can
  ask for those.
- The view may call the same server's app-callable tools and read its
  resources through the host endpoints, like any other view.
- `appsEnabled: false` on the installation turns these views off.
- A page larger than the 1 MB view payload (see _Persistence_) is not shown;
  the chat says the view was too large.

Other kinds of embedded UI (`text/uri-list`, remote-dom) are not rendered.

#### Saving files

A view cannot download anything from its sandbox, so it hands a file to the
host with `ui/download-file` (draw.io's **Export**: a `.drawio` file, PNG or
SVG). iHub keeps that file in the chat rather than putting it on the user's
disk:

1. The view's request lists the file as an embedded resource
   (`{ "type": "resource", "resource": { "uri": "file:///diagram.drawio", "mimeType", "text" | "blob" } }`).
   A `resource_link` (a URL the host would fetch) is refused, and so is a
   request of more than 5 files.
2. Below the view the chat asks: **The view wants to save a file to this
   chat** with the names and sizes, **Save to chat** or **Cancel**. Cancel
   returns `{ "isError": true }` to the view. Before saving starts, nothing is
   stored. When one file of several could not be saved, the card keeps the
   rest: Cancel then stops the remaining files, and the files already saved
   stay on the answer.
3. On **Save to chat** each file goes to `POST /api/chats/{chatId}/artifacts`
   and becomes an [artifact](artifacts.md) of the answer that rendered the
   view. The view gets `{}`, and the chat lists the saved files under the view.

The stored file is a file of the answer like any other: listed in the
workspace pane's **Files**, downloadable, in the chat's ZIP and shares,
available to **Use in app…**, and deleted with the answer. A file that an
active share hands out stays until the chat is deleted: deleting the answer
does not revoke the share (see
[What is shared](chat-sharing.md#what-is-shared--and-what-is-not)). Its artifact
records where it came from: `origin: { type: "mcp-app", integration, tool }`.

What a file is stored as follows the [artifact kinds](artifacts.md#kinds):

| File                                       | Stored as                                                   |
| ------------------------------------------ | ----------------------------------------------------------- |
| Text (`text`), such as `.drawio`, `.excalidraw`, `.csv` | `code`, typed by its extension; unknown extensions, `.svg` and `.html` as `text/plain` |
| PNG, JPEG, WebP, GIF and other pictures (`blob`; without `mimeType`, typed by the extension) | `image` |
| SVG (`blob`, `image/svg+xml`)              | `code`, as `text/plain`                                     |
| PDF, Word, PowerPoint, Excel (`blob`)      | `document`                                                  |
| ZIP (`blob`)                               | `archive`                                                   |
| Anything else                              | refused (`415`)                                             |

The server checks that the chat is the caller's, that the app offers the
tool, and that a stored answer of the chat rendered this view (its call id
and tool); otherwise nothing is stored. A view answer that is still being
written cannot save yet (`409`). `artifacts.maxBytes` caps each file
(`413`), and one answer keeps at most 20 files from views. With
`artifacts.enabled: false` the capability is not offered, and a request
saves nothing (`403`). It is not offered in shared chats, the Outlook add-in or to anonymous users.

`POST /api/chats/{chatId}/artifacts` takes
`{ "source": { "type": "mcp-app", "appId", "toolId", "callId" }, "content": <the embedded resource> }`
and returns `201` with the artifact's descriptor and its URL in `Location`.
Each save is logged (`component: McpApps`, ids and type only) and counted by
`ihub.upload.requests` with `upload.kind: mcp_app_view`.

#### Host endpoints

All but the sandbox page require the chat's authentication and name the app
and the tool whose call rendered the view. The caller must be able to open
the app, and the app must offer the tool.

- `GET /api/mcp-apps/sandbox?csp=…` — the sandbox page (static, no auth).
- `GET /api/mcp-apps/resource?appId=&toolId=` — the view's HTML and metadata.
  The server derives the `ui://` URI from the tool; the client never names it.
- `POST /api/mcp-apps/tools/call` — `{ appId, toolId, name, arguments }`.
- `POST /api/mcp-apps/resources/read` — `{ appId, toolId, uri }`.
- `POST /api/mcp-apps/handshake` — `{ appId, toolId, handshake: "legacy" }`;
  the chat reports a view that was initialized by the legacy `appReady`
  message, and the server logs it.

#### Persistence

The SSE stream carries the view on `tool/started` (`mcpApp: { serverId,
toolName, resourceUri }`) and its data on `tool/completed` (`mcpApp: { …,
callId, toolId, args, toolResult }`). The same descriptor is stored with the
assistant message (`mcpApps`), so a reopened chat redraws the view. Payloads
above 1 MB per view, or 2 MB per answer, are dropped with `payloadOmitted`;
the chat then says the view is too large to show again. Shared chats show
where a view was without running it.

#### Limitations

- Tool arguments are not streamed to the view while the model is still
  writing them (`ui/notifications/tool-input-partial` is not sent).
- Model-context updates reach the model with the next message only; image
  content in them is not forwarded.
- iHub does not call tools a view exposes to its host
  (`appCapabilities.tools`), and `resources/list` is not proxied.

### Admin operations

MCP servers use the integrations admin API (see
[Integrations → API](integrations.md#api)); the former `/api/admin/mcp/*`
routes are gone.

- The **Installed** list shows each MCP installation's connection health
  (connected / unreachable, tool count; for per-user servers the number of
  connected users). `GET /api/admin/integrations/installed` carries it.
- `POST /api/admin/integrations/installed` / `PUT …/installed/:id` /
  `DELETE …/installed/:id` — install, update, uninstall. Secrets entered in
  the wizard go to the credential store; uninstalling deletes the managed
  secret.
- `POST /api/admin/integrations/installed/:id/_test` (**Test** in the
  list) — drop the cached connection, reconnect, run `tools/list`, return the
  resulting status and tools. For a per-user server this runs on the acting
  admin's own connection (and refreshes the server's tool catalog); without
  one it answers `{ "status": "auth_required", "connectUrl": "…" }`.
  `POST /api/admin/integrations/catalog/:definitionId/_test` probes an
  unsaved draft from the wizard.
- `POST /api/admin/integrations/installed/:id/_enable` / `_disable`.
- `GET /api/admin/integrations/installed/:id/connections` /
  `DELETE …/connections/:userId` — users connected to a per-user server;
  disconnect one (revokes upstream when possible). The **Connected users**
  dialog of the list uses them.
- `POST /api/admin/integrations/installed/:id/registration/_reset` — forget
  iHub's OAuth client registration at the server's authorization server.
- `GET /api/admin/integrations/catalog` — every definition, the MCP ones
  included (see below), with its install state.

### MCP servers in the Catalog

**Admin → Integrations → Catalog** lists hosted MCP servers
that iHub can connect to with one shared credential, as definitions
`mcp/<id>`. Each has a fixed endpoint, so **Install** asks only for the
name, the credential and, where the vendor needs them, extra headers, and
shows where to create the key plus region-specific URLs and URL options.
**Test connection** lists the tools, the admin switches off the ones the
model should not get, and nothing is saved until **Install**.

Ten of them ship with iHub (`server/defaults/integration-definitions/mcp__<id>/`):
Context7, DeepWiki, Sentry, Render, Atlassian,
Coda, draw.io, Excalidraw, Sanity and Debitura. The other 29 are integration
items of the **iHub Official Marketplace** (`mcp__<id>` in
[intrafind/ihub-marketplace](https://github.com/intrafind/ihub-marketplace)),
so they are updated without an iHub release. The Catalog tab lists them next
to the shipped ones with the badge **Marketplace**; **Install** first installs
the definition from the registry (the marketplace's own install, with its
checks) and then opens the same setup dialog. This needs the Marketplace
feature on and outbound HTTPS to the registry; the tab fetches a registry that
was never refreshed once when it opens, and **Reload catalog** refreshes all of
them. Without the marketplace the tab says where the other servers went.

Upgrading moves existing installations along: migration V213 writes the
definition of every moved server an installation uses to
`contents/integration-definitions/mcp__<id>/` and records it as installed from
`ihub-official`, so the installation, its tool ids and its credential stay as
they were, and later versions arrive as marketplace updates. It also re-links
installations of the generic **MCP server** definition whose endpoint is one of the
moved servers — what V193 makes of a server from the 5.6.x catalog, or a server
added by hand — to the matching `mcp/<id>` definition, but only when the
connection stays exactly the same: endpoint and transport, headers (a fixed
header such as Close's `Close-Scope` must already be set), a sign-in mode and
credential scheme the definition offers, the default tool prefix, MCP App views
on and no reconnect setting. Id, label, credential, action policy and app
bindings are kept; an installation that does not qualify stays generic and the
migration log says why.

A server not in the catalog, or one
that only supports an interactive OAuth login for each user, is installed
from the generic **MCP server** definition (`com.intrafind/mcp-server`), with
the sign-in mode **Per-user OAuth** where needed (see
[Per-user sign-in](#per-user-sign-in-oauth-user)).

draw.io and Excalidraw are MCP App servers (see [MCP Apps](#mcp-apps--interactive-views)):
their tools return a view that renders in the chat. iHub already ships both
as disabled installations with the ids `drawio` and `excalidraw`, so on most
installations the catalog shows them as installed — enable them in the
**Installed** list instead.

| Server                        | Category                 | Endpoint                                          | Authentication                            | Source |
| ----------------------------- | ------------------------ | ------------------------------------------------- | ----------------------------------------- | ----------- |
| Microsoft Learn               | Documentation            | `https://learn.microsoft.com/api/mcp`             | none                                      | Marketplace |
| Context7                      | Documentation            | `https://mcp.context7.com/mcp`                    | none                                      | iHub |
| DeepWiki                      | Documentation            | `https://mcp.deepwiki.com/mcp`                    | none                                      | iHub |
| Astro Docs                    | Documentation            | `https://mcp.docs.astro.build/mcp`                | none                                      | Marketplace |
| GitHub                        | Development & operations | `https://api.githubcopilot.com/mcp/` (default)    | Per-user OAuth (GitHub OAuth app) or bearer token | Marketplace |
| Sentry                        | Development & operations | `https://mcp.sentry.dev/mcp`                      | `Authorization: Sentry-Bearer <key>`      | iHub |
| Postman                       | Development & operations | `https://mcp.postman.com/minimal`                 | Bearer token                              | Marketplace |
| Cloudflare                    | Development & operations | `https://mcp.cloudflare.com/mcp`                  | Bearer token                              | Marketplace |
| Supabase                      | Development & operations | `https://mcp.supabase.com/mcp`                    | Bearer token                              | Marketplace |
| Neon                          | Development & operations | `https://mcp.neon.tech/mcp`                       | Bearer token                              | Marketplace |
| Render                        | Development & operations | `https://mcp.render.com/mcp`                      | Bearer token                              | iHub |
| Buildkite                     | Development & operations | `https://mcp.buildkite.com/direct`                | Bearer token                              | Marketplace |
| Honeycomb                     | Development & operations | `https://mcp.honeycomb.io/mcp`                    | Bearer token                              | Marketplace |
| PagerDuty                     | Development & operations | `https://mcp.pagerduty.com/mcp`                   | `Authorization: Token token=<key>`        | Marketplace |
| Braintrust                    | Development & operations | `https://api.braintrust.dev/mcp`                  | Bearer token                              | Marketplace |
| Atlassian (Jira & Confluence) | Productivity             | `https://mcp.atlassian.com/v2/mcp`                | Basic (email + API token)                 | iHub |
| Linear                        | Productivity             | `https://mcp.linear.app/mcp`                      | Bearer token                              | Marketplace |
| monday.com                    | Productivity             | `https://mcp.monday.com/mcp`                      | Bearer token                              | Marketplace |
| Coda                          | Productivity             | `https://coda.io/apis/mcp`                        | Bearer token                              | iHub |
| draw.io                       | Design & diagrams        | `https://mcp.draw.io/mcp` (changeable)            | none, or Bearer token                     | iHub |
| Excalidraw                    | Design & diagrams        | `https://mcp.excalidraw.com/mcp`                  | none                                      | iHub |
| Sanity                        | Content & media          | `https://mcp.sanity.io`                           | Bearer token                              | iHub |
| Cloudinary                    | Content & media          | `https://asset-management.mcp.cloudinary.com/mcp` | `cloudinary-url: <key>`                   | Marketplace |
| Wix                           | Content & media          | `https://mcp.wix.com/mcp`                         | `Authorization: <key>` + `wix-account-id` | Marketplace |
| Zapier                        | Automation & web         | `https://mcp.zapier.com/api/v1/connect`           | Bearer token                              | Marketplace |
| Apify                         | Automation & web         | `https://mcp.apify.com`                           | Bearer token                              | Marketplace |
| Browser Use                   | Automation & web         | `https://api.browser-use.com/v3/mcp`              | `X-Browser-Use-API-Key: <key>`            | Marketplace |
| superglue                     | Automation & web         | `https://api.superglue.cloud/mcp`                 | Bearer token                              | Marketplace |
| Close                         | Sales & support          | `https://mcp.close.com/mcp`                       | `Close-API-Key: <key>` + `Close-Scope`    | Marketplace |
| Intercom                      | Sales & support          | `https://mcp.intercom.com/mcp`                    | Bearer token                              | Marketplace |
| Fireflies.ai                  | Sales & support          | `https://api.fireflies.ai/mcp`                    | Bearer token                              | Marketplace |
| Modjo                         | Sales & support          | `https://api.mcp.modjo.ai/v1/mcp`                 | Bearer token                              | Marketplace |
| PostHog                       | Analytics                | `https://mcp.posthog.com/mcp`                     | Bearer token                              | Marketplace |
| Hugging Face                  | Data & research          | `https://huggingface.co/mcp`                      | none                                      | Marketplace |
| Google Maps                   | Data & research          | `https://mapstools.googleapis.com/mcp`            | `X-Goog-Api-Key: <key>`                   | Marketplace |
| Statista                      | Data & research          | `https://api.statista.ai/v1/mcp`                  | `x-api-key: <key>`                        | Marketplace |
| PRIMAMCP                      | Data & research          | `https://mcp.planitprima.com/mcp`                 | Bearer token                              | Marketplace |
| Stripe                        | Finance & payments       | `https://mcp.stripe.com`                          | Bearer token                              | Marketplace |
| Debitura                      | Finance & payments       | `https://mcp.debitura.com/mcp`                    | Bearer token                              | iHub |

Endpoints and credential requirements are the vendors' and change over
time. **Test connection** in the install wizard shows at once whether a
key is accepted.

## Inbound — exposing iHub as an MCP server

Microsoft 365 Copilot can use the gateway as an agent action: see [Microsoft 365 Copilot Agent](microsoft-365-copilot-agent.md), which sets up the gateway, the OAuth client and the agent package in one place.

### Enabling the gateway

The gateway needs **two** things switched on (both on Admin → MCP gateway):

1. `platform.mcpServer.enabled: true` — mounts the `/mcp` endpoints.
2. `platform.oauth.enabled.authz: true` — the OAuth authorization server.
   The gateway accepts **only** OAuth bearer tokens, so without this no
   client can ever authenticate. The admin page's _OAuth authorization
   server_ toggle sets this together with `oauth.enabled.clients`,
   `oauth.authorizationCodeEnabled` and `oauth.refreshTokenEnabled`.

Optionally enable `platform.oauth.dcr.enabled: true` (_Dynamic client
registration_ toggle) so MCP clients such as Claude can register their
OAuth client automatically instead of an admin creating one by hand.

> [!IMPORTANT]
> **Restart required:** OAuth configuration is read at startup (see
> [OAuth Authorization Code](oauth-authorization-code.md#1-enable-oauth-in-platform-configuration)).
> After enabling the OAuth authorization server for the first time,
> restart the server. The consent screen keeps no server-side session: its
> state travels in a signed ticket, so it works on any worker or instance.

With the gateway enabled the endpoints go live at:

```
POST   /mcp           # Streamable HTTP (canonical)
GET    /mcp           # Streamable HTTP SSE upgrade
DELETE /mcp           # Session termination
GET    /mcp/.well-known   # Public unauthenticated discovery
```

While disabled, `/mcp` is hard-404 — no probing leaks gateway existence.

#### Protocol revisions

The endpoint serves both protocol eras on the same URL:

- **2026-07-28** (stateless). A request that carries the per-request `_meta`
  envelope of this revision is served by a short-lived server built for that
  one request; there is no session and no `Mcp-Session-Id`, so any worker and
  any replica can answer it. Clients discover the gateway with `server/discover`.
- **2025-era** (2024-11-05 … 2025-11-25). Everything else opens a session with
  `initialize`, as described under [Session model](#session-model).

The extensions below — [Skills](#skills-over-mcp), [Tasks](#long-runs-as-tasks)
and [approval through the client](#approval-through-the-client-elicitation) —
work for the clients that declare them; a client that does not gets the
behaviour it had before.

### Authentication — OAuth-gated, never anonymous

Every request to `/mcp*` carries an OAuth Bearer token. There is no
anonymous fallback even when `anonymousAuth.enabled` is true elsewhere
on the platform. The middleware accepts only OAuth tokens — local /
LDAP / OIDC / NTLM JWTs are rejected.

Two grant flows produce valid tokens:

1. **Authorization Code + PKCE** (human users via MCP-aware clients).
   The user signs into iHub via whichever identity mode is configured,
   reviews the requested MCP scopes, consents, and the client receives an
   access token bound to that user. Subsequent MCP calls run as that
   user with full group permissions.

2. **Client Credentials** (server-to-server, future Agent-to-Agent).
   The operator registers an OAuth client at `/admin/oauth/clients` with
   `grant_types: ["client_credentials"]`, calls `POST /oauth/token` with
   those credentials, and receives a token for a service-account
   principal.

Both flows use the **same** authorization server and the **same**
permission machinery (`enhanceUserWithPermissions`).

#### How an MCP client bootstraps auth (discovery chain)

MCP clients discover everything from a single unauthenticated probe:

1. `POST /mcp` without a token → `401` with
   `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`.
2. The client fetches that **protected resource metadata** (RFC 9728) —
   it names the authorization server and the supported `mcp:*` scopes.
3. The client fetches `/.well-known/oauth-authorization-server`
   (RFC 8414; same document as `/.well-known/openid-configuration`) —
   it lists the authorize/token endpoints, PKCE support, and (when DCR
   is enabled) the `registration_endpoint`.
4. With DCR enabled the client `POST`s `/api/oauth/register` (RFC 7591)
   and receives a `client_id` — no manual client setup.
5. Authorization Code + PKCE runs as usual: the user signs in, consents
   to the `mcp:*` scopes, and the client exchanges the code for tokens.

#### Client ID Metadata Documents (CIMD)

A CIMD client's `client_id` **is an HTTPS URL** pointing at a JSON
document the client publishes. iHub fetches it, checks that the
document's own `client_id` equals the URL, and takes `client_name`,
`redirect_uris`, `grant_types` and `token_endpoint_auth_method` from it.
**Nothing is stored** — the URL is the identity, and it is the same for
every user.

This is what stops Claude registering a client per connection. Claude
picks its identity in a fixed order: pre-registered credentials → CIMD,
but _only_ when the authorization-server metadata advertises both
`client_id_metadata_document_supported: true` and `none` in
`token_endpoint_auth_methods_supported` → dynamic registration. The MCP
specification (2025-11-25) makes CIMD a SHOULD and DCR a
backwards-compatibility MAY.

Claude Code's document, as a shape reference:

```json
{
  "client_id": "https://claude.ai/oauth/claude-code-client-metadata",
  "client_name": "Claude Code",
  "client_uri": "https://claude.ai",
  "redirect_uris": ["http://localhost/callback", "http://127.0.0.1/callback"],
  "grant_types": ["authorization_code", "refresh_token"],
  "response_types": ["code"],
  "token_endpoint_auth_method": "none"
}
```

Turn it on under **Admin → MCP gateway → Client identification**, or in
`platform.oauth.cimd`:

| Field                                              | Default                               | Purpose                                                                                                |
| -------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `enabled`                                          | `false`                               | Advertise and accept URL client IDs                                                                    |
| `allowedClientHosts`                               | `["claude.ai"]`                       | Trust policy; `*.example.com` for subdomains, `*` for any HTTPS client (not recommended)               |
| `blockedClientHosts`                               | `[]`                                  | Hosts refused even while allowed above, checked before any network call                                |
| `approvalMode`                                     | `"approval"`                          | `approval` — each client waits for an administrator; `auto` — the host allowlist is the whole decision |
| `allowedGroups`                                    | `[]`                                  | Who may connect such a client (empty = everyone)                                                       |
| `allowedScopes`                                    | `[]`                                  | Grantable scopes (empty = the DCR default list)                                                        |
| `allowedApps` / `allowedModels` / `allowedPrompts` | `[]`                                  | Optional narrowing on top of the user's own permissions                                                |
| `tokenExpirationMinutes`                           | `oauth.defaultTokenExpirationMinutes` | Access-token lifetime for CIMD clients                                                                 |
| `cacheMaxSeconds`                                  | `86400`                               | Upper bound for document caching                                                                       |
| `fetchTimeoutMs`                                   | `5000`                                | Metadata fetch timeout                                                                                 |

Guarantees worth knowing:

- **CIMD clients are never trusted.** `consentRequired` is always true and
  `trusted` can never be set, so every user signs in and consents.
  `mcpServer.requireConsent` behaves exactly as before.
- **The host allowlist is checked before any network call**, so an
  unlisted `client_id` never causes an outbound request. The fetch itself
  is SSRF-guarded (DNS-pinned, private targets refused), follows no
  redirects, times out, caps the body at 8 KB, and requires JSON.
  Documents are cached per worker with a TTL clamped to
  `[300 s, cacheMaxSeconds]` and served stale for up to 24 h if a refresh
  fails; failures are never cached.
- **Disabling CIMD, or removing a host, is an immediate kill switch.**
  The gateway rebuilds the client from policy on every request, so tokens
  already issued to that client stop working at once — the same as
  suspending a stored client.
- **Loopback redirect URIs match port-agnostically** (RFC 8252 §7.3):
  `http://localhost/callback` in the document accepts
  `http://localhost:53421/callback` at authorize time, since a native app
  cannot reserve a port in advance. Same scheme, same loopback host, same
  path — nothing else is relaxed, and `localhost` and `127.0.0.1` are not
  interchangeable. The consent screen warns when _every_ registered
  redirect URI is loopback.
- **Token exchange and refresh never depend on a live fetch.** The
  authorization code already binds `client_id`, `redirect_uri` and the
  PKCE verifier, so an outage at the client's host cannot strand a user
  mid-flow. Only the authorization request itself aborts when the
  document cannot be resolved.

##### Governing individual clients

One host publishes several different clients. Claude web, Claude Desktop,
Claude Code and Cowork all live under `claude.ai` with _different_
`client_id` URLs, so a host is the wrong unit for "only this group may
use Claude Code". Governance therefore works per `client_id`.

The split that makes this work: **identity from the document, policy from
the record.** `client_name`, `redirect_uris`, `grant_types` and
`token_endpoint_auth_method` are still read from the document on every
authorization and never stored — the "nothing stored" property of CIMD is
about identity and is untouched. What _is_ stored, in the existing
`contents/config/oauth-clients.json` and keyed by the exact document URL,
is the set of administrator decisions: whether the client is approved,
whether it is blocked, and the resource policy that applies to it. Such a
record carries `metadata.cimd: true` and never a secret, and
`consentRequired: true` / `trusted: false` are locked on it — approving a
client is **not** trusting it, and every user still signs in and consents.

Effective policy is layered **field by field**:

```
effective(field) = record[field]  when the record sets it
                 = platform.oauth.cimd[field]  otherwise
```

So narrowing one client's `allowedGroups` keeps the global `allowedApps`
list on that client, and leaves every other client on the same host alone.

Whether a client may connect at all is computed on **every request** from
five independently revocable conditions:

```
active = cimd.enabled
      && !hostBlocked(blockedClientHosts)
      && hostAllowed(allowedClientHosts)
      && record.active !== false
      && approvalSatisfied(record, approvalMode)
```

Under **Admin → OAuth → Clients**, metadata-document clients are real
rows — the _Client metadata_ kind badge, `Identified as: <displayName> · <host>`,
document URL, connection count, first seen, last used — with these actions:

| Action                     | Effect                                                                                                                                                        |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Approve**                | `approvalState: 'approved'`, `active: true`. The next authorization goes through; consent is still required.                                                  |
| **Block** / **Unblock**    | `active: false` / `true`. Blocking **also revokes every connection the client has**, because a block that leaves live refresh tokens behind is not a block.   |
| **Revoke all connections** | Deletes every consent entry and every refresh token for the client, across all users, in one action. Users can reconnect unless the client is blocked.        |
| **Edit policy**            | Per-client `allowedGroups`, `allowedApps`, `allowedModels`, `allowedPrompts`, grantable `scopes` and `tokenExpirationMinutes`. Identity fields are read-only. |

**The approval gate.** With the shipped default (`approvalMode:
"approval"`), passing the host allowlist makes a client _eligible_, not
allowed. The first authorization by a `client_id` with no record is
refused with a page naming the client and telling the user to ask an
administrator, and the client appears at the top of the Clients page as
**Waiting for approval**. `approvalMode: "auto"` restores the previous
behaviour, where the host allowlist is the whole decision; the first
successful authorization then still writes a record (`approvalState:
'auto'`), so the client is a real, editable row rather than a synthetic
one.

Upgrading disconnects nobody: migration `V113` reads the consent store and
approves exactly the metadata-document clients that already have a
connection, stamping `approvedBy: 'migration'`. Clients nobody has
connected through are deliberately not created — those are the ones that
should have to be approved.

##### When a policy change takes effect

These conditions are enforced on the MCP gateway, on the authorization and
token endpoints, and on the REST API (`/api/*`) — a delegated token issued to a
metadata-document client is resolved through the same policy everywhere, so
there is no surface on which a blocked or unapproved client keeps working.

| Change                                                                                | Takes effect                                                              |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Client blocked or deleted, CIMD disabled, host removed or blocked, approval withdrawn | Next `/mcp` or `/api/*` request — at most one access-token lifetime       |
| `allowedGroups`, `allowedApps`, `allowedModels`, `allowedPrompts` narrowed            | Next `/mcp` or `/api/*` request — at most one access-token lifetime       |
| Grantable `scopes` narrowed                                                           | Next token refresh; the dropped scopes are not re-issued                  |
| An administrator revokes a connection                                                 | Next refresh; an access token already issued lives out its lifetime       |
| A **local** user leaves a group                                                       | Next refresh — the group snapshot is re-read from the user store          |
| An **OIDC / proxy** user leaves a group                                               | Next interactive sign-in, or when an administrator revokes the connection |

That last row is inherent rather than an oversight: iHub does not hold the
identity provider's group graph and cannot poll it. The mitigations are an
administrator revoke and `oauth.refreshTokenExpirationDays` (default 30),
which bounds how long a stale snapshot can survive.

##### Audit

Governance actions are audited under the `oauthCimdClient` and
`oauthConnection` resources: a client discovered or refused while pending,
approved, blocked, unblocked, its policy updated, and connections revoked
in bulk (with the client and the count).

#### Dynamic Client Registration (RFC 7591)

`POST /api/oauth/register` is available when
`platform.oauth.dcr.enabled: true`. It is unauthenticated (that is how
the MCP client ecosystem uses DCR), so the policy is deliberately narrow:

- Only `authorization_code` (+ `refresh_token`) grants can be registered —
  `client_credentials` service accounts still require an admin.
- Redirect URIs must be `https`, loopback `http`, or a private-use native
  app scheme; dangerous schemes are rejected.
- Grantable scopes are limited to identity scopes + `mcp:*`
  (override with `platform.oauth.dcr.allowedScopes`).
- Registered clients are never trusted and always require user consent.
- `platform.oauth.dcr.maxClients` (default 100) caps auto-registered
  clients; the shared `/api/oauth` rate limiter applies.
- Clients registering `token_endpoint_auth_method: "none"` become public
  PKCE clients; `client_secret_post/basic` yields a confidential client
  whose secret is returned once in the registration response.

Auto-registered clients appear in **Admin → OAuth clients** like any
other client and can be narrowed (`allowedApps`, `allowedGroups`, …),
suspended, or deleted there. They carry the _Dynamic_ kind badge, and the
list hides them behind the kind filter by default so hand-made service
accounts stay readable.

The kind badge says how a client was provisioned, not what the users who
connect through it may do: **Static** (configured by an administrator),
**Personal** (created by a user for their own use), **Dynamic** (registered
through DCR) or **Client metadata** (identified by a client metadata
document). The kind filter offers each of them, plus _Without dynamic_.

If DCR stays disabled, create the client manually at
`/admin/oauth/clients` and configure its id/secret in the MCP client.

##### Administrator approval

Anyone who can reach the server can register a client. If you want to
decide which clients may be used, require approval: **Admin → MCP gateway →
Client identification → New registered clients** (`oauth.dcr.approvalMode`).

| Setting                    | Default         | Meaning                                                                                                                 |
| -------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `approvalMode`             | `"auto"`        | `auto` — a new client can be used at once; `approval` — a new client waits until an administrator approves it          |
| `autoApproveRedirectHosts` | `["claude.ai"]` | Only with `approval`: a client is approved automatically when every redirect URI is an `https` URI on one of these hosts |

With `approval`, registration still returns `201` and a `client_id`, because
the client needs it to start sign-in. The client is stored inactive and
listed on **Admin → OAuth → Clients** as **Waiting for approval**, also with
the default _Without dynamic_ filter. A user who tries to connect it sees a
page that asks them to contact an administrator. No token is issued until you
select **Approve**. To refuse a client, delete it.

The host patterns are matched against the redirect URIs, never against the
client name, because a caller can send any name. Only the real Claude
receives a code sent to `https://claude.ai/...`. `*.example.com` matches
subdomains; a bare `*` is ignored. A client with a loopback
(`localhost`, `127.0.0.1`, `[::1]`, also over https) or app-scheme
(`cursor://...`) redirect URI always waits, even if you list the host, because
any program on a user's computer can claim those addresses.

Clients registered before you switch approval on keep working. Changing the
policy does not change a client that is already waiting: users still see the
approval page for it. A waiting public client, such as Claude, is approved
automatically the next time it registers if the policy no longer asks for
approval, for example after you add its host to the list. Users trigger that
by adding the connector again. A waiting client with a client secret is not
matched again on registration; approve it on **Admin → OAuth → Clients**.

##### De-duplication

Claude — like most MCP clients — registers on **every fresh connection**
rather than once per deployment. Without de-duplication each user adds
another indistinguishable record and `maxClients` (default 100) becomes a
cap on _users_: the 101st person to connect is told
`Dynamic client registration limit reached`.

A registration with `token_endpoint_auth_method: "none"` is therefore
fingerprinted over its `redirect_uris`, `client_name`, `software_id`,
`grant_types` and `scope`. If a dynamic client with the same fingerprint
exists, whether active, waiting or suspended, the endpoint answers `201` with that client's
`client_id` and its original `client_id_issued_at`, and only bumps
`metadata.registrationCount` / `metadata.lastRegisteredAt`. The
`client_id` of a public client is not a credential — it is useless to
anyone who does not also control the registered redirect URI and complete
PKCE — which is what makes sharing it between registrations of the same
software safe.

A suspended client therefore stays suspended: the same software gets its
suspended `client_id` back, and a user who tries to connect it sees a page
that says the client is blocked. Software that registers with different
metadata is a new client; to hold back unknown clients, require
[administrator approval](#administrator-approval).

Confidential registrations mint a secret and are never merged; each gets
its own record. `maxClients` now counts distinct records, and a repeat
registration still succeeds once the cap is reached.

One caveat: Claude Code under DCR registers its ephemeral loopback port
(`http://localhost:3118/callback`) literally, so every session is a
distinct fingerprint. Only CIMD, whose document declares
`http://localhost/callback` and is matched port-agnostically, fixes that.

##### Attribution and clean-up of dynamic clients

Registration is unauthenticated, so a dynamic record has no owner. The
first user who completes the consent screen is stamped onto it
(`metadata.firstUserId` / `firstUserName` / `firstConsentAt`) purely so
the admin list can be read; a second user of the same registration does
not overwrite it. For "who is connected to what", use
**Admin → OAuth → Connections**, which is keyed on the grant rather than
on the client.

Nothing is pruned automatically — deleting a client invalidates its
users' consent memory and refresh tokens. **Admin → OAuth → Clients**
offers _Remove unused dynamic clients_, which deletes dynamic records
whose `lastUsed` (or, when never used, `createdAt`) is older than the
number of days you enter.

### Scopes

| Scope                | Grants                              |
| -------------------- | ----------------------------------- |
| `mcp:tools:read`     | `tools/list`                        |
| `mcp:tools:call`     | `tools/call` for iHub-native tools  |
| `mcp:apps:invoke`    | Invoke iHub apps as MCP tools       |
| `mcp:workflows:run`  | Run iHub workflows as MCP tools     |
| `mcp:resources:read` | `resources/list` + `resources/read` |

Scopes are advertised in `/.well-known/openid-configuration` only when
the gateway is enabled. Per-OAuth-client allowlists narrow further: a
client can have the scope but still be restricted to a subset of apps /
models / workflows via the existing OAuth client `allowedApps` / etc.

### Resource exposure flags

`platform.mcpServer.expose`:

```jsonc
{
  "tools": true, // iHub-native tools
  "apps": true, // apps as MCP tools (input schema from app.variables)
  "workflows": true, // workflows as MCP tools (input schema from start node)
  "resources": false // sources/skills as MCP resources (opt-in)
}
```

A `false` flag blocks the corresponding adapter entirely, even for
callers with the matching scope.

### How iHub resources map to MCP

- **iHub tool** → MCP tool with `id` unchanged, `inputSchema` = the
  tool's existing JSON schema parameters.
- **iHub app** → MCP tool with id `app__<appId>` and `inputSchema`
  derived from the app's `variables` array. App invocation runs
  headlessly on the run service (`server/services/run/RunService.js`,
  called by `server/services/mcp/appInvoker.js`), as the caller:
  `RequestBuilder` prepares the request exactly as for the web UI (prompt
  templating, system prompt, variables, model selection), the turn runs on
  the shared [agent loop](agent-loop.md) with every model call through
  `LLMClient` (API-key resolution, throttling, retries), and the assistant
  text is returned as a text content block, followed by a `resource` block
  for each generated file and an `image` block for each generated picture
  (see [Files](#files-through-mcp)). Tools configured on the app execute
  server-side. Nobody can answer over `tools/call`: a tool call that needs
  a person's approval is refused with `APPROVAL_REQUIRED_NO_USER` and never
  waits as a pending approval, and interactive tools (`ask_user`) are
  refused with a `NO_USER_AVAILABLE` result. A caller without resolved
  permissions, or one whose groups do not grant the app, never gets the
  app: the gateway lists only the apps the caller's permissions grant when
  it builds the caller's server (once per session, or per request for a
  stateless client), and a call to an unlisted app's name is answered with
  the protocol's tool-not-found error and leaves no audit entry. A listed
  app that the caller may no longer open at call time is refused before
  the model is called, and that refusal is written to the audit log
  (action `execute`, resource `app`, result `failure`). When the client
  cancels a
  `tools/call` that waits for its answer, the app's run is aborted; a call
  answered with a task handle is cancelled with `tasks/cancel` (see
  [Long runs as tasks](#long-runs-as-tasks)).
- **iHub workflow** → MCP tool with id `workflow__<workflowId>` and
  `inputSchema` derived from the start node's `inputVariables`. Dispatch
  goes through the existing `runTool('workflow_<id>', args)` path.
- **iHub admin projects** → MCP resources at `ihub://project/<projectId>`.
  `resources/list` enumerates every enabled admin project that an app
  the caller can access links (and that has projects switched on), and
  only while the `projects` feature is on; `resources/read` returns the
  text of the project's documents as Markdown, one `# <name>` section per
  document, with documents that cannot be read marked as unavailable. A
  project is read whole. These replace the former
  `ihub://source/<sourceId>` resources; see [Projects](projects.md).
- **iHub skills** → MCP resources at `ihub://skill/<skillName>`.
  Returns the skill's `SKILL.md` body. The files a skill bundles are
  enumerated as resources of their own at
  `ihub://skill/<skillName>/<relative/path>` — for example
  `ihub://skill/ifinder-search/references/query-cookbook.md` — so a
  "see references/…" link in a SKILL.md is followable. A read resolves
  only paths the skill loader itself enumerated, which is what keeps a
  `../` out of the filesystem. The internal `activate_skill` and
  `read_skill_resource` tools stay out of the gateway: they wrap
  filesystem access, and these resources replace them for external
  callers.

### Skills over MCP

The skills a caller may use are also served over the MCP Skills extension
(`io.modelcontextprotocol/skills`), next to the `ihub://skill/...` resources and
under the same switch (`expose.resources`, scope `mcp:resources:read`) and the
same grant (`permissions.skills`). A client that loads skills (Claude Code, for
one) lists them with `skills/list` and reads each file with `resources/read` at
`skill://<skill>/<path>`:

```
skill://ifinder-search/SKILL.md
skill://ifinder-search/references/query-cookbook.md
```

Each entry carries the skill's frontmatter and the manifest of its files with
their SHA-256 digests and sizes, so a client can show the skill and ask its
user to approve it before reading anything, and checks every file it reads
against the manifest. `SKILL.md` keeps its frontmatter byte for byte; its body
is what the skill loader resolves. Only the text files a skill bundles
(`references/`, `scripts/`, `assets/`) are served; binary files are left out of
the manifest. A skill whose `SKILL.md` has no frontmatter is not served.

### Long runs as tasks

An app or workflow run takes as long as its model calls, often longer than an
MCP client keeps a request open. A client that declares the MCP Tasks extension
(`io.modelcontextprotocol/tasks`, 2026-07-28) gets a task handle for an
`app__*` or `workflow__*` call instead of waiting:

```json
{ "resultType": "task", "taskId": "3f97e4cc-…", "status": "working",
  "ttlMs": 90000000, "pollIntervalMs": 5000 }
```

It polls `tasks/get` until the task is `completed` (with the tool result),
`failed` (with the error) or `cancelled`, and stops it with `tasks/cancel`. A
task is visible to the caller who started it only, on every worker and replica
(tasks are documents in the `mcp-tasks` storage namespace), and is kept for
25 hours from its start. Cancelling stops an app run; a workflow run goes on
to its end, but its result is dropped. The actions of installed integrations
answer directly, as before.

### Approval through the client (elicitation)

A tool whose approval policy needs a person ([Tool Approval](tool-approval.md):
`always`, or `writes` for a write action) is asked about through the caller's
MCP client. The first call answers with a question (MCP elicitation, form mode):
the tool, its integration and its arguments, and an **Approve** checkbox. The
client shows it to its user and repeats the call with the answer; the tool runs
only when the user approved. A declined or unchecked answer ends the call with
`USER_REJECTED`.

The question carries a signed state (HMAC under a key derived from the
installation's encryption key, valid for 15 minutes) naming the caller, the
tool and a digest of the arguments. Only an answer that comes back with that
state counts, so a client cannot approve a call by sending an answer nobody was
asked for, nor reuse an approval for other arguments.

What the person sees is up to the client, and a client can be set up to answer
questions on its own (Claude Code's `Elicitation` hook, for one). To keep
gateway callers from running an action at all, switch the action off on the
installation or take the integration out of their groups' grants
(`permissions.integrations`); the approval mode decides only whether a person
is asked.

A client that declares no form elicitation — and a 2025-era client in
[stateless mode](#stateless-mode-load-balanced-deployments) or on a session held
by another worker, where the gateway cannot send it a question — gets the call
refused with `APPROVAL_REQUIRED_NO_USER`, as before.

### Tool annotations

The actions of installed integrations carry MCP tool annotations from the side
effect iHub resolves for them: `readOnlyHint: true` for a read, and
`readOnlyHint: false` with `destructiveHint` for a write or destructive action.
Clients use them as hints, for example to run read-only calls in parallel or to
repeat one after a dropped connection.

### Files through MCP

Files travel both ways; the full behaviour is described in [Chat and Scheduled-Task Files](chat-files.md#inference-api-mcp-and-a2a).

- **Inbound.** `app__*` and `workflow__*` tools take an optional `files` array (`name`, `mimeType`, and
  `data` as base64 or `text`). The files are taken into the invocation's chat like uploads.
- **Outbound.** `app__*` tools return the files and pictures the app generated as MCP `resource`
  (with a base64 `blob`) and `image` blocks. `workflow__*` tools return the workflow's answer
  only: a workflow run has no output path for generated files, so none are returned.
- **Outbound connections (iHub as MCP client).** Binary `resource` and `image` blocks that a
  connected MCP server returns are stored in the chat and appear in the Files drawer. The model sees a
  descriptor (`fileId`, name, type, size) instead of the base64 data, and a later tool call can use the
  file by its id. Large tool results are lifted the same way before they are spilled to the
  tool-result store.

### Provenance

An app or workflow `tools/call` result that has text carries `_meta.provenance`, the machine-readable
provenance object of the answer (see [Provenance Records](provenance.md)). Workflows use
`model.id: "workflow:<id>"`. `_meta` keys with the `modelcontextprotocol.io/` prefix are reserved by MCP, so the
plain `provenance` key is valid today; a prefixed alias would be an additive change if MCP ever claims it.
Error results carry none.

### Who sees which tool

Scopes decide what a token may _do_; group permissions decide what it may
_see_. Both have to line up, and the tool list is default-deny.

**The integrations are the tools.** The gateway lists the actions of every
enabled installed integration the caller's groups grant
(`permissions.integrations`: `*`, an installation id, a definition id or a
`type:<type>` key), under the tool ids they have in a chat (`iFinder_search`,
`jira_getTicket`, `<installation>__<action>`). When the tool is called, the
tool runner checks the call again before it runs: the tool is one this gateway
session offered the caller, the installation still exists and is enabled, the
user's groups grant it as the session saw them, and a people directory is one
the caller may use. A gateway session builds its tool list and permissions once,
so a grant that is withdrawn keeps working until that session ends. Disabling or
removing an installation takes effect on the next call. A refused call answers
`access_denied: tool not permitted for this caller` and is written to the audit
log (action `execute`, resource `tool`, result `failure`, source `mcp`). When
the client cancels a `tools/call` of an integration tool, the integration does
not receive the abort signal: an HTTP integration or a native connector
(iFinder, Jira, …) runs on until it finishes or a timeout of its own ends it (an
HTTP integration's `timeoutMs`, 30 seconds by default; a native connector's,
where it has one). The MCP and A2A integrations, which do receive the signal,
are not offered here: they are reached through an app's run, and cancelling the
app's `tools/call` aborts that run.
A tool whose approval policy needs a person (`always`, or `writes` for a write
action) is asked about through the client (see
[Approval through the client](#approval-through-the-client-elicitation)), and
refused when the client cannot ask anyone.
There is no separate tool grant and no carrier app.

Left out, as before:

- the actions of an outbound **MCP server** and the skills of a remote **A2A
  agent** — iHub is their client, not a proxy that hands their credentials to
  inbound callers;
- iHub's own chat tools (**iHub** installation: `ask_user`, the scheduled-task
  tools) — they work through the chat loop, which a gateway call does not have;
- the **LDAP browser** — it returns raw directory entries and stays in iHub's
  own chat, where its calls are audited per admin;
- the project knowledge tools (projects are resources of their own), skill
  tools, and the platform tools of workflows and agents (`write_artifact`,
  `evidence_*`, …) — they are not integrations.

Grant deliberately. The shipped groups hold `integrations: ["*"]`, so after
the upgrade a user-delegated token reaches every integration its user may use
(before, a tool grant was opt-in); narrow the lists in `groups.json` if the
gateway should offer less. A machine client (client credentials, static key)
holds no group grant: it reaches an integration only through the binding of an
app in its `allowedApps`. An MCP client calling iFinder, Jira or Entra runs **as
the user**, with no app prompt or system prompt mediating the call. The
gateway's `expose.tools` switch (Admin → MCP gateway) turns the tool list off
as a whole.

### Session model

This section describes 2025-era clients; a 2026-07-28 client never opens a
session (see [Protocol revisions](#protocol-revisions)).

By default the gateway is stateful: an `initialize` request receives a
session id, echoed by the client on subsequent requests as
`Mcp-Session-Id`. A session is bound to the authenticating user;
subsequent requests on the same session with a token belonging to a
_different_ user are rejected with 403 to prevent resource leakage
between concurrent OAuth clients.

`DELETE /mcp` (with `Mcp-Session-Id` header) tears down a session
cleanly — only the user who opened the session may terminate it. SSE
keepalive + reconnect is handled by the SDK. Sessions the client
abandons without a `DELETE` are swept after an hour of inactivity.

Requests the gateway cannot map to a live session get the status the MCP
spec prescribes, so clients can recover on their own:

| Situation                                                              | Response                                                                              |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `Mcp-Session-Id` is unknown, expired, or was opened on another replica | `404` `Session not found` — the client starts a new session with a fresh `initialize` |
| POST that is not `initialize` and carries no session id                | `400 Bad Request: Mcp-Session-Id header is required`                                  |
| `GET /mcp` outside a session                                           | `405 Method Not Allowed` — there is no server-initiated SSE stream to attach to       |

#### Stateless mode (load-balanced deployments)

Session state lives in the process memory of the worker that opened the
session. Within one iHub instance that is not a problem: connections are
spread across workers round-robin (`WORKERS` defaults to 4, or to what the container memory limit fits), so a client's
`initialize` and its follow-up `tools/call` usually reach different workers,
and the workers share which sessions exist. A request for a session another
worker holds is served on the worker that received it, `DELETE /mcp` is
forwarded to the owning worker. Every worker answers `403` for a session that
belongs to another user: a session id carries a hash of the user it was
issued to, so the check needs no round trip to the owning worker.

> **Enable stateless mode when several iHub replicas sit behind a load
> balancer** without session affinity. Workers share sessions within one
> instance only; a request that reaches another replica gets
> `404 Session not found`, and the client starts over on every hop.

Enable **stateless mode** via Admin → MCP gateway → Transports, or
`platform.mcpServer.transports.streamableHttp.stateless: true`:

```json
{
  "mcpServer": {
    "transports": {
      "streamableHttp": { "enabled": true, "stateless": true }
    }
  }
}
```

Every request then builds its own short-lived MCP server, no session id
is issued, and no affinity is required. Trade-off: `GET /mcp` answers
`405`, so the server cannot push notifications to the client. The
gateway does not use server-initiated messages today, and MCP clients
treat the `405` as "this server has no push channel".

### Discovery

Unauthenticated metadata endpoints help MCP-aware clients auto-configure:

```bash
curl https://ihub.example.com/.well-known/openid-configuration
# advertises mcp_endpoint + mcp:* scopes when gateway is enabled

curl https://ihub.example.com/.well-known/oauth-authorization-server
# RFC 8414 alias of the same document — MCP clients try this path first;
# includes registration_endpoint when DCR and the authorization server
# are both enabled

curl https://ihub.example.com/.well-known/oauth-protected-resource/mcp
# RFC 9728 — names the authorization server + scopes protecting /mcp
# (also referenced by the 401 WWW-Authenticate challenge on /mcp)

curl https://ihub.example.com/mcp/.well-known
# MCP-specific metadata: issuer, mcp_endpoint, transports, scopes_supported,
# oauth_authorization_server link; a2a_endpoint + a2a_agent_card when A2A is on

curl https://ihub.example.com/.well-known/agent-card.json
# A2A 0.3 Agent Card (when A2A is enabled); with credentials it lists the
# caller's skills
```

### Connections — who is connected to what

A **connection** is a grant: _this user allowed this client these scopes
on this date_. It is the unit that stays meaningful whatever the client
did to identify itself — one client record can serve every user, and a
CIMD client has no record at all.

Connections are derived from the existing consent and refresh-token
stores; nothing new is persisted.

- **Users** see their own under **Settings → Integrations → Connected
  apps**: client name and host, the scopes in plain language, when they
  connected, when it was last used, and **Disconnect**.
- **Admins** see all of them under **Admin → OAuth → Connections**, with
  filters by user and client, and the same revoke action — plus **Revoke
  all connections** for one client, which clears every consent entry and
  every refresh token that client holds across all users in one action.
  **Admin → OAuth → Clients** shows a connection count per client, and
  **Admin → Users → (user)** lists that person's connections.

Disconnecting deletes the consent record _and_ revokes every refresh
token for the pair, so the client has to send the user through sign-in
and consent again. An access token it already holds is stateless and
keeps working until it expires — at most `tokenExpirationMinutes`, which
both UIs state.

"Last used" is recorded on refresh-token rotation (throttled to once a
minute): an access token is verified statelessly, so rotation is the only
moment a long-lived connection makes itself known.

### Audit & usage attribution

Every call dispatched through the gateway flows through the existing
`actionTracker` event stream. The bearer-token claims (client id,
subject, scopes, auth mode) are attached to `req._mcpToken` for
downstream audit consumers.

The authorization server records four events of its own through
`logAudit`, visible under **Admin → Audit log**:

| Resource          | Action               | When                                                                                  |
| ----------------- | -------------------- | ------------------------------------------------------------------------------------- |
| `oauthConnection` | `create`             | A user grants a client access on the consent screen                                   |
| `oauthConnection` | `delete`             | A user or an admin revokes a connection                                               |
| `oauthClient`     | `create`             | A dynamic registration, whether new or de-duplicated                                  |
| `oauthCimd`       | `delete` (`failure`) | A client metadata document was refused — host not allowed, or the document is invalid |

## Migration from MCP_SERVER_URL

Earlier versions of iHub supported a single-server stub via the
`MCP_SERVER_URL` environment variable. That code path was removed; on
the first server start after upgrading, migration **V042** auto-promotes
a set `MCP_SERVER_URL` into `mcpServers.json` as a server with
`id: "legacy-mcp-server"` and `transport.type: "streamableHttp"`. After
the migration runs, the env var is ignored.

`mcpServers.json` itself was later replaced: migration **V193** moves every
server of `contents/config/mcpServers.json` into
`contents/config/integrations.json` as an installation with the same id — a
server whose endpoint matches a shipped `mcp/<id>` definition installs that
definition, provided the definition offers the server's sign-in mode and the
server's `toolPrefix` is empty or the default `<id>__`; every other one
installs the generic `com.intrafind/mcp-server` (a custom `toolPrefix` is kept
as an install value there, since only the generic definition declares that
field — installed as `mcp/<id>` the prefix would be lost on the first edit and
the tool ids would change). The migration log names every server that fell
back to the generic definition and why. The endpoint and the OAuth URLs are
carried over verbatim, trailing slash included. The
`auth` block becomes the sign-in mode (credential references kept),
`allowedTools` becomes `actions.enabled`, the `security` block is merged,
apps that listed the server or its tools in their former `tools` get an `integrations`
binding instead, and `mcpServers.json` is deleted. A server whose id another,
non-MCP installation already holds (an integration installed from the catalog)
is not moved: the migration writes it to
`contents/config/mcpServers.unmigrated.json` and logs a warning; install it
under a free id and bind it to its apps, whose old references to the server
select nothing. Per-user tokens and OAuth
client registrations stay valid, since transport, URL and auth settings are
preserved. Manage the servers under **Admin → Integrations**
from then on.

## Connecting Claude (claude.ai / Claude Desktop)

Checklist on the iHub side (all on **Admin → MCP gateway**):

1. Enable the MCP gateway.
2. Enable the OAuth authorization server (restart once after first enable).
3. Under **Client identification**, enable **Client ID Metadata
   Documents** and leave `claude.ai` in the trusted hosts. Leave
   **Dynamic client registration** on as well if other MCP clients that
   do not support CIMD need to connect.
   Trusting the host is not the last word: with **New clients** set to
   _Require approval_ (the default), each Claude surface — web, Desktop,
   Claude Code, Cowork — publishes its own `client_id` and is approved
   separately. The first person to try one is told to ask an
   administrator, and the client turns up on **Admin → OAuth → Clients**
   waiting for you.
4. If iHub runs behind a proxy, set the **Public URL** so discovery
   metadata advertises the externally reachable address. iHub must be
   reachable over HTTPS for claude.ai.

Then in Claude: **Settings → Connectors → Add custom connector** and
paste `https://your-ihub/mcp`. Claude walks the discovery chain,
identifies itself with its metadata document on `claude.ai` — whose
name, redirect URIs and grant types are read from that document, never
stored — and sends the user through iHub's
sign-in and consent screen, which shows the client name and the host.
Subsequent MCP calls run as that user with their normal group
permissions, and a reconnect within `consentMemoryDays` skips the consent
screen because the client identity no longer changes between connections.

Claude Code works the same way, with the loopback callback described
under [Client ID Metadata Documents](#client-id-metadata-documents-cimd).

### One pre-registered client per Claude organisation

A Claude Team or Enterprise organisation can pin a single OAuth client
instead of relying on registration at all. This is the right answer when
you want a stable, auditable client per organisation, and it needs no
server-side feature — only a client and a setting on Claude's side.

Create the client at `/admin/oauth/clients`:

- **Client type**: `public` (Claude keeps no secret; PKCE binds the flow)
- `grantTypes`: `["authorization_code", "refresh_token"]`
- `redirectUris`: `["https://claude.ai/api/mcp/auth_callback"]`
- `scopes`: the desired `mcp:*` scopes (plus `openid profile email`)
- optionally `allowedGroups` / `allowedApps` to narrow who and what

Then, in Claude, the organisation's admin enters that **client ID** under
**Add custom connector → Advanced settings**. Every user in the
organisation shares the one client and still goes through their own iHub
sign-in and consent, which is exactly what the consent store keys on. A
confidential client works too — enter the secret alongside the ID — but
public + PKCE is the recommended shape.

Limits: individual (Free/Pro) users have to paste the client ID
themselves, and each Claude organisation is one manual setup.

Other MCP clients (Cursor, VS Code, custom agents) follow the same
pattern — point them at `https://your-ihub/mcp`; clients that only take
a discovery URL can use
`https://your-ihub/.well-known/openid-configuration`.

Troubleshooting:

- `401 mcp_disabled` / hard 404 on `/mcp` → gateway not enabled.
- `400 OAuth is not enabled on this server` from
  `/api/oauth/authorize` or `/api/oauth/token` →
  `oauth.enabled.authz` is still false.
- Client fails right after registration → DCR disabled
  (`/api/oauth/register` is a hard 404 while off) and no manual client
  configured.
- Claude still calls `/api/oauth/register` with CIMD on → the discovery
  document is not advertising the flag. Check
  `/.well-known/oauth-authorization-server` for both
  `client_id_metadata_document_supported: true` and `none` in
  `token_endpoint_auth_methods_supported`; the flag only appears when
  `oauth.cimd.enabled` **and** `oauth.enabled.authz` are both true.
- "This client is not allowed on this server", naming a hostname → that
  host is not in `oauth.cimd.allowedClientHosts`. Add it there (the page
  prints the exact hostname to add) or leave it refused.
- `invalid_client` on a URL `client_id` right after enabling CIMD →
  the document failed validation. The `OAuthClientResolver` log line
  carries the reason: a `client_id` that does not match the URL it was
  served from, a `token_endpoint_auth_method` other than `none`, a
  redirect URI with a rejected scheme, a redirect, a non-JSON response, or
  a body over 8 KB. Nothing is cached, so fixing the document is enough.
- "… needs to be approved", naming the client → `approvalMode` is
  `approval` (the default) and nobody has approved this `client_id` yet.
  It is already listed as **Waiting for approval** on **Admin → OAuth →
  Clients**; approve it there and the same flow goes through. This is
  the expected experience the first time somebody adds the connector in a
  Claude surface the installation has not seen before.
- "… is blocked", naming the client → an administrator blocked it, or its
  host is in `oauth.cimd.blockedClientHosts`. Unblock it on the Clients
  page, or remove the host. Note that `blockedClientHosts` wins over
  `allowedClientHosts`, so leaving a host in both keeps it refused.
- `401` on `/mcp` for every existing connection right after an OAuth
  change → CIMD was switched off, a host was dropped from (or added to)
  the allowlist or block list, or the client was blocked. That is the
  intended kill switch; users reconnect once it is restored.
- `403 access_denied` on `/mcp` for one user while others are fine → that
  client's `allowedGroups` no longer admits them. This is checked on every
  request, so it bites within one access-token lifetime rather than at the
  next consent screen.
- A user sees "… needs to be approved" after adding the connector → the
  client registered while `oauth.dcr.approvalMode` is `approval`. Approve it
  on **Admin → OAuth → Clients**, where it is listed as waiting. For a public
  client such as Claude, adding its redirect host to
  `oauth.dcr.autoApproveRedirectHosts` also works, but only when it registers
  again, so the user has to add the connector again. A waiting client with a
  client secret must be approved on that page.
- `400 invalid_client_metadata: Dynamic client registration limit reached`
  → `oauth.dcr.maxClients` (default 100) is full. Repeat registrations of
  software already on file still succeed; this only blocks a genuinely new
  client. Raise the cap, or run _Remove unused dynamic clients_ on
  **Admin → OAuth → Clients**.
- `403 insufficient_scope` on `/mcp` → the token carries no `mcp:*`
  scope; check the scopes on the OAuth client and re-authorize.
- Sign-in and consent succeed but the client still reports it cannot
  connect, and `/mcp` answers `404 Session not found` on every request →
  requests are not landing on the replica that holds the session. Enable
  stateless mode (see [Stateless mode](#stateless-mode-load-balanced-deployments))
  or configure session affinity on the load balancer.
- `400 Bad Request: Mcp-Session-Id header is required` → the client sent
  a non-`initialize` request without a session id; it never completed
  (or lost) the handshake.
- `405 Method Not Allowed` on `GET /mcp` → three different causes, all
  reported by clients the same way. The `McpGateway` log line for the
  rejection carries `hadSessionHeader`, `userAgent` and `accept`, which
  tells them apart:
  - **Benign.** A Streamable HTTP client probing for the optional
    server-initiated SSE stream. The MCP SDK reads `405` as "this server
    has no push channel" and carries on, so tools still list and run.
    Sign-in works, tools work, and a `405` shows up once per connection —
    nothing to fix.
  - **Wrong transport.** A client configured for the old HTTP+SSE
    transport but pointed at `/mcp`. It needs a GET stream and cannot
    recover from the `405`. A client pointed at the old `/mcp/sse` or
    `/mcp/messages` paths gets `410 Gone` instead (`reason: legacy_sse_removed`
    in the `McpGateway` log). The gateway speaks Streamable HTTP only:
    reconfigure it as a Streamable HTTP (`http`) client on `/mcp`, or put a
    bridge such as `mcp-remote` in front of it.
  - **Header stripped in transit.** A reverse proxy dropping the
    `Mcp-Session-Id` request header. The give-away is `405` with
    `hadSessionHeader: false` _after_ a successful `initialize`, usually
    together with `400 … header is required` on the following POSTs.
    Allow `Mcp-Session-Id` and `MCP-Protocol-Version` through the proxy.

Every rejection the transport makes is logged under the `McpGateway`
component, so `npm run logs` shows the reason a client was turned away.

## Agent-to-Agent (A2A) — iHub as an A2A agent

iHub can also call remote agents: an A2A agent is an installed integration too (Admin →
Integrations, Catalog → **A2A agent**), and its skills are tools that apps bind like
an MCP server's. See [Remote A2A agents as tools](a2a-agents.md).

Set `platform.mcpServer.a2a.enabled: true` (Admin → MCP gateway → **A2A**)
and iHub becomes an [A2A 0.3](https://a2a-protocol.org) agent: its apps and
workflows are the agent's **skills**, callable from any A2A client (the
`@a2a-js/sdk`, the A2A Inspector, Langdock's "Connect Remote Agent", Google
ADK, …). The endpoint uses the **same OAuth Bearer + `mcp:*` scope gate** as
the MCP gateway — no separate credential or scope.

### Agent Card

| URL                                                 | Contents                                                                                                            |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `/.well-known/agent-card.json`                      | The agent: `url` (`<base>/a2a`), `protocolVersion: "0.3.0"`, capabilities, security schemes. Public.                |
| `/a2a/.well-known/agent-card.json`                  | The same card, gateway-scoped.                                                                                      |
| `/a2a/skills/<skillId>/.well-known/agent-card.json` | A card bound to one skill: its `url` is `<base>/a2a/skills/<skillId>` and every message sent there runs that skill. |

The public card lists **no skills**: which apps and workflows a caller may use
depends on its token and groups. Fetch the card with credentials (any of the
schemes below), or call `agent/getAuthenticatedExtendedCard`, and `skills`
holds the caller's apps (`app__<appId>`) and workflows (`workflow__<id>`) with
name, description, tags and the apps' starter prompts as `examples`.

`securitySchemes` on the card:

| Scheme   | How to call                                                                                                                                                                                  |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `oauth2` | iHub's authorization server (`/.well-known/oauth-authorization-server`): authorization code + PKCE for users, client credentials for services; scopes `mcp:apps:invoke`, `mcp:workflows:run` |
| `bearer` | `Authorization: Bearer <token>` — an OAuth access token or a personal API key                                                                                                                |
| `apiKey` | `X-API-Key: <personal API key>` — for clients built against an API-key scheme; iHub treats it as the bearer token                                                                            |

### Methods

JSON-RPC 2.0 over `POST /a2a` (or `POST /a2a/skills/<skillId>`):

| Method                               | Behaviour                                                                                                                                                                                                                                                                              |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `message/send`                       | Runs a skill and returns the finished **Task** (`status.state: completed`, the answer as a text `artifact` and as `status.message`). With `configuration.blocking: false` the submitted task is returned at once and the client polls `tasks/get`.                                     |
| `message/stream`                     | The same over Server-Sent Events: the Task, a `status-update` (`working`), `artifact-update` events with the answer as it streams (`append: true`, `lastChunk: true` on the last), then a final `status-update`. Each SSE `data:` line is a JSON-RPC response with the request's `id`. |
| `tasks/get`                          | A task the caller created (`historyLength` trims the history). Works on every worker: tasks are stored on the storage provider (`a2a-tasks`) for 24 hours.                                                                                                                             |
| `tasks/cancel`                       | Aborts a running task (`canceled`); a finished task answers `-32002`.                                                                                                                                                                                                                  |
| `agent/getAuthenticatedExtendedCard` | The caller's Agent Card with skills.                                                                                                                                                                                                                                                   |

`tasks/resubscribe` and push notifications (`tasks/pushNotificationConfig/*`)
are not supported and answer `-32004` / `-32003`. Messages carry `text` parts
(and optional `data` parts, whose keys become app variables or workflow input
variables); `file` parts answer `-32005`.

**Which skill runs.** In order: the per-skill endpoint the message was sent
to; `metadata.skillId` on the params or the message; the skill the message's
`contextId` is bound to; the administrator's **A2A default skill**
(`platform.mcpServer.a2a.defaultSkill`, Admin → MCP gateway); and, when the
caller has exactly one skill, that one. Otherwise `message/send` answers
`-32602` naming the options. Generic clients that only know an Agent Card URL
therefore either get a per-skill card URL, or the administrator sets a default.

**Conversations.** A Task's `contextId` identifies the conversation; send the
next message with the same `contextId` (and no `taskId`) and the app receives
the earlier exchange as history. Contexts belong to the caller who created
them and are kept for seven days. Two callers that pick the same `contextId`
(for example `default`) get two separate conversations. An error that happens
before a `message/stream` starts, such as an unknown skill, arrives as a single
SSE frame with `event: error`, as with the reference A2A server.

Permissions are those of the caller: the gateway's **Exposed resources**
toggles, the token's scopes and the caller's groups decide which apps and
workflows are skills, exactly as on `/mcp`. A client-credentials token acts as
its OAuth client, whose groups grant apps but no workflows, so workflow skills
appear for user tokens and personal API keys only. Every task is logged
(`component: A2A`) with its skill and caller.

The pre-0.3 draft methods iHub implemented first (`agent/info`,
`agent/skills`, `tasks/send`) are no longer answered; they return `-32601`
(method not found). Use the Agent Card, `message/send` and `tasks/get`
instead. A2A skills are apps and workflows only: raw iHub tools are available
through the MCP gateway (`/mcp`), not through A2A.

**Provenance.** The final Task carries `metadata.provenance`, and the response artifact carries the same object in
its own `metadata.provenance` (also in the closing `artifact-update` event of a stream). Failed tasks have none.
See [Provenance Records](provenance.md).

Discovery: `/mcp/.well-known` advertises `a2a_endpoint` when enabled.

## Out of scope (follow-up)

- **A2A push notifications and `tasks/resubscribe`** — a client that loses a
  `message/stream` connection starts a new task or polls `tasks/get`.
- **In-app tool calling over MCP** — apps invoked via `tools/call`
  currently run the LLM call synchronously without iHub's tool
  executor; an MCP-side tool loop is a follow-up.
- **mTLS** for service-to-service — additive layer; optional.
- **Tasks and Skills as a client** — iHub does not yet poll an external
  server's tasks or load its skills; servers answer its calls synchronously.
  URL-mode questions are declined. The plan is in
  `concepts/2026-11-26 MCP Extensions on the Client Side.md`.
