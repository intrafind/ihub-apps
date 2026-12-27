---
description: "Read the usage reports: requests, tokens and users per app and model, and how to export them."
audience: admin
type: reference
adminPage: /admin/usage
---

# Usage Reporting

**Observability → Usage Reports** (`/admin/usage`) shows how the models are used: requests, tokens,
errors and latency of every model call, per user, group, app, model, provider and surface. It is
the analytics side of usage; enforcing budgets is [Usage Limits](usage-limits.md).

Reports show tokens and requests only. There are no prices, costs or budgets in money.

## What is counted

Every model call writes one **call record** when it ends, whether it succeeded, failed, was stopped
or was refused by a usage limit. The record is written by `LLMClient`, the one place every model
call passes through, so every surface is counted the same way:

| Surface | What it covers |
| --- | --- |
| Chat | Chat turns, including every round of a tool loop and sub-agents |
| Agent | Runs of the removed [Agent Factory](agent-factory-removed.md); only records written before its removal |
| Workflow | Workflow nodes (prompt, planner, verifier, …) |
| Scheduled task | Runs of a scheduled task |
| API | The OpenAI-compatible Inference API |
| Magic prompt | The magic prompt button |
| Guardrails | The model checks of [content guardrails](guardrails.md#let-a-model-look-for-prompt-injection); never counted against a usage limit |
| Redaction | The AI search of [Redact a document](redaction.md); counted against the person's usage limit |
| System | Everything else: chat titles, translations in the admin, OCR, model tests |

A record holds metadata only:

| Field | Meaning |
| --- | --- |
| time | When the call ended |
| surface | See above |
| user | Depends on the tracking mode (below); empty for system work |
| groups | The user's groups at the time of the call, without the built-in `authenticated` and `anonymous` |
| app, model, provider | Which app, model and provider adapter |
| conversation | Chat id, workflow execution or run id (fingerprinted in anonymous mode) |
| request id | The `req-…` id of the call, also in the server log |
| input, output tokens | Input includes cached tokens; output includes reasoning tokens |
| cached, cache write, reasoning, web searches | Only when the provider reports them |
| token source | `provider` (reported) or `estimate` (computed locally, e.g. for a failed call) |
| outcome | `ok`, `error`, `aborted` (stopped), `quota` (refused by a usage limit), `rate_limited`, `blocked` (refused by a [content guardrail](guardrails.md)) |
| guardrails | Content guardrails of the call: how many were checked, how many found something, and the strongest action (`pass`, `observe`, `warn`, `block`); only when one applied |
| error code | A normalized code such as `TIMEOUT` or `CONTEXT_WINDOW_EXCEEDED`, never a message |
| latency, time to first token | Milliseconds, from the start of the call |
| tool calls | Tool calls the model asked for in this call |
| origin | Where the work came from, see below; empty where it does not apply |
| scheduled task | The id of the scheduled task the call was made for (fingerprinted in anonymous mode) |
| agent | The agent the call was made for (a fingerprint unless the tracking mode is `identified`) |
| backup model | Whether a backup model answered in place of the chosen one |
| started by | For a run of a scheduled task: `schedule` (its schedule), `manual` (**Run now**) or `catch-up` (a run that was missed while the server was down) |

A record never holds prompt or response text. Feedback ratings are recorded the same way, with the
rating instead of tokens.

Two more records are about [agents](agents.md#see-what-the-agents-did-and-what-they-used). They name
the agent, never a person, a run or a task:

| Record | Written | Holds |
| --- | --- | --- |
| `agent_run` | When a run of an agent ends | How it ended: `done`, `nothing` (nothing was to do), `person` (it needs a person), `failed`, `stopped` or `continued`. For a failed run also the kind of cause |
| `agent_rejection` | When a person refuses an approval an agent asked for | Only the agent |

Groups are recorded when the call is made. Reports do not follow later group changes: moving a user
to another group changes the reports from then on.

### Where a call came from

The **origin** of a call says what the work was started by, next to the surface it ran on:

| Origin | What it covers |
| --- | --- |
| Interactive | A person's request: a chat turn (every round of its tool loop), an app turn of the Inference API (`model: "app:<id>"`), an app that an MCP client or an A2A agent calls for its user |
| Scheduled task | Every call of a run of a scheduled task: the answer and the notes the run writes afterwards |

A workflow carries the origin of the turn that started it: the node calls of a workflow that a chat
turn runs are Interactive, and those of a workflow that a scheduled task's run starts are under
Scheduled task, with that task and what started the run. Only a workflow started on its own (from
the workflow pages or the workflow API, outside a chat turn or a scheduled run) carries no origin.
Other calls that are not part of such a run carry none either: the magic prompt, a plain model call
of the Inference API (`model: "<model id>"`), system work. Records written before the origin
existed have none; they are counted and exported as before.

### Tracking mode

**Tracking mode** at the top of the page (`features.usageTrackingMode` in `platform.json`) decides
who a record names. It applies to records written from then on.

| Mode | User | Conversation | Scheduled task, agent |
| --- | --- | --- | --- |
| `pseudonymous` (default) | The conversation (each conversation counts as a user) | As is | `task_…` / `agt_…` fingerprint |
| `anonymous` | `usr_…` fingerprint of the user id — one person is one user | `conv_…` fingerprint | `task_…` / `agt_…` fingerprint |
| `identified` | The user id | As is | As is |

A scheduled task's admin page names its owner, so a plain task id would name the person behind its
runs. That is why only `identified` mode keeps task and agent ids as they are. A fingerprint still
groups the runs of one task in the reports, without naming the task. Fingerprints are one-way SHA-256 hashes with a server-side pepper
(`contents/.usage-pepper`); a task or agent fingerprint has its own prefix, so it is never read as a
user.

A provided agent (**Admin → Agents**) runs as the person who uses it, so its calls count as that
person's, like their own chats.
An agent that runs its scheduled tasks as
[its own identity](agents.md#let-a-provided-agent-run-as-its-own-identity) is listed under its
own name, with the id `agent:` followed by the agent's id.

"Active users" and the user breakdown count people in `anonymous` and `identified` mode, and
conversations in `pseudonymous` mode.

`features.usageTracking: false` turns recording off entirely. Usage limits still count: every model
call is captured in one place, which updates the limit counters and, when tracking is on, writes the
call record, so both always agree (see [Usage Limits](usage-limits.md#storage-and-privacy)).

## The page

All tabs except **Limits & quotas** and **Storage** share one time range: **Today**, **24 hours**, **7 days**,
**30 days**, **90 days**, **12 months** or a **Custom** span of days. Days are UTC days. The range,
tab, breakdown dimension, sort and chart metric are part of the URL, so a view can be bookmarked and
shared. **Today** and **24 hours** offer **Auto-refresh** (every 30 seconds).

Today is always live: the reports combine the stored daily rollups with what was recorded today, at
most 30 seconds old. There is no lag and nothing to generate by hand.

![Admin → Usage Reports](assets/screenshots/admin-usage.png)

### Overview

- **KPI cards**: requests, input tokens, cached input (with the cache hit rate), output tokens,
  error rate, p95 latency (with p50) and active users. Each shows the change against the previous
  period of the same length, which ends at the same time of day (so a week that ends part-way
  through today is compared with a week that ends at the same hour); for error rate and latency a
  rise is shown in red.
- **Usage over time**: tokens (uncached input, cached input and output, stacked) or requests (with
  errors), per hour for Today and 24 hours and per day otherwise.
- **Top models** and **Top apps** by tokens.

### Breakdown

One table per **User**, **Group**, **App**, **Model**, **Provider**, **Surface** or **Agent** with requests,
input, cached, output and total tokens, error rate, p95 latency and when the row was last used.
Click a column to sort; expand a row for its per-model figures (not on the Model table).

- **Agent** names provided and shared agents. Private and deleted agents share one row without a name.
- **Table CSV** downloads the table, per-model rows included.
- **Raw events CSV** downloads every record of the range
  (`GET /api/admin/usage/export?range=…&format=csv`, or `format=json`). The CSV has one column
  per field; the last seven are `origin`, `agentId`, `taskId`, `trigger`, `backupModel`, `runEnd` and
  `failureCategory`. A field a record does not have is an empty cell, so records written before these
  columns existed export as they are. The JSON holds each record as it is stored (`orig`, `agt`,
  `task`, `trg`, `bk`, `end`, `why`).

### Reliability

Error rate over time, errors by code (with the providers they came from), requests and errors per
provider, and latency p50/p95 and average time to first token per model. Latency is the whole call
from the request to the last token; calls refused by a usage limit are left out of it.

### Safety

What the content guardrails did in the range: events, blocked, warned, recorded only (what a
guardrail in observe mode would have acted on), sent anyway, errors and timeouts, and people, each
against the previous period. Below are the events over time by action, a table per guardrail (with
CSV), where they fired by app, model, surface and kind, and the event list. Filter the list by
guardrail and action; **Open request** shows the model call in **Requests**. No event holds the
matched text. See [Content Guardrails](guardrails.md).

### Requests

The request log: individual model calls of the range, newest first, filtered by user, app, model,
surface, outcome, origin and agent id (of a provided or shared agent). The table shows each call's origin. Click a call for its details —
origin, scheduled task and what started its run, tokens, cache, latency, tool calls, error code,
conversation and request id. A shield next to the outcome marks a call on which a guardrail found
something; its details link to the guardrail events. Filter by request id to find one call. There is no prompt or response text to show; for debugging a
conversation use the interaction log (see [PII data handling](pii-data-handling.md)).

The request log reaches back as far as the event files (`usageTracking.eventRetentionDays`,
90 days by default).

### Limits & quotas

Who is near a budget and who was refused: see [Usage Limits](usage-limits.md#what-administrators-see). The budgets themselves are set under **Admin → Platform → Limits & retention**.

### Storage

How much space the files uploaded to chats take, now. The figures are the ones the file storage
limits count: each file with its extracted text and, where kept, its original.

- **Total stored**, with a bar against the server limit when one is set, **Files**, **Users with
  files** and **Average per user**.
- **Storage by user**: everyone with files, largest first, with their files, their share of the
  total and a bar against their own limit. Search by name, email or group.
- Below the list: the files of guests, and files no current user is linked to (deleted users,
  scheduled tasks).

The admin start page shows the same total and the three largest users in its **Uploaded files**
card. The API is `GET /api/admin/usage/storage` (`search`, `limit`, `cursor`).

## Storage and retention

| Data | Location | Kept | Setting |
| --- | --- | --- | --- |
| Call records | `contents/data/usage-events/YYYY-MM-DD.jsonl`, one file per UTC day | 90 days | `usageTracking.eventRetentionDays` |
| Daily rollups | `contents/data/usage-daily/YYYY-MM-DD.json` | 365 days | `usageTracking.dailyRetentionDays` |
| Monthly rollups | `contents/data/usage-monthly/YYYY-MM.json` | forever | `usageTracking.monthlyRetentionDays` |

`-1` keeps data forever. Retention deletes whole files; nothing is rewritten, so several workers or
servers can append to the same directory safely.

Every worker appends its records to the file of the record's day (buffered for up to 10 seconds).
Once an hour, one process rolls the days up: today, yesterday, and any day whose event file changed
after its rollup was written. A rollup holds totals, 24 hourly buckets, the per-dimension figures
with per-model sub-rows, outcomes, error codes, a latency histogram (for p50/p95) and feedback
ratings. When daily rollups have expired, a range still includes a month from its monthly rollup,
but only when the whole month lies in the range: a monthly rollup cannot be split into days, so an
expired month only partly in the range is left out.

A rollup written by an older version stays readable. Days whose call records still exist are rolled up
once more after the upgrade, so their figures per agent appear too.

`POST /api/admin/usage/_rollup` rolls up immediately (`?all=1` rebuilds every day that still has
events).

### Upgrading

The first start on this version deletes the old usage data once (migration V225):
`contents/data/usage.json`, `usage-events.jsonl`, `usage-daily/` and `usage-monthly/`. It counted
chat only, counted every exchange twice and keyed users on browser sessions, so it could not be
merged with the new records. The usage-limit counters (`quota-usage.json`) are not touched.

## API

All endpoints require an admin. Range parameters everywhere: `range` = `today`, `24h`, `7d`, `30d`,
`90d`, `12m` or `custom` with `from` and `to` (`YYYY-MM-DD`, inclusive).

| Endpoint | Returns |
| --- | --- |
| `GET /api/admin/usage/summary` | KPIs for the range and the previous period, the series, top models and apps |
| `GET /api/admin/usage/breakdown?dimension=user\|group\|app\|model\|provider\|surface\|agent&sort=&order=` | Rows with per-model sub-rows |
| `GET /api/admin/usage/reliability` | Error rate series, errors by code and provider, latency per model |
| `GET /api/admin/usage/calls?user=&app=&model=&surface=&outcome=&origin=&agent=&requestId=&limit=&cursor=` | One page of call records, newest first, and `nextCursor`; `origin` is `interactive`, `sub-agent`, `scheduled`, `trigger` or `follow-up` |
| `GET /api/admin/usage/guardrails` | What the content guardrails did: totals and the previous period, series by action, per guardrail, by app, model, surface, stage, kind and source |
| `GET /api/admin/usage/guardrail-events?guardrail=&type=&action=&stage=&app=&model=&user=&requestId=&limit=&cursor=` | One page of guardrail events, newest first, and `nextCursor`; never the matched text |
| `GET /api/admin/usage/export?format=csv\|json` | Every record of the range |
| `GET /api/admin/usage/feedback/summary` | Feedback ratings in total and per user, app and model |
| `GET /api/admin/usage/feedback?limit=&cursor=` | Stored feedback entries with comments, newest first |
| `GET/PUT /api/admin/usage/meta` | The tracking mode |
| `POST /api/admin/usage/_rollup` | Rolls up now |

`GET /api/admin/usage` and its all-time counters (`usage.json`) no longer exist.
