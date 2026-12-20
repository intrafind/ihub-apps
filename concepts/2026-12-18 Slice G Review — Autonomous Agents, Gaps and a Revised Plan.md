# Slice G Review: Autonomous Agents, Gaps and a Revised Plan

Status: decided on 2026-12-19 (D1 to D5) · 2026-12-18 · reviews slice G (PRs 73 to 78) of
`concepts/2026-11-19 Agents Epic Implementation Plan.md` and issue #3775 · code state: main at
e50883cf · nothing here is implemented, and slice G does not start before slice F and its
follow-up fixes are merged.

## Summary

The goal is an iHub agent that takes a task and works on it alone until it is done, like Claude
Code, Codex or OpenClaw. It must handle complex tasks, both along a fixed procedure and with a
plan it writes itself.

Slice G as planned covers the second half of that goal well: a plan the model writes as a
workflow, plan approval, loop approval, a plan view, Check rounds and named end states. It
misses the first half. The products people compare iHub with all have a simpler mechanism that
slice G lacks: **a goal loop**. The user states what "done" means, the agent works turn after
turn, and a separate evaluator decides after every turn whether the goal is met. This is what
makes Claude Code's `/goal`, Codex's goal mode and the "outcomes" of Claude Managed Agents feel
autonomous, and it needs no plan at all.

The review found the following gaps, most important first:

1. **Slice G builds on agent definitions that do not exist.** PRs 73 to 78 name
   `agentDefinitionSchema.js`, `fromAgent.js` and the agent editor. These come from slice E
   (PRs 43 to 48), and none of them is on main or in an open pull request. Only the Scheduled
   rename of slice E was built.
2. **No goal loop** (described above).
3. **Runs are too short for autonomous work.** An unattended run can be set to at most 30
   minutes, an interactive run to at most 120 minutes and 200 tool rounds. The products we
   compare with run for hours. The loop can stop a run at a token budget, but only sub-agents and
   workflow steps set one; chat turns have none, and no admin can set one. A run cannot continue
   in a new run when a limit is reached.
4. **Context outlives a run only partly.** A chat turn condenses old tool results into digests
   and can read the originals back up to 20 times, within the run and the earlier runs of the
   same turn (after a pause or a restart). A new turn or a continuation run cannot read them. On context
   overflow the fallback still drops content. A compaction checkpoint in the chat (#3192) is
   scheduled after the epic. A long autonomous run that continues across runs needs it before.
5. **The plan machinery is heavier than what the leaders use**, and the model gets no
   exploration phase before it must write the plan.
6. **A good plan cannot be kept.** Turning a plan into a workflow is out of scope, although
   personal workflows (PR 69b) make it cheap and Claude Code does exactly this.
7. **No automated evaluation with real models.** Slice G has a manual protocol of ten tasks.
8. Smaller gaps: no detection of a run that makes no progress, no difference between errors
   that should be retried and errors that need the user, Check rounds fixed at two, no cost
   estimate on the plan approval card, no code execution (#2663).

**Decided on 2026-12-19: agent definitions first** (decision D1, option B). PR 69e (build a
personal workflow in a conversation) comes before all agent work. Then slice E's core (PRs
43 to 48: permissions, the agent definition, agent chats, run log search, the agent chat page and
the agents UI) is built after slice F, and slice G follows on the agent definition.

The proposal for slice G: ten pull requests on the agent definition. They start with the goal
loop and long runs, then fixed mode, then planned mode with whole-plan revisions, the plan view,
saving a plan as a workflow, and an evaluation suite. The section "Decisions for the product
owner" lists the decisions.

## What slice G plans today

| PR | Name | What it delivers |
|---|---|---|
| 73 | `agent-fixed-mode` | An agent definition with `mode: 'fixed'` follows a locked version 2 workflow. Finishing rules: Check grades against `doneCriteria`, at most two revise rounds, then `needs attention` with open points. |
| 74 | `plan-revisions-amend` | Plan revisions as create-only documents, an `amend` operation, six limits, error codes such as `PLAN_LOCKED` and `PLAN_STEP_IMMUTABLE`. |
| 75 | `planned-mode` | Plan tools `plan_set`, `plan_add_step`, `plan_update_step`, `plan_close_step`; a strict plan schema; plan approval with "covers later changes". Flag `agentPlannedMode`. |
| 76 | `plan-loops-approval` | For each and Branch in a model-written plan; one approval for a whole loop, bound to a hash of the items. |
| 77 | `plan-view` | One plan card in the stream, the plan in the workspace pane, the revision history. |
| 78 | `planned-default-agent` | One default planned agent, a guard test against the legacy path, the manual model protocol. |

The design behind it (#3775, the target model) holds up. The security rules in particular are
right and should stay as they are: a model-written plan is untrusted configuration, plan approval
grants no tool call, a revision in a tainted run that adds an external write needs approval, and
the done criteria cannot be weakened without a flagged revision.

## How current autonomous agents work

Read on 2026-12-18 from the products' own documentation where possible. The earlier research for
the target model (OpenClaw memory, Hermes, mini-swe-agent, deepagents) and the agentic chat
research in pull request #3451 still apply and are not repeated here. Four patterns have become
standard in 2026.

### Pattern 1: the goal loop

The user gives one objective and one stopping condition. The agent works turn after turn without
being prompted. After each turn, a separate check decides whether to continue.

- **Claude Code `/goal`.** After every turn, a small, fast model reads the condition and the
  conversation and returns one of three verdicts: *not yet met* (the reason becomes guidance for
  the next turn), *met*, or *impossible*. The evaluator calls no tools; it judges only what the
  agent has shown in the conversation, so the docs tell users to write conditions the agent can
  prove, such as "`npm test` exits 0". A goal is bounded by a turn or time clause in the
  condition. If the agent answers several turns in a row without using a tool, the loop stops and
  hands back to the user. Errors are sorted into three classes: errors the user must fix
  (authentication, credit, a context overflow that compaction could not clear) end the goal;
  transient errors are retried up to three times; rate and usage limits pause the goal until they
  reset. While sub-agents run, evaluation waits, and check-ins at growing intervals ask the agent
  to look at stuck background work.
- **Codex goal mode and Persistent mode.** One durable objective, worked on "for multiple hours"
  without input, with `/goal pause`, `resume` and `clear`. OpenAI's guidance for good goals: say
  what done means and what must not change, name the files to read first, name the checks that
  prove progress, and ask for checkpoints with a short progress log. Approvals still apply; the
  goal pauses when it needs a decision.
- **Claude Managed Agents "outcomes"** (public beta since May 2026). The user writes a rubric. A
  grader in its own context window evaluates the result and tells the agent what to fix; the
  agent makes another pass. Anthropic reports up to 10 points more task success than a plain
  prompting loop, and +8.4 % on docx and +10.1 % on pptx generation. Secondary sources give a
  default of 3 iterations and a maximum of 20; I could not confirm these values in the official
  docs.

### Pattern 2: the plan as a program the model writes

- **Claude Code dynamic workflows.** For a large task, Claude writes a JavaScript script that
  orchestrates sub-agents: `agent()` for one worker, `parallel()` and `pipeline()` for fan-out,
  `phase()` for grouping, optional JSON schemas for structured results. Before the run, the user
  sees the planned phases and approves once (in the desktop app with a token-usage caution).
  The script runs in the background; intermediate results stay in script variables, not in
  Claude's context. Limits: 16 agents at a time, 1,000 agent calls per run. A run cannot ask the
  user anything midway; "for sign-off between stages, run each stage as its own workflow".
- **Changing a plan** is done by editing the whole script and relaunching it. The runtime replays
  the run: agents whose prompt did not change return their saved result, and from the first
  changed agent on, everything runs again. There are no fine-grained amend operations.
- **Keeping a plan.** A run that did what the user wanted can be saved as a command and run again
  with new arguments. Claude Code ships `/deep-research` as such a saved workflow.
- **Claude Managed Agents multiagent sessions.** A lead agent delegates to specialists with their
  own model, prompt and tools. They work in parallel on a shared file system and the console
  traces who did what.

### Pattern 3: fixed pipelines with approvals

- **OpenClaw Lobster** runs local pipelines of skill calls with resumable approvals: a step with a
  side effect pauses until a person signs off. OpenClaw separates *when* a run happens (cron,
  heartbeat) from *what steps* happen (Lobster).
- iHub's version 2 workflows of slice F already are this pattern, including triggers (PR 69p),
  start from the chat (69f, 69g) and Ask a person.

### Pattern 4: standing autonomy

- **OpenClaw** wakes the agent on a schedule; the former "heartbeat" (a periodic check of a
  checklist that stays silent when nothing needs attention) is now an ordinary automation job.
  "Standing orders" in `AGENTS.md` give the agent lasting authority for defined programs and are
  injected into every session.
- **Claude Code** has scheduled cloud tasks (formerly "routines") fired by a timer, a GitHub
  event or an API call, and an agent view that lists every running session as working, blocked
  on you, or done.
- In iHub this is slice E's agent with automations, scratchpad and triggers, plus Scheduled and
  follow-ups, which exist.

### What the long-running setups have in common

Anthropic describes agents that work for 12 hours and more (talk summarised by ZenML; the
original is a video I did not watch, so treat the details as second-hand):

- An append-only session log from which a new harness can resume after a crash. Old context is
  never lost, only moved out of the window.
- A verifier in a separate context against a measurable target. The work context and the
  verifier context together use about twice the tokens.
- Memory written during the task plus a later consolidation pass ("dreaming").
- Humans define end states and rubrics instead of steering each step.

Anthropic's long-running application harness (March 2026) used a planner, a generator and an
evaluator. According to a later write-up, sprints were dropped and the evaluator moved to one pass
at the end, but the planner stayed, because without it the generator under-scopes the work. That
supports a planned mode, and it supports a light one.

### What iHub already does better

These are strengths to keep, not gaps:

- **Ask a person in the middle of a run.** Claude Code workflows cannot ask anything midway.
- **Approvals tied to the data they act on**, taint rules for untrusted input, and one approval
  for a loop bound to the items shown.
- **Durability by design**: claim by create, resume after restart, the unknown-outcome rule for a
  write in flight.
- **An evidence record per answer** and rights that are checked per user, per agent and per
  sub-agent on a shared server.

## Gaps

Each gap says what is true today, what the leaders do, and what slice G plans. Confidence is
marked where it is not a fact read in code.

### Gap 1: slice G depends on slice E, which is not built

**Today.** There is no agent definition on main: no `agentDefinitionSchema.js`, no
`server/services/run/assemble/fromAgent.js`, no agents feature in the client. The open pull
requests contain none either (checked on 2026-12-18). From slice E only PR 49 and 50 (Scheduled)
and the admin-scheduled-tasks work were built.

**Slice G.** PR 73 extends the agent definition with `mode: 'fixed'`, PR 75 adds
`mode: 'planned'` and the agent editor's `ModeRadio`, PR 78 ships a default agent definition.
None of them can start before PRs 43 to 48 exist.

**What follows.** Either slice E's core is built first (six pull requests, two of them large), or
autonomy is built where users already work, the chat of an app, and the agent definition gets
the modes when it arrives. The second order is what Claude and Codex did: `/goal` and dynamic
workflows are features of a session, not of a lasting agent entity.

### Gap 2: no goal loop

**Today.** A chat turn ends when the model stops calling tools. Nothing checks whether the task
is done, and nothing starts the next turn. Follow-ups and background sub-agents can wake a chat,
but they do not judge progress.

**The leaders.** Pattern 1 is the most used form of autonomy, and it is cheap: one extra model
call per turn on a small model.

**Slice G.** Has Check rounds, but only as a step inside a workflow or a plan. Free mode has a
non-binding to-do list and no check.

**What follows.** Add a goal loop to free mode, reusing the Check step's grader. This gives most
of the "works on its own" experience before any plan machinery exists.

### Gap 3: runs are too short and have no budget

**Today** (`server/routes/admin/runLimits.js`, `platform.json`):

| Limit | Default | Highest value an admin can set |
|---|---|---|
| `runs.interactive.maxWallClockMinutes` | 60 | 120 |
| `runs.interactive.maxToolRounds` | (code default) | 200 |
| `runs.unattended.maxWallClockMinutes` | - | 30 |
| `scheduledTasks.maxRunMinutes` | 30 | - |

The loop itself supports a token budget: `AgentLoop` checks `policies.budgets.maxTokensPerRun`,
nudges the model when it is reached and then ends the run. Sub-agents set it from their allowance
(`server/services/delegation/childRun.js`), and workflow prompt steps set it too. Chat turns do
not set it, and there is no admin setting for it; cost per run is #2401 and comes later. A run
that reaches a limit ends. It cannot hand over to a new run.

**The leaders.** Codex goals run for hours; Anthropic describes 12-hour runs. Claude Code
workflows pause at a usage limit and continue after the reset.

**What follows.** A separate limit class for autonomous runs with a token budget as the main
limit and much higher ceilings for time and rounds, set by the admin per group. The token budget
reuses `maxTokensPerRun`; G2 adds the setting and passes it for autonomous chat runs. When a run hits
its time or context limit with the goal not met, it writes a handover note (what is done, what
is open, where the files are) and a continuation run starts from it, up to a maximum number of
continuations. A run that hits a quota pauses instead of failing. The ceilings are a product
decision; values are proposed below.

### Gap 4: context does not outlive the run

**Today.** A chat turn runs with the context strategy `digest`
(`server/services/chat/chatTurnPolicies.js`). Above a size threshold, the loop condenses older
tool results into a findings digest and stores the originals in the run's spill store. The model
can read an original back with `recall_tool_result`, up to `maxRecallsPerRun` times (default 20).
During the run, recall reads an in-memory archive. A result that was already cut to a preview
needs its spilled original for a full recall, and spilling needs the run ledger. A resumed turn
can also recall from the earlier runs of the same turn (`archiveRunIds`, at most 16). Only when a
provider reports a context overflow and the digest frees nothing does the loop fall back to
`contextCompaction.js`, which collapses messages into placeholders; its own comment says "What it
collapses is lost".

What is missing for an autonomous run: recall reaches only the runs of one turn, and the run
ledger's journal is deleted once the answer is stored (#3687). A continuation run (Gap 3) starts
without the originals and without a summary of what the previous run learned. Non-lossy
compaction into the chat (#3192) and the memory epic (#3365) follow after the epic, and open
point 5 of the target model says the compaction checkpoint has to live in the chat.

**The leaders.** Never delete, only move out of the window: an append-only log, summaries that
point to the original, and tools to read the original again.

**What follows.** The part of #3192 that stores a compaction checkpoint in the chat, with
references to the originals, should come before the goal loop, so that a continuation run can
start from it and read the originals. The summary can probably reuse the findings digest code.

### Gap 5: the plan machinery is heavy, and the model must plan blind

**Today's plan for slice G.** Four plan tools with fine-grained operations; six limits
(`maxSteps`, `maxRevisions`, `maxOpsPerAmend`, `maxDepth`, `maxForEachItems`,
`maxForEachWidth`); immutability rules per step; `plan_set` before the first step.

**The leaders.** Claude Code changes a plan by replacing the whole script and replaying it, with
saved results for the unchanged part. Claude Code's plan mode also lets the model read and search
before it proposes a plan.

**My assessment (not tested).** Models write a whole plan more reliably than a sequence of
correct amend operations with ids, especially the open-weight models that iHub must support (the
9-of-10 bar of PR 78 is on a vLLM model). Whole-plan revisions are also simpler to validate,
show and approve: the card shows the old and the new plan.

**What follows.**

- One plan tool, `plan_set({ doneCriteria, steps })`, called again to revise. The server diffs
  the new plan against the last revision: a completed step that is unchanged keeps its result;
  a completed step that is changed or removed is refused with a readable tool error (this keeps
  the rule of `PLAN_STEP_IMMUTABLE`); new and changed open steps run. Each call is one revision,
  stored by claim by create as today. `plan_close_step` stays, because the model must be able to
  say that a step is no longer needed.
- Before `plan_set`, the model may use read-only tools to explore. The approval card is shown only
  once the plan exists.
- `maxOpsPerAmend` disappears; the other limits stay.

### Gap 6: a good plan cannot be kept

**Today's plan.** "Turning a plan into a workflow" is out of scope of PR 77.

**The leaders.** Claude Code saves a workflow that worked as a command; `/deep-research` is one.

**What follows.** The plan already is a version 2 workflow, and personal workflows exist from PR
69b with owners, sharing and the step list editor. "Save as workflow" on a finished plan writes a
personal workflow draft: the plan's steps, its done criteria as a Check step, and the run's inputs
as Start inputs. This is also the natural path from planned to fixed: a user lets the agent plan
once, keeps the plan, and an admin can publish it as the fixed procedure of an agent later.

### Gap 7: no automated evaluation with real models

**Today's plan.** PR 78 adds a manual checklist: ten tasks on three models, run once per release
candidate.

**The leaders.** Every published harness change is driven by measurement. Anthropic's advice in
the talk above: run your own evaluations before investing in more machinery.

**What follows.** An evaluation suite that runs the same tasks automatically, on demand and
nightly when model keys are configured, and stores end state, rounds, tokens, time and the
evidence record per task. The manual protocol becomes a review of that report. The tasks should
include German tasks and tasks against iFinder and projects, because that is what customers do.

### Gap 8: smaller gaps

| Gap | Today | What follows |
|---|---|---|
| No progress detection | A run with no tool use for several rounds continues until a limit | After N rounds without a tool call or a new artifact, the goal loop stops and asks the user (Claude Code does this) |
| Error classes | A model error ends the run | Retry transient errors (overload, dropped connection) up to three times with backoff; pause on a quota; end with `needs attention` only on errors the user must fix |
| Check rounds | Fixed at two | A setting with default 2 and a ceiling of 5. Probably two is right for small models and too few for hosted models on hard tasks; the evaluation suite should decide |
| Check sees only the result | The Check prompt holds the criteria and the result | Also give it the sources and tool results the result claims to rest on (as references, not the full text), and tell the producing step to show its proof. Claude's evaluator likewise judges only what the agent surfaced |
| An impossible goal | The run tries until the round limit | The grader may answer *impossible* with a reason; the run ends `blocked` at once |
| Cost before approval | The approval card shows steps and criteria | Also an estimate of model calls and tokens, and the run's budget |
| Code execution | None (#2663, out of the epic) | Not a slice G item. But a large class of complex tasks (data analysis, file conversion, checking numbers by computing them) needs it. Recommend its own slice after G, using the decision document of pull request #2742 |
| Parallel width | `maxForEachWidth: 4` | Fine for a shared server. Make it an admin setting with a ceiling rather than a constant |

## Revised slice G (proposal)

The order follows decision D1 (option B, decided on 2026-12-19): every pull request below
attaches to the agent definition of slice E.

### Before slice G

- Slice F merged, including the Check step (PR 66) and the follow-up fixes.
- PR 69e `workflow-from-chat` built first (decided 2026-12-19: before all agent work).
- Slice E's core merged: PRs 43 to 48 (agent permissions, agent definition API, agent chats,
  run log search, agent chat page, agents UI). The rest of slice E (PRs 51 to 56: Scheduled
  link, provided agents, own identity, consent, handoff, webhooks) can run beside slice G.
- **G-pre `chat-compaction-checkpoint`** (part of #3192): when the context fills, the loop writes a
  summary with references to the originals into the chat. The originals move from the run's spill
  store to storage that lives with the chat, so `recall_tool_result` works in a continuation run
  too. Tested with a run of 300 tool rounds on the scripted
  model.

### The pull requests

| # | Name | Replaces | What it delivers |
|---|---|---|---|
| G1 | `goal-loop` | part of 73 | "Work until done" in an agent chat, in free mode first. The user, or the agent's standing goal, states the goal and the done criteria. After each turn, an isolated grader (the Check step's grader, on the app's or a configured small model) returns not met, met or impossible, with a reason. Not met starts the next turn with the reason; met ends `done`; impossible ends `blocked`. Bounded by the budget of G2. No-progress stop, error classes, a goal chip in the composer, the goal's status in the answer. Finishing rules of PR 73 apply: rounds, open points, `needs attention` with the expected action. Flag `goalRuns`, preview, off |
| G2 | `autonomous-run-limits` | new | Limit class `autonomous` in `platform.runs`: token budget per run, wall clock and tool rounds with higher ceilings, maximum continuations. Handover note as an artifact and a continuation run when a limit is reached with the goal open. Pause on quota. Admin page **Limits & retention** gets the rows |
| G2a | `agent-fixed-mode` | 73 | As planned: the agent definition's `mode: 'fixed'` names a locked version 2 workflow, the version per run, `ModeRadio` ('Frei', 'Fester Ablauf'). The finishing rules come from G1 |
| G3 | `plan-revisions` | 74 | Revisions as today (create-only, claim by create, resume rolls forward, owner answers over the bus), but whole-plan revisions with the diff rule of Gap 5. Codes `PLAN_LOCKED`, `PLAN_LIMIT_REACHED`, `PLAN_STEP_IMMUTABLE`, `PLAN_INVALID`, `VERSION_CONFLICT` stay |
| G4 | `planned-mode` | 75 | `plan_set` and `plan_close_step`; exploration with read-only tools before the plan; strict plan schema as specified; plan approval with "covers later changes", the cost estimate, Approve / Request changes / Cancel. A planned run also has a goal (G1), so the grader checks the whole result after the plan's last step. Flag `agentPlannedMode` |
| G5 | `plan-loops-approval` | 76 | Unchanged |
| G6 | `plan-view` | 77 | Unchanged, plus the goal status of G1 in the same pane |
| G7 | `save-plan-as-workflow` | new | "Save as workflow" on a finished plan writes a personal workflow draft (PR 69b store) and opens it in the step list editor |
| G8 | `agent-eval-suite` | part of 78 | Automated real-model tasks: on demand and nightly when keys exist; report per model with end state, rounds, tokens, time; the 9-of-10 bar becomes a check on that report |
| G9 | `planned-default-agent` | 78 | One default agent definition in planned mode with goal runs on, replacing the two disabled `claude-style-agent` workflows for new use. Guard test against the legacy path. Docs `docs/agent-plans.md` |

Fixed mode stays in slice G as G2a. Until it ships, a fixed procedure is a version 2 workflow
started from the chat or by a trigger, which slice F delivers.

### Wording (proposal)

| English | German | Note |
|---|---|---|
| Work until done | Bis zum Ergebnis arbeiten | The composer option of G1 |
| Goal; done when | Ziel; erledigt, wenn | |
| Save as workflow | Als Workflow speichern | G7 |
| Continued in a new run | In neuem Lauf fortgesetzt | G2 |

"Free", "With a plan" and "Fixed procedure" stay as decided.

### What stays out

Writing sub-agents, sub-agent depth above 1, user-edited plans, a graph editor for plans, browser
or computer use, and code execution stay out of slice G, as decided in the plan (decision 29) or
as proposed above.

## After slice G: agents that learn from their runs (proposal)

Added on 2026-12-19 after a second look at OpenCode, the DeepSeek harness, OpenClaw and recent
work on harnesses that improve themselves. Slice G makes an agent work alone. It does not make the
agent better over time: each run starts with the same instructions, and a mistake the agent made
yesterday can happen again today. The products we compare with close this gap with a background
pass over past work ("dreaming" in OpenClaw and in Claude Managed Agents).

### The learning job

Learning is **its own background job, not part of a run**. A run never changes its own agent. The
job runs per agent, nightly or after a set number of finished runs, and is off until the agent's
owner turns it on.

1. **Collect.** The job reads the agent's finished runs since its last pass: the end state, the
   grader's verdicts and reasons (G1), the Check results, plan repairs and refused revisions (G4),
   approvals with "Request changes", errors, and corrections a person wrote in the chat.
2. **Find candidates.** A model call turns these signals into candidate lessons. Each candidate
   names its kind (an instruction, a memory entry, a skill, a plan template for G7), the text it
   would add or change, and the runs it comes from.
3. **Count, do not learn at once.** A single observation is not a lesson. The job keeps a
   candidate store per agent and merges a new candidate into a similar one it already has. A
   candidate becomes a proposal only when it was seen in **at least 3 different runs within 30
   days** (both a setting). Candidates that are not seen again fade out and are removed.
4. **Critical findings skip the count.** One occurrence is enough when it is critical: a refused
   or harmful side effect, data that leaked or was lost, a security or permission error, or a
   person's explicit correction ("never send this to customers"). These still become a proposal,
   never a silent change.
5. **Propose.** A proposal is a diff on a new version of the agent definition, with the evidence:
   how often, in which runs, and why. The owner approves, edits or rejects it. Nothing changes
   without the owner. A rejected candidate is not proposed again unless new evidence appears.
6. **Check before approval.** When the evaluation suite of G8 has tasks for the agent, the job runs
   them with the proposed version and shows the result next to the current version's.

Rules that keep this safe:

- **Taint gate.** Text from untrusted sources (web pages, documents, tool results, connected
  systems) never becomes lesson text. It can be evidence that something went wrong, but the
  wording of a lesson comes from the grader, the run's own metadata or a person. This follows the
  taint rule above: untrusted input never grants or writes instructions.
- **Shared agents.** For an agent that several people use, the job reads only runs it may read
  under the sharing rules, and the proposal shows counts and run links, not the content of other
  people's chats.
- **Rollback.** Every approved proposal is a normal agent version, so the version history undoes it.
- **Observability.** The job gets a root span, an outcome counter (proposed, nothing found,
  failed) and a duration histogram, with no lesson text on any signal.

### Other points taken over

- **Lessons for plans.** Before `plan_set`, the agent sees short summaries of similar earlier plans
  of the same agent and how they ended. Fits G7.
- **Traces in the eval report.** The G8 report links each task to its full run trace (tool calls,
  verdicts, revisions), not only to a score, so a failure can be read and fixed.
- **Cost and safety in the eval report**, and a dry run before side effects: on plan approval the
  user can see which external writes the plan would make, simulated where a tool supports it.
- **From OpenCode:** one MCP connection shared by all runs of a server instead of one per run, and
  scheduled automations on an agent (slice E, PR 51).

### Where it goes

A new slice after G9 and the agent sharing pull request: the candidate store and the job first,
then proposals and the approval page, then the eval check. It builds on the memory epic (#3365)
for memory entries and on G7 for plan templates.

## What else from slices A to F was never built

Checked on 2026-12-19: every planned pull request of slices A to F against the merged pull
requests, and every merge into a stack branch against `main`. All work that was merged into a
stack branch has reached `main`. The following planned pull requests were not built:

| PR | Slice | What it was meant to deliver | State |
|---|---|---|---|
| 35 `app-as-sub-agent` | C | An app called as a tool runs as a sub-agent; `delegate` with an app | Not built. PR 35 turned the chat's `app__<appId>` tools into sub-agents, with the app's `apps` list as the allow-list. Both were removed on 2026-11-29 (V269), so the PR has nothing to change. Decided 2026-12-19: deferred, not in this epic. For now named specialists come from agents and handoff (PR 55), and `delegate` keeps its parameters (`task`, `context`, `files`, `background`). `delegate` with an app may come back later; #3196 stays open for it |
| 43 to 48 | E | Agent permissions and flag, agent definition API, agent chats, run log search, agent chat page, agents UI | Not built; now planned before slice G (D1) |
| 51 to 56 | E | Scheduled run attached to an agent, provided agents, own identity and quota, consent for unattended runs, handoff from a chat, webhook triggers for agents | Not built; they need PRs 43 to 48 |
| 69e `workflow-from-chat` | F | Build a personal workflow in a conversation | Not built; the plan moved it behind 69g to 69s on 2026-12-17. Decided 2026-12-19: built next, before all agent work |

Built under another name: PRs 49 and 50 (Scheduled rename) as #4365. Deferred by decision and
not counted here: browser push (#3198).

Sub-issues whose pull requests are merged but that are still open, because their closing pull
requests were merged into stack branches (a `Closes` note acts only on the default branch):
#3786, #3772, #3777, #3197 and #3774. #3781, #3787, #3780, #3785 and #3783 also have open items
in slice E, #3196 holds PR 35, which is deferred (decided 2026-12-19), and #3784 stays open by design until the legacy path is
removed.

## Decisions for the product owner

| # | Question | Options | Recommendation |
|---|---|---|---|
| D1 | Where does autonomy arrive first? | A: in the chat of an app, agent definitions inherit it later. B: build slice E's core (PRs 43 to 48) first, then slice G on the agent definition | **Decided 2026-12-19: B.** (Recommended was A.) |
| D2 | How does a model change its plan? | Whole-plan revisions with a diff rule, or fine-grained amend operations as planned | **Decided 2026-12-19: as recommended.** Whole-plan revisions. Simpler for open-weight models and for the approval card. The evaluation suite can confirm it |
| D3 | How long may an autonomous run take? | Ceilings for the `autonomous` class | **Decided 2026-12-19: as recommended.** Default budget 2 million tokens, 4 hours, 1,000 tool rounds, 3 continuations; ceilings 10 million, 24 hours, 5,000, 10. These are first guesses for a shared server and should be set from the evaluation suite |
| D4 | Do Check rounds become a setting? | Fixed at 2, or a setting with default 2 and ceiling 5 | **Decided 2026-12-19: as recommended.** A setting |
| D5 | Code execution | Out of the epic, or its own slice right after G | **Decided 2026-12-19: as recommended.** Its own slice after G |
| D6 | How does an agent learn from its runs? | In the run, or in a separate job that proposes changes | **Decided 2026-12-19:** a separate learning job. A lesson needs at least 3 runs within 30 days, unless it is critical, and the owner approves every change |

## Sources

- Claude Code: [Keep Claude working toward a goal (`/goal`)](https://code.claude.com/docs/en/goal),
  [Orchestrate subagents at scale with dynamic workflows](https://code.claude.com/docs/en/workflows)
- Claude Managed Agents: [New in Claude Managed Agents: dreaming, outcomes, and multiagent
  orchestration](https://claude.com/blog/new-in-claude-managed-agents),
  [changelog](https://claude.com/changelog/managed-agents-multiagent-outcomes)
- OpenAI Codex: [Follow a goal](https://learn.chatgpt.com/use-cases/follow-goals),
  [Long-running work](https://learn.chatgpt.com/docs/long-running-work)
- OpenClaw: [Automation](https://docs.openclaw.ai/automation),
  [Heartbeat vs cron](https://open-claw.bot/docs/tools/automation/cron-vs-heartbeat/)
- Anthropic long-running agents, second-hand:
  [ZenML summary of the talk](https://www.zenml.io/llmops-database/asynchronous-agents-and-long-horizon-task-execution-at-scale),
  [mantua.io notes on the harness design post](https://mantua.io/notes/harness-design-for-long-running-coding-agents)
- OpenClaw dreaming: [Dreaming](https://docs.openclaw.ai/concepts/dreaming),
  [Memory dreaming](https://docs.openclaw.ai/concepts/memory-dreaming)
- Earlier iHub research: `concepts/2026-11-17 Agents, Sub-Agents and Workflow Steps — Target
  Model.md` (section "What the others do"), pull request #3451 (agentic chat research),
  pull request #2742 (executable skills sandbox)
