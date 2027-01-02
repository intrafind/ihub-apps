# Fixes — Unreleased

## Projects: no search for documents the model already has

**For:** users · admins

When all documents of a chat's projects fit into the request, iHub still offered the model the
tools that search them. The model then often searched text it already had, which took longer and
used more tokens. Now it answers directly. The answer names the project it is based on, but no
longer lists single passages, because nothing was searched. Projects that do not fit are searched
as before.

**Learn more:** [Projects → The knowledge tools](../../projects.md#the-knowledge-tools)

## Chat: the first message after "New Chat" is no longer lost

**For:** users

If you opened a new chat while an answer was still starting, your first message there could stay
unanswered. iHub showed the message but never sent it. It is now always sent. A late error from the
chat you left no longer appears in the new chat either, nor in a newer message of the same chat.

## Models: a saved API key stays with its service

**For:** admins

When you changed a model's address or provider and left its API key as it was, iHub kept the saved
key and sent it to the new address. Now the save stops and asks you to enter the key again, or to
remove it. A key you enter is saved as before.

## Chat: the "+" menu opens next to the "+"

**For:** users

The **+** menu of the message box opened above the whole box, far from the **+** button. It now
opens right at the button: in a chat just above it, over the message field, and on the start page
and a project page just below it, where there is room. The model list there opens downward too.

## Tools: chats with tools work again on strict providers

**For:** admins

Two tool problems made some providers reject every chat turn that offered tools:

- Models on the OpenAI Responses provider failed when a tool had a free-form setting, such as the
  Word editing tool. iHub now sends such a tool without strict checking.
- Mistral failed when a tool had a parameter called `id`, such as reading an earlier source. Its
  description now reaches the model as text in the chat's language.

## Projects: the message box no longer takes the focus from a dialog

**For:** users

On a project page and on the start page, the message box could appear a moment after the page and
take the keyboard focus. If you had already opened **Add documents** or moved to another control,
your next key went to the message box instead. The message box now takes the focus only if you have
not moved it, and never while a dialog is open.

## Telemetry and logs: no chat ids, researched pages, e-mail or tool arguments

**For:** operators · admins

With telemetry on, traces held the raw chat id in the path of a chat request, and the address of
every page a web search or a page read visited. Exported log records could hold an e-mail address.
Now the path names the chat as `{chatId}`, and calls a tool makes show only the host. Exported log
text has e-mail addresses and tokens replaced by a marker. Log lines no longer hold the skill
search terms or skill file paths a model wrote, or the sign-in code of a failed
sign-in.

**Learn more:** [Telemetry → Privacy & security](../../telemetry.md#privacy--security)

## Chat files: an original file that could not be deleted is deleted later

**For:** operators

When the age limit for original files deleted an original and the storage failed, iHub still
marked the original as deleted. The file then stayed on disk for good. iHub now keeps the original
marked as stored, and the next cleanup deletes it.

## Workflows: a restart or a busy model no longer makes a run fail

**For:** users, admins · **Available:** in Preview, with the Workflows feature

When the server is updated while a workflow runs, the run now goes on afterwards. Before, a step that
was stopped in the middle could show as failed, and a run that only wrote its report asked you whether
to run the step again. Now iHub asks only for steps that may have changed another system.

When the model has too many requests, the step waits and tries again, up to two times. The page of the
run says so.

**Continue the run…** sends the other system the same key as the first call. A system that knows such keys
does not make the change twice.

**Learn more:** [When the server stops during a run](../../workflows.md#when-the-server-stops-during-a-run)

## Workflows: a run that finishes quickly no longer shows as running

**For:** users

A workflow run that finished within a second of opening it could stay on **Running** until you
reloaded the page. The run page now shows the final status as soon as the run has ended.

## Chat: an answer that used tools no longer ends empty

**For:** users

Some models, such as Qwen on a local server, searched or read pages and then stopped without
writing the answer. The chat or workflow step then showed only the short notes written between the
searches. iHub now asks the model once more for the answer. A workflow step also passes on only its
answer, not those notes.

## Chat: A Finished Answer Is Stored Before the Chat Says It Is Done

Right after an answer finished, the chat could briefly have no answer stored: opening the chat
again at that moment, or a browser that had lost the reply to the message and caught up with the
answer, could show the question without its answer until the chat was opened once more.

- The server now stores the answer first and only then tells the browser that the answer is
  complete.

No action is needed after the upgrade.

## iFinder: iHub starts in the default search profile you chose in iFinder

**For:** users · admins

iHub started every user in the first search profile iFinder assigned to them, even when they had
chosen another profile as their default in iFinder. iHub now starts in the profile you chose, also
when an app or the iFinder installation in iHub names another default search profile. Only a fixed
profile comes first: one an app is fixed to, or the installation's default when **Users may change
the search profile** is off. Your choice counts only when iHub offers that profile (**Offered search
profiles**); otherwise the app's default applies, then the installation's, then iFinder's own
default. A search that names no profile (in a chat, a scheduled task or a workflow) follows the
same order; iHub reads the user's profile list for it once and keeps it for five minutes.

## iFinder: a fixed search profile you cannot use is no longer shown as one of yours

**For:** users · admins

When an administrator fixes the iFinder search profile for everyone or for an app, and iFinder does
not offer that profile to a user, the profile picker now says that only the configured default is
listed, instead of presenting it as one of the user's own profiles.

## Documents: files that could run scripts download instead of opening

**For:** users · admins

From a source card, a project or a Jira attachment link, a document of type HTML, SVG, XML or
JavaScript opened in the browser tab. A script inside it could run on iHub's address.

- Such documents from iFinder, Jira or any other connected system now download as a file. A
  sandbox keeps a script from running even when the browser opens it.
- Images, PDF, plain text, audio and video still open in the tab. Of Jira attachments, only PNG,
  JPEG, GIF and WebP images open there; other images download.
- A Jira attachment whose name holds quotes or umlauts now downloads under its real name.

## iFinder: a document id can no longer widen a search to other documents

**For:** admins

A hostile document id could widen an iFinder query to other documents. iHub now checks ids and saved
search filters before it asks iFinder.

- Document ids go to iFinder quoted and escaped, as iFinder does it itself. Ids with control
  characters or over 1,024 characters are refused.
- Saved search filters refuse invisible and control characters, dates that do not exist or end
  before they start, and lists over 8 KiB.

Which search profile a document opens in is now checked too: see the breaking changes.

**Learn more:** [iFinder → Troubleshooting](../../iFinder-Integration.md#troubleshooting)

## iFinder: search terms, document ids and e-mail stay out of the log

**For:** operators · admins

The server log held what users searched for in iFinder, their e-mail address and the id of every
document read. It now holds the operation, the length of the search terms, the status and the user
id. A search profile is no longer logged either.

- Progress in a chat, error messages and audit summaries hold no search terms or e-mail either.
- Outgoing requests of every integration are logged by host only, without the URL's path or query.
- Authentication debug logging writes names and e-mail addresses as `[REDACTED]`, unless raw data
  logging is on too.
- Traces no longer hold document or search profile ids. The progress shown while a document is
  fetched no longer holds its id; it still names the search profile.

**Learn more:** [Logging](../../logging.md#what-the-server-logs-about-outgoing-requests-and-ifinder)

## iFinder: errors in projects name the cause

**For:** users

When iFinder failed, the iFinder search in a project often showed only this message:

> A server error occurred. Please try again later.

They now say what happened: iFinder cannot read the search, you may not use the search profile,
iFinder is busy (try again in a few seconds), or iFinder did not answer in time.

- A saved search that finds nothing now counts as "no matches now", not as a removed item.
- If you close the search, pick another search profile or start a different search while one
  runs, iHub stops the iFinder request it no longer needs.
- A search that timed out is not sent a second time.

**Learn more:** [iFinder → Troubleshooting](../../iFinder-Integration.md#troubleshooting)

## Apps: the test chat no longer takes the focus from the form

**For:** users

After **Create and test**, the test chat took the keyboard focus once it had loaded. Text typed into
the form, such as **Short description**, ended up in the chat. The focus now stays where you are: in
the field you moved to, or on **Your app is ready to test**, where **Test it with a real example**
leads to the test chat. **Restart** still moves the focus into the test chat, and so does **Test**,
except in the conversation view, where the test chat opens beside the conversation and the focus
stays there.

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

## Apps: the app search ignores stray spaces, and every app has a category

**For:** users

A search with a space before or after the words, for example after copy and paste, found no app.
The search now ignores those spaces. An app whose category is not in the category list was only
listed under **All**. It is now also listed under **Utility**.

## Language: switching the language translates the whole page at once

**For:** users

After you switched the language, parts of the page, such as the sidebar, stayed in the old
language until you reloaded the page. The whole page now switches at once.

## Apps: a link to an unknown app or chat says so

**For:** users

A link to an app that does not exist showed an error with a **Retry** button. It now shows the
"Page Not Found" page with **Return Home**. A link to a chat that does not exist opened an empty
chat without a word. It now says that the chat was not found and opens a new chat.

## Admin: the search keeps the keys typed right after Cmd+K

**For:** admins

The admin search (Cmd+K or Ctrl+K) lost the first keys you typed right after the shortcut. Typing
"New app" and Enter could then open another page. Everything you type after the shortcut now lands
in the search.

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

## Admin: in Safari, the save bar no longer covers the field you move to

**For:** admins

In Safari, moving through an admin form with the Tab key could put the focused field behind the
save bar at the bottom of the page. The page now scrolls on until the field is above the bar, as it
already did in other browsers.

## Users: a group you take away or grant applies at once

**For:** admins

When you took a group away from a user in **Admin → Users**, removing **admins** for example, the
user kept it until they signed in again or their session ended, up to 8 hours later. A group you
change now applies from the user's next request. This holds for local, OIDC, LDAP, Teams and NTLM
sign-ins, and for the user's personal API keys and connected OAuth apps. Groups that come from the
identity provider still change at the next sign-in.

SSO sessions, keys and connections made before the update keep their groups. To bring them up to
date, the user signs in again, then rotates their personal API keys and connects their OAuth apps
again.

## Models: changing the provider changes the endpoint in the URL

**For:** admins

When you switched a model between **OpenAI** and **OpenAI (Responses API)**, the URL kept its old
endpoint, and chats failed with:

> Missing required parameter: 'messages'.

The URL now follows the provider: `…/chat/completions` becomes `…/responses`, and back.

## Chat: text typed right after opening an app is kept

**For:** users

When you opened an app and typed at once, the message box could empty itself a moment later. This
happened when the texts of your language arrived after the page. The page now keeps what you typed.

## Sign-in: the page follows your light or dark choice

**For:** users

The sign-in page always followed the light or dark setting of your computer, also when you had
chosen another one in iHub. It could then show dark fields on a light card. The page and its fields
now use the scheme you chose. If you chose none, they still follow your computer.

## Chat: links work while the answer is still being written

**For:** users

A click on a link or a source number could do nothing while iHub was still writing the answer. The
question **Open link to …?** could also close by itself in the moment the answer was complete. Now
every click counts, and the question stays open until you answer it.

## Navigation: the collapsed sidebar scrolls in short windows

**For:** users

With many features on, the collapsed sidebar was taller than the window and did not scroll. You could
not reach your account menu. Now the icons scroll, and the language, theme and account buttons stay
at the bottom. **Prompts** also appeared twice there and now appears once.

## Chat: an answer goes on after the connection was lost

**For:** users

When the server restarted during an answer, the page wrote "Stream reading error" into it and
stopped. You had to reload to see the rest. Now the text stays and the page reconnects by itself. It
then shows the rest, or how the answer ended. If your message was not saved, you can send it again
with one click.

## Sign-in: fast with many accounts, also when everybody starts at once

**For:** operators

With thousands of accounts, signing in through an identity provider could take many seconds when
many people started work at the same time. iHub rewrote the whole user file for each person's first
sign-in of the day. Now it stores only the day, in a small file of its own, and new accounts that
arrive together share a write. The **Last Active** dates in **Admin → Users** stay as they were.

## Workflows: a Jira action that fails stops its step

**For:** admins · users

An **Action** step that could not comment on a Jira issue or change its status counted as done, and the
workflow went on. The step now fails and shows the reason, or follows its setting for errors.

## Gemini: changing an Excel or PowerPoint file works

**For:** users

When you asked Gemini to change a workbook or a presentation it had made, the change could fail several
times. Gemini then built the whole file again. Now it makes only the change you asked for.

## Skills: the import button and the skill cards work by keyboard and screen reader

**For:** admins · users

In **Admin → Skills**, you can now open the file picker of **Import Skill** with the keyboard, and a
screen reader names the search field and the status filter. In the library, a screen reader now reads
each skill card as text with separate buttons, not as one large button.

## Web search: every result reaches the model once

**For:** users · admins

With Brave, Staan or SearXNG, the list of results went to the model twice, and long pages were cut
after their start. Now each result is sent once, and from a long page the model gets the sections
that match the search. The model is also told to search again when a fact is missing, and not to
write placeholders or source numbers without a source.

**Learn more:** [Web tools → Multi-step research](../../web-tools.md#multi-step-research)

## Sub-agents: more of a long file

**For:** users · admins

A sub-agent got only the first 20,000 characters of a file, about seven pages. Now it gets up to
80,000. With a small model or several long files it can be less, so that the sub-agent keeps room to
work. It can also read on in the file by itself when it needs more, and calculate with a table it was
given. Admins can change the limit in **Admin → Platform → Limits & retention**, or lower it for a group.

**Learn more:** [Sub-agents → Limits](../../sub-agents.md#files-for-a-sub-agent)

## Local models: no more empty answers after long reasoning

**For:** users · admins

A local model could use its whole output limit for reasoning, and the answer stayed empty. iHub now
asks the model once more without reasoning, if the limits of the answer still allow it.

## Uploaded tables: the model can correct a failed calculation

**For:** users

When the model sent several calculations at once and all of them failed, iHub switched the tool off
before the model could read the first error. The model then added up long tables by itself, slowly,
or gave no answer. Now it sees the errors and can try again. A file that holds one table is also
found by its name, such as `orders.csv`, as many models write it. If rows are in a table twice, iHub tells the
model, so that it does not count them twice by mistake.

**Learn more:** [Chat files → Calculate with uploaded tables](../../chat-files.md#calculate-with-uploaded-tables)

## Local models on vLLM: tools get all the values the model chose

**For:** users · admins

With a model on vLLM, a tool could run without values the model wanted to send: a table
calculation without its query, an iFinder search without the requested fields, a web page read in
full although only a part was asked for. iHub asked vLLM for strict tool calls, and vLLM then
dropped optional values that came in another order. iHub now asks for strict tool calls only where
nothing can get lost. You do not need to change anything.

**Learn more:** [Local LLM providers → Tool calls on vLLM](../../local-llm-providers.md#tool-calls-on-vllm)

## Excel files: rates you can change, and formulas that open without an error

**For:** users

A small model often wrote a rate into a formula, such as `=B5*0.19`. To change the tax rate, you
had to edit every formula. iHub now tells the model to give each rate a cell of its own, and names
examples of cells where it did not. A formula that names a sheet with a space, such as `=SUM(Cost plan!B2:B5)`,
also made Excel report the file as damaged. iHub now adds the missing quotes.

## Local models: the answer is in the language of your question

**For:** users

A small local model sometimes answered an English question in German, or a German one in English,
for example when the files held European names and amounts in euros. For a model with the provider
`local`, iHub now names the language you write in, when your message makes it clear. You can still ask for another language, for example for a translation.

**Learn more:** [Local LLM providers → Language of the answer](../../local-llm-providers.md#language-of-the-answer)
