# Breaking Changes — Unreleased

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
  value from `features.json` (migration V275).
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
  `runs.unattended.maxConcurrentPerUser`. Migration V276 copies an admin's values one to one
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
