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
of scheduled tasks, and the answers of stored chats while `platform.runs.chatJobs` is on (the default). Before, an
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

## Activity: See What Is Running and What Needs You (Preview)

People see on one page what runs for them and what waits for them, across their chats and
scheduled tasks. Before, an answer that waited for an approval or stopped and needed a decision was
only visible in its own chat.

- **Activity** in the sidebar (`/activity`) has two sections, each with its count: **Needs you**
  (an approval, a question, a run that needs attention) and **Running**. Every row in **Needs you**
  says why it waits and what the person can do, and opens the chat or task where it is answered,
  with the approval card or the **Needs attention** card shown there; the page itself answers
  nothing.
- A running row, a run of a scheduled task included, can be stopped from the page, by mouse or
  keyboard. When the run started other
  runs that the stop also ends, the page asks first. A run whose server process shows no progress
  says so and offers **Check again** and **Stop**.
- The number on the sidebar entry counts only what needs the person; a small sign shows that
  something runs. The page asks for news every 10 seconds while it is open, the sidebar every
  minute, and neither asks while the browser tab is hidden.
- Each person sees only their own runs. The page is not offered to anonymous visitors or in
  embedded views.
- A preview feature, off by default: switch on **Activity** under **Admin → Features**.

See [User Guide](../../user-guide.md#activity).

## Answers Continue After a Server Restart

An answer that iHub is writing in a kept chat now continues when the server restarts or crashes in
the middle of it. Before, the answer ended with "The server stopped while this answer was being
written", and the person had to ask again.

- After the restart the chat shows one answer, the whole one, with the line *Continued at {time}
  after the server restarted while this answer was being written*, also after a reload. Nothing
  already written is shown twice.
- An action that may have changed something (sending a mail, writing a ticket) and was running at
  the crash is never repeated: the answer stops as **Needs attention** and asks the person.
- With several server processes on one host (`WORKERS`), another process continues an answer whose
  process stopped responding.
- An answer continues when the server is back within `platform.runs.resumeMaxAgeMinutes` (30
  minutes). Temporary and guest chats, messages with pictures or sound, the OpenAI-compatible API,
  MCP and A2A callers and legacy workflows are not continued.
- The answers that are being written are listed on **Admin → Runs** (kind **Chat answer**), and a
  user's on **Activity** when that preview is on.
- A script that posts to the app chat route while an answer is still being written now waits for
  that answer to end and may get `409 CHAT_BUSY`; see "The App Chat POST Waits for a Running
  Answer" under Breaking Changes.
- On by default. To get the earlier behaviour back, set `"runs": { "chatJobs": false }` in
  `platform.json` and restart; a value already set there is kept. Supported settings, topology and
  the upgrade procedure: [Background Runs](../../background-runs.md).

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
