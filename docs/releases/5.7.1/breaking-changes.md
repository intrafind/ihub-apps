# Breaking Changes — 5.7.1

## Upgrade checklist

**For:** admins · operators

5.7 changes a lot under the hood: tools became integrations, and the API has one consistent
format. Most installations need only a few of the steps below. Go through the lists, skip the
lines that do not apply to you, and open the linked entry for the details.

### Before you upgrade

| Check                                                                                                         | Affects you if                                                             |
| ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [Upgrade to a 5.3.x release first](#upgrade-installations-older-than-5-3-0-cannot-be-upgraded-directly)          | you run a release older than 5.3.0                                         |
| [A working storage provider is required](#server-a-working-storage-provider-is-required-to-start)             | you configured a storage provider or run several server instances          |
| [Update deployments that write integration settings](#integrations-every-connected-system-is-an-installed-integration) | Helm values, templates or scripts write the old files or variables  |
| [Move custom tools to integrations](#admin-the-tools-page-is-gone-and-custom-tools-became-integrations)        | you created tools under **Admin → Tools** or write `contents/tools/`       |
| [Update storage sign-in addresses](#integrations-apps-bind-storage-providers-and-each-is-an-installation)       | you use Office 365, Google Drive or Nextcloud under a base path            |
| [Give a group called admin Admin Access](#groups-a-group-named-admin-no-longer-grants-admin-rights)                       | a group has the ID `admin`                                                 |
| [Check the default groups and their inheritance](#groups-the-default-groups-always-exist-and-inherit-in-a-chain)                     | you deleted a default group, or it has no inherits                                     |
| [Allow internal addresses you need](#integrations-mcp-a2a-and-http-calls-block-more-internal-addresses)        | a connected system uses a newly blocked address, such as Tailscale         |
| [Switch MCP clients away from SSE](#mcp-gateway-the-legacy-sse-transport-is-removed)                           | an MCP client connects to iHub's gateway over SSE                          |
| [Register OAuth clients for client credentials](#oauth-only-clients-registered-for-it-get-client-credentials-tokens) | a client fetches tokens with client credentials                      |
| [Give OAuth clients explicit lists](#oauth-a-client-credentials-client-with-empty-lists-gets-no-access)        | scripts create OAuth clients without app, model or prompt lists            |
| [Update old configuration formats](#server-old-configuration-formats-are-no-longer-read)                       | you anonymise IP addresses by variable or use the Usage CSV export         |
| [Check the telemetry route through the proxy](#telemetry-opentelemetry-export-now-goes-through-the-outbound-proxy) | you use an outbound proxy and an internal OTLP collector              |
| Update scripts and integrations that call the API: [errors](#api-errors-use-the-standard-problem-format), [paths](#api-operations-are-path-segments-that-start-with-an-underscore), [lists](#api-every-list-returns-items-and-pages-with-limit-and-cursor), [responses](#api-success-is-the-status-code-and-a-resource-is-returned-as-itself), [connecting integrations](#api-integrations-connect-through-one-set-of-routes-and-one-error-code), [removed endpoints](#api-endpoints-that-nothing-in-ihub-used-are-removed), [admin saves](#admin-api-platform-saves-keep-secrets-that-are-left-out), [lock-out refusals](#admin-api-changes-that-lock-administrators-out-are-refused), [chat stream](#api-the-chat-stream-says-where-a-tool-looked-with-activityorigin), [run events](#runs-events-of-finished-chat-answers-are-deleted-after-15-minutes), [OIDC token](#sign-in-the-oidc-return-address-no-longer-carries-the-session-token) | your own code calls iHub's API |

### After you upgrade

| Check                                                                                                          | Affects you if                                                            |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| [Install and grant a web search engine](#web-search-search-engines-are-integrations-you-install-and-grant)       | apps use Brave, Staan or Qwant web search                                 |
| [Bind integrations to apps and workflows](#apps-and-workflows-tools-come-only-from-bound-integrations)           | apps, workflows or groups list tools by name                              |
| [Grant iFinder to iAssistant groups](#integrations-ifinder-documents-in-chats-need-the-ifinder-grant)            | a group may use the iAssistant but not iFinder                            |
| [Declare custom web search tools](#tools-the-chat-shows-a-web-search-only-when-the-tool-declares-one)            | a custom integration or MCP server searches the web                       |
| [Set up group lookup for Windows sign-in](#sign-in-ntlm-settings-that-never-took-effect-are-removed)             | you expected NTLM users to get their groups from LDAP                     |
| [Check the short link allowlist](#short-links-allowed-websites-come-from-the-ssrf-allowlist)                     | users create short links                                                  |
| [Start paused workflow runs again](#workflows-paused-runs-must-be-started-again-after-the-upgrade)               | runs wait for a person's answer during the upgrade                        |
| [Read `input` in workflows](#workflows-the-run-dialog-sends-its-message-as-input)                                | a workflow reads the run dialog's text as `message`                       |
| [Update iFinder field names](#ifinder-search-results-no-longer-repeat-old-field-names)                           | prompts or workflows read `source`, `breadcrumbs` or `extension`          |
| [Move a private registry's files](#marketplace-downloads-stay-on-the-registry-s-host-or-public-addresses)        | a private registry serves files from another internal host               |
| [Fix dashboards that sum per-worker gauges](#telemetry-active-users-chats-and-projects-count-once-per-pod)       | a dashboard adds up active users, chats or projects across workers        |
| [Use the integration file routes](#api-documents-from-integrations-use-the-integration-file-routes)              | your code reads `/api/sources/…` or builds "Open in iHub" links            |
| [Stop using an admin's key for other users' data](#security-api-keys-and-agents-no-longer-count-as-administrators) | a script reads other users' runs or artifacts with an admin's API key   |

### Recommended

| Check                                                                                                          | Affects you if                                                  |
| -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| [Tell users about the AI confirmation](#chat-users-confirm-the-use-of-ai-once-before-their-next-message)         | always: every user confirms once before their next message      |
| [Review who may use each integration](#integrations-who-may-use-an-integration-is-set-on-the-groups)             | you use people directories or storage providers                  |
| [Check the LDAP browser grant](#integrations-the-ldap-browser-is-its-own-integration)                            | a people directory had the LDAP browser on                      |
| [Review what the MCP gateway offers](#mcp-gateway-it-offers-every-integration-a-user-s-groups-may-use)            | MCP clients connect to iHub's gateway                           |
| [Check model rate limits](#server-rate-limits-count-per-user-and-models-take-25-calls-at-once)                   | a model runs on a small backend or a key with a low limit       |
| [Keep artifact previews offline](#artifacts-previews-load-libraries-from-three-public-cdns)                      | browsers must not contact public servers                        |
| [Replace items from iHub Examples](#marketplace-the-ihub-examples-registry-is-removed)                           | you installed items from the **iHub Examples** registry         |
| [Keep chat files that answer records point to](#answer-records-keep-a-reference-to-uploads-not-a-copy)           | you keep answer records as proof                                |

### No action — users or admins may notice

[Usage counters start from zero](#usage-limits-counters-start-from-zero-after-the-upgrade) ·
[personal sign-ins from before 5.4.16 are deleted](#integrations-personal-sign-ins-stored-before-5-4-16-are-deleted) ·
[some tools ask for approval](#tool-approval-some-tools-ask-in-the-chat-after-the-upgrade) ·
[upload types accept their whole category](#apps-upload-types-accept-every-format-of-their-category) ·
[exports leave out attached file contents](#chat-exported-chats-no-longer-contain-the-contents-of-attached-files) ·
[higher project limits](#projects-higher-default-limits-of-100-items-and-500-mb) ·
[50 tool rounds per answer](#chat-one-answer-may-use-up-to-50-tool-rounds) ·
[sender icons are gone](#chat-sender-icons-are-gone-and-their-settings-have-no-effect) ·
[the documentation website moved into the admin area](#admin-the-documentation-website-is-no-longer-part-of-the-installation) ·
[Windows sign-in starts a session](#sign-in-windows-sign-in-always-starts-an-ihub-session) ·
[the Negotiate setting is removed](#windows-sign-in-the-negotiate-setting-is-removed) ·
[workers follow the container's memory](#server-the-number-of-workers-follows-the-container-s-memory-limit) ·
[files are read with a time limit](#projects-documents-converted-at-once-is-removed-and-files-time-out)

## Chat: users confirm the use of AI once before their next message

**For:** users · admins · **Action:** recommended

After the upgrade, iHub asks you once to confirm a short notice about using AI. It asks at your
next chat message. Select **Confirm and send**, and iHub sends the message.

![The Confirm your use of AI dialog with the notice text, Cancel and Confirm and send](../../assets/screenshots/releases/chat-ai-use-confirmation.png)

**Affects you if:** people chat with iHub in the browser, Teams, the Outlook add-in, the browser
extension or the Nextcloud embed. Anonymous visitors are asked too.

The confirmation is on by default. Until a user confirms, iHub sends no message and starts no
workflow or agent run. Outlook add-in, browser extension and Nextcloud embed users are now asked
too. API keys, MCP, A2A and the OpenAI-compatible API are not affected.

**What to do:**

1. Before upgrading, tell your users. Change the text or add a policy link under **Admin → EU AI
   Act → AI acknowledgement**.
2. To roll it out gradually, turn off **Ask users to confirm their use of AI** before upgrading.
3. Custom clients that chat with a user session handle `428 AI_ACKNOWLEDGEMENT_REQUIRED`: confirm
   with `POST /api/eu-ai-act/acknowledgements/me`, then send again.

**If you do nothing:** every user sees the dialog once, at their next message.
**Configure:** `aiAcknowledgement.enabled`; `aiAcknowledgement.enforce: false` only asks, without
blocking.
**Learn more:** [EU AI Act → AI-use acknowledgement](../../ai-act.md#ai-use-acknowledgement)

## Chat: exported chats no longer contain the contents of attached files

**For:** users · developers · **Action:** none — behaviour changes

When you export a chat as JSON or JSONL (**Export** in the chat menu), the file now lists attached
files by name, type and size, but not their contents. Before, an export could hold the full text of
a document and the data of images and sound files. Exports were much larger than the conversation
and could carry a confidential document.

**Affects you if:** you or a script read the contents of attached files out of a JSON or JSONL
export.

**What to do:** read the contents from the chat's files instead:
`GET /api/chats/{chatId}/files/{fileId}?format=text`.

**If you do nothing:** exports contain no file contents. There is no option to bring them back.
**For developers:** an exported message has its text and `attachments`, one entry per file with
`id`, `kind` (`document`, `image` or `audio`), `name`, `mimeType` and `bytes`. `fileData`,
`imageData` and `audioData` are no longer exported.

## Upgrade: installations older than 5.3.0 cannot be upgraded directly

**For:** admins · operators · **Action:** required before upgrading, only if you run a release older
than 5.3.0

**Affects you if:** your installation runs a release older than 5.3.0, or its `contents/` folder has
a configuration but no migration history.

This release can no longer convert configurations from before release 5.3.0. The server does not
start such an installation. It stops with this error:

> This installation is older than the oldest supported version and cannot be migrated directly

The server changes and writes nothing when it stops. Installations on 5.3.0 or newer start as
before. New installations are not affected.

**What to do:**

1. Upgrade to a 5.3.x release first.
2. Start it once, so that it converts the configuration.
3. Then upgrade to this release.

**If you do nothing:** the server does not start.
**Learn more:** [Configuration migrations → Baseline](../../configuration-migrations.md#baseline-squashed-migrations)

## Integrations: every connected system is an installed integration

**For:** admins · **Action:** required before upgrading, only if scripts or deployments write the old
files

Every connected system is now an installed integration under **Admin → Integrations**
(**Admin → Integrationen**): iFinder, iAssistant, MCP servers, A2A agents, web search, Jira, Entra
ID, people directories, Office 365, Google Drive and Nextcloud. The upgrade moves your settings.

![The Integrations page with the Installed tab and the installed integrations grouped by kind](../../assets/screenshots/admin-integrations.png)

**Affects you if:** Helm values, templates or scripts write the old files or `platform.json`
blocks, or set `IHUB_PLATFORM__I_FINDER__*` or `IHUB_PLATFORM__I_ASSISTANT__*` variables.

The old files are deleted, and the former admin pages are gone. `platform.json` no longer accepts
the blocks `iFinder`, `iAssistant`, `jira` and `cloudStorage`, so an older backup fails validation
until you remove them.

**What to do:**

1. Before upgrading, change deployments to write `contents/config/integrations.json`. Each
   system's page lists the fields.
2. After the upgrade, read the log warnings. An item whose id was taken stays in a
   `*.unmigrated.json` file; install it under a free id and bind it to its apps.

**If you do nothing:** settings written to the old places have no effect.
**Also removed:** `mcpServers.json`, `a2aAgents.json`, `peopleDirectories.json`, the web search
entries of `providers.json`, the tool files `iFinder.json` and `entraPeopleSearch.json`, the Jira
tool file and the app field `requiredIntegrations`. Variables `IHUB_PLATFORM__I_FINDER__*` and
`IHUB_PLATFORM__I_ASSISTANT__*` are read once by the upgrade; `IFINDER_API_URL`,
`IFINDER_PRIVATE_KEY` and the `AZURE_*` variables of Entra ID still work. Admin API:
`/api/admin/mcp/servers`, `/api/admin/mcp/{catalog,status,tools,test}`, `/api/admin/a2a/agents`,
`/api/admin/a2a/{test,status,skills}`, `/api/admin/people-directories`,
`/api/admin/people-directories/{presets,test}`,
`POST /api/admin/integrations/{ifinder,iassistant}/_test` and
`POST /api/admin/providers/{id}/websearch-test`. Use `/api/admin/integrations/catalog` and
`/api/admin/integrations/installed`; the MCP gateway is unchanged.
**Learn more:** [Integrations](../../integrations.md), [MCP integration](../../mcp-integration.md),
[People directory search](../../people-directory-search.md)

## Web search: search engines are integrations you install and grant

**For:** admins · **Action:** required after upgrading, only if apps search the web with models that
do not search on their own

**Affects you if:** apps use Brave, Staan or Qwant web search.

Web search engines are now installed integrations. The upgrade installs Brave or Staan where a key
was set, and Qwant where it was reachable. New installations ship no engine. Google, OpenAI and
Anthropic models search on their own.

- **Auto** takes the first engine the user may use: Brave, Staan, Qwant, then any other.
- A named engine that is missing, off or not granted means no web search. iHub never takes another.
- Users need a group grant for an engine, but not for search by the model itself.
- The shipped workflows `claude-style-agent` and `research-assistant` search only while Brave is
  installed, on and granted.

**What to do:**

1. After the upgrade, check the **Web search** group of **Admin → Integrations**. The log says
   why each engine was installed or left out.
2. Install an engine if other models should search too.

**If you do nothing:** apps search only with models that search on their own.
**Configure:** `websearch.provider` (`auto` or an installation id); `websearch.required: true` hides
the app without its engine. `BRAVE_SEARCH_API_KEY` and `STAAN_API_KEY` still work.
**Learn more:** [Web tools → How provider resolution works](../../web-tools.md#how-provider-resolution-works)

## Integrations: who may use an integration is set on the groups

**For:** admins · **Action:** recommended

**Affects you if:** you use people directories or storage providers, or you create groups.

Before, a people directory and a storage provider each had their own list of groups. Now each group
says which integrations its members may use, under **Admin → Groups →** a group **→ Permissions →
Integrations**.

![The Integrations permission of a group, with All integrations granted](../../assets/screenshots/releases/groups-integrations-grant.png)

- The upgrade gives every group what it could use before. A group that could use every installation
  gets **All integrations**, which also covers later ones.
- A new group grants no integration until you select some. Its members keep what their other groups
  grant; the shipped `authenticated` group grants all.
- Users no longer see or reach storage providers their groups do not grant.
- An OAuth client without a user may use the integrations that its allowed apps bind.

**What to do:**

1. After the upgrade, check the grants under **Admin → Groups**.
2. Read the server log for groups the upgrade could not find. These groups exist only outside
   `groups.json`. Create them and grant their integrations.

**If you do nothing:** members of groups that exist only outside `groups.json` lose access to the
directories and storage providers those groups had.
**Configure:** `groups.json` → `permissions.integrations`.
**Learn more:** [Integrations → Who may use an integration](../../integrations.md#who-may-use-an-integration)

## Integrations: the LDAP browser is its own integration

**For:** admins · **Action:** recommended

**Affects you if:** a people directory had the LDAP browser switched on.

The admin LDAP browser is now its own integration, **LDAP browser**, which uses a directory's
connection. The upgrade creates one per directory, named `<directory id>-browser`.

- Who may browse is the browser's grant on the groups. The upgrade grants it to the former browser
  groups, or to `admins` when there were none.
- Groups with all integrations (`*`) may use the browser too. With the shipped groups, that is every
  signed-in user who can open an app that binds the browser.
- Tool ids change from `<directory id>__browse_*` to `<browser id>__browse_*`. The upgrade rewrites
  apps and group grants; `ldapBrowse` selects nothing any more.

**What to do:**

1. After the upgrade, read the log for the groups the browser is now open to.
2. Under **Admin → Groups**, give groups that should not browse a list instead of **All
   integrations**. Or limit the LDAP browser app to admin groups.

**If you do nothing:** signed-in users who can open an app that binds the browser can browse the
directory.
**Also removed:** the directory fields `browse`, `browseGroups`, `browseBase`, `browseMaxResults`,
`browseBindMode`, `browseBindDn`, `browseBindPasswordRef`, `browseDenyAttributes` and
`browse.groups`.
**Learn more:** [People directory search → LDAP browser](../../people-directory-search.md#ldap-browser-for-admins)

## Admin: the Tools page is gone and custom tools became integrations

**For:** admins · **Action:** required before upgrading, only if scripts call the tools API or write
tool files

**Affects you if:** you created tools under **Admin → Tools**, or your deployment writes tool files
into `contents/tools/`.

**Admin → Tools** is removed, and iHub no longer reads `contents/tools/`. The upgrade turns each tool
you created into a custom integration that keeps the tool id. Change them with **Edit in builder**
under **Admin → Integrations**.

- iHub's own tools, such as `ask_user` and the scheduled-task tools, are actions of the **iHub**
  integration. Switch them off there. This integration cannot be removed or switched off.
- The project knowledge tools can no longer be switched off.
- The settings `passthrough`, `concurrency` and `requestDelayMs` are not carried over.
- A tool file the upgrade cannot convert stays with a warning and has no effect.

**What to do:**

1. Before upgrading, change scripts to the builder routes. Build tools your deployment writes as
   files with **Add manually**.
2. After the upgrade, review the **Custom** group of **Admin → Integrations** and the log.

**If you do nothing:** scripts get `404`, and tool files have no effect.
**Also removed:** `GET`/`POST /api/admin/tools`, `GET`/`PUT`/`DELETE /api/admin/tools/:toolId`,
`POST /api/admin/tools/:toolId/toggle`, `GET`/`PUT /api/admin/tools/:toolId/script` and
`POST /api/admin/tools/openapi/parse`. Use `/api/admin/integrations/builder*` and
`GET /api/admin/integrations/tools`.
**Learn more:** [Integrations → Tool files became custom integrations](../../integrations.md#tool-files-became-custom-integrations)

## Apps and workflows: tools come only from bound integrations

**For:** admins · developers · **Action:** required after upgrading

**Affects you if:** apps, workflow steps, planner task templates or agent profiles list tools in
`tools`, or groups list them in `permissions.tools`.

Every tool is now an action of an installed integration. Apps, workflow steps and agent profiles bind
integrations instead of listing tools. The upgrade rewrites existing files:

| Entry in `tools` | Becomes |
| --- | --- |
| `ask_user`, `schedule_task`, `list_scheduled_tasks`, … | `"integrations": { "ihub": { "actions": [...] } }` |
| `iFinder`, `jira`, an installation id (an MCP server, a people directory, `a2a__<agentId>`) | the binding of that installation with every action |
| `iFinder_search`, `jira_getTicket`, `braveSearch`, `entraPeopleSearch_<function>`, `<installationId>__<action>` | the binding of that installation with those actions |
| `webSearch` (workflow steps, agent profiles) | `webSearch: true` |
| `write_artifact`, `read_memory`, `evidence`, `read_url`, … (workflow steps, agent profiles) | `systemTools` |
| anything else | removed, with a warning that names the file |

- A group's `permissions.tools` is removed and **not** turned into a grant, because that would widen
  the group. The log names each dropped entry.
- A binding still needs the group's grant of the integration.
- Where `read_url.json` was switched off, the upgrade sets `platform.webSearch.pageReader: false`.
- The model must support tool calling when an app or step binds an integration.

**What to do:**

1. After the upgrade, read the log for entries the upgrade removed.
2. Under **Admin → Groups**, grant the integrations that apps and workflows now bind.
3. Change API clients that use `tools` on `/api/admin/apps`, `/api/admin/workflows` or agent
   profiles, or `permissions.tools`.

**If you do nothing:** removed entries select nothing. A restored file with `tools` loads with a
warning.
**Also removed:** `GET /api/tools` and `GET /api/tools/:toolId`. Test actions under **Admin →
Integrations**, or use the MCP gateway.
**Learn more:** [Apps → Binding an installed integration](../../apps.md#integrations-binding-an-installed-integration)

## MCP gateway: it offers every integration a user's groups may use

**For:** admins · **Action:** recommended

**Affects you if:** MCP clients connect to iHub's gateway (**Admin → MCP gateway**).

The gateway now lists the actions of every switched-on integration the caller's groups may use. It
checks the grant again at each call. The shipped groups grant all integrations, so a token issued
for a user now reaches every integration that user may use.

- A client without a user (client credentials, static key) reaches an integration only through an
  app in its allowed apps. So does a user token or personal API key whose client names allowed apps.
- Outbound MCP servers, remote A2A agents, the LDAP browser, and project, skill and platform tools
  are not offered.

**What to do:** review the integration grants under **Admin → Groups**. Narrow them if the gateway
should offer less, or name allowed apps on the OAuth client.

**If you do nothing:** MCP clients that act for a user can call every integration that user may use.
**Learn more:** [MCP integration → How iHub resources map to MCP](../../mcp-integration.md#how-ihub-resources-map-to-mcp)

## MCP gateway: the legacy SSE transport is removed

**For:** admins · developers · **Action:** required before upgrading, only if an MCP client uses SSE

**Affects you if:** an MCP client connects to iHub's gateway over the HTTP+SSE transport of
2024-11-05.

The gateway now speaks only Streamable HTTP on `/mcp`. The old paths return `410 Gone` with a
message that names Streamable HTTP and a bridge. The **SSE (legacy)** switch on **Admin → MCP
gateway** and the SSE row on the personal API keys page are gone. Connections from iHub to other
MCP servers over SSE still work.

**What to do:** switch the client to Streamable HTTP (`http`) on `/mcp`, or connect it through a
bridge such as `mcp-remote`.

**If you do nothing:** the client cannot connect.
**Also removed:** `GET /mcp/sse`, `POST /mcp/messages`, `mcp_sse_endpoint` and `sse` in
`/mcp/.well-known`, and `mcpServer.transports.sse` in `platform.json` (the upgrade deletes it).
**Learn more:** [MCP integration → Enabling the gateway](../../mcp-integration.md#enabling-the-gateway)

## Integrations: apps bind storage providers, and each is an installation

**For:** admins · **Action:** required before upgrading, only if iHub runs under a base path or you
set a redirect variable

**Affects you if:** you use Office 365, Google Drive or Nextcloud, and iHub runs under a base path
such as `/ihub`. Or you set `OFFICE365_OAUTH_REDIRECT_URI`, `GOOGLEDRIVE_OAUTH_REDIRECT_URI` or
`NEXTCLOUD_OAUTH_REDIRECT_URI`.

A storage provider can now be installed several times, and apps bind them. The upgrade turns
`upload.cloudStorageUpload` into a binding of all storage providers. An empty **Redirect URI** is now
built from the request, including the base path.

**What to do:**

1. Under a base path, with an empty **Redirect URI**: register the new address with the provider.
   The installation's **Settings** tab shows it, for example
   `https://<host>/ihub/api/integrations/<provider>/<installation id>/callback`. Or enter the old,
   working address as **Redirect URI**.
2. If you set a redirect variable, enter its value as the installation's **Redirect URI**.
3. After the upgrade, read the log for tenant ids to enter.

**If you do nothing:** users cannot connect the storage provider until the addresses match.
**Also removed:** `upload.cloudStorageUpload`, the three redirect variables and the `SERVER_URL`
fallback.
**For developers:** `/api/integrations/{office365,googledrive,nextcloud}/…` need
`?providerId=<installation id>`, else `400 STORAGE_PROVIDER_REQUIRED`. `/api/auth/status` lists
`cloudStorage.providers[].id` as the installation id.
**Learn more:** [Office 365](../../office365-integration.md),
[Google Drive](../../google-drive-integration.md),
[Nextcloud](../../nextcloud-integration.md)

## Integrations: personal sign-ins stored before 5.4.16 are deleted

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** iHub was installed before release 5.4.16, and users connected Office 365, Google
Drive, Nextcloud, Jira or iFinder then.

On the first start, the upgrade deletes these personal sign-ins if they are stored in an old,
less secure format. iHub no longer reads that format. Sign-ins in the current format stay.

**What to do:** tell the affected users to connect the service again under **Settings →
Integrations**.

**If you do nothing:** these users must connect the service again before they can use it.

## Tools: the chat shows a web search only when the tool declares one

**For:** admins · **Action:** required after upgrading, only if a custom tool or MCP server is a web
search

**Affects you if:** a custom integration or an MCP server, for example Tavily, searches the web.

The chat no longer guesses from a tool's name whether a call is a web search, a document search or
a page read. A tool declares it. A tool that declares nothing shows as a plain call.

![The In the chat section of an action, with What the chat shows and Where it looks](../../assets/screenshots/releases/integrations-action-in-the-chat.png)

- People directory lookups now show as a search of a connected system, never as a web search.
- Jira, other connected systems and MCP tools with "search" in their name show as plain calls.
- A shared chat shows the hits of a web search only for answers written from now on.

**What to do:** open **Admin → Integrations →** the installation, select **Details** on the action,
and under **In the chat** set **What the chat shows** to **Search** and **Where it looks** to
**Web**.

**If you do nothing:** its calls show as plain calls, without its pages as sources.
**Configure:** in the installation, `"actions": { "overrides": { "<tool>": { "activity": { "kind":
"search", "origin": "web" } } } }`.
**Learn more:** [Tool calling → What a tool is in the chat](../../tool-calling.md#what-a-tool-is-in-the-chat-activity)

## Sign-in: NTLM settings that never took effect are removed

**For:** admins · **Action:** required after upgrading, only if you expected NTLM users to get
directory groups

**Affects you if:** you set **Domain Controller User**, **Domain Controller Password**, **Get User
Info** or **Get Groups** in the NTLM settings, or `NTLM_LDAP_USER` and `NTLM_LDAP_PASSWORD`.

These settings never did anything. NTLM sign-in only checks the password with the domain controller
and returns no groups, name or email. NTLM users get their **Default Groups**, or their directory
groups through an **LDAP Group Lookup Provider**. Nobody's groups change.

**What to do:**

1. To give NTLM users their directory groups, configure an LDAP provider with admin credentials and
   group search under **Admin → Authentication**.
2. Select it as **LDAP Group Lookup Provider** in the NTLM settings.
3. The credential the old password pointed to stays under **Admin → Credentials**. The upgrade log
   names it. Reuse it for the LDAP provider or delete it.

**If you do nothing:** nothing changes for users.
**Also removed:** `getUserInfo`, `getGroups`, `domainControllerUser` and
`domainControllerPasswordRef` in `ntlmAuth` (the upgrade deletes them), `NTLM_LDAP_USER` and
`NTLM_LDAP_PASSWORD`.
**Learn more:** [LDAP group lookup for NTLM users](../../ldap-ntlm-authentication.md#ldap-group-lookup-for-ntlm-users)

## Sign-in: Windows sign-in always starts an iHub session

**For:** admins · developers · **Action:** none — behaviour changes

**Affects you if:** you turned off **Generate JWT Token** in the NTLM settings, or API clients send
`Authorization: NTLM …` with every call.

Windows sign-in (NTLM) now happens once, on `/api/auth/ntlm/login`, which always sets iHub's session
cookie. Every later request uses that cookie. The setting **Generate JWT Token** chose between this
and a Windows sign-in on every request. The second way no longer exists, so the upgrade deletes the
setting.

- With the setting on, the default, nothing changes.
- With it off, users now get a session of `ntlmAuth.sessionTimeoutMinutes` (default 480 minutes).

**What to do:** change API clients to sign in once with `POST /api/auth/ntlm/login` and send the
returned cookie afterwards. `?ntlm=true` on other requests has no effect any more.

**If you do nothing:** API clients that send the NTLM header with every call are not signed in by
it.
**Also removed:** `ntlmAuth.generateJwtToken`, and the development setting `SKIP_NTLM_VITE_PROXY`.
**Learn more:** [LDAP and NTLM authentication → Sign-in flow](../../ldap-ntlm-authentication.md#sign-in-flow)

## Short links: allowed websites come from the SSRF allowlist

**For:** admins · **Action:** required after upgrading

**Affects you if:** users create short links.

Short links had their own list of allowed hosts, which no admin page could edit. Now a short link
may lead to a path on this server, or to a website on the SSRF allowlist under **Admin → Security →
SSRF Allowlist**. Changes there apply at once to new and existing links.

- The upgrade adds the old entries and the hosts of all stored, unexpired links to the allowlist,
  and logs each. It skips `/regex/` entries and IPv6 addresses.
- Saving a link to another host fails with `SHORT_LINK_HOST_NOT_ALLOWED`, which says where to allow
  it.
- The redirect `/s/<code>` takes at most 300 requests per minute per address.

**What to do:** after the upgrade, review the SSRF allowlist. An entry there also lets web tools, MCP
servers and OpenAPI tools reach that host when it resolves to an internal address. Short links
created before 5.5.32 could name any host.

**If you do nothing:** outbound calls may reach the hosts the upgrade added.
**Also removed:** `shortLinks.allowedHosts`.
**Learn more:** [Platform → shortLinks](../../platform.md#shortlinks)

## OAuth: a client-credentials client with empty lists gets no access

**For:** admins · developers · **Action:** required before upgrading, only if scripts create OAuth
clients

**Affects you if:** scripts create OAuth clients through the admin API without app, model or prompt
lists, or clients hold **All (\*)**.

A client-credentials client has no user behind its token, so its allowed apps, models and prompts
are its whole grant. iHub now stores these lists as sent. An empty or missing list means no access.
Only an explicit `["*"]` grants everything. Before, iHub turned an empty list into `["*"]`.

- Under **Admin → OAuth → Clients**, a new client starts with nothing selected and needs at least
  one app, model or prompt. **All (\*)** shows a warning.
- For authorization-code clients, an empty list still adds no restriction to the user's groups.
- Existing clients keep what is stored and lose no access.

**What to do:**

1. Change scripts to send `"allowedApps": ["*"]`, and the same for models and prompts. Better, send
   only what the client needs.
2. Review clients that hold **All (\*)**, authorization-code clients included. There, users of the
   client reach everything their groups allow.

**If you do nothing:** clients that scripts create without lists cannot use any app, model or prompt.
**Learn more:** [OAuth client credentials](../../oauth-integration-guide.md#step-1-create-an-oauth-client)

## OAuth: only clients registered for it get client-credentials tokens

**For:** admins · **Action:** required before upgrading, only if a client uses client credentials
without that grant type

**Affects you if:** an integration fetches tokens with client credentials, using a client that is set
up only for authorization code.

Before, any confidential client with a valid secret could get a token without a user. That included
clients registered only for user sign-in. Such a token got the client's lists; with the old default,
every app, model and prompt. Now `POST /api/oauth/token` with `grant_type=client_credentials` returns
`400` with `"error": "unauthorized_client"` for these clients. Clients created for client
credentials, and older clients stored without grant types, are not affected.

**What to do:** open the client under **Admin → OAuth → Clients**. Add the grant type **Client
Credentials (machine-to-machine)**, and give it only the apps, models and prompts it needs.

**If you do nothing:** the integration cannot get a token.
**Learn more:** [OAuth client credentials](../../oauth-integration-guide.md)

## Marketplace: the iHub Examples registry is removed

**For:** admins · **Action:** recommended

**Affects you if:** you installed apps, models or prompts from the **iHub Examples** registry under
**Admin → Marketplace**, or automation fetched `examples/catalog.json` from GitHub.

The examples folder that this registry served no longer exists. Its apps, models and prompts are now
in the **iHub Official Marketplace**. So are the AWS Bedrock, text-to-speech and Qwen3 vLLM models
that only the examples had. The upgrade removes the registry. A registry you added yourself, or one
with that id that you pointed elsewhere, stays.

**What to do:** to keep getting updates for an item, install it again from the official marketplace.
The same id replaces the local copy. Or select **Detach**. Point automation at the marketplace
catalog.

**If you do nothing:** installed items keep working but are no longer checked for updates.
**Also removed:** the reference material in `examples/`: locale overrides, OAuth client sample, agent
profiles, logging demo and LDAP mapping example.
**Learn more:** [Marketplace → Shipped registries](../../marketplace.md#shipped-registries)

## Workflows: the run dialog sends its message as input

**For:** admins · **Action:** required after upgrading, only if a workflow reads message

**Affects you if:** a workflow without input variables reads the run dialog's text as `{{message}}`
or `$.data.message`.

The **Message** box of the run dialog now sends its text as `input`, the name a chat message uses.
Before, a workflow started from the dialog and one started from a chat got the text under
different names.

**What to do:** replace `{{message}}` with `{{input}}` and `$.data.message` with `$.data.input`. A
prompt step without its own prompt needs no change.

**If you do nothing:** these workflows get no text from the run dialog.

## iFinder: search results no longer repeat old field names

**For:** admins · developers · **Action:** required after upgrading, only if prompts or workflows
read the old names

**Affects you if:** your prompts or workflow steps read `source`, `breadcrumbs` or `extension` from
iFinder search results.

The iFinder search tool no longer repeats values under old names. `mimeType` and `lastModified`
stay.

**What to do:** read `sourceName` instead of `source`, `navigationTree` instead of `breadcrumbs` and
`file.extension` instead of `extension`.

**If you do nothing:** these values are missing in your prompts and workflow steps.

## Server: old configuration formats are no longer read

**For:** admins · operators · **Action:** required before upgrading, only if you set an IP
anonymisation variable to true

**Affects you if:** you set `IHUB_PLATFORM__AUDIT__ANONYMIZE_IP` or
`IHUB_PLATFORM__LOGGING__ANONYMIZE_IP` to `true`, use the **Usage** CSV export, read the
`token_usage_total` metric, or write `${username}` in iFinder subject templates.

iHub no longer reads four old formats. The upgrade converts existing data on the first start.

- **Lists of apps, models, prompts, workflows and agents in one file** (`config/apps.json` and so
  on): each entry moves into its own file, and the list is deleted. A list with an entry without a
  usable `id` stays and is logged.
- **Feedback:** thumbs counts are folded into star ratings. The **Usage** CSV export has **Feedback
  Ratings** and **Average Rating** instead of **Feedback Good** and **Feedback Bad**.
- **IP anonymisation** (`logging.anonymizeIp`, `audit.anonymizeIp`) accepts `"off"`, `"mask"` and
  `"drop"`. The upgrade turns `false` into `"off"` and `true` into `"mask"`.
- **iFinder subject templates** accept `${user.field}` only.

**What to do:**

1. Change the anonymisation variables from `true` to `mask`.
2. Use the metric `gen_ai_client_token_usage` instead of `token_usage_total`.
3. Replace `${username}` in iFinder subject templates.

**If you do nothing:** `${username}` is refused when iHub creates an iFinder token, and the removed
metric has no data.

## Server: rate limits count per user, and models take 25 calls at once

**For:** admins · operators · **Action:** recommended

**Affects you if:** a model runs on a small backend or a low-limit cloud key, or a heavy API client
signs in as one user.

The shipped limits now fit 10,000 employees, even behind one network address.

- **Web app, admin and OpenAI-compatible APIs:** 300 requests per minute per signed-in user, 500
  per address without sign-in.
- **Sign-in:** 30 attempts per address and username in 15 minutes. LDAP now locks out after 5
  failures, too.
- **Models, tools, page reads, crawls, HTTP workflow steps and marketplace downloads:** 25 calls at
  once instead of 5, unless they set their own `concurrency`.

**What to do:**

1. Set `concurrency` on models on a small backend (LM Studio, Ollama, a GPU without batching) or a
   low-limit key.
2. Raise `rateLimit.publicApi.limit` or `rateLimit.inferenceApi.limit` if one API client needs more
   than 300 requests per minute per server process.
3. Raise `perIpLimit` (300 failed sign-ins per address) if many people behind one address mistype
   passwords.

**If you do nothing:** the new limits replace the old defaults. Your own limits stay and count per
user; `keyBy: "ip"` counts per address again.
**Where:** **Admin → Security → Rate Limits** (changes need a restart).
**Learn more:** [Rate limiting → Who a request counts for](../../rate-limiting.md#who-a-request-counts-for)

## Admin API: changes that lock administrators out are refused

**For:** admins · developers · **Action:** required before upgrading, only if scripts change sign-in
methods, users or groups

**Affects you if:** scripts switch the sign-in method in one call, demote or deactivate the account
they run as, or delete parent groups before their children.

The admin API now refuses changes after which no administrator could sign in. Nothing is changed,
and there is no override. "An administrator who can sign in" is an active user with an admin group
and an enabled sign-in method, or LDAP or NTLM with an admin default group. Admins who get their
rights only from an identity provider's group mapping are not counted.

| Route | Refused when | Status and `code` |
| --- | --- | --- |
| `POST /api/admin/configs/platform`, `POST /api/admin/changes/platform/…/rollback` | the caller's own sign-in method would be off, or no administrator could sign in | `409 AUTH_LOCKOUT` |
| `PUT /api/admin/auth/users/{id}` | deactivating your own account | `409 SELF_LOCKOUT` |
| `PUT /api/admin/auth/users/{id}`, `PUT`/`DELETE /api/admin/groups/{id}`, group rollback | no administrator who can sign in would remain | `409 LAST_ADMIN` |
| `PUT`, `POST /api/admin/auth/users…` | `active` is neither `true` nor `false` | `400 BAD_REQUEST` |
| `DELETE /api/admin/auth/users/{id}` | deleting your own account | `409 SELF_LOCKOUT` |
| `DELETE /api/admin/auth/users/{id}` | the last administrator who can sign in (unchanged) | `403 FORBIDDEN` |
| `DELETE /api/admin/groups/{id}` | other groups inherit from it (`details.dependants`) | `409 GROUP_IN_USE` |
| every write to `groups.json` | the group inheritance would not resolve | `400 BAD_REQUEST` |
| any of these | the check could not run, for example a file is unreadable | `503 ADMIN_CHECK_FAILED` |

**What to do:** enable the new sign-in method first and sign in with it. Use another admin account
for changes to your own. Delete child groups first; `details.dependants` names them.

**If you do nothing:** such scripts fail, and nothing is changed.

## Admin API: platform saves keep secrets that are left out

**For:** admins · developers · **Action:** required before upgrading, only if scripts save the
platform or UI configuration

**Affects you if:** scripts call `POST /api/admin/configs/platform` or `POST /api/admin/ui/config`
directly. The admin pages need nothing.

A platform save through the API no longer deletes the secrets a script leaves out, and it refuses
placeholders in place of secrets.

- A secret left out of a section is now kept, not deleted: `auth.jwtSecret`, `localAuth.jwtSecret`,
  `speech.azure.subscriptionKey` and the `jwkUrl` of `proxyAuth.jwtProviders`. Send `null` to remove
  one. The new `PATCH /api/admin/configs/platform` works the same way.
- A redaction placeholder (`***REDACTED***`, `[REDACTED]`, a URL with `REDACTED` in place of a
  secret) without a stored value behind it returns `400 VALIDATION_FAILED`. Before, it was stored as
  the secret.
- `GET /api/admin/configs/platform` now returns every field of `proxyAuth.jwtProviders`, with
  secrets in URLs masked.
- `POST /api/admin/ui/config` ignores `pages` and keeps the stored ones.

**What to do:** send `null` to clear a secret. Do not send back placeholders for fields you do not
mean to set. Change pages through `/api/admin/pages`.

**If you do nothing:** secrets that a script meant to clear stay in place, and page changes sent with
the UI configuration are ignored.

## Artifacts: previews load libraries from three public CDNs

**For:** admins · **Action:** recommended, only if artifact previews must stay offline

**Affects you if:** your users' browsers must not contact public servers when they open an HTML
artifact. Check **Admin → Artifacts → Allowed hosts** after the upgrade.

Interactive web pages that the assistant builds often draw charts with libraries such as Chart.js,
D3, Leaflet or Tailwind. Before, the preview blocked every outside source, so these charts stayed
blank. The upgrade allows scripts and stylesheets over https from `cdnjs.cloudflare.com`,
`cdn.jsdelivr.net` and `unpkg.com`. Everything else stays blocked: no data requests, no remote
images or fonts.

Artifacts now also follow iHub's own light and dark switch instead of the operating system's.

**What to do:**

1. Open **Admin → Artifacts** (**Admin → Artefakte**).
2. Under **Allowed hosts**, select **Remove all (offline)**, or replace the hosts with an internal
   mirror.
3. Save.

**If you do nothing:** users' browsers load libraries from the three CDNs when a preview needs
them.
**Configure:** `platform.json` → `artifacts.scriptHosts` (`[]` keeps previews offline).
**Learn more:** [Artifacts → HTML previews](../../artifacts.md#html-previews)

## Apps: upload types accept every format of their category

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** an app accepts uploads and you never chose its formats yourself.

On the first start, iHub moves every enabled upload type to all formats of its category. This
applies to types with no format list, and to types that still have one of the old default lists.
For documents, the category includes HTML, CSS, JavaScript and **Any text file**. Format lists you
chose yourself, and upload types that are turned off, stay as they are.

In **Admin → Apps → Upload Configuration**, turning on an upload type now selects **Use the entire
… category** at once. Clearing it, which now also works when every format is selected, lets you
pick single formats.

**What to do:**

1. Open the apps that accept uploads under **Admin → Apps**.
2. Where users should not upload some formats, clear **Use the entire … category** and select the
   formats you want.
3. Save the app.

**If you do nothing:** users can upload every format of an enabled type, including web and code
files.

## Tool approval: some tools ask in the chat after the upgrade

**For:** admins · users · **Action:** none — behaviour changes

**Affects you if:** you have a hand-written tool file with `requiresApproval: true`, or an A2A agent
whose skills are set to ask when new or changed.

- **Tools with `requiresApproval: true`:** they used to ask for approval only in scheduled runs.
  Now users must also approve them in the chat.
- **A2A agents:** their skills gained a parameter for files. A skill set to ask when new or changed
  therefore asks once more after the upgrade, until an admin marks it as reviewed.

**What to do:**

1. Tell the users of the affected apps that they will see an approval card for these tools.
2. For A2A agents, open the installation under **Admin → Integrations**, check the changed skills
   and select **Mark reviewed**.

**If you do nothing:** users see an approval card before these calls run.
**Learn more:** [Tool Approval](../../tool-approval.md)

## Integrations: iFinder documents in chats need the iFinder grant

**For:** admins · **Action:** required after upgrading, only if a group may use the iAssistant but not iFinder

**Affects you if:** a group may use the iAssistant, or attaches iFinder documents to chats, but its
groups do not grant the `ifinder` integration. Check under **Admin → Groups → (a group) →
Integrations**.

Files from iFinder now follow the iFinder grant. Previews, downloads and details of an iAssistant
answer's sources are iFinder documents too, so they need the same grant.

**What to do:**

1. Open **Admin → Groups** (**Admin → Gruppen**) and select a group that uses the iAssistant.
2. Under **Integrations**, add **iFinder** next to the iAssistant.
3. Save, and repeat for every such group.

**If you do nothing:** members of these groups can no longer attach iFinder documents to a chat. They
cannot preview, download or open the sources of an iAssistant answer either. The server returns
`403 SOURCE_FORBIDDEN` or `403 INTEGRATION_NOT_GRANTED`.
**Learn more:** [Integrations → Who may use an integration](../../integrations.md#who-may-use-an-integration)

## Admin: the documentation website is no longer part of the installation

**For:** admins · operators · **Action:** none — behaviour changes

**Affects you if:** you or your users open iHub's documentation at `/docs` on your server, or link
to it.

The documentation now ships inside the Admin UI, where it matches the installed version. The
separate documentation website is no longer installed. It is published on GitHub Pages instead.

- `/docs` now redirects to **Admin → Documentation**, which only admins can open.
- The Docker image now includes the documentation as well.

**What to do:**

1. Admins: use **Admin → Documentation** (**Admin → Dokumentation**).
2. If you link users to `/docs`, link them to the public documentation on GitHub Pages instead.

**If you do nothing:** users who are not admins cannot open the documentation from your server.
**Learn more:** [Admin UI → Documentation](../../admin-ui.md#documentation)

## Chat: sender icons are gone, and their settings have no effect

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** you set custom icons for chat messages in `ui.json` (`icons.userMessage`,
`icons.assistantMessage`).

The new chat layout shows no icon next to a message, so the answer gets that width on phones and in
narrow panels. The two settings stay in `ui.json` but no longer change anything.

**What to do:** nothing. You can remove the two settings from `ui.json`.

**If you do nothing:** the settings stay and have no visible effect.
**Learn more:** [UI](../../ui.md)

## Projects: higher default limits of 100 items and 500 MB

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** your project limits still hold the old defaults of 25 items and 200 MB per
project.

The upgrade raises these two limits to 100 items and 500 MB. A value an admin chose stays as it is.
Projects can therefore use more storage than before.

**What to do:** to keep the old limits, open **Admin → Projects → Project settings** after the
upgrade. Set the items per project to 25 and the project size to 200 MB, then save.

**If you do nothing:** users can add up to 100 items and 500 MB to each project.
**Configure:** `platform.json` → `projects.limits.maxFiles` and `projects.limits.maxProjectBytes`.
**Learn more:** [Projects → Platform settings](../../projects.md#platform-settings)

## Chat: one answer may use up to 50 tool rounds

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** your apps use tools, such as web search, integrations or the Website Corpus.

A chat answer can now call tools in up to 50 rounds, up from 25. The model can search and read more
before it answers, and a crawl of a large website is not cut off. One answer can therefore make
more model calls and cost more.

**What to do:** nothing. The limit is not configurable.

**If you do nothing:** answers that needed more than 25 rounds now finish instead of stopping.
**Learn more:** [Web Tools → Multi-step research](../../web-tools.md#multi-step-research)

## Answer records keep a reference to uploads, not a copy

**For:** admins · operators · **Action:** recommended, only if answer records are your proof

**Affects you if:** you keep the records of answers as proof of what a model was sent. You find
them under **Admin → Chat History → Recorded runs**, stored in `data/logs/run`.

The record of a model call no longer copies uploaded documents, pictures and scanned pages. It
keeps a reference to the chat file and the SHA-256 hash of what the model was sent. In load tests,
records shrank to about a third of their size.

- While the chat file exists, the reference leads to it. After it is deleted, only the hash
  remains: it confirms a copy kept elsewhere but cannot show the content.
- Audio, pictures sent through the OpenAI-compatible API, pages a workflow rendered and files the
  store refused have no chat file. They stay in the record in full.
- Records written before the upgrade keep their full copies until retention removes them.

**What to do:**

1. Keep chat files at least as long as you need proof of what a model was sent.

**If you do nothing:** once a chat file is deleted, its records hold only the hash, not the content.
**Learn more:** [Run Ledger](../../run-ledger.md)

## Usage limits: counters start from zero after the upgrade

**For:** admins · users · **Action:** none — behaviour changes

**Affects you if:** you use usage limits, or your users watch **My usage**.

On the first start with this version, iHub sets every user's usage-limit counters to zero. The old
counters missed calls that the usage reports had, so the two could not be matched. Budgets and
limits stay as they are, and the usage reports keep their history.

From now on, iHub records each model call in one place, for the limits and the reports alike.
Calls from agent steps and workflow steps now count in **My usage** and on **Limits & quotas**, as
they already did in the usage reports. "Today" in **My usage** follows the reset schedule of the
limits; the reports use UTC days.

**What to do:**

1. Nothing is required. Tell users who watch their usage that the counters started again from
   zero.

**If you do nothing:** users start the current limit window from zero once. Users who run agents
or workflows can reach their limits sooner than before, because those calls now count.
**Also removed:** the old counters in `contents/data/quota-usage.json`; the upgrade deletes the
file.
**Learn more:** [Usage limits → Storage and privacy](../../usage-limits.md#storage-and-privacy)

## Workflows: paused runs must be started again after the upgrade

**For:** admins · users · **Action:** required after upgrading, only if runs wait for an answer

**Affects you if:** a workflow or agent run waits for a person's answer when you upgrade, for
example at a `human` step or a question. You find them under **Admin → Agents → Pending Approvals
& Questions**.

After a person answers, a run now continues as the user or agent that started it. Before, the
steps after the answer ran as the person who answered, with their groups and connected accounts.
Anyone in an approver group could be that person. The run's history now records who answered:
their id, display name, the approver groups that let them answer, and the time.

Runs paused before the upgrade did not record who started them, so they cannot continue.

**What to do:**

1. After the upgrade, start the affected workflows and agent runs again.

**If you do nothing:** when someone answers such a run, it stops with `EXECUTION_PRINCIPAL_UNKNOWN`
("started before this version; start it again").
**Learn more:** [Workflows → Who a run acts as after an answer](../../workflows.md#who-a-run-acts-as-after-an-answer)

## Groups: the default groups always exist and inherit in a chain

**For:** admins · **Action:** recommended before upgrading

**Affects you if:** you deleted a default group (`admins`, `users`, `anonymous`,
`authenticated`), or `users` or `admins` has no `inherits` setting in your `groups.json`.

iHub needs the four default groups to work out permissions. The Admin UI still offered **Delete**
for `admins` and `users`, and their ID could be changed.

- Under **Admin → Groups**, the four default groups have no **Delete** action, and their ID is
  locked.
- The upgrade restores a deleted default group with its original inheritance. Groups that exist,
  with your changes, stay as they are.
- The shipped inheritance is now `admins` → `users` → `authenticated` → `anonymous`. Before, only
  `authenticated` inherited from `anonymous`. The upgrade adds the two missing links.

**What to do:**

1. Check which permissions `users` and `admins` gain from `authenticated` and `anonymous`.
2. To keep a group without a parent, give it `"inherits": []` in `contents/config/groups.json`
   before the upgrade. The upgrade leaves a group with any `inherits` setting as it is.

**If you do nothing:** members of `users` also get the permissions of `authenticated` and
`anonymous`, and `admins` those of `users`. A deleted default group comes back.
**Learn more:** [Group inheritance](../../authentication-architecture.md#group-inheritance-system)

## Groups: a group named admin no longer grants admin rights

**For:** admins · **Action:** required before upgrading, only if you have a group named admin

**Affects you if:** **Admin → Groups** lists a group with the ID `admin` (singular).

The administrator group is `admins`. A few places still treated members of a group called `admin`
as administrators: the workflow list, agent runs and artifacts, answering approvals, and the
fallback when `groups.json` cannot be read. This closes a way to get admin rights in these places
without admin access. Now only `admins` and the **Admin Access** permission (`adminAccess`) grant
admin rights.

**What to do:**

1. Under **Admin → Groups**, open the `admin` group.
2. Turn on **Admin Access**, or move its members to `admins`.

**If you do nothing:** members of `admin` lose admin rights in the places listed.

## Integrations: MCP, A2A and HTTP calls block more internal addresses

**For:** admins · **Action:** required before upgrading, only if a connected system uses such an address

**Affects you if:** an MCP server, remote agent (A2A), OpenAPI tool or HTTP integration has an
address in one of the newly blocked ranges, for example a Tailscale address.

The check that keeps these connections away from internal addresses missed several ranges. A host
name that pointed to one of them was not refused. Now these connections use the same check as
workflow HTTP steps. Newly blocked:

- carrier-grade NAT, `100.64.0.0/10`, which Tailscale uses
- multicast and reserved ranges, `224.0.0.0/4` and `240.0.0.0/4`
- IPv6 forms of internal IPv4 addresses, such as `::ffff:7f00:1`

**What to do:**

1. Add each such server to its own `allowedHosts`, or to **Admin → Security → SSRF Allowlist**
   (`ssrf.allowedHosts` in `platform.json`).

**If you do nothing:** iHub refuses the connection to these servers. The integration diagnostics
show their addresses as private.

## Marketplace: downloads stay on the registry's host or public addresses

**For:** admins · **Action:** required after upgrading, only if a private registry's files are on another internal host

**Affects you if:** a private marketplace registry serves its items or companion files from
another internal host than its catalog.

A registry's catalog could make the iHub server download from any address, including internal
ones. Now the server downloads only from the registry's own host, even on a private address, so
registries inside your network keep working. It also downloads from `api.github.com` and
`raw.githubusercontent.com` for a registry on GitHub, and from other hosts only when they have a
public address. Every redirect is checked again, and at most 5 are followed. A redirect to another
host gets none of the registry's credentials. A refused download names the host:

> Marketplace fetch from '169.254.169.254' refused: the host is not the registry's own host
> and not a public address (IP 169.254.169.254 is private)

**What to do:**

1. Serve the registry's items and companion files from the same host as its catalog.

**If you do nothing:** installs and updates from that registry fail with a message like this one.
**Learn more:** [Marketplace → Security](../../marketplace.md#security)

## Windows sign-in: the Negotiate setting is removed

**For:** admins · **Action:** none — behaviour changes, only if you set NTLM to Negotiate

**Affects you if:** the authentication type in the NTLM settings was **Negotiate** (`ntlmAuth.type`
in `platform.json`). Otherwise nothing changes for you.

With **Negotiate**, no Windows user could sign in: every attempt failed with 400 Bad Request. iHub
asked the browser for Kerberos, but its Windows sign-in understands only NTLM. The setting is
removed, and iHub always asks for NTLM. The upgrade deletes `ntlmAuth.type` from `platform.json`
(migration V234), so users of these installations can sign in again.

**What to do:** nothing, if NTLM is what you need. For Kerberos single sign-on, use one of these
instead:

1. A reverse proxy that handles Kerberos in front of iHub, with proxy authentication.
2. An identity provider with Windows single sign-on (ADFS, Keycloak, Entra ID), through OIDC.

**If you do nothing:** Windows users sign in with NTLM.
**Learn more:** [LDAP and NTLM Authentication → Kerberos](../../ldap-ntlm-authentication.md#kerberos)

## Server: a working storage provider is required to start

**For:** operators · **Action:** required before upgrading, only if you configured a storage provider
or run several instances

**Affects you if:** `platform.json` has a `storage` block, `IHUB_STORAGE_PROVIDER` is set, or you run
several server instances.

The server no longer starts without a working storage provider. Before, it ran without keeping data
when the provider failed. Chats, workflows, run history and integration connections no longer fall
back to memory or older file layouts. The default filesystem provider needs no configuration.

- Runtime files of releases before 5.5.2 under `contents/data/` are imported once. The old files
  stay but are no longer read.
- Several instances (pods, hosts) must share one storage, such as a shared `contents/` volume.
  Matching `JWT_SECRET` and `TOKEN_ENCRYPTION_KEY` are no longer enough for integration sign-ins.

**What to do:**

1. Before upgrading, check that a configured provider starts. Or remove the `storage` block to use
   the filesystem provider.
2. Give all instances the same storage.

**If you do nothing:** a provider that does not start stops the server with an error. Without shared
storage, integration sign-ins stay in one server process, and the log warns in cluster mode.
**Learn more:** [Storage providers → Choosing a provider](../../storage.md#choosing-a-provider)

## Telemetry: OpenTelemetry export now goes through the outbound proxy

**For:** operators · **Action:** required before upgrading, only if you use a proxy and an internal
collector

**Affects you if:** iHub uses an outbound proxy and exports traces and metrics to an OTLP collector
on the internal network.

The export now uses the same outbound settings as every other call iHub makes, including the proxy.
Before, it always connected directly. If the proxy cannot reach your collector, the collector
receives no traces and metrics. The server logs the export errors. Chat and everything else keep
working.

**What to do:**

1. Add the collector's host to the hosts that bypass the proxy under **Admin → Security → Outbound
   Proxy** (`proxy.noProxy`), or to `NO_PROXY`.
2. Restart the server.

**If you do nothing:** the collector receives nothing while the proxy cannot reach it.
**Configure:** a host excluded by `proxy.urlPatterns` also bypasses the proxy.
**Learn more:** [Proxy configuration → proxy.noProxy](../../proxy-configuration.md#proxynoproxy)

## Server: the number of workers follows the container's memory limit

**For:** operators · **Action:** none — behaviour changes

**Affects you if:** iHub runs in a container with a memory limit and `WORKERS` (or `NUM_WORKERS`)
is not set.

Before, iHub started four workers there, each sized for the whole container. Now iHub starts
only as many workers as fit into the limit. Each worker gets a heap limit that fits its share, so
memory is freed before the container is killed.

- Each worker needs about 1.7 GB, plus 160 MB for the main process. At most one worker runs per
  CPU, and never more than four.
- A 4 GB container now runs 2 workers instead of 4. Up to 3 GB, a single process runs.
- Without a memory limit, nothing changes: 4 workers.

An explicit `WORKERS` or a heap flag in `NODE_OPTIONS` still wins. If it does not fit, the log
shows a warning.

**What to do:**

1. After the upgrade, read the "Worker sizing" line in the start log.
2. If you need more workers, raise the container's memory limit, or set `WORKERS` explicitly.
3. Restart the container.

**If you do nothing:** fewer workers run in small containers, and each one has room to work.
**Learn more:** [Scaling → Sizing from the container](../../scaling.md#sizing-from-the-container)

## Projects: Documents converted at once is removed, and files time out

**For:** operators · **Action:** none — behaviour changes

**Affects you if:** you set **Documents converted at once** (`projects.ingest.concurrency`), or
users upload very large or unusual files.

Each server process now reads one file at a time in the background, so chats keep their pace.
Project uploads, refreshed files and web pages, and chat uploads share this
reader. A second reader per process made
chats slower without reading faster, so the setting is removed.

A file now has a time budget. A file that takes longer fails with the error `EXTRACTION_TIMEOUT`.
Before, such a file could occupy the process with no end.

**What to do:**

1. To read more files at the same time, run more server processes with `WORKERS`.
2. If large files fail with `EXTRACTION_TIMEOUT`, raise `projects.extraction.timeoutMs` in
   `platform.json` (default 60 seconds) and restart.

**If you do nothing:** the old setting is ignored, and files that take longer than 60 seconds
fail.
**Also removed:** `projects.ingest.concurrency`.
**Learn more:** [Projects → Platform settings](../../projects.md#platform-settings)

## Telemetry: active users, chats and projects count once per pod

**For:** operators · **Action:** required after upgrading, only if a dashboard sums these metrics

**Affects you if:** iHub runs with several workers and a dashboard or alert adds up
`ihub.active.users`, `ihub.active.chats` or `ihub.projects.active` across workers.

In cluster mode, each worker used to report only its own share. Now every worker reports the same
number for the whole pod, with each user, chat or project counted once. A sum across workers
therefore counts everything several times.

**What to do:**

1. Change these queries to `max` per pod, or pick the series of one worker.
2. Keep summing the cache counters `ihub.knowledge.index.cache.*`: they are still per process.

**If you do nothing:** dashboards show these numbers multiplied by the number of workers.
**Learn more:** [Telemetry → Metrics](../../telemetry.md#metrics)

## API: errors use the standard problem format

**For:** developers · **Action:** required before upgrading

**Affects you if:** scripts, integrations or API-key clients read `error` or `message` from a failed
call, compare error codes, or accept only the content type `application/json`.

Every API error now has the standard format of RFC 9457, with the content type
`application/problem+json`, even where it was HTML or plain text before. The web app, add-ins and
browser extension need no change.

```json
{
  "type": "urn:ihub:problem:NOT_FOUND",
  "title": "The requested resource was not found.",
  "status": 404,
  "detail": "Scheduled task t1 not found",
  "code": "NOT_FOUND",
  "details": { "taskId": "t1" }
}
```

- The text is in `detail`. `error`, `message` and `success: false` are gone.
- Branch on `code`, an upper-case code from one registry. It is never in `details.code`.
- Values to act on moved into `details`: `currentVersion`, `linkedModels`, `runningRuns`,
  `integrationId`, `summary`, `integration`, `connectUrl`. Field problems are in `errors`, as
  `[{ pointer, code, message }]` with `code: "VALIDATION_FAILED"`.
- OAuth, well-known and bearer-token errors keep `{ error, error_description }`. The
  OpenAI-compatible `/v1/*` endpoints keep the OpenAI error object.

| Before | Now |
| --- | --- |
| `AUTHENTICATION_REQUIRED` (scheduled tasks) | `AUTH_REQUIRED` |
| `{ "error": "cannot_delete_running" }` (workflow executions) | `409 EXECUTION_ACTIVE` |
| `"error": "auth_required"`, `"auth_refresh_failed"` (MCP apps) | `409 INTEGRATION_AUTH_REQUIRED`, `503 MCP_AUTH_REFRESH_FAILED` |
| `not-tts-model`, `voices-unsupported`, `invalid-audio`, `audio-too-large`, `upstream-error`, `no-audio` | `NOT_TTS_MODEL`, `VOICES_UNSUPPORTED`, `INVALID_AUDIO`, `PAYLOAD_TOO_LARGE`, `UPSTREAM_ERROR`, `NO_AUDIO` |
| kebab-case codes of `/api/voice/speech` and `/api/voice/azure/token` | `INVALID_TEXT`, `TEXT_TOO_LONG`, `NO_SPEAKABLE_TEXT`, `TTS_NOT_CONFIGURED` and others |
| lower-case update codes in `details.code` (`/api/admin/update*`) | `DISK_SPACE`, `UPDATE_PENDING`, `CONFIRM_UNSIGNED`, `ARCHIVE_REJECTED` and others |
| sign-in start: the flow's reason as `code` | `INTEGRATION_CONNECT_FAILED`, the reason in `details.reason` |
| artifact ZIP: `empty`, `too-many-files`, `too-large` | `NOT_FOUND`, or `PAYLOAD_TOO_LARGE` with `details.reason` |
| model discovery: top-level `messageKey`, `upstreamStatus` | `DISCOVERY_FAILED`, with `details.messageKey`, `details.remediation`, `details.upstreamStatus` |
| failed integration migration: top-level `reason`, `logEntry`, `instance` | `422 MIGRATION_FAILED`, with them in `details` |
| marketplace code refusals: `500` without a code | `403 CODE_NOT_TRUSTED`, `422 CODE_INTEGRITY_REQUIRED`, `422 INTEGRITY_MISMATCH` |
| plain text `Payload Too Large` | `413 PAYLOAD_TOO_LARGE` |
| an expired token on an API route | `401 TOKEN_EXPIRED` |

**What to do:**

1. Read `detail` instead of `error` or `message`, and branch on `code`.
2. Accept `application/problem+json` where you check the content type.
3. Replace the changed codes in the table.

**If you do nothing:** clients find no error text and miss codes they compare.
**Learn more:** [Error responses → Codes by area](../../error-responses.md#codes-by-area)

## API: operations are path segments that start with an underscore

**For:** developers · **Action:** required before upgrading

**Affects you if:** scripts call one of the old paths in the table. The web app ships with the server
and needs no change.

An operation that is not create, read, update or delete is now a segment that starts with an
underscore, for example `POST /api/scheduled-tasks/{taskId}/_run`. The old paths return `404`.

| Was | Is now |
| --- | --- |
| `PATCH /api/tools-service/jobs/:jobId/cancel` → `{ "success": true }` | `POST /api/tools-service/jobs/:jobId/_cancel` → `{ "id", "status": "cancelled" }` |
| `POST /api/scheduled-tasks/:taskId/run` · `/pause` · `/resume` · `/duplicate` | `POST …/_run` · `/_pause` · `/_resume` · `/_duplicate` |
| `POST /api/scheduled-tasks/:taskId/runs/:runId/cancel` | `POST …/runs/:runId/_cancel` |
| `POST /api/scheduled-tasks/_notifications/seen` | `POST /api/scheduled-tasks/_notifications/_mark-seen` |
| `POST /api/scheduled-tasks/:taskId/runs/delete` `{ "runIds", "all", "deleteChats" }`, also under `/api/admin/scheduled-tasks` | `DELETE …/runs/:runId` for one run, `DELETE …/runs` for all finished runs (`?deleteChats=0` keeps the chats) |
| `POST /api/integrations/:id/connect` · `/reconnect` · `/disconnect` | `POST …/_connect` · `/_reconnect` · `/_disconnect` (returns `{ "removed", "revoked" }`) |
| `POST /api/integrations/api-keys/:keyId/rotate` | `POST …/api-keys/:keyId/_rotate` |
| `POST …/toggle` on `/api/admin/workflows/:id` and `/api/admin/agents/profiles/:id` | `POST …/_toggle` |
| `POST /api/admin/{apps,models,prompts}/:id/toggle` (flips the state) | `POST /api/admin/{apps,models,prompts}/:ids/_toggle` with `{ "enabled": true\|false }`, for one id, a comma-separated list or `*` |
| `POST /api/admin/{browser-extension,copilot-agent,nextcloud-embed,office-integration}/{enable,disable}` | `…/_enable` and `…/_disable` |
| `POST /api/admin/models/:id/test`, `/api/admin/proxy/test`, `/api/admin/voice/azure/test`, `/api/admin/office-integration/office-js/test`, `/api/admin/projects/:id/test`, `/api/setup/test` | `…/_test` |
| `POST /api/setup/disable` | `POST /api/setup/_disable` |
| `POST /api/admin/backup/import`, `/api/admin/skills/import` | `…/_import` |
| `POST /api/admin/{audit-log,chat-history}/retention/run` | `…/retention/_run` |
| `POST /api/admin/usage/limits/users/:userKey/reset` | `…/_reset` |
| `POST /api/agents/runs/:runId/cancel` and `/resume`, `POST /api/workflows/executions/:id/cancel` and `/restart` | `…/_cancel`, `…/_resume`, `…/_restart` |
| `POST /api/prompts/:id/duplicate`, `/api/skills/:name/duplicate`, `/api/user-skills/:id/duplicate` | `…/_duplicate` |
| `POST /api/projects/:id/items/:itemId/refresh`, `/api/admin/projects/:id/items/:itemId/refresh` | `…/_refresh` |
| `POST /api/projects/pickers/url/preview`, `/url/check`, `/url/crawl` | `…/url/_preview`, `/url/_check`, `/url/_crawl` |

**What to do:** change scripts to the new paths.

**If you do nothing:** calls to the old paths return `404`.
**Learn more:** [API guidelines → Resources and URLs](../../api-guidelines.md#1-resources-and-urls)

## API: every list returns items and pages with limit and cursor

**For:** developers · **Action:** required before upgrading

**Affects you if:** scripts or integrations read a list from the API, for example with an OAuth token
or an API key.

A list is now always an object, `{ "items": [...] }`, never a bare array or a member named after its
contents. Paged lists also return `nextCursor` and take `limit` and `cursor`. The cursor is opaque:
pass back what `nextCursor` gave you; it is `null` on the last page. An unknown cursor returns
`400 INVALID_CURSOR`, and a `limit` above the maximum is capped. The admin tables step with
**Previous** and **Next**.

For example, `curl … /api/models | jq '.items[].id'` replaces `jq '.[].id'`.

| Endpoint | Before | Now |
| --- | --- | --- |
| `GET /api/admin/audit-log` | `offset` → `{ entries, total, facets }` | `limit`, `cursor` → `{ items, nextCursor, total, facets }` |
| `GET /api/admin/usage/limits/users` | `page`, `pageSize` → `{ items, total, page, pageSize }` | `limit`, `cursor` → `{ items, nextCursor, total }` |
| `GET /api/admin/usage/feedback` | `offset` → `{ feedbackEntries, total, limit, offset }` | `cursor` → `{ items, nextCursor, total }` |
| `GET /api/admin/oauth/connections` | `page`, `pageSize` → `{ success, connections, total, page, pageSize, cimdClients }` | `limit`, `cursor` → `{ items, nextCursor, total, cimdClients }` |
| `GET /api/admin/translations/:lang` | `offset` → `entries`, `offset`, `limit` | `cursor` → `items`, `nextCursor` |
| `GET /api/admin/marketplace` | `page` → `{ items, total, page, limit, totalPages }` | `cursor` → `{ items, nextCursor, total }` |
| `GET /api/user-skills/marketplace` | `page` → `{ …, page, limit, totalPages }` | `cursor` → `{ items, nextCursor, total, registries, categories }` |
| `GET /api/workflows/my-executions` | `offset` → a bare array | `cursor` → `{ items, nextCursor }` |
| `GET /api/admin/workflows/executions` | `offset` → `{ executions, total, stats, offset, limit }` | `cursor` → `{ items, nextCursor, total, stats }` |
| `GET /api/runs/:runId/events` | `after` → `{ runId, after, nextAfter, events }` | `cursor` → `{ runId, items, nextCursor }`; follow the cursor, as a page can hold no events |
| `GET /api/apps`, `/api/models` (also with `?type=`), `/api/prompts`, `/api/shortlinks`, `/api/agents/runs`, `/api/workflows` | a bare array | `{ items }`; `ETag` and `If-None-Match` work as before |
| `GET /api/admin/{apps,apps/templates,models,prompts,providers,pages}`, `GET /api/admin/agents/{profiles,inboxes}`, `GET /api/admin/marketplace/{registries,updates}`, `GET /api/admin/integrations/tools`, the unpaged `GET /api/admin/projects` | a bare array | `{ items }` |
| `GET /api/admin/prompts?scope=user` | `{ prompts }` | `{ items }` |
| `GET /api/admin/{credentials,ui/assets,document-templates,docs/search,features}`, `…/integrations/installed/{id}/connections`, `…/integrations/ifinder/assistants`, `…/models/{id}/tts/voices`, `POST …/office-integration/office-js/_test` | a member named after the contents | `{ items }`; siblings such as `persisted`, `pinned` or `categories` stay |
| `GET /api/document-templates`, `/api/integrations`, `/api/integrations/scopes`, `/api/interactions/pending`, `/api/runs`, the jobs of an OCR upload, the storage provider lists `…/sources` and `…/drives/{source}` | a member named after the contents | `{ items }` |
| `GET /api/projects/pickers/{pages,ifinder/search,cloud}` | a member named after the contents | `{ items }` |
| `GET /api/admin/models/_key-status`, `GET /api/admin/providers/_key-status` | `{ statuses: { "<id>": { state, source, envVar } } }` | `{ items: [{ id, state, source, envVar }] }`; models also carry `enabled` |
| `GET /api/runs/{runId}/interactions` | `{ runId, interactions }` | `{ items }` |
| `GET /api/prompts/{promptId}/versions` | `{ revision, versions }` | `{ revision, items }` |

**What to do:** read `body.items`, and page with `limit` and `cursor` instead of `page`, `pageSize`,
`offset` or `after`.

**If you do nothing:** scripts find no entries in the lists.
**Learn more:** [API guidelines → Lists](../../api-guidelines.md#4-lists)

## API: success is the status code, and a resource is returned as itself

**For:** developers · **Action:** required before upgrading

**Affects you if:** scripts read `success`, `ok`, `deleted`, `revoked` or a success `message`, or
read a resource from a wrapper such as `body.app`.

The status code now says whether a call worked. A call with nothing to report returns `204` with no
body. A call that creates something returns `201`, the resource, and its address in the `Location`
header. A call that returns one resource returns it directly: read `body.id`, not `body.app.id`.

| Change | Calls |
| --- | --- |
| `204` instead of `{ "success": true }`, `{ "ok": true }`, `{ "deleted": true }`, `{ "revoked": true }` or a message | deleting an app, model, prompt, provider, page, group, user, OAuth client or UI asset; saving the UI configuration; `POST /api/admin/{cache/_clear,cache/_refresh,client/_refresh}`; the `_disable` calls of the browser extension, Copilot agent, Nextcloud embed and Office integration; `POST /api/session/start`; `POST /api/feedback`; calls of `/api/admin/integrations` and `/api/admin/marketplace` with nothing to say; the admin agent, agent inbox, audit log, chat history, scheduled task, change log, configuration and Copilot agent calls; agent run calls; stopping a chat and deleting history; project item, prompt and workflow trigger calls; `DELETE /api/admin/models/{modelId}/tts/voices/{voiceId}`, `DELETE /api/chats/{chatId}/files/{fileId}` (a missing file returns `404`), `DELETE /api/integrations/ifinder/authorization` |
| `201`, the resource and `Location` | admin creates of apps, models, prompts (also promoting one), providers, pages, credentials, OAuth clients and their static API keys, agents, projects, integrations, marketplace registries and installs, document templates and UI assets; user creates of prompts, skills, projects, scheduled tasks and their files, chat shares, chat files, integration requests, personal API keys and workflows; `POST /api/projects/{projectId}/items` (`201` or `202`); `POST /api/admin/models/{modelId}/tts/voices` (was `200 { voice }`; `GET …/tts/voices/{voiceId}` is new) |
| the resource itself instead of `{ app }`, `{ model }` and other wrappers | create and update of apps, models, prompts, providers, pages, groups, projects, agent profiles, OAuth clients, integration installations and example apps, document templates and chat shares; `PATCH /api/chats/{chatId}`; the text and discard calls of chat and scheduled-task files; the UI asset upload; the CIMD client read; `GET /api/integrations/{id}`; `GET /api/admin/integrations/catalog/{definitionId}`; `GET …/installed/{id}/actions/{action}`; `POST /api/admin/integrations/requests/{id}/_approve`; `POST /api/runs/{runId}/interactions/{id}/answer`; `PUT /api/workflows/{id}`; `POST /api/admin/auth/users`; `PUT /api/admin/auth/users/{userId}`; `GET /api/shares/{shareId}/files/{fileId}?format=text` |
| the project item instead of `{ item }` | `POST /api/projects/{projectId}/items`, `PATCH …/items/{itemId}`, `PUT …/items/{itemId}/text`, `POST …/items/{itemId}/_refresh`, and the same under `/api/admin/projects/{projectId}/items` |
| the object instead of `{ config }`, `{ settings }` or `{ metadata }` | `PUT /api/admin/{ssl,cors,ssrf,logging}/config`, `PUT /api/admin/audit-log/settings`, `GET /api/admin/ui/config`, `GET /api/projects/pickers/ifinder/metadata`; configuration saves of `/api/admin/{cors,ssl,ssrf,proxy,logging,features,platform}` |
| the report instead of `{ result }` | `POST /api/admin/integrations/installed/{id}/_test`, `POST …/actions/{action}/_test`, `POST /api/admin/integrations/catalog/{definitionId}/_test` |
| `{ "user", … }` without `success` | `POST /api/auth/{local,ldap,ntlm}/login`, the OIDC JSON callback, `POST /api/auth/teams/exchange`, `GET /api/auth/user`; `POST /api/auth/logout` returns `{ "oidcLogoutRequired" }` |
| `409 CONFLICT` instead of `200` with `success: false` | `POST /api/admin/update/download` when nothing newer exists |

Bodies that carry more than one resource keep their members, for example
`{ request, alsoDeclined }`, `{ item, alreadyMember }`, `{ settings, storageAvailable }`,
`{ config, reconfiguration }` of `PUT /api/admin/configs/platform`, `{ storage }` of
`GET /api/admin/system/storage`, and `GET /api/chats/{chatId}`. A test keeps its report in the body:
the directory, registry and connection tests return `200` with `success`, `message` and the steps. A
model test that ran returns the model's reply; one that failed returns `502`.

**What to do:** check the status code instead of `success`, `ok`, `deleted` or `revoked`, read the
resource from the body itself, and read `Location` where you need the new address.

**If you do nothing:** scripts treat successful calls as failed and find no data in wrappers.
**Learn more:** [API guidelines → Methods and status codes](../../api-guidelines.md#2-methods-and-status-codes)

## API: integrations connect through one set of routes and one error code

**For:** developers · **Action:** required before upgrading, only if your code connects integrations

**Affects you if:** browser extensions, add-ins, portals or scripts connect Jira, Office 365, Google
Drive, Nextcloud or MCP servers for a user, or match their sign-in errors.

These integrations now connect and disconnect through one API, and a missing connection returns one
code. Registered callback addresses keep working, and nobody connects again.

| Removed | Use instead |
| --- | --- |
| `GET /api/integrations/jira/auth` | `POST /api/integrations/jira/_connect` `{ "returnUrl" }` → `{ "url" }` |
| `GET /api/integrations/jira/status` | `GET /api/integrations/jira` (`connection.status`) |
| `POST /api/integrations/jira/refresh` | nothing: tokens refresh on use |
| `GET /api/integrations/{office365,googledrive,nextcloud}/auth?providerId=<id>` | `POST /api/integrations/<id>/_connect` |
| `GET /api/integrations/{office365,googledrive,nextcloud}/status?providerId=<id>` | `GET /api/integrations/<id>` |
| `POST /api/integrations/{office365,googledrive,nextcloud}/disconnect` | `POST /api/integrations/<id>/_disconnect` |
| `GET /api/mcp/oauth/authorize?serverId=<id>&scope=` | `POST /api/integrations/<id>/_connect`, or `…/_reconnect` `{ "scopes" }` |
| `GET /api/mcp/oauth/connections` | `GET /api/integrations` (per-user servers have `connection.mode: "personal"`) |
| `POST /api/mcp/oauth/disconnect` `{ "serverId" }` | `POST /api/integrations/<id>/_disconnect` |

- `JIRA_AUTH_REQUIRED`, `MCP_AUTH_REQUIRED` and the reason `INTEGRATION_RECONNECT_REQUIRED` of
  scheduled runs are now `INTEGRATION_AUTH_REQUIRED` (`409` on MCP app routes and file browsers).
  `details` has `integration` and `connectUrl`; `authUrl` is gone. Send a `POST` to `connectUrl`.
- `tool/completed` carries `authRequired` as `{ integration, name, reason, action?, scopes? }`
  without a URL. Older stored Connect cards are not shown again.
- After a sign-in, the browser returns with `integration_connected=<id>` or
  `integration_error=<code>&integration=<id>`, not `jira_connected` or `mcp_error`. `session_expired`
  is now `state_expired`, `server_not_found` is `integration_not_found`.
- `_connect`, `_reconnect` and `_disconnect` need a JSON body (`415 JSON_REQUIRED`). A foreign
  `returnUrl` returns `400 INVALID_RETURN_URL`.

**What to do:** change your code to the routes, codes and return parameters of this entry.

**If you do nothing:** calls to the removed routes return `404`. A sign-in started before the upgrade
and finished after it fails with `invalid_state`; the user starts it again.
**Learn more:** [Integrations → Connections](../../integrations.md#connections)

## API: endpoints that nothing in iHub used are removed

**For:** developers · **Action:** required before upgrading, only if scripts call them

**Affects you if:** scripts of your own call one of these endpoints. Nothing in iHub itself called
them: not the web client, browser extension, Office add-in, Nextcloud app, Teams tab, scheduler or
the MCP, A2A and OAuth integrations.

| Area | Removed |
| --- | --- |
| Authentication | `POST /api/auth/users` (use `POST /api/admin/auth/users`), `GET /api/auth/oidc/providers`, `GET /api/auth/ldap/providers`, `GET /api/auth/ntlm/status` (the providers are in `GET /api/auth/status`), `POST /api/auth/teams/config` |
| iFinder, Jira | `GET /api/integrations/ifinder/document`, `.../document/content`, `.../document/metadata` (use `GET /api/integrations/ifinder/files/:id/content` and `/files/:id`), `GET /api/integrations/jira/test` |
| Workflows | `POST /api/workflows/executions/:id/resume` (answer through `/api/runs/:id/interactions/:id/answer`, restart with `.../_restart`), `GET /api/workflows/:id/versions`, `PUT /api/workflows/:id/activate/:version`, `GET /api/workflows/triggers`, `POST /api/workflows/:id/trigger`. The webhook route `POST /api/workflows/:workflowId/webhooks/:triggerId` stays |
| Agents | `GET /api/agents/profiles`, `GET /api/agents/profiles/:profileId`, `GET /api/agents/profiles/:profileId/artifacts` |
| Admin | `GET /api/admin/auth/test`, `GET /api/admin/oauth/cimd-clients` (`GET /api/admin/oauth/clients` carries them), `POST /api/admin/oauth/clients/:id/introspect-token`, `GET`/`PUT /api/admin/logging/level` (use `/api/admin/logging/config`), `POST /api/admin/skills/validate`, `GET /api/admin/update/check` (use `GET /api/admin/version/check-update`) |
| Conversations | `GET /api/apps/:appId/conversations/:conversationId/messages`, `DELETE .../messages/:messageId` |

**What to do:** change scripts to the replacements in the table.

**If you do nothing:** these calls return `404`.
**Learn more:** `/api/docs` now also documents the routes of workflows, prompts, user skills,
projects, runs, OAuth, well-known metadata and integrations.

## API: the chat stream says where a tool looked with activityOrigin

**For:** developers · **Action:** required before upgrading, only if your code reads activityScope

**Affects you if:** a script or custom client reads `activityScope` from the chat stream
(`tool/started`), the run records or the evidence records.

`activityScope` (`web` or `documents`) is removed. Where a call looked is now `activityOrigin`:
`web`, `project`, `ifinder`, `iassistant` or `integration`. `places` names the project or search
profile. The chat's own screens already read `activityOrigin`. Stored chats keep working and look
the same. Evidence records written earlier keep the old field.

**What to do:** read `activityOrigin`. `documents` becomes `project`, `ifinder` or `integration`,
depending on the tool; `web` stays `web`.

**If you do nothing:** your client finds no value where it read `activityScope`.
**Learn more:** [Streaming events](../../streaming-events.md), [Chat evidence record](../../chat-evidence.md)

## Runs: events of finished chat answers are deleted after 15 minutes

**For:** developers · operators · **Action:** required before upgrading, only if you read events of
finished runs

**Affects you if:** scripts or integrations read the events of finished chat answers or of
`/v1/chat/completions` and Responses runs, or you keep the files in `contents/data/logs/run/`.

iHub now deletes the event record of such a run 15 minutes after it ends. Before, it kept it for
`runLog.retentionDays` (90 days). `GET /api/runs/{runId}/events` and
`POST /api/runs/{runId}/human-events` then return `404 JOURNAL_NOT_KEPT`. The run summary stays
(`GET /api/runs/{runId}`, the admin run list). Reloading a chat during an answer still reconnects.
Workflow and agent runs keep their events as before.

**What to do:**

1. Before upgrading, copy the records you need to keep from `contents/data/logs/run/`.
2. Read finished answers from the evidence instead: `GET /api/chats/{chatId}/evidence/{messageId}`
   for a chat answer, `GET /api/runs/{runId}/evidence` for a run without a chat.

**If you do nothing:** from the first start, the finished records are deleted, at most 2,000 per
daily cleanup.
**Learn more:** [Run ledger → Journals of finished runs](../../run-ledger.md#journals-of-finished-runs)

## Sign-in: the OIDC return address no longer carries the session token

**For:** developers · **Action:** required before upgrading, only if custom code reads the token from
the address

**Affects you if:** custom code reads `?token=` from the address that OIDC sign-in returns to.

After the identity provider's callback, iHub now returns the browser with
`?oidc=success&provider=<name>`. The session is the `authToken` cookie that iHub already set; it is
not readable by scripts in the page. Nothing changes for users.

**What to do:** use the cookie, or request the JSON form with `redirect=false`.

**If you do nothing:** your code finds no token in the address.
**Learn more:** [OIDC authentication](../../oidc-authentication.md)

## API: documents from integrations use the integration file routes

**For:** developers · **Action:** required after upgrading, only if you call these routes or build "Open in iHub" links

**Affects you if:** your code reads a source's content or details through `/api/sources/…`. Or it
builds links that open iHub with `documentId` and `source`.

A document from a connected system is now a resource of its integration. These routes are now the
only way to its content and details, for project documents too.

| Before | Now |
| --- | --- |
| `GET /api/sources/:provider/content` | `GET /api/integrations/:integration/files/:id/content` (or `…/content/:filename`) |
| `GET /api/sources/:provider/metadata` | `GET /api/integrations/:integration/files/:id` |
| link parameter `source` | link parameter `integration`, for example `/apps?documentId=<id>&integration=ifinder` |

**What to do:**

1. Call the new routes. The ID is a URL-encoded path segment; `scope` and `format` are query
   parameters.
2. Handle `404` (integration not installed or configured) and `403` (not granted to the user).
3. Build links with `integration` instead of `source`.

**If you do nothing:** calls to the old routes fail, and iHub no longer reads the `source`
parameter of a link.
**Learn more:** [Auto-Send and URL Parameters](../../auto-send-feature.md#document-attachment-from-an-integration)

## Security: API keys and agents no longer count as administrators

**For:** developers · admins · **Action:** required after upgrading, only if a script reads other users' data with an admin's key

**Affects you if:** a script or integration reads other users' agent runs or artifacts with an
administrator's personal API key, or with an OAuth token that acts for an administrator.

The admin pages refused an admin's API key, an OAuth token that acts for an admin, and an agent
with admin groups. Other places still counted them as administrators: reading other users' agent
runs and artifacts, chats and MCP catalogs. Now one rule applies everywhere: only a
signed-in person in a group with **Admin Access** (`adminAccess`) is an administrator. The
anonymous user, OAuth clients, API keys, tokens that act for a user and agents never are, whatever
groups they carry.

**What to do:**

1. Find calls that read other users' runs or artifacts with an admin's API key or token.
2. Make them with an admin sign-in instead.

**If you do nothing:** these calls return `403`. If `groups.json` cannot be read, requests now fail
instead of guessing admin rights from group names.
