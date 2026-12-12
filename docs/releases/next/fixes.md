# Fixes — Unreleased

## Chat: A Finished Answer Is Stored Before the Chat Says It Is Done

Right after an answer finished, the chat could briefly have no answer stored: opening the chat
again at that moment, or a browser that had lost the reply to the message and caught up with the
answer, could show the question without its answer until the chat was opened once more.

- The server now stores the answer first and only then tells the browser that the answer is
  complete.

No action is needed after the upgrade.

## App Calls Over MCP and A2A Are Checked and Audited

An MCP `tools/call` of an app and an A2A task of an app run only for a caller whose permissions are
resolved and whose groups grant the app.

- A call that does not pass answers "You do not have permission to access app …" and no model is
  called.
- A refused app call is written to the audit log: action `execute`, resource `app`, result
  `failure`. So is a tool call inside such a run, or over MCP, that is outside the tools the run
  offered, or whose installation was disabled or removed after the tools were listed (resource
  `tool`). A grant withdrawn from a group applies from the next MCP session or app run on, not to
  one that is already running.
- Signed-in users, personal API keys and OAuth clients keep the access their groups and clients
  give them.

## Cancelling an MCP Tool Call Stops the App It Started

When an MCP client cancels a `tools/call`, the app it started now stops as well, as it does when
you press Stop in a chat. Before, it went on running on the server until it finished.

- A call to an MCP or A2A connector passes the cancel on: the MCP server gets it, and an A2A agent
  is asked to cancel its task if its task id is already known at that moment. Whether the remote
  work stops is up to that server.
- Native connectors, script tools and workflows started that way still run to their end.

## A Stopped Answer Keeps What It Had Written

An answer stopped while it was being written (with **Stop answer**, by a newer message in the same
chat, or at the time limit of an answer) showed its text until the chat was opened again; the
stored answer then held only the text of earlier steps, often nothing. The stored answer now keeps
everything that was shown, followed by the note that it was stopped.

## Deleting a User Removes Pending Approvals and Every Store Filed Under the User

After a user was deleted under **Admin → Users**, their pending approvals and questions stayed in
the approvals queue, where an approver could still answer one and continue a run as the deleted
user. Records of their workflow runs, API and task runs, A2A and MCP tasks, unfinished integration
sign-ins, iFinder and remote-agent conversations, Website Corpus crawls and requests, and
usage-limit counters with the user's name stayed as well. Chats others shared with the user, and
provenance records, still named the user. A cleanup step that failed, or a cleanup cut short by a
restart, was never run again: the audit log named the failed step, but nothing retried it.

- Everything that could still act for the user goes first: pending approvals and questions are
  cancelled (a run waiting on one ends), running or paused workflows and A2A or MCP tasks are
  cancelled wherever they run, then removed with the rest of what the user made. A task that ends
  on another server process afterwards does not store its result again.
- Prompts, skills and chats that others shared with the user lose that share; a chat share that
  named only the deleted user ends.
- Provenance records no longer name the deleted user (when `provenance.recordUser` names users at
  all); the records themselves stay until their retention ends.
- A step that fails is kept and runs again when the server starts next, also when the server
  stopped during a cleanup. The outcome is in the audit log as a `cleanup` entry for the user, by
  `system` when it ran at a start.
- Kept as before: the audit log, usage analytics and admins' decisions (an approved or refused
  website, a hidden catalog integration). [PII Data Handling](../../pii-data-handling.md#what-deleting-a-user-removes) lists
  every store.

## iFinder: the iFinder search skill loads again

**For:** users

Since 5.7.8, iHub skipped the shipped **ifinder-search** skill at startup, because its description
was a few characters over the 1024-character limit for skill descriptions. The iFinder search app
then answered without the skill's query syntax and retry rules. The description is shorter now and
the skill loads again; nothing to do after the upgrade.

## Chat: placeholders, the message box and the rating dialog meet WCAG AA

**For:** users

Some parts of the chat were hard to see or to use with a screen reader:

- Placeholder text and the message box border now have enough contrast.
- Icon buttons under a message have names, and each message says who wrote it.
- The rating dialog works with the keyboard, has a dark style and shows errors inside it.
- Small labels and badges are now at least 12 pixels in size.

**Learn more:** [Accessibility](../../accessibility.md#chat-interface)

## Admin: a changed rating counts once in the feedback reports

**For:** admins

When a user rated an answer and then changed the rating, both ratings were listed and counted. Now
**Admin → Usage Reports** lists and counts only the latest rating of each answer. This holds for
star ratings and thumbs alike. Ratings stored before this release that cannot be matched to an
answer still count each.

**Learn more:** [Feedback](../../feedback-feature.md#thumbs-up-and-down)
