# Fixes — Unreleased

## Website Corpus: Starting a Corpus Counts as a Change

Finding a site's pages (`website_corpus_discover`) was declared a read, although it starts a corpus
and, to make room, removes the user's corpora past their retention time and the oldest beyond the
per-user limit. It is now declared a write: where an approval mode asks for writes, users confirm
the discovery before it runs, and it never runs side by side with other tool calls. An admin who
wants it unconfirmed can set the action back to read under **Admin → Integrations**. An
installation with a tool approval setting lists the action as changed until an admin marks it
reviewed.

## App Conversation: Typing No Longer Jumps into the Test Chat

When an app opened under **Edit with → Conversation**, the test chat beside it took the keyboard
focus as soon as it had loaded. Text typed into "Tell the builder what to change" in the first
moments then ended up in the test chat's message box. The test chat now leaves the focus in the
builder's message box; **Restart** in the test chat still moves the focus to the test chat.

## Windows Installations Before 5.6.2 Can Update in Place Again

On Windows, `--update` and **Admin → Updates** of installations older than 5.6.2 reported "No
binary available for platform: windows" and then "No download URL available for this platform",
although a newer release existed. Their updater looks for a `-windows.tar.gz` archive, and the
release only had `-win.zip`.

- Every release now also carries `ihub-apps-v<version>-windows.tar.gz`, with the same files as
  `-win.zip`. It is listed in the signed `checksums.sha256` like the other archives.
- Before updating such an installation, back up `contents\`: the updater of those versions takes
  no configuration snapshot and does not check signatures. It also leaves out files added after
  it was written, such as `browser-extension\`, which stay missing until the next update, made
  with 5.6.2 or later.
- From 5.6.2 on, an installation updates from `-win.zip` and does not use the extra archive.

## "Edit App" in the Chat Opens the Right Editor for Personal Apps

In the chat of a personal app, **Edit App** opened the admin editor, which answered "Not found:
app …" because it does not know personal apps. A person who is not an administrator did not
get the button at all.

- The button opens the personal editor (`/apps/<id>/edit`) for the owner of a personal app and
  for everyone it is shared with as "Can edit", administrator or not.
- Someone who may only use a personal app, or an administrator who has no edit right on it,
  sees no button.
- For an app of the company, nothing changes: administrators land in the admin editor.

## PDFs Print the Title Once

A PDF could show its title twice: on the cover page and again as the first heading of the text, or
as the title and again as a first heading with a few more words ("Quarterly Report" and "Quarterly
Report 2026").

- A first heading that repeats the title is left out of the text when the title is on a cover page,
  as it already was when the title sits above the text.
- A first heading that only adds or drops words at the start or end of the title counts as the
  title. When the heading is the longer one, its wording is printed once as the title.
- A different first heading, and a heading further down, stay.


## Chats With a Project Know Which Documents You Mean

In a chat with a project attached, a request such as "summarize the documents" could get a question
back about which documents were meant. The answer only used the project once the request said "the
documents of the project".

- The assistant now takes "the documents", "the files" and similar words as the documents of the
  attached projects, unless the message names other documents or carries files of its own.
- To summarize or compare all documents of a large project, it reads them from the project's
  document list instead of answering from a few search hits.
- The same applies to projects added to a prompt step of a workflow.

## Windows: Startup No Longer Stops When a Virus Scanner Holds a Configuration File

On Windows, startup could stop during the configuration migrations, most often on a fresh install,
with an error like this:

> Migration V233 (web_chat_inline_citations) failed: EPERM: operation not permitted, rename
> '…\contents\.tmp_…' -> '…\contents\.migration-history.json'

A virus scanner such as Microsoft Defender, the search indexer or a backup agent held the file
open for a moment while iHub replaced it.

- iHub now tries again for about a second when Windows reports a file as locked while it replaces
  it. This covers the configuration files and the migration history, and also the usage
  statistics, the results of tool jobs and files a migration moves.
- When a migration ran but the history file cannot be written, the error now says so, and the
  history no longer lists that migration as failed.

## Usage Statistics No Longer Keep Outdated Numbers After Overlapping Rollups

The usage statistics could show outdated numbers for an older day. This happened when two rollups of
the usage records ran at the same time, for example the hourly one and one started from
**Admin → Usage**, and the one that had read the older records finished last.

- Rollups now run one after another. In each server process they run in the order they were
  started; between the workers and instances of a cluster they wait for each other where the
  storage provides a lock (the default file storage does, between the workers of one machine).
- A rollup started while another is running waits for it and then runs itself, so it includes
  the records that arrived in the meantime.

## Telemetry: Safe to Turn On

Turning telemetry on could send data where nobody configured it and expose secrets.

- With spans off, or with the Prometheus exporter, traces and logs were still sent to
  `localhost:4318`, outside the proxy and certificate settings. A signal that is off now sends
  nothing.
- OTLP exporter headers (bearer tokens, API keys) came back in clear text from the admin
  configuration API and the change history. They are now stored encrypted and shown as
  `***REDACTED***`.
- The OIDC sign-in `code` and `state`, and `token` or `key` URL parameters, reached the trace
  backend in HTTP spans. Query strings and exception messages are now removed before export.
- With several workers, Prometheus answered each scrape from a random worker, so counters seemed
  to reset. One endpoint now returns every worker's series.
- Token and duration metrics lost their model and app labels, or disappeared, when spans were off
  or sampled out. They are now recorded either way.
- `service.version` was always `1.0.0` in Docker; it is now the installed version.

## Chat: A Long Answer Also Survives a Failed Status Check

When the browser gets no reply to a chat message, because the answer takes longer than five minutes
or a reverse proxy answers 502 or 504 first, it asks the server whether the answer is still being
worked on. If that one check failed too, the answer ended in the browser with an error, although
the server went on and finished it: "Request timed out. The operation may have taken longer than
expected." after five minutes, "A server error occurred. Please try again later." after a 502 or
504.

- The check is now repeated after 1, 2 and 4 seconds before an error is shown. A check that gets no
  answer within 5 seconds counts as failed, so the error appears after 27 seconds at the latest.
- An answer whose start the browser has already received is kept on screen whatever the check says.
- The text "Request timed out. …" follows the language of the user interface; it was English in
  every language.

No action is needed after the upgrade.

## A Question or Approval Card No Longer Takes the Focus While You Type

When the assistant asked a question or asked for approval of a tool call while you were typing
somewhere else, for example in the app search (Ctrl+K), the card moved the keyboard focus to itself
and the next keys landed in the card. At the end of an answer the chat input also took the focus
back from wherever it was.

- A card that appears while you type, or right after you pressed a key or clicked, leaves the focus
  where it is. A screen reader announces it instead ("Approval needed: …", "The assistant asks:
  …"). When you are not typing, the card takes the focus as before.
- Enter in the chat input never answers a card.
- At the end of an answer the chat input takes the focus back only when nothing else has it.
- The question card is part of the chat, not a dialog: Tab moves on past its last control instead
  of going round inside the card.
- The notice of a scheduled run that waits for your approval stays until you close it; the other
  notices still close by themselves after 12 seconds.

## Admin → Skills: Importing a Skill as a Zip Works Again

**Import Skill (.zip)** failed for every file, even a correctly built skill, with

> Failed to import skill: No skill file uploaded

The server never read the uploaded file. Imports now install the skill.

- A zip made with macOS Finder's **Compress** is accepted: its `__MACOSX` folder and `.DS_Store`
  files are left out.
- Importing a skill that is already installed asks whether to replace it. **Replace** swaps its
  files for the ones in the zip; files the zip does not carry are removed.
- Each import is recorded in the audit log.

## Chat: The "AI-generated" Badge Shows in Full Under Very Short Answers

Under a one- or two-word answer, such as "OK", the badge saying what the answer is based on was cut
down to its sparkle icon, and the name of the model and the other sources could not be seen. The
answer's bubble now leaves room for the badge, however short the answer; in a narrow pane such as
the Outlook add-in, the badge still shortens to "AI" as before.

## Projects: The Add Dialog and the Document Preview Work Better With the Keyboard

Keyboard and screen-reader users had a harder time than needed in a project's **Add item** dialog
(opened with **Add documents**) and in the document preview.

- **Kinds of item in the add dialog** (Upload, Text, Web page, …) are one stop in the Tab order.
  The arrow keys move to the previous or next kind and open it, Home and End go to the first and
  last. A kind that cannot be used is opened too and says why. Before, every kind was its own Tab
  stop and the arrow keys did nothing.
- **Document preview** (**Preview (PDF)** on a project document, and the preview of a chat source)
  is announced as a dialog named after the document. Its text can be scrolled with the keyboard,
  Enter and Shift+Enter step through the highlighted passages, and the position ("3 of 12") is
  read out. Tab stays inside the preview, and when it closes the focus goes back to the control
  that opened it.
- **Already linked or added** documents and pages in the add dialog say so in a clearly readable
  label. Before, the label was dimmed together with the row and was hard to read.

## Admin: Creating Users Works When iHub Runs over Plain HTTP

On an installation opened over plain HTTP by host name (such as `http://intranet-host:3000`, not
`localhost`), **Admin → Users → Add User** stopped with an error page instead of showing the form:

> TypeError: crypto.randomUUID is not a function

Browsers offer that function only over HTTPS or on `localhost`. The form now opens, and the server
assigns the new user's ID when the user is saved.

- The same error also hit the browser extension, Nextcloud embed, Office integration and Copilot
  agent settings when they loaded or when a starter prompt was added. Those pages now work over
  plain HTTP too.
