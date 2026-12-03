# Breaking Changes — Unreleased

## Upgrade checklist

**For:** admins · operators

Go through the lists, skip the lines that do not apply to you, and open the linked entry for the
details.

### Before you upgrade

| Check                                                                                                   | Affects you if                                                   |
| ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| [Back up `contents\` on Windows](#windows-installations-before-5-6-2-can-update-in-place-again)          | iHub runs on Windows in a version older than 5.6.2               |
| [Check your document templates](#document-templates-the-design-now-comes-from-the-office-files)          | **Admin → Document templates** lists a template                  |
| [Back up text watermark keys](#eu-ai-act-ihub-no-longer-stores-text-watermark-keys)                      | you created text watermark keys in iHub                          |
| [Replace apps called as tools](#apps-the-model-can-no-longer-call-other-apps-as-tools)                   | an app or agent lists other apps as tools                        |
| [Decide whether to keep original files](#projects-uploaded-files-are-now-kept-as-originals)              | your installation must not store original uploaded files         |
| [Stop answering other users' runs](#chat-only-the-owner-can-approve-or-message-a-running-answer)         | admins or scripts answer approvals in other users' runs          |
| [Grant iFinder in projects](#projects-ifinder-items-in-projects-need-the-ifinder-grant)                 | a group narrows its integrations and uses iFinder in projects    |

### After you upgrade

| Check                                                                                                         | Affects you if                                                     |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [Install another web search engine](#web-search-qwant-is-removed)                                              | an app or group uses Qwant                                         |
| [Update telemetry queries for the pseudonym](#telemetry-spans-show-a-pseudonym-instead-of-the-user)            | dashboards or queries use the user or conversation fields          |
| [Rename metrics in dashboards and alerts](#telemetry-metric-and-attribute-names-follow-opentelemetry)          | dashboards or alerts use the old metric names                      |
| [Check the start command and Prometheus address](#telemetry-start-command-prometheus-address-and-auto-instrumentation) | you start iHub with your own command, or scrape from another host |

### Recommended

| Check                                                                                       | Affects you if                                      |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| [Review MCP gateway approvals](#mcp-the-gateway-asks-for-approvals-and-sign-in-checks-the-issuer) | MCP clients use tools that need approval            |
| [Let iHub read users' iFinder profiles](#ifinder-documents-open-only-in-a-search-profile-the-user-may-use) | users open iFinder documents outside the default profile |

### No action — users or admins may notice

[Fewer approvals for built-in read tools](#tool-approval-which-built-in-tools-count-as-reads-has-changed) ·
[project chats start in the start page's default app](#projects-new-chats-start-in-the-start-page-s-default-chat-app)

## Chat: only the owner can approve or message a running answer

**For:** admins · developers · **Action:** required before upgrading, only if admins or scripts
answer other users' runs

**Affects you if:** admins or scripts answer approvals or questions in other users' runs, rate
their answers or message them, or stop anonymous runs by run ID alone.

Only the person who started a chat can now message its running answer, answer its approvals and
questions, and rate its answers. Before, every admin could do this in any run.

- Admins still read, stop and delete every run. Stopping or deleting another user's run is written
  to **Admin → Audit Log**.
- In **Admin → Agents → Pending Approvals & Questions**, answering a user's entry without an
  approver group returns `403 FORBIDDEN`.
- Unchanged: approvals with an approver group, agent runs, and workflow runs a trigger started.
- A run without sign-in is handled only from the browser session that started it.

| Call                                                          | Now returns                                                                                                                        |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/runs/{runId}/human-events` with `kind: "steer"`    | `403 RUN_STEER_FORBIDDEN` to anyone but the owner, `409 RUN_NOT_ACTIVE` while the run waits for an approval, `429 RATE_LIMITED` after 30 messages of one caller in a minute |
| `POST /api/runs/{runId}/interactions/{id}/answer`             | `403 FORBIDDEN` to an admin who is not the owner                                                                                   |

**What to do:**

1. Have owners answer the approvals and questions of their own runs, such as scheduled tasks they
   started.
2. Give a script that stops anonymous visitors' runs an admin sign-in.

**If you do nothing:** these calls return `403` and the approvals stay pending. No setting
restores the old behaviour.
**Learn more:** [Runs API → Human events](../../run-ledger.md#human-events)

## Tool approval: which built-in tools count as reads has changed

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** you use **Ask unless it only reads** under **Admin → Security → Tool
approval**, on an integration or on a tool. Otherwise nothing changes for you.

Every tool iHub ships now declares whether it only reads or changes something. This changes what
users confirm under **Ask unless it only reads**:

- **No longer asked:** the project knowledge searches, in company apps and in shared personal
  apps, and `read_memory`, `read_inbox`, `list_tasks`, `evidence_collect`,
  `evidence_validateQuotesFastPath` and `preview_pdf`.
- **Now asked:** finding a website's pages for a website corpus (`website_corpus_discover`). It
  starts a corpus and can remove older ones, so it counts as a change. The integration lists it as
  changed until you mark it reviewed.
- **Workflow and agent steps** that set `parallelToolCalls: true` now also run these reads at the
  same time, for example `read_memory` and `read_inbox`. The model still gets the results in order.

**What to do:**

1. To keep confirming these reads, set **Always ask** for the tool or the integration.
2. To let website discovery run without a question, set its **Side effect** to read under
   **Admin → Integrations** → the installation → the action.

**If you do nothing:** users confirm fewer reads, and confirm every website discovery.
**Learn more:** [Tool approval → Side effect and data flow](../../tool-approval.md#side-effect-and-data-flow)

## MCP: the gateway asks for approvals, and sign-in checks the issuer

**For:** admins · **Action:** recommended

**Affects you if:** MCP clients use the MCP gateway with tools that need approval, or users sign
in to an MCP server with per-user OAuth.

Until now, the MCP gateway refused every tool that needs a person's approval. It now asks the
person through their MCP client and runs the call once they approve. A client that cannot ask
still gets the refusal. What the person sees depends on the client, and a client can be set up to
approve on its own.

For per-user sign-in, iHub now refuses authorization server metadata whose `issuer` does not
match the address it was fetched from (RFC 8414). Users then cannot sign in to that server.

**What to do:**

1. If MCP clients must never run an approval-gated action, switch the action off on the
   installation. Or remove the integration from the grants of the groups and OAuth clients that
   use the gateway.
2. If users cannot sign in to a per-user OAuth MCP server after the upgrade, ask its operator to
   fix the `issuer` in its metadata.

**If you do nothing:** MCP clients that can ask run approval-gated tools once the person approves.
**Learn more:** [MCP Integration → Approval through the client](../../mcp-integration.md#approval-through-the-client-elicitation)

## Web search: Qwant is removed

**For:** admins · **Action:** required after upgrading, only if you use Qwant

**Affects you if:** an app or group uses the Qwant web search. Before the upgrade, you find it
under **Admin → Integrations**. Otherwise nothing changes for you.

Qwant blocks requests from most data centres, so it rarely returned results. On the first start,
the upgrade removes the Qwant installation and its grants from the groups. Apps that used Qwant
switch to **Auto**: the first engine the user may use, in the order Brave Search, Staan, others.
The grant for all web search engines stays.

**What to do:**

1. Install a replacement under **Admin → Integrations → Catalog → Web search**. **Brave Search**
   and **Staan** need an API key. Your own **SearXNG** instance needs none: see
   [Web tools → SearXNG](../../web-tools.md#searxng-your-own-search-gateway).
2. Test the connection.

**If you do nothing:** web search works only with models that search on their own (Google,
OpenAI, Anthropic).
**Also removed:** `QWANT_SEARCH_ENDPOINT`, `QWANT_SEARCH_USER_AGENT`, the tool `qwantSearch`, and
the `blocked` result with its `blockedBy` field in the web search connection test.
**Learn more:** [Web tools](../../web-tools.md)

## Apps: the model can no longer call other apps as tools

**For:** admins · **Action:** required before upgrading, only if apps or agents use other apps

**Affects you if:** an app lists other apps under **Apps as Tools** in the app editor, an agent
profile lists apps, or the preview feature **App-as-Tool** is on.

A model could hand a question to another app as a tool (`app__<appId>`, the "concierge" pattern),
in a chat and in Agent Factory runs. This is removed, together with the **Apps as Tools** section
of the app editor, the apps field of the agent editor and the feature **App-as-Tool**.

- The upgrade removes the feature setting and every app's `apps` list. The app then answers on
  its own, over MCP and A2A too.
- An app that required `appAsTool` loses that entry. If App-as-Tool was off, the upgrade also
  disables the app, so it stays hidden.
- Agent profiles keep their `apps` list, but iHub ignores it.
- MCP and A2A clients, Microsoft 365 Copilot among them, still call apps as `app__<appId>`.

**What to do:**

1. Before upgrading, note which apps list other apps and which agent profiles list apps.
2. To let one request use several apps, build a workflow and assign it to the app. Or let an
   external client reach the apps through the MCP gateway.
3. After upgrading, enable again under **Admin → Apps** any app that users should see.

**If you do nothing:** these apps answer alone, without the other apps.
**Learn more:** [Workflows](../../workflows.md)

## Document templates: the design now comes from the Office files

**For:** admins · **Action:** required before upgrading, only if you use document templates

**Affects you if:** **Admin → Document templates** lists at least one template.

A document template now holds a name, the company name, brand colours, PDF margins and Word
fields. The design lives in your Word and PowerPoint templates.

- **PDFs** follow the brand colours and the Word template's page and margins, without letterhead
  or logo.
- **PowerPoint** finds its layouts by itself. A text slot is a placeholder named like `Kicker`.
- **Chat export** keeps its built-in designs where no template is set.

The upgrade rewrites every `contents/document-templates/<id>/template.json` and cannot be undone.
Files with removed settings are refused.

**What to do:**

1. Back up the logo, font and letterhead files of your templates: the upgrade deletes them.
2. Put the logo and letterhead into the Word template (first-page header) and the PowerPoint
   template (master and layouts).
3. Check what the Word template's page setup gives your PDFs.

**If you do nothing:** your documents lose their logo and letterhead, and the files are gone.
**Also removed:** logo, fonts, font size and font files, page size, orientation, Word and
PowerPoint margins, header, footer, page numbers, logo position, PDF base design, letterhead PDFs,
PowerPoint layout choices, extra text slots, footer text, slide numbers and slide format.
**Learn more:** [Document templates](../../document-templates.md)

## Projects: uploaded files are now kept as originals

**For:** admins · **Action:** required before upgrading, only if you must not store original files

**Affects you if:** your installation must keep no original files, for example because your
compliance statement says so.

A file uploaded to a project is now kept next to its text, encrypted the same way. Users can
download it again and hand it to an app as the file it was. Until now a project kept only the
text.

- Projects follow the chat upload setting **Admin → Chat History → Uploaded files → What the
  server keeps**. Its default keeps the file and its text.
- Project storage grows by the size of the uploaded files. Documents uploaded before the upgrade
  stay text only.
- A project keeps an original as long as the document. Editing a document's text removes it.
- An app's own upload setting and the retention in days apply to chats only.

**What to do:** before upgrading, set **What the server keeps** to **Only the text (the server
extracts it and discards the file)**. This applies to chat uploads too.

**If you do nothing:** iHub stores the original of every new project upload. Plan for the storage.
**Configure:** `platform.uploads.storageMode`: `original_and_text` (default) or `server_text_only`.
**Learn more:** [Projects → Uploads](../../projects.md#uploads)

## Projects: new chats start in the start page's default chat app

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** you set a **Default chat app** for the start page but no **Default app for
project chats**.

The start page's default chat app is now also the default app of project chats. On such an
installation, new project chats start in that app instead of the first app in the list.

For a new project chat, iHub tries the project's own default app, then **Default app for project
chats**, then the start page's **Default chat app**, then the first app that allows projects. It
skips an app the user cannot use or that does not allow projects. The start page's **Default chat
app** can now be chosen even when the start page hides the chat input.

**What to do:** nothing. To keep project chats off the start page's app, choose an app under
**Admin → Projects → Project settings → Default app for project chats**.

**If you do nothing:** new project chats start in the start page's default chat app (**Admin → UI
Customization → Start & apps page → Default chat app**).
**Learn more:** [Projects → Chats in a project](../../projects.md#chats-in-a-project)

## EU AI Act: iHub no longer stores text watermark keys

**For:** admins · developers · **Action:** required before upgrading, only if you created watermark
keys in iHub

**Affects you if:** you created text watermark keys in iHub, or a script calls the watermark key
API. Check whether `contents/config/watermark-keys.json` exists.

iHub no longer holds a watermark key. iFinder's vLLM image holds the key and marks the answers;
iHub asks it to watermark and checks the result. The upgrade removes iHub's key store, its admin
API and the key file `config/watermark-keys.json`.

**What to do:**

1. Before upgrading, copy `contents/config/watermark-keys.json` if you still need its keys.
2. Set the key where vLLM runs. A standalone detector can hold retired keys.
3. Under **Admin → Models**, set the model's **Output marking** to **vLLM watermark**.
4. Remove calls to the endpoints listed below from your scripts.

**If you do nothing:** the keys are deleted with the upgrade, and the endpoints no longer exist.

| Removed endpoint                                              |
| ------------------------------------------------------------- |
| `GET /api/admin/eu-ai-act/watermark-keys`                     |
| `POST /api/admin/eu-ai-act/watermark-keys`                    |
| `POST /api/admin/eu-ai-act/watermark-keys/:keyId/_activate`   |
| `POST /api/admin/eu-ai-act/watermark-keys/:keyId/_reveal`     |
| `DELETE /api/admin/eu-ai-act/watermark-keys/:keyId`           |

**Learn more:** [Text watermarking](../../ai-act-text-watermarking.md)

## Projects: iFinder items in projects need the iFinder grant

**For:** admins · **Action:** required before upgrading, only if a group narrows its integrations

**Affects you if:** a group whose members use iFinder in projects lists single integrations in its
**Integrations** permission instead of `*`. The shipped groups grant `*`, so they see no change.

iFinder documents and saved iFinder searches in projects now need the iFinder grant, as the iFinder
tools in a chat already did. The **Integrations** permission must hold `*`, `ifinder` or
`com.intrafind/ifinder`.

- Without the grant, a project's iFinder pickers, adding or changing an iFinder item, and changing
  a smart collection return 403 `INTEGRATION_NOT_GRANTED`. Such a user sees no smart collections.
- A member without the grant can open a shared project, but its iFinder items are unavailable and
  iHub sends iFinder no request. A chat answers without them and does not name them. The project
  page still lists them by name.
- A document linked from another project is named after its original. Such a member does not see
  that name in a chat or in the link's details when the original is an iFinder item, or when iHub
  cannot check it for them because its project was deleted or is not theirs.
- Refused requests count as the security event `integration_not_granted`.

**What to do:** in **Admin → Groups**, add `ifinder` to the **Integrations** permission of each
such group.

**If you do nothing:** the members of those groups lose their iFinder documents in projects.
**Learn more:** [Projects → Who can read a project](../../projects-data-protection.md#who-can-read-a-project)

## iFinder: documents open only in a search profile the user may use

**For:** admins · **Action:** recommended, only if iHub cannot read your users' search profiles

**Affects you if:** users open iFinder documents found outside the default search profile, and the
server log (debug) shows `Could not read the search profiles of the user`.

A document's preview, download and details could open in a search profile the user was not offered.
They now open only in a profile iHub knows the user may use. This closes a gap, but some requests
that worked before are now refused with 403 `INTEGRATION_SCOPE_NOT_ALLOWED`.

- A document opens in the installation's default profile, in one of the user's own profiles on the
  allow-list, or in the profile the app pins or starts in.
- iHub no longer reads the document in the pinned profile instead of the one asked for.
- When iHub cannot read the user's profiles from iFinder, only the default profile and the app's
  profile open. Before, any profile was passed on.

**What to do:** in iFinder, give users the feature `fi_ifinder_allow`, so iHub can read their
profiles.

**If you do nothing:** for those users, documents from other profiles do not open. Search still
works.
**Learn more:** [iFinder → Troubleshooting](../../iFinder-Integration.md#troubleshooting)

## Telemetry: spans show a pseudonym instead of the user

**For:** operators · **Action:** required after upgrading, only if queries use the old user or
content fields

**Affects you if:** dashboards, trace queries or collector rules use `user.id`, `user.groups`,
`gen_ai.conversation.id`, or the events `gen_ai.content.*` and `gen_ai.choice`.

Telemetry spans no longer name the user in clear text, and captured prompts and answers use the
current OpenTelemetry format.

![The User on spans setting set to Pseudonymised under Content & Privacy on the Telemetry page](../../assets/screenshots/releases/telemetry-user-on-spans.png)

- The LLM span carries `user.hash`, a keyed hash of the user, instead of `user.id`. Only **Clear
  text user id** under **Admin → Telemetry → User on spans** exports `user.id`.
- `user.groups` is no longer exported. `gen_ai.conversation.id` is hashed unless the mode is
  clear text.
- Captured content moves from the events `gen_ai.content.prompt` and `gen_ai.content.completion`
  to the span attributes `gen_ai.input.messages` and `gen_ai.output.messages`. `gen_ai.choice` is
  gone.
- Captured content is redacted (email addresses, phone numbers, IBANs, keys) and capped at 4,096
  characters. A larger `events.maxEventSize` is lowered to 4,096.

**What to do:**

1. Switch queries on `user.id` to `user.hash`. Or choose **Clear text user id** where your works
   agreement allows it.
2. Switch queries on the content events to `gen_ai.input.messages` and `gen_ai.output.messages`.
3. For analysis by group, use **Admin → Usage Reports** or **Admin → Audit Log**. Spans have no
   replacement for `user.groups`.

**If you do nothing:** queries on the old fields return no data.
**Configure:** `telemetry.spans.userIdMode`: `pseudonymised` (default), `off` or `clear`.
**Learn more:** [Telemetry → User identity on spans](../../telemetry.md#user-identity-on-spans)

## Telemetry: metric and attribute names follow OpenTelemetry

**For:** operators · **Action:** required after upgrading, only if dashboards or alerts use the old
names

**Affects you if:** your dashboards, alerts or recording rules use one of the old names in the
table.

The LLM and runtime metrics now follow the current OpenTelemetry semantic conventions (GenAI
conventions v0.1.0). Dashboards and alerts on the old names show no data until you update them.
The dashboards and alerts in `docs/observability/` already use the new names.

| Before                                                                  | Now                                                                                                                                                                            |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `gen_ai.client.operation.duration`                                      | `gen_ai.client.inference.duration`, with the buckets of the conventions up to 60 seconds                                                                                       |
| `gen_ai.client.token.usage` with `gen_ai.token.type` `input` / `output` | `gen_ai.client.inference.usage.input_tokens` / `.output_tokens` (counters, for totals) and `gen_ai.client.inference.operation.input_tokens` / `.output_tokens` (histograms, per call) |
| `gen_ai.client.token.usage` with `cache_read` / `cache_write` / `reasoning` | `gen_ai.client.inference.usage.cache_read.input_tokens`, `.cache_write.input_tokens`, `.reasoning.output_tokens`                                                           |
| `process.runtime.nodejs.event_loop.delay`                               | `nodejs.eventloop.delay.*` (with percentiles) and `nodejs.eventloop.utilization`                                                                                               |
| `process.runtime.nodejs.memory.usage`                                   | `process.memory.usage` (resident set size); heap figures are `v8js.memory.heap.*`                                                                                              |
| `gen_ai.provider.name` for Google, Bedrock, OpenAI Responses API        | `gcp.gemini`, `aws.bedrock`, `openai`                                                                                                                                          |
| Resource attribute `deployment.environment`                             | `deployment.environment.name`; the upgrade renames it in `telemetry.resource`                                                                                                  |
| Prometheus: a random `service.instance.id` per process                  | `<host>-w<worker>`, and every series carries a `cluster_worker_id` label                                                                                                       |

- A failed call now also records its tokens (`0`) with `error.type`.
- `ihub.auth.events` reports an unknown `auth.provider` or `auth.event` as `other`.

**What to do:**

1. Replace the old names in dashboards, alerts and recording rules. In Prometheus,
   `gen_ai_client_token_usage_sum{gen_ai_token_type="input"}` becomes
   `gen_ai_client_inference_usage_input_tokens_total`.
2. In Prometheus mode, aggregate series across server processes with `sum`, or with `max` for the
   active-user gauges.

**If you do nothing:** panels on the old names stay empty, and alerts on them never fire.
**Learn more:** [Telemetry → Metrics](../../telemetry.md#metrics)

## Telemetry: start command, Prometheus address and auto-instrumentation

**For:** operators · **Action:** required after upgrading, only if you start iHub with your own
command

**Affects you if:** you start the server with your own command instead of the Docker image,
`npm start` or the binary. Or a new installation's Prometheus endpoint is scraped from another
host.

- **Start command:** the server now starts through a small bootstrap. The Docker image, `npm start`
  and the binary do this already. A custom start command needs the flag for HTTP and Express spans.
- **Prometheus address:** a new installation binds the Prometheus endpoint to `127.0.0.1` instead
  of `0.0.0.0`. Existing configurations keep their value.
- **Auto-instrumentation** covers HTTP, `fetch` and Express only. DNS, network socket and
  file-system spans are gone, and winston no longer sends log records. URLs are exported without
  query string, inbound spans without the caller's IP address.
- **No provider:** a missing or unknown `telemetry.provider` now exports nothing and logs a
  warning. Before, it wrote spans and metrics to the container log.

**What to do:**

1. Start a custom command with `node --import ./server/instrumentation.mjs`, then restart.
2. On a new installation scraped from another host, set `telemetry.exporters.prometheus.host` in
   `platform.json` and restart.
3. For log export, turn on `telemetry.logs.enabled`.

**If you do nothing:** a custom start command produces no HTTP and Express spans, and Prometheus on
a new installation is reachable only from the same host.
**Learn more:** [Telemetry → Quick start](../../telemetry.md#quick-start)

## Windows: installations before 5.6.2 can update in place again

**For:** operators · **Action:** required before upgrading, only for Windows installations older
than 5.6.2

**Affects you if:** iHub runs on Windows in a version older than 5.6.2.

On these installations, `--update` and **Admin → Updates** reported these errors, although a
newer release existed:

> No binary available for platform: windows

> No download URL available for this platform

Their updater looks for a `-windows.tar.gz` archive, and releases only had `-win.zip`. Every
release now also carries `ihub-apps-v<version>-windows.tar.gz`, with the same files. It is listed
in the signed `checksums.sha256` like the other archives. From 5.6.2 on, iHub updates from
`-win.zip`.

**What to do:**

1. Back up `contents\` before you update. The updater of these versions takes no configuration
   snapshot and does not check signatures.
2. Update with `--update` or **Admin → Updates**.
3. Files added after the old updater was written, such as `browser-extension\`, stay missing until
   the next update, which runs with 5.6.2 or later.

**If you do nothing:** the update has no configuration snapshot to roll back to.
**Learn more:** [Installation → Binary installation updates](../../INSTALLATION.md#binary-installation-updates)
