# Features — 5.7.6

## Highlights

**For:** users · admins

The most important changes of this release, in plain words:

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

## Personal apps: set how the chat starts and which models it uses

**For:** users · **Available:** on by default

Authors of a personal app can now set more of what an admin sets in a company app.

![The Advanced group of the personal app editor with greeting, input type, answer format and auto-start](../../assets/screenshots/releases/personal-apps-advanced.png)

- **Advanced** sets the greeting, the input, plain or formatted answers, a start form and
  **Auto-start conversation**. None of it gives the app a tool or more data.
- **Models:** limit the app to a list of models, or always use its preferred model.
- **Web search**, where your admin allows it: set how many pages the app opens per answer.
- **Projects**, where your admin allows them: the app answers from up to three projects. Each
  person gets documents only from projects they may use themselves.
- **The builder** proposes models, research settings and projects as items you tick.

**For admins:** the limit is **Most pages an app may open per answer** under **Admin → Apps →
Personal apps → Settings** (10 by default). **Projects** on the same page is off by default.
**Learn more:** [Personal apps → The editor](../../personal-apps.md#the-editor)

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
