# Fixes — Unreleased

## Chat: A Finished Answer Is Stored Before the Chat Says It Is Done

Right after an answer finished, the chat could briefly have no answer stored: opening the chat
again at that moment, or a browser that had lost the reply to the message and caught up with the
answer, could show the question without its answer until the chat was opened once more.

- The server now stores the answer first and only then tells the browser that the answer is
  complete.

No action is needed after the upgrade.

## Projects: the add dialog and document preview work with the keyboard

**For:** users

In a project's **Add item** dialog, each kind of item was a separate Tab stop.

- The kinds are now one Tab stop, and the arrow keys open the previous or next kind.
- Already linked or added items have a readable label, no longer dimmed.
- A screen reader announces the document preview as a dialog with the document's name. Enter and
  Shift+Enter step through the highlights.
- Tab stays in the preview. Closing it returns the focus to the control that opened it. On a phone,
  this now also holds for a source's preview and details opened from the sources sheet.

## iFinder: lookups iHub makes for you stay out of iFinder's query log

**For:** users

iFinder wrote lookups into its query log that no person or AI searched for: the titles of the
documents in a project, the checks that a document exists and that you may read it, reading a
document by its id, the connection test, and the probe that maps what a search profile holds
(`iFinder_discover`). These lookups now stay out of the log. Searches that people and the AI run
are still logged.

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

## Runs: refused app and tool calls appear in the audit log

**For:** admins

When an MCP client, an A2A agent or a chat run called an app or a tool that the caller may not
use, iHub refused the call but did not write it to the audit log. Now the refusal is recorded with
the action `execute`, the resource `app` or `tool` and the result `failure`. Who may run which app
or tool is unchanged.

**Learn more:** [MCP Integration](../../mcp-integration.md#who-sees-which-tool)

## MCP: cancelling a tool call stops the app it started

**For:** developers

When an MCP client cancelled a `tools/call` of an app, the app went on running on the server until
it finished. Now its run stops, as it does when you press Stop in a chat. The app's calls to MCP
and A2A connectors pass the cancel on; other tools and workflows run to their end.

**Learn more:** [MCP Integration](../../mcp-integration.md#how-ihub-resources-map-to-mcp)
