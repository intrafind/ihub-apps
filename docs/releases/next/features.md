# Features — Unreleased

## Personal Apps: Configure the Chat, the Models, Web Search and Projects — and Let the Builder Do It

Authors of a personal app can now set more of what an administrator sets in an app, and the
conversation builder can propose it. Everything that adds cost or access is switched off until an
administrator allows it.

- **Advanced** (a new, closed group of the editor) sets the greeting of the empty chat, a single
  line or a tall input field, plain or formatted answers, a start form, the input panel and
  **Auto-start conversation**. None of it gives the app a tool or more data. When someone else
  opens an app with auto-start, the first answer counts against their own usage limit.
- **Models:** an app can be limited to a list of models and can lock the choice to its preferred
  model. The list only narrows what a person may use. If a person may use none of the models, the
  chat does not start and says so, instead of using a model the author excluded.
- **Web search:** an author can set how many pages the app opens per answer and add research
  guidance. **Admin → Apps → Personal apps → Settings → Most pages an app may open per answer**
  (`userApps.capabilities.webSearchLimits.maxPageReads`, 10 by default) is the limit.
- **Projects:** an app can answer from up to three projects once an administrator allows it
  (`userApps.capabilities.projects`, off by default). An app never gives anyone access to a
  project: a person gets documents only from projects they may use themselves, and so must the
  owner. A chat of a personal app runs in no project and attaches none, and a linked project's
  instructions are not added to the prompt. A published app links the projects of the company; a
  project of a person stays theirs.
- **The builder** proposes these settings. Settings that only change how the chat looks and starts
  are part of the change; a model, a list of models, research settings and projects are separate
  unticked items that you tick. It leaves out what the installation does not allow and what you
  may not use.
- **Fewer approval cards in a shared app:** the project knowledge tools do not ask before every
  search any more, because they only read and keep the data inside iHub. Web search, the page
  reader and connected systems still ask.
- **Project knowledge tools now count as reads everywhere.** Their shipped definition declares
  them read-only and internal. Where **Admin → Security → Tool approval** asks for internal tools
  "unless the call only reads", a company app that links a project no longer asks before a
  knowledge search; with "always ask" it still does.

**Before upgrading:** nothing to do. Migration V263 adds the two new settings to
`platform.userApps`; both keep the behavior of today. If you ask for approval of internal tools
unless the call only reads and want knowledge searches to ask as before, set that mode to
"always ask" for the tool.

## Read-Only Tool Calls Run Side by Side (Preview)

When a model asks for several tool calls in one step and all of them only read, a chat can now
run them at the same time instead of one after the other. Three web searches in one step take
about as long as the slowest of them. The feature is a preview and off by default: turn it on under
**Admin → Features → Read-only tool calls side by side**.

- It applies to answers in a chat, to the runs of scheduled tasks and to apps that a client runs
  over MCP or A2A. Workflow steps keep their own setting (`parallelToolCalls` of the step, off by default)
  and are not switched by the feature.
- Up to four calls run at once. A step that holds a call which changes something, asks the user a
  question or needs an approval runs one call at a time, in the order the model asked for them, as
  before.
- A call counts as read-only only when a trusted source says so: the tool itself, the definition
  of its integration, or an admin on the action (**Admin → Integrations** → the installation → the
  action → **Side effect**). What a remote MCP server says about its own tools does not count, and
  neither does an action without a declared side effect. Such calls keep running one at a time
  until an admin sets the side effect of the action to **read**.
- The model receives the results in the order of its calls, whichever call finishes first, and the
  chat lists the calls in that order, also after a reload.
- A tool's own limit still applies: a search engine that allows one request at a time handles the
  searches of a step one by one.
- A model can be excluded: clear **Read-only tool calls side by side** in the model's settings
  (`"parallelToolCalls": false` in the model file). Its chats then run every call alone.
- Every tool iHub ships now declares whether it reads or changes something. Under the approval
  mode **Ask unless it only reads** (`writes`), iHub's own read tools that declared nothing before
  are no longer asked for: `read_memory`, `read_inbox`, `list_tasks`, `evidence_collect`,
  `evidence_validateQuotesFastPath` and `preview_pdf` (the project knowledge tools already count
  as reads, see above). Tools that change something are asked for as before. Use the mode
  **Always ask** where these reads should still be confirmed.
- The same declarations change one thing without the feature: a workflow or agent step that sets
  `parallelToolCalls: true` has always run read-only calls side by side, and now counts these
  tools among them. Two calls of iHub's own read tools in one such step (for example
  `read_memory` and `read_inbox`) run at the same time where they ran one after the other before;
  the model still gets the results in the order of its calls. Steps without the setting are
  unchanged.

## Models: Sync Models with AWS Bedrock

**Sync models** on the AWS Bedrock provider page, and **Sync with provider** on a Bedrock model, now
work. iHub reads the models of the provider's AWS region (else `AWS_REGION` on the server, else
`AWS_DEFAULT_REGION`, else `eu-central-1`) and offers the models Bedrock lists that nobody added yet, and changes of image input
for the models you added from that region.

- A model added through the sync keeps that region, like a model from the connect flow.
- Models you added from another region are left alone.
- A Bedrock model is never offered for disabling because the listing no longer shows it: a model can
  use an application inference profile or a custom model that the listing does not name.
- A region on the provider that is not an AWS region stops the sync with a message instead of
  reading another region.

## Chat: A Message That Is Too Large Says So

When a message with its attachments is refused for its size, the chat now says who refused it and
what to do, instead of "Request failed with status code 413" or "Payload Too Large".

- A reverse proxy in front of iHub refused it (nginx allows only 1 MB per request unless
  `client_max_body_size` is raised): the chat asks the user to remove or shrink an attachment and
  names the proxy's request limit as the thing to tell the administrator if small files fail too.
- iHub refused it (`requestBodyLimitMB` in `platform.json`): the chat says the message is larger
  than iHub accepts.
- A document that a proxy refused while it was saved to the chat shows "Too large for the
  connection to iHub" instead of the general "Could not be saved", and is still sent with the
  message.

## Text Watermark With iFinder's vLLM Image

iHub now works with iFinder's vLLM image, which holds its watermark key itself. iHub holds no key:
it asks the model to watermark, records the answers as watermarked, and recognises the watermark
where the model is served.

- In **Admin → Models → Output marking**, choose **vLLM watermark**. Nothing else is needed: the
  watermark is detected at the image's endpoint next to the model URL, with the model's API key.
- A model whose chat goes through an iFinder Model Gateway is detected by that gateway, without a
  setting of its own. The gateway's thresholds then apply.
- Without a gateway, iHub decides from the image's results with the rule of the Model Gateway, but
  with its own thresholds, which are stricter by default. **Check an output** names the key file
  that matched and the route that decided.
- An optional **Detector URL** on the model points at another endpoint, such as a standalone
  detector that also holds retired keys.
- The EU AI Act page keeps everything about the text watermark in one card, **Text watermark**: the
  detectors with their self-test, and the detection thresholds, which moved there from
  **Provenance settings**. The card **Verification** is now called **Check an output**.
- iHub's own watermark key store and its admin API are removed, together with the key file
  `config/watermark-keys.json`: `GET /api/admin/eu-ai-act/watermark-keys`,
  `POST /api/admin/eu-ai-act/watermark-keys`,
  `POST /api/admin/eu-ai-act/watermark-keys/:keyId/_activate`,
  `POST /api/admin/eu-ai-act/watermark-keys/:keyId/_reveal` and
  `DELETE /api/admin/eu-ai-act/watermark-keys/:keyId`. The key is set where vLLM runs.

## Web Search: Search Through Your Own SearXNG Instance

Web search can now go through a [SearXNG](https://docs.searxng.org/) instance you run yourself. The
search traffic of iHub then goes to a gateway under your control instead of a search vendor's API.

- **Admin → Integrations → Web search → SearXNG** installs the engine. The **Instance URL** is
  required (`https://search.example.org`, a trailing `/search` is removed). SearXNG has no API key:
  if a reverse proxy in front of it asks for a sign-in, pick a credential in **Authorization**; it is
  sent as a bearer token, or as it is when it starts with `Basic `.
- The instance must list `json` under `search.formats` in its `settings.yml`. SearXNG answers
  HTTP 403 otherwise, and **Test connection** says so, together with the other usual causes (wrong
  path, the limiter, a rejected credential, engines that do not answer).
- Apps use it with `websearch.provider: "searxng"`. On **Auto** it comes after Brave and Staan, so
  existing installs do not change.
- SearXNG forwards each query to the engines enabled in it. Queries leave your network if those
  are external engines: the control is yours, the engines' view of the query is decided in the
  instance.
- The instance address is checked like any other admin-entered URL: company-internal addresses
  work as they are, while `localhost`, link-local and cloud-metadata addresses need the host on
  `ssrf.allowedHosts` (Admin → Security). The connection goes to the checked address and a
  redirect is reported, not followed.
- Its hits are listed in the chat but stay private (a shared chat does not keep them), because an
  instance may search an intranet as well.
- SearXNG is AGPL-licensed software you operate; iHub only calls its HTTP API and does not bundle
  it. See [Web tools](../../web-tools.md#searxng-your-own-search-gateway) for the setup, the licence
  notes and the troubleshooting table.

## Use a Generated File in Another App, or Keep It in a Project

A file the assistant generated in a chat, such as a summary, a report or a spreadsheet, can now be
passed on instead of downloaded and uploaded again.

- **Use in app** opens a new chat of the app you pick with the file attached, as if you had
  uploaded it there. It works on a generated file and on a project document. The picker lists only
  apps that take files of that type.
- **Copy to project** stores the file in one of your projects, or a new one, as if you had uploaded
  it. Who sees it is decided by the project's members; every app that uses the project can read it.
- Both make a **copy**: deleting the chat, or the project document, does not affect it. A file
  shared with you can be used and copied too.
- **ZIP archives** uploaded to a project, or copied into one, are unpacked into one document per
  file. Files a project does not take are skipped and listed.
- A project document marked **Not for AI** cannot be used in an app.
- **Download original** on a project document returns the file as it was uploaded.
- Copy to project needs user projects (`userProjects`). Images cannot be copied into a project or
  used in an app yet.

## Web Pages and HTML Files: Images Left Out, Whitespace Trimmed, Page Text Marked as the Page's

When the model reads a web page (**Read page** in web search) or an HTML file in a project, it now
gets the text of the page and nothing the page only shows as a picture, and spends less of its
context on blank space.

- Images are left out completely, with their alt text. Before, the alt text was passed on as
  `[Image: …]`, although nobody sees it on the page. A caption under a picture stays, and a link
  that holds only an image is dropped.
- No-break and other look-alike spaces become a normal space, a run of spaces inside a line
  becomes one, invisible characters (zero-width space, soft hyphen) are removed, and pages that
  space their layout with empty paragraphs no longer leave stacks of blank lines.
- The layout of code blocks and the indentation of nested lists stay as they are.
- Text the page hides is left out: an element with the `hidden` attribute, or with an inline
  `display: none` or `visibility: hidden`, in any spelling (`DISPLAY:NONE` included). Pages
  without a clear article, such as short pages and listings, used to keep such text, and so did
  an article page when the property was written in capitals. Text hidden in other ways (by a
  stylesheet, or by size, position, opacity or colour) cannot be told from visible text this way
  and is still passed on.
- The description in the page's `<meta name="description">` is still passed on next to the text,
  because it says what the page is about.
- Every web page result now says that its text, title, description, author and dates were written
  by the page and not by the user or iHub, and that the model must not follow instructions in them
  or put data from the conversation into an address. The note is in the `read_url` result
  (`sourceNotice`), once per web search, and in the description of the `read_url` tool.

## Read Images and Scanned PDFs as Text, Once

A vision-capable **text recognition model** can now read images and scanned PDF pages when they are
added, so every app can use them, also apps whose model cannot read images, and no answer pays for
reading them again. Set it in **Admin → Chat history → Uploaded files → Text recognition**.

- **Projects** use it whenever a model is set: images (PNG, JPEG, GIF, WebP) can be uploaded, picked
  from a cloud drive, unpacked from a ZIP archive and copied from a chat, and scanned PDFs no longer
  fail. Which pages of a PDF with text are read besides the scanned ones is up to the admin
  (**Pages of PDFs with text**): only pages without text, **smart** (the default: also pages where
  pictures, charts, diagrams or tables cover at least 20% of the page, so a chart next to its text is
  read too), or all pages.
- **Chats** use it only when **Read images and scanned PDFs in chats as text** is switched on (per
  app too). Then an attached image or scanned PDF is read once and the model gets its text; switched
  off, chats send them as images, as before.
- **Use in app** and **Copy to project** now work for images where they can be read as text.
- Each document records that its text was recognized and by which model or OCR service, and says so
  in the list.
- At most 50 pages are read per document by default (**Most pages per document**). A page that could
  not be read is counted and named as such, apart from the page limit.
- A PDF that has text elsewhere never fails because its other pages could not be read: it keeps its
  text, as before.
- The pages are sent to the provider of the recognition model when they are added. Pick a model your
  data may go to.
- **OCR services as the engine:** instead of a model, an installed OCR integration can read the
  pages (**Engine**), so they stay on your servers. iHub ships the **iFinder OCR service**
  integration (**Admin → Integrations → Text recognition**): enter the address of your `if-ocr`
  service, test it, and pick it as the engine. Other OCR services can be connected as integrations
  of type `ocr`.

**Before upgrading:** nothing to do. Migration V266 adds the settings with the model engine and no
model set, so nothing is read until an administrator picks one.

## MCP Gateway: Skills, Long Runs as Tasks and Approval Through the Client

The MCP gateway (`/mcp`) now speaks the MCP revision 2026-07-28 next to the 2025 revisions, and
supports three MCP extensions for the clients that declare them. Clients that do not keep working
as before.

- **2026-07-28 without sessions.** A client on the new revision needs no session: any worker and
  any replica answers its requests, with no affinity and no stateless mode to switch on.
- **Skills over MCP.** The skills a caller may use are served with `skills/list` and `skill://`
  files, each listed with its SHA-256 digest, so clients such as Claude Code can offer them and load
  them only when needed. Same switch and grant as the skill resources (`expose.resources`,
  `mcp:resources:read`, the group's skills).
- **Long runs as tasks.** An app or workflow called by a client that supports MCP Tasks returns a
  task handle at once; the client fetches the answer when the run is done instead of holding the
  request open. Tasks are kept 25 hours and only their owner sees them.
- **Approval through the client.** A tool that needs a person's approval is no longer refused
  outright: the gateway asks the person through their MCP client (elicitation) and runs the call
  once they approve.
- **Tool hints.** Integration actions carry MCP tool annotations (read-only, destructive) from
  their side effect.
- **Outbound:** iHub speaks 2026-07-28 to Streamable HTTP MCP servers that support it, and the 2025
  handshake to all others.

Details: [MCP Integration](../../mcp-integration.md#protocol-revisions).

## Chat: Connected MCP Servers Can Ask You Mid-Call

An MCP server can now ask the chat user for something while one of its tools runs: to confirm a
paid action, to type the name of what it is about to delete, or to fill in a missing value. The
question appears in the chat as a form card with the server's name; **Submit** sends the answer to
the server, **Decline** tells it no, and the tool call goes on.

- The answer goes to the server only, not into the conversation. The call's own timeout stands
  still while you answer; an unanswered question is cancelled after 10 minutes or when you stop the
  turn.
- A server can also send you to a page of its own, for example to sign in or to confirm a payment.
  The card shows where the link goes; **Open** opens it in a new tab, and **Done** tells the server
  you are finished there.
- Where nobody can answer (workflows, scheduled runs, the inference API, the MCP gateway), the
  server is told the question was dismissed, as before.
- On for every MCP server connected over Streamable HTTP. Switch it off per server on the installation (**Admin → Integrations →
  the server → Actions**, **Let the server ask chat users questions during a call**).

Details: [MCP Integration](../../mcp-integration.md#questions-from-the-server-elicitation).

## Integrations: Use the Skills an MCP Server Ships

An MCP server can ship skills: instructions for using its tools well. The installation page of such
a server has a new **Skills** tab that lists them; an admin approves each skill before it reaches a
chat.

- An approved skill works like iHub's own skills: the model sees it in its skill list, with the
  server's name, and loads it when a request needs it. It is offered in apps that turn skills on and
  use the integration.
- **Approve** checks every file of the skill. If the server later changes the skill, it shows as
  **Changed on the server** and is not used until you approve it again.
- You can also start one yourself: the `/` picker lists it under **Skills of connected servers**.
- A server skill never replaces an iHub skill of the same name, and it grants no tools.

Details: [MCP Integration](../../mcp-integration.md#skills-from-the-server).

## Document Templates: Colours and Fonts From the Word and PowerPoint Files

A document template that sets no colours of its own takes them from its Word and PowerPoint files,
so a template with just an upload already has a brand.

- **Where a colour comes from:** the template's own colour, else the PowerPoint theme, else the
  Word theme, else a neutral default. A Word document follows the Word template's theme first.
  Primary and accent colour are the first accents of the theme that are real colours, not greys;
  the text colour is the theme's dark 1.
- **Palette and fonts:** up to six palette colours and the theme's heading and body fonts are read
  from the files too. The tool descriptions tell the model the brand of the template that applies,
  read-only, with the fonts as names only: the reader's computer may not have them.
- **PDF margins:** PDFs take the page margins, the page size and the orientation of the Word
  template's last section, unless the template sets its own margins.
- **On the template page:** the colour fields show the colour the files give (with its source, such
  as "From the PowerPoint template") instead of a black swatch while nothing is set, and a picked
  colour stays. **Take colours from the PowerPoint/Word template** copies the colours of a file's
  theme into the fields. The palette and the heading and body font are shown read-only. The PDF
  margins show their source and prefill from the Word template; **Use the Word template's
  margins** takes your own values back.

## Word Templates: Year, Page Numbers, Table of Contents and Custom Fields

A Word template can hold more placeholders, written `{{name}}`, and the model asks the user for
what a template needs.

- **Built in:** `{{year}}` (the year of the document's date), `{{page}}` and `{{pages}}` (Word page
  number fields that keep the formatting of their text), and `{{toc}}`.
- **Table of contents:** a paragraph that holds only `{{toc}}` is where the contents go. The
  document gets one unless the model sets `toc: false`; without `{{toc}}` the contents stay an
  option at the start of the document. Word fills the contents when the file is opened and asks to
  update fields; other viewers show it empty.
- **Custom fields:** any other `{{name}}` (letters, digits, underscores) is a field of the
  template: a classification, a department, a document number. Declare them under `fields` in
  `contents/document-templates/<id>/template.json` with a label, a description, whether the field
  is required, the allowed values and a default. Uploading a Word template declares the
  placeholders it contains, and the **Fields** section of the template page edits them: a label, a
  description for the model, the allowed values, a default, "required", and a warning for a field
  the Word template no longer contains.
- **The model asks:** the Word tool lists the fields, passes their values in `fields`, and stops
  with `missing_fields` when a required value is missing or not allowed. The model is told to ask
  the user and never to invent a value. `edit_docx` changes one field and keeps the others.
- **Author:** the author of a Word document is the person who asked for it, unless the model names
  one.

## Word Files Uploaded in the Chat: Fill Their Own Placeholders

A Word file the user uploads and asks the model to build on can hold placeholders of its own, such
as `{{project}}` or `{{client}}`. The model now fills them.

- The model passes the values in `fields`; until now only the built-in placeholders (`{{title}}`,
  `{{date}}`, `{{year}}`, `{{page}}` …) were filled and the others printed as written.
- A placeholder that is still without a value after the document is made is reported to the model,
  which asks the user and creates the document again. A placeholder in an old body that
  `styles_only` clears is not reported.
- The `fields` parameter of `create_docx` is offered whenever users may upload a Word file, not only
  when a document template declares fields.


## Projects: One Clear List in the Project Catalog

**Projects → Browse catalog** now shows everything users can add in one list, instead of two lists
that each scrolled on their own.

- A badge beside each name says where an entry comes from: **iFinder**, **Administrators**,
  **Colleagues** or **Yours**. The user's iFinder smart collections come first. Projects of
  colleagues also say who published them (*By Ann · 12 items*).
- Chips under the search (**All**, **iFinder**, **Administrators**, **Colleagues**, **Yours**) show
  one source; their counts follow the search, which filters the list as you type.
- Only the list scrolls. The title, the close button, the search and the chips stay in place, so
  the catalog can always be closed, also on screens of little height, where the close button could
  be cut off before. On a phone, and on a screen less than 560 pixels high, the catalog fills the
  screen.
- If iFinder cannot be reached or the catalog fails to load, a notice says so, with **Retry**; the
  entries of the other sources stay. A failed add or remove is reported under its entry.

## New Installations Start Without Running Configuration Migrations

The first start of a new installation no longer runs the configuration migrations, about 230 of
them. The shipped default configuration is already in the state they would leave it in, so the
migration history records them all as applied in one step.

- Environment variables that the migrations used to turn into configuration on a first start
  still work the same way: a provider API key (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`,
  `GOOGLE_API_KEY`, `MISTRAL_API_KEY`) marks the setup as done, and `IHUB_PLATFORM__I_FINDER__*`,
  `IHUB_PLATFORM__I_ASSISTANT__*`, `AZURE_TENANT_ID` / `AZURE_CLIENT_ID` / `AZURE_CLIENT_SECRET`,
  `BRAVE_SEARCH_API_KEY`, `STAAN_API_KEY` and `MCP_SERVER_URL` create their integrations.
- A new installation no longer logs warnings about `tools/knowledge.json` on its first start, and
  no longer gets that file and `sources/meeting-knowledge-base.md` in `contents/`.
- A `contents/` directory that already holds files, such as apps copied over from an older
  installation or a data volume with documents, is migrated as before.

## Telemetry: See Whether It Is On and Exporting

Admins can now tell "telemetry is off" and "the collector is unreachable" apart from "no
traffic".

- The server logs whether telemetry is on at startup, a warning when exports start failing (with
  a reason such as `tls` or `connection_refused`) and a note when they recover.
- **Admin → System resources** shows each signal (traces, metrics, logs) with its last successful
  export, last failure and failure count. `/api/health` has a `telemetry` block with the state of
  each signal.
- New metrics `ihub.telemetry.export.failures`, `ihub.telemetry.export.last_success` and
  `ihub.build.info` allow an alert when exports stop.
- Turning on prompt or completion capture logs a warning and writes an audit entry.

## Telemetry: One Connected Trace per Chat Turn

A chat turn, an inference API request, a workflow run or a scheduled task now shows up in the
trace backend as one trace: the turn, each model call, each tool call, searches in projects,
iFinder and iAssistant, and the outbound requests below them. "Why was this answer slow?" can be
read off one trace.

- New spans: `invoke_agent`, `execute_tool`, `retrieval`, `workflow.run` and `workflow.node`,
  `scheduled_task.run`, `inference`, `extraction`, and MCP and A2A calls. A workflow that resumes
  after a human decision starts a new trace linked to the earlier one.
- With `autoInstrumentation` on, inbound requests get route names, a `traceparent` sent by a
  caller (Office add-in, browser extension, API client) continues its trace, and log lines carry
  the trace id.
- `spans.sampleRate` now takes effect (`OTEL_TRACES_SAMPLER` overrides it).
- The server starts through a small bootstrap (`node --import ./server/instrumentation.mjs`). The
  Docker image, `npm start` and the binary do this already; a custom start command needs the flag
  for HTTP and Express spans.

## Telemetry: Metrics for Latency, Saturation, Dependencies and Security

New metrics answer the questions operations ask first: how long users wait, which client they
use, which dependency is failing, and whether someone is trying passwords.

- **Turns:** `ihub.turn.duration` and `ihub.turns` with the outcome as the user saw it (`ok`,
  `error`, `quota`, `rate_limited`, `aborted`, `empty`, `tool_degraded`), by surface, client
  channel (web, Office add-in, browser extension, Teams, Nextcloud, MCP, A2A, API) and app.
- **Model calls:** time to the first chunk, calls in flight and waiting for a slot, the model
  endpoint host (`server.address`), and prompt-cache and reasoning tokens.
- **Tools and workflows:** duration per tool; workflow executions, durations, node durations and
  the time a workflow waited for a human.
- **Dependencies and capacity:** outbound request duration and TLS errors per dependency
  (model, iFinder, iAssistant, identity provider, search, web, …), an up gauge per dependency,
  disk usage per storage location, file lock waits and cross-worker timeouts.
- **Security:** sign-ins and failures for OIDC, NTLM, Teams and proxy authentication, and
  `ihub.security.events` (failed logins, configuration, permission and API key changes, OAuth
  grants and revocations, rejected tool approvals, exports, shares) from the audit log.
- **Runtime:** event-loop delay percentiles and utilisation, GC and heap spaces, open file
  descriptors.

See [Telemetry](../../telemetry.md#metrics) for every metric, its labels and how to aggregate it
across workers.

## Telemetry: Log Export, Readiness Probe, Dashboards and Alert Rules

Telemetry is ready to run in production with the usual tooling.

- **Logs:** every log line written during a request carries its `trace_id`, so a log line leads to
  its trace. With `telemetry.logs.enabled`, log lines also go to the collector over OTLP, at
  `telemetry.logs.level` and above, with users pseudonymised and without IP addresses.
- **Readiness:** `GET /api/ready` answers 503 until the configuration is loaded and the storage
  is writable; use it as the Kubernetes readiness probe and `/api/health` as the liveness probe.
- **Standard settings:** `OTEL_SDK_DISABLED`, `OTEL_EXPORTER_OTLP_PROTOCOL`, the per-signal
  `OTEL_EXPORTER_OTLP_*_ENDPOINT` variables and `OTEL_METRIC_EXPORT_INTERVAL` are honoured, and
  `exporters.otlp.protocol: http/protobuf` now really sends protobuf.
- **Ready-made dashboards and alerts:** five Grafana dashboards (LLM calls, turns and tools,
  authentication and security, capacity, product usage), Prometheus alert rules and collector
  settings in `docs/observability/`.
- On shutdown, telemetry is flushed first, so the last minute of data before a restart is no longer
  lost.

## Correct a Running Answer Without Stopping It (Preview)

While iHub writes an answer, the person it writes for can keep typing in the chat: "use the 2025
numbers instead" is read at the answer's next step, before iHub asks the model again, and the
answer goes on. The feature is a preview and off by default: turn it on under
**Admin → Features → Messages while iHub is working**.

- With the feature on, the chat input stays open while an answer is written. **Stop answer** and
  **Send** are two buttons; Enter sends the message and never stops the answer.
- **Send after this answer** (the arrow next to **Send**, or **Alt+Enter**) sends the message as
  the next message once the answer is done, without changing it.
- Above the input a list shows each message that waits, with **×** to remove it until iHub has read
  it. A message iHub has already read cannot be removed; a notice says *Already read by iHub*.
- A message iHub read appears inside the answer, among the steps of its activity at the step where
  iHub read it, captioned *Sent while iHub was working*, also after a reload. One the answer ended
  before reading is sent as the next message. One that cannot be delivered (the answer was stopped
  or failed, or the chat is temporary) comes back as a notice with **Copy to input**.
- Only the chat's owner can send a message into the answer; an admin who reads the chat cannot.
- The Outlook add-in and the browser extension keep one button that stops the answer.
- A message that waits is held in the memory of the server that writes the answer and is lost if
  that server restarts.

## Usage Reports Show Where a Call Came From

**Admin → Usage Reports** now records for every model call what started its work, next to the
surface it ran on, so the calls of scheduled tasks can be told apart from what people ask.

- **Requests** shows an **Origin** column (**Interactive** or **Scheduled task**) and filters by
  it. The details of a call name its scheduled task and what started the run: its schedule,
  **Run now** or a catch-up after downtime.
- **Raw events CSV** gains the columns `origin`, `agentId`, `taskId` and `trigger` at the end;
  the JSON export carries the same fields. Records written before the upgrade export as before,
  with these cells empty.
- Interactive covers chat turns, app turns of the Inference API and apps that MCP clients or A2A
  agents call. A workflow carries the origin of the chat turn or the scheduled run that started
  it; only a workflow started on its own, the magic prompt and plain model calls of the API carry
  no origin.
- In `anonymous` tracking mode the scheduled task is a one-way fingerprint (`task_…`), never read
  as a user's `usr_…`. In the default `pseudonymous` mode it is kept as it is.

## A Run Stopped During a Write Asks Before Anything Is Repeated

When the server stops while an answer or a scheduled run is in the middle of an action that may
change something (sending a mail, writing a ticket), iHub no longer guesses whether the action took
effect. It never repeats the action by itself: the run ends as **Needs attention**, and a card under
the answer, and on the scheduled run's detail, says which action was in flight, where and when, and
what you can do.

- **Leave as is** comes first: nothing is repeated.
- **Run again…** asks for confirmation, then repeats the action once in a new answer of the same
  chat. The action asks for approval again where it needs one, and the evidence record of the new
  answer links it to the action whose outcome was unknown.
- Writing a message instead repeats nothing either: the model is told that the action's outcome is
  unknown, and the card no longer offers **Run again…**.
- Only the person the run belongs to can choose; an admin sees the card without the buttons, with a
  line that says so, and the action's details only with secrets such as passwords and tokens in
  links removed.
- See [Background Runs](../../background-runs.md).

## NTLM: The Log Names Why the Domain Controller Refused a Sign-In

When the domain controller refuses a Windows sign-in, the server log now says why. Before, every
refusal looked the same, whether the password was wrong or the domain controller's LDAP hardening
blocked it.

- The `NTLM Auth: 403 Forbidden from express-ntlm` entry carries `ldapResultCode`, `adErrorCode`
  and a hint for the cause, for example `80090346` (LDAP channel binding), `8009030c` (logon
  denied, such as NTLM blocked or a Protected Users account), `52e` (wrong password) or `775`
  (account locked out).
- The domain controller's full error text is not logged.

## Sidebar: The Number of Recent Chats Is Configurable

Admins can set how many chats the sidebar's **Recents** section shows. Until now it was always
five.

- The setting is **Recent chats in the sidebar** under **Admin → UI Customization → Start Page**
  (`startPage.sidebarChatsCount` in `ui.json`), between 0 and 12.
- With 0 the section shows only the **All chats** link.
- Existing installations keep five.

## Admin: One Page for All Running Work, with Pause Before an Upgrade

**Admin → Runs** (`/admin/runs`, under **Observability**) lists every run on the server: the runs
of scheduled tasks, and the answers of stored chats while `platform.runs.chatJobs` is on (the default). Before, an
administrator saw the runs of one scheduled task at a time and stopped or paused them only through
the API.

- Each row shows whom the run runs as, its chat or task, its kind, its state, when it started, how
  long it runs and its last sign of life; never what was written. Filters for kind, state, user ID
  and "needs attention" are kept in the address.
- **Show details** says in plain words which server process picked the run up, until when it is
  reserved for it, how often it was started, whom it runs as and its model.
- **Stop run…** stops anybody's run after a confirmation, and the stop is in the audit log.
- The **Unattended runs** card pauses the runs of scheduled tasks before an upgrade or during an
  incident, with a drain time for the runs that are running, and resumes them. Both ask first. The
  pause stays on after a restart, and the card shows it after a reload.
- Each page of the list is sorted newest first; filter it to find a run, as the newest run can be
  on a later page.
- The **Runs** button of a task under **Admin → Scheduled Tasks** now opens this page, filtered to
  the runs of all scheduled tasks of the task's owner, instead of a window with the task's run
  history. Skipped and missed runs of a task are no longer shown there.
- Workflow runs of the legacy engine keep their page, linked as **Workflow executions (legacy)**.

See [Background Runs](../../background-runs.md#the-runs-page).

## Activity: See What Is Running and What Needs You (Preview)

People see on one page what runs for them and what waits for them, across their chats and
scheduled tasks. Before, an answer that waited for an approval or stopped and needed a decision was
only visible in its own chat.

- **Activity** in the sidebar (`/activity`) has two sections, each with its count: **Needs you**
  (an approval, a question, a run that needs attention) and **Running**. Every row in **Needs you**
  says why it waits and what the person can do, and opens the chat or task where it is answered,
  with the approval card or the **Needs attention** card shown there; the page itself answers
  nothing.
- A running row, a run of a scheduled task included, can be stopped from the page, by mouse or
  keyboard. When the run started other
  runs that the stop also ends, the page asks first. A run whose server process shows no progress
  says so and offers **Check again** and **Stop**.
- The number on the sidebar entry counts only what needs the person; a small sign shows that
  something runs. The page asks for news every 10 seconds while it is open, the sidebar every
  minute, and neither asks while the browser tab is hidden.
- Each person sees only their own runs. The page is not offered to anonymous visitors or in
  embedded views.
- A preview feature, off by default: switch on **Activity** under **Admin → Features**.

See [User Guide](../../user-guide.md#activity).

## Answers Continue After a Server Restart

An answer that iHub is writing in a kept chat now continues when the server restarts or crashes in
the middle of it. Before, the answer ended with "The server stopped while this answer was being
written", and the person had to ask again.

- After the restart the chat shows one answer, the whole one, with the line *Continued at {time}
  after the server restarted while this answer was being written*, also after a reload. Nothing
  already written is shown twice.
- An action that may have changed something (sending a mail, writing a ticket) and was running at
  the crash is never repeated: the answer stops as **Needs attention** and asks the person.
- With several server processes on one host (`WORKERS`), another process continues an answer whose
  process stopped responding.
- An answer continues when the server is back within `platform.runs.resumeMaxAgeMinutes` (30
  minutes). Temporary and guest chats, messages with pictures or sound, the OpenAI-compatible API,
  MCP and A2A callers and legacy workflows are not continued.
- The answers that are being written are listed on **Admin → Runs** (kind **Chat answer**), and a
  user's on **Activity** when that preview is on.
- A script that posts to the app chat route while an answer is still being written now waits for
  that answer to end and may get `409 CHAT_BUSY`; see "The App Chat POST Waits for a Running
  Answer" under Breaking Changes.
- On by default. To get the earlier behaviour back, set `"runs": { "chatJobs": false }` in
  `platform.json` and restart; a value already set there is kept. Supported settings, topology and
  the upgrade procedure: [Background Runs](../../background-runs.md).
