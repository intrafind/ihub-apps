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

## Admin: find users without a group and keep your place in the user list

**For:** admins · **Available:** on by default

You can now list the users who have no group yet, for example new single sign-on users who still
need the **users** group. Choose **Group → No groups** in **Admin → Users**.

- After you view or edit a user, the list comes back with the same filters, sort and page.
- The admin lists remember your **Rows per page** in this browser, also after a reload.

**Where:** **Admin → Users** (**Admin → Benutzer**).
**Learn more:** [Admin UI](../../admin-ui.md#managing-users)
