---
description: "Run saved prompts on a schedule and deliver the results to users."
audience: admin
type: how-to
adminPage: /admin/scheduled-tasks
---

# Scheduled

The **Scheduled** page (`/scheduled`) lists your scheduled tasks. Until this release it was
called **Scheduled tasks** and lived under `/tasks`; old links and bookmarks still open the same page.

A scheduled task is a saved prompt that runs by itself: every weekday at 08:00,
once next Tuesday, every two hours, on the last day of the month, or only when
its owner presses **Run now**. It runs **as its owner**, against one of their
apps, with that app's tools, integrations, sources, skills and workflows.
Every run becomes its own chat, so the result is read like any
other conversation — and continued, if the owner wants to follow up. A task can
also **remember between runs**: it keeps notes, reads them and its earlier runs
at the start of a run, and tells you only what is new
([Memory and earlier runs](#memory-and-earlier-runs); the page calls them **Notes**).

**A run has the rights of its owner's groups, never admin rights.** Nobody is there while a run
works, so the owner's admin flag does not count: a scheduled task of an admin is offered only the
workflows its owner's groups grant, and reaches only the projects its owner owns or is a member of
(directly or through a group), like a task of any other user; the admin's compliance access to
every project does not count. An enabled admin project stays usable when an app, workflow or agent
that the owner may use links it.
This holds while runs are on the run service (the default). With the kill switch
`platform.runs.chatOnRunService` off, a run keeps its owner's admin rights, as before (see
[Agent loop](agent-loop.md#the-run-service), "Kill switch").
The task form's **Tools** list shows the same tools a run gets, so an admin is not offered a
workflow the run could not start. Every tool call is checked again when it is made; a call to an
integration whose installation was disabled or removed since the run started is refused and
written to the audit log (**Admin → Audit Log**, resource `tool`, with the run's id; source
**Scheduled task**). A grant withdrawn from a group applies from the next run on, not to one that
is already running. Chats and app turns of the OpenAI-compatible API are checked the same way
(source **Web** for a chat, **API** for the OpenAI-compatible API).

A task saved before this rule whose **Tools** setting names a workflow no group of the owner
grants pauses with `TOOL_NOT_AVAILABLE` ("The app does not offer these tools to a scheduled run:
…"). The shipped `admins` group lists no workflows, so on a default installation a task of an
admin is offered no workflow until one of the owner's groups grants it.

The feature is on by default; an admin can switch it off under Admin → Platform → Features.

![The Scheduled tasks page with three tasks, their schedules, next and last runs](assets/screenshots/scheduled-tasks.png)

## Enabling

All of these have to hold before anyone sees the feature:

| Condition                                  | Where it comes from                                                      |
| ------------------------------------------ | ------------------------------------------------------------------------ |
| `features.scheduledTasks` is on            | Admin → Platform → Features → **Scheduled Tasks** (on by default) |
| Chat History works                         | `features.chatPersistence` on and storage up — see [Chat Persistence](chat-persistence.md) |
| `platform.scheduledTasks.enabled !== false` | `contents/config/platform.json`, or Admin → Scheduled Tasks → Settings    |
| The user's groups grant `scheduledTasks`   | Admin → Groups → permissions                                             |

The client learns the combined answer from `GET /api/configs/platform`
(`scheduledTasks.enabled`); the per-user permission comes with
`/api/auth/status` (`permissions.scheduledTasks`). With the feature off, the
**Scheduled** entry, the `/scheduled` pages and the admin page are not there
at all.

**Who may create tasks.** Migration V138 grants the permission to `admins`,
`users` and `authenticated`, and sets it to `false` for `anonymous`; custom
groups are left alone, and a value an admin already set is never overwritten.
The permission inherits like every other group permission. Independent of the
groups, a task always needs a signed-in, interactive user: anonymous visitors,
OAuth clients, agents and delegated tokens are refused (`401
AUTH_REQUIRED` / `403 INTERACTIVE_USER_REQUIRED`).

The task endpoints and the scheduling tools report errors with the shared shape
`{ error, code, details? }` (see [Error Responses](error-responses.md)). A failed validation of a task
is `400 INVALID_TASK` with the problems in `details.issues`, a list of `{ field, code, message }`.

A user whose permission is withdrawn can still **read, pause and delete** the
tasks they own; they can no longer create, edit, run or resume them, and their
active tasks pause on their next run (`PERMISSION_REVOKED`).

### Platform limits

`platform.json → scheduledTasks`, written with its defaults by migration V138
and editable in Admin → Scheduled Tasks → Settings. Changes apply without a
restart.

How many runs execute at once is a run limit: `platform.json → runs.unattended`,
`maxConcurrent` (4, across the installation), `maxConcurrentPerModel` (not set: no
share per model) and `maxConcurrentPerUser` (1 per owner; the rest wait for a free
place, and the owner's groups can lower it). `runs.maxQueuedPerUser` (not set: no
limit) caps the runs one owner has waiting and executing together; a run over it is
refused (`429 RUN_QUEUE_FULL` for **Run now**, `RUN_QUEUE_FULL` on a slot that came
due). `runs.maxWaitingPerUser` (50) caps the runs of one owner that wait for an
approval: a run that would be one more ends as failed (`TOO_MANY_WAITING`) instead of
waiting, and the owner's groups can lower it. `runs.principalMaxAgeDays` (30) pauses the tasks of an owner who has not been
seen for that long; see [Owners who stay away](#owners-who-stay-away). They are
edited under Admin → Platform → Limits & retention → Runs or in
`platform.json`; see [Run limits](usage-limits.md#run-limits). Migration V279 moved
the former `scheduledTasks.maxConcurrentRuns` and `maxConcurrentRunsPerUser` there.

| Key                        | Default | Meaning                                                                 |
| -------------------------- | ------- | ----------------------------------------------------------------------- |
| `enabled`                  | `true`  | Second switch under the feature flag                                    |
| `maxTasksPerUser`          | `10`    | Tasks one user may own (`409 TASK_LIMIT_REACHED` beyond it)             |
| `minIntervalMinutes`       | `15`    | Shortest gap between two runs; enforced on the server for every schedule type, cron included |
| `staggerMinutes`           | `5`     | Each task starts up to this many minutes after its slot, by a stable per-task offset, so "08:00" does not start every task at the same second |
| `catchUpWindowHours`       | `24`    | How old a missed slot may be and still get one catch-up run             |
| `maxConsecutiveFailures`   | `3`     | Failed runs in a row after which a task pauses itself (`0` = never)      |
| `approvalTimeoutHours`     | `24`    | How long a run waits for an approval before it fails                    |
| `modelWaitHours`           | `24`    | How long a run waits for a model that does not answer, 0–168 hours (`0` = it fails at once). See [When the model does not answer](#when-the-model-does-not-answer) |
| `runRetentionDays`         | `90`    | Run history older than this is deleted by the sweep (`0` = never); a task can set a shorter age of its own. Set under **Admin → Limits & retention → Retention** |
| `maxRunsPerTask`           | `0`     | Finished runs kept per task, newest first (`0` = no limit); a task can set a lower count of its own |
| `maxRunChatsPerTask`       | `20`    | Run chats kept per task; older ones are deleted after each run           |
| `maxInstructionLength`     | `8000`  | Characters in a task's instructions                                     |
| `maxRunMinutes`            | `30`    | Wall-clock limit of one run; `runs.unattended.maxWallClockMinutes` (30) is the upper bound |
| `memoryEnabled`            | `true`  | Switch for task memory across the installation: off, tasks run without notes (the notes are kept) |
| `memoryMaxChars`           | `16000` | Size limit of one task's notes, 1000–64000 characters (8000 before V161) |
| `maxHistoryReadChars`      | `8000`  | How much of an earlier run's answer a run gets back from `get_task_run`, 1000–50000 |

## Creating a task

There are three ways in, and all of them end on the same form:

![The task form: name, app, model, instructions, schedule with a preview of the next runs, notifications](assets/screenshots/scheduled-task-new.png)

- **Scheduled → New task** (`/scheduled/new`). With agents switched on, first
  choose whether **An app** or [**An agent**](#schedule-an-agent) runs. For an
  app: name, app, model (the app's default unless the app allows choosing), the app's variables, instructions,
  schedule, tools and when to notify.
- **Schedule this…** on a message you sent in a chat. The form opens
  prefilled with that message, the chat's app, the integrations and web search
  that were on, and where the chat searches (its
  [integration scopes](#where-a-task-searches)).
- **Ask the app.** An app that offers the [scheduling tools](#scheduling-tools-in-apps)
  can draft a task from "every weekday at 8, summarize my open Jira tickets".
  The assistant only **proposes**: a confirmation card in the chat shows the
  name, schedule, next runs and instructions, and nothing is saved until the
  user presses **Save** (or **Edit in form**). A card that was saved stays
  saved — reloading the chat does not offer to save it twice. The card also
  shows the integrations the task will use and whether it searches the web.

The instructions are sent on every run as a complete prompt. To have a run
follow a [skill](skills.md), write `/skill-name` in the instructions, as in a
chat message — for example `/inbox-triage Brief me on yesterday's mail.` The
skill must be one the task's owner can use in the task's app.

Without **Remember between runs**, a run does not see earlier runs, so a prompt
that wants "what changed since last time" uses the run variables (with it, the
task has [notes and earlier runs](#memory-and-earlier-runs) to compare
against):

| Variable                     | Value                                                        |
| ---------------------------- | ------------------------------------------------------------ |
| `{{task_name}}`              | The task's name                                              |
| `{{run_time}}`               | When this run started, in the task's time zone               |
| `{{scheduled_time}}`         | The slot this run is for (when it was requested, for **Run now**) |
| `{{run_number}}`             | 1 for the first run, counting every run that executed          |
| `{{run_trigger}}`            | `schedule`, `manual` or `catch-up`                           |
| `{{last_run_at}}`            | When the previous run started, or `never`                    |
| `{{last_successful_run_at}}` | When the last successful run started, or `never`             |
| `{{timezone}}`               | The task's time zone                                         |

App variables (the app's own `variables`) are filled in once on the form and
sent with every run.

### Tools and web search

The **Tools and integrations** section of the form lists one row per
integration the app offers, with a switch, what it can do (read, change, delete) and whether you
are connected. **Web search** has its own switch when the app offers it. A
task can use an integration or web search that the app only makes available,
not only what is on by default: switch it on.

- **New task**: starts with your own default for the app (**Use as default for
  new chats** in a chat of that app), else with the app's defaults. The form
  says which.
- **Schedule this…** and the assistant's card: start with what was on in the
  chat. The assistant may leave tools out, but it can never switch one on.
  When it asks to change a task's tools, it can add only what you have on in
  the chat, in a chat of the task's own app.
- A task the assistant proposes for **another app**, or moves to another app,
  starts with your default for that app, else the app's defaults. It can
  therefore use an integration that is off in the chat you asked from. The card
  shows it before you save.
- Tools without a switch (for example the project knowledge) are always part
  of a task. One exception: a tool of an integration that was off in the chat
  a task is copied from stays off in the task.
- A task saves its own selection. It does not change when an admin later
  changes the app's defaults, and an action an integration adds later is not
  added to it.
- A task saved before tasks kept their own selection runs with the app's
  defaults. The form says so, and saving it keeps the selection it shows.

A run that needs an integration you are not connected to stops and says
which one; connect it on the task page and run the task again. A tool the app
no longer offers pauses the task until you edit it.

Admins: `enabledTools` holds the task's tool ids and `websearchEnabled` its web
search switch. `null` in either means "the app's defaults", as for tasks saved
before this change. Web search tools are no longer listed in `enabledTools`;
an older task that lists them runs with web search on.

### Where a task searches

In an app with iFinder or iAssistant, a chat picks where iFinder searches (a
search profile) and which iAssistant it asks. A task keeps that choice as a
snapshot, `integrationScopes` (`{ "ifinder": "contracts" }`, the shape a chat
stores):

- **From a chat:** **Schedule this…** and a task the app proposes
  (`schedule_task`) take the chat's scopes at that moment. Moving the chat to
  another profile later does not change the task.
- **On the form:** **Where to search** lists, per integration of the task's
  app, the same choices as the chat's **+** menu, for the task's app and
  model. A scope the app or the installation fixes is shown, not editable.
- **Every run** binds its tools to the snapshot and never reads chat state:
  the `iFinder_*` tools search the task's profile whatever the model asks for,
  and an iAssistant scope asks that iAssistant (each run is its own chat, so
  it starts a new iFinder conversation).

The server checks the scopes as the owner, against what each integration
offers them, when the task is saved (a scope the owner may not use is refused,
`INTEGRATION_SCOPE_NOT_ALLOWED` on the `integrationScopes` field) and again
before every run. A run whose scope the owner no longer has **fails** with that
code and a message naming the scope; it does not search somewhere else. The
form names a saved scope the owner lost; saving picks another one. A task
without `integrationScopes` runs as before: its tools search the default
profile, or the one the model names after the usual checks.

### Sources

Sources are what every run can read besides the instructions: a brief, a price list, a web page, a
whole project. In the task form, go to **Sources** and select **Add source**. The dialog is the one
projects use for their items. It shows the kinds your installation offers:

| Kind | What a run reads |
| --- | --- |
| **Upload**, **Text** | The file or text as you added it |
| **Web page (URL)**, **iHub page** | The page, or the document behind the address |
| **iFinder**, **OneDrive / SharePoint**, **Google Drive**, **Nextcloud** | The document, read with your account |
| **Project** → **The whole project** | The documents the project holds when the run starts |
| **Project** → **Single documents** | The documents you pick |

![The sources of a task: a project, a file and a page](assets/screenshots/scheduled-task-sources.png)

- **Read again before every run** is on for everything that comes from another place. Switch it off
  to keep the version of today. If a source cannot be read again (access revoked, document gone,
  system down), the run uses the last stored version and says so in its answer.
- A task can use up to 10 whole projects. Every run checks that you may still use them. If you lost
  access to one, the run goes on without it and says so.
- The app decides whether projects are allowed, also when you give the task another app. If it takes no projects, you can still pick single
  documents.
- Documents marked **Not for AI** are not offered.
- On a saved task, files change at once. Changes to its projects need **Save**.
- **Duplicate** copies the sources too; **Delete** removes the task's files with it, never the
  project.

Files can serve as templates for generated documents, see
[Chat and Scheduled-Task Files](chat-files.md). They count toward the usual limits
(`platform.uploads.quotas`), and the original of a task file is kept as long as the task exists.
Where uploads are switched off, a task takes whole projects only. Where the installation keeps only
text in the browser (`client_text_only`), the dialog has no **Upload**.

Through the API, whole projects are the task's `projectIds`. Everything else is a file of the task,
see [Files from connected systems](chat-files.md#files-from-connected-systems).

## Schedules

| Type       | Example                                   | Fields                                   |
| ---------- | ----------------------------------------- | ---------------------------------------- |
| `manual`   | Only when started by hand                 | —                                        |
| `once`     | 2026-10-06 09:00                          | `at`                                     |
| `interval` | Every 2 hours; every 3 days at 07:00      | `every`, `unit` (`minutes`/`hours`/`days`), `time` (days only) |
| `daily`    | Every day at 07:30                        | `time`                                   |
| `weekdays` | Monday to Friday at 08:00                 | `time`                                   |
| `weekly`   | Monday and Thursday at 17:00              | `days` (0 = Sunday … 6), `time`          |
| `monthly`  | On the 1st and 15th; on the last day      | `daysOfMonth` (1–31 and/or `"last"`), `time` |
| `cron`     | `0 8 * * 1-5`                             | `cron` (5 fields)                        |

Every schedule except `manual` and `once` also takes an optional `startAt`,
`endAt` and `maxRuns`. All of them carry a `timezone` (an IANA name; the
browser's by default).

- **Wall-clock time is kept across DST.** "Every day at 08:00 Europe/Berlin"
  is 06:00 UTC in summer and 07:00 UTC in winter. A time that does not exist on
  the spring-forward day still runs that day, once, after the gap; one that
  happens twice in autumn runs once, the first time.
- **The 29th to 31st fall back to the last day** of a shorter month, so
  "monthly on the 31st" runs on 30 April and 28/29 February rather than
  skipping them.
- **Intervals are anchored.** An interval counts from the moment it was saved
  (or its `startAt`), and editing anything but the interval keeps that anchor
  — renaming a task does not move its slots.
- **The minimum interval is enforced on the server**, for cron too: a pattern
  whose runs come closer than `minIntervalMinutes` is refused
  (`BELOW_MIN_INTERVAL`).
- **The form previews the schedule** through `POST /api/schedules/_preview`:
  a sentence ("Every weekday at 08:00, time zone Europe/Berlin") and the next
  runs, or the reason it is invalid. The same sentence and the next five runs
  appear on the task page.

## Runs

Each run starts a **new kept chat** (listed in the owner's chat history) in the task's app, titled
"\<task name> · \<date>", with `origin: { createdVia: 'scheduled-task', taskId,
runId, taskName }`. The chat shows a banner — "Scheduled run of \<task> ·
\<time>" with a link back to the task — and can be continued like any chat.

![The chat of a scheduled run with its banner](assets/screenshots/scheduled-task-run-chat.png)

A run that finished while nobody was watching is **unread**: the chat carries
the usual unseen dot in *Recents* and the chat list, the **Scheduled tasks**
entry in the sidebar counts the unseen runs, and a toast announces it on the
next page the owner opens. Opening the run's chat clears all of it. **Notify
me** on the task chooses between *after every run*, *only when a run fails*,
*only when something changed* and *never*. *Only when something changed* needs
**Remember between runs**; see [Notify only when something changed](#notify-only-when-something-changed).

### Run history

The task page lists every run, newest first: status, trigger, scheduled and
start time, duration, the reason for anything but a success, and a link to the
chat.

![A task page: instructions, schedule with the next runs, allowed tools and run history](assets/screenshots/scheduled-task-detail.png)

| Status              | Meaning                                                                 |
| ------------------- | ----------------------------------------------------------------------- |
| `queued`            | Waiting for a free place among the runs that execute at once            |
| `running`           | The turn is producing                                                  |
| `awaiting_approval` | Paused on a tool that needs the owner's approval — see [Approvals](#approvals) |
| `waiting_for_model` | The model does not answer. The run starts by itself when it does: see [When the model does not answer](#when-the-model-does-not-answer) |
| `succeeded`         | The turn finished without an error. Open the chat to see whether it did what you wanted. |
| `failed`            | The turn errored, an integration needs reconnecting, or an approval timed out |
| `skipped`           | The slot did not run: the previous run was still going, the owner lost access, the scheduler was down, or a newer run took its place while the model was down |
| `cancelled`         | Stopped by the owner, an admin, or a rejected approval                  |

#### Keeping and deleting runs

Run history does not grow forever. Two limits decide which finished runs are kept:

- **Count** — keep at most N runs, newest first.
- **Age** — delete runs older than D days.

Both are optional and combine: a run is deleted when it breaks either one. The owner sets them per
task under **Keep at most this many runs** and **Delete runs older than (days)** in the task
editor (the API field is `retention: { maxRuns, maxAgeDays }`, `null` for no limit of its own).
The platform's `maxRunsPerTask` and `runRetentionDays` apply to every task as well, and the
stricter value wins: an owner can keep less than the installation allows, never more. The count
is applied when a run ends; the age limit by the periodic sweep. Deleting a run also deletes its
chat. A run that has not finished is never deleted and does not count toward the limit.

Runs can also be deleted by hand from the task page: one run, a selection (one call per run), or **Delete all
finished runs** (`DELETE /api/schedules/:taskId/runs/:runId` and
`DELETE /api/schedules/:taskId/runs` for all finished runs; add `deleteChats=0` to keep the run chats).
A run in progress cannot be deleted (`409 RUN_IN_PROGRESS`); cancel it first. Admins can delete
runs of any task with `DELETE /api/admin/schedules/:taskId/runs`.

**Run now** queues a run immediately (`manual`); it is refused while another run
of the same task is in progress (`409 RUN_IN_PROGRESS`), and when the owner has as
many runs waiting and executing as `runs.maxQueuedPerUser` allows
(`429 RUN_QUEUE_FULL`; the run leaves no entry in the history). A **Run now**
while the server shuts down is kept and starts after the next start.

While an administrator has paused unattended runs (before an upgrade or during
an incident), a run, also one started with **Run now**, stays queued, and a run
whose approval or question was answered waits, until they are resumed. See
[Background Runs → Pause, drain and resume](background-runs.md#pause-drain-and-resume).

### Exactly one run per slot

The scheduler that finds due slots runs in one server process of the
installation at a time (the scheduler lock), with failover when that process
goes away. A due slot is planned with a compare-and-set on the task document
before its run is created. The run of a planned slot has an id made from the
task and the slot's time, and it executes once: should two processes plan the
same slot (one stalled while the lock moved on), they write the same run, and
it starts once; the second plan overwrites nothing of the run (its chat, its
start, its result). Runs then wait for a free place among the runs that execute at
once and start in whichever server process has one. What happens to a slot:

- **On time** (found within 10 minutes of its start): it runs (`schedule`).
- **The previous run is still going:** the slot is recorded as `skipped`
  (`PREVIOUS_RUN_ACTIVE`). Runs of one task never overlap.
- **Missed** — the server was down, or no worker owned the scheduler: the most
  recent missed slot runs **once** as a `catch-up` if it is inside
  `catchUpWindowHours`; the others are recorded as a single `skipped` run with
  the count (`MISSED`). A task whose schedule fired forty times while the
  server was down produces one catch-up run, not forty.
- **A run in progress when the server stopped** **continues** where it was,
  from its run ledger ([Run Ledger, Resume after a restart](run-ledger.md#resume-after-a-restart)):
  a server that shuts down puts its runs back and the next start continues
  them; after a crash the next start picks them up, and when one process of
  several ended, another one does within about 30 seconds. An action that may
  have changed something and was in flight is **never repeated**: the run then
  ends as `failed` (`UNKNOWN_OUTCOME`), and its detail shows the card of
  [Background Runs](background-runs.md#a-run-that-stopped-during-a-write): the owner
  checks the target and chooses **Leave as is** or **Run again…**, which repeats the
  action once in the run's chat. A run
  ends as `failed` instead of continuing when the run ledger did not record it
  (`INTERRUPTED`), when it stopped longer than `platform.runs.resumeMaxAgeMinutes`
  ago (`RESUME_EXPIRED`), or when it was picked up `platform.runs.maxAttempts`
  times already (`PICKUP_LIMIT`). A run is only picked up once its process is
  known to have ended: a process that is merely slow (busy, briefly suspended)
  keeps its run, finishes it, and the run is never executed twice.
- **The upgrade from 5.7.2:** a run the earlier version left waiting to start
  or executing is closed as `failed` (`INTERRUPTED`) at the first start; a run
  waiting for an approval stays waiting, and once approved it continues once.

### Owners who stay away

The groups of an owner who signs in through an identity provider (OIDC, a
proxy, LDAP, Teams, NTLM) are only known from the owner's own requests. When
the owner has not been seen for `platform.runs.principalMaxAgeDays` (default
**30** days; `0` switches this off), the task pauses instead of running on
groups that old: its status says **Sign in again** (`PRINCIPAL_STALE`), and the
slot that came due is not run.

Any authenticated request of the owner counts as being seen, at most once an
hour: with proxy authentication there is no sign-in event, so a request is the
only sign there is. It takes the groups of that request for all the owner's
tasks and resumes a task paused this way; the next run is computed from then,
missed slots are not caught up. A request made with a personal API key does not
count. Tasks of local accounts never pause this way: their groups are read from
`users.json` at every run. At the upgrade from 5.7.2 every task gets the time of
the first start as the time its owner was last seen, so no task pauses then.

### Runs act as the owner

A run is not a system job. Before every run the owner is looked up again and
their permissions are resolved **fresh** from their groups. For a local account
those are the memberships in `users.json` right now, so removing the owner from
a group takes effect on the next run. For an OIDC, LDAP, NTLM or proxy account
they are the groups the owner had when they last saved the task, because the
identity provider can only be asked at sign-in; the group permissions those
groups carry are still read fresh.

- The owner's account was deactivated or deleted → the task is **disabled**.
  An external account counts as deleted when `users.json` held a record of it
  when the task was last saved and no longer does; one that never had a record
  (it signs in without one) is not checked this way.
- The owner lost the `scheduledTasks` permission, the app, the model or a tool
  the task uses → the run is `skipped` and the task **paused**, with the reason
  on the task page (`PERMISSION_REVOKED`, `APP_NOT_ACCESSIBLE`,
  `MODEL_NOT_ACCESSIBLE`, `TOOL_NOT_AVAILABLE`, …). Resuming it runs the same
  checks.
- The owner lost a scope the task is bound to (an iFinder search profile, an
  iAssistant) → the run **fails** with `INTEGRATION_SCOPE_NOT_ALLOWED`, naming
  the scope. See [Where a task searches](#where-a-task-searches).
- A run uses the **owner's** own integration connections, never anybody
  else's. It is not refused up front because the app offers a tool whose
  integration the owner has not connected; a tool that needs the connection
  checks it when it is called. When the owner has no usable connection (Jira,
  a per-user MCP server, …), the run fails with `INTEGRATION_AUTH_REQUIRED`;
  the reason names the `integration` and why (`reason`: `not_connected`,
  `expired` or `insufficient_scope`) and carries a **Reconnect** link, rather
  than reporting a success whose answer apologises.

Runs are unattended, so the model is told so: it does not ask questions or wait
for confirmation, and the `ask_user` clarification does not pause a run. Usage
is recorded under the owner with source `scheduled-task`, and ledger runs carry
the trigger `{ type: 'schedule', source: 'scheduled-task' }`.

### Completion and auto-pause

- A `once` task becomes **completed** after its run; so does a task that
  reached its `maxRuns` or `endAt`, or whose schedule has no future slot.
- A task pauses itself after `maxConsecutiveFailures` failed runs in a row
  (`TOO_MANY_FAILURES`, with the last error). A run that failed because its model was overloaded
  or unreachable does not count.
- A paused task keeps its history and does nothing until it is resumed. A
  resumed task continues with its next future slot; it does not replay what
  it missed while paused.

### When the model does not answer

A model can be overloaded or unreachable when a task is due. This applies to every scheduled run,
with or without an agent:

1. **A backup model takes over**, when the model has one. Nobody is there to choose, so the mode
   `ask` works like `auto` here. The rules for backups stay the same: see
   [When a model is busy or down](model-routing.md#when-a-model-is-busy-or-down).
2. **Without a backup, the run waits** with the status `waiting_for_model`, for at most
   `modelWaitHours`. It takes no place from other runs. iHub asks each model that is down with one
   short question, after 1, 2, 5 and then every 10 minutes. When the model answers, the waiting
   runs start from the beginning, a few at a time.
3. **When the time is over**, the run fails (`MODEL_WAIT_EXPIRED`).

- **A run that may have changed something does not wait.** It fails at once, because a second start
  could do the same thing twice. A run that used a sub-agent or a plan counts as one of these.
- **One run waits per task.** When the next one is due, it takes the place of the waiting run, which
  ends as `skipped` (`NEWER_RUN_WAITS`).
- **You can cancel** a waiting run like any other.
- **Workflows** are not covered: a step whose model does not answer fails as before.

An administrator can start the runs that failed again: see
[Start runs again after a model outage](agents.md#start-runs-again-after-a-model-outage).

## Schedule an agent

With agents switched on, you can schedule one of your agents, or one shared
with you. Select **Schedule this agent** on the agent's **Scheduled** tab, or
choose **An agent** under **Scheduled → New task**. Then enter what the agent
should do and when.

A task runs either an app or an agent. You choose this when you create the
task and cannot change it later. You can pick another agent for the task under
**Edit**.

- Each run is a new chat of the agent, listed in its **Chats** tab and on its
  **Scheduled** tab. The agent brings its instructions, model, tools and memory;
  the task's instruction is what the agent works on.
- The run knows how the run before it ended and its result, so it can go on
  from there. The task's own notes still apply.
- The newest 20 run chats are kept, as for any task.
- An agent that follows a fixed workflow cannot be scheduled. Tasks that an
  admin sets up for other people run an app.
- With agents switched off, or an agent you may no longer use, the task pauses
  with the reason (`AGENTS_OFF`, `AGENT_NOT_AVAILABLE`). Deleting the agent
  pauses its tasks (`AGENT_DELETED`); the delete dialog says how many. Choose
  another agent under **Edit**, and the task runs again.
- While an administrator has paused the agent, a run that comes due is skipped
  with the reason `AGENT_PAUSED`. The task stays active and goes on at its next
  time once the agent is resumed. **Run now** says that the agent is paused.
- Once a run of the agent has read content from outside, it asks you before
  any step that sends something out or deletes something. Approving runs that
  step once, with exactly the values shown; **Always allow for this task** does
  not apply to it. The agent's owner can let it act without
  asking. A task that runs an app keeps its **Always allow** list as before.
  See [Agents → When the agent reads content from outside](agents.md#when-the-agent-reads-content-from-outside).

### Start a run from another system

An admin can let another system start a scheduled task of a provided agent
with its own identity, for example when a ticket comes in. Open the task and
select **Add webhook** under **Schedule**. iHub shows the secret once; copy
it to the other system. A task with a webhook usually has the schedule
**By hand**, but it can have any schedule.

- The run acts as the agent's identity, never as a person. That is why only
  such a task can have a webhook (`TRIGGER_NEEDS_OWN_IDENTITY`), and only an
  admin adds one or replaces its secret (`AGENT_IDENTITY_ADMIN_ONLY`). The
  task's owner can always remove it.
- What the call sends enters the run as data after the task's instruction,
  never as an instruction. The run counts as having read content from outside
  from its start: it skips any step that sends something out or deletes
  something, unless an admin let the agent act without asking. The users named
  in the agent's chat access read the run's chat.
- A call is refused while a run of the task is in progress (`RUN_IN_PROGRESS`),
  while the task is paused (`TASK_PAUSED`) or disabled. The other system may
  send the same call again later.
- Choosing another agent for the task removes the webhook.
  **Replace secret** refuses calls signed with the old one from then on.
- The run history shows **Webhook** as the trigger. A webhook run does not
  count towards the runs of the schedule.

#### How to call it

`POST` the address shown on the task
(`/api/schedules/{taskId}/webhooks/{webhookId}`) without signing in, with a
body of at most 1 MB and three headers:

| Header | Value |
| --- | --- |
| `X-iHub-Timestamp` | The time of the call in Unix seconds. iHub takes calls up to 5 minutes old and up to 30 seconds ahead of its clock. |
| `X-iHub-Nonce` | 32 characters of `A`–`Z`, `a`–`z`, `0`–`9`, `_` and `-`, new for each call. |
| `X-iHub-Signature` | `sha256=` and the hex HMAC-SHA256, with the secret, of `<timestamp>.<nonce>.<raw body>`. |

```bash
ts=$(date +%s); nonce=$(openssl rand -base64 24 | tr '+/' '-_')
body='{"ticket":4711}'
sig=$(printf '%s.%s.%s' "$ts" "$nonce" "$body" | openssl dgst -sha256 -hmac "$SECRET" -hex | sed 's/^.* //')
curl -X POST "$ADDRESS" -H "X-iHub-Timestamp: $ts" -H "X-iHub-Nonce: $nonce" \
  -H "X-iHub-Signature: sha256=$sig" -H 'Content-Type: application/json' --data "$body"
```

iHub returns `202` with the queued run. The same call sent again returns
`202` with the same run until iHub took it, and `409 WEBHOOK_REPLAYED` after
that; it never starts a second run. A missing or malformed header, a call
outside the time window or a wrong signature returns `401
WEBHOOK_SIGNATURE_INVALID`. A webhook takes at most 60 calls a minute
(`429 RATE_LIMITED`), counted across the workers of a server.

## Memory and earlier runs

By default a run starts from nothing. Tick **Remember between runs** on the
task form and the task gets **notes** that live between its runs, for a prompt
like "what are the latest features of openwebui? summarize each" that should
report only what is new since last week.

The notes are plain markdown, stored for the task and its owner. A run reads
and writes them with the tools `read_memory` and `write_memory`, with a version
check on every write.

What a run with memory does:

1. **It starts with the notes.** They are added to the run's system prompt
   (never to the stored chat) as data, not instructions, together with the
   instruction to inform itself first: read the notes and, when the run can
   call tools, call `list_task_runs` and read the last successful run with
   `get_task_run` — what it reported and anything the owner replied in that
   chat. Without tools the notes are its only record of earlier runs. Either
   way it then compares before it answers: it checks the current state against the watermark in its notes
   (latest version or date, item titles or ids, source) and what the last run
   reported, drops everything already covered, and reports only what is new
   or changed.
2. **It can read earlier runs.** `list_task_runs` lists the earlier runs of
   this task (newest first, default 5, at most 20) and `get_task_run` returns
   what one of them answered, optionally with the conversation that followed
   in its chat. Nothing is copied: the answer is read from the run's chat, so
   a run whose chat was deleted or aged out says so. Only the task's own runs,
   and only for its owner, can be read. Both tools exist only inside a run.
3. **Its notes are updated after it.** When a run succeeds, one more model
   call without tools rewrites the notes from the run's answer: what was
   reported (as a compact watermark, not the report), open follow-ups, the
   owner's preferences. The model does not have to remember to write them.
   It is told the limit and the current size, and aims for three quarters of
   the limit so later runs have room. Every entry ends with the date it was
   last confirmed, `(seen YYYY-MM-DD)`, and a run that confirms an entry again
   refreshes its date. When the notes need room, the entries not seen for the
   longest time go first, then older ones are merged or shortened; the latest
   watermark, open follow-ups and the owner's preferences stay.
   `write_memory` stays available in the run for something that must survive
   even a failing run. The extra call is part of the run's usage.

The notes are never wiped by the update: an answer that cannot be read, a model
error or a result over the size limit (after one more try) leaves them as they
were, and a run that fails does not touch them. When the owner edits the notes
while a run is going — at any point of it, also during the update itself — the owner's edit
stays and the run's update is dropped. A run that is stopped while its notes are being updated
ends as cancelled and leaves them alone.
The run's row on the task page says what happened: *Used notes v2* when the run started from
stored notes (the version it read; the notes sit in the run's system prompt, which its chat never
shows, so this is the visible sign they were loaded — a first run has none), *Memory updated*,
*No changes*, or *Memory full* / *Memory not updated* when the notes were kept as they were.
*No changes* is the verdict of the update step on what the answer reported compared with the notes
the run started from; it does not say how the answer was worded.

A model that cannot call tools — no tool support, or Gemini with Google
search, which drops every function tool — still gets its notes and the
instruction, and its notes are still updated afterwards.

### Notify only when something changed

With **Notify me → Only when something changed (and on failures)**, a run that
the update found to report nothing new is marked as seen and creates no
notification — a weekly "anything new?" task stays quiet on the weeks nothing
happened. A failed run always notifies, and so does a run whose update could not
tell (the owner is told rather than missing something). The option needs
memory: the form disables it while **Remember between runs** is off, and the
API refuses it (`NOTIFY_CHANGES_NEEDS_MEMORY`).

### Keeping and clearing notes

- **Reading and editing.** The owner reads and edits the notes in the *Memory*
  card on the task page. A save carries the version it started from; if a run
  changed the notes in the meantime the editor says so and lets the owner
  reload or keep editing, instead of overwriting the run's update.
- **Clearing.** *Clear* empties the notes. If you changed what the task does,
  clear them so the task does not keep reporting as if nothing changed.
  Someone who may no longer create tasks can still read and clear the notes
  of tasks they own.
- **Switching off** keeps the notes; they are just not used until memory is on
  again. **Duplicating** a task copies the setting, not the notes; the copy
  starts empty. **Deleting** the task deletes its notes.
- **Admins** see only metadata (size, version, last update, who wrote last)
  in Admin → Scheduled Tasks, and can clear the notes. They cannot read them.
- **Size.** `memoryMaxChars` applies to every write. The run sees the size
  and the limit of its notes (`chars` and `limit` on the `<task_memory>`
  block). Notes over a limit that was lowered after they were written still go
  into the prompt whole, up to twice the limit, and the update after the run
  shrinks them; beyond that the middle is left out and marked.
- **Scheduling tools.** A proposal card from `schedule_task` and
  `update_scheduled_task` can carry `memory` and shows it; the model is told
  that memory exists and is off by default.

## Approvals

A tool whose definition sets `"requiresApproval": true` does not run
unattended. When a run reaches it:

1. The call is not executed. The run pauses as `awaiting_approval` and a
   durable approval is raised.
2. The owner answers from the run's chat (the banner shows **Approve** /
   **Reject**) or from the task page. **Always allow for this task** approves
   and remembers the tool for this task.
3. An approval continues the same run in the same chat; a rejection cancels it
   (`APPROVAL_REJECTED`). No answer within `approvalTimeoutHours` fails it
   (`APPROVAL_TIMED_OUT`).

Tools remembered with *always allow* are listed under **Allowed without
asking** on the task page, each with a **Revoke** button. No tool shipped with
iHub sets `requiresApproval`; an admin adds it to the tools whose side effects
should not happen unattended (creating tickets, sending mail, …).

## Scheduling tools in apps

Five tools let an app manage the user's tasks from a conversation. They are
**opt-in**: an app offers them only when it binds them (`"integrations": { "ihub": { "actions": ["schedule_task", …] } }`), and only
to users who may use scheduled tasks.

| Tool                      | What it does                                                                     |
| ------------------------- | -------------------------------------------------------------------------------- |
| `schedule_task`           | Proposes a new task with the chat's tools and web search (another app: the user's or the app's defaults). Nothing is saved; the user confirms on a card. |
| `list_scheduled_tasks`    | Lists the user's tasks with their schedules and next runs.                       |
| `update_scheduled_task`   | Pausing and resuming apply directly; any other change is proposed on a card. It adds only tools that are on in the chat. A task moved to another app starts again like a new one. |
| `delete_scheduled_task`   | Proposes deleting a task; the user confirms on a card.                           |
| `run_scheduled_task_now`  | Starts a run of one of the user's tasks.                                         |

Inside a scheduled run, `schedule_task`, `delete_scheduled_task` and
`run_scheduled_task_now` are withheld — a task cannot multiply itself — and
`update_scheduled_task` may only pause the task that is running or change its
schedule (proposed, as always). Two more tools exist only inside a run of a task
that keeps memory: `list_task_runs` and `get_task_run`
([Memory and earlier runs](#memory-and-earlier-runs); the page calls them **Notes**). The model is told the user's local time and
time zone whenever `schedule_task` or `update_scheduled_task` is on, so
"tomorrow at 9" lands where the user means it.

## Follow-ups in a chat

A follow-up lets a chat come back to itself once, later, without the user. Ask "look again tomorrow
at 9 whether the ticket was closed", and iHub answers in the same chat at 9. It is a preview
feature: turn it on under **Admin → Features → Follow-ups in a chat** (`features.followUps`).

It needs everything scheduled tasks need ([Enabling](#enabling)). Only a user whose groups grant
**Unattended work** gets it, and only in a saved chat of their own. Guests, temporary chats,
scheduled runs and sub-agents never get it.

|                    | Scheduled task                    | Follow-up                                     |
| ------------------ | --------------------------------- | --------------------------------------------- |
| Created by         | the user, on the Tasks page       | the model, in the chat (`schedule_followup`)  |
| Runs               | on a schedule, again and again    | once, at one time                             |
| Answers in         | a new chat for each run           | the same chat, with the whole conversation    |
| Cancelled by       | pausing or deleting the task      | the user writing first, or `cancel_followup`  |

The model has three tools for it:

| Tool                | What it does                                                                  |
| ------------------- | ----------------------------------------------------------------------------- |
| `schedule_followup` | Stores a follow-up with its time and prompt. It can be cancelled when the user writes in the chat first (`cancelOn: user_message`). |
| `cancel_followup`   | Cancels a follow-up of the chat that has not started.                         |
| `notify_user`       | Only in a run that a follow-up started: sends the user a short notice (plain text, at most 300 characters) that links to the chat. |

The run that a follow-up starts acts as the user, with the rights of their groups, like a run of a
scheduled task ([Runs act as the owner](#runs-act-as-the-owner)). A follow-up scheduled in a run
that read content from outside starts a run whose external writes wait for the user's approval.

**Limits** (`platform.followUps` in `contents/config/platform.json`):

| Key                  | Default | What it limits                                                         |
| -------------------- | ------- | ---------------------------------------------------------------------- |
| `maxPendingPerUser`  | 20      | Follow-ups a user has waiting at a time                                |
| `maxDelayDays`       | 30      | How far ahead a follow-up may be                                       |
| `minDelayMinutes`    | 5       | How soon a follow-up may be                                            |
| `maxChainLength`     | 3       | How often a chat may continue by itself before the user writes again   |
| `maxLatenessMinutes` | 60      | How late a follow-up may still start, for example after a restart. Later, it is cancelled. |
| `maxPromptLength`    | 2000    | Characters of a follow-up's prompt                                     |

In the chat, a chip above the message field shows each follow-up that waits, with its time, its
prompt and, for the chat's owner, **×** to cancel it (`GET /api/chats/{chatId}/events` offers
`actions: ['cancel']` to the owner). The answer of a follow-up starts with a line that says when the
user asked for it. **Activity → Scheduled** lists the waiting follow-ups and the next run of each
active task within 24 hours (`GET /api/upcoming-runs`, with the feature `activity`).

A run sends at most one notice, and a user has at most 20 unseen notices. A notice shows once, as a
message at the edge of the screen, and is then seen.

**Admins** list the follow-ups that wait with `GET /api/admin/follow-ups`
([Background runs](background-runs.md)). The list shows the chat, the owner, the due time and
whether the follow-up is tainted, never the prompt. A follow-up that ran is a run with the origin
`followup` in `GET /api/admin/runs`.

## Administration

**Admin → Scheduled Tasks** (`/admin/scheduled-tasks`) lists every user's tasks
with owner, schedule, status, last run and consecutive failures, shows which
of the feature's conditions currently hold, and edits the platform limits.

![Admin scheduled tasks: feature status, limits and every user's tasks](assets/screenshots/admin-scheduled-tasks.png)
`GET /api/admin/schedules` also reports which worker runs the scheduler
and what it has queued. An admin can **pause**, **disable** (the owner cannot resume
it) or **delete** any task and read its run history. An admin never runs a task
or edits one a user saved — a run always acts as its owner. The tasks an admin
sets up for users are changed under **Set up for users**
([Tasks set up for users](#tasks-set-up-for-users)). For a task that keeps
memory the list also shows the notes' size, version and last update; an admin
can clear them but never read them.

Every change is written to the audit log (Admin → Audit Log) with resource
`scheduledTask`: create, update, delete, pause/resume (`toggle`), run now
(`execute`), and the admin's pause/disable/delete and settings changes. Edits and
clears of a task's notes are logged as `scheduledTaskMemory`, without their content.

## Tasks set up for users

An admin can set up a task for one user or for many: a daily summary for a team, a weekly report
for every manager. Open **Admin → Scheduled Tasks → Set up for users → Set up a task for users**,
pick the users, and fill in the task like a task of your own: the name, app, model, the app's
variables, instructions, tools and integrations, where integrations search, sources,
schedule, notes, notification and how long runs are kept. Each user gets a copy of their own.

**Tools start from the app's defaults**, not from yours; **Reset to app defaults** brings them back.
Each user's runs use that user's own connections, and a run that would write asks that user for
approval. **Sources** reach every user's copy: add one and each copy gets it;
remove it and it is gone from every copy. A user you add later gets the same sources. The dialog
offers uploads, texts, web pages, iHub pages and whole projects, but nothing that is read with one
person's account. Each user needs access to the projects
and the iHub pages: a page that one of the users may not open is refused.

![Setting up a task for users: users, app, instructions and schedule](assets/screenshots/admin-schedule-assignment.png)

**Each copy runs as its user, never as you.** It has the user's groups and permissions, checked
again at every run, and its runs, chats, notes and notifications belong to the user, on their
**Scheduled** page. You cannot give a user an app, a model or a tool through a task: everything is
checked as each user when you save. If one user fails a check, nothing is saved, and the page
names the user and the reason:

- the user does not exist or is deactivated;
- none of the user's groups has the **Scheduled tasks** permission;
- the user's groups do not give them the app, the model or a tool;
- the user may not search where the task searches (an integration scope);
- the user may not use one of the task's projects.

You can pick users who have an account in iHub (**Admin → Users**). A user who signs in through an
identity provider (OIDC, LDAP, proxy, …) has, until their next sign-in, only the groups assigned in
iHub; their next sign-in brings the provider's groups. A user who has not signed in for
**Owners who stay away** (`platform.runs.principalMaxAgeDays`, 30 days) waits for that sign-in
before the copy runs, like any task of such an owner ([Owners who stay away](#owners-who-stay-away)).

**What the user can do.** The task shows **Set up by an administrator** and who set it up. The user
can run, pause, resume and delete their copy, read its runs and keep its notes. They cannot change
what it does: the **Edit** button is gone, and the API refuses with `403 TASK_MANAGED`. Deleting
their copy is how a user opts out; the audit entry says that it was a task an administrator set up.
A copy does not count against the user's own task limit (`maxTasksPerUser`).

**Changing it later.** **Change** opens the same form. A save updates every user's copy at once and
records you as the last to change it. Each copy keeps its runs, notes and a pause its user chose.
Adding a user gives them a copy; removing one deletes their copy, and the chats of its runs stay in
their history. **Pause for all** pauses every active copy; **Resume** resumes only the copies an
administrator paused, never one its user paused. **Delete** removes every copy.

Every change is written to the audit log with resource `scheduleAssignment` and the acting admin:
create, update (how many users were updated, added and removed), `toggle`, delete, and a file
attached (`file-add`) or removed (`file-remove`). The single
copies also appear in **All tasks**, marked **Set up by** with the admin's name.

## Workflow schedule triggers use the same scheduler

A workflow's `triggers: [{ "id": "digest", "type": "schedule", "cron": "0 8 * *
1-5", "timezone": "Europe/Berlin" }]` now runs on the same scheduler as tasks,
instead of one in-memory cron per trigger created at boot (see
[Workflows](workflows.md#when-a-workflow-runs-by-itself)):

- Adding, editing or deleting a workflow's schedule **applies without a
  restart**.
- The next run is computed with the same time zone and DST rules as tasks.
- As before, the workflow runs as the non-privileged `system` principal, and a
  slot missed while the server was down is **skipped**, not caught up.

Webhook triggers are unchanged.

## API

All under `/api/schedules`, authenticated, and scoped to the caller's own
tasks — an id that is not theirs is a 404. Until this release the API was at
`/api/scheduled-tasks` and `/api/admin/scheduled-tasks`; those paths now answer
`404`.

Every list answers `{ items, nextCursor }`. The task list, the files of a task and
the notifications come in one page, so their `nextCursor` is always `null`; the
run history is cursor-paged with `limit` and `cursor`. The task lists of both APIs
take an `agentId` filter: only the tasks of that agent.

The body of `POST /` names what runs: `appId` for an app, or `agentId` for an
agent the caller owns or that is shared with them (`AGENT_NOT_FOUND`,
`AGENT_SHARE_SUSPENDED`, `AGENTS_NOT_ALLOWED` in `errors` otherwise). The app's
fields (`appId`, `modelId`, `variables`, `enabledTools`, `integrationScopes`,
`websearchEnabled`) are refused together with `agentId` (`NOT_FOR_AGENT`).
`PUT` and `PATCH /{id}` can name another app or another agent, but cannot turn
one kind into the other (`TARGET_FIXED`). A task of an agent returns `agent`
(`id`, `name`, `icon`, `color`), and `null` in the app's fields. Resuming a task
whose agent is gone returns `409 TASK_AGENT_NOT_AVAILABLE`. A run of an agent
carries `agentId`, and the task's `lastRun` also `agentEnd`
(`endState`). The agent's answer stays in the run's chat. An agent that follows a fixed
workflow cannot be scheduled (`AGENT_PROCEDURE_NOT_AVAILABLE`).

| Method & path                                  | Purpose                                            |
| ---------------------------------------------- | -------------------------------------------------- |
| `GET /`                                        | The caller's tasks and their limits (`?agentId=`)  |
| `POST /`                                       | Create                                             |
| `POST /_preview`                               | Validate a schedule, describe it, list next runs   |
| `GET /_notifications`                          | Runs the caller has not seen (`kind: 'run'`) and notices of follow-ups (`kind: 'notice'`) |
| `POST /_notifications/_mark-seen`              | `{ runIds }`: mark them seen, or all without `runIds` |
| `GET /_apps/:appId/tools`                      | The tools of a task of this app, by integration, web search, and what a new task starts with |
| `GET` · `PUT` · `PATCH` · `DELETE /:taskId`    | Read, edit, delete (`?deleteChats=1` removes the run chats too) |
| `POST /:taskId/_run` · `/_pause` · `/_resume` · `/_duplicate` | Run now, pause, resume, copy (with the task's files) |
| `GET` · `POST /:taskId/files`, `GET` · `DELETE /:taskId/files/:fileId` | The task's attached files, see [Chat files](chat-files.md#http-api) |
| `GET /:taskId/runs` · `/runs/:runId`           | Run history (cursor-paged), one run                |
| `POST /:taskId/runs/:runId/_cancel`            | Stop a queued, running or waiting run              |
| `POST /:taskId/runs/:runId/approval`           | `{ decision: 'approve' \| 'reject', alwaysAllow }` |
| `DELETE /:taskId/allowed-tools/:toolId`        | Revoke an *always allow*                           |
| `POST /:taskId/webhooks`                       | Add the task's webhook (admins, a task of an agent with its own identity): `201` with `{ webhook, secret }` |
| `POST /:taskId/webhooks/:webhookId/_rotate-secret` | Replace its secret: `{ webhook, secret }`      |
| `DELETE /:taskId/webhooks/:webhookId`          | Remove it (`204`)                                  |
| `POST /:taskId/webhooks/:webhookId`            | A signed call, without signing in: `202` with the queued run, see [How to call it](#how-to-call-it) |
| `GET /:taskId/memory`                          | The notes with `version`, `chars`, `updatedAt`, `updatedBy`, `maxChars` and `platformEnabled` |
| `PUT /:taskId/memory`                          | `{ content, expectedVersion }`: replace the notes (`409 VERSION_CONFLICT`, `400 MEMORY_TOO_LONG`) |
| `DELETE /:taskId/memory`                       | Clear the notes                                    |

Admin routes are under `/api/admin/schedules` (list, read, `PATCH
{ status, reason }`, delete, runs, `PUT /settings`, and `GET` · `DELETE
/:taskId/memory` for the notes' metadata and clearing them). A task is created or
changed with `memory: { enabled }`; the task carries `memorySummary` (size,
version, last update and writer), never the notes. The OpenAPI description is
at `/api/docs`.

Tasks set up for users are under `/api/admin/schedule-assignments`:

| Method & path                                  | Purpose                                            |
| ---------------------------------------------- | -------------------------------------------------- |
| `GET /`                                        | Every assignment: its definition, `createdBy`, `updatedBy`, and one entry per user with `taskId` and `status` |
| `POST /`                                       | `{ userIds, name, instructions, appId, schedule, … }`: one task per user, `201` with `Location`; `400 INVALID_TASK` lists the problems in `details.issues`, each with `userId` |
| `GET` · `PATCH` · `DELETE /:assignmentId`      | Read; change fields and, with `userIds`, the set of users (returns the assignment); delete every copy (`204`, `?deleteChats=1` removes the run chats too) |
| `POST /:assignmentId/_pause` · `/_resume`      | Pause every active copy; resume the copies an admin paused (returns the assignment) |
| `GET` · `POST /:assignmentId/files`            | List the files; attach one (multipart `file` or JSON `{ name, mimeType, text }`) to every copy under one id, `201`. When one copy cannot store it (a quota), no copy keeps it |
| `DELETE /:assignmentId/files/:fileId`          | Remove a file from every copy, `204` |

A copy carries `managed`: for its user the names of the admins who created and last changed it,
for an admin also their ids and `assignmentId`. A task without it has no `managed` field.

## Operational notes and limits

- **Runs execute in any server process.** A run requested anywhere waits in
  storage for a free place among the runs that execute at once and starts in
  whichever process of the installation takes it; the places are counted in
  storage (`run-admission`, `run-pools`), so the limits hold for the whole
  installation. The filesystem provider supports several processes on one host,
  and one server per contents directory (see
  [Multi-Server Deployment](multi-server-deployment.md)).
- **Task and run documents** live in the `scheduled-tasks` and
  `scheduled-task-runs` namespaces of the [storage provider](storage.md) —
  `contents/data/scheduled-tasks/` and `contents/data/scheduled-task-runs/` on
  the filesystem provider.
- **Notes** live in the `scheduled-task-memory` namespace, one document per
  task, written under a lock with a version check.
- **Run chats follow chat retention's age rule** but not `maxChatsPerUser`;
  they are capped per task instead — see [Retention](chat-persistence.md#retention).
- **Deleting a task** keeps its run chats unless *delete chats* is ticked. Its attached files are
  always deleted with it.
- **Task files** live in the `chat-files` namespace under the task's scope (see
  [Chat and Scheduled-Task Files](chat-files.md)).
- The ticker checks for due work every 15 seconds; with the default stagger a
  run starts up to five minutes after its slot.

## Code map

| File                                                 | Responsibility                                            |
| ---------------------------------------------------- | --------------------------------------------------------- |
| `server/services/scheduler/schedule.js`              | Schedule model, validation, next-slot arithmetic, descriptions |
| `server/services/scheduler/SchedulerService.js`      | The ticker on the scheduler-lock owner, with pluggable sources |
| `server/services/scheduler/workflowTriggerSource.js` | Workflow schedule triggers as a source                    |
| `server/services/scheduler/tasks/taskSource.js`      | Plans due slots, hands runs over, the upgrade from 5.7.2, the daily sweep |
| `server/services/scheduler/tasks/taskModel.js`       | Pure task/run transitions: slots, outcomes, completion    |
| `server/services/run/jobs/RunExecutor.js`, `admission.js`, `recipes.js` | Admits, places and executes runs; settles runs of a process that ended |
| `server/services/run/principalRefresh.js`            | Keeps the owner's groups current from the owner's requests |
| `server/services/scheduler/tasks/taskExecution.js`   | One run: owner principal, checks, the headless chat turn  |
| `server/services/scheduler/tasks/taskService.js`     | Everything the routes and tools do to tasks               |
| `server/services/scheduler/tasks/taskTools.js`       | A task's tools and web search: the form's rows, the start selection, what a chat passes on |
| `server/services/scheduler/tasks/taskScopes.js`      | The integration scope snapshot: checked on save and per run |
| `server/services/scheduler/tasks/runSeams.js`        | The approval gate and the integration check               |
| `server/services/memory/memoryService.js`            | Memory shared by agents and tasks: scope, read, write     |
| `server/services/scheduler/tasks/TaskMemoryRepository.js`, `taskMemory.js` | Notes storage, limits and metadata |
| `server/services/scheduler/tasks/runMemory.js`       | What a run is given: notes, instruction, tools            |
| `server/services/scheduler/tasks/runHistory.js`      | Listing and reading earlier runs                          |
| `server/services/scheduler/tasks/memoryComposer.js`  | The notes update after a run                              |
| `server/tools/scheduledTaskTools.js`                 | The five scheduling tools and the two history tools       |
| `server/routes/scheduledTasks.js`, `server/routes/admin/scheduledTasks.js` | The HTTP surface                    |
| `client/src/features/tasks/`                         | `/scheduled` pages (and the `/tasks` redirect), the form, the Notes card, proposal cards, banner, notifier |
| `client/src/shared/components/MemoryEditor.jsx`      | The notes editor shared with the admin agent memory page  |

```bash
npm run test:scheduled-tasks
npx playwright test --config tests/config/playwright.config.js tests/e2e/scheduled-tasks.spec.js
```
