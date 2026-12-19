# DeepSeek Harness Review Again: Critics, Goals, Planning, Memory and Scratchpads

Date: 2026-12-19. Reviewed: `deepseek-ai/deepseek-harness` at tag `dsh-v0.3.0-rc.4` (17 December
2026), read only. Earlier review: `2026-08-26 Agent Harness Comparison — DeepSeek Harness, Hermes,
Deep Agents vs iHub.md`. Plan this feeds: `2026-12-18 Slice G Review — Autonomous Agents, Gaps and
a Revised Plan.md`.

## Summary

Since August the DeepSeek Harness (dsh) grew from about 250 to about 450 packages, in about
18,000 commits. Most of the growth is breadth: remote execution hosts, computer and browser use,
connectors, messenger bots, webhooks, a scheduler page, German and four other languages. The
agent core changed less, but it changed in the places that matter for autonomous work:

- **A critic for tool calls.** An experimental "Auto review" lets a model approve or deny each
  tool call in place of a person, with three fixed risk classes.
- **Goals got rules.** The goal tools now say when the model may call a goal blocked: only after
  the same condition held for three rounds. Difficulty is not a blocker.
- **The task list reminds.** The agent's to-do list now gets a reminder when it goes stale.
- **Progress updates** became a standard instruction: tell the user, in one or two sentences, what
  was found and what comes next.
- **Teams** share a task board with dependencies, ownership and compare-and-set revisions.
- **Deliverables**: a `present` tool names the files a turn hands over, and the UI shows them at
  the end of the turn.

dsh still has **no independent goal grader, no resource budget and no long-term memory** that the
agent writes. Its own goal README lists the first two as known limits. G1 (#4465) already has the
grader, and G2 brings the budget, so on those points iHub is ahead.

What iHub should take, in order of value:

1. **G1 now (done in this review):** two wording rules from the dsh goal round. The grader must not
   call difficulty or a failed attempt "impossible", and the agent must check the current state
   with its tools instead of trusting earlier messages.
2. **A to-do list for free-mode agents** (new PR **G1b**): one `todo_write` tool with whole-list
   replacement, shown in the activity pane, with a stale-list reminder. It is the agent's
   scratchpad for its own steps, and a long goal run needs it more than anything else on this list.
3. **Progress updates** in goal runs (part of G1b): one fixed instruction.
4. **A tool-call critic for unattended runs** (slice E PR 54): when nobody can approve a tool call,
   a model decides by fixed risk classes. High risk is always denied. A call the approval rules
   never allow stays refused without a review, and a call the taint gate holds stays with a person.
5. **Memory proposals** (new PR after slice E): the agent proposes a change to its memory, and the
   owner accepts it. dsh shows what happens without curated memory: it has none.
6. **Smaller items** for G2, G4, G6 and G8, listed under "Changes to the plan".

## What changed since August

| Area | August | December |
| --- | --- | --- |
| Goal | Durable goal, capped rounds, activation not inherited on resume | Same core. New: a stated rule for "blocked" (`blockedAfterConsecutiveRounds`, default 3), closing message after complete or blocked, stable error codes |
| Critic | None | Experimental per-call Auto review (`packages/experimental/auto-review`), also in headless mode |
| Plan mode | `/plan`, `exit_plan_mode` with human review | Same. The exit tool stays visible after the first entry; structured error codes |
| To-do list | `todo_write` | Opt-in stale-list reminder; parallel `in_progress` made a required setting |
| Team | Mailbox between subagents | Shared task board as a graph: owners, `blockedBy` edges, advisory write scopes; the mailbox is retired |
| Context | Compaction, pruner, spill | Simpler checkpoint handoff; images offloaded; spill keeps head and tail with a path and "use read or grep on this path" |
| Progress | None | `progress-updates`: one standard instruction |
| Deliverables | None | `present` tool and per-turn file changes |
| Memory | `AGENTS.md` files | Same, with a byte budget per chain. Search over earlier sessions is experimental and off by default |
| Jobs | Background commands | Completion notices wake an idle agent; optional cap on wake-ups in a row |

## Findings by area

### Goal planning

**What dsh does.** One goal per session, stored as events with a revision number. Each round
starts with a fixed prompt (`packages/goal/goal-round-driver/src/prompt.ts`):

> Continue working toward the objective in this same session. Treat the current workspace, tool
> results, and durable session state as authoritative; inspect them instead of assuming earlier
> narration is still current. Make concrete progress and verify the result. Before claiming
> completion, gather evidence that the whole objective is achieved …

The model itself decides "complete" or "blocked" with `update_goal`. The policy text says: mark
blocked only after the same condition held for at least three consecutive rounds; "difficulty,
uncertainty, or useful remaining work is not blocked". After a resume or a fork the goal is
disarmed, and a person must start it again. The round cap defaults to 256. There is no budget in
tokens or time.

**What iHub has.** G1: an isolated grader checks after each turn and answers met, not met or
impossible. Not met starts the next turn with the reason. G2 adds a token, time and tool-round
budget.

**What to take.**

- The rule against giving up early. Our grader could answer "impossible" after one hard turn and
  end the run as blocked. Its instructions now say that difficulty, a failed attempt, uncertainty
  or remaining work is "not met", not "impossible". Done on the G1 branch.
- "Inspect instead of assuming". The guidance after a failed check now asks the agent to check the
  current state with its tools instead of relying on earlier messages. Done on the G1 branch.
- Disarm on resume: **not** taken. dsh is a local tool and a restart means the person is back at
  the keyboard. An iHub run resumes on the server after a restart, inside its budget, and the user
  is often away. The budget of G2 bounds it.

### Critics and review

**What dsh does.** Auto review (`packages/experimental/auto-review/src/index.ts`) sends every tool
call, before it runs, to the agent's own model with a fixed policy. The answer is strict JSON with
a risk class and a decision:

- **low**: ordinary reads and writes in the project, analysis, tests, builds, and cleanup of what
  this session created. Always allowed.
- **medium**: deleting what existed before, production reads and writes, sending to outside
  systems, permission changes. Allowed only when a current user instruction names the action, the
  target and the scope.
- **high**: sending secrets or private data across a trust boundary. Always denied, even when the
  user asks.

The reviewer sees the history with a role for every item: user instruction, parent instruction,
constraint, checkpoint, fact. Only instructions can authorize; tool results are facts and never
authorize anything. A denial reaches the model as a tool error, "its body was not executed". The
reviewer costs one model request per tool call and has no cache and no retry.

**What iHub has.** A person approves tool calls that need approval. A scheduled or webhook run has
nobody to ask. Slice E PR 54 ("consent for unattended runs") is where this must be decided.

**What to take.** For unattended runs only, an optional "automatic review" approval policy, with
the three classes, the strict JSON, and the source roles. Tool results are facts, never
instructions: this is also the right defence against instructions planted in a document or a web
page. Review only the calls that would otherwise ask a person, not every call, because one model
request per call is expensive. Record each decision in the run log as an approval by "automatic
review" with the class. The taint gate stays person-only: automatic review never approves a call
the gate parks (`approvalSource: 'taint'`, a forced call or a `tainted_wake` call). It replaces
the ordinary approval only, never the scoped consent that PR 54 plans for tainted runs.

### Task planning

**What dsh does.** Two separate things:

- **Plan mode** is a review gate. The agent explores with every tool, writes the plan as Markdown,
  and the person approves it or sends it back with feedback ("Keep planning"). Plan mode does not
  restrict tools.
- **`todo_write`** is the agent's own working list. The model sends the whole list on every call
  (no item edits). Each item is a short text and `pending`, `in_progress` or `completed`. The list
  belongs to one agent. When the list has open items and has not changed for a number of steps, a
  reminder asks the model to reconcile it ("move finished work to completed as soon as it
  finishes … if tracking adds no value, clear the list"), and the reminder shows the current list.
- **Team task board**: tasks with owners and dependencies, shared across subagents. Its own limits
  note that nothing releases a task when its owner fails.

**What iHub has.** G4 plans a planned mode with `plan_set` and approval. A free-mode agent has no
list at all: in a goal run of many turns it has only the conversation to remember what is left.

**What to take.**

- **G1b `agent-todo-list`** (new): `todo_write` as in dsh, whole-list replacement, stored with the
  run, shown in the activity pane as a checklist, a reminder after 8 model steps without an update
  while items are open (dsh uses 64, but its steps are small coding steps). The goal grader sees
  the list as part of the conversation. It needs no approval, because it changes nothing outside
  the run.
- **G4** stays, and the dsh split confirms it: the approved plan is the contract, the to-do list
  is the agent's notebook. In planned mode the plan replaces the to-do list. Name the "Request
  changes" button so that it takes feedback text, as "Keep planning" does.
- The team board is out of scope until subagents run in parallel.

### Memory

**What dsh does.** No memory the agent writes. It loads `AGENTS.md` files (user-global and
project) within a byte budget, cutting the broader files first. Search over earlier sessions
exists as an experimental package that is off by default.

**What iHub has.** More, once the agent pull requests of slice E are merged (epic plan PRs 45 and
46, not on `main` yet): a memory per agent and user that the person edits on the Memory tab, loaded
into every run, and `search_chats` over the agent's own chats.

**What to take.** dsh is the counter-example: without a memory the agent can write to, every new
session starts from `AGENTS.md`. The next step for iHub is **memory proposals** (new PR after
slice E): a tool `memory_propose({ change, why })`, a pending proposal on the Memory tab as a
diff, accept or reject by the person whose memory it is. Each proposal names the agent and the
user whose memory it changes, and accepting it changes only that memory: one user's memory of an
agent never reaches another user. Not a direct write: a direct write lets one bad run, or one
planted instruction, change every later run. From dsh, take the byte budget: when the memory and
the instructions are too long, cut the broadest part first and say so.

### Scratchpads, spill and compaction

**What dsh does.** A tool result over the budget becomes a head and a tail with a notice: "Full
formatted result stored at: …. Use read with offset/limit, or grep this path to search within it."
Before summarizing, a pruner cuts oversized results to head, "middle pruned" and tail without a
model call. Compaction writes a summary that replaces a range for the model while the full log
stays. The checkpoint sits between two log events (`compaction/start`, `compaction/end`), so a
crash in between is visible.

**What iHub has.** The findings digest with `recall_tool_result` (with pages by offset). The
compaction checkpoint in the chat comes with G-pre (#4464, not merged yet); until then recall
reads only the run's own archive. G2 depends on G-pre and must not assume it has shipped.

**What to take.**

- A `pattern` argument for `recall_tool_result`: return only the lines that match, with a little
  context. Long search results and documents are where an agent needs grep rather than pages. A
  small change; fits G2.
- G2's handover note should be written as a compaction checkpoint of the chat, not as a separate
  text, so that the next run reads it the same way as any condensed history.

### Progress and deliverables

**What dsh does.** A fixed instruction: "Send the user a 1–2 sentence update before starting and
at natural checkpoints so they can follow along. Say what you just found or finished, and what
you're doing next." The `present` tool names the final files, and the UI lists them at the end.

**What to take.** The progress instruction for goal runs (G1b). A "Results" block in the plan view
(G6) that lists the artifacts the run created; iHub already has chat artifacts, so no new tool.

## What iHub already does better

- An **independent grader** decides "done" (G1). dsh trusts the model's own claim and lists
  "No independent evaluator" as a known limit.
- A **budget** in tokens, time and tool rounds (G2). dsh has only a round cap and lists
  "Round cap, not resource budget" as a known limit.
- **Memory** the owner curates, and search over earlier chats.
- **Multi-user server**: rights of the user per run, groups, audit. dsh is single-user.

## Changes to the plan

| PR | Change |
| --- | --- |
| G1 (#4465) | Done: grader rule against an early "impossible"; guidance to check the current state |
| **G1b** `agent-todo-list` (new) | `todo_write` with whole-list replacement, checklist in the activity pane, stale reminder after 8 steps, progress-update instruction in goal runs |
| G2 | Handover note as a compaction checkpoint; `pattern` for `recall_tool_result`; a stable end code per limit (`budget_tokens`, `budget_time`, `budget_rounds`, `continuations`) |
| G4 | "Request changes" takes feedback text; in planned mode the plan replaces the to-do list |
| G6 | The to-do list (free mode) or the plan (planned mode) in the same pane; a Results block with the run's artifacts |
| G8 | Tasks that test the new rules: a goal that is hard but possible must not end blocked |
| Slice E 54 | "Automatic review" approval policy for unattended runs, with the dsh risk classes and source roles |
| **New, after slice E** | Memory proposals: the agent proposes, the owner accepts |

## What not to take

- **Disarm on resume.** Right for a local tool, wrong for a server run with a budget.
- **The model marks its own goal complete.** The grader stays.
- **A review of every tool call.** One extra model request per call; review only calls that would
  ask a person.
- **The plugin framework.** Same conclusion as in August.

## Sources

All paths are in `deepseek-ai/deepseek-harness` at `dsh-v0.3.0-rc.4`.

- `packages/goal/goal/README.md`, `packages/goal/tool-goal/src/index.ts`,
  `packages/goal/goal-round-driver/src/prompt.ts`
- `packages/experimental/auto-review/README.md`, `packages/experimental/auto-review/src/index.ts`
- `packages/plan/plan-mode/README.md`, `packages/todo/tool-todo/README.md`,
  `packages/todo/tool-todo/src/reminder.ts`
- `packages/team/agent-team/README.md`, `docs/subsystems/agent-team.md`
- `packages/spill/spill-policy/README.md`, `packages/compaction/compaction/README.md`,
  `packages/compaction/compaction-tool-result-pruner/README.md`
- `packages/context/progress-updates/README.md`, `packages/context/agent-instructions/README.md`
- `packages/deliverables/tool-present/README.md`, `packages/jobs/tool-jobs/README.md`,
  `packages/experimental/session-search/README.md`
