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

## Outlook add-in: the bundled Office.js copy now gets updates

**For:** admins · **Available:** on by default

If you set **Admin → Office Integration → Office.js Source** to **Bundled copy**, the Outlook add-in
now uses a current version of Microsoft's Office JavaScript library. Before, the bundled copy was
frozen at an old version and never received fixes.

- iHub now builds the Outlook part of Microsoft's library into the add-in. It still needs no
  network access, and it is updated with every iHub release.
- The iHub download is about 85 MB smaller, because the old full copy is no longer included.
- The other Office.js sources work as before.

**Learn more:** [Outlook add-in](../../outlook-add-in.md#networks-that-block-microsofts-cdn)
