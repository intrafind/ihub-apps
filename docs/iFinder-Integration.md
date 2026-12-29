---
description: "Connect iFinder and iAssistant: setup, app binding, the search tools, the chat UI, iFinder inside iHub, iHub inside iFinder, troubleshooting and a query cheat sheet."
audience: admin
type: how-to
adminPage: /admin/integrations
---

# iFinder and iAssistant Integration

iFinder is IntraFind's enterprise search. iHub connects to it so that models can search the
documents your organisation indexed, read their text and metadata, and answer with links to them.
iAssistant is the retrieval-augmented answering service that runs on the same iFinder server. Every
call runs as the signed-in iHub user, so results follow iFinder's own permissions.

## Overview

iHub ships two built-in integrations under **Admin → Integrations**:

| Integration | Installation id | What it gives you |
| --- | --- | --- |
| **iFinder** | `ifinder` | Seven search and discovery tools, the per-chat search profile picker, the **Sources** panel for iFinder documents, the shipped **iFinder Search** app |
| **iAssistant** | `iassistant` | The `iassistant-conversation` model (multi-turn answers grounded in iFinder documents) and the **Ask the iAssistant** action for apps on any other model |

iAssistant has no base URL of its own: it uses the connection and the token of the `ifinder`
installation. Install iFinder first.

```mermaid
graph TB
    A[iHub user] --> C[iHub server]
    C --> E[iFinder tools]
    C --> F[iAssistant model and ask action]
    E --> H[iFinder public API]
    F --> I[iAssistant conversation API]
    H --> J[iFinder index]
    I --> J
    L[Per-user JWT] --> H
    L --> I
```

What users can do:

- Search documents in natural language; the model builds Lucene queries, filters, facets and
  sorting.
- Read a document's text or metadata, and summarise, compare or analyse it.
- Follow up on documents listed earlier in the chat.
- Jump from a cited passage to its position in the source document, highlighted in the PDF preview.
- Pick the search profile (or iAssistant) per chat.

Anonymous users can never use iFinder or iAssistant: every call needs a signed-in user.

## Prerequisites

- An iFinder instance with the public API reachable from the iHub server over HTTPS. If it uses a
  private CA, add its host to `ssl.domainWhitelist` in `platform.json`.
- For iAssistant: the iAssistant service enabled on that iFinder.
- iHub user authentication configured (local, OIDC, LDAP, proxy, …). iFinder must recognise the
  identity iHub sends as the token subject (usually the e-mail address).
- A trust relationship between iHub and iFinder, so iFinder accepts the per-user tokens iHub sends.
  See [Authentication](#authentication).
- Search profiles set up in iFinder with the right user permissions. Ask your iFinder administrator;
  typical profiles are `searchprofile-standard`, or dedicated ones for policies, HR or technical
  documents.

## Configuration

iFinder is a [built-in installed integration](integrations.md#built-in-integrations). Its settings
are the `ifinder` installation in `contents/config/integrations.json`, not `platform.json`. The file
reloads automatically. The installation's own switch (`enabled`) turns the integration on and off.

### Install iFinder

1. Set up authentication first. For the recommended keyless setup, set the OAuth issuer URL under
   **Admin → Authentication → OAuth Server** and restart, then configure iFinder to trust iHub. See
   [iFinder Authentication](ifinder-oidc-jwt.md).
2. Open **Admin → Integrations**, pick **iFinder** in the catalog and click **Install** (later
   **Edit**).
3. Enter the **iFinder base URL**, for example `https://ifinder.example.com`.
4. Choose the **Authentication** and its settings:
   - *JWT signed by iHub* with **Sign with iHub's OIDC key pair** ticked (recommended), or
   - *JWT signed by iHub* with a **Private key** credential (legacy), or
   - *OIDC token exchange* when iHub and iFinder share an OIDC provider.
5. Set **User identity sent to iFinder** to the attribute iFinder knows users by (usually
   `email`).
6. Set the **Default search profile** and, optionally, the **Offered search profiles**.
7. Click **Test**. It runs the full [connection diagnostics](#testing-the-connection) on the values
   in the wizard, before anything is saved.
8. Click **Install** / **Save**.
9. Grant the installation to the groups that may use iFinder (`permissions.integrations` in
   `groups.json`), and bind it to apps (see [Binding to apps](#binding-to-apps)).

The private key is never stored in a config file. For the legacy key setup, create a credential
under **Admin → Credentials** (type **Secret**, the PEM key as its value) and pick it in the
**Private key** field; the installation stores a `privateKeyRef` that points at it.

### iFinder installation fields

Advanced fields are folded away in the wizard.

| Field | Key | Default | Description |
| --- | --- | --- | --- |
| iFinder base URL | `baseUrl` | - | The iFinder server; the public API paths are appended. `IFINDER_API_URL` wins over it when set |
| Authentication | `authMode` | `ihubSigned` | `ihubSigned` (iHub signs the token) or `oidcTokenExchange` (a shared OIDC provider issues it, see [Shared OIDC Provider](ifinder-oidc-jwt.md#shared-oidc-provider-token-exchange)) |
| Sign with iHub's OIDC key pair | `useOidcKeyPair` | `false` | Keyless signing with the iHub OIDC key, verified by iFinder through JWKS (recommended) |
| Private key | `privateKeyRef` | - | Credential holding the PEM private key; ignored with `useOidcKeyPair` or token exchange. `IFINDER_PRIVATE_KEY` wins over it |
| User identity sent to iFinder | `jwtSubjectField` | `email` | Which user attribute becomes the token's `sub`: `email`, `username`, `id`, `name` or `domain\username`, or a template with `${user.field}` placeholders such as `CONTOSO\${user.username}` (see [`jwtSubjectField` supported values](platform.md#jwtsubjectfield-supported-values)) |
| Signing algorithm, JWT issuer, JWT audience, Token lifetime (seconds), Token scope | `algorithm`, `issuer`, `audience`, `tokenExpirationSeconds`, `defaultScope` | `RS256`, `ihub-apps`, `ifinder-api`, `3600`, `fa_index_read` | Advanced token settings for `ihubSigned`. The lifetime accepts 60 to 86400 seconds |
| OIDC provider for token exchange, grant, audience, scopes | `tokenExchangeProvider`, `tokenExchangeGrant`, `tokenExchangeAudience`, `tokenExchangeScopeIndexRead`, `tokenExchangeScopeAssistant`, `tokenExchangeScopeSmartCollections`, `tokenExchangeExtraScopes` | - | The `oidcTokenExchange` settings, see [Configure iHub](ifinder-oidc-jwt.md#configure-ihub) |
| Default search profile | `defaultSearchProfile` | `searchprofile-standard` | The default when the app sets none and the user chose none in iFinder (or one iHub does not offer); see [Which profile is the default](#which-profile-is-the-default). With **Users may change the search profile** off, it is enforced. `IFINDER_SEARCH_PROFILE` applies only while this is empty |
| Offered search profiles | `allowedSearchProfiles` | `[]` (all of the user's) | Which of the user's profiles the chat picker offers and the tools may search. The default profile is always allowed |
| Users may change the search profile | `allowUserSearchProfileChange` | `true` | `false` pins every chat to the default profile |
| Search page in iHub | `searchUiEnabled` | `false` | Shows the app **Document search**, with iFinder's own search page, see [iFinder inside iHub](#ifinder-inside-ihub) |
| Colours of the search page | `searchUiColors` | `ihub` | `ihub` gives the search page iHub's colours, font and corners; `ifinder` keeps iFinder's own theme, see [Colours of the search page](#colours-of-the-search-page) |
| iFinder web UI address | `searchUiUrl` | the base URL | Where iFinder serves its web UI, if not at the base URL (advanced) |
| iFinder web UI configuration | `searchUiConfigUrl` | `/configs/config.json` at the web UI address | The config.json the search page starts iFinder's web UI with (advanced), see [Settings of iFinder's web UI](#settings-of-ifinders-web-ui) |
| Complete iFinder web UI configuration | `searchUiConfig` | empty | The whole config.json of the search page, as JSON; used instead of loading one from iFinder (advanced), see [Settings of iFinder's web UI](#settings-of-ifinders-web-ui) |
| iFinder web UI settings | `searchUiConfigOverrides` | `[]` | Settings that override that config.json, one `key=value` per line (advanced), see [Settings of iFinder's web UI](#settings-of-ifinders-web-ui) |
| Search profile application | `searchProfileApplication` | `ifinder` | The iFinder application whose profile assignments are read for a user (advanced) |
| Request timeout (ms) | `timeout` | `30000` | Bounds every iFinder request; reading a document's text gets 30 seconds more, and a PDF preview at least 70 seconds. The iFinder browser of a project waits at most 10 seconds whatever the value (advanced) |
| Download directory | `downloadDir` | `contents/data/ifinder-downloads` | Where fetched files are stored (advanced) |
| Search, Document, Fields, Facets endpoint path | `searchEndpoint`, `documentEndpoint`, `fieldsEndpoint`, `facetsEndpoint` | the iFinder public API paths | Advanced; change only for a non-standard deployment |

The installation in `contents/config/integrations.json`:

```json
{
  "installed": [
    {
      "id": "ifinder",
      "definition": "com.intrafind/ifinder",
      "enabled": true,
      "values": {
        "baseUrl": "https://ifinder.example.com",
        "authMode": "ihubSigned",
        "useOidcKeyPair": true,
        "jwtSubjectField": "email",
        "defaultSearchProfile": "searchprofile-standard",
        "allowedSearchProfiles": [],
        "allowUserSearchProfileChange": true
      }
    }
  ]
}
```

For the legacy key setup, use `"useOidcKeyPair": false` and `"privateKeyRef": "<credential id>"`.
To keep a development key apart from production, give it its own credential (for example
`ifinder_dev`); there is no per-environment variable name.

There is no rate-limit or retry setting on the installation: use the platform's `rateLimit`
settings or a gateway in front of iFinder. Request logging is the platform's `logging.level`.

Installations that configured iFinder in `platform.json` are moved here by migration V192 on the
first start, which also removes `contents/tools/iFinder.json` and rewrites the apps to bind the
installation.

### Environment variables

| Variable | Effect |
| --- | --- |
| `IFINDER_API_URL` | Wins over the installation's base URL |
| `IFINDER_PRIVATE_KEY` | PEM private key; wins over the **Private key** credential. Ignored with `useOidcKeyPair`. Real newlines or `\n` escapes both work |
| `IFINDER_SEARCH_PROFILE` | Used only while the installation's **Default search profile** is empty |
| `IASSISTANT_PROFILE_ID` | Used only while the iAssistant installation's **Default conversation profile** is empty |

```bash
IFINDER_API_URL=https://ifinder.example.com
IFINDER_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----
MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQDKrCFR...
-----END PRIVATE KEY-----"
```

There is no `IFINDER_PRIVATE_KEY_FILE` and no environment variable for the timeout or download
directory. Precedence, highest first: environment variables (`IFINDER_SEARCH_PROFILE` only as a
fallback), the installation's values, the built-in defaults. Restart the server after changing an
environment variable.

## Authentication

iFinder trusts a call only when it carries a JWT for the user. There are three ways to establish
that trust; [iFinder Authentication](ifinder-oidc-jwt.md) describes each one step by step, including
the iFinder-side settings.

| Mode | Settings | Key management |
| --- | --- | --- |
| **Keyless (recommended)** | `authMode: "ihubSigned"`, `useOidcKeyPair: true`, `oauth.issuer` in `platform.json` | None: iFinder fetches iHub's public key from `/.well-known/jwks.json` |
| **Shared OIDC provider** | `authMode: "oidcTokenExchange"` and the `tokenExchange*` fields | None: the provider issues the token; only users who signed in through that provider can use iFinder |
| **Manual key pair (legacy)** | `authMode: "ihubSigned"`, `privateKeyRef` or `IFINDER_PRIVATE_KEY` | Generate an RSA key pair, upload the public key into iFinder, rotate by hand |

In the `ihubSigned` modes iHub signs one token per user and call with these claims:

```json
{
  "sub": "user.email@example.com",
  "name": "User Name",
  "iat": 1643723400,
  "exp": 1643727000,
  "iss": "https://ihub.example.com",
  "aud": "ifinder-api",
  "scope": "fa_index_read"
}
```

- `sub` comes from **User identity sent to iFinder**. If the user lacks that attribute, the call
  fails with an error naming the field; iHub never falls back to another attribute.
- `iss` is the OAuth issuer URL in keyless mode, otherwise the **JWT issuer** (`ihub-apps`).
- `scope` is `fa_index_read` for search. iAssistant calls request `fa_iassistant`, and the calls
  that list a user's smart collections (projects of the iFinder tier, see
  [Projects](projects.md#the-ifinder-tier-smart-collections)) request `fi_smartcollections`; the
  user needs those roles in iFinder.

The same token serves the iFinder tools and iAssistant.

## Setting up iAssistant

1. Install and test iFinder first.
2. Open **Admin → Integrations**, pick **iAssistant** and click **Install**.
3. Leave **iFinder installation** at `ifinder`.
4. Set the **Default conversation profile** (the iAssistant profile id used when an app names none)
   and the **Default search profile**.
5. Click **Test**: besides the connection, it lists the conversation profiles iAssistant offers and
   checks that the default profile is among them.
6. Make sure the `iassistant-conversation` model exists in `contents/models/` and is enabled (it
   ships in `server/defaults/models/`).

| Field | Key | Default | Description |
| --- | --- | --- | --- |
| iFinder installation | `connection` | `ifinder` | The iFinder installation whose base URL and token iAssistant uses (required) |
| Default conversation profile | `defaultProfileId` | - | Used when an app sets no `iassistant.profileId`. `IASSISTANT_PROFILE_ID` applies while empty |
| Default search profile | `defaultSearchProfile` | `searchprofile-standard` | Searched when neither the app nor the model names a profile |
| Check the user's access to the search profile | `verifySearchProfileAccess` | `true` | Before a conversation starts, check the user has the profile; fall back to the user's default when not |
| Answer only from retrieved documents | `groundedOnly` | `false` | Installation-wide default; an app's `iassistant.groundedOnly` wins |
| Search profile cache (ms) | `searchProfileCacheTtlMs` | `300000` | How long a user's profile list is cached (advanced) |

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

There are two ways to use iAssistant:

- **As the chat model.** An app on the `iassistant-conversation` model that binds the installation
  (`"integrations": { "iassistant": { "actions": [] } }`) talks to iAssistant in multi-turn
  conversations. Per-app settings are in [Apps → iAssistant Configuration](apps.md#iassistant-configuration).
- **As a tool for other models.** The action **Ask the iAssistant** (`ask`, tool
  `iassistant__ask`) sends one question and returns one grounded answer, with the cited documents
  as the answer's sources. It is opt-in per app: tick it under **Admin → Apps → Edit → Installed
  integrations → iAssistant**, or `"integrations": { "iassistant": { "actions": ["ask"] } }`. The
  iAssistant the user picked in the chat (or the app pinned) is the one asked. See
  [Integrations → Built-in integrations](integrations.md#built-in-integrations).

iAssistant has no request timeout of its own: a turn is bounded by the model's `connectTimeoutMs`
and `streamIdleTimeoutMs` (see [Platform → Request timeouts](platform.md#request-timeouts)).

## Binding to apps

### Binding the tools to an app

The iFinder tools are the actions of the `ifinder` installation, so an app does not list them as
tools. It binds the installation under `integrations` and names the actions it wants (the tool ids
without the `iFinder_` prefix), or none for all of them:

```json
"integrations": {
  "ifinder": { "actions": ["search", "getContent", "getMetadata"] }
}
```

- `"actions": []` binds the installation without tools, which still gives the chat the search
  profile picker.
- The binding is also a requirement: the app is offered to users only while the installation exists
  and is enabled, and **Admin → Apps** names a missing one.
- **Admin → Apps → Edit → Installed integrations** writes the object.
- Which groups may use iFinder is the grant of the `ifinder` installation
  (`permissions.integrations` in `groups.json`).
- `pinnedScope` fixes the app to one search profile; `defaultScope` is the profile its chats start
  in for a user who chose no default of their own in iFinder (see
  [Which profile is the default](#which-profile-is-the-default)).

See [Apps → Integrations](apps.md#integrations-binding-an-installed-integration) and
[Apps → Integration scopes](apps.md#integration-scopes-where-to-search-and-whom-to-ask).

### Example apps

An enterprise knowledge chat (`contents/apps/enterprise-knowledge-chat.json`):

```json
{
  "id": "enterprise-knowledge-chat",
  "order": 1,
  "name": { "en": "Enterprise Knowledge Chat", "de": "Unternehmenswissen Chat" },
  "description": {
    "en": "Chat with enterprise knowledge using iFinder document search",
    "de": "Chat mit Unternehmenswissen über iFinder-Dokumentensuche"
  },
  "color": "#2563eb",
  "icon": "building-columns",
  "system": {
    "en": "You are an enterprise knowledge assistant with access to company documents through iFinder. Answer from the retrieved information and always cite sources."
  },
  "preferredModel": "gpt-4o",
  "integrations": {
    "ifinder": { "actions": ["search", "getContent"] }
  },
  "category": "Enterprise",
  "enabled": true
}
```

Add `"websearch": { "enabled": true }` to research both the web and iFinder; tell the model in the
system prompt to distinguish internal from external sources.

An HR app pinned to one profile, with the installation offering several:

```json
{
  "id": "ifinder",
  "definition": "com.intrafind/ifinder",
  "enabled": true,
  "values": {
    "baseUrl": "https://ifinder.example.com",
    "useOidcKeyPair": true,
    "defaultSearchProfile": "searchprofile-standard",
    "allowedSearchProfiles": [
      "searchprofile-standard",
      "searchprofile-hr-docs",
      "searchprofile-tech-docs",
      "searchprofile-policies"
    ],
    "allowUserSearchProfileChange": true
  }
}
```

```json
{
  "id": "hr-assistant",
  "name": { "en": "HR Assistant" },
  "preferredModel": "gpt-4o",
  "integrations": {
    "ifinder": {
      "actions": ["search", "getContent"],
      "pinnedScope": "searchprofile-hr-docs"
    }
  }
}
```

## Testing the connection

Click **Test** on the iFinder or iAssistant installation under **Admin → Integrations** (the install
wizard has the same button for unsaved values). Instead of a single pass/fail, it walks the whole
connection path and reports what it saw at each step:

| Step | What it proves |
| --- | --- |
| Configuration | Which key signs the JWT, which subject field is used, which endpoints and profile are configured |
| Base URL | Scheme, hostname, port, and whether the hostname is fully qualified |
| DNS resolution | Whether the iHub server resolves the hostname, and to which addresses |
| TCP / TLS connection | Whether the port answers; certificate subject, issuer, expiry and trust result |
| JWT generation (or Token exchange) | The decoded header and payload, and the subject derived for you |
| JWT signature | That iHub verifies its own token with the matching public key |
| Issuer reachable | The issuer and JWKS URL **iFinder itself has to call back to** (keyless mode) |
| JWKS endpoint | That the endpoint publishes keys and the token's `kid` is among them |
| API request | The exact URL and method, response status, headers and a body excerpt |

Each failing step lists what to check; expand a step for the raw observations as JSON. The test runs
as your own account: the JWT is minted for the signed-in admin and is never returned. To see the
subject for another kind of user, sign in as such a user and run the test.

The same checks are available over the API, for example for monitoring (there is no built-in
scheduled health check):

```bash
curl -X POST https://ihub.example.com/api/admin/integrations/installed/ifinder/_test \
  -H "Authorization: Bearer $ADMIN_TOKEN"
curl -X POST https://ihub.example.com/api/admin/integrations/installed/iassistant/_test \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

Without a body the saved installation is tested; a body shaped like an installation (`values`,
`enabled`, …) tests those values instead. The search term and profile are not parameters: the test
uses the configured default profile with a fixed query, so no request value can change which URL iHub
contacts. The response's `result` has `success`, a `summary` of step counts, and the ordered `steps`
with `status` (`ok` / `warn` / `fail` / `skip`), `message`, `details` and `hints`.

The test cannot check reachability **from the iFinder host**. For keyless mode, run this there:

```bash
curl -sv https://ihub.example.com/.well-known/jwks.json
```

After the test passes, check the whole flow by hand:

1. As an anonymous user, iFinder apps are not available.
2. As a signed-in user, the **iFinder Search** app finds documents, reads one and shows its
   metadata.
3. Users with different iFinder permissions see different results.
4. An app on the `iassistant-conversation` model answers with sources and keeps context across
   turns.

## Available Tools

The iFinder installation exposes these functions under the `iFinder.` namespace (tool ids
`iFinder_<function>`, also over the MCP gateway):

| Function | Purpose | Required parameter | Example |
| --- | --- | --- | --- |
| `search` | Find documents with a Lucene query, filters, facets, sorting and paging | `query` | `{query: "contracts 2024"}` |
| `getContent` | Fetch a document's extracted text | `documentId` | `{documentId: "doc123"}` |
| `getMetadata` | Fetch a document's metadata without its text | `documentId` | `{documentId: "doc123"}` |
| `getFields` | The index field catalog: which fields exist and which need `.keyword` | - | `{filterPrefix: "cust."}` |
| `getFacetValues` | Enumerate the values of one facet | `facet` | `{facet: "application.keyword"}` |
| `listProfiles` | The search profiles this user can reach | - | `{}` |
| `discover` | One probe returning totals, top facets, sample titles and the field catalog | `searchProfile` | `{searchProfile: "searchprofile-standard"}` |

The last four are the discovery surface; see [Discovering what is searchable](#discovering-what-is-searchable).

### iFinder.search

Parameters:

- `query` (required): Lucene query string with `AND`/`OR`/`NOT`, quoted phrases, `field:value`,
  wildcards and ranges, plus the [IntraFind operators](#intrafind-operators). `*` matches everything.
- `maxResults`: maximum hits (default 10, max 100).
- `from`: offset of the first hit, for paging past the 100-hit cap.
- `filter`: array of Lucene query strings ANDed with the query but excluded from relevance ranking;
  the right place for narrowing criteria.
- `searchProfile`: search profile id.
- `returnFields`: fields to return (`*` for all).
- `returnFacets`: facet fields to aggregate alongside the hits.
- `sort`: array of `field:asc` / `field:desc`.

```javascript
iFinder.search({
  query: 'technical documentation',
  maxResults: 20,
  filter: ['application.keyword:PDF', 'modificationDate:[2026-01-01 TO *]'],
  returnFields: ['id', 'title', 'creators', 'modificationDate'],
  returnFacets: ['sourceName.keyword', 'language.keyword'],
  sort: ['modificationDate:desc']
});
```

```json
{
  "query": "contract proposals",
  "searchProfile": "default",
  "totalFound": 15,
  "took": "125ms",
  "results": [
    {
      "id": "doc123456",
      "title": "Q4 Contract Proposals",
      "creators": "SMITH, John",
      "creationDate": "2024-01-15T09:00:00Z",
      "modificationDate": "2024-01-16T14:25:00Z",
      "application": "PDF",
      "sourceName": "SharePoint",
      "deepLink": "https://…/Q4%20Contract%20Proposals.pdf",
      "score": 0.95
    }
  ],
  "facets": {}
}
```

Each hit carries its `id` (the `documentId` that `getContent` and `getMetadata` take), `creators`,
`owners`, `creationDate` and `modificationDate` (the field "newest first" sorts on), so a result list
can be judged without a metadata call per hit. Keys a source has no value for are omitted.

**Field names and `.keyword`.** Every text field is indexed twice: the plain name (`creators`) is
analysed for relevance-ranked matching, and the `.keyword` name (`creators.keyword`) holds the exact
value for filtering, faceting and sorting. Dates, numbers and booleans take no suffix. Some text
fields (`title`, `content`, `url`, `subject`) have no `.keyword` variant at all, and a filter on one
matches nothing rather than failing. `iFinder.getFields` reports the right name per purpose.

### The IntraFind query syntax

iFinder does not run a plain Lucene parser. The search service hands OpenSearch the query as
`intrafind_query_string`, a query type of the IntraFind Insight plugin, which takes all of Lucene's
syntax plus the [IntraFind operators](#intrafind-operators), in `query` and in `filter`. Boolean
operators also accept German aliases (`UND`, `ODER`, `NICHT`), and a field prefix goes in front of
any operator: `content:NEAR/S(ENTITY/PERS AND Kündigungsfrist)`.

Do not confuse this with the request body's `"query_type": "QueryStringQuery"`: that is the API's
discriminator for the shape of the query object; the engine query type is chosen server-side.

The search service enables the IntraFind parser by default
(`searchservice.use-intrafind-queryparser`), and a search profile can override the engine query
type, so the operators are normally on but can be off. A parser that does not know an operator
treats it as a literal term and quietly matches nothing: compare `totalFound` with and without the
operator. The `ifinder-search` skill documents the full grammar with worked examples in
`references/intrafind-query-syntax.md`.

### iFinder.getContent

Parameters:

- `documentId` (required): the `id` of a search hit. A value that cannot be an id (a URL, or one
  that breaks the [document id rule](#document-ids)) is rejected before any request; a 404 carries
  the same hint: search for the document and pass the `id` of the matching hit.
- `maxLength`: maximum characters returned (default 50000). Longer text is cut and `truncated` is
  `true`.
- `searchProfile`: search profile id.

```json
{
  "documentId": "doc123456",
  "content": "Full document text content...",
  "contentLength": 8542,
  "contentLengthFormatted": "8.5K characters",
  "metadata": {
    "title": "Q4 Contract Proposals",
    "author": "John Smith",
    "documentType": "pdf",
    "mimeType": "application/pdf"
  },
  "truncated": false
}
```

### iFinder.getMetadata

Parameters:

- `documentId` (required): the `id` of a search hit. A link is rejected with a hint on how to get
  the id (search, for example `title:"…"`, and take the hit's `id`). A title or file name is looked
  up as an id (ids may hold spaces) and comes back as not found, with the same hint. A hit whose `id`
  differs from the one asked for is reported as not found rather than returned as the wrong
  document.
- `searchProfile`: search profile id.
- `returnFields`: fields to return. Defaults to `id`, `title`, `creators`, `owners`, `language`,
  `accessInfo.*`, `mediaType`, `sourceType`, `file.*`, `sourceLocations.*`, `navigationTree`,
  `creationDate`, `modificationDate`, `indexingDate`, `application`, `contentLength`, `sourceName`
  and `url`.

The result is the document's hit fields plus `documentId`, `searchProfile`, `took` and
`totalFound`.

## Discovering what is searchable

A caller that guesses field names gets silent empty results, because a filter on a field without a
`.keyword` variant matches nothing. These four functions let an app, an agent or an MCP client read
the answer off the deployment instead.

### iFinder.getFields

Returns the index field catalog from the live OpenSearch mapping
(`GET /public-api/retrieval/api/v1/schema-types/{schemaType}/fields`).

- `schemaType`: schema type to describe, default `document`.
- `filterPrefix`: only fields starting with this prefix, for example `file.` or `cust.`.

```json
{
  "schemaType": "document",
  "totalFields": 157,
  "fields": {
    "creators": {
      "type": "text",
      "fullTextSearch": "creators",
      "filter": "creators.keyword",
      "aggregation": "creators.keyword",
      "sort": "creators.keyword"
    },
    "content": {
      "type": "text",
      "fullTextSearch": "content",
      "filter": null,
      "aggregation": null,
      "sort": null
    }
  },
  "fullTextSearchable": ["..."],
  "filterable": ["..."],
  "aggregatable": ["..."],
  "sortable": ["..."]
}
```

A `null` means the field does not serve that purpose. This is also the only way to learn a
deployment's custom `cust.*` fields.

### iFinder.getFacetValues

Enumerates the values of one facet (sources, authors, applications, languages) with a document
count each; far more values than the capped facet block of a search response.

- `facet` (required): an aggregatable field; text fields need `.keyword` (`creators.keyword`).
- `query`: scope query, default `*`.
- `filter`: additional Lucene filters.
- `maxValues`: default 50, max 1000.
- `sort`: `count:desc` (default), `value:asc`, `value:desc`.
- `searchProfile`.

```javascript
iFinder.getFacetValues({ facet: 'application.keyword', maxValues: 100 });
// → { facet, values: [{ value: 'PDF', count: 4210 }, ...], hasMore: false }
```

Use it before filtering on a value: casing and spelling are deployment data, so
`application.keyword:pdf` and `application.keyword:PDF` are different queries.

### iFinder.listProfiles

Lists the search profiles the calling user may search:

```javascript
iFinder.listProfiles();
// → { defaultSearchProfile: 'searchprofile-standard', source: 'ifinder',
//     profiles: [{ id: 'searchprofile-standard', name: 'Standard', isDefault: true, isUserDefault: true },
//                { id: 'searchprofile-legal', name: 'Legal', isDefault: false, isUserDefault: false }] }
```

The iFinder public API has no "list my search profiles" endpoint, so the list is read as the user
from iFinder's internal search API (`GET /internal-api/v2/search?action=getconfiguration`), where the
iFinder searchbar gets its profiles. iFinder assigns profiles per application; the list is read for
the installation's `searchProfileApplication`. It is cached per user for five minutes.

- `isDefault` and `defaultSearchProfile` name the profile a call without a profile searches, in the
  order of [Which profile is the default](#which-profile-is-the-default). The installation's
  `defaultSearchProfile` is always listed; `available: false` means the user does not have it.
- `isUserDefault` marks iFinder's own default for the user: their choice in iFinder, else iFinder's
  administrator default.
- When iFinder cannot be asked (`source: 'configured-default'`), only the configured default is
  reported. iFinder 6.9 answers 403 to a user without the feature `fi_ifinder_allow`.
- `allowedSearchProfiles` narrows the list; the default stays.
- In a chat whose profile is fixed, the tool is not offered; called anyway, it returns that one
  profile with `fixed: true`.

### iFinder.discover

One probe over a search profile: document count, top values of the main facets, sample titles, the
field catalog and a ready-to-paste markdown summary.

- `searchProfile` (required).
- `query`: scope query, default `*:*`.
- `facets`: facet fields to probe.
- `sampleSize`: sample documents, default 10.
- `includeFields`: also fetch the field catalog, default `true`.

Run it once against an unfamiliar profile. Its `markdown` field describes the profile in words.

### Using it from an MCP client

Over the MCP gateway the tools are `iFinder_search`, `iFinder_getFields`, and so on; the calling
group must be granted the `ifinder` installation (`permissions.integrations` in `groups.json`).

The `ifinder-search` skill in `contents/skills/` teaches a client the whole surface: query syntax,
the `.keyword` rule, filters versus query terms, facets, paging and the discovery loop, with a field
reference and a query cookbook. Grant it to a group and it is offered over the gateway as an MCP
resource (`ihub://skill/ifinder-search`).

> [!WARNING]
> The skill is a managed default: on every start the server refreshes `contents/skills/ifinder-search/`
> from the shipped files, so local edits are overwritten. To customise it, copy it under another
> skill id.

## User interface

### iFinder Search app

The shipped app `ifinder-search` ("iFinder Search") is the iFinder counterpart of the Web Chat app:
it researches the iFinder index as the signed-in user. It ships enabled and binds the `ifinder`
installation with all seven actions (`"integrations": { "ifinder": { "scopePicker": "menu" } }`), so
users see it only while the installation exists and is enabled. With the `skills` feature on, it
loads the `ifinder-search` skill on demand; otherwise the system prompt carries the essentials.

It handles two kinds of requests:

- **Questions** ("What is the notice period in our supplier contracts?"): the model searches several
  times with different wording and operators, judges hits by title, metadata and teasers, reads only
  the documents it needs, and answers with each statement linked to its document.
- **Document searches** ("show my latest tickets", "presentations about project X from last
  month"): the model builds filters (person, date range, type, source, status) and a sort, and lists
  the matching documents with link, date and relevant fields, without reading them unless asked.

Requests about the user ("my tickets", "documents I wrote") use the user's name and e-mail, which the
system prompt receives through `{{user_name}}` and `{{user_email}}`. iFinder stores names as
`"LASTNAME, Firstname"`, so the model first searches loosely on the last name with a facet on the
matching `.keyword` field (`task.assignee.keyword`, `creators.keyword`, …) and then filters on the
exact value it found.

The research behaviour lives in the system prompt, so you can adapt it, for example to name your
ticket system or your custom `cust.*` fields.

**Links and follow-up questions.** Only the message text of earlier turns is replayed to the model,
not the tool results, so the prompt has the model write every document link as
`[title](deepLink "source › location · id")`. The link title shows as a tooltip (which system and
folder the link opens), and the document id at its end lets a follow-up ("who wrote the second
one?") call `iFinder_getMetadata` or `iFinder_getContent`. A document known only by title is
searched again (`title:"…"`) and matched by its deep link first.

### Choosing the search profile per chat

In every app with iFinder tools, the **+** menu has an iFinder row under **Use in this chat** that
shows the current profile and opens a submenu; a chip under the composer then shows where the next
question goes. The iAssistant is picked the same way. The list is the user's own search profiles
(the same list `iFinder_listProfiles` reads), narrowed to **Offered search profiles** when set.

- The choice is saved with the chat and restored when it is reopened.
- It binds the model: `search`, `getContent`, `getMetadata`, `getFacetValues` and `discover` search
  the picked profile even when the model passes another one, and `listProfiles` is not offered.
- Without a pick, a profile the model names is checked the same way: one the user does not have, or
  one outside the allow-list, is refused with a list of the available profiles.
- The server checks the pick on every turn: a profile the user does not have, or one not on the
  allow-list, refuses the turn (`403 INTEGRATION_SCOPE_NOT_ALLOWED`).
- When iFinder cannot be asked for the list (403 for a user without `fi_ifinder_allow`, or iFinder is
  down), the picker offers the configured default and the allow-list with a short hint.
  A document's preview, download or details then open only in the configured default profile, as
  iHub cannot confirm any other. The profile an app pins or starts in opens too when the request
  names an app the user may use (`?appId=`); iHub's own previews and downloads do not send it yet.
- With **Users may change the search profile** off, or an app's `integrations.ifinder.pinnedScope`,
  the profile is fixed and the picker only shows it.

#### Which profile is the default

The chat picker, the project browser and every tool call that names no profile take the first of:

1. the profile the app pins (`integrations.ifinder.pinnedScope`), or the installation's **Default
   search profile** when **Users may change the search profile** is off. Enforced: the user cannot
   change it. An app whose picker is hidden (`scopePicker: "hidden"`, "No, always use the start
   profile") without a pin starts in its start profile, else the installation's default, never in the
   user's own choice; the model may still name another profile the user may use;
2. the profile the user chose as their default in iFinder, when iFinder lists it and **Offered search
   profiles** offers it. The user's own choice beats every default an admin set; only a pin enforces;
3. the app's own default (`integrations.ifinder.defaultScope`);
4. the installation's **Default search profile**, when the user is offered it;
5. iFinder's administrator default (the first profile marked default in iFinder);
6. the first profile offered.

A profile that is not offered to the user is skipped. The project browser lists without an app, so
step 1 there is the installation's setting only and step 3 does not apply. A tool call, a project lookup, a scheduled
task or a workflow step that names no profile takes the user's choice from the same profile list the
picker reads: when iHub has not cached it for the user (five minutes), it reads it once, and calls
that start at the same time share that one read. So the profile does not depend on whether the user
opened the picker before. Only when the list cannot be read (iFinder down, a user without
`fi_ifinder_allow`, no iFinder token) does the call search the installation's default (or the app's
default, when offered); the search still runs, after at most the list read's **Request timeout**.
A failed read is remembered per user: a 403 for 60 seconds, a 5xx, timeout or network failure for
30 seconds. Meanwhile calls that name no profile search that default without asking again; the
picker and the project browser still ask. A caller that goes away during the read (a closed
download, a stopped run) ends the call without a search.

Runs outside a chat keep a profile too. A [scheduled task](scheduled-tasks.md#where-a-task-searches)
stores the profile (and iAssistant) of the chat it was scheduled from, or the one picked on its form.
A **Find documents** step of a workflow sets one under [**Options → Search profile**](workflow-steps.md#find-documents). Both
are checked as the user running them: a profile they no longer have fails the run with an error
naming it.

### Filters of the project browser

The project browser's filters come from two places:

- **The search profile.** iFinder's search profile names its facets (at most 10), in iFinder's
  search profile settings. iHub has no setting for them. When iHub cannot read them, it shows a
  standard set: source, file type, author, language, folder and modified date.
- **+ Add filter.** Users can add a filter on any field of iFinder's index that the profile does not
  show. The list comes from iFinder's field list (the **Fields** endpoint), read once per iFinder
  address and kept for 10 minutes. It holds fields that iFinder can count values of, and date
  fields, up to 300, by label. A label comes from iFinder's translations (`ifs.filter.<field>`),
  else it is the field name.

The list leaves out the profile's own facets and every field a user should not filter on: fields
that start with `_`, access control fields (`acl…`, `…permission…`, `security…`, `accessInfo`),
iFinder's hints (`…_hint`) and its system fields (`id`, `idHash`, `contentHash`, `schemaVersion`,
`context`, `agentType`, `agentTags`, `agentVersion`). It shows field names, never values, and only to users who may search the
profile. A filter on an added field only narrows the results; iFinder's rights apply as before.

One search takes filters on up to five added fields. iHub checks every field against iFinder's
current list, in the browser's search, in its value lists and in a saved search. When iFinder's
field list cannot be read, **+ Add filter** is not shown and the profile's own filters work as
before. A search or a value list with a filter on a field that is not a profile facet is then
answered `503 SERVICE_UNAVAILABLE` with `Retry-After` (the browser shows that iFinder is not
available, with **Try again**), not as an unknown facet: iHub cannot tell whether iFinder still
offers the field. A saved search with a filter on an added field cannot be read until the list is
back.

### Sources panel

The documents a turn's `iFinder_search`, `iFinder_getMetadata` and `iFinder_getContent` calls found
are listed in the chat's tool activity and in the **Sources** panel under the answer, like the
documents of an iAssistant answer and the pages of a web search (see
[Answer Sources](answer-sources.md)).

- Each document has **Preview (PDF)**, **Download**, **Details**, **Open in App**, **Copy link**,
  and **Add to email** in the Outlook task pane; its title opens the deep link. They are resolved
  with the user's own permissions (`GET /api/sources/ifinder/content|metadata`).
- Documents the answer links to are listed under **Cited in this answer**, numbered like their
  badges in the text; the other hits under **Also considered**. One call lists at most 50 documents.
- Every card names the search profile by its display name, and the header says where the answer
  searched (**Searched in Contracts**) or which iAssistant it asked (**Asked HR assistant**). See
  [Answer Sources → Integration scopes](answer-sources.md#integration-scopes).
- With [chat history](chat-persistence.md) on, the documents are stored with the answer; a
  [shared link](chat-sharing.md) never includes them.

### Passage highlighting in the document preview

Expanding a cited document shows the passages the search returned; each has a magnifier button that
opens the document at that passage. **Preview (PDF)** opens the same viewer with all of the
document's cited passages highlighted. The viewer steps from highlight to highlight (buttons, or
`Enter` / `Shift+Enter`), zooms, downloads, and can filter to one passage.

Both entries appear only for documents with an `ACCESS` link, which
`GET /api/integrations/ifinder/files/:id/content` needs to fetch the PDF rendition iFinder generates.

The preview's text layer differs from the indexed fulltext, so passages are matched on letters and
digits only (Unicode-normalised, case-insensitive):

- Punctuation, spacing, casing and ligatures never prevent a match; any script works.
- Passages across a page break are highlighted on both pages.
- A passage interrupted by a header or footer is split into fragments and highlighted partially.
- Trailing punctuation is not highlighted.
- A passage that is not in the generated PDF opens the preview with "Passage not found".

### Documents without a PDF preview

iFinder cannot turn every document or web page into a PDF. The preview then shows the document's
extracted text, with the cited passages highlighted, and says why there is no PDF. The text is read
with the user's own permissions and cut at one million characters.

Without a text either, the preview gives the reason and offers what can work: **Try again** (only
for a reason that can pass), **Open original** (when the document has a web address) and
**Download**.

| Answer from iFinder | Reason shown |
|---|---|
| `413` | The document is too large for a preview |
| `415` | There is no preview for this file type |
| `403` | You may not open this document, or its source system needs a sign-in |
| `404` | The document was not found |
| `429`, `502`, `503`, `504`, no answer | The preview is not available right now |
| any other failure, such as `500` | The preview could not be created |

Many failed conversions arrive as `500`, whatever the cause; look in the log of iFinder's Access
Service. iHub waits at least 70 seconds for a PDF, also when **Request timeout (ms)** is lower,
because iFinder itself converts for up to 60 seconds.

### Attach from iFinder in a chat

In an app that binds iFinder, **+ → iFinder documents…** opens the iFinder browser of projects over
the chat, titled **Attach from iFinder**. Search a profile or browse its folders, filter, preview
and tick documents, as in a project.

- **Review and attach** lists the picked documents; **Attach n documents** puts them under the
  message box as files. The server reads each original from iFinder with your rights. Up to 20 at
  once; a document already under the message box is marked and left out.
- **Attach this search** attaches no documents. The chat keeps the search itself: its words, its
  filters and its search profile, under a **Name in the chat** you choose. From then on every
  iFinder search of the chat runs only inside it, and the AI ranks inside it with its own words.
  The message box shows the search as **Search in: \<name>** and fixes the search profile; **✕**
  on the chip removes it. A chat holds one search.
- The entry is shown to signed-in users when the app binds iFinder, iFinder is granted to them and
  the selected model takes documents.

How the search narrows the chat:

- The chat stores the search with its settings (`integrationSearches`), not its results. Every
  iFinder search, facet listing and folder listing of the chat adds the search's words and filters
  as filters, checked against the search profile when the AI searches. The search therefore always
  finds what it finds now, with the user's rights.
- One to three plain words must all occur in a document; other words, phrases and operators are
  taken as written in iFinder's query syntax.
- A filter that no longer fits the search profile makes the AI's search fail with a message; the
  chat never searches outside the attached search.
- An app that pins a search profile refuses a search from another profile (403).

The message API takes the same field: `integrationSearches: { "ifinder": { "name": "Framework
contracts", "query": "rahmenvertrag", "searchProfile": "contracts", "filters": [...] } }`, with
`filters` as in a saved search of a project. An empty map `{}` removes the search from the chat.

### Open in iHub

A link such as `/apps?documentId=<id>&integration=ifinder` (the iFinder hit action) opens the app
list with the document waiting. Repeat `documentId` for several documents (up to 20), as iFinder's
action for selected documents does. The apps offered are those that bind the iFinder integration;
the one the user picks receives each **original file** (never iFinder's preview), fetched by the server
with the user's own permissions and attached by reference, whatever the app's upload settings.
Images and audio are fetched in the browser. The installation must be configured and granted to the
user's groups, otherwise the list says so. See
[Auto-Send and URL Parameters](auto-send-feature.md#document-attachment-from-an-integration) and
[Chat and Scheduled-Task Files](chat-files.md#in-the-ui).

## iFinder inside iHub

iHub can show iFinder's own search page: the search field, the results, the filters and the
iAssistant. Users open it with the app **Document search**, which they find among the other apps and
can add to their favourites. The app opens next to the sidebar, so users never leave iHub. iHub
signs them in to iFinder: there is no second sign-in.

**Document search** is not the app **iFinder Search**. **Document search** opens iFinder itself;
**iFinder Search** is a chat that searches iFinder and answers in words.

| Where | What | Needed |
| --- | --- | --- |
| **Admin → Integrations** → iFinder | Turn on **Search page in iHub** (`searchUiEnabled`) | Always |
| iFinder `searchbar.api.cors.whitelist` | iHub's address, for example `https://ihub.example.com`, see [Set up iFinder](#set-up-ifinder) | Always |
| iFinder accepts iHub's tokens from the browser | The OAuth2 resource server, see [Set up iFinder](#set-up-ifinder) | Always |
| **Admin → Groups** → a group → Integrations | Grant the iFinder installation to the groups that may search | Always |
| **Admin → Groups** → a group → Apps | Grant the app **Document search** (`document-search`) to the same groups | Only if the group does not grant all apps |
| **iFinder web UI address** (`searchUiUrl`) | Where iFinder serves its web UI | Only if not at the iFinder base URL |
| **iFinder web UI configuration**, **Complete iFinder web UI configuration** and **iFinder web UI settings** | Another config.json, the whole config.json kept in iHub, or single settings of it | Only to change iFinder's web UI for iHub, see [Settings of iFinder's web UI](#settings-of-ifinders-web-ui) |

How it works:

- iFinder's app bar, buttons and panels stay in the page area next to the iHub sidebar, also when
  the sidebar is collapsed. Only iFinder's dialogs cover the whole window.
- The page loads the web UI from iFinder (`/js/entrypoint.js` and `/configs/config.json`). It
  always matches the iFinder version you run, and iFinder's own configuration and roles apply.
- The web UI calls iFinder's API and loads its translations (`/i18n/`) from the web UI address,
  not from iHub's address.
- The page asks iHub for a token for the signed-in user
  (`POST /api/integrations/ifinder/search-ui/_token`). iHub signs it like the tokens of the
  iFinder tools, but it lives five minutes at most. The page asks for a new one before it expires. With
  the [OIDC token exchange](ifinder-oidc-jwt.md#shared-oidc-provider-token-exchange), the provider
  sets the lifetime.
- The browser calls iFinder directly with that token. iFinder answers only if iHub's address is
  in its CORS whitelist.
- The search is kept in the address (`/apps/document-search?app=app-search&searchTerm=…`), so a reload or a
  shared link opens the same search.

Only signed-in users whose groups grant both the app and the iFinder installation see the app.
Anonymous users never see it: iFinder needs a real user. **Admin → Apps → Document search → Who can
use this app** checks it for one group or user and says what is missing.

To rename the app, change its icon or its place in the list, edit it under **Admin → Apps**, like
any other app. An app file sets `"type": "document-search"`, see [Document search apps](apps.md#document-search-apps).

### Set up iFinder

iFinder needs no code change for the search page. You set two things in iFinder's configuration.
Both are needed because the browser calls iFinder directly from iHub's page.

1. **Allow iHub's address.** Add iHub's origin to `searchbar.api.cors.whitelist`. Write scheme,
   host and port only, without a path: `https://ihub.example.com`, also when iHub runs under
   `/ihub`. `*.example.com` allows every host of that domain. Without the entry, iFinder still
   answers, but the browser drops the answer: the configuration, the searches and the icons fail.
2. **Accept tokens from the browser.** Turn on iFinder's OAuth2 resource server and point it at the
   issuer of iHub's tokens, as in [Configure iFinder](ifinder-oidc-jwt.md#step-2-configure-ifinder):
   `intrafind.security.auth.enable-oauth2-resource-server: true` and
   `spring.security.oauth2.resourceserver.jwt.issuer-uri`. iFinder with the authentication method
   `jwt` accepts them already. If the iFinder tools in iHub work with *JWT signed by iHub* or the
   token exchange, this part is done.

The second point matters twice. Without it, iFinder ignores the token and treats every call as
not signed in. Calls that send data also fail iFinder's CSRF check: it needs a cookie that iHub's
page cannot read, and iFinder skips the check only for calls with a token.

What you do not need:

- **No frame settings.** The page does not use a frame, so iFinder's `X-Frame-Options` and
  `frame-ancestors` do not matter, and browsers that block third-party cookies do not break it.
- **No sign-in for the web UI files.** iFinder serves `/js/entrypoint.js`, `/js/entrypoint.css`,
  `/js/fonts/` and `/assets/` without a sign-in. Everything else carries the user's token.

Check these if they apply to you:

- **A sign-in gateway in front of iFinder.** It must let the files above through without a
  sign-in. It must also pass calls that carry an `Authorization: Bearer` header to iFinder.
- **Links that open iFinder in a new tab.** The new tab has no token from iHub. It needs
  iFinder's own sign-in, as before.

### Settings of iFinder's web UI

The search page starts iFinder's web UI with iFinder's own `configs/config.json`. You can change
that configuration for iHub without changing iFinder. Both settings are under the search page
section of the iFinder installation, once the page is on.

- **iFinder web UI configuration** (`searchUiConfigUrl`) loads another config.json, for example
  `https://ifinder.example.com/configs/ihub-config.json`. Empty loads `/configs/config.json` from
  the web UI address.
- **Complete iFinder web UI configuration** (`searchUiConfig`) keeps the whole config.json in
  iHub. Paste it as JSON, one object as in the file. When it is set, the page starts the web UI with
  it and loads no config.json from iFinder or from the address above. **Save** names the problem
  when the text is not one JSON object.
- **iFinder web UI settings** (`searchUiConfigOverrides`) override single settings of that
  config.json. Write one `key=value` per line. The key is the setting's path in config.json, with
  dots between the names. They also apply on top of a complete configuration.

```text
defaultI18nPath=https://ifinder.example.com/i18n/
ajax.timeout=60000
```

A value in JSON keeps its type: `true`, `60000` or `["a","b"]`. Write `"60000"` for the text.
Anything else is text. These settings win over config.json and over the addresses iHub sets
itself: `ajax.baseUrl` (iFinder's API) and `defaultI18nPath` (the translations) both point at the
web UI address by default. **Save** names a line that is not `key=value`.

### Colours of the search page

By default the search page shows iHub's colours, font and corners, so it looks like the rest of
iHub. You customize it in iHub: change the theme under **Admin → UI Customization → Theme &
styles**, and the search page follows at once. To keep iFinder's own theme, set **Colours of the
search page** to *iFinder's colours* on the iFinder installation (`searchUiColors: "ifinder"`).

With iHub's colours, iHub sets iFinder's theme variables (`--ifs-primary-color` and 27 more) to
its own theme. This is the mapping of [Import your iFinder theme](ui.md#import-your-ifinder-theme),
used the other way round. It changes nothing in iFinder and only applies while the page is open.

Limits:

- **Light mode only.** In dark mode the page keeps iFinder's colours: iFinder has no dark colours.
- **Not every colour.** iHub sets the main colours: primary, text, background, borders, focus,
  links, highlight and the status colours. Some shades, shadows, the date picker and the loading
  placeholders keep iFinder's colours.
- **iFinder themes that force their colours** with `!important` keep them.

### Troubleshooting the search page

| What you see | Cause | Fix |
| --- | --- | --- |
| No app **Document search** | The page is off, the app is not published, or the user's groups do not grant the app or iFinder | Turn on **Search page in iHub**; grant the app and the installation to the user's group |
| "The iFinder search could not be loaded" | iHub cannot load `/js/entrypoint.js` from iFinder | Check **iFinder web UI address** (a plain `https://` address, without `?` or `#`); open the script's address in the browser |
| The page loads, but every search fails | iFinder refuses the cross-origin call | Add iHub's address to `searchbar.api.cors.whitelist` |
| iFinder answers `401` although the resource server is on | iFinder does not trust iHub's token | Check [Authentication](#authentication); the same setup serves the iFinder tools |
| Every search fails with `401` or `403` | iFinder's OAuth2 resource server is off, so it ignores the token | Turn it on, see [Set up iFinder](#set-up-ifinder) |
| Icons are missing | The icon font is blocked: iHub's address is not in the CORS whitelist | Add it to `searchbar.api.cors.whitelist` |
| A content security policy blocks the script | A proxy in front of iHub sets one | Allow scripts and connections to the iFinder address |

### Alternative: iFinder in an iframe app

Instead of the search page, an [iframe app](apps.md#iframe-apps) can show iFinder's complete web
interface in a frame. Prefer the search page: it signs users in through iHub and needs no frame
settings in iFinder. Use the iframe app only when the search page is not available to you, for
example with an older iHub.

| Where | What | Needed |
| --- | --- | --- |
| **Admin → Apps** | An app with `"type": "iframe"` and `iframeConfig.url` = the iFinder URL | Always |
| iFinder Configstore | `intrafind.security.content-security-policy` = `frame-ancestors 'self' <iHub origin>`, then a restart of `if-ifinder-webapp` | Always |
| Browser | The user is already signed in to iFinder | When iFinder signs in with an identity provider such as Microsoft Entra ID |

#### The iframe app

Create the app under **Admin → Apps → New app** or as a file in `contents/apps/`:

```json
{
  "id": "ifinder",
  "type": "iframe",
  "name": { "en": "iFinder", "de": "iFinder" },
  "description": { "en": "Enterprise search", "de": "Unternehmenssuche" },
  "iframeConfig": {
    "url": "https://ifinder.example.com",
    "sandbox": [
      "allow-scripts",
      "allow-same-origin",
      "allow-forms",
      "allow-popups",
      "allow-modals",
      "allow-top-navigation"
    ]
  },
  "enabled": true
}
```

iFinder needs `allow-scripts`, `allow-same-origin` and `allow-forms` to run. `allow-popups` lets
it open documents and previews in a new tab.

#### Allow iHub to frame iFinder

iFinder allows only its own pages to frame it by default.

1. Set the Configstore key `intrafind.security.content-security-policy` so that it keeps `'self'`
   and adds the iHub origin:

   ```yaml
   intrafind:
     security:
       content-security-policy: "frame-ancestors 'self' https://ihub.example.com"
   ```

   The default is `frame-ancestors 'self'`. The key replaces the whole header, so also list every
   other site that already frames iFinder, for example a Microsoft Teams tab.

2. Restart `if-ifinder-webapp`. iFinder reads the key only at startup.

3. Check the header:

   ```bash
   curl -sI https://ifinder.example.com/livez | grep -i -E "content-security-policy|x-frame-options"
   ```

   ```text
   content-security-policy: frame-ancestors 'self' https://ihub.example.com
   x-frame-options: DENY
   ```

   iFinder still sends `X-Frame-Options: DENY`. This does not block the frame: when a response also
   has a `frame-ancestors` policy, current browsers ignore `X-Frame-Options`. The checklist under
   [iframe apps](apps.md#iframe-apps) asks for no `X-Frame-Options: DENY`; for iFinder this header
   can stay.

Points to know:

- **Sign-in method.** iFinder applies the key when it signs users in with OpenID Connect. Framing
  with other iFinder sign-in methods has not been verified.
- **Sign-in inside the frame.** Login pages of identity providers such as Microsoft Entra ID refuse
  to load in a frame. A user who is not yet signed in to iFinder sees an empty frame. Signing in to
  iFinder once in its own browser tab fixes this; the frame then uses the same session.
- **Same site only.** The iFinder session reaches the frame only when iFinder and iHub run on the
  same site, for example `ifinder.example.com` and `ihub.example.com`.
- **No CORS entry needed.** Inside the frame, iFinder calls only its own API. The iframe app does
  not need iHub's address in `searchbar.api.cors.whitelist`; the search page does.

| What you see | Cause | Fix |
| --- | --- | --- |
| The frame stays empty, "refused to connect" | iFinder sends `frame-ancestors 'self'` without the iHub origin | Add the iHub origin to `intrafind.security.content-security-policy` and restart `if-ifinder-webapp` |
| The header did not change after setting the key | `if-ifinder-webapp` was not restarted | Restart it |
| The frame stays empty although the header is right | The user is not signed in to iFinder, and the provider's login page refuses the frame | Sign in to iFinder once in its own tab, then reload iHub |
| A site that framed iFinder before can no longer do it | The new policy lists only `'self'` and iHub | Add that site's origin to the policy |

## iHub inside iFinder

From iFinder 6.9.1, iFinder shows iHub in its own search interface: an **iHub** entry in the app
bar opens iHub in a frame, and a teaser on the start page offers a "Go to iHub" button and optional
shortcut tiles to single apps. iFinder configures the entry, the tiles and who sees them. On the
iHub side, only the sign-in inside the frame may need setting up.

| Where | What | Needed |
| --- | --- | --- |
| iFinder `config.json` | `iHub.url` = the iHub base URL; optional `iHub.apps`, `iHub.openIn`, `iHub.params` | Always |
| iFinder roles | A role with the feature `fi_ihub` ("Enable iHub"), assigned to the users; iFinder 6.9.2 ships it as `ri_ihub` | Always |
| iHub `platform.json` → `embedAuth` | Sign-in in a popup, and the iFinder origin in `allowedHostOrigins` | With OpenID Connect, or when iFinder and iHub are on different sites |
| Reverse proxy in front of iHub | No `X-Frame-Options` or own `frame-ancestors` | Always |

Required versions: iFinder 6.9.1 or later, iHub 5.7.0 or later ([embed mode](embed-mode.md)), and
iHub 5.7.5 or later for the sign-in inside the frame.

### On the iHub side

Whether anything is needed depends on how people sign in to iHub and on where the two run:

| iFinder and iHub | iHub sign-in | What to do |
| --- | --- | --- |
| Same site (`search.example.com`, `ihub.example.com`) | Local or LDAP | Nothing: the `SameSite=Lax` session cookie reaches the frame |
| Same site | OpenID Connect | Switch on `embedAuth`. Without it, only people already signed in to iHub see it; everyone else meets a provider page that refuses to load in the frame |
| Different sites | OpenID Connect | Switch on `embedAuth` |
| Different sites | Local or LDAP | Not supported: the browser drops the cookie. Use OpenID Connect with `embedAuth`, or let iFinder open iHub in a new tab (`iHub.openIn: "external"`) |

Open **Admin → Integrations → iHub in another site**, switch the sign-in on and add the iFinder
origin, or set it in `contents/config/platform.json`:

```json
{
  "embedAuth": {
    "enabled": true,
    "allowedHostOrigins": ["https://ifinder.example.com"]
  }
}
```

While the list is set, iHub sends `Content-Security-Policy: frame-ancestors 'self' <origins>`, so
**every other site that shows iHub in a frame must be on the list too** (an intranet portal, a
Teams tab). People need pop-ups allowed for the iHub address. Details:
[Signing in inside a frame](embed-mode.md#signing-in-inside-a-frame).

From iFinder 6.10, iHub inside iFinder keeps its chat panel and shows iFinder's colours, including
every change an iFinder admin makes. iHub needs no setting for it; you can switch it off under
**Admin → Integrations → iHub in another site**. Details:
[iHub inside iFinder: hosted mode and colours](embed-mode.md#ihub-inside-ifinder-hosted-mode-and-colours).

### On the iFinder side

iFinder reads the integration from its searchbar `config.json` (in Kubernetes the
`if-ifinder-webapp` Helm values, `files."config.json"`). Set single keys: an `"iHub": { … }` block
replaces all of iFinder's defaults, including the parameters that hide iHub's header and sidebar in
the frame.

```json
{
  "iHub.url": "https://ihub.example.com",
  "iHub.params.header": true,
  "iHub.params.sidebar": true,
  "iHub.apps": [
    { "label": "ifs.ihub.chat", "path": "/apps/web-chat" },
    { "label": "IT Support", "path": "/apps/it-support" },
    { "label": "ifs.ihub.email-composer", "path": "/apps/email-composer", "openIn": "external" }
  ],
  "startPage.starterApps": ["ifs-search-starter", "ifs-workspace-starter", "ifs-ihub"]
}
```

| Key | Effect |
| --- | --- |
| `iHub.url` | Required. Base URL of iHub, a path prefix is kept (`https://example.com/ihub`) |
| `iHub.apps[]` | Optional tiles: `label` (an iFinder translation key or plain text), `path` of the iHub app, optional `openIn` and `params`. Without tiles the teaser shows only "Go to iHub" |
| `iHub.openIn` | `internal` (default) opens iHub in the frame, `external` in a new tab; also the default of every tile |
| `iHub.params` | URL parameters for every iHub link, see below |
| `startPage.starterApps` | Must contain `ifs-ihub` when an installation sets its own list, otherwise the teaser is hidden |

The iHub entry and the teaser appear only for users with the `fi_ihub` feature, and only while
`iHub.url` is set. The iFinder searchbar documentation (chapter *Start Page*, section *iHub
Integration*) describes every key.

### What iFinder sends

iFinder builds the frame URL from `iHub.url`, the app's `path` and the parameters, and always adds
`embed=true` last:

```text
https://ihub.example.com/apps/web-chat?sidebar=false&header=false&footer=false&language=de&mode=auto&embed=true
```

- `header`, `footer`, `sidebar` are `false` by default, because the iFinder app bar does the
  navigation. To show iHub's sidebar, set **both** `iHub.params.header` and `iHub.params.sidebar`
  to `true`: in iHub the sidebar is part of the header. These parameters are sent to the frame
  only, never to a new tab.
- `language: "auto"` passes the current iFinder UI language; `mode` is `light`, `dark` or `auto`.
- Per tile, `prefill`, `send`, `model`, `style`, `outfmt`, `history` and `var_*` are passed on as
  described in [Auto-Send and URL Parameters](auto-send-feature.md#parameters).
- iFinder drops any other parameter.
- With `embed=true`, iHub keeps the language, colour mode and layout of the frame in the browser
  tab only ([Embed Mode](embed-mode.md)), so people who also open iHub directly keep their own
  settings.

### Troubleshooting the frame

| Symptom | Cause | Fix |
| --- | --- | --- |
| No iHub entry in iFinder | `iHub.url` not set, or the user has no role with `fi_ihub` | Configure both in iFinder |
| The frame stays empty, "refused to connect" | `frame-ancestors` or `X-Frame-Options` from iHub or the proxy | Add the iFinder origin to `embedAuth.allowedHostOrigins`; remove proxy frame headers |
| Sign-in loops or the provider page fails in the frame | OpenID Connect without `embedAuth`, or local/LDAP sign-in across sites | Switch on `embedAuth`; allow pop-ups for iHub |
| Another portal can no longer show iHub | `allowedHostOrigins` now limits who may frame iHub | Add that origin |
| `sidebar: true` shows no sidebar | The sidebar needs the header | Set `iHub.params.header: true` as well |
| iHub shows its header and sidebar unasked | iFinder sets a whole `"iHub"` or `"iHub.params"` object | Set single keys in iFinder |

## Corpus workflows

Three shipped workflows read many documents from iFinder, with the rights of the person who starts
them:

- **Law consultation: statements in iFinder** (`law-consultation-ifinder`) finds the
  statements on a draft law and extracts every demanded change with a verbatim quote.
- **Report from all matching iFinder documents** (`corpus-analysis`) reads every document on
  your question and writes one entry per document.
- **[Find overpaid supplier invoices](money-finder.md)** (`money-finder`) compares contracts and
  invoices with a payment export. It reads up to 1,000 documents per search.

They first collect the matching documents and then load one document at a time, so a consultation
with hundreds of statements does not hit the upload limit of a chat. Start them from **Workflows**
or in a chat with `@`, and give the focus or question. The search profile is optional. **Find overpaid supplier invoices**
starts only from **Workflows**.
See [Workflows → Shipped workflows](workflows.md#shipped-workflows).

The memory file section `## iFinder corpus map`, which the old `stellungnahmen-review-ifinder` read,
is no longer used.

## Security

- Every call runs as the signed-in user; iFinder enforces document permissions. There is no service
  account and anonymous users are refused.
- Tokens are short-lived (**Token lifetime**, default one hour; shorten it for production, for
  example `1800`).
- Prefer the keyless mode: there is no private key to store, distribute or rotate. With the legacy
  key, keep it in a credential or the environment, never in a file under version control, and rotate
  it (see [Legacy: manual key exchange](ifinder-oidc-jwt.md#legacy-manual-key-exchange)).
- Use HTTPS for iFinder. A private CA goes into `ssl.domainWhitelist`, never a global TLS bypass.
- Limit who can edit the installation (admins) and who may use it (`permissions.integrations`).
- Long documents are cut at `maxLength`.

### Document ids

iHub accepts every document id iFinder can index, also ids with spaces, quotes, brackets, `:`, `*`
or `\`. Such ids come from the iFinder Indexing API (custom ids) and from sources such as Confluence
Data Center. An id is refused with `400` (*Invalid document id: …*) only when it

- is empty, only spaces, or longer than 1,024 characters,
- holds a control character (a line break, a tab, U+0000-U+001F, U+007F-U+009F), a line or paragraph
  separator (U+2028, U+2029), an invisible format character (bidi controls such as U+202E or U+2066,
  zero-width characters such as U+200B, the byte order mark U+FEFF) or broken Unicode (a lone
  surrogate), or
- is `.` or `..`.

Spaces around an id are part of it: iHub never trims an id, so the picker looks up and stores the
same id.

An id is never put into a query as it is. iHub looks a document up with `_id:"<id>"`, the id quoted
and every query character in it escaped with `\`, exactly as iFinder's own server looks a document
up by id. So an id such as `a" OR *:*` finds the document with that id and no other. Where an id
goes into a URL it is URL-encoded. Every lookup also checks that the hit iFinder returns is the
document asked for.

The text of a document (`getContent`, a project's iFinder items) comes from iFinder's document API.
Up to iFinder 6.9 that API puts the id into its own query without escaping it, so it may not find a
document whose id holds spaces or query characters, or may find another one. iHub takes the answer
only when it names the id asked for; otherwise it answers *Document not found* (`404`) and never
shows another document's text. A server in front of iFinder (Tomcat, Spring Security) can also refuse
an id with `/`, `\` or `%` in the URL path, which iHub then reports as not found. Details, metadata
and the download use iHub's own escaped search and work with every release.

Whether a failure is a `404`, a `403` or a `500` is decided where it happens, never from the text of
the message, so an id such as `report not found` or `q3 timeout memo` does not change it. Log lines
name the status and the kind of a failure, never the document id.

## Troubleshooting

Start with **Test** on the installation (see [Testing the connection](#testing-the-connection)). The
two classic failures:

- **iFinder answers 500.** The request reached iFinder, so the cause is on its side, most often that
  iFinder cannot reach iHub's JWKS URL. Check the **Issuer reachable** step: an issuer of
  `localhost` or a single-label hostname can never work. Set the externally reachable URL under
  **Admin → Authentication → OAuth Server** and check it from the iFinder host with `curl`.
- **iFinder answers 401 with an empty body.** The diagnostics print the claims sent (`sub`, `iss`,
  `aud`, `alg`, `kid`) and any `WWW-Authenticate` header. Usual causes: an issuer that does not match
  exactly (a trailing slash is enough), a `kid` not in the JWKS, a subject in the wrong format, clock
  skew, or iFinder not configured to trust iHub at all.

| Message | Cause | Fix |
| --- | --- | --- |
| *iFinder access requires authenticated user* / *iFinder JWT requires authenticated user* | The user is anonymous | Sign in; check the authentication mode and session |
| *iFinder JWT subject could not be resolved: "JWT Subject Field" is set to …* | The user lacks the attribute **User identity sent to iFinder** names | Pick an attribute the user has, or supply it from the auth provider (for LDAP `domain\username`, the provider's **Domain** field) |
| *iFinder private key not configured* | Legacy mode without a key | Pick a **Private key** credential, set `IFINDER_PRIVATE_KEY`, or tick **Sign with iHub's OIDC key pair** |
| *iFinder private key must be in PEM format* | The key does not start with `-----BEGIN` | Paste the full PEM, including the `BEGIN`/`END` lines |
| *iFinder authentication failed. Please check JWT configuration.* | Token generation or validation failed | Run **Test**; check the key matches the public key in iFinder, the algorithm matches the key type (RS\* for RSA, ES\* for EC), and the issuer, audience and scope |
| *iFinder request timed out. Please try again.* | Network or slow iFinder | Raise **Request timeout (ms)**; check connectivity |
| *Document not found: …* | Wrong id, or the user lacks access | Search for the document and use the hit's `id`; check permissions in iFinder |
| `400` *Invalid document id: …* | The id is empty, only spaces, over 1,024 characters, holds a control, line-separator or invisible format character or broken Unicode, or is `.` or `..` (see [Document ids](#document-ids)) | Pass the hit's `id` as iFinder returns it, without line breaks or invisible characters added |
| `403 INTEGRATION_SCOPE_NOT_ALLOWED` | Search profile not available to the user or not on the allow-list; on a document's preview, download or details also a profile other than the pinned one, or any profile but the default when iHub cannot read the user's profiles (`details.available` lists the ones the user may ask for) | Check **Offered search profiles** and the user's profiles in iFinder; give users `fi_ifinder_allow` so iHub can read their profiles |
| `403 INTEGRATION_NOT_GRANTED` from a project's iFinder browser (when iFinder is configured; otherwise it returns `404 INTEGRATION_NOT_CONFIGURED` to everyone) or when adding an iFinder item; iFinder items of a project listed as unavailable (`SOURCE_FORBIDDEN`) | The user's groups do not grant the iFinder integration | Add `*`, `ifinder` or `com.intrafind/ifinder` to the group's **Integrations** permission |
| `400 VALIDATION_FAILED` with `errors[0].pointer: "/q"` in the project browser's search (`errors[0].code: QUERY_SYNTAX`; `"/filters"` when the browser searched without a query) | iFinder cannot parse the search query | Fix the query syntax (unbalanced quotes or parentheses, a bad field name) |
| `400 VALIDATION_FAILED` with `errors[].code: UNKNOWN_FACET` in the project browser's search | A filter names a facet the search profile does not have (any more), and iFinder's field list does not offer the field for **+ Add filter** either | Reload the browser: it reads the profile's facets and the field list again |
| `400 VALIDATION_FAILED` with `errors[].code: TOO_MANY_ADDED_FIELDS` in the project browser's search | The filters name more than five fields that are not facets of the search profile | Remove an added filter group; the browser itself adds no more than five |
| `400 INVALID_CURSOR` in the project browser's search | The "more hits" position belongs to another search or another user, or the search changed in between | Search again from the first page |
| `400 VALIDATION_FAILED` with `errors[].code: NOT_WITH_DOCUMENT_IDS` in the project browser's search | The request restores a stored selection (`documentIds`) and also sends search terms, filters, a sort order or a page position; a restore takes none of them | Send the restore with `documentIds` alone (`profileId`, `projectId` and `lang` may come with it) |
| `400 VALIDATION_FAILED` with `errors[].pointer: "/documentIds/<n>"` in the project browser's search | A stored document id breaks the id rule (whitespace, quotes, backslashes, parentheses, `\|`, control characters, more than 1024 characters) or is listed twice; `"/documentIds"` for none or more than 200 | Discard the stored selection and select the documents again |
| `404 NOT_FOUND` in the project browser's search | The project the browser marks hits for does not exist, or the user may not use it | Open the browser from a project the user may use |
| `429 RATE_LIMITED` / `503 SERVICE_UNAVAILABLE` with `Retry-After` | iFinder is busy or not available; iHub passes on iFinder's `Retry-After` (5 seconds when iFinder sends none). In the project browser also a filter (or value list) on a field added with **+ Add filter** while iFinder's field list cannot be read | Try again after that time; check iFinder's load and its **Fields** endpoint |
| `502 UPSTREAM_ERROR` (`details.reason`: `upstream`, `unreachable`, `tls`, `unreadable`) / `504 TIMEOUT` | iFinder failed with another status, could not be reached, refused the certificate, sent an unreadable answer, or did not answer in time. A project's iFinder browser waits at most 10 seconds, also for the user's profile list: a list cut off then is a `504`, not the configured default | Run **Test**; for `tls` check the SSL whitelist; for `504` check iFinder's load. Raising **Request timeout (ms)** helps a chat, but not the browser beyond 10 seconds |
| A project's iFinder item is unavailable: `SOURCE_GONE`, `SOURCE_FORBIDDEN`, `INTEGRATION_SCOPE_NOT_ALLOWED`, `SOURCE_TIMEOUT` or `SOURCE_FAILED` | iFinder answered 404, refused (401/403), the item's stored search profile is not available to the reader, iFinder did not answer in time, or failed otherwise. A saved search without matches is not an error: it reads as empty | Check the document and the profile in iFinder; `ihub.projects.items.unreadable` counts these by reason |
| A project's saved iFinder search is unavailable with *The filters of this iFinder search no longer fit its search profile* (`INVALID_REF`, counted as `failed` in `ihub.projects.items.unreadable`); adding one is refused with `400 INVALID_REF` | A stored filter names a facet the search profile does not have (any more), or has the wrong shape for it | Open the item with **Edit search**, remove the filter, and save; see [Projects → Saved iFinder searches](projects.md#saved-ifinder-searches) |
| A user's profile list reads as refused for a minute after a fix in iFinder | iHub remembers iFinder's 403 on the profile list for 60 seconds | Wait a minute, or restart to clear it |
| Search returns nothing for a filter | Filter on a field without `.keyword`, or wrong casing of a value | Use `getFields` and `getFacetValues` |
| *iFinder requires sign-in via …* and other token-exchange messages | Token exchange mode | See [Token exchange errors](ifinder-oidc-jwt.md#token-exchange-errors) |
| *Tool 'iassistant__ask' not found* | iAssistant installation missing, disabled or not bound | Check the installation is enabled, the app binds it with `ask`, and the user's group may use it |
| iAssistant model not found | `iassistant-conversation` missing or disabled | Make sure `contents/models/iassistant-conversation.json` exists with `"enabled": true` |

To follow a request in the server log, raise `logging.level` to `debug` and look for entries of
component `IFinderService` ("Searching in profile", with the length of the search terms; "Fetching content for document", with `operation: content`) and
`iFinderJwt` ("Generating iFinder JWT", with the user id, scope and issuer; "iFinder JWT payload and
sign options"). A failed search is logged as an error ("Error fetching search results") with the
HTTP status iFinder answered; a failed document read ("Content fetch error") with
the status or the network error code.

Every response carries an `X-Request-Id` header, and every error body the same id as `requestId`.
Ask a user for it, then search the server log for that `requestId`.

The log never holds the search terms, the body of an iFinder error answer, the JWT subject (the
user's e-mail or login name) or a document id: match a log entry to a user by the user id, and to a
document by its time. Outgoing requests are logged by component `HttpConfig` with the host only,
never the path or query string, and a request that fails before an answer reads
`request to <host> failed, reason: <code>`. To see what a user searched for, reproduce the search
in iFinder with the same profile. The connection diagnostics (**Test**) still print the claims sent,
`sub` included, because an administrator runs them on purpose. See
[Logging](logging.md#what-the-server-logs-about-outgoing-requests-and-ifinder) for the full list.

## Quick reference

### Query cheat sheet

| Task | Write |
| --- | --- |
| Words, ranked | `query: "annual report"` |
| Exact phrase | `query: '"annual report"'` |
| One field | `query: 'title:budget'` |
| Exact value | `filter: ['creators.keyword:"DOE, John"']` |
| Date range | `filter: ['modificationDate:[2026-01-01 TO *]']` |
| Everything | `query: "*"` |
| Newest first | `sort: ["modificationDate:desc"]` |
| Value distribution | `returnFacets: ["sourceName.keyword"]` |
| Page 2 of 50 | `maxResults: 50, from: 50` |

Plain field name = analysed, for ranked matching; `.keyword` = exact value, for filters, facets and
sorting. `title`, `content`, `url` and `subject` have no `.keyword`.

### IntraFind operators

| Operator | Does |
| --- | --- |
| `MODE/e&Müller` | Exact: no lemma, compound or diacritic loosening |
| `MODE/c&Bundesligaspiel` | Decompound: also matches documents saying just "Liga" |
| `THES/&Stiefel` | Expand with thesaurus synonyms, broader and narrower terms |
| `ENTITY/PERS` | Any person name; also `LOC`, `ORG`, `EMAIL`, `PHONE` |
| `NEAR/S(vertrag kündigung)` | Both terms in one sentence (`P` paragraph, `5` within 5 tokens) |
| `UNIT/>=(5 kg)` | A weight over 5 kg written in the text, units converted |
| `DATE/>=(2026-01-01)` | A date in the text, however it is written |
| `NUMBER/[10 TO 100]` | A number in that range in the text |
| `OR/2(a b c d)` | OR group where at least 2 clauses must match |

### Setup checklist

1. Authentication set up on both sides ([iFinder Authentication](ifinder-oidc-jwt.md)).
2. iFinder installed with base URL, authentication, subject field and default profile; **Test**
   green.
3. Installation granted to the right groups.
4. Apps bind `ifinder` (and `iassistant`), or use the shipped **iFinder Search** app.
5. iAssistant installed on `ifinder`, `iassistant-conversation` model enabled, **Test** green.
6. Optional, the search page in iHub: **Search page in iHub** on, iHub's address in iFinder's
   `searchbar.api.cors.whitelist`, and iFinder's OAuth2 resource server on
   ([Set up iFinder](#set-up-ifinder)).
