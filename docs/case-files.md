---
description: "Save how an answer was made as one file for support: what it holds, what is replaced, who can save it."
audience: admin
type: how-to
---

# Case Files

A case file shows somebody without access to your iHub why an answer went wrong. It is one JSON file about one answer, or about one run of an agent, a workflow or a scheduled task. iHub never sends it: you save it and decide who gets it.

## Save a case file as an admin

1. Open **Admin → Runs** and select the run, or find the rating in **Admin → Feedback → Feedback**.
2. Select **Save case file**.

The file never holds a text of the chat. iHub writes each download to the audit log. In **Admin → Feedback**, the button is missing at ratings given before this version.

## Let users save their own answers

Turn on **Admin → Features → Case Files** (`caseFiles`). It is off by default.

Below an answer, users then select **More actions → Save for support** and choose:

- **Without texts:** the same file an admin gets.
- **With texts:** also the chat up to this answer, the documents and tool results it used, and the instructions of the app.

iHub shows the whole file before it is saved. For a file with texts, users confirm that they have read it.

**Before you turn this on:** a file with texts holds the instructions of the app. Users then see these instructions in full.

## What a file without texts holds

| In the file | Not in the file |
| ----------- | --------------- |
| iHub version, model, provider and model settings | The name or id of the app, the chat, the project or the user |
| Each call to the model: duration, retries, tokens, how it ended | Questions, answers, instructions, documents |
| Each tool call: tool id, duration, size of the result | Values of tool inputs, tool results, names of connected systems |
| Error codes and status codes | Error messages |
| The rating | The comment of the rating |
| The type and length of each text | The text |

The file also holds the id of the run, so that you can find it again, and a checksum of the app's configuration. Two files with the same checksum come from the same configuration.

Tool ids and model ids are in the file as you named them. Do not use names there that must stay in your company.

## What iHub replaces in a file with texts

The same value gets the same placeholder in the whole file, for example `[EMAIL_1]`.

- E-mail addresses, phone numbers, IBANs, credit card numbers and German tax ids
- API keys and private keys
- Keys and passwords of your iHub installation that have 16 characters or more and look random
- Web addresses, IPv4 addresses, network paths such as `\\server\folder`, and server names that end in `.local`, `.internal`, `.intern`, `.intranet`, `.corp` or `.lan`
- The name, the user name and the user id of the person who saves the file

**iHub does not find** the names of other people, postal addresses, business secrets, short passwords or passwords made of words, or server names under a public domain that stand alone in a text. Read the file before you give it to anyone.

Pictures are never in the file. iHub cuts a text after 200,000 characters. It leaves out what goes beyond 2 million characters in total, and marks both in the file.

## When there is no file

A case file is made from the [record of the answer](chat-evidence.md). iHub returns `EVIDENCE_NOT_RECORDED` when there is none:

- The records are turned off (`chats.evidence.enabled`).
- The person was not signed in.
- The chat or the answer was deleted.
- The answer is not finished yet.

## API

| Endpoint | Who | Texts |
| -------- | --- | ----- |
| `GET /api/runs/{runId}/case-file?content=none\|masked` | The person whose run it is, with `caseFiles` on. An admin cannot read another person's run here. | `masked`: yes, with values replaced |
| `GET /api/admin/runs/{runId}/case-file` | Admins, written to the audit log | Never |

The file starts with `"format": "ihub-case-file"` and `"version": 1`. New fields can be added within a version.

In a file with texts, `texts` holds each text once under a short name such as `t1`. The steps refer to that name. `masked` counts how many different values iHub replaced of each kind.
