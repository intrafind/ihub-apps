# Fixes — Unreleased

## Chat: long answers no longer end in an error after one failed check

**For:** users

When an answer took longer than five minutes, or a proxy returned 502 or 504, the chat could show
an error although the server finished the answer:

> Request timed out. The operation may have taken longer than expected.

> A server error occurred. Please try again later.

The chat now checks several times, for up to 27 seconds, before it shows an error. Text already on
the screen stays, and the timeout message follows the interface language.

## Chat: question and approval cards no longer take the focus

**For:** users

A question or approval card took the keyboard focus even while you typed elsewhere, such as in the
app search (Ctrl+K). Your next keys landed in the card.

- New cards and the end of an answer no longer move the focus away from where you type. A screen
  reader announces a new card.
- Enter in the chat input never answers a card. Tab leaves a question card after its last control.
- A scheduled run's approval notice stays until you close it.

## Chat: the AI-generated badge shows in full under very short answers

**For:** users

Under a one- or two-word answer such as "OK", the badge that says what the answer is based on
shrank to its sparkle icon. The model and the other sources could not be seen. The badge now shows
in full, however short the answer is. In a narrow pane such as the Outlook add-in, it still
shortens to "AI".

## Projects: chats with a project know which documents you mean

**For:** users

In a chat with a project attached, a request such as "summarize the documents" could get a
question back about which documents you meant.

The assistant now takes "the documents" or "the files" to mean the attached projects' documents,
unless your message names or attaches other files. To summarize all documents of a large project,
it reads the project's list instead of a few search hits. The same applies to projects in a
workflow's prompt step.

## Documents: PDFs print the title only once

**For:** users

A PDF could show its title twice: on the cover page and again as the first heading. It also
happened when the heading only added words, as in "Quarterly Report" and "Quarterly Report 2026".

- A first heading that repeats the title, or only adds or drops words at its start or end, now
  counts as the title. The longer wording is printed once.
- A different first heading, and any heading further down, stay.

## Personal apps: Edit App in the chat opens the right editor

**For:** users

In the chat of a personal app, **Edit App** opened the admin editor, which showed this message.
People who are not admins did not get the button at all.

> Not found: app …

- The button now opens the personal app editor for the owner and for everyone the app is shared
  with as **Can edit**.
- People who may only use the app see no button. Neither do admins without the right to edit it.
- For company apps, nothing changes.

## Apps: typing in the builder no longer jumps into the test chat

**For:** users · admins

When an app opened under **Edit with → Conversation**, the test chat beside it took the keyboard
focus once it had loaded. Text typed into **Tell the builder what to change** in the first moments
ended up in the test chat. The focus now stays in the builder's message box. **Restart** in the
test chat still moves the focus there.

## iFinder: iHub starts in the default search profile you set in iFinder

**For:** users

iHub started every user in the first search profile iFinder listed, not in the one they had made
their default in iFinder. iHub now starts in that default profile. With an older iFinder that
marks its default the earlier way, that marker still counts. Without either, the first profile
stays the default.

## Documents: files that could run scripts download instead of opening

**For:** users · admins

From a source card or a project, a document of type HTML, SVG, XML or JavaScript opened in the
browser tab. A script inside it could run on iHub's address.

- Such documents from iFinder or any other connected system now download as a file. A sandbox
  keeps a script from running even when the browser opens it.
- Images, PDF, plain text, audio and video still open in the tab.

## Admin: importing a skill as a zip works again

**For:** admins

**Import Skill (.zip)** under **Admin → Skills** failed for every file, even a correctly built
skill:

> Failed to import skill: No skill file uploaded

Imports now install the skill.

- Zip files made with **Compress** in the macOS Finder are accepted.
- Importing a skill that is already installed asks whether to replace it. **Replace** also removes
  files that the zip does not carry.
- Each import is written to the audit log.

## Admin: adding a user works over plain HTTP

**For:** admins

When iHub was opened over plain HTTP by a host name, such as `http://intranet-host:3000`,
**Admin → Users → Add User** showed an error page instead of the form:

> TypeError: crypto.randomUUID is not a function

The form now opens, and iHub assigns the user's ID when you save. The settings of the browser
extension, the Nextcloud embed, the Office add-in and the Copilot agent had the same error and now
work over plain HTTP too.

## Usage Reports: older days no longer show outdated numbers

**For:** admins

**Admin → Usage Reports** could show outdated numbers for an older day. This happened when two
summaries of the usage records ran at the same time, for example the hourly one and one started
from the page.

The summaries now run one after another, and a later one includes the records that arrived in the
meantime. In a cluster they wait for each other where the storage provides a lock. The default
file storage does this between the server processes of one machine.

## iFinder: documents open only in a search profile the user may use

**For:** admins

A document's preview, download or details could open in a search profile the user was not offered.
A hostile document id could widen an iFinder query to other documents.

- A document opens only in a profile the user may search, or that the app pins or starts in.
  Others return 403 `INTEGRATION_SCOPE_NOT_ALLOWED`, and iHub no longer uses the pinned one instead.
- Document ids have at most 1,024 characters, without spaces, quotes, backslashes, parentheses,
  `|` or control characters. Ids with `/` or over 100 characters now fit a smart collection.
- Saved search filters refuse invisible and control characters, dates that do not exist or end
  before they start, and lists over 8 KiB.

**Learn more:** [iFinder → Troubleshooting](../../iFinder-Integration.md#troubleshooting)

## Windows: startup no longer stops when a virus scanner holds a file

**For:** operators

On Windows, startup could stop during the configuration migrations, most often on a new
installation, with an error like this one:

> Migration V233 (web_chat_inline_citations) failed: EPERM: operation not permitted, rename
> '…\contents\.tmp_…' -> '…\contents\.migration-history.json'

A virus scanner, the search indexer or a backup agent held the file open for a moment. iHub now
tries again for about a second when Windows reports a locked file. If a migration ran but its
history cannot be written, the error now says so.

## Telemetry: turning it on no longer leaks data or secrets

**For:** operators

Turning telemetry on could send data where nobody configured it, and expose secrets.

- With spans off or Prometheus, traces and logs still went to `localhost:4318`. Now they do not.
- OTLP exporter headers, such as tokens, are now stored encrypted and shown as `***REDACTED***`.
- Sign-in codes and `token` or `key` URL parameters no longer reach the trace backend.
- Prometheus counters no longer seem to reset with several server processes.
Metrics keep their labels when spans are off. In Docker, `service.version` is the installed version.

## iFinder: search terms, document ids and e-mail stay out of the log

**For:** operators · admins

The server log held what users searched for in iFinder, their e-mail address and the id of every
document read. It now holds the operation, the profile, the length of the search terms, the status
and the user id.

- Progress in a chat, error messages and audit summaries hold no search terms or e-mail either.
- Outgoing requests of every integration are logged by host only, without the URL's path or query.
- Authentication debug logging writes names and e-mail addresses as `[REDACTED]`, unless raw data
  logging is on too.
- Traces and the progress of a document fetch no longer hold document or search profile ids.

**Learn more:** [Logging](../../logging.md#what-the-server-logs-about-outgoing-requests-and-ifinder)

## Copy Buttons Work When iHub Runs over Plain HTTP

On an installation opened over plain HTTP by host name (such as `http://intranet-host:3000`, not
`localhost`), Copy buttons did nothing: copying an answer, a code block, a share link, an API key,
the Office manifest URL or the Nextcloud embed URL left the clipboard unchanged. Some buttons still
showed "Copied", among them the Copilot agent's settings, which include a client secret shown only
once. Browsers offer the clipboard interface only over HTTPS or on `localhost`.

- Copy now falls back to the browser's older copy command where that interface is missing, so the
  buttons work over plain HTTP too.
- A button shows "Copied" only once something was copied; otherwise the value stays on screen to
  select.

## iFinder: errors in projects name the cause

**For:** users

When iFinder failed, the iFinder pickers in a project often showed only this message:

> A server error occurred. Please try again later.

They now say what happened: iFinder cannot read the search, you may not use the search profile,
iFinder is busy (try again in a few seconds), or iFinder did not answer in time.

- A saved search that finds nothing now counts as "no matches now", not as a removed item.
- If you close the picker or type on, iHub stops the iFinder request it no longer needs.
- A search that timed out is not sent a second time.

**Learn more:** [iFinder → Troubleshooting](../../iFinder-Integration.md#troubleshooting)
