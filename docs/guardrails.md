---
description: "Stop secrets and other content from reaching a model or an answer: content guardrails, their actions and the ready set."
audience: admin
type: reference
---

# Content Guardrails

Content guardrails check what is sent to a model and what comes back. A guardrail can observe,
warn or block. Every model call passes them: chats, workflows, agents, scheduled tasks and the
`/v1` API.

iHub ships two guardrails:

| Guardrail | Starts | What it does |
| --- | --- | --- |
| **Secrets of this installation** | On in new installations, off after an update | Blocks a message or an answer that contains an API key, password or signing secret of this iHub installation |
| **Personal data** | Off | Observes e-mail addresses, phone numbers, IBANs, credit card numbers and German tax IDs |

You manage them under **Admin → Platform → Guardrails**. A change applies to the next model call;
no restart is needed. The guardrails are kept in `contents/config/guardrails.json`.

## The Guardrails page

The list shows each guardrail with what it checks (message, answer), how it detects, where it
applies, its action and its hits of the last 7 days. A guardrail that only observes says how many
messages it recorded and links to them in the Safety report. A guardrail that is off offers **Turn
on in observe mode**. **New guardrail** starts from a template (personal data, keys and passwords,
banned words) or from an empty form.

The edit page has six parts: name and message (with a preview of what people see), what to check,
how to detect, what to do, where it applies, and **Try it**. Try it checks a sample text with the
settings of the form, saved or not, and marks each hit with what it is. The sample is not saved and
not written to any log.

When a change makes a guardrail start warning or blocking, iHub asks first and says how many
messages of how many people it would have acted on in the last 7 days. Start a new guardrail in
observe mode, look at its hits, then switch.

If another admin saved the guardrails while you edited, your save is refused and nothing is lost:
reload and apply your change again.

## What a guardrail has

| Field | Meaning |
| --- | --- |
| `id`, `name`, `message` | The id, the name, and the text people see when it acts, per language (`en` is required) |
| `enabled` | On or off |
| `stages` | `input` (the request) and `output` (the answer) |
| `scope` | What it reads of the request: `userMessage`, `attachments` (default both), `history`, `systemPrompt` |
| `detectors` | What it looks for: `builtin` patterns, a `wordlist`, a `regex`, or `secrets` |
| `action` | `observe`, `warn` or `block` |
| `unattended` | What `warn` does where nobody can answer: `observe` (default) or `block` |
| `onError` | What happens when a check fails: `closed` refuses, `open` lets it through. Default `closed` for `block` |
| `appliesTo` | `platform: true`, or lists of `models`, `apps` and `groups`. Add `externalModelsOnly: true` to skip models that run on your own servers |

## Skip models on your own servers

A guardrail can leave out models that run on your own servers, so only cloud models are checked.

1. Under **Admin → Models**, open the model and tick **Runs on our own servers** (`hosting: "internal"`).
2. Under **Admin → Platform → Guardrails**, open the guardrail and tick **Only models outside the company** (`appliesTo.externalModelsOnly`).

A model without the tick counts as a model outside the company, so it is always checked.

## What people see

- **A blocked message**: the answer is not started. The chat shows the guardrail's message instead
  of an answer, with a line that names the guardrail and what it found, for example "Not sent to
  the model: the content rule “Project code names” found a listed word." The `/v1` API returns
  `403` with the code `GUARDRAIL_BLOCKED`.
- **A blocked answer**: the answer stops. Its text is replaced by the guardrail's message, with a
  line such as "Withdrawn: the content rule “Secrets of this installation” found an API key".
  The line says what kind of content was found, never the text itself.
  The `/v1` chat completions API ends the answer with the finish reason `content_filter`; the
  `/v1/responses` API returns an `incomplete` response with the reason `content_filter`. A withdrawn
  answer is not checked against a requested JSON schema and is not retried.
- **A warning on an answer**: the answer is shown, with the guardrail's message above it.
- **A warning on a message**: for now, it acts as the guardrail's `unattended` action. The dialog
  that lets people edit or send anyway comes in a later version.

## Large attachments

A message with a large attachment is checked in a separate thread, so the check does not slow
down other people's requests. A custom pattern gets more time on a long text: 20 ms, plus 5 ms
for every 100,000 characters, at most 1 second. A pattern that still runs out of time follows the
guardrail's **On error** setting. To leave attachments out of a guardrail, clear **Attached files**
under **What to check**.

## How answers are checked

The end of an answer that could still become a match is held back until the next piece arrives.
Everything else is shown at once, so an answer without a candidate is not slowed down. At most
256 characters are held back. A custom pattern on answers must therefore match at most 256
characters. With a word list or a custom pattern, the held part always starts at the beginning of a
word, so a listed word is not found at the end of a longer word.

When the model calls a tool, the arguments of the call are checked with the answer before the tool
runs. Tool calls are sent on only after that check. A blocked finding there withdraws the answer,
and no tool runs.

## What is recorded

Nothing records the matched text. Each call record in [Usage Reporting](usage-reporting.md) says
how many guardrails were checked, how many found something and the strongest action; a refused call
has the outcome `blocked`. With usage tracking on, each finding also writes one event to
`contents/data/guardrail-events/`, with the kinds and positions, never the text. The metrics
`ihub.guardrail.checks` and `ihub.guardrail.duration` are described in
[Telemetry](telemetry.md).

**Admin → Usage Reports → Safety** shows these events: counts against the previous period, events
over time by action, each guardrail, where they fired (app, model, surface, kind) and the events
themselves, with a link to the request. See [Usage Reporting](usage-reporting.md#safety).

## Admin API

| Route | Result |
| --- | --- |
| `GET /api/admin/guardrails` | All guardrails, with an `ETag` |
| `GET /api/admin/guardrails/{id}` | One guardrail |
| `POST /api/admin/guardrails` | Creates one: `201` with `Location`; `409` when the id exists |
| `PUT /api/admin/guardrails/{id}` | Changes one; `If-Match` gives `412` when it changed meanwhile |
| `DELETE /api/admin/guardrails/{id}` | Removes one: `204` |
| `GET /api/admin/guardrail-templates` | Starting points: personal data, secrets, banned words |
| `POST /api/admin/guardrails/_test` | Body `{ guardrail, text }`: the findings and the verdict, not written to the audit log |

Switching a guardrail from observing to warning or blocking writes an audit entry. So does every key
or password of this installation that a guardrail finds: the entry names the person, the guardrail and
the kind of content, never the text.
