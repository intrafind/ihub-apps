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
side and the answer waits for their reports.

## What a sub-agent can do

- It only reads. It gets the tools of the chat that are trusted reads: a search, a page reader, an
  integration action that an admin or its definition declares as a read. It never gets a tool that
  writes, sends or creates something, a tool that only a remote server calls read-only, or a question
  to you.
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

## The report

Every sub-agent ends with a report with four sections: **Findings**, **Evidence**, **Open questions**
and **Not done**. When a sub-agent fails, is stopped, or runs out of time, rounds or tokens, the
server writes the report and says why under **Not done**.

- The report is stored as a Markdown file of the chat.
- The model reads a summary of at most `maxOutputChars` characters. It reads it as information
  from outside the conversation, never as your words.
- Content a sub-agent read counts as untrusted for the rest of the answer, as if the chat had read it
  itself.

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
- An app as a sub-agent, sub-agents that keep working after the answer, and questions from a
  sub-agent to you come in later versions.
