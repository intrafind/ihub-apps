---
description: "Cap how many tokens a user may spend per model and period, how long an answer may take and how many scheduled runs execute at once, and see who is close to a limit."
audience: admin
type: how-to
adminPage: /admin/usage
---

# Usage Limits

Usage limits cap how many tokens one user may use, per model and across all models, in daily, weekly and monthly windows. Users see their budgets and when each one resets; administrators see everyone's usage against their limits. [Run limits](#run-limits) cap how long one answer may take and how many scheduled runs execute at once.

A typical use: offer a new preview model to everyone, with a small budget, without opening the full cost of the model to all users.

## The levels

Limits are set at four levels. Each level can only **lower** the limit of the level above it.

| Level | Where | What it sets |
| --- | --- | --- |
| Model | Admin → Models → *model* → **Usage limits (per user)** (`usageLimits` in the model's JSON) | The most one user may use of this model. The global ceiling. |
| Platform | Admin → Platform → **Limits & retention** → *Usage* (`platform.json` → `usageLimits.allModels`) | The most one user may use across all models together. |
| Group | Admin → Groups → *group* → **Usage limits** (`usageLimits` in `groups.json`) | Lower limits for the members, per model, across all models, and for file storage. The section shows only the limits that are set; **Add a limit** adds one (all models together, file storage, one model, or all other models) and **Remove** takes it away. |
| User | Admin → Users → *user* → **Personal usage limits** (`usageLimits` in `users.json`) | Lower limits for one person. |

Who may use a model at all is still decided by the group's `permissions.models`. Limits only apply to models a user can already use.

An agent that runs as [its own identity](agents.md#let-a-provided-agent-run-as-its-own-identity) is counted like a user of its own. Its limits take the place of the user level: the agent's **Usage limits of its identity** under **Admin → Agents**, or the default `agents.identityUsageLimits` in the [platform configuration](platform.md#agents). Nothing is counted against the administrator who set it up.

### How the effective limit is worked out

For every model a user may use and every window:

1. Each of the user's groups gives its own entry. If it has none, it uses its parents' entry (`inherits`). A group with no entry anywhere is **neutral**: it does not limit anything, and it does not lift other groups' limits.
2. Across the groups that do have an entry, the **most generous** one counts. A group with `-1` lifts the limits of the user's other groups. The model's own limit still applies.
3. The effective limit is the lowest of the model limit, that group value, and the user's personal limit.

In a group, an entry for a specific model id beats the `*` entry, which applies to every other model.

Values: a number ≥ 0 is a limit in tokens, and `0` blocks. An empty field (or a missing key) sets no limit at this level. `-1` means unlimited, which is only useful in a group, to lift other groups' limits.

Tokens are counted as prompt plus completion tokens, as reported by the provider. When a provider reports none, they are estimated from the text (about four characters per token).

### Configuration shape

```json
// contents/models/gpt-preview.json
{ "id": "gpt-preview", "usageLimits": { "day": 50000, "month": 500000 } }

// contents/config/groups.json → groups.interns
{
  "usageLimits": {
    "allModels": { "week": 200000 },
    "models": { "gpt-preview": { "day": 10000 }, "*": { "month": 1000000 } },
    "fileStorageBytes": 104857600
  }
}

// contents/config/users.json → users.<id>  (same shape as a group)
{ "usageLimits": { "models": { "gpt-preview": { "day": 2000 } } } }

// contents/config/platform.json
{
  "usageLimits": {
    "allModels": {},
    "resets": {
      "timezone": "Europe/Berlin",
      "dailyAt": "00:00",
      "weeklyOn": "monday",
      "weeklyAt": "00:00",
      "monthlyAt": "00:00"
    }
  }
}
```

## Reset schedule

Every budget resets on a fixed calendar boundary that is the same for everyone. These are not rolling windows.

- **Daily** budgets reset every day at `dailyAt`.
- **Weekly** budgets reset on `weeklyOn` at `weeklyAt`.
- **Monthly** budgets reset on the **1st of the month** at `monthlyAt`.

Times are wall-clock times in `timezone`, an IANA name. When it is empty, the server's time zone is used. A reset at 00:00 stays at 00:00 across daylight-saving changes. Change the schedule under **Admin → Platform → Limits & retention → Usage**, which also shows the next reset times. A new schedule applies at once: the current day, week and month start over, so usage already counted in them starts again from zero.

## Enforcement

Every model call goes through one place, the LLM client. That covers chat, agent steps, workflows, scheduled tasks, magic prompt and the Inference API. Before each call, the caller's budgets for that model and across all models are checked.

- If a budget is used up, the call is refused with code `QUOTA_EXCEEDED`.
  - The chat shows a localized message naming the model, the budget and when it resets.
  - The Inference API answers `429` with `details` holding `{ scope, modelId, window, limit, used, resetAt }`.
- What a call used is counted when the call ends — for every call that names its user, including agent steps and workflow nodes, which show in the reports and are counted the same way — and also when it fails or is stopped after the answer started (by estimate when the provider had not yet reported usage).
- Calls that are already running when a budget runs out still finish, and so do calls that passed the check together, such as parallel agent steps, workflow nodes or API requests. Cluster workers share their counts within a few seconds. A budget can therefore be exceeded by the calls in flight at that moment.
- If the limit check itself fails (for example, an unreadable groups or users configuration), the call is refused rather than let through, with the message "Usage limits could not be checked".
- A multi-step agent run stops at the next model call once the budget is used up.

Calls without a user, such as system work, are neither checked nor counted. A file storage limit of `0` on a group or user turns uploads off for those users. Guests are counted per guest cookie and get the limits of the anonymous groups.

### File storage

`fileStorageBytes` on a group or user lowers the per-user upload limit `uploads.quotas.maxUserBytes` (see [Chat and Task Files](chat-files.md)). Uploads beyond it fail with `QUOTA_USER_BYTES`, as before.

## What users see

- **My usage** (top of the user menu): tokens used today and this month, and the budget closest to its limit with what is left and when it resets. Users see a refusal coming before a call fails with `QUOTA_EXCEEDED`.
- **Usage page** (user menu → **Usage**, `/settings/usage`):
  - Every budget that applies to them, with what they have used, the percentage, when it resets, and where the limit comes from (the model, a group, or a personal limit).
  - This month's usage of models without a limit.
  - Their file storage.
  - **Kept for**: how long their chats, temporary chats and original files are kept, and how many chats are kept at most. These are the values of their groups, or the installation's values.
- **Chat history** (`/chats`): a kept chat within 14 days of its deletion shows **Deleted on** and the date. The date turns to a warning colour in the last 3 days.
- **Chat:**
  - The same date above the input of a kept chat, with the hint that a new message keeps it. A new message moves the date.
  - The notice of a temporary chat names the hours of the person's own groups.
  - A notice above the input once the selected model's budget is 80 % used.
  - A red notice once it is used up.
- **Model picker:** each limited model shows how much of its budget is used, or that its limit is reached and when it resets.

Every budget is drawn as a bar that is green, turns amber from 70 % and red from 90 % of its limit, with a countdown to its next reset that stays current while the page is open.

## What administrators see

**Usage Reports → Limits & quotas** (`/admin/usage?tab=limits`) starts with **Near a limit**: every user above 80 % of a budget, one row per budget with its bar and reset countdown, the soonest reset first — who will be refused next, and when that ends. Below it are three views (the limits themselves are set under **Admin → Platform → Limits & retention**, see [Limits and Retention](limits-and-retention.md)):

- **Users:**
  - Everyone known to iHub (users in `users.json` and everyone who has used a model), sorted by who is closest to a limit.
  - Search by name, e-mail or group, and filter by users with limits, users near or at a limit, or a single model.
  - **Details** shows every budget with its source, links to the personal limits, and can reset the current counts.
- **Models:** each model's per-user limit, tokens used per window, users this month, and how many are near or at the limit.
- **Groups:** each group's limits, the members seen, and their tokens this month.

The user editor also shows the user's current usage, with a **Reset usage** button.

**Admin → Platform → Limits & retention → Runs** sets the time limit of an answer, its tool rounds, and how many scheduled runs execute at once and for how long. Each field shows its default. See [Run limits](#run-limits).

## API

| Endpoint | Who | Purpose |
| --- | --- | --- |
| `GET /api/usage/me` | signed-in user or guest | own budgets, usage per model and app, file storage, next resets, and `retention`: how long their chats and original files are kept (`history`, `keptChatsDays`, `maxChats`, `temporaryChatsHours`, `originalFilesDays`; 0 is forever or no limit) |
| `GET/PATCH /api/admin/limits` | admin | every installation-wide limit and retention period; see [Limits and Retention](limits-and-retention.md#api) |
| `GET/PUT /api/admin/usage/limits/settings` | admin | platform budget and reset schedule |
| `GET /api/admin/usage/limits/users` | admin | users with their budgets (`search`, `status`, `modelId`, `limit`, `cursor`; answers `{ items, nextCursor, total }`) |
| `GET /api/admin/usage/limits/users/:userKey` | admin | one user in detail |
| `POST /api/admin/usage/limits/users/:userKey/_reset` | admin | reset current counts (`{ modelId?, window? }`) |
| `GET /api/admin/usage/limits/models` | admin | per-model overview |
| `GET /api/admin/usage/limits/groups` | admin | per-group overview |
| `GET /api/admin/usage/limits/near` | admin | users at or above `threshold` (default `0.8`) of a budget, soonest reset first (`threshold`, `limit`) |
| `GET/PATCH /api/admin/run-limits` | admin | the [run limits](#run-limits) this version enforces: default, range, saved value (what `platform.json` holds) and effective value (what the next run uses, `IHUB_PLATFORM__RUNS__*` overrides included); PATCH takes a JSON Merge Patch `{ interactive: { … }, unattended: { … }, autonomous: { … } }`: a key left out is unchanged, `null` restores a default. Both answer the revision of `platform.json` as `ETag`; a PATCH with an optional `If-Match` that no longer names it is refused with `412` `PRECONDITION_FAILED` and saves nothing |

## Run limits

Run limits say how long one answer may take and how many runs execute at once. They are kept in one block, `platform.json → runs`, and every run reads them when it starts, so a change applies to the next run without a restart. The time limits and the number of scheduled runs at once are edited under **Admin → Platform → Limits & retention → Runs** (`/admin/limits`); the others are set in `platform.json`.

### The time limit of an answer

An answer a person waits for (a chat, or an app called through the [OpenAI-compatible API](openai-compatible-api.md)) ends after `runs.interactive.maxWallClockMinutes`, **60 minutes** by default, whether the chat is stored or not. It is stopped the way **Stop answer** stops it:

- what it wrote so far is kept, as a stopped answer;
- the chat says why: it stopped at the time limit for an answer, with the number of minutes;
- **Continue** under the latest such answer sends a new message (“Continue”) that picks it up; it is a normal message and gets a time limit of its own.

An app called through the API gets what it wrote as an answer cut short (`finish_reason: "length"` on `/chat/completions`, `status: "incomplete"` on `/responses`), marked `ihub_stop_reason: "time_limit"`; see [Models and apps](openai-compatible-api.md#models-and-apps-the-model-field).

A scheduled run ends after the task's `maxRunMinutes` or `runs.unattended.maxWallClockMinutes`, whichever is lower (30 minutes by default); it ends as a failed run, as before.

`runs.interactive.maxToolRounds` (50) is how many tool rounds one answer may take; the last one is a final answer without tools.

### The limits of an agent that works until done

A chat with an agent that has a goal works until the goal is met, so it gets larger limits of its own: `runs.autonomous.maxWallClockMinutes` (**240 minutes**), `runs.autonomous.maxToolRounds` (1000) and `runs.autonomous.maxTokensPerRun` (500,000 tokens). They replace the limits of an answer for that run only. When the run reaches one of them, it stops, keeps what it has done, and the chat needs you: it says which limit it reached (`budget_time`, `budget_rounds` or `budget_tokens` in the run's goal result). The ceilings are 1,440 minutes, 5,000 tool rounds and 10,000,000 tokens.

While `runs.autonomous.maxContinuations` (1, at most 10) allows it, such a run does not need you yet: the chat goes on by itself in a new run, with the same goal, its checks and these limits, and starts from a note of the goal and what is still open. The new run waits until the run before has stored its answer, runs as the chat's owner in the scheduled-run pool, and counts against `runs.maxWakesPerChatPerHour`. With chat turns not running as jobs on the run service (`runs.chatJobs`, `runs.chatOnRunService`), no new run starts. Only when the count is used up does the chat need you; send the goal again to go on.

The token limit counts the agent's own model calls. A wait for your approval does not start the limits again: the run goes on with what it has not used yet. The goal checks are not counted, because they run on their own model call after each answer. If the server restarts during a run, the run that is picked up again starts its time and token limits from zero.

### Scheduled runs at the same time

`runs.unattended.maxConcurrent` (4) scheduled runs execute at once across the installation, `runs.unattended.maxConcurrentPerModel` (not set) on one model, and `runs.unattended.maxConcurrentPerUser` (1) per owner; the others wait for a free place and start in whichever server process has one. The places are counted in storage, so the limits hold for all server processes together. A run that waits for an approval holds no place. These were `scheduledTasks.maxConcurrentRuns` and `scheduledTasks.maxConcurrentRunsPerUser` before migration V279, which moved an admin's values one to one.

`runs.maxQueuedPerUser` (not set: no limit) caps the runs one user has waiting for a place and executing together: a new run over it is refused with `429 RUN_QUEUE_FULL` (**Run now** on a scheduled task), and a scheduled slot that comes due over it is recorded as not started. With `runs.chatJobs` on (the default), the turn of a kept chat is such a run too and counts against it: a message over it is refused with `429 RUN_QUEUE_FULL` (see [Chat Persistence → Sending a message](chat-persistence.md#sending-a-message)). `runs.maxWaitingPerUser` (50) caps the runs of one user that wait for an approval; a run that would be one more ends instead of waiting (reason `TOO_MANY_WAITING`).

`runs.principalMaxAgeDays` (30) pauses the scheduled tasks of an owner who signs in through an identity provider and has not been seen for that many days; their next request resumes them. See [Scheduled Tasks](scheduled-tasks.md#owners-who-stay-away).

### Group overrides

A group lowers the run limits of its members with `runLimits` in `groups.json` (**Admin → Groups → *group*** → JSON view). Only the limits marked *yes* under **Group override** below can be set there; a limit of the whole installation cannot. They are worked out like the token limits above:

1. Each of the user's groups gives its own entry, or the most generous entry of its parents (`inherits`). A group with no entry is neutral.
2. Across the groups that have an entry, the most generous one counts. `-1` means the installation's value, which lifts a lower value of another group.
3. The result is never above the installation's value: a group only lowers.

A scheduled run uses the groups its owner had when the task was last saved.

```json
// contents/config/groups.json → groups.interns
{
  "runLimits": {
    "interactive": { "maxWallClockMinutes": 20, "maxToolRounds": 20 },
    "unattended": { "maxConcurrentPerUser": 1 }
  }
}
```

### All run limits

Every key is below `platform.json → runs`. *Scope* says what a limit is counted over: the installation, one user, one run, or one chat. A limit without a default sets nothing until an admin sets one. Limits marked *not enforced yet* are accepted and checked against their range, and are read by a later version; setting them changes nothing today. A value outside its range is brought into it.

<!-- run-limits-table: kept equal to server/validators/runLimitsSchema.js by server/tests/run/limitsDocs.test.js -->

| Key | Default | Range | Scope | Group override | What it limits |
| --- | --- | --- | --- | --- | --- |
| `interactive.maxWallClockMinutes` | `60` | 1–120 | run | yes | Minutes one answer a person waits for may take |
| `interactive.maxToolRounds` | `50` | 1–200 | run | yes | Tool rounds of one answer a person waits for |
| `unattended.maxConcurrent` | `4` | 1–100 | installation | no | Scheduled runs that execute at once |
| `unattended.maxConcurrentPerUser` | `1` | 1–100 | user | yes | Scheduled runs of one owner that execute at once |
| `unattended.maxWallClockMinutes` | `30` | 1–30 | run | yes | Minutes one scheduled run may take, together with the task's `maxRunMinutes` |
| `unattended.maxConcurrentPerModel` | — | 1–100 | installation | no | Scheduled runs on one model that execute at once |
| `autonomous.maxWallClockMinutes` | `240` | 1–1440 | run | yes | Minutes one chat may work on its goal before it stops and shows what is still open |
| `autonomous.maxToolRounds` | `1000` | 1–5000 | run | yes | Tool rounds one chat may use while it works on its goal |
| `autonomous.maxTokensPerRun` | `500000` | 1–10000000 | run | yes | Tokens one chat may use while it works on its goal |
| `autonomous.maxContinuations` | `1` | 0–10 | chat | yes | New runs a chat starts by itself, one after the other, when a run reaches a limit above with its goal open; `0`: none |
| `maxConcurrent` | — | 1–1000 | installation | no | Not enforced yet: runs that execute at once |
| `maxConcurrentPerUser` | — | 1–100 | user | yes | Not enforced yet: runs of one user that execute at once |
| `maxQueuedPerUser` | — | 1–1000 | user | yes | Runs of one user that wait for a free place or execute; over it a new run is refused (`429 RUN_QUEUE_FULL`) |
| `maxWaitingPerUser` | `50` | 0–1000 | user | yes | Runs of one user that wait for an approval; a run over it ends instead of waiting |
| `maxAttempts` | `2` | 1–10 | run | no | How often one run is picked up again after its server process stopped or stopped responding while it ran (a takeover counts as an attempt); one more ends it as failed (`PICKUP_LIMIT`). A run put back at a shutdown does not count |
| `heartbeatMs` | `45000` | 5000–600000 | installation | no | Milliseconds between two signs of life of a running run |
| `takeoverMs` | `180000` | 30000–3600000 | installation | no | Milliseconds without a sign of life, seen by another process of the server on its own clock, after which that process continues the run ([Background Runs](background-runs.md#a-server-process-that-stops-responding)). Keep it at least ten times the longest pause a healthy process can have. It is never less than three `heartbeatMs`: a lower value is raised at runtime, with a warning in the server log |
| `resumeMaxAgeMinutes` | `30` | 0–1440 | run | no | How long after its last sign of life an interrupted run may still continue after a restart; an older one ends (`RESUME_EXPIRED`), so a restored backup starts nothing. `0`: no run continues |
| `principalMaxAgeDays` | `30` | 0–365 | user | no | Days without a request of an owner of an identity provider after which their scheduled tasks pause; `0` switches it off |
| `maxGenerations` | `3` | 1–10 | chat | no | How many runs in a row a chat may start by itself (follow-ups, reports of background sub-agents) |
| `maxWakesPerChatPerHour` | `10` | 0–100 | chat | no | How often per hour a chat may continue by itself, in all server processes together |
| `subAgents.maxPerRun` | — | 0–50 | run | yes | Sub-agents one answer may start; the app's **Delegation** setting starts fewer (3 at **Normal**) |
| `subAgents.maxConcurrentPerUser` | `5` | 0–50 | user | yes | Sub-agents of one user that work at once, in all server processes together; over it a new one is refused and the answer goes on without it |
| `subAgents.maxConcurrent` | — | 1–1000 | installation | no | Sub-agents of all users that work at once, in all server processes together; unset: no limit |
| `subAgents.maxConcurrentPerModel` | — | 1–1000 | installation | no | Sub-agents that work at once with one model; unset: no limit |
| `subAgents.maxToolRounds` | `20` | 1–200 | run | yes | Tool rounds of one sub-agent |
| `subAgents.maxWallClockMinutes` | `10` | 1–120 | run | yes | Minutes one sub-agent may take |
| `subAgents.maxTokens` | `200000` | 1–10000000 | run | yes | Tokens one sub-agent may use; at **Normal** delegation half of it |
| `subAgents.maxTokensPerAnswer` | `2000000` | 1–100000000 | run | yes | Tokens all sub-agents of one answer may use together; a sub-agent gets what is left, and with too little left no further one starts ([Sub-agents](sub-agents.md)) |
| `subAgents.maxOutputChars` | `4000` | 100–1000000 | run | yes | Characters of the summary a sub-agent returns to the answer; its full report is kept |
| `subAgents.maxFileChars` | `80000` | 1000–1000000 | run | yes | Characters of one file of the chat a sub-agent gets with its task; less with a small context window ([Sub-agents](sub-agents.md#files-for-a-sub-agent)) |
| `subAgents.background` | `false` | — | installation | no | Whether sub-agents may go on after the answer that started them ([Sub-agents in the background](sub-agents.md#sub-agents-in-the-background)) |

`runs.chatJobs` and `runs.chatOnRunService` are not limits: `chatJobs` stores the turns of kept chats as runs, and `chatOnRunService` is the internal switch of the run service (see [Platform → Run Limits and Switches](platform.md#run-limits-and-switches)).

Two limits outside the block also bound how much runs at once, per model rather than per run: `platform.requestConcurrency` (25), the calls to one model that run at once across all server processes, and a model's own `concurrency`, which replaces it for that model. See [Platform Configuration](platform.md).

## Storage and privacy

Counters live in `contents/data/quota-usage.json`. They are kept per user, model and window, and hold counts only, never content. They are the fast, pre-summed view of the same model calls that the usage analytics ([Usage Reporting](usage-reporting.md)) store: both are written from one call record, in one place, so the tokens of a call are the same in your usage menu, on the Limits & quotas tab and in the reports. The counters are keyed on the real user and written even when analytics tracking is off or pseudonymized, because enforcing a per-user limit needs the real user. Their windows follow the configured reset schedule, whereas the reports use UTC days, so a "today" can differ by the time zone offset. Users not seen for 400 days are removed. Migration V226 reset all counters once, when calls from agents and workflows began to be counted too. With several workers (`WORKERS` > 1) the primary process holds the counters: workers send what they counted within a quarter of a second, and only the primary writes the file, every few seconds, under a lock and merged with what is there, so several servers can share one `contents` volume. A limit check reads the file plus what its own worker has not sent yet, so tokens counted in the last few seconds on other workers or servers can be missing from it. Without a connection to the primary, a worker writes its counts to the file itself.
