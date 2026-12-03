# Breaking Changes — Unreleased

## Only the Chat Owner Can Send a Message to a Running Answer or Answer Its Approvals

A message into a running answer, the answer to an approval or to a question, and a rating are
now the owner's alone. Until now every admin could do all of this in another user's run, and
anyone who held the id of an anonymous visitor's run could do it there. An approved call runs
with the owner's rights, so nobody else gives the approval.

- **Admins** still read every run and can stop or delete it. A delete of somebody else's run
  through `/api/runs` is now written to the audit log (Admin → Audit Log, resource `run`); a stop
  of somebody else's run goes through `POST /api/admin/runs/{runId}/_cancel` (see "The Admin Run
  List Moves to /api/admin/runs"), is written to the audit log too, and its entry says whether
  anything was still running. An admin can no
  longer answer an approval or a question of another user's run, rate its answers or send a
  message into it. Unchanged: approvals that name an approver group (the group's members and
  admins answer them), and the approvals and questions of workflow runs a trigger started, which
  run under an identity of their own and are answered by admins as before.
- **`GET /api/interactions/pending`** still lists every pending approval and question to an
  admin. An entry of a run a user started that names no approver group can now only be read
  there: the user who started the run answers it, and an admin who tries gets
  `403 FORBIDDEN`. The list does not mark the single entries yet.
- **Not changed, and not audited:** cancelling, restarting or deleting a workflow run from the
  workflow run pages (`/api/workflows/executions/...`). These routes keep their own check: an
  admin can still do this to another user's run, and no audit entry is written.
- **Anonymous visitors**: a run started without sign-in is stopped, deleted, rated and answered
  only from the browser session that started its chat (the guest cookie). The run id alone
  still reads the run and nothing more.
- **API**: `POST /api/runs/{runId}/human-events` with `kind: "steer"` answers
  `403 RUN_STEER_FORBIDDEN` to anyone but the owner, `409 RUN_NOT_ACTIVE` while the run waits for
  an approval (the approval stays pending), and `429 RATE_LIMITED` after 30 messages of one caller
  in a minute. `POST /api/runs/{runId}/interactions/{id}/answer` answers `403 FORBIDDEN` to an
  admin who is not the owner. There is no setting that restores the old behaviour.

**Before upgrading:** If admins or a script answer approvals or questions of other users' runs
through the API (a workflow a user started, a scheduled task of a user), have the owner answer
them. A script that stops an anonymous visitor's run with the run id alone needs an admin
sign-in now.

## The Admin Run List Moves to /api/admin/runs

The list of every run and the admin's stop of another user's run have their own API now, under
`/api/admin/runs`. Every admin stop is written to the audit log.

- **List:** `GET /api/runs` no longer lists every run. With the preview feature `activity` on it
  is every signed-in user's list of their own running and waiting runs (an admin, too, gets only
  their own); with it off it answers `403 FEATURE_DISABLED`. The admin list is
  `GET /api/admin/runs`. It lists the
  runs of the run service (scheduled runs, and the answers of stored chats when
  `platform.runs.chatJobs` is on) with their state, the server process that runs them, how often
  they were started, whom they run as and the model; no message text. The response is
  `{ items, nextCursor, unattendedPause }` with `limit` and `cursor` (it was
  `{ items, persisted }`). Filters: `kind`, `user` (the id of the user a run runs as; it was
  `principalId`), `state`, `needsAttention`, `from`, `to`.
- **Not in the new list:** the old list held every run of the run record. The new one leaves out
  chat answers while `platform.runs.chatJobs` is off (it is on by default), legacy workflow and agent
  executions (they are under **Workflows → Executions**, `GET /api/admin/workflows/executions`), and runs
  from before the upgrade. A page looks at no more than 2000 runs, so a filtered page can be empty
  and still have a `nextCursor`.
- **Stop:** an admin stops another user's run with `POST /api/admin/runs/{runId}/_cancel`. It also
  stops the runs it started, and every call is written to the audit log with the admin, the run and
  whom it runs as. `POST /api/runs/{runId}/human-events` with `kind: "stop"` is the owner's only
  and answers `403 FORBIDDEN` to an admin who is not the owner.
- **Pause before an upgrade:** `POST /api/admin/runs/_pause-unattended` with `{ "drainMinutes": n }`
  stops new unattended runs from starting (scheduled runs, also **Run now**, and the schedule and
  webhook triggers of workflows) and lets running ones finish for `n` minutes. Chat is not
  affected. The pause stays on after a restart until `POST /api/admin/runs/_resume`. See
  [Background runs](../../background-runs.md).
- **Webhooks while paused:** a legacy workflow's webhook answers `503 UNATTENDED_RUNS_PAUSED`
  during a pause and its payload is not kept. A sender that does not retry on `503` (many do not)
  loses the event. Whether webhooks should be held instead is an open decision of the product
  owner.

**Before upgrading:** Change scripts that read `GET /api/runs` to `GET /api/admin/runs` and
follow `nextCursor` until it is `null`. A script that also needs chat answers (with
`platform.runs.chatJobs` off) or legacy workflow and agent runs finds them no longer listed; read
workflow and agent executions from `GET /api/admin/workflows/executions`. Change scripts that stop other
users' runs through `human-events` to `POST /api/admin/runs/{runId}/_cancel`. Before you pause
unattended runs, stop or redirect workflow webhook senders that do not retry on `503`: their
deliveries during the pause are lost.

Upgrade with the procedure in [Background Runs → Upgrading](../../background-runs.md#upgrading):
pause unattended runs, let them drain, upgrade, resume.

## The Agent Factory Is Removed

The Agent Factory, a preview feature, is gone: its admin pages, its API and its switch. Nothing
replaces it in this release. Workflows keep running, also those with memory, inbox or planner
steps such as the shipped law consultation workflows.

- **Admin pages:** everything under **Admin → Agents** (profiles, memory, inboxes, runs, and
  **Pending Approvals & Questions**) shows the not-found page. The sidebar entry is gone.
- **No list of pending workflow approvals:** **Pending Approvals & Questions** also listed the
  open steps of workflow runs: **Ask a Person** steps, tool approvals routed to approver groups,
  and the steps of runs a trigger started. No page lists them across runs any more. They are
  answered on the run's page (**Workflows → Executions**) or in its chat; an admin reads the
  whole list through `GET /api/interactions/pending`.
- **API:** `/api/agents/{runs,profiles}` (start, list, read, stream, artifacts, cancel and resume
  of agent runs) and `/api/admin/agents/{profiles,inboxes,memory/shaper-prompt}` (profiles, their
  memory, inboxes) answer `404` with an `application/problem+json` body and the code
  `NOT_FOUND`, as every API path no route serves now does (it used to be an HTML page).
- **Switch:** **Agent Factory** is no longer in **Admin → Features**; the upgrade removes its
  value from `features.json` (migration V272).
- **Shipped profiles:** `claude-style-agent` and `claude-style-agent-phased` are no longer
  installed on a new installation.
- **Runs not finished at the upgrade** (running, waiting to start, or paused at an approval or a
  question) are cancelled when the server starts, with the reason `AGENT_FACTORY_REMOVED`, and are
  not resumed. Their open approvals and questions are withdrawn. Finished runs stay as they are.
  **Restart** on such a run's page, also on one that had failed, answers `409 CONFLICT`. Workflow
  runs that only wrote artifacts are no Agent Factory runs and are resumed as before.
- **Stored files stay on disk** and are neither moved nor deleted: agent profiles
  (`contents/agents/profiles/`), memory files (`contents/agents/memory/*.md`), inboxes
  (`contents/data/agent-inboxes/`), artifacts (`contents/data/agent-artifacts/`) and the agent runs
  in the `workflow-state` namespace (`contents/data/workflow-state/`).
- **App tools in workflows:** a prompt step with a list of `apps` offered them as tools only inside
  an Agent Factory run, so no workflow run offers them any more.

**Before upgrading:** Let running Agent Factory runs finish, or accept that they are cancelled.
Copy what you still need from the runs' artifacts and the memory files; afterwards no page shows
them. A workflow that reads a profile's memory file (the iFinder corpus map of
`stellungnahmen-review-ifinder`) keeps reading it; edit that file on disk from now on. The help
text of that workflow's **agentProfileId** start field still names the removed endpoint
`POST /api/admin/agents/profiles/<id>/memory/from-tool`; ignore it. See
[Agent Factory (Removed)](../../agents.md).

Upgrade with the procedure in [Background Runs → Upgrading](../../background-runs.md#upgrading):
pause unattended runs, let them drain, upgrade, resume.

## Unattended Runs Never Use Admin Rights

A scheduled task now runs with the rights of its owner's groups and never with admin rights,
also when the owner is an admin. Admin rights are for a person who is there; nobody is there
while a scheduled run works. Runs started by a person (chats, the OpenAI-compatible API, MCP
and A2A requests) keep the rights they had.

What a scheduled run of an admin no longer gets:

- **Workflows** that no group of the owner grants. An admin may start every workflow; the run
  may start only the workflows the owner's groups list. The shipped `admins` group lists no
  workflows, so on a default installation a scheduled task of an admin is offered no workflow:
  the task form no longer lists them. A task saved earlier whose **Tools** setting names such a
  workflow pauses with `TOOL_NOT_AVAILABLE` ("The app does not offer these tools to a scheduled
  run: …").
- **Projects** the owner may read only as an admin (the compliance access to every project).
  The run reaches the projects the owner owns or is a member of.
- Anything else that checks the admin flag rather than a group permission. Apps, models and
  integrations come from the groups and are unchanged; a scheduled task still needs the
  **Scheduled tasks** permission of a group.

Every tool call of a scheduled run, a chat and an app turn of the OpenAI-compatible API is now
also checked against what the run may use when it is made: a call to an integration that was
disabled or withdrawn from the owner's groups since the run started is refused, and the refusal
is written to the audit log (**Admin → Audit Log**, resource `tool`, with the run's id; source
**Scheduled task** for a scheduled run, **API** for the OpenAI-compatible API, **Web** for a
chat).

**Before upgrading:** Check the scheduled tasks of admins (**Admin → Scheduled Tasks**, or
`GET /api/admin/scheduled-tasks`) for tasks that use workflows or projects. Grant the workflows
to a group of the owner (for example `workflows` in the `admins` group in **Admin → Groups**),
or add the owner to the projects. For one release, the internal switch
`"runs": { "chatOnRunService": false }` in `platform.json` (server restart) brings the old
behaviour back; it is removed in the next release.

Upgrade with the procedure in [Background Runs → Upgrading](../../background-runs.md#upgrading):
pause unattended runs, let them drain, upgrade, resume.

## Run Limits Move to platform.runs; Watched Answers End After 60 Minutes

Every limit on how long a run may take and how many runs execute at once is now in one block,
`platform.json → runs`, edited under **Admin → Usage Reports → Limits & quotas → Run limits**.
A change applies to the next run, without a restart. Two things change for existing
installations.

- **An answer a person waits for ends after 60 minutes.** This holds for a chat answer and for an
  app called through the OpenAI-compatible API, whether the chat is stored or not. Until now an
  answer in an unstored chat had no time limit and one in a stored chat ended after 30 minutes
  as a failed answer. At the limit the answer is now stopped as if **Stop answer** had been
  pressed: what it wrote is kept, the chat says that it stopped at the time limit and names the
  minutes, and **Continue** under the answer sends a new message that picks it up. An app called
  through the API answers with what it wrote, cut short: `finish_reason: "length"` on
  `/v1/chat/completions`, `status: "incomplete"` on `/v1/responses`, both marked
  `ihub_stop_reason: "time_limit"`. The limit is
  `runs.interactive.maxWallClockMinutes` (1 to 120 minutes). Scheduled runs keep their limit:
  the task's `maxRunMinutes`, at most 30 minutes.
- **How many scheduled runs execute at once moved.** `scheduledTasks.maxConcurrentRuns` is now
  `runs.unattended.maxConcurrent`, and `scheduledTasks.maxConcurrentRunsPerUser` is now
  `runs.unattended.maxConcurrentPerUser`. Migration V273 copies an admin's values one to one
  (a value already set under `runs.unattended` wins) and removes the old keys. The two fields
  are gone from **Admin → Scheduled Tasks → Limits**, and
  `PUT /api/admin/scheduled-tasks/settings` answers `400` when a body still names them;
  `GET /api/admin/scheduled-tasks` no longer returns them in `settings`. An environment override
  of an old key (`IHUB_PLATFORM__SCHEDULED_TASKS__MAX_CONCURRENT_RUNS…`) has no effect any more;
  use `IHUB_PLATFORM__RUNS__UNATTENDED__MAX_CONCURRENT` and `…__MAX_CONCURRENT_PER_USER`.
- **Groups** can lower the per-user and per-run limits for their members with `runLimits` in
  `groups.json` (the group's JSON view), resolved like the token limits: the most generous
  group counts, and no group goes above the installation's value.

The table of all run limits, with their defaults, ranges and which of them this version
enforces, is in [Usage Limits](../../usage-limits.md#all-run-limits).

**Before upgrading:** If users run answers that take longer than an hour (long research with many
tool calls), raise `runs.interactive.maxWallClockMinutes` for the installation; a group cannot
raise it, only lower it, so give groups that should keep a shorter limit a lower value with
`runLimits`. Scripts and
configuration management that set `scheduledTasks.maxConcurrentRuns` or
`maxConcurrentRunsPerUser` must set `runs.unattended.maxConcurrent` and `maxConcurrentPerUser`
instead.

Upgrade with the procedure in [Background Runs → Upgrading](../../background-runs.md#upgrading):
pause unattended runs, let them drain, upgrade, resume.

## Scheduled Runs of Single-Sign-On Users Pause After 30 Days Without Sign-In

A scheduled task acts with the groups its owner had when iHub last saw the owner. For an owner
who signs in through an identity provider (OIDC, a proxy, LDAP, Teams, NTLM), nothing refreshes
those groups while the owner stays away: a person who left the company kept running tasks with the
rights they had on their last day. Now a task whose owner has not been seen for
`platform.runs.principalMaxAgeDays` (default **30** days) pauses instead of running, with the
reason **"Sign in again"** on the task.

- **Resuming:** the owner's next request resumes the task, from the browser or any other signed-in
  request; with proxy authentication every request counts, since there is no sign-in event. iHub
  takes the groups of that request and computes the next run from then: slots missed while the
  task was paused are not caught up. A request with a personal API key does not count.
- **Not affected:** tasks of local accounts (their groups are read from `users.json` at every
  run).
- **At the upgrade** no task pauses: the first start gives every task the time of that start as
  the time its owner was last seen, so the 30 days count from the upgrade.
- **Switching it off:** set `platform.runs.principalMaxAgeDays` to `0`.

Scheduled runs now wait for a free place in the unattended pool and run in any server process
of the installation (see [Scheduled Tasks](../../scheduled-tasks.md)). More changes come with
it:

- A run that was going on when the server stopped ends as failed (**The server stopped while the
  run was in progress**) and is not started again; this was already so, and now also holds for a
  task whose slot two server processes planned at the same moment (it runs once).
- When `platform.runs.maxQueuedPerUser` is set, a run over it is refused: **Run now** answers
  `429 RUN_QUEUE_FULL`, and a slot that comes due is recorded as not started with that reason.
  Without the setting nothing changes.
- `platform.runs.maxWaitingPerUser` (default `50`) is now enforced: a scheduled run that asks for
  approval while its owner already has that many runs waiting for approval ends as failed
  (**You had as many runs waiting for approval as allowed**) instead of waiting.
- `platform.runs.unattended.maxConcurrentPerModel`, when set, now limits the scheduled runs that
  run at the same time on one model; the others wait for a free place.

**Before upgrading:** nothing to do. Tell users of an identity provider whose tasks matter that a
task pauses when they have not used iHub for 30 days, or raise `principalMaxAgeDays`.

Upgrade with the procedure in [Background Runs → Upgrading](../../background-runs.md#upgrading):
pause unattended runs, let them drain, upgrade, resume.

## A Second Server on the Same Contents Directory Refuses to Start

iHub supports one server per contents directory (with any number of processes, `WORKERS`). Nothing enforced
that: a second server started on the same directory, for example a second container on a shared
volume, ran beside the first and both executed the same scheduled runs. Now every start writes a
record to `contents/data/run-boots/`, and a start refuses while the server of the previous record
still runs, on this host or on another one:

- **Same host, same process namespace:** the start checks whether the recorded process lives and
  refuses at once with a message that names the process and the file.
- **Another host name or another container:** the start cannot see the other process, so it
  watches the record for 30 seconds; the running server renews it every 10 seconds. A record that
  moves refuses the start; one that stands still lets it go on with a warning. A server that shut
  down cleanly marks its record, so this wait happens only after a crash.
- **Override:** an operator who knows that no other server uses the directory (the system gave the
  recorded process id to another program, for example) starts once with `IHUB_FORCE_BOOT=1`. The
  start goes on, logs a warning that names the record, writes an audit entry (action `force_boot`)
  and marks its own record `forced`. It is not a setting: leave it out of the next start.

Not detected: a whole instance that is frozen for longer than 30 seconds (a paused container, a
suspended machine) and continues afterwards. Several hosts on one contents directory are not
supported. See [Multi-Server Deployment](../../multi-server-deployment.md).

**Before upgrading:** if two servers share one contents directory today, stop one of them; the
second refuses to start after the upgrade.

Upgrade with the procedure in [Background Runs → Upgrading](../../background-runs.md#upgrading):
pause unattended runs, let them drain, upgrade, resume.

## The App Chat POST Waits for a Running Answer

Answers in a kept chat now run as stored runs by default (`platform.runs.chatJobs` is on, see
"Answers Continue After a Server Restart" under Features). This changes what the app chat POST
(`POST /api/apps/{appId}/chat/{chatId}`) answers to a caller that sends a message while an answer
is still being written. A script or a custom client that calls the route directly (for example
through the browser-extension token proxy) may need a change:

- **A second message waits.** Until now it replaced the running answer at once. Now it stops the
  running answer, waits until that has ended (up to 15 seconds) and then starts its own. When the
  running answer does not end in that time, or another message took the chat meanwhile, it is
  refused with `409 CHAT_BUSY` (problem+json, `details.runId` names the run) and not stored.
- **JSON instead of a stream.** A stored run that the server process could not start at once (no
  place is free, or another process took it) is answered with `{ status: 'streaming', chatId }` as
  JSON, also when the request asked for `text/event-stream`. Its frames come over the chat's
  stream (`GET /api/apps/{appId}/chat/{chatId}`), as they do for a JSON request.
- **Chat messages count against `runs.maxQueuedPerUser`.** When an admin set that limit, a message
  over it is refused with `429 RUN_QUEUE_FULL`. Without the limit (the default) nothing changes.

Every other route is unchanged. See
[Chat Persistence → Sending a message](../../chat-persistence.md#sending-a-message).

**Before upgrading:** check scripts and custom clients that post to the app chat route: let them
handle `409 CHAT_BUSY` (send again once the answer has ended, or stop it first with
`POST /api/apps/{appId}/chat/{chatId}/stop`) and a JSON answer to a stream request. To keep the
v5.7.2 behaviour instead, set `"runs": { "chatJobs": false }` in `platform.json` before the first
start of the new version (a server restart applies it); answers then end as interrupted when the
server stops, as before.

Upgrade with the procedure in [Background Runs → Upgrading](../../background-runs.md#upgrading):
pause unattended runs, let them drain, upgrade, resume.

## Qwant Is No Longer a Web Search Engine

Qwant blocks requests from most data-centre IP addresses, so it rarely answered. iHub now ships two
web search engines: **Brave Search** and **Staan**. Both need an API key.

Migration V264 runs on the first start and changes what refers to Qwant:

- The installation of `com.intrafind/qwant-search` (`qwant`) is removed from **Admin →
  Integrations**.
- Apps with `websearch.provider: "qwant"` are set to `auto`: the first engine the user may use
  (Brave, then Staan, then any third-party engine).
- Grants of `qwant` or `com.intrafind/qwant-search` are removed from the groups. The grant "All web
  search engines" (`type:web-search`) is not touched.

Nothing replaces it. If an install used Qwant, **install and configure Brave Search or Staan** under
**Admin → Integrations → Catalog → Web search**. Until then an app with web search on searches only
on models with native search (Google, OpenAI, Anthropic).

Also gone:

- The environment variables `QWANT_SEARCH_ENDPOINT` and `QWANT_SEARCH_USER_AGENT`.
- The tool id `qwantSearch`.
- The `blocked` result and its `blockedBy` field of the web search connection test; they only
  reported Qwant's bot protection.

## Projects Keep the Original of an Uploaded File

A file uploaded to a project is now kept next to its extracted text, encrypted the same way, so it
can be downloaded again and handed to an app as the file it was. Until now a project kept only the
text. Projects follow the setting chat uploads already use, **Admin → Chat history → Uploaded
files → What the server keeps** (`platform.uploads.storageMode`), which is `original_and_text` by
default.

- Project storage grows by the size of the uploaded files from now on. Documents uploaded before the
  upgrade stay text only.
- An app's own upload setting does not apply to projects; only the installation's does.
- A project keeps an original as long as the document. `originalRetentionDays` applies to chats only.
- Editing a document's text removes its original.

**Before upgrading:** if your installation must keep no original files (for example because your
compliance statement says so), set **What the server keeps** to "Only the text" (`server_text_only`).
That applies to chat uploads too.

## MCP: Approvals on the Gateway, Stricter Sign-In Discovery

iHub's MCP support moves to version 2 of the MCP SDK. Two behaviors change.

- **Approval-gated tools can run through the MCP gateway.** Until now the gateway refused every
  tool whose approval mode needs a person. It now asks the person through their MCP client and
  runs the call once they approve. A client that cannot ask still gets the refusal. What the
  person sees is up to the client, and a client can be set up to answer on its own.
- **Per-user sign-in checks the authorization server's metadata.** For an MCP server with
  per-user OAuth, metadata whose `issuer` does not match the address it was fetched from is
  refused (RFC 8414), and the user cannot sign in to that server.

**Before upgrading:** if MCP clients should not run an approval-gated action at all, switch the
action off on the installation, or take the integration out of the grants of the groups (or OAuth
clients) that use the gateway, instead of relying on the gateway's refusal. If users cannot sign
in to a per-user OAuth MCP server after the upgrade, ask its operator to fix the `issuer` in the
authorization server's metadata.

## Document Templates Take Their Design From the Word and PowerPoint Files

A document template now holds a name, the company name, the brand colours (read from the Word and
PowerPoint files unless set), the margins of PDFs and the fields of its Word template. The design
itself lives in the company's Word and PowerPoint templates, so the settings that described it a
second time are gone.

- **Gone from a template:** the logo, the heading and body fonts and the font size, uploaded font
  files, page size, orientation, margins of Word and PowerPoint, header, footer, page numbers, logo
  position, the PDF base design (`default`, `professional`, `minimal`), both letterhead PDFs, the
  PowerPoint layout choices, extra text slots, footer text, slide numbers and slide format.
  Fonts are read from the themes of the files and cannot be edited.
- **PDFs** are still made by iHub's own PDF engine, not from the Word file: they follow the brand
  colours, the Word template's page and margins, and carry a footer with the company name and
  "Page X of Y". They no longer print a letterhead or a logo.
- **PowerPoint** finds its layouts by itself; a text slot is a placeholder named like `Kicker` or
  `Lead`. Footer text comes from the model and slide numbers from the layout's placeholders.
- **The chat export** keeps its built-in `default`, `professional` and `minimal` designs for
  installations without a template; a document template no longer chooses one of them.
- **Migration:** on the first start, every `contents/document-templates/<id>/template.json` is
  rewritten (a margin set under `document.margins` moves to `pdf.margins`), the logo, font and
  letterhead files are deleted, and the `{{placeholders}}` of the Word template become fields. The
  names that do not fit in the 50 fields a template may have are written to the server log.
  Template files with the removed settings are refused afterwards.

**Before upgrading:** put the logo and the letterhead of your documents into the Word template (the
first-page header) and the PowerPoint template (master and layouts), and check what the Word
template's page setup gives your PDFs. The migration deletes the logo, font and letterhead files of
your templates: keep copies of them if you still need them.


## Telemetry: Users Are Pseudonymised on Spans, Content Capture Has a New Format

Telemetry spans no longer name the user in clear text, and captured prompts and answers use the
current OpenTelemetry format. Dashboards, trace queries or collector rules built on the old
attribute names need updating.

- The LLM span carries `user.hash`, a keyed hash of the user, instead of `user.id`. The new
  setting `telemetry.spans.userIdMode` (**Admin → Telemetry → User on spans**) chooses
  `pseudonymised` (default), `off` or `clear`; only `clear` exports `user.id`. `user.groups` is no
  longer exported. `gen_ai.conversation.id` is hashed unless the mode is `clear`.
- Captured content moves from the `gen_ai.content.prompt` / `gen_ai.content.completion` events to
  the span attributes `gen_ai.input.messages` / `gen_ai.output.messages`. It is redacted (e-mail
  addresses, phone numbers, IBANs, keys) and capped at 4096 characters whatever
  `events.maxEventSize` says; a larger stored value is lowered to 4096. The `gen_ai.choice` event
  is gone.
- `telemetry.autoInstrumentation` now instruments HTTP, `fetch` and Express only. DNS, network
  socket and file-system spans are no longer produced, URLs are exported without query string,
  inbound spans without the caller's IP address, and winston no longer sends log records.
- In Prometheus mode every series carries a `cluster_worker_id` label, and `service.instance.id`
  is `<host>-w<worker>` instead of a random id per process.
- `process.runtime.nodejs.event_loop.delay` is gone; use `nodejs.eventloop.delay.*` (with
  percentiles) and `nodejs.eventloop.utilization` instead.
- `process.runtime.nodejs.memory.usage` is `process.memory.usage` (resident set size); heap
  figures are `v8js.memory.heap.*`.
- `gen_ai.provider.name` uses the semantic-convention values: `gcp.gemini` for Google,
  `aws.bedrock` for Bedrock, `openai` for the OpenAI Responses API.
- The resource attribute `deployment.environment` is `deployment.environment.name`; the
  migration renames it in `telemetry.resource`.
- A new installation binds the Prometheus endpoint to `127.0.0.1` instead of `0.0.0.0`;
  existing configurations keep their value.
- A missing or unknown `telemetry.provider` exports nothing (with a warning) instead of writing
  spans and metrics to the container log.
- `ihub.auth.events` reports an unknown `auth.provider` or `auth.event` as `other`.

**Before upgrading:**

- Queries on `user.id`: switch them to `user.hash`, or set `userIdMode` to `clear` where your
  works agreement allows it. `clear` brings back `user.id` only.
- Queries on the `gen_ai.content.*` events: switch them to `gen_ai.input.messages` /
  `gen_ai.output.messages`, whatever the `userIdMode`.
- Queries on `user.groups`: there is no replacement on spans; group-level analysis needs the
  usage reports or the audit log instead.
- Aggregate Prometheus series across workers with `sum` (or `max` for the active-user gauges).

## Telemetry: LLM Metrics Use the OpenTelemetry Inference Names

The LLM call metrics follow the current OpenTelemetry GenAI semantic conventions
(`semantic-conventions-genai` v0.1.0), which name them after the inference operation. Dashboards
and alerts built on the old names show no data until they are updated.

| Before | Now |
| --- | --- |
| `gen_ai.client.operation.duration` | `gen_ai.client.inference.duration` |
| `gen_ai.client.token.usage` with `gen_ai.token.type` `input` / `output` | `gen_ai.client.inference.usage.input_tokens` / `.output_tokens` (counters, for totals) and `gen_ai.client.inference.operation.input_tokens` / `.output_tokens` (histograms, per call) |
| `gen_ai.client.token.usage` with `cache_read` / `cache_write` / `reasoning` | `gen_ai.client.inference.usage.cache_read.input_tokens`, `.cache_write.input_tokens`, `.reasoning.output_tokens` |

- The duration histogram uses the buckets of the conventions, up to 60 seconds.
- A failed call now also records its tokens (`0`) with `error.type`, so failures show in the
  per-call token histograms.

**Before upgrading:** Replace the old metric names in your dashboards, alerts and recording rules
as shown above; in Prometheus, `gen_ai_client_token_usage_sum{gen_ai_token_type="input"}` becomes
`gen_ai_client_inference_usage_input_tokens_total`. The dashboards and alerts shipped in
`docs/observability/` already use the new names.

## Apps Can No Longer Be Called as Tools by the Model

The model can no longer hand a question to another app as a tool (`app__<appId>`, the "concierge"
pattern), neither in a chat nor in an Agent Factory run. The **Apps as Tools** section of the app
editor, the apps field of the agent editor and the preview feature **App-as-Tool** (Admin →
Features) are gone.

- On upgrade, a migration removes the feature setting and the list of apps (`apps`) from every
  app. Nothing replaces the list: the app answers on its own from then on. This also holds when
  the app is called over MCP or A2A.
- An app that listed `appAsTool` under `requiredFeatures` loses that entry. If App-as-Tool was off,
  the migration also disables the app, so it stays hidden as before; enable it again under
  Admin → Apps if you want users to see it.
- Agent profiles keep their `apps` list, but it is ignored: no app is offered to the agent.
- Unchanged: MCP and A2A clients (Microsoft 365 Copilot among them) still call apps as
  `app__<appId>`.

**Before upgrading:** Check which apps list other apps under **Apps as Tools**, and which agent
profiles list apps. To let one request use several apps, build a workflow and assign it to the
app, or let an external client reach the apps through the MCP gateway.
