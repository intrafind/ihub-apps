---
description: "Let an app hand parts of a task to sub-agents that read on their own and report back to the chat, and set how many it may start."
audience: admin
type: how-to
adminPage: /admin/features
---

# Sub-agents

> **Preview.** Sub-agents are off until an admin switches on **Admin → Features → Sub-agents** (`subAgents`).

A sub-agent does one part of a task for a chat on its own and reports back. The model of the chat
decides when to hand work to one: for research that takes many steps or reads a lot, so that only the
result comes back into the chat. It can start several sub-agents in the same step; they work side by
side when read-only tool calls may run side by side (see below), and the answer waits for their
reports.

## What a sub-agent can do

- It only reads. It gets the tools of the chat that are trusted reads: a search, a page reader, an
  integration action that an admin or its definition declares as a read. It never gets a tool that
  writes, sends or creates something, or a tool that only a remote server calls read-only.
- It can ask you a short question, when the chat can ask questions (see below).
- It never gets a tool the chat does not have.
- It cannot start a sub-agent of its own.
- It starts with no knowledge of the chat. It gets the task, the context the model writes for it,
  and the text of up to five files of the chat that the model names. A file you cannot read is
  refused.
- It uses the model of the chat.
- It searches the web when the chat has web search on, with the same search and page reader.
- It can use the skills of the app: it sees the list of skills you may use and loads one when the
  task needs it.
- It follows its own instructions instead of the app's prompt, so it always ends with a report. It
  still gets what iHub adds to every app: the current date, the context an admin sets for all apps
  ([`globalPromptVariables.context`](platform.md#globalpromptvariables)), and the app's linked
  knowledge.

## Turn it on

1. Open **Admin → Features** and switch on **Sub-agents**.
2. Open an app in **Admin → Apps**. Under **Knowledge**, set **Delegation to sub-agents**:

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
**Sub-agents**. It is on: iHub decides whether a task needs sub-agents.

- **Off** means no sub-agent starts in this chat, from your next message on. A chip under the message
  box says **No sub-agents**; click it to switch them on again. The chat remembers the switch.
- **To ask for sub-agents**, say so in your message, for example "use sub-agents for this". iHub then
  uses them where the task allows and the limits permit.

For developers: the chat request takes `subAgentsEnabled` (boolean). `false` is stored with the chat
and holds until a request sends `true`. The server then does not offer the `delegate` tool to the
answer, whatever the app allows.

While sub-agents work, the Stop button says how many it stops with the answer: **Stop answer and 2
sub-agents**. Sub-agents started in the same step work side by side when **Admin → Features → Read-only tool
calls side by side** (`parallelToolCalls`) is on; otherwise one after the other.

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
  arrive together start one answer: **Started because 3 sub-agents finished**.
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

While the answer runs in the chat, a sub-agent can ask you a question or ask you to approve a call of
a read tool whose approval mode is **Always**. Its card shows in the chat, under the answer:

- The card says it comes from a sub-agent and names its task, the app, and that it acts as you, with
  your rights. Text the sub-agent wrote is in a box labelled **Written by the sub-agent**.
- When several sub-agents ask at once, all cards stay visible, in the order they came ("1 of 3"). A
  chip beside the message box says how many wait, and **Show** brings the cards into view.
- Your answer goes only to the sub-agent that asked. The others, and the answer, keep waiting for
  theirs. There is no button to approve all.
- **Approve & allow for this chat** is not offered on a sub-agent's card, and tools you allowed for the
  chat still ask when a sub-agent calls them.
- A sub-agent is told never to ask for a password or another secret, and its card has no hidden
  input. Do not type a secret into a sub-agent's question.
- While a sub-agent waits for you, its time and the answer's time stand still, and it does not count
  as working against `maxConcurrentPerUser`.
- You have 15 minutes to answer. After that, or when you stop the answer, the sub-agent goes on without
  your answer and says so in its report.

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

## For operators and auditors

- **Metrics.** iHub counts the sub-agents that started, the calls that started none and why, and
  how each sub-agent ended and how long it ran. See [Telemetry → Metrics](telemetry.md#metrics):
  `ihub.subagents.started`, `ihub.subagents.refused`, `ihub.subagents.ended` and
  `ihub.subagents.duration`.
- **Admin → Runs.** A run that started sub-agents says how many, and its details list them with
  state, start, end, reason and tokens, never the task, the report or the steps. An administrator
  can stop a sub-agent that works in the background there. See
  [Background runs → The Runs page](background-runs.md#the-runs-page).
- **After a restart.** The log line "A sub-agent that a restart ended was reported to its chat"
  names each lost sub-agent by its run. It counts in `ihub.subagents.ended` as `stopped`.
- **Audit log.** **Admin → Audit Log** has an entry when a sub-agent starts, when a call starts
  none, and when someone stops a sub-agent in the background, the person it works for or an
  administrator. The entry names the person, the app
  and the runs. It never holds the task, the title or a file name.

## Not yet available

- A sub-agent that is still working when the server restarts is not continued: the answer ends as
  any answer does at a restart. A background sub-agent is not continued either; its chat gets a
  report that says so (see [When the server restarts](#when-the-server-restarts)).
- The Notifications page lists only the sub-agents that work in the server that answers the page.
- An app as a sub-agent comes in a later version.
