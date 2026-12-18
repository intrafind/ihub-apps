# Guardrails and the Safety view: screens

Status: proposal, 2026-12-18. Read [README.md](README.md) first. Screens follow the existing admin
layout and the iHub 6 look. New components: the test panel and the redaction review view.

## Admin → Security → Guardrails

A list page like **Admin → Prompts**.

- Columns: name, what it checks (chips: *Input*, *Answer*, *Tool arguments*, *Tool results*), how
  it detects (*Patterns*, *Model check*, *Webhook*), action (*Block*, *Mask*, *Observe* as a
  coloured badge), attached to (for example "Platform", "3 models", "2 apps"), hits in the last 7
  days with a small trend line, on/off switch.
- A guardrail in **Observe** with many hits shows a hint in the row: "Would have blocked 132
  messages in 7 days. Review hits".
- **New guardrail** offers templates: *Personal data*, *Secrets of this installation*, *Prompt
  injection (model check)*, *Confidential subjects (model check)*, *Off-topic use of an app (model
  check)*, *Banned words*, *Company DLP service (webhook)*. A template fills the form; nothing is
  saved until the administrator saves.

### Edit page

Sections, top to bottom:

1. **Name and message.** The message users see when this guardrail blocks, in each language. A
   preview shows the message as it will look in the chat.
2. **What to check.** Checkboxes for the stages, and for input the parts (system prompt, user
   message, earlier messages, attachments). Default: user message and attachments.
3. **How to detect.**
   - Built-in patterns are toggles with a one-line example ("IBAN: DE89 3704 0044 0532 0130 00").
   - Custom patterns get a label and a regular-expression field with a syntax check.
   - **Model check**: a model picker (only models with structured output, local models first), a
     **Policy** text area with the template's text, the categories as editable chips, a confidence
     slider, and **Timing**: *Interrupt* ("No waiting. The answer is replaced if the check
     objects.") or *Hold* ("The answer appears only after the check."). In observe mode a
     **Sample** field ("Check 10 % of requests") and an estimate of the calls per day from the last
     week's traffic.
4. **What to do.** A segmented control *Observe / Mask / Block* (*Mask* is not offered for a model
   check). Under *Mask*, a checkbox "Show the real values to the user in the answer"
   (pseudonymization). Under every action, "If the check fails or times out" with *Let the message
   through* / *Refuse the message*.
5. **Where it applies.** Pickers for platform, models, apps, groups and tools (tool globs with a
   "matches 14 tools" counter, as #3195 proposes).
6. **Try it.** A text box and a **Test** button. For patterns the result highlights each hit with
   its label and shows what the provider would receive after masking. For a model check it shows the
   verdict, the categories, the confidence and the time the check took. This panel is the most
   important part of the page: it lets an administrator see false positives before switching from
   Observe to Block.

Switching from Observe to Block or Mask asks for confirmation and shows the hits of the last 7 days:
"This would have blocked 132 messages of 41 people."

## Admin → Usage Reports → Safety

A new tab between **Reliability** and **Requests**. It shares the time range of the other tabs.

- **KPI cards**: checks, hits, blocked, masked, observed ("would have blocked"), errors and
  timeouts. Each with the change against the previous period, like the overview cards.
- **Hits over time**, stacked by action, with observed hits as a hatched series.
- **Top guardrails** and **Where they fired** (by app, model, tool), as the existing breakdown
  tables, sortable, with CSV.
- **Model checks**: verdicts by category, p50 and p95 latency, timeouts, and "verdict before the
  first word" as a share. A low share is the sign to switch to a faster model or to *Hold*.
- **Events**: a table with time, user (by the tracking mode), app, guardrail, label or category,
  stage, action. Clicking an event opens the request in the **Requests** tab. The table never shows
  matched text; the detail shows "IBAN at characters 120–142 of the user message".

The **Requests** tab shows a shield badge on calls with a guardrail hit, and the model check's own
calls appear with surface *Guardrails*.

## What users see in the chat

- **Blocked message**: the composer keeps the text, and a notice under it shows the administrator's
  message, for example "This message contains personal data, which this assistant may not send.
  Remove it or use the app *Internal HR assistant*." The matched text is not repeated; the user can
  see their own message.
- **Masked message**: a small shield icon on the user's message with the tooltip "Personal data was
  replaced before it was sent to the model". The text in the chat stays as typed.
- **Answer stopped by a model check** (*Interrupt*): the streamed text fades out and is replaced by
  the administrator's message. No partial text stays in the chat. The user may already have read
  part of it: *Interrupt* removes an answer, it cannot make it unseen. Guardrails where that matters
  use *Hold*.
- **Answer on hold** (*Hold*): the usual "thinking" indicator; nothing else changes for the user.
- **Dropped tool result**: the activity line of the tool says "Content withheld by a safety check",
  so the user understands why the answer lacks it.

## The redaction app

A tile **Redact a document** on the start page, opening `/redact`.

1. **Upload**: drop zone for PDF, Word and text files, several at once. A choice *Black out* or
   *Replace with labels*. A line under it: "Your document is processed on this server and is not
   sent to an AI model." (Shown only when no model check is configured for redaction.)
2. **Review**: pages on the left as images with the findings highlighted in a colour per kind. On
   the right a list grouped by kind with counts ("Names 23, E-mail 4, IBAN 1"), each finding with a
   checkbox. Clicking a finding scrolls to it.
   - Drawing a box on a page adds a manual finding.
   - Selecting a word offers "Redact every occurrence".
   - A finding the detector is unsure about is marked with a dotted outline, unticked by default
     for names that occur once, ticked for patterns with a valid checksum.
3. **Download**: the redacted file, and optionally the report and, for labels, the mapping file.
   After the download: "Delete the original now" (recommended) or keep it until the usual cleanup.

The review view must work with the keyboard: the list of findings is the primary control, and the
page view follows the focus. Each highlight has an accessible name ("Name, page 2").

## Walkthrough

German texts go into `shared/i18n/de.json` with the rest. The walkthrough for the pull request
covers the guardrail edit page with the test panel, the Safety tab, a blocked message in the chat,
an answer stopped by a model check, and the redaction app from upload to download, in light, dark
and German.
