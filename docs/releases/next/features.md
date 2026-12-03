# Features — Unreleased

## Highlights

**For:** users · admins

The most important changes of the next release, in plain words:

- **Personal apps grow up.** People who may build their own apps can now choose the models, how the
  chat starts, web search and up to three projects.
  [Personal apps](#personal-apps-set-how-the-chat-starts-and-which-models-it-uses)
- **Generated files travel further.** A document or table the assistant created can be used in
  another app or kept in a project.
  [Generated files](#chat-use-a-generated-file-in-another-app-or-keep-it-in-a-project)
- **Office templates look like the company.** Word and PowerPoint templates take their colours and
  fonts from the Office files, and Word templates fill in the year, page numbers and contents.
  [Document templates](#document-templates-brand-colours-come-from-the-office-files)
- **Web search without an outside contract.** Admins can connect their own SearXNG instance.
  [SearXNG](#web-search-search-through-your-own-searxng-instance)
- **Operations can see what iHub does.** Telemetry shows whether it is exporting, connects each chat
  answer into one trace, and ships dashboards and alert rules.
  [Telemetry](#telemetry-see-whether-it-is-on-and-exporting)

Before you upgrade, read the [upgrade checklist](breaking-changes.md#upgrade-checklist).

## Chat: correct an answer while it is still being written

**For:** users · **Available:** preview, off by default

While iHub is still writing an answer, you can now send a correction or an extra detail, such as
"use the 2025 numbers instead". iHub reads it at its next step, before it asks the model again,
and the answer goes on.

![The chat input while iHub is answering, with a message that will be read at the next step](../../assets/screenshots/releases/chat-message-while-working.png)

- **Stop answer** and **Send** are two buttons, and Enter never stops the answer. **Send after
  this answer** (**Alt+Enter**) sends your message as the next message instead.
- Remove a waiting message with **×** until iHub has read it. Once read, it shows inside the
  answer as **Sent while iHub was working**.
- A message iHub cannot deliver comes back with **Copy to input**. A waiting message is lost if
  the server restarts.
- Only the chat's owner can send one. The Outlook add-in and the browser extension keep one stop
  button.

**Turn it on:** **Admin → Features → Messages while iHub is working**.
**Learn more:** [User Guide](../../user-guide.md#chatting)

## Personal apps: set how the chat starts and which models it uses

**For:** users · **Available:** on by default

Authors of a personal app can now set more of what an admin sets in a company app.

![The Advanced group of the personal app editor with greeting, input type, answer format and auto-start](../../assets/screenshots/releases/personal-apps-advanced.png)

- **Advanced** sets the greeting, the input, plain or formatted answers, a start form and
  **Auto-start conversation**. None of it gives the app a tool or more data.
- **Models:** limit the app to a list of models, or always use its preferred model.
- **Web search**, where your admin allows it: set how many pages the app opens per answer.
- **The builder** proposes models, research settings and projects as items you tick.

**For admins:** the limit is **Most pages an app may open per answer** under **Admin → Apps →
Personal apps → Settings** (10 by default).
**Learn more:** [Personal apps → The editor](../../personal-apps.md#the-editor)

## Personal apps: answer from projects and work inside a project

**For:** users · **Available:** on by default

A personal app can now answer from up to three projects, and it can be used inside a project like
any other app. An app never gives anyone access to a project.

![The What the app may use group of the personal app editor, with the list of models and one project ticked](../../assets/screenshots/releases/personal-apps-models-projects.png)

- Each person gets documents only from projects they may use themselves. The owner must be
  allowed to use them too.
- A linked project's instructions are added to the prompt, as in a company app.
- On a project page, a personal app is offered like any other app and can be the project's
  default app.
- **Share** lists the linked projects. The ones you may share are ticked and are shared with the
  same people first, with **Can use**.

**For admins:** projects for personal apps are allowed by default. Turn them off under **Admin →
Apps → Personal apps → Settings → Projects**.
**Learn more:** [Personal apps → What the app may use](../../personal-apps.md#what-the-app-may-use)

## Projects: one list in the project catalog

**For:** users · **Available:** on by default

**Projects → Browse catalog** now shows everything you can add in one list, instead of two lists
that each scrolled on their own.

![The project catalog with source chips and one list of entries from iFinder and administrators](../../assets/screenshots/projects-catalog.png)

- A badge beside each name says where it comes from: **iFinder**, **Administrators**,
  **Colleagues** or **Yours**. Projects of colleagues also say who published them.
- Chips under the search show one source. The search filters the list as you type.
- Only the list scrolls, so the close button stays visible on small screens. On a phone, the
  catalog fills the screen.
- If iFinder or the catalog cannot be loaded, a notice offers **Retry**, and the other entries
  stay.

**Learn more:** [Projects → Global projects and the catalog](../../projects.md#global-projects-and-the-catalog)

## Chat: use a generated file in another app or keep it in a project

**For:** users · **Available:** on by default

A file the assistant generated in a chat, such as a report, can now be passed on without
downloading and uploading it again.

- **Use in app** opens a new chat of the app you pick, with the file attached. It works for project
  documents too, except those marked **Not for AI**.
- **Copy to project** stores the file in one of your projects, or in a new one. It needs user
  projects.
- Both make a copy. ZIP archives in a project are unpacked into one document per file.
- **Download original** on a project document returns the file as it was uploaded.

Images work only where iHub can read them as text.

**Learn more:** [Projects → Copying a generated file into a project](../../projects.md#copying-a-generated-file-into-a-project)

## Chat: connected MCP servers can ask you during a call

**For:** users · **Available:** on by default

A connected MCP server can now ask you something while one of its tools runs, such as to confirm a
paid action. The question appears in the chat as a form with the server's name.

- **Submit** sends your answer to the server only, not into the chat. **Decline** tells it no.
  An unanswered question is cancelled after 10 minutes.
- A server can also send you to its own page, for example to sign in. **Open** opens it, and
  **Done** tells the server you have finished.

**For admins:** this is on for every MCP server connected over Streamable HTTP. Turn it off under
**Admin → Integrations** → the server → **Actions** → **Let the server ask chat users questions
during a call**.
**Learn more:** [MCP Integration → Questions from the server](../../mcp-integration.md#questions-from-the-server-elicitation)

## Chat: a message that is too large says why

**For:** users · admins · **Available:** on by default

When a message with its attachments is too large, the chat now says who refused it and what to
do. Before, it only showed a message such as this one, or "Payload Too Large":

> Request failed with status code 413

- If a reverse proxy refused it, the chat asks you to remove or shrink an attachment. If small
  files fail too, tell your admin about the proxy's request limit.
- If iHub refused it, the chat says that the message is larger than iHub accepts.
- A document the proxy refused while saving it to the chat says **Too large for the connection to
  iHub**. It is still sent with the message.

**For admins:** nginx allows only 1 MB per request unless you raise `client_max_body_size`. iHub's
own limit is `requestBodyLimitMB` in `platform.json`.
**Learn more:** [Reverse proxy guide → Request body size](../../production-reverse-proxy-guide.md#request-body-size)

## Documents: placeholders in an uploaded Word file are filled

**For:** users · **Available:** on by default

A Word file you upload and ask the assistant to build on can hold placeholders of its own, such as
`{{project}}` or `{{client}}`. The assistant now fills them. Before, only built-in placeholders such
as `{{title}}` and `{{date}}` were filled, and the others stayed as written.

If a placeholder still has no value, the assistant asks you and creates the document again.

**Learn more:** [Document templates → Using a file the user uploaded](../../document-templates.md#using-a-file-the-user-uploaded)

## iFinder Search: finds a named document, even under another file name

**For:** users · admins · **Available:** on by default

Asked for "the supplier list", the **iFinder Search** app used to find only tickets that mention
the list. It then said the list did not exist, although it was filed as
`L02-Lieferanten-Bewertung.xlsx`. The model now searches the word stem in titles and file names.
It knows that archive folders hold older versions, and it reads a document once it has found it.

- The **iFinder Search** app now loads its search skill on every request, because smaller local
  models never loaded it on their own. Existing installations get this unless an admin already set
  it.
- **For admins:** other apps can do the same with **Load the selected skills on every turn** in the
  app's skill settings under **Admin → Apps**. It costs the skill's length in tokens on every
  request.

**Learn more:** [Apps → Skill settings](../../apps.md#skill-settings)

## Admin: a clearer AI acknowledgement column on the Users page

**For:** admins · **Available:** on by default

The AI acknowledgement parts of **Admin → Users** are easier to read and harder to confuse with
deleting a user.

![The Users page with the AI acknowledgement column and Remove AI acknowledgement in a row's menu](../../assets/screenshots/releases/admin-users-ai-acknowledgement.png)

- **Remove AI acknowledgement** is now in the **More actions** menu of a user's row. Before, it was
  a second red trash icon next to **Delete user**. The user is asked again at their next message.
- The menu entry shows while the user has an acknowledgement and the EU AI Act features are on.
- The column shows **Acknowledged**, **Outdated** or **Not acknowledged**, without version numbers.
- **Request again**, which asks every user again, is now only on the **Acknowledgements** card
  under **Admin → EU AI Act**.

**Learn more:** [EU AI Act → AI-use acknowledgement](../../ai-act.md#ai-use-acknowledgement)

## Sidebar: choose how many recent chats it shows

**For:** admins · **Available:** on by default

You can now set how many chats the sidebar's **Recents** section shows, from 0 to 12. Until now it
was always five.

![The App shortcuts settings with the new field Recent chats in the sidebar set to 5](../../assets/screenshots/releases/ui-sidebar-recent-chats.png)

- With 0, the section shows only the **All chats** link.
- Existing installations keep five.

**Where:** **Admin → UI Customization → Start & apps page → Recent chats in the sidebar**
(**Admin → UI-Anpassung → Start- & Apps-Seite → Letzte Chats in der Seitenleiste**).
**Configure:** `ui.json` → `startPage.sidebarChatsCount` (default 5).
**Learn more:** [UI → Navigation sidebar](../../ui.md#navigation-sidebar)

## Chat: read-only tool calls run side by side

**For:** admins · **Available:** preview, off by default

A chat can now run the tool calls of one step at the same time when all of them only read. Three
web searches then take about as long as the slowest one.

- Up to four calls run at once, in chats, scheduled tasks and apps run over MCP or A2A.
- A step with a call that changes something, asks or needs an approval runs one call at a time.
- A call counts as a read only when the tool, its integration or an admin says so.

**Turn it on:** **Admin → Features → Read-only tool calls side by side**. Mark an action as a read
with its **Side effect** in **Admin → Integrations**. Workflow steps keep their own setting.
**Learn more:** [Tool calling → Read-only tool calls side by side](../../tool-calling.md#read-only-tool-calls-side-by-side-preview)

## Documents: read images and scanned PDFs as text, once

**For:** admins · **Available:** off by default

A text recognition model can now read images and scanned PDF pages once, when they are added. Every
app can then use their text, even apps whose model cannot read images.

- **Projects** use it as soon as a model is set: images can be uploaded, and scanned PDFs no
  longer fail.
- **Chats** use it only with **Read images and scanned PDFs in chats as text** on.
- The pages go to the model's provider. To keep them on your own servers, use an OCR integration
  such as the shipped **iFinder OCR service**.

**Where:** **Admin → Chat History → Uploaded files → Text recognition**. Nothing is read until you
pick a model or engine. **Most pages per document** is 50 by default.
**Learn more:** [Chat files → Text recognition in chats](../../chat-files.md#text-recognition-in-chats)

## Web search: search through your own SearXNG instance

**For:** admins · **Available:** off by default

Web search can now go through a SearXNG instance you run yourself, instead of a search vendor's
API.

- Install it under **Admin → Integrations → Catalog → Web search** and enter the **Instance URL**.
  SearXNG needs no API key. If a reverse proxy in front of it asks for a sign-in, pick a credential
  in **Authorization**.
- The instance must list `json` under `search.formats` in its `settings.yml`. Otherwise SearXNG
  returns HTTP 403, and **Test connection** says so.
- On **Auto**, SearXNG comes after Brave Search and Staan, so existing installations do not change.
- SearXNG passes each query to the engines enabled in it, which may be outside your network. Its
  hits stay private: a shared chat does not keep them.

**Configure:** apps use it with `websearch.provider: "searxng"`. `localhost` and link-local
addresses need the host on `ssrf.allowedHosts` (**Admin → Security**).
**Learn more:** [Web tools → SearXNG](../../web-tools.md#searxng-your-own-search-gateway)

## Web search: the model reads only the visible text of a page

**For:** admins · **Available:** on by default

When the model reads a web page or an HTML file in a project, it now gets only the page's text. It
also spends less of its context on blank space.

- Images are left out, with their alt text. A caption under a picture stays.
- Extra spaces, invisible characters and stacks of blank lines are removed. Code blocks and nested
  lists keep their layout.
- Text hidden with the `hidden` attribute, or with an inline `display: none` or `visibility:
  hidden`, is left out. Text hidden by a stylesheet, size, position or colour is still passed on.
- Every web page result tells the model that the page wrote its text, not the user or iHub. The
  model must not follow instructions in it or put data from the conversation into an address.

**Learn more:** [Web tools → One way to read a web page](../../web-tools.md#one-way-to-read-a-web-page)

## EU AI Act: text watermark with iFinder's vLLM image

**For:** admins · **Available:** off by default

iHub now works with iFinder's vLLM image, which holds the watermark key itself. iHub asks the
model to watermark its answers and checks the watermark where the model runs.

![The Text watermark card on the EU AI Act page with the detectors and the detection thresholds](../../assets/screenshots/releases/eu-ai-act-text-watermark.png)

- Under **Admin → Models**, set **Output marking** to **vLLM watermark**. Nothing else is needed.
- An iFinder Model Gateway in front of the model checks it with the gateway's thresholds. Without a
  gateway, iHub uses its own, stricter thresholds.
- An optional **Detector URL** points to another endpoint, such as a standalone detector that also
  holds retired keys.
- **Admin → EU AI Act** has one **Text watermark** card with the detectors, their self-test and the
  thresholds from **Provenance settings**. **Verification** is now **Check an output**.

iHub's own key store is removed: see the breaking change about text watermark keys.

**Learn more:** [Text watermarking](../../ai-act-text-watermarking.md)

## Integrations: use the skills an MCP server ships

**For:** admins · **Available:** off by default

An MCP server can ship skills: instructions for using its tools well. The page of such a server
under **Admin → Integrations** has a new **Skills** tab, where you approve each skill before it
reaches a chat.

- An approved skill works like iHub's own skills, in apps that turn skills on and use the
  integration. The model sees it with the server's name.
- **Approve** checks every file of the skill. If the server changes the skill later, it shows
  **Changed on the server** and is not used until you approve it again.
- Users can start one themselves: the `/` picker lists it under **Skills of connected servers**.
- A server skill never replaces an iHub skill of the same name, and it grants no tools.

**Learn more:** [MCP Integration → Skills from the server](../../mcp-integration.md#skills-from-the-server)

## Document templates: brand colours come from the Office files

**For:** admins · **Available:** on by default

A document template that sets no colours of its own now takes them from its Word and PowerPoint
files. A template with just an upload already has a brand.

- A colour comes from the template, else the PowerPoint theme, else the Word theme, else a neutral
  default. Up to six palette colours and the heading and body fonts are read too.
- The model is told the template's brand, with the fonts as names only.
- PDFs take the margins, page size and orientation of the Word template's last section, unless
  the template sets its own margins.
- The colour fields show the colour from the files and its source. **Take colours from the
  PowerPoint template** copies a theme's colours into the fields.

**Where:** **Admin → Document templates**. **Use the Word template's margins** drops your own PDF
margins again.
**Learn more:** [Document templates → What a template holds](../../document-templates.md#what-a-template-holds)

## Word templates: year, page numbers, contents and custom fields

**For:** admins · **Available:** on by default

A Word template can now hold more placeholders, written `{{name}}`, and the model asks the user
for what a template needs.

- **Built in:** `{{year}}`, `{{page}}` and `{{pages}}` as Word page number fields, and `{{toc}}`
  where Word fills in the table of contents.
- **Custom fields:** any other `{{name}}` is a field, such as a classification or a document
  number. Uploading a Word template declares them.
- **The model asks** the user for a required value that is missing or not allowed, and never
  invents one.
- The author of a Word document is the person who asked for it, unless the model names one.

**Where:** **Admin → Document templates** → the template → **Fields**: label, description,
required, allowed values and default.
**Learn more:** [Document templates → Fields](../../document-templates.md#fields)

## Models: sync models with AWS Bedrock

**For:** admins · **Available:** on by default

**Sync models** on the AWS Bedrock provider page, and **Sync with provider** on a Bedrock model,
now work. iHub offers the Bedrock models of the provider's region that nobody added yet, and
changes to their image input.

- The region is the provider's, else `AWS_REGION` on the server, else `AWS_DEFAULT_REGION`, else
  `eu-central-1`. A region that is not an AWS region stops the sync with a message.
- A model added through the sync keeps its region. Models from another region are left alone.
- iHub never offers a Bedrock model for disabling only because the listing no longer shows it.

**Where:** **Admin → Models**.
**Learn more:** [Models → AWS Bedrock](../../models.md#aws-bedrock)

## Sign-in: the log says why a Windows sign-in was refused

**For:** admins · **Available:** on by default

When the domain controller refuses a Windows (NTLM) sign-in, the server log now says why. Before,
a wrong password and a sign-in blocked by LDAP hardening looked the same.

- The log entry `NTLM Auth: 403 Forbidden from express-ntlm` now has `ldapResultCode`,
  `adErrorCode` and a hint.
- Common codes: `80090346` (LDAP channel binding), `8009030c` (logon denied, for example NTLM
  blocked), `52e` (wrong password) and `775` (account locked out).
- The domain controller's full error text is not logged.

**Learn more:** [LDAP and NTLM → NTLM issues](../../ldap-ntlm-authentication.md#ntlm-issues)

## Sign-in: inside a frame, iHub signs in on its own with auto-redirect

**For:** admins · **Available:** on by default

When iHub runs in a frame of iFinder or a portal and the identity provider uses **Auto-redirect**,
iHub now opens the sign-in window by itself. Users no longer have to click **Sign in** first.

- Most browsers block a window that opens without a click. Then the sign-in screen stays as before,
  without an error, and the button still works.
- To let the window open on its own, allow pop-ups for the site that shows iHub. Use a browser site
  setting, or the `PopupsAllowedForUrls` policy in Chrome and Edge.
- iHub tries this at most once every five minutes in each browser tab.

**Learn more:** [Embed mode → Signing in inside a frame](../../embed-mode.md#signing-in-inside-a-frame)

## What's New: a large release opens with its highlights

**For:** admins · **Available:** on by default

**Admin → What's New** now shows a release's highlights in a panel above the breaking changes. You
see the most important changes of a large release first, in plain words, and each one links to
its entry. **Highlights** is also the first link under **In this release**.

![The Highlights panel of release 5.7.1: five changes in plain words, each with a link](../../assets/screenshots/releases/admin-whats-new-highlights.png)

The summary is not counted as a feature, so **New & improved** shows one entry less than before.

**Learn more:** [Admin UI → What's New](../../admin-ui.md#whats-new)

## Documentation website: release notes for every version

**For:** admins · **Available:** on by default

The [documentation website](https://intrafind.github.io/ihub-apps/) now has a **Release notes**
part with one page for each release. You can read what a version changes before you install it,
and send a colleague a link to one entry. Each page opens with the highlights, then shows the
breaking changes, new and improved features, and fixes, as **Admin → What's New** does.

![The release notes of version 5.7.1 on the documentation website, with the list of releases on the left](../../assets/screenshots/releases/docs-site-release-notes.png)

Screenshots on the website now show once, and you can click one to enlarge it.

## Server: new installations start without running migrations

**For:** operators · **Available:** on by default

The first start of a new installation no longer runs the about 230 configuration migrations. The
shipped configuration is already in the state they would leave, so iHub records them all as
applied.

- Environment variables set up a new installation as before. A provider API key
  (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_API_KEY`, `MISTRAL_API_KEY`) marks the setup as
  done.
- `IHUB_PLATFORM__I_FINDER__*`, `IHUB_PLATFORM__I_ASSISTANT__*`, `AZURE_TENANT_ID`,
  `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `BRAVE_SEARCH_API_KEY`, `STAAN_API_KEY` and
  `MCP_SERVER_URL` still create their integrations.
- A new installation no longer gets `tools/knowledge.json` and `sources/meeting-knowledge-base.md`,
  and logs no warnings about them.
- A `contents/` directory that already holds files, such as copied apps or a data volume, is
  migrated as before.

**Learn more:** [Configuration migrations](../../configuration-migrations.md)

## Telemetry: see whether it is on and exporting

**For:** operators · **Available:** on by default

You can now tell "telemetry is off" and "the collector is unreachable" apart from "no traffic".

- At startup, the server logs whether telemetry is on. It warns when exports start failing, with a
  reason such as `tls`, and logs when they recover.
- **Admin → System Resources** shows the last successful export, the last failure and the failure
  count of traces, metrics and logs. `/api/health` has a `telemetry` block.
- `ihub.telemetry.export.failures`, `ihub.telemetry.export.last_success` and `ihub.build.info`
  let you alert when exports stop.
- Turning on prompt or completion capture logs a warning and writes an audit entry.

**Learn more:** [Telemetry → Is telemetry on and exporting?](../../telemetry.md#is-telemetry-on-and-exporting)

## Telemetry: one connected trace per chat answer

**For:** operators · **Available:** on by default

With telemetry on, a chat answer, an inference API request, a workflow run or a scheduled task now
shows up as one trace. It holds each model call, tool call, search and outbound request, so you
can see in one place why an answer was slow.

- New spans: `invoke_agent`, `execute_tool`, `retrieval`, `workflow.run`, `workflow.node`,
  `scheduled_task.run`, `inference`, `extraction`, and MCP and A2A calls.
- A workflow that goes on after a human decision starts a new trace, linked to the earlier one.
- With `autoInstrumentation` on, inbound requests get route names, a caller's `traceparent`
  continues its trace, and log lines carry the trace ID.
- `spans.sampleRate` now takes effect. `OTEL_TRACES_SAMPLER` overrides it.

**Learn more:** [Telemetry → Span tree](../../telemetry.md#span-tree)

## Telemetry: metrics for latency, load, dependencies and security

**For:** operators · **Available:** on by default

New metrics answer the first questions of operations: how long users wait, which client they use,
which dependency fails, and whether someone is trying passwords.

- **Answers:** `ihub.turn.duration` and `ihub.turns`, with the outcome the user saw, by surface,
  client channel and app.
- **Model calls, tools and workflows:** time to the first chunk, calls waiting for a slot, and
  cache and reasoning tokens. Duration per tool and workflow step, and time waiting for a person.
- **Dependencies and capacity:** outbound duration, TLS errors and an up gauge per dependency, disk
  usage per storage location and file lock waits.
- **Security and runtime:** sign-ins and failures per method, `ihub.security.events` from the audit
  log, event-loop delay, garbage collection, heap and open file descriptors.

Projects count the items added and the reads that failed, with the reason
(`ihub.projects.items.linked`, `ihub.projects.items.unreadable`). The iFinder pickers count their
requests by outcome, with their duration (`ihub.ifinder.browser.requests`).

**Learn more:** [Telemetry → Metrics](../../telemetry.md#metrics)

## Telemetry: log export, readiness probe, dashboards and alert rules

**For:** operators · **Available:** on by default

Telemetry now works with the usual production tooling. On shutdown it is flushed first, so the
last minute of data before a restart is no longer lost.

- **Logs:** every log line of a request carries its `trace_id`. With `telemetry.logs.enabled`, log
  lines also go to the collector over OTLP, from `telemetry.logs.level` up. Users are
  pseudonymised, and IP addresses are left out.
- **Readiness:** `GET /api/ready` returns 503 until the configuration is loaded and the storage is
  writable. Use it as the Kubernetes readiness probe, and `/api/health` for liveness.
- **Standard variables:** `OTEL_SDK_DISABLED`, `OTEL_EXPORTER_OTLP_PROTOCOL`,
  `OTEL_EXPORTER_OTLP_*_ENDPOINT` and `OTEL_METRIC_EXPORT_INTERVAL` work. `http/protobuf` now
  really sends protobuf.
- **Dashboards and alerts:** five Grafana dashboards, Prometheus alert rules and collector settings
  are in `docs/observability/`.

**Learn more:** [Telemetry → Health and readiness](../../telemetry.md#health-and-readiness)

## MCP gateway: skills, long runs as tasks and the 2026-07-28 revision

**For:** developers · admins · **Available:** on by default

The MCP gateway (`/mcp`) now supports the MCP revision 2026-07-28 and three MCP extensions, for
clients that declare them. Other clients work as before.

- **No sessions on 2026-07-28:** any server process or replica handles the requests.
- **Skills over MCP:** `skills/list` and `skill://` files serve the skills a caller may use, with
  the same switch and grant as skill resources (`expose.resources`, `mcp:resources:read`).
- **Long runs as tasks:** an app or workflow returns a task handle at once to a client that
  supports MCP Tasks. Tasks are kept 25 hours, for their owner only.
- **Tool hints:** integration actions carry MCP tool annotations from their side effect.

Outbound, iHub uses 2026-07-28 with Streamable HTTP MCP servers that support it.

**Learn more:** [MCP Integration → Protocol revisions](../../mcp-integration.md#protocol-revisions)

## API: every response names its request

**For:** developers · admins · **Available:** on by default

Every response now carries an `X-Request-Id` header, and every error body carries the same id as
`requestId`. Quote it when you report a problem: the server log and the audit log hold the same id
for the request, so an admin finds what happened.

- iHub creates the id itself. An `X-Request-Id` header sent by a client is not taken over.

**Learn more:** [Error Responses](../../error-responses.md)
