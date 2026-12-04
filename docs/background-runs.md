---
description: "What happens to an answer or a scheduled run when the server stops while it works, what a person does when an action may have run, and how an administrator stops runs and pauses them before an upgrade."
audience: admin
type: how-to
adminPage: /admin/runs
---

# Background Runs

An answer in a chat and a scheduled run can outlive the server process that started them. This page
says what continues after a restart, what stops, and what a person sees and does when the server
stopped in the middle of an action that may have changed something.

The internals (the journal, the dispositions, the status table) are in
[Run Ledger, Resume after a restart](run-ledger.md#resume-after-a-restart).

## What continues after a restart

| Work | After the server stopped while it ran |
| ---- | ------------------------------------- |
| A scheduled run | continues where it was ([Scheduled Tasks](scheduled-tasks.md)) |
| An answer in a chat, with `platform.runs.chatJobs` on | continues where it was; the chat shows one answer with a "Continued at …" marker |
| An answer in a chat, with `platform.runs.chatJobs` off, and always in a temporary chat, a guest's chat, or with pictures, sound or an item of an add-in | ends as interrupted: the server stopped while this answer was being written |
| A legacy workflow | does not continue as a run; a workflow that waits for a person still waits |

A run continues only when the run ledger recorded it (`platform.runLog.enabled`, on by default),
when it stopped less than `platform.runs.resumeMaxAgeMinutes` ago (default 30) and when it was not
picked up more than `platform.runs.maxAttempts` times (default 2). Otherwise it ends with the
reason. The keys are set in `platform.json → runs` and listed in
[Usage Limits](usage-limits.md#all-run-limits).

## A server process that stops responding

With several processes on one host (`WORKERS` greater than 1) a scheduled run, or an answer in a
chat with `platform.runs.chatJobs` on (see the table above), is also continued when the process that
runs it **stops responding without ending**: it was stopped by the system, swapped out, or blocked
in a long computation. With `chatJobs` off (the default) an answer stays with its process: it goes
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

The choice is made once. "Run again" records that a new answer started with the action in it; what
the action then did is in that answer. When the new answer cannot run the action at all (the app
no longer offers its tool, or a file the answer used was deleted), nothing runs and the card offers
the choice again.

You can also write a message instead of choosing. Nothing is repeated then either: the model is
told that the action was called and that whether it took effect is not known, so it does not
simply try again, and the card says that a message was written instead and no longer offers
**Run again…** (the answer has gone on since).

### Who may choose

Only the person the run belongs to: the owner of the chat, or for a scheduled run the owner of the
task. Only they see the card. An administrator can read the same fields through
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

**Observability → Runs** (`/admin/runs`) lists every run of the run service: whom it runs as, the
chat or scheduled task it belongs to, its kind, its state, when it started, how long it took or runs
so far, and its last sign of life. It shows only what describes a run, never what was written. The
list comes in pages; the rows of a page are sorted newest first, but the pages themselves are not in
time order, so the newest run can be on a later page. To find a run, filter by kind, state, the ID
of a user, or only the runs that need attention, and go through every page with **Next page**. The
filters are kept in the address, so a filtered list can be bookmarked or sent to a colleague. The
**Runs** link of a task under **Admin → Scheduled Tasks** opens the page filtered to the task's
owner: it lists the runs of all scheduled tasks of that owner, as the page has no filter for one
task. Skipped and missed runs of a task (a slot that did not start) are not runs of the run service
and are not listed. The list does not refresh by itself: **Refresh** loads it again.

**Show details** opens a panel with what the server knows about the run, in plain words:

| Field | What it says |
| ----- | ------------ |
| **Runs as** | The user whose rights the run uses |
| **Model** | The model the run uses |
| **Picked up by** | The server process that runs it ("Server process 0, process ID 4711", with the ID of the server start it belongs to, a random identifier and not a time), or that it waits to start |
| **Reserved until** | Until when the run is reserved for that process. A process that is alive renews it; if it stops renewing, another process takes the run over after this time |
| **Times started** | How often a server process picked the run up; more than once means it was continued after a restart or taken over |

**Stop run…** (on a row or in the panel) asks first, with whom the run runs as, and then stops it as
described under [Stop](#stop). A run that has ended offers no stop.

The **Unattended runs** card at the top shows whether unattended runs are paused, since when, and
how much of the drain time is left. **Pause unattended runs…** takes the drain time in minutes
(default 15, 0 to 1440) and asks first; **Resume unattended runs…** asks too. The card shows the
stored state, so it says the same after a reload, after a restart, and when another administrator
paused. While the pause is on, a scheduled run that waits to start shows as **Paused**.

Workflow runs of the legacy engine are not on this page: the link **Workflow executions (legacy)**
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

### Upgrading

1. On **Admin → Runs**, set the drain time to one long enough for the runs you see running and
   choose **Pause unattended runs…** (API: `POST /api/admin/runs/_pause-unattended` with
   `{ "drainMinutes": 15 }`).
2. Filter the list by kind **Scheduled task** and state **Running**, and choose **Refresh** until no
   scheduled run runs, or until the drain time ended. Go through every page (**Next page**) before
   you conclude that nothing runs: a page looks at no more than 2000 runs, so it can be empty and
   still have a next one. (API: `GET /api/admin/runs?state=running&kind=scheduled`, following
   `nextCursor` until it is `null`.)
3. Upgrade and restart the server. It starts paused, and the card says so.
4. Choose **Resume unattended runs…** (API: `POST /api/admin/runs/_resume`).

### API

| Route | What |
| ----- | ---- |
| `GET /api/admin/runs` | Every run of the run service: state, the server process that runs it, when it picked it up, until when it is reserved for that process, how often it was started, whom it runs as, the model and its last sign of life; no message text. `{ items, nextCursor, unattendedPause }`; filters `kind`, `user`, `state`, `needsAttention`, `from`, `to`; `limit` (at most 200) and `cursor` |
| `POST /api/admin/runs/{runId}/_cancel` | Stop a run and the runs it started; `409 RUN_NOT_ACTIVE` when all of them have ended |
| `POST /api/admin/runs/_pause-unattended` `{ drainMinutes }` | Pause unattended runs; `drainMinutes` from 0 to 1440. Sent again while paused, it keeps the start of the pause and sets a new drain time from now |
| `POST /api/admin/runs/_resume` | Resume unattended runs |

All four answer `403` to anyone but an administrator.

The list holds the runs of the run service: scheduled runs, and the answers of stored chats when
`platform.runs.chatJobs` is on. It does not hold chat answers while `chatJobs` is off (the
default), legacy workflow and agent executions (they are on the **Workflows → Executions** page,
`GET /api/admin/workflows/executions`), or runs from before the upgrade that introduced it. The rows
come in the order of their run ids; a page looks at no more than 2000 runs, so with a filter a
page can be empty and still have a `nextCursor`: follow it until it is `null`. The cursor goes on
after the last run id a page looked at, so a run removed or added while you page neither skips a
row nor repeats one; a run added while you page is listed only when its id comes after that point.

## Troubleshooting

| You see | Why | What to do |
| ------- | --- | ---------- |
| An answer ends with "The server stopped while this answer was being written, and it could not be continued." | `platform.runs.chatJobs` is off, the chat is temporary or a guest's, or the run ledger is off | Turn the switch on where answers should continue ([Chat Persistence](chat-persistence.md)) |
| A card **Needs attention** after a restart or a crash | An action was running when the server stopped | Check the target system; then **Leave as is** or **Run again…** |
| "Run again" answers that nothing can be run again | The choice was made already (in another tab), a message was written instead, or a file the answer used was deleted | Reload the chat; ask again in a new message if needed |
| The new answer of "Run again" ends at once, and the card offers the choice again | The app no longer offers the action's tool (an administrator changed the app or its integration) | Restore the tool in the app, or **Leave as is** and do the action by hand |
| An answer ends with "Another server process continued the answer because this one stopped responding" | That process showed no sign of life for `takeoverMs`; another one continued the run | Nothing: the answer of the process that continued is the one the chat keeps. If it happens without a reason, look for long pauses of the server process (memory, CPU limits) |
| A scheduled run ended as failed with `RESUME_EXPIRED` | The server was down, or unattended runs were paused, longer than `resumeMaxAgeMinutes` | Start the task again, or raise the limit |
| Scheduled runs stay queued and nothing starts | Unattended runs are paused (the server log says so at its start, and **Admin → Runs** shows the card as paused) | **Resume unattended runs…** on **Admin → Runs**, or `POST /api/admin/runs/_resume` |
| A workflow webhook answers `503 UNATTENDED_RUNS_PAUSED` | Unattended runs are paused | Resume them; the sender sends the webhook again |
