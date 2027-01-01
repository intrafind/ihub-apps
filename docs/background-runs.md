---
description: "What happens to an answer or a scheduled run when the server stops while it works, what a person does when an action may have run, and how an administrator stops runs and pauses them before an upgrade."
audience: admin
type: how-to
adminPage: /admin/runs
---

# Background Runs

An answer in a chat and a scheduled run outlive the server process that started them. This page
says what continues after a restart, what stops, which settings and which installations support
it, what a person sees and does when the server stopped in the middle of an action that may have
changed something, and how an administrator upgrades without losing work.

The internals (the journal, the dispositions, the status table) are in
[Run Ledger, Resume after a restart](run-ledger.md#resume-after-a-restart).

## What continues after a restart

Since this release an answer in a kept chat continues by default (`platform.runs.chatJobs`, on
unless an administrator set it to `false`). The chat then shows one answer, the whole one, with the
line "Continued at {time} after the server restarted while this answer was being written.", also
after a reload. Nothing that was already written is shown twice, and an action that may have
changed something is never repeated ([below](#a-run-that-stopped-during-a-write)).

| Work | After the server stopped while it ran |
| ---- | ------------------------------------- |
| A scheduled run | continues where it was ([Scheduled Tasks](scheduled-tasks.md)) |
| An answer in a kept chat (the default) | continues where it was, with the "Continued at …" line |
| An answer with `platform.runs.chatJobs: false`, or with `platform.runs.chatOnRunService: false` | ends as interrupted, as in v5.7.2: "The server stopped while this answer was being written, and it could not be continued." |
| An answer in a temporary chat, in a guest's or an anonymous visitor's chat, or while the chat history is off | ends as interrupted |
| An answer to a message with pictures or sound, with the item an add-in shows, or with a prompt template other than the app's own | ends as interrupted |
| An answer in an app that offers a workflow as a tool | ends as interrupted |
| The rest of an answer after a person answered its approval or question in the chat | ends as interrupted; an approval or question that is still open stays open after a restart |
| A call through the OpenAI-compatible API (`/v1`), an app called by an MCP client or an A2A agent, a program with an API key | not continued: the caller's connection ended with the server, and the caller asks again |
| A [legacy workflow](workflows.md#legacy-workflows) that was not finished at the update to 6.0 | ends as failed, also when it waited for a person |
| A version 2 workflow that a signed-in person started | continues at the step it was at, also on another server ([Workflows](workflows.md#when-the-server-stops-during-a-run)) |
| A version 2 workflow started by a schedule, a webhook or an anonymous visitor | continues at the step it was at when the server starts again |

A kept chat that is open reconnects on its own. The text written so far stays, and the line "Connection lost.
Reconnecting…" stands under it until the server is back:

- The answer goes on in the same place, or the finished answer appears. No reload is needed.
- When the message never reached the server, the chat says so and offers **Send again**.
- After two minutes without the server, the chat stops trying and offers **Try again**.
- In a temporary chat nothing can be fetched again: the text stays, and a line says that the
  connection was lost.
- An answer that cannot be continued shows its message about two minutes after the question at the
  earliest: only then does the server close it.

The same happens when a proxy or the network drops the connection. A proxy that keeps the
connection to the browser open after the server stopped delays the line by up to a minute.

An answer or a run continues only when:

- the run ledger recorded it: on whenever a [storage provider](storage.md) is up, which every
  installation has (see [Storage requirements](#storage-requirements));
- it stopped less than `platform.runs.resumeMaxAgeMinutes` ago (default 30 minutes);
- it was not picked up more than `platform.runs.maxAttempts` times (default 2);
- the version that continues it can read its record. An answer that was running when an older
  version stopped ends with "It was recorded by an earlier version that cannot continue it." An
  upgrade from v5.7.2 has nothing to continue: answers ran in memory there and end as
  interrupted.

Otherwise it ends and says why. A model call can be sent twice when the server stopped while the
model answered; that costs tokens and changes nothing.

## Switches and supported combinations

Two switches in `platform.json → runs` decide how a chat answer runs. Neither is in the admin; both
need a server restart ([Platform → Run Limits and Switches](platform.md#run-limits-and-switches)).

| `chatOnRunService` | `chatJobs` | How an answer in a kept chat runs | Supported |
| ------------------ | ---------- | --------------------------------- | --------- |
| not set (`true`) | not set (`true`) | as a stored run: continues after a restart, and on another server process when its own stops responding | yes, the default |
| not set (`true`) | `false` | in the memory of the server process that took the message; ends as interrupted when that process ends | yes, the rollback |
| `false` | any | the chat path of v5.7.2; `chatJobs` counts as `false` and the start says so in the log | yes, the kill switch, for one release |

Both chat transports work in each of these positions: the stream on its own connection (the
default) and **Chat answers on one connection** (`chatPostStream` under **Admin → Features**, off
by default).

The server says at every start, in its log, how answers run: stored, in memory (switch off), or on
the v5.7.2 path (kill switch). With `chatJobs` on while the run ledger does not record, it warns
that the stored answers cannot continue ("not resumable"); that combination is not supported.

**Rolling back** is one step: set `"runs": { "chatJobs": false }` in `platform.json` and restart.
Answers then run as in v5.7.2. An answer that was stored before the rollback and had not ended
still continues after the restart; new ones do not. A value set in `platform.json` is kept at every
upgrade.

## Supported topology

- **One server per contents directory**, with any number of server processes on one host
  (`WORKERS`). A second server on the same contents directory refuses to start
  ([Multi-Server Deployment](multi-server-deployment.md#one-server-per-contents-directory)).
- **Exactly once on one host.** Each answer and each scheduled run is carried out by one server
  process at a time, and a process that stops responding is replaced by another process of the
  same server ([below](#a-server-process-that-stops-responding)). This is promised for the
  processes of one server on one host and one file system, not across hosts.
- **Not supported:** several hosts that run a server on one contents directory, and a contents
  directory on network or object storage for the stored runs.

## Limits

The keys are in `platform.json → runs`. Only `interactive.maxWallClockMinutes` and the
`unattended.*` places are also in the admin, under **Admin → Platform → Limits & retention →
Runs**; the others are set in `platform.json` only. The full table with ranges is in
[Usage Limits](usage-limits.md#all-run-limits).

| Key | Default | Where it is set | What it does here |
| --- | ------- | --------------- | ----------------- |
| `resumeMaxAgeMinutes` | `30` | `platform.json` | How long after its last sign of life an answer or run may still continue |
| `maxAttempts` | `2` | `platform.json` | How often an answer or run is picked up at most; a takeover counts too |
| `heartbeatMs` | `45000` | `platform.json` | How often a running answer or run shows a sign of life |
| `takeoverMs` | `180000` | `platform.json` | After how long without a sign of life another server process continues it |
| `interactive.maxWallClockMinutes` | `60` | admin or `platform.json` | When an answer a person waits for stops, with **Continue** |
| `maxQueuedPerUser` | not set | `platform.json` | How many answers and runs one user may have waiting and running; one more is refused with `429 RUN_QUEUE_FULL` |
| `unattended.maxConcurrent`, `unattended.maxConcurrentPerUser` | `4`, `1` | admin or `platform.json` | How many scheduled runs execute at once, in all and per owner; the others wait for a place. Chat answers do not wait for these places |

## Storage requirements

- **The run ledger records.** It does whenever a storage provider is up
  ([Run Ledger → Enabling](run-ledger.md#enabling)). Its journals are in `contents/data/logs/run/`
  and are deleted after the answer was stored.
- **A storage provider that creates a document only when it does not exist yet.** The filesystem
  provider does. Without it no stored run starts, and every answer runs in memory whatever
  `chatJobs` says.
- **All server processes on one file system**: `contents/data/` holds the stored runs
  (`run-jobs`), the claims of a chat (`chat-run-claims`) and the boot records (`run-boots/`). They
  hold ids, states and times, never message text, keys or tokens
  ([PII and Data Handling](pii-data-handling.md)). The messages a person sends into a running
  answer are kept there too (`chat-events`, with what became of each in `chat-event-claims`), so
  a restart loses none of them.

## A server process that stops responding

With several processes on one host (`WORKERS` greater than 1) a scheduled run, or an answer in a
chat with `platform.runs.chatJobs` on (see the table above), is also continued when the process that
runs it **stops responding without ending**: it was stopped by the system, swapped out, or blocked
in a long computation. With `chatJobs` off (the rollback) an answer stays with its process: it goes
on when the process responds again, and ends as interrupted when the process ends. Every running
run shows a sign of life every `platform.runs.heartbeatMs` (default 45 seconds). When another
process of the same server has seen no sign of life for `platform.runs.takeoverMs` (default 3
minutes, measured on its own clock; never less than three signs of life, a lower setting is raised
and logged), it continues the run from where its journal says it stands, as after a restart. A run
that cannot be continued (see the conditions above: `resumeMaxAgeMinutes`, `maxAttempts`) ends as
failed with the reason. A takeover counts as an attempt.

The process that stopped responding may come back. It then stops at its next step: it starts no
further model call, runs no further action and stores no answer, and the run that it was writing
ends for it with "Another server process continued the answer because this one stopped
responding". The chat keeps one answer, the one of the process that continued.

When a process cannot read whether the run is still its own (the storage fails), it does not go on
either: the run fails at that step, and nothing further is started on an unknown hold. An action
it was about to run is not run, and the run records it as not run. An answer the run had already
finished is still stored when the answer claim can be made (it decides which answer the chat
keeps); otherwise nothing is stored at that moment. The answer stays in the run's record and is
stored later: by the process that continues the run, or, when none does, when the chat is next
opened or listed.

What this cannot exclude: a process that stopped responding in the very moment between its last
check and an action finishes that action when it comes back. The action then runs once, late; the
process that continued finds it without a result and asks you (the card below) instead of
repeating it. A model call can likewise be sent twice; that costs tokens and changes nothing.

`GET /api/runs/{runId}` reports a running run whose process missed two signs of life with
`stalled: true`, and a run whose stop was requested and that has not ended yet with
`cancelRequested: true` (see [Where a run stands](chat-persistence.md#where-a-run-stands)). A stop reaches the process that runs the answer on any process of the
server.

## A run that stopped during a write

A continued run repeats what can safely be repeated: a model call, and a call that only reads. It
**never repeats an action that may have changed something** (sending a mail, creating a ticket,
writing a file) when the server stopped while that action was running: whether it took effect is
not known. The run ends as **Needs attention** instead.

Under the answer, and on the detail of a scheduled run, a card says:

- the **action** that was in flight, **where** it ran (the integration) and when it **started**;
- **why** nothing was repeated: whether the action took effect is not known;
- **what you can do**: check in the target system whether it took effect, and run it again only if
  it did not;
- what the action was **called with** (open the details).

The card offers two choices:

- **Leave as is** comes first and has the focus: nothing is repeated, and the run no longer needs
  attention.
- **Run again…** asks for confirmation and names the action, its target and when it started. A new
  answer in the same chat continues where the run stopped and runs the action once more, as a call
  of its own: it asks for approval again where the app's approval rules ask for one, and the
  evidence record of the new answer links it to the action whose outcome was unknown
  ([Chat Evidence Record](chat-evidence.md)).

On the card of a workflow run, the second choice reads **Continue the run…**: the run goes on in
place and runs the stopped step once more; the steps before it stay as they are.

The choice is made once. "Run again" records that a new answer started with the action in it; what
the action then did is in that answer. When the new answer cannot run the action at all (the app
no longer offers its tool, or a file the answer used was deleted), nothing runs and the card offers
the choice again.

You can also write a message instead of choosing. Nothing is repeated then either: the model is
told that the action was called and that whether it took effect is not known, so it does not
simply try again, and the card says that a message was written instead and no longer offers
**Run again…** (the answer has gone on since).

### Who may choose

Only the person the run belongs to: the owner of the chat, for a scheduled run the owner of the
task, and for a workflow run the person who started it. Only they see the card. A member of the [Governance group](governance.md) with an [open access](governance.md#read-the-chats-of-a-person) to that person can read the same fields through
`GET /api/runs/{runId}` (`attention[]`): without actions, with the line "Only the person this run
belongs to can choose what happens next.", and with passwords, keys and tokens removed from the
action's details, also a token in a link. No admin screen shows the card. "Run again" and "Leave as
is" are refused for anyone else (`403`).

### What is kept

The run's stored record, its summary and the stored answer name the call by ids only (the call,
its tool and its action), never its arguments. The arguments stay in the run's journal, which is
kept until the owner chose (or wrote a message instead), at most for `runLog.retentionDays`; after
that it is deleted like the journal of every finished answer.

### API

| Route | Who | What |
| ----- | --- | ---- |
| `GET /api/runs/{runId}` | owner or admin | `state: 'needs_attention'` and `attention[]`, the card's fields, worded by the server (`labelKey`, `params`, English `text`) |
| `POST /api/runs/{runId}/_run-again` `{ callId }` | owner | starts the new run: `202`, `Location: /api/runs/{newRunId}` |
| `POST /api/runs/{runId}/_leave-as-is` | owner | records the choice: `204` |

Both choices answer `409 RUN_AGAIN_NOT_AVAILABLE` when nothing waits for them (the choice was made,
or a message was written instead). Run again also answers it when the call id is not the one the
run stopped at, or when what the run did can no longer be read back unchanged (a file it used was
deleted). The new answer checks
once more when it starts, and also needs the app to still offer the action's tool: when it does
not, the new answer ends with `RUN_AGAIN_NOT_AVAILABLE` before anything ran, and the choice is
offered again.

For a version 2 workflow run, the card's button reads **Continue the run…**: it runs the step again in the same run. `Location` names
the same run, and the workflow's run page shows its progress.

The run's summary records the choice as `attention.resolution`: `left`, `rerun` (with the new run
as `rerunRunId`) or `continued` (a message was written instead).

## Stopping a run, and pausing before an upgrade

The owner of a run stops it in the chat or on the scheduled task. An administrator stops anybody's
run, and pauses unattended runs before an upgrade or during an incident, on **Admin → Runs**
(`/admin/runs`, [below](#the-runs-page)) or through the API listed at the end of this section.
Every one of these calls is written to the audit log (**Admin → Audit Log**: resource `run` for a
stop, `runs` for the pause and the resume) with the administrator, and for a stop the run and the
user it runs as.

### The Runs page

**Observability → Runs** (`/admin/runs`) lists every run of the run service and every workflow run:
whom it runs as, its agent, the chat, scheduled task or workflow it belongs to, its kind, its state, when it started, how long it took or runs
so far, and its last sign of life. It shows only what describes a run, never what was written. The
list comes in pages; the rows of a page are sorted newest first, but the pages themselves are not in
time order, so the newest run can be on a later page. To find a run, filter by kind, state, agent, the ID
of a user, only the runs that need attention, or **Only runs that failed or are stuck**, and go
through every page with **Next page**. A stuck run is one that runs but has shown no progress for a
while: a workflow run after 30 minutes without a finished step, any other run when its server
process misses its signs of life. The
filters are kept in the address, so a filtered list can be bookmarked or sent to a colleague. The
**Runs** link of a task under **Admin → Scheduled Tasks** opens the page filtered to the task's
owner: it lists the runs of all scheduled tasks of that owner, as the page has no filter for one
task. Skipped and missed runs of a task (a slot that did not start) are not runs of the run service
and are not listed. The list does not refresh by itself: **Refresh** loads it again.

**Runs of agents.** The filter **Agent** shows every run of one agent: chats, scheduled runs, runs
started by a webhook, continuations and the sub-agents it started. Sub-agents appear only with this
filter or with the kind **Sub-agent**. An agent with its own identity shows **The agent itself** under
**User**, and the details say who set up its task. Runs from before this was recorded show no agent,
except chats with an agent. An administrator sees the name of a private agent, but never its
instructions, memory or chats.

**Show details** opens a panel with what the server knows about the run, in plain words:

| Field | What it says |
| ----- | ------------ |
| **Runs as** | The user whose rights the run uses |
| **Agent** | For a run of an agent: its name, and whether it is **Provided**, **Shared** or **Private**. A deleted agent shows as **Deleted agent** |
| **Model** | The model the run uses |
| **Picked up by** | The server process that runs it ("Server process 0, process ID 4711", with the ID of the server start it belongs to, a random identifier and not a time), or that it waits to start |
| **Reserved until** | Until when the run is reserved for that process. A process that is alive renews it; if it stops renewing, another process takes the run over after this time |
| **Times started** | How often a server process picked the run up; more than once means it was continued after a restart or taken over |
| **What went wrong** | For a failed workflow run: a file, project or search could not be read, the AI model failed, a tool or connected system failed, a limit was reached, the server stopped, or a step failed |
| **Failed step** | For a failed workflow run: the title and the kind of the step. For an agent's plan only the kind, because the agent wrote the titles |
| **Error code** | The code of the failure, such as `RATE_LIMITED` |
| **Request ID** | The request that started the run. Search the server log for it: the line of the failure has it as `startRequestId` |
| **Workflow** | For a workflow run: the workflow, linked to its page |

A workflow run or a sub-agent has no server process of its own, so its panel leaves out **Picked up by**,
**Reserved until** and **Times started**.

**Stop run…** (on a row or in the panel) asks first, with whom the run runs as, and then stops it as
described under [Stop](#stop). A run that has ended offers no stop.

**Sub-agents of a run.** A run that started sub-agents says how many under its state. Its details
list them, newest first: state, start, end, the reason it ended without finishing, tokens and run
ID. The task, the report and the steps of a sub-agent are never shown. **Only runs that started
sub-agents** keeps these runs; the filter is offered while the feature **Sub-agents** is on.

A sub-agent the answer waits for has no stop of its own: it stops with the run that started it,
which its details name. A sub-agent that works on after the answer has **Stop sub-agent…** in the
details of its run, and **Stop run…** on its own row. The stop asks first and is written to the
audit log. The person it works for then reads **An administrator stopped it.** on its row in the
chat. A stopped sub-agent brings no report back.

The **Unattended runs** card at the top shows whether unattended runs are paused, since when, and
how much of the drain time is left. **Pause unattended runs…** takes the drain time in minutes
(default 15, 0 to 1440) and asks first; **Resume unattended runs…** asks too. The card shows the
stored state, so it says the same after a reload, after a restart, and when another administrator
paused. While the pause is on, a scheduled run that waits to start shows as **Paused**.

Workflow runs of the new engine are listed with the kind **Workflow**. Workflow runs of the legacy
engine are not on this page: the link **Workflow runs (old engine)**
opens their page (shown while the Workflows feature and its admin page are on).

### Stop

A stop of an administrator ends what the run does right now (its model call, a workflow it
launched) and every run it started. A run that waits to start ends as cancelled at once. A running
one stops at its next step, on whichever server process runs it. The audit entry says whether
anything was still running; a stop of a run that has ended answers `409 RUN_NOT_ACTIVE`.

### Pause, drain and resume

**Pause** stops new unattended work from starting:

- a scheduled run, also one started with **Run now**, stays queued and keeps its place;
- a scheduled run that was put back at a restart is not continued yet;
- a scheduled run whose approval or question is answered during the pause does not continue until
  the resume, and one whose server process stopped is not taken over by another one until then;
- a legacy workflow's schedule trigger is held: it fires once when unattended runs are resumed (a
  trigger that came due several times fires once; after a restart in between it waits for its next
  time; a trigger removed from the workflow during the pause does not fire). With several servers,
  the server that runs the schedules fires the held triggers within a scheduler tick of the
  resume, whichever server took the resume;
- a legacy workflow's webhook answers `503 UNATTENDED_RUNS_PAUSED` and its payload is not kept. A
  sender that retries on `503` sends it again later; a sender that does not retry (many do not)
  loses the event. Whether webhooks should be held instead is open with the product owner.

Answers in chats are not affected, and neither is a workflow a person starts.

**Drain.** Runs that were running when the pause began may finish for `drainMinutes`. When that
time is over, each server process puts back what it still runs: a scheduled run that can be
continued goes back to the queue and continues where it was after the resume, as after a restart.
The time the pause lasted does not count against `resumeMaxAgeMinutes`: such a run, and one put
back at a restart during the pause, counts its age from the resume (or from its last sign of life,
when that is later), so it continues however long the pause lasted. Any
other run (one that cannot be continued, for example with the run ledger off) ends as interrupted.
With `drainMinutes: 0` this happens at once.

**Resume** ends the pause: the queued runs start, the runs put back continue, and the held
triggers fire.

The pause is stored and survives a restart, so an upgrade does not lift it by accident. While it
is on, the server says so in its log at every start, the list of runs reports it
(`unattendedPause`), and the metric `ihub.run_job.unattended_paused` is 1.

### API

| Route | What |
| ----- | ---- |
| `GET /api/admin/runs` | Every run of the run service: state, the server process that runs it, when it picked it up, until when it is reserved for that process, how often it was started, whom it runs as, the model and its last sign of life; no message text. After them the workflow runs (`kind: workflow`, with `workflowId`, `workflowName` and, when failed, `failureCategory`). `{ items, nextCursor, unattendedPause }`; filters `kind`, `user`, `workflow`, `state`, `needsAttention`, `failedOrStuck`, `from`, `to`; `limit` (at most 200) and `cursor` |
| `GET /api/admin/workflow-health` | Per workflow that ran in the last 30 days: `runs`, `failed`, `failedShare`, `medianDurationSeconds`, `lastFailure` (`category`, `at`). `use` counts all workflows together: `workflows`, `people` (who started a run themselves), `runs`, `ended`, `finished`, `finishedShare` and `medianWaitSeconds` (for an answer). `{ items, use, days }` |
| `GET /api/admin/follow-ups` | The follow-ups that wait for their time (`scheduled`) or are being started (`starting`), the earliest due first: chat, owner, due time, generation and `tainted`; never the prompt. `{ items, nextCursor }`; filters `state` and `user`; `limit` (at most 200) and `cursor` |
| `POST /api/admin/runs/{runId}/_cancel` | Stop a run and the runs it started; `409 RUN_NOT_ACTIVE` when all of them have ended |
| `POST /api/admin/runs/_pause-unattended` `{ drainMinutes }` | Pause unattended runs; `drainMinutes` from 0 to 1440. Sent again while paused, it keeps the start of the pause and sets a new drain time from now |
| `POST /api/admin/runs/_resume` | Resume unattended runs |

All four answer `403` to anyone but an administrator.

The list holds the runs of the run service: scheduled runs, and the answers of stored chats while
`platform.runs.chatJobs` is on (the default). It does not hold chat answers while `chatJobs` is
off, legacy workflow and agent executions (they are on the **Workflows → Executions** page,
`GET /api/admin/workflows/executions`), or runs from before the upgrade that introduced it. The rows
come in the order of their run ids; a page looks at no more than 2000 runs, so with a filter a
page can be empty and still have a `nextCursor`: follow it until it is `null`. The cursor goes on
after the last run id a page looked at, so a run removed or added while you page neither skips a
row nor repeats one; a run added while you page is listed only when its id comes after that point.

## Upgrading

Every breaking change of a release that touches runs links here. The procedure is the same each
time: pause, drain, upgrade, resume.

1. **Pause.** On **Admin → Runs**, set the drain time to one long enough for the runs you see
   running and choose **Pause unattended runs…** (API: `POST /api/admin/runs/_pause-unattended`
   with `{ "drainMinutes": 15 }`). New scheduled runs wait from now on; chat answers are not
   paused. While paused, a legacy workflow's webhook answers `503` and its payload is not kept:
   stop or redirect senders that do not retry on `503` first (see
   [Pause, drain and resume](#pause-drain-and-resume)).
2. **Drain.** Filter the list by kind **Scheduled task** and state **Running**, and choose
   **Refresh** until no scheduled run runs, or until the drain time ended. Go through every page
   (**Next page**) before you conclude that nothing runs: a page looks at no more than 2000 runs,
   so it can be empty and still have a next one. (API:
   `GET /api/admin/runs?state=running&kind=scheduled`, following `nextCursor` until it is
   `null`.) Filter by kind **Chat answer** to see the answers that are being written.
3. **Upgrade.** Stop the server (a normal stop, `SIGTERM`, not `kill -9`), upgrade it, and start
   it again on the same contents directory within `platform.runs.resumeMaxAgeMinutes` (30
   minutes). A chat answer that was being written is put back at the stop and continues after the
   start, with the "Continued at …" line; one the new version cannot read ends and says so. The
   server starts paused, and the card says so.
4. **Resume.** Choose **Resume unattended runs…** (API: `POST /api/admin/runs/_resume`). Queued
   and put-back scheduled runs start.

The first upgrade to this release comes from a version that ran answers in memory: an answer that
is being written when that version stops ends as interrupted. Upgrade when few people chat, or ask
them to wait for their answers. To keep answers as they ran before, set `"chatJobs": false` before
the first start of the new version (see [Switches](#switches-and-supported-combinations)).

## Troubleshooting

| You see | Why | What to do |
| ------- | --- | ---------- |
| An answer ends with "The server stopped while this answer was being written, and it could not be continued." | `platform.runs.chatJobs` or `chatOnRunService` is `false`, the chat is temporary or a guest's, the message was one that is not continued ([the table above](#what-continues-after-a-restart)), or the run ledger is off | Remove `"chatJobs": false` and `"chatOnRunService": false` from `platform.runs` where answers should continue, and restart ([Switches](#switches-and-supported-combinations)) |
| An answer ends with "The server stopped while this answer was being written and was not back in time for the answer to continue." | The server was down longer than `resumeMaxAgeMinutes` | Ask again; raise `resumeMaxAgeMinutes` in `platform.json` if outages last longer |
| An answer ends with "It was recorded by an earlier version that cannot continue it." | It was being written when an older version stopped | Ask again |
| The server log says at start that chat answers are "not resumable" | `chatJobs` is on and the run ledger does not record (no storage provider) | Check the storage provider ([Storage requirements](#storage-requirements)); until then answers end as interrupted at a restart |
| The server log says chat turns run "on the v5.7.2 path" | `chatOnRunService` is `false` | Remove it when the reason for the kill switch is gone |
| Something is wrong with answers since the upgrade and you want the earlier behaviour | | Set `"runs": { "chatJobs": false }` and restart ([Rolling back](#switches-and-supported-combinations)) |
| A card **Needs attention** after a restart or a crash | An action was running when the server stopped | Check the target system; then **Leave as is**, or **Run again…** (in a workflow run: **Continue the run…**) |
| "Run again" answers that nothing can be run again | The choice was made already (in another tab), a message was written instead, or a file the answer used was deleted | Reload the chat; ask again in a new message if needed |
| The new answer of "Run again" ends at once, and the card offers the choice again | The app no longer offers the action's tool (an administrator changed the app or its integration) | Restore the tool in the app, or **Leave as is** and do the action by hand |
| An answer ends with "Another server process continued the answer because this one stopped responding" | That process showed no sign of life for `takeoverMs`; another one continued the run | Nothing: the answer of the process that continued is the one the chat keeps. If it happens without a reason, look for long pauses of the server process (memory, CPU limits) |
| A scheduled run ended as failed with `RESUME_EXPIRED` | The server was down, or unattended runs were paused, longer than `resumeMaxAgeMinutes` | Start the task again, or raise the limit |
| Scheduled runs stay queued and nothing starts | Unattended runs are paused (the server log says so at its start, and **Admin → Runs** shows the card as paused) | **Resume unattended runs…** on **Admin → Runs**, or `POST /api/admin/runs/_resume` |
| A workflow webhook answers `503 UNATTENDED_RUNS_PAUSED` | Unattended runs are paused | Resume them; the sender sends the webhook again |
