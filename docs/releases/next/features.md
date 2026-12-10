# Features — Unreleased

## Usage Reports Show Where a Call Came From

**Admin → Usage Reports** now records for every model call what started its work, next to the
surface it ran on, so the calls of scheduled tasks can be told apart from what people ask.

- **Requests** shows an **Origin** column (**Interactive** or **Scheduled task**) and filters by
  it. The details of a call name its scheduled task and what started the run: its schedule,
  **Run now** or a catch-up after downtime.
- **Raw events CSV** gains the columns `origin`, `agentId`, `taskId` and `trigger` at the end;
  the JSON export carries the same fields. Records written before the upgrade export as before,
  with these cells empty.
- Interactive covers chat turns, app turns of the Inference API and apps that MCP clients or A2A
  agents call. A workflow carries the origin of the chat turn or the scheduled run that started
  it; only a workflow started on its own, the magic prompt and plain model calls of the API carry
  no origin.
- In `anonymous` tracking mode the scheduled task is a one-way fingerprint (`task_…`), never read
  as a user's `usr_…`. In the default `pseudonymous` mode it is kept as it is.

## Scheduled tasks: choose integrations and web search for each task

**For:** users · **Available:** on by default

A scheduled task can now use web search and every integration the app offers, also those that are
not on by default. Previously a task could not search the web unless the app had web search on by
default. The **Tools and integrations** section of the task form now shows one row per integration
with a switch, what it can do and whether you are connected, and a **Web search** switch.

![The Tools and integrations section of a task form with web search, Jira and iFinder switched on and Jira not connected](../../assets/screenshots/releases/scheduled-tasks-tools.png)

- A new task starts with your own default for the app (**Use as default for new chats**), else
  with the app's defaults.
- **Schedule this…** and the assistant's task card keep the integrations and web search of the chat.
- The assistant can add a tool to a task only if it is on in your chat. It never switches on a tool
  that is off.
- A run that needs an integration you are not connected to stops and says which one.

**Learn more:** [Scheduled tasks](../../scheduled-tasks.md#tools-and-web-search)
