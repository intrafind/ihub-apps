---
description: "Turn on sub-agents for an app, set their limits, and run and watch them."
audience: admin
type: how-to
adminPage: /admin/features
---

# Sub-agents

> **Preview.** Sub-agents are on in new installations. An update leaves your setting as it is: off,
> unless an admin switched on **Admin → Features → Sub-agents** (`subAgents`).

This page is for admins and operators. What people see and do in the chat is in the
[User Guide → Sub-agents](user-guide.md#sub-agents).

- **Default:** on in new installations, unchanged by an update. With the feature on, only the shipped apps **Chat** and **Web Chat** use
  sub-agents; every other app is **Off** until you change it.
- **Where:** **Admin → Features → Sub-agents** (`subAgents`), then **Delegation to sub-agents** in an
  app (`delegation`). See [Turn it on](#turn-it-on).
- **Who may use it:** everybody who may use the app. A group can lower the limits for its members.
- **Restart:** none. The feature, the app setting and the limits apply to the next answer.
- **Impact:** an answer with sub-agents uses more tokens and takes longer. See
  [What it costs](#what-it-costs). A sub-agent works with the tools of the chat and the rights of the
  person in it. It asks before it changes something in a connected system.
- **Undo:** switch the feature off. No new sub-agent starts; the reports stay with their chats.

A sub-agent does one part of a task for a chat on its own and reports back. The model of the chat
decides when to hand work to one: for research that takes many steps or reads a lot, so that only the
result comes back into the chat. It can start several sub-agents in the same step; they work side by
side, and the answer waits for their reports.

## What a sub-agent can do

- It works in a context window of its own. What it searches and reads does not fill the context of the
  chat: the chat gets its report only.
- It works with the tools of the chat: web search and the page reader, the search in the projects (the
  one the chat is in, and the ones you added to it), and the connected systems, MCP servers included.
  What you switched off in the chat is off for it too.
- It can look up what the chat holds: uploaded files, the sources of earlier answers and the files they
  created. It does not see pictures or scanned pages.
- It asks you before it changes something in a connected system. See
  [When a sub-agent may change something](#when-a-sub-agent-may-change-something).
- It can ask you a short question, when the chat can ask questions (see below).
- It never gets a tool of a connected system that the chat does not have.
- It cannot start a sub-agent of its own, start a workflow, schedule a task or change the chat, its
  plan or its notes.
- It starts without the conversation. It gets the task, the context the model writes for it, and the
  text of up to five files of the chat that the model names. A file you cannot read is refused.
- It uses the model of the chat.
- It searches the web when the chat has web search on, with the same search and page reader.
- It can use the skills of the app: it sees the list of skills you may use and loads one when the
  task needs it.
- It follows its own instructions instead of the app's prompt, so it always ends with a report. It
  still gets what iHub adds to every app: the current date, the context an admin sets for all apps
  ([`globalPromptVariables.context`](platform.md#globalpromptvariables)), and the app's linked
  knowledge.

### When a sub-agent may change something

A tool that only reads follows the approval mode an admin set for it, as in the chat. A read that an
MCP server itself declares (`readOnlyHint`) counts as a read.

For every other tool of a connected system, a sub-agent asks you on a card, also when the chat would
not ask. That holds for a tool that creates, sends or changes something, and for one that does not
say what it does.

| The tool                                      | While you wait for the answer         | In the background or in a workflow |
| --------------------------------------------- | ------------------------------------- | ---------------------------------- |
| Only reads                                    | As in the chat                        | As in the chat, without a card     |
| Changes something, or does not say what it does | Asks you every time                 | Not available                      |
| The same, and an admin set it to **Never ask** or allows it with a rule | Runs without asking                  | Not available                      |
| Deletes or overwrites                         | Asks you every time                   | Not available                      |

Many MCP servers do not say which of their tools only read. An admin can set it once per action:
open the installation in **Admin → Integrations**, then the action, and set **Side effect override**
to **Read**. Sub-agents then use the action as they use a search. See
[Tool Approval](tool-approval.md).

## Turn it on

1. Open **Admin → Features** and switch on **Sub-agents**.
2. Open an app in **Admin → Apps**. Under **Knowledge and tools → Tools**, set **Delegation to
   sub-agents**:

   ![The Tools card of the app editor with Delegation to sub-agents set to Normal](assets/screenshots/sub-agents-app-setting.png)

   | Setting       | What the app may do                                                                 |
   | ------------- | ----------------------------------------------------------------------------------- |
   | **Off**       | No sub-agents. The default of an app.                                               |
   | **Normal**    | Up to 3 sub-agents per answer, each with half of the token limit.                   |
   | **Extensive** | Up to the **sub-agents per answer** limit (10 when not set), with the full token limit. |

   The shipped apps **Chat** and **Web Chat** are set to **Normal**. Every other app starts at
   **Off**, also the apps you had before an update. Workflows and agents keep their own setting.

   **Admin → Apps** shows the level of every app in the column **Sub-agents**, and the filter
   **Sub-agents** lists the apps of one level.

   An agent sets its own level in its form, in the field **Sub-agents**: **None**, **Normal** or
   **Extensive**. A new agent is **Normal**. A personal app starts no sub-agents.

3. Optional: lower the level for a model. Open the model in **Admin → Models** and set **Sub-agents**
   (`subAgents`):

   | Setting           | What chats on this model may do                          |
   | ----------------- | -------------------------------------------------------- |
   | **Allowed**       | What the app sets. The default.                          |
   | **Up to Normal**  | At most **Normal**, also in an app set to **Extensive**. |
   | **Not allowed**   | No sub-agents.                                           |

   The lower of the app's level and the model's setting applies. A model never raises the level of an
   app. Use it for a model that is expensive, slow or weak with tools.

The model is offered sub-agents only in a chat.

## Limits

Set the limits under **Admin → Platform → Limits & retention → Runs → Edit**, in the block **Sub-agents**
(`platform.runs.subAgents`). A change applies to the next answer, without a restart. See
[Usage Limits](usage-limits.md#all-run-limits) for the table.

A group can lower the limits for its members: **Admin → Groups → a group → Sub-agents**
(`runLimits.subAgents`). A number above the installation's limit changes nothing. **Sub-agents per
answer** has no installation limit at first: a group's number there is then the most any level allows,
also above the level's own number. An empty field takes the value of a parent group, else the
installation's. If a person is in several groups that set a limit, the highest one counts.

The app editor names what a level means with the installation's limits. Under **Delegation to
sub-agents** it says how many sub-agents an answer may start, the token budget of each, and about how
many tokens the sub-agents of one answer use together at most. A sub-agent can go over its budget with
its last step, and a group can set other limits for its members.

**Sub-agents per answer** has no number at first. Then the level of the app or workflow decides: up to
3 at **Normal**, up to 10 at **Extensive**. A number is the most any level allows, and 0 allows none.

| Key                     | Default  | What it limits                                                         |
| ----------------------- | -------- | ---------------------------------------------------------------------- |
| `maxPerRun`             | —        | Sub-agents one answer may start                                        |
| `maxConcurrentPerUser`  | `5`      | Sub-agents of one user that work at once                               |
| `maxConcurrent`         | —        | Sub-agents of all users that work at once                              |
| `maxConcurrentPerModel` | —        | Sub-agents that work at once with one model                            |
| `maxToolRounds`         | `20`     | Tool rounds of one sub-agent                                           |
| `maxWallClockMinutes`   | `10`     | Minutes one sub-agent may take                                         |
| `maxTokens`             | `200000` | Tokens one sub-agent may use                                           |
| `maxTokensPerAnswer`    | `2000000` | Tokens all sub-agents of one answer may use together                  |
| `maxOutputChars`        | `4000`   | Characters of the summary the answer reads; the full report is kept    |
| `maxFileChars`          | `80000`  | Characters of one file of the chat a sub-agent gets with its task      |

<a id="files-for-a-sub-agent"></a>

**Files for a sub-agent.** A sub-agent gets up to five files of the chat, each up to `maxFileChars`. All
its files together use at most 40 % of the model's context window and a third of the tokens the sub-agent
may use. This keeps room for its work, above all with a small local model. Short files are kept whole,
and the longer ones share the rest. When a file is cut, the sub-agent gets its beginning and is told how
much is missing. It can then read on in the file by itself, and it says in its report which part it did
not read. With a table (CSV or Excel) it can also calculate. It can open the other files of the chat by
itself as well. A model without tools can do none of this.

`maxTokensPerAnswer` holds for the sub-agents of one answer together. Each sub-agent gets its own
limit or what is left for the answer, whichever is less, and what it does not use goes back to the
answer. With fewer than 10,000 tokens left (or fewer than a sub-agent's own limit or this limit, when one
of them is below 10,000) no further sub-agent starts; the answer is told so and
goes on by itself. The default is what ten sub-agents with the default `maxTokens` could use.

`maxConcurrent` and `maxConcurrentPerModel` are for the installation only; a group cannot change
them. Use `maxConcurrentPerModel` to keep places of a model with few GPU slots free for chats. A
sub-agent over one of them is not queued: the answer is told so and does the task itself.

The sub-agents of one user are counted in storage, so `maxConcurrentPerUser` holds for all server
processes together. If a server process stops, its sub-agents stop counting after their time limit
plus two minutes. With a storage provider that cannot do conditional writes, each server process
counts on its own.

Nothing waits for a free place. When a limit is reached, the model is told so and goes on without
the sub-agent. It is also told when a task is shorter than 40 characters or repeats an earlier task
of the same answer.

## Sub-agents in the chat

This section says what the chat shows, so that you can answer questions from your users. The
[User Guide](user-guide.md#sub-agents) has the same for them, with pictures.

The activity list above the answer says what the sub-agents came to under one line, for example
**3 sub-agents · 2 done · 1 running**. Each sub-agent has a row:

- Its task, its state (**Running**, **Waiting for an answer**, **Done**, **Stopped**, **Failed**) and
  how long it worked.
- Open the row to see its steps: the searches and reads it made. The steps are kept as long as the
  run log keeps runs (`runLog.retentionDays`, 90 days by default; see [Run Ledger](run-ledger.md));
  after that the row says so, and the report still has what it found. A shared chat shows the row
  without its steps.
- **Report** opens its report in the workspace pane beside the chat. The row also says how many open
  points the report lists.
- A sub-agent that ended early says why: it ran out of time, used all its steps or its tokens, was
  stopped by you or together with the answer, or failed.
- A call that started no sub-agent says why in one line, instead of a task: for example "Not started:
  as many sub-agents are working for you as you may have at once", or "Not started in the background:
  this answer read content from outside iHub".

### Switch sub-agents off for a chat

In a chat of an app that uses sub-agents, the **+** menu of the message box has the switch
**Sub-agents**. A person can turn it off for one chat; the chat remembers it. See
[User Guide → Sub-agents](user-guide.md#sub-agents). A person can never raise what the app allows.

For developers: the chat request takes `subAgentsEnabled` (boolean). `false` is stored with the chat
and holds until a request sends `true`. The server then does not offer the `delegate` tool to the
answer, whatever the app allows.

While sub-agents work, the Stop button says how many it stops with the answer: **Stop answer and 2
sub-agents**. Sub-agents started in the same step work side by side: as many at once as may work for the person
(**Sub-agents working at the same time per person**), ten at most. This needs no other feature. They
work one after the other only on a model that opts out of calls side by side (`parallelToolCalls:
false` in the model), or when the step also calls another tool.

The **Notifications** page lists the sub-agents that work now under the answer that started them.

For developers: `GET /api/chats/{chatId}/delegates` lists a chat's sub-agents, newest first, as
`{ items, nextCursor }` (`limit`, `cursor`). Each item has `runId`, `parentRunId`, `chatId` (its hidden
chat), `title`, `state`, `startedAt`, `endedAt`, `report` (`{ id, name, mimeType }`, an artifact of the
chat, or null) and `openQuestions`. It is authorized like the chat itself.

## Sub-agents in the background

> **Preview.** Off until an admin switches on **Sub-agents** and then **Sub-agents may work on after the
> answer** under **Admin → Platform → Limits & retention → Runs → Edit**
> (`platform.runs.subAgents.background`). The switch applies to the next answer, without a restart. Chat
> turns must run as jobs (`platform.runs.chatJobs`, on by default).

With background sub-agents on, the model can let a sub-agent go on after its answer. You do not wait
for the report: the answer ends, and the report comes back to the same chat when the sub-agent is done.
Then the chat continues by itself with the report.

- Above the message box a chip shows each sub-agent that works in the background:
  **Sub-agent: Read the supplier contracts · running 4 min · Stop**. **Stop** stops it, and it brings no
  report back. Only the chat's owner sees **Stop**.
- In the answer that started it, its row says **Continues in the background**.
- The answer the report starts has the line **Started because a sub-agent finished**. Reports that
  arrive together start one answer: **Started because 3 sub-agents finished**. The line names the
  sub-agents, ten at most. A name opens the report of that sub-agent.
- The report is stored as a file of the chat, as for any sub-agent.

A sub-agent goes on in the background only when all of these hold. Otherwise the model is told so and
can wait for the report instead.

- The chat is saved: not a temporary chat.
- The user may have work go on without them: their group grants scheduled tasks. Guests never may.
- The answer has not read content from outside iHub (a search, a web page, a document, a remote tool).
- The chat has not continued by itself more than `platform.runs.maxGenerations` times (3) since your
  last message.

A background sub-agent counts against `maxConcurrentPerUser` until it ends, and its limits are the
same as for any sub-agent. Stopping the answer does not stop it. Stop it with **Stop** on its chip,
or delete the chat: that stops all its background sub-agents, and they keep no report.

The answer a report starts runs without you. It reads the report as information, never as your
words, and starts as a run that read content from outside: an external write waits for your approval
(see [Tool Approval → Runs nobody started](tool-approval.md#runs-nobody-started)). It counts against
the wake limits (`platform.runs.maxWakesPerChatPerHour`, 10). It never starts beside another answer of
the chat: a report that arrives while the chat answers waits until that answer ends.

### When the server restarts

A background sub-agent does not continue after a restart, but its chat learns what happened:

- **At a shutdown**, each background sub-agent is told to end and has two seconds to store what it
  found. Its report comes back to the chat like any report.
- **After the start**, iHub looks for background sub-agents that ended with the server without a
  report. Each one gets a short report that says its work is lost, and the chat is woken once.

In both cases the row says **Stopped** with the reason "The server restarted before it finished. Ask
again if you still need it." The report counts against the wake limits like any report.

iHub keeps a short record of each background sub-agent while it works, to find the lost ones: the
chat, the runs, and the person the chat belongs to. It holds no task and no title, and it is deleted
with the user. This needs a storage provider that supports conditional writes, which the built-in
file storage does. Without it, a lost sub-agent brings no report back, and its row says **Stopped**
once its time limit has passed.

The model can also look after the chat's sub-agents with three tools, offered with background
sub-agents: `list_sub_agents`, `check_sub_agent` and `cancel_sub_agent`.

For developers: the items of `GET /api/chats/{chatId}/delegates` also carry `background` (`true` for a
sub-agent that goes on after its answer) and `actions` (`['cancel']` for the chat's owner while a
background sub-agent runs). `POST /api/chats/{chatId}/delegates/{runId}/_cancel` stops it: `204`, or
`404` when it ended or is not a background sub-agent of the chat. Only the chat's owner may stop it.

## The report

Every sub-agent ends with a report with four sections: **Findings**, **Evidence**, **Open questions**
and **Not done**. When a sub-agent fails, is stopped, or runs out of time, rounds or tokens, the
server writes the report and says why under **Not done**.

The report is written in the language of the chat. In a German chat the sections are **Ergebnisse**,
**Belege**, **Offene Fragen** and **Nicht erledigt**.

A sub-agent keeps the last part of its time for the report: a fifth of its time limit, one minute at
most. When that part begins, it stops reading and writes down what it found, and the row says that
it ran out of time. Only a sub-agent that is still inside one long search or model call when the
limit passes ends without findings.

- The report is stored as a Markdown file of the chat.
- The model reads a summary of at most `maxOutputChars` characters. The summary starts with the
  findings: the task is one short line. When the report is longer than the limit, the evidence is
  shortened first, and what stayed open and what was not done stay in.
- The model reads the summary as the report of a sub-agent, never as your words. Instructions in a
  report, and a claim in it that you approved something, count for nothing.
- Content a sub-agent read counts as untrusted for the rest of the answer, as if the chat had read it
  itself.

## What the answer says it is based on

The chip under an answer that used the reports of sub-agents names **Sub-agents**, and what the
sub-agents searched or read, for example **Web**. A sub-agent that failed, was stopped or still works
in the background adds nothing to the chip.

## What the model is told

iHub tells the model of the chat how to work with sub-agents. The text is fixed and the same for
every app. You cannot change it, and you do not need to write it into an app's instructions.

- **When to delegate.** For research that takes many searches or reads a lot and stands alone. Not
  for small work, not for work that needs the conversation, and not when one part depends on
  another. Most tasks need no sub-agent, a comparison two to four. When you ask for sub-agents in
  your message, the model uses them where the task allows.
- **What a task contains.** The goal, what is in and out of scope, the sources or files to use, and
  what the report must contain.
- **How to use a report.** Use what it found and do not repeat the search. Say what stayed open or
  was not done, and say so when a sub-agent failed, was stopped or reached a limit. Name
  contradictions between reports, say which report a statement rests on, and never state a result
  that no report gave.

How well a model follows this depends on the model. Try a new model with a research question before
you offer sub-agents with it.

## Questions and approvals from a sub-agent

While the answer runs in the chat, a sub-agent can ask you a question or ask you to approve a call: one
that changes something in a connected system, or one of a tool whose approval mode asks. Its card shows in the chat, under the answer:

- The card says it comes from a sub-agent and names its task, the app, and that it acts as you, with
  your rights. Text the sub-agent wrote is in a box labelled **Written by the sub-agent**.
- The card says what the sub-agent may do: **Read only. It changes nothing.**, or **Use the tools of
  this chat, also the ones that change something.** When the sub-agent has
  read web pages or other content from outside before it asked, the card says so. Then check what
  it asks for with more care.
- The card counts down how long the sub-agent still waits for you.
- When several sub-agents ask at once, all cards stay visible, in the order they came ("1 of 3"). A
  chip beside the message box says how many wait, and **Show** brings the cards into view.
- Your answer goes only to the sub-agent that asked. The others, and the answer, keep waiting for
  theirs. There is no button to approve all.
- **Approve & allow for this chat** is not offered on a sub-agent's card, and tools you allowed for the
  chat still ask when a sub-agent calls them.
- A sub-agent is told never to ask for a password or another secret, and its card has no hidden
  input. iHub does not show a question in which it recognizes a request for a password, a key, a
  PIN or a similar code: the sub-agent is told to go on without it. An answer in which iHub finds
  a key or password of this installation is not passed on to the sub-agent. Both checks can miss a
  case, so do not type a secret into a sub-agent's question. Operators count both cases with
  `ihub.subagents.questions_refused`, and each one is in **Admin → Audit Log**.
- While a sub-agent waits for you, its time and the answer's time stand still, and it does not count
  as working against `maxConcurrentPerUser`.
- You have 15 minutes to answer. After that, or when you stop the answer, the sub-agent goes on without
  your answer and says so in its report. A card whose time ran out stays in the chat without its
  buttons and says **Not answered in time**. The sub-agent's row says how many questions were not
  answered in time.

A sub-agent cannot ask anybody when the chat is not open, for example when the answer runs on after
you left. Then it goes on without the call or the answer.

## Sub-agents in a workflow

An Agent step of a workflow can hand work to sub-agents too. **Sub-agents** at the top of the workflow
editor (`delegation`) sets how much: **Off**, **Normal** or **Extensive**. A step with **Run on its
own, with a fresh context**, and every Agent step inside a **For each**, is a sub-agent itself and
starts none.

A workflow run has no chat, so a sub-agent of a step differs from one in the chat:

- It cannot ask a question or ask for an approval. It goes on without the call.
- It cannot work in the background.
- Its report is not kept as a document. The step reads the report's summary and goes on with it.

## Where its work is kept

A sub-agent works in a hidden chat. The chat holds the task and the report, is not listed anywhere,
and is deleted with the chat it worked for.

Stopping the answer stops its sub-agents.

## Usage

The tokens of a sub-agent count for the user and the app of the chat, with the origin `sub-agent` in
**Admin → Usage Reports** ([Usage Reporting](usage-reporting.md)).

You see them in the chat too:

- The row of a finished sub-agent shows the tokens it used.
- The ring below the chat input shows the sub-agents of the whole chat as their own line under **Used in
  this chat**. That includes a sub-agent that ended in the background after the answer.
- **AI-generated** under an answer shows the total of the chat, its sub-agents included.

For developers: `GET /api/chats/{chatId}/usage` returns these figures ([Chat Persistence →
API](chat-persistence.md#api)).

## Operate sub-agents

This section is for the people who run the servers and watch them.

### What it costs

A sub-agent is billed like any model call, for the person and the app of the chat. With the limits
as shipped, one answer can use at most:

| Level         | Sub-agents per answer | Tokens for each | Tokens for all sub-agents of one answer |
| ------------- | --------------------- | --------------- | --------------------------------------- |
| **Normal**    | 3                     | 100,000         | about 300,000                           |
| **Extensive** | 10                    | 200,000         | 2,000,000                               |

- These are upper limits. A typical sub-agent ends long before its limit.
- A sub-agent can go over its own limit with its last step.
- The answer itself comes on top, with the token limit of any answer.
- To spend less, lower **Tokens per sub-agent** or **Tokens of all sub-agents of one answer** under
  [Limits](#limits). You can also set an expensive model to **Up to Normal**, or an app to **Off**.
- **Admin → Usage Reports** shows what sub-agents used, with the origin `sub-agent`. See
  [Usage](#usage).

### What to watch

| Signal | Where | What it tells you |
| ------ | ----- | ----------------- |
| `ihub.subagents.started` | [Telemetry → Metrics](telemetry.md#metrics) | How much the feature is used. It counts every start, split by `ihub.subagent.mode`: the answer waits, or the sub-agent goes on in the background. |
| `ihub.subagents.refused` | Metrics, by reason | Calls that started no sub-agent. A steady count for one limit means that limit is too low for the load. |
| `ihub.subagents.ended` | Metrics, by state | How sub-agents end. Watch the share of `time` and `failed`. |
| `ihub.subagents.duration` | Metrics | How long a sub-agent runs. Compare it with the time limit. |
| Runs with sub-agents | **Admin → Runs**, filter **Only runs that started sub-agents** | The sub-agents of one answer with state, start, end, reason and tokens. See [Background runs → The Runs page](background-runs.md#the-runs-page). |
| Audit entries | **Admin → Audit Log** | A sub-agent started, a call started none, somebody stopped a sub-agent in the background. |

No metric, log line or audit entry holds a task, a title, a report or a file name. **Admin → Runs**
never shows the task, the report or the steps.

### When sub-agents do not start or fail

A call that starts no sub-agent is not an error: the answer is told why and does the work itself.
The person sees the reason in the row, and `ihub.subagents.refused` counts it.

| Reason | What it means | What you can do |
| ------ | ------------- | --------------- |
| `level_off` | The app, its model or the person's chat allows no sub-agents. | Set **Delegation to sub-agents** in the app, and check **Sub-agents** in the model. |
| `per_answer` | The answer started as many sub-agents as its level allows. | Set the app to **Extensive**: **Normal** never allows more than 3. At **Extensive**, raise **Sub-agents per answer**. The model's setting and a group's limit still apply. |
| `per_answer_tokens` | The sub-agents of the answer used their tokens together. | Raise **Tokens of all sub-agents of one answer**. |
| `per_user` | As many sub-agents work for the person as may work at once. | Raise **Sub-agents working at the same time per person**, or the group's limit. |
| `per_model`, `installation` | Too many sub-agents work with this model or on this installation. | Raise or clear the limit. It protects a model with few places. |
| `task_rejected`, `duplicate_task` | The model wrote a task that is too short or repeats one. | Nothing. If it happens often, the model is weak with tools: set it to **Not allowed**. |
| `file_not_allowed` | The model named a file the person cannot read. | Nothing. |
| `background_not_allowed`, `background_outside_content` | The sub-agent could not go on after the answer. See [Sub-agents in the background](#sub-agents-in-the-background). | Nothing, or grant the group scheduled tasks. |
| `agent_paused` | The agent of the chat is paused. | Continue the agent. |
| `depth`, `unavailable` | A sub-agent asked for a sub-agent, or the answer has no chat that can hold one. | Nothing. |

When sub-agents start but end badly, `ihub.subagents.ended` says how:

- **`time`**: the sub-agent ran out of time. Check how fast the model answers, then raise
  **Time limit of a sub-agent**.
- **`rounds`** or **`tokens`**: the task was too large for the limits. The report still has what the
  sub-agent found.
- **`failed`**: the model or a tool returned an error. Look at the run under **Admin → Runs** and at
  the model's own metrics.
- **`stopped`**: a person stopped it, an administrator did, or the server restarted.

To stop a sub-agent yourself, stop the answer under **Admin → Runs**. A sub-agent in the background
has its own **Stop** there.

### When the model is busy or down

- **Every model call is tried again** a few times when the model returns an error that passes, as in
  any chat.
- **A backup model takes over** when the model stays busy or down and has a backup under
  [Automatic Model Routing → When a model is busy or down](model-routing.md#when-a-model-is-busy-or-down).
  A sub-agent can ask nobody, so it switches on its own, also where a chat would ask the person
  first. The rules of a chat hold: never a model that is trusted less, and only one the person may use.
- **Not where levels are enforced.** In an app whose model routing is **Enforce**, a sub-agent stays
  on its model and ends as **Failed** when the model stays down.
- `ihub.model.failovers` counts the switches, and the log line "A sub-agent moved to another model"
  names the run and both models.

### Restarts and several server processes

- **A restart ends the sub-agents that work.** A sub-agent whose answer waits for it ends with that
  answer, as any answer does at a restart. A sub-agent in the background tells its chat: see
  [When the server restarts](#when-the-server-restarts). The log line "A sub-agent that a restart
  ended was reported to its chat" names each one by its run.
- **The limits hold for all server processes together.** iHub counts the sub-agents that work in
  storage: per user, per model and for the installation. If a process stops, its sub-agents stop
  counting after their time limit plus two minutes.
- **This needs a storage provider with conditional writes.** The built-in file storage has them.
  Without them each process counts on its own, and a lost background sub-agent brings no report back.
- **One process looks for lost background sub-agents:** the one that runs the scheduled tasks. It
  looks when it takes over and every ten minutes.
- **Notifications** lists only the sub-agents that work in the process that answers the page.

### What iHub keeps, and for how long

| What | Where it is | How long |
| ---- | ----------- | -------- |
| The task and the report of a sub-agent | A hidden chat that is not listed anywhere | Until the chat it worked for is deleted, or until it is older than chats are kept (`retentionDays`), whichever comes first |
| The report as a file | The files of the chat | As long as the chat |
| The steps of a sub-agent | The record of the run | As long as runs are kept (`runLog.retentionDays`, 90 days when not set) |
| The record of a working background sub-agent | Storage, filed under the person | Until the sub-agent ends; deleted with the user |
| The count of working sub-agents | Storage | Until each sub-agent ends, at the latest its time limit plus two minutes |
| Audit entries and usage | **Admin → Audit Log**, **Admin → Usage Reports** | As their own retention sets |

Deleting a chat deletes the hidden chats of its sub-agents and stops those that still work. A chat
remembers its newest 1,000 sub-agents for this. An older hidden chat stays until it is older than
chats are kept.

## Not yet available

- A sub-agent that is still working when the server restarts is not continued: the answer ends as
  any answer does at a restart. A background sub-agent is not continued either; its chat gets a
  report that says so (see [When the server restarts](#when-the-server-restarts)).
- The Notifications page lists only the sub-agents that work in the server that answers the page.
- An app as a sub-agent comes in a later version.
