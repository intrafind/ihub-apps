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

## A Run Stopped During a Write Asks Before Anything Is Repeated

When the server stops while an answer or a scheduled run is in the middle of an action that may
change something (sending a mail, writing a ticket), iHub no longer guesses whether the action took
effect. It never repeats the action by itself: the run ends as **Needs attention**, and a card under
the answer, and on the scheduled run's detail, says which action was in flight, where and when, and
what you can do.

- **Leave as is** comes first: nothing is repeated.
- **Run again…** asks for confirmation, then repeats the action once in a new answer of the same
  chat. The action asks for approval again where it needs one, and the evidence record of the new
  answer links it to the action whose outcome was unknown.
- Writing a message instead repeats nothing either: the model is told that the action's outcome is
  unknown, and the card no longer offers **Run again…**.
- Only the person the run belongs to sees the card and can choose; anyone else, an admin
  included, is refused.
- See [Background Runs](../../background-runs.md).

## Admin: One Page for All Running Work, with Pause Before an Upgrade

**Admin → Runs** (`/admin/runs`, under **Observability**) lists every run on the server: the runs
of scheduled tasks, and the answers of stored chats when `platform.runs.chatJobs` is on. Before, an
administrator saw the runs of one scheduled task at a time and stopped or paused them only through
the API.

- Each row shows whom the run runs as, its chat or task, its kind, its state, when it started, how
  long it runs and its last sign of life; never what was written. Filters for kind, state, user ID
  and "needs attention" are kept in the address.
- **Show details** says in plain words which server process picked the run up, until when it is
  reserved for it, how often it was started, whom it runs as and its model.
- **Stop run…** stops anybody's run after a confirmation, and the stop is in the audit log.
- The **Unattended runs** card pauses the runs of scheduled tasks before an upgrade or during an
  incident, with a drain time for the runs that are running, and resumes them. Both ask first. The
  pause stays on after a restart, and the card shows it after a reload.
- Each page of the list is sorted newest first; filter it to find a run, as the newest run can be
  on a later page.
- The **Runs** button of a task under **Admin → Scheduled Tasks** now opens this page, filtered to
  the runs of all scheduled tasks of the task's owner, instead of a window with the task's run
  history. Skipped and missed runs of a task are no longer shown there.
- Workflow runs of the legacy engine keep their page, linked as **Workflow executions (legacy)**.

See [Background Runs](../../background-runs.md#the-runs-page).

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
