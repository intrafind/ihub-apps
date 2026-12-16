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

## Turn it on

1. Open **Admin → Features** and switch on **Sub-agents**.
2. Open an app in **Admin → Apps**. Under **Knowledge**, set **Delegation to sub-agents**:

   | Setting       | What the app may do                                                                 |
   | ------------- | ----------------------------------------------------------------------------------- |
   | **Off**       | No sub-agents.                                                                      |
   | **Normal**    | Up to 3 sub-agents per answer, each with half of the token limit. The default.      |
   | **Extensive** | Up to the **sub-agents per answer** limit (10 when not set), with the full token limit. |

The model is offered sub-agents only in a chat.

## Limits

The limits are in `platform.runs.subAgents` and can be lowered per group (`runLimits.subAgents`). See
[Usage Limits](usage-limits.md#all-run-limits) for the table.

| Key                     | Default  | What it limits                                                         |
| ----------------------- | -------- | ---------------------------------------------------------------------- |
| `maxPerRun`             | —        | Sub-agents one answer may start                                        |
| `maxConcurrentPerUser`  | `5`      | Sub-agents of one user that work at once                               |
| `maxToolRounds`         | `20`     | Tool rounds of one sub-agent                                           |
| `maxWallClockMinutes`   | `10`     | Minutes one sub-agent may take                                         |
| `maxTokens`             | `200000` | Tokens one sub-agent may use                                           |
| `maxOutputChars`        | `4000`   | Characters of the summary the answer reads; the full report is kept    |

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
  questions the report lists.
- A call that started no sub-agent (a limit was reached, the task was too short) says why, instead of
  a task.

While sub-agents work, the Stop button says how many it stops with the answer: **Stop answer and 2
sub-agents**. Sub-agents started in the same step work side by side when **Admin → Features → Read-only tool
calls side by side** (`parallelToolCalls`) is on; otherwise one after the other.

The **Activity** page lists the sub-agents that work now under the answer that started them.

For developers: `GET /api/chats/{chatId}/delegates` lists a chat's sub-agents, newest first, as
`{ items, nextCursor }` (`limit`, `cursor`). Each item has `runId`, `parentRunId`, `chatId` (its hidden
chat), `title`, `state`, `startedAt`, `endedAt`, `report` (`{ id, name, mimeType }`, an artifact of the
chat, or null) and `openQuestions`. It is authorized like the chat itself.

## The report

Every sub-agent ends with a report with four sections: **Findings**, **Evidence**, **Open questions**
and **Not done**. When a sub-agent fails, is stopped, or runs out of time, rounds or tokens, the
server writes the report and says why under **Not done**.

- The report is stored as a Markdown file of the chat.
- The model reads a summary of at most `maxOutputChars` characters. It reads it as information
  from outside the conversation, never as your words.
- Content a sub-agent read counts as untrusted for the rest of the answer, as if the chat had read it
  itself.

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

## Where its work is kept

A sub-agent works in a hidden chat. The chat holds the task and the report, is not listed anywhere,
and is deleted with the chat it worked for.

Stopping the answer stops its sub-agents.

## Usage

The tokens of a sub-agent count for the user and the app of the chat, with the origin `sub-agent` in
**Admin → Usage Reports** ([Usage Reporting](usage-reporting.md)).

## Not yet available

- A sub-agent that is still working when the server restarts is not continued: the answer ends as
  any answer does at a restart.
- The Activity page lists only the sub-agents that work in the server that answers the page.
- An app as a sub-agent and sub-agents that keep working after the answer come in later versions.
