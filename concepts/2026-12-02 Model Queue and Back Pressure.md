# Model Queue and Back Pressure

Status: proposal · 2026-12-02 · issue #4100

## Summary

Small installations with limited GPU capacity should queue work instead of failing it. We keep
the existing per-model limit and turn its hidden call queue into a visible, bounded and ordered
queue:

- A model has up to two limits: `concurrency` (exists today) and `tokensPerMinute` (new). A model
  with neither is never queued.
- A slot is held until the model's answer has finished streaming. Today it is released when the
  response headers arrive.
- Calls of runs that already started go first. New runs are served round-robin across users.
  Background work yields to interactive chats. A run over its budget goes to the back.
- Each model has a pressure level (green, yellow, orange, red), computed from the expected wait.
  The level decides whether a new run starts, waits, asks the user, or is refused. The model
  picker shows the level.
- Users and admins see running and queued runs and can cancel, pause and resume them. A queued
  run finishes while the user is away, and the user is notified.

The design works the same way, whatever the model runs on: a GPU box behind a direct URL, vLLM,
or a cloud API. We do not know how many GPUs serve a model, so the admin-configured limit of the
model is the only capacity we rely on.

## Related work

Other issues plan parts of this concept. Where they overlap, the implementation should build on
them rather than add a second mechanism:

- **#3781 Run limits, quotas and usage metering:** the `platform.runs` block with per-run limits
  on rounds, tokens and wall clock, and a per-model pool for unattended runs that keeps chat
  responsive. It overlaps with the run budgets and the background share here. #3781's per-run
  limits stop a run; the budget here only moves its calls to the back of the queue. Its open
  question 4 asks how `requestConcurrency` and per-model `concurrency` relate to the block.
- **#3782 Running work: activity tray, admin Runs page, pause and drain:** overlaps with My runs,
  Model load, and pause and resume.
- **#3197 Follow-ups and a notify-me tool:** overlaps with the notification when a queued run is
  done.
- **#3777 Run executor:** runs as jobs that survive the request and a restart. Overlaps with
  writing queued runs to the ledger and re-queueing them after a restart.
- **#3827 Load test, round 2:** slow models and long tool calls, the load this concept is meant
  to absorb.

The epic for #3777, #3781 and #3782 is #3771.

## Why

On-premise customers often run one or two GPU servers. When more people chat than the server can
serve, every answer gets slower, and long agent runs and workflows make it worse. Users see
timeouts and failed chats, and they cannot tell whether the system is busy or broken.

Back pressure is the usual answer in APIs: a busy service tells the caller early, and the caller
waits or goes elsewhere, instead of everybody failing late. We apply the same idea to chats,
workflows and agents, and we show it to the user.

## Today

- **Per-model queue.** `server/requestThrottler.js` queues outbound calls per id (model id or tool
  id). The limit is the model's `concurrency`, or the platform's `requestConcurrency` (25 by
  default since V254). In cluster mode the primary process holds the slot counter and the queue,
  and workers acquire slots over the cluster bus. A worker that gets no answer from the primary
  within 10 minutes falls back to its own local limit.
- **The slot ends at the response headers.** `LLMClient._connect` runs only the transport inside
  `throttledRun`. The transport resolves as soon as the response headers arrive, and the body is
  streamed after the slot was released. So `concurrency` limits how many calls *start* at once,
  not how many *generate* at once. On a GPU backend the generations still pile up.
- **The queue is invisible.** It is unbounded and first come, first served. A queued call is not
  shown to the user. Telemetry counts it (`ihub.llm.requests.queued`), and the throttler logs a
  warning when a call waited more than 2 s.
- **Cloud models** are limited by tokens per minute (TPM), not by concurrent calls. iHub has no
  TPM setting. It only reacts to the provider's 429 answer: `llmRetry.js` retries and honors
  `Retry-After`.
- **Durable chat turns** survive a closed tab and have a 30-minute ceiling
  (`ChatService.js`). Workflows have a paused state (`ExecutionRegistry`). Agent runs have an
  admin list (`/admin/agents/runs`).
- **Notifications.** iHub has no web push. A finished background run is visible only when the
  user opens it.

## Design

### Limits per model

A model has up to two limits:

| Limit | Meaning | Typical for |
|---|---|---|
| `concurrency` (exists) | Calls that generate at the same time | On-premise and self-hosted models |
| `tokensPerMinute` (new) | Input plus output tokens per minute | Cloud models |

A call waits until both limits of its model allow it. A model with neither limit is never queued
and is always green. The platform's `requestConcurrency` stays the default for models without
their own `concurrency`.

Tools keep their own `concurrency` in the same throttler. This concept does not change them.

### The slot covers the whole generation

A call holds its model's slot until its stream ends: finished, failed, or aborted. Only then does
`concurrency` describe what the backend has to carry.

This changes the meaning of an existing setting. With the default of 25, an installation can
today start more than 25 generations at once, and after the change it cannot. See the open
questions.

A queued call must also leave the queue when its run is stopped. Today a stopped run's call stays
queued until it gets a slot and then fails on its aborted signal.

### Queue order

The queue of a model is not first come, first served. The next free slot goes to the first call
in the following order:

1. **Calls of runs that already started.** A run on its second or later LLM round (after a tool
   call, in a workflow's later node, or after a user answered a question) goes before new runs.
   Without this rule, many runs advance in turn and none of them finishes.
2. **New interactive runs** (chats a user is waiting for), round-robin across users. A user with
   five queued chats gets one slot, then the next user gets one.
3. **New background runs** (scheduled tasks, triggered workflows, agent runs), round-robin across
   their owners. Background runs may use at most a configurable share of a model's slots, so they
   cannot take every slot from people who are chatting. When no interactive call is waiting,
   background runs may use the free slots.
4. **Runs over their budget**, see below.

A sub-agent or a workflow's child run counts as part of its parent run: it is "already started"
when the parent is.

Within each group the order is first come, first served.

### Run budgets

A run has a budget: LLM rounds, tokens, and wall-clock time. The values come from the platform,
and an app, workflow or agent profile can lower them. A run that has used up its budget is not
stopped. Its calls move to the last group of the queue. On an idle model, the run continues at
full speed. On a busy model, it yields to everybody else.

The existing hard limits stay unchanged: `CHAT_MAX_TOOL_ROUNDS`, the 30-minute ceiling of a
durable turn, and workflow and agent limits. The budget is softer and comes first.

### Tokens per minute

For a model with `tokensPerMinute`, the queue keeps a token bucket. The bucket refills
continuously, up to `tokensPerMinute` per minute. A call may start when the bucket holds its
estimated tokens:

- **Estimate:** the prompt's tokens (the context tracker already estimates them) plus the expected
  output. The expected output is the model's recent median, capped at `maxOutputTokens`.
- **Correction:** after the call, the actual usage from the response replaces the estimate.
- **Provider headers:** OpenAI, Azure OpenAI and Anthropic send the remaining tokens and the reset
  time with each response (for example `x-ratelimit-remaining-tokens`). Where a provider sends
  them, they correct the bucket. The bucket then reflects the provider's count as of the latest
  response, even when the configured value is wrong or other applications share the same quota.
  It is still an estimate: tokens another application spends after that response are not in the
  bucket, so a call can still receive a 429. Which providers send which headers still has to be
  checked per adapter.
- **429:** a 429 answer empties the bucket until the reset time the provider names.

### Pressure levels

Each model has a pressure level. It is computed from the expected wait of a new interactive run
on that model:

- For `concurrency`: zero while a slot is free. When every slot is busy, the estimate uses the
  remaining time of the running calls. A running call is expected to end at its start plus the
  model's recent median call duration (at least now). The slots free in that order, and each
  freed slot takes the next queued call, which again holds it for one median duration. The run's
  call gets the slot that frees after all calls ahead of it have one. So 25 calls that have just
  started on 25 slots mean a wait of about one median duration, not a 25th of it.
- For `tokensPerMinute`: the tokens ahead of it in the queue plus the run's own estimated tokens,
  minus the bucket's content, divided by the refill rate. A result below zero means no wait.

The level is the worse of both values:

| Level | Condition (defaults, configurable) | Sending a new run |
|---|---|---|
| green | expected wait below 5 s | Starts right away. |
| yellow | expected wait from 5 s to below 60 s | Starts and waits up to 20 s for a slot. Without a slot, the user is asked whether to queue it. |
| orange | expected wait of 60 s or more | The user is asked right away and sees the estimated wait. |
| red | the queue is full (`maxQueued`) or the expected wait exceeds `maxWaitSeconds` | Refused. The user sees the estimated wait and, where one exists, a green model of the same app. |

These levels apply to new interactive runs. Calls of started runs are never refused: they are
already part of work the system accepted. A background run on a red model stays scheduled and
retries later. Whether it fails after some time is an open question.

The expected wait is an estimate. The UI shows it as a rounded range ("about 2 minutes"), not as a
countdown.

### What the user sees

- **Model picker:** each model shows its level with a color, an icon and a short text. Color alone
  is not enough (WCAG 1.4.1). The level updates while the picker is open.
- **On send:** the yellow, orange and red behavior from the table above. The question offers
  "Queue it" and "Cancel", and names the estimated wait.
- **Queued chat:** the chat shows "Queued, position N, about M minutes" in place of the answer.
  The user can cancel it there. The user can close the tab. A queued chat is a durable turn.
- **Done:** when a queued run finishes, the user sees a badge in the app and in "My runs". Web push
  is a later step, because iHub has none today.

### Run control

- **My runs** (user): the user's running, queued and paused runs across chats, workflows and
  agents, with model, state, queue position and estimated wait. Actions: cancel, pause, resume.
- **Model load** (admin): per model, the slots in use, the queue in its groups, the token bucket,
  and the level. Actions on any run: cancel, pause, resume, and move to the front.

Pause takes effect between calls. A call that is generating cannot be frozen. Paused means: the
run's next call does not join the queue, and the run holds no slot. Resume puts the next call into
the queue, in the "already started" group. A run waiting for a human (a question to the user, a
workflow's human node) also holds no slot.

### Cluster and restart

The primary process keeps holding the queue, as it does today, with one change. Today a worker
that waited 10 minutes for a slot from the primary gives up and runs the call on its own worker's
limit (`CLUSTER_ACQUIRE_TIMEOUT_MS` in `server/requestThrottler.js`). With long visible queues,
that fallback would start generations beyond the model's `concurrency`. So a queued model call
keeps waiting as long as the primary confirms its ticket is still queued. The worker falls back
only when the primary stops answering, and the run's `maxWaitSeconds` bounds the wait.

The queue entries that belong to
runs (not to single tool calls) are also written to the run's ledger. After a restart, queued runs
are put back into the queue, and running runs continue as they do today.

Several iHub replicas behind a load balancer would need a shared queue store. This concept does
not cover that. On-premise installations usually run one node.

### Configuration

- **Model:** `concurrency` (exists), `tokensPerMinute`, `maxQueued`, `maxWaitSeconds`. All are
  optional.
- **Platform:** a `queue` block with the defaults for `maxQueued` and `maxWaitSeconds`, the
  pressure thresholds, the yellow wait (20 s), the background share, and the run budget.
- New optional fields need no migration. A default `queue` block in `platform.json` needs one,
  together with the same block in `server/defaults/`.
- Changes reload through `configCache`, like other model and platform limits.

### API

- The model list returns each model's `pressure: { level, estimatedWaitSeconds }` for the models
  the user can use.
- The picker needs level changes while it is open. Probably a short poll of the model list is
  enough; a push channel is only worth it if one already exists for the page.
- Runs get `_cancel`, `_pause` and `_resume` actions (`POST /api/runs/{id}/_pause`). Today chats
  and workflows each have their own stop; `_cancel` should call the same code.
- A send on an orange model answers with a problem response (`code: MODEL_BUSY`) that carries
  the estimated wait. The client asks the user and, if the user agrees, sends again with
  `queue: true`.
- A send on a red model is refused with `code: MODEL_QUEUE_FULL` and the estimated wait.
  `queue: true` does not override it; the client offers no queue option.

The exact routes follow `docs/api-guidelines.md` and are decided in the implementation.

### Telemetry

Existing: `ihub.llm.requests.queued` and `ihub.llm.requests.inflight`, and the throttler's wait
diagnostics.

New:

- `ihub.llm.queue.wait` (histogram, `s`): time from joining the queue to getting a slot, labelled
  by model and queue group.
- `ihub.llm.queue.rejected` (counter): refused runs, labelled by model and reason (`queue_full`,
  `wait_too_long`).
- `ihub.llm.pressure.level` (gauge): the level per model, as 0 to 3.
- `ihub.llm.tokens.available` (gauge): the token bucket per model.

Labels are the configured model id (through `configLabel`, as today) and closed sets. No user,
run id or app id.

## Phases

1. **The queue becomes real.** Slot held until the stream ends. A stopped run leaves the queue.
   `maxQueued`. Queue order with the "already started", interactive, background and round-robin
   groups. Queued state with position in the chat. Pressure level in the model list and the model
   picker.
2. **The user decides.** Yellow, orange and red behavior on send. Badge when a queued run is done.
   My runs and Model load views with cancel.
3. **Cloud limits and control.** `tokensPerMinute` with provider headers. Run budgets. Pause and
   resume.

Phase 1 alone probably removes most of the failing chats on small hardware, because generations no
longer pile up on the backend.

## Open questions

- **Behavior change of `concurrency`.** Holding the slot until the stream ends lowers throughput on
  installations that rely on today's behavior with the default of 25. Options: lower nothing and
  announce the change in the release notes, or raise the default with a migration. This needs a
  decision before phase 1.
- **Visibility.** Should non-admin users see the queue length, or only the level and the estimated
  wait? The level alone may leak little, but a queue length per model reveals usage.
- **Background runs on a red model.** Do they wait indefinitely, or fail after a configurable time?
- **Estimates for a new model.** Without a median call duration or output size yet, the estimate
  has no basis. A fixed default until enough calls were seen is the simplest answer.
- **Multiple replicas.** Is a shared queue store needed for any customer we know of?
