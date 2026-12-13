# Fixes — 5.7.6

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
