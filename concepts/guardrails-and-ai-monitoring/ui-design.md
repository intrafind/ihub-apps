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
4. **What to do.** A segmented control *Observe / Warn / Mask / Block* (*Mask* is not offered for a
   model check). Under *Warn*, checkboxes for the choices the user gets: *Edit*, *Send masked*, *Send
   anyway*. Under *Mask*, a checkbox "Show the real values to the user in the answer"
   (pseudonymization). Under every action, "If the check fails or times out" with *Let the message
   through* / *Refuse the message*.
5. **In the browser.** A switch "Also check in the browser while the user types", with *Test mode*
   (nothing is shown to users) or *Active*, and a checkbox "Also use the model in the browser"
   (disabled with a hint when the platform has switched the browser model off).
6. **Where it applies.** Pickers for platform, models, apps, groups and tools (tool globs with a
   "matches 14 tools" counter, as #3195 proposes).
7. **Try it.** A text box and a **Test** button. For patterns the result highlights each hit with
   its label and shows what the provider would receive after masking. For a model check it shows the
   verdict, the categories, the confidence and the time the check took. This panel is the most
   important part of the page: it lets an administrator see false positives before switching from
   Observe to Block.

Switching from Observe to Block or Mask asks for confirmation and shows the hits of the last 7 days:
"This would have blocked 132 messages of 41 people."

## Admin → Security → Guardrails → Evaluation

A second tab on the guardrails page.

- **Sets**: the shipped German and English sets and the administrator's own, with the number of texts
  and kinds. **Upload set** takes JSONL or CSV; **New set** opens an editor where the administrator
  pastes a text and marks findings by selecting them.
- **New run**: pick a set and one or more detectors or guardrails (patterns, entity model on the
  server, model in the browser, a model check with its model and policy). **Start** runs it in the
  background; the list shows its progress.
- **Result**: a table per detector and kind with *Right*, *Missed*, *Invented*, precision and
  recall, with the numbers as links to the texts. Missed findings are outlined, invented ones
  struck through. **Compare** puts two runs side by side.
- The guardrail list shows the last evaluation result next to the observed hits.

## Admin → Usage Reports → Safety

A new tab between **Reliability** and **Requests**. It shares the time range of the other tabs.

- **KPI cards**: checks, hits, blocked, masked, warned (with how many were sent anyway), observed
  ("would have blocked"), errors and timeouts. Each with the change against the previous period, like the overview cards.
- **Hits over time**, stacked by action, with observed hits as a hatched series.
- **Top guardrails** and **Where they fired** (by app, model, tool), as the existing breakdown
  tables, sortable, with CSV.
- **Browser check**: warnings shown, and what users did: edited, sent masked, sent anyway; in test
  mode, how often it would have warned.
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
- **Warning while typing** (browser check): the finding is underlined, with a tooltip "Looks like an
  IBAN". On send, a small dialog: "This message looks like it contains personal data (IBAN, 1 name).
  **Edit** · **Send masked** · **Send anyway**". The choices are those the administrator allowed.
- **Warning from the server**: the same dialog, when the browser check is off or missed it.
- **Warning on an answer**: a yellow notice above the answer with the administrator's text.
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
   *Replace with labels*. A line under it says where the document goes, from the app's engines:
   "Processed on this server by the entity model" or "Processed on this server and by *Llama 3.3 on
   our GPUs*".
2. **Review**: pages on the left as images with the findings highlighted in a colour per kind. On
   the right a list grouped by kind with counts ("Names 23, E-mail 4, IBAN 1"), each finding with a
   checkbox. Clicking a finding scrolls to it.
   - Drawing a box on a page adds a manual finding.
   - Selecting a word offers "Redact every occurrence".
   - Each finding shows which engine found it (entity model, LLM, pattern) in its tooltip.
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
