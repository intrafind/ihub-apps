# Fixes — Unreleased

## Personal apps: copying a company app no longer fails

**For:** users

**Copy an existing app** offered company apps that a personal app could not hold, and creating the
copy ended with this message:

> The app could not be created

A personal app now holds the company apps in use, for example 10 conversation starters and
instructions of up to 32,000 characters. Before you create a copy or a template, the screen lists
what the new app leaves out of its source.

**Learn more:** [Personal apps → What a personal app can contain](../../personal-apps.md#what-a-personal-app-can-contain)

## Personal apps: changing an app in the builder keeps its conversation starters

**For:** users

Changing an app in the builder's conversation could drop conversation starters from an app with
more than four. The builder now keeps the number of starters and input fields the app may have.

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

## Copy buttons work over plain HTTP

**For:** users · admins

When iHub was opened over plain HTTP by a host name, such as `http://intranet-host:3000`, the Copy
buttons did nothing. Copying an answer, a code block or a share link left the clipboard unchanged,
and some buttons still showed "Copied".

Copy now works there too. A button shows "Copied" only when something was copied; if nothing was,
the text stays on screen for you to select.

**For admins:** the same applies to the Copy buttons in the Admin UI, such as for an API key, the
Office manifest URL, the Nextcloud embed URL and the client secret of the Copilot agent, which is
shown only once.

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
