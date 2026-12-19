# Guardrails and the Safety view: screens

Status: proposal, 2026-12-18, updated 2026-12-19 with the panel results. Read [README.md](README.md)
first. Screens follow the existing admin layout and the iHub 6 look, with the theme's colour tokens
in light and dark. New components: the test panel, the warning dialog, the findings line under the
composer and the redaction review view.

## Admin → Guardrails

A new item **Guardrails** in the **Platform** section of the admin menu, next to **Security**, and
an entry in the command palette. Route `/admin/guardrails`, with `/admin/guardrails/new` and
`/admin/guardrails/:id`. It sits under `/admin`, so no `KNOWN_ROUTES` change is needed. The page has
the tabs **Guardrails**, **Evaluation** (#4433) and **Entity models** (#4434).

The list is like **Admin → Prompts**.

- Columns: name, what it checks (chips: *Input*, *Answer*, *Tool arguments*, *Tool results*), how
  it detects (*Patterns*, *Word list*, *Secrets*, *Entity model*, *Model check*, *Webhook*),
  action (*Observe*, *Warn*, *Mask*, *Block* as a coloured badge with a text label), applies to
  (for example "Platform", "3 models", "2 apps"), hits in the last 7 days with a small trend line,
  the browser badge (*Off*, *Test*, *Active*), the last evaluation result, on/off switch.
- A guardrail in **Observe** with many hits shows a hint in the row: "Would have blocked 132
  messages in 7 days. Review hits".
- A switched-off shipped guardrail, such as *Personal data*, offers **Turn on in observe mode**.
- **New guardrail** offers templates: *Personal data*, *Secrets of this installation*, *Banned
  words*, and with later stories *Prompt injection (model check)*, *Confidential subjects (model
  check)*, *Off-topic use of an app (model check)*, *Company DLP service (webhook)*. A template
  fills the form; nothing is saved until the administrator saves.
- When the feature `guardrailBrowserModel` is on, a status card shows the browser model: version,
  size, checksum state, and the path for placing files by hand.

### Edit page

Sections, top to bottom. Detector types, tool pickers and timing appear only once their story has
shipped.

1. **Name and message.** The message users see when this guardrail blocks or warns, in each
   language. A preview shows the message as it will look in the chat.
2. **What to check.** Checkboxes for the stages, and for input the parts (system prompt, user
   message, earlier messages, attachments). Default: user message and attachments.
3. **How to detect.**
   - Built-in patterns are toggles with a one-line example ("IBAN: DE89 3704 0044 0532 0130 00").
   - Custom patterns get a label and a regular-expression field with a syntax and safety check.
     Word lists get a text area.
   - **Entity model** (#4434): kinds, minimum score, and a state line ("Installed, 212 MB,
     loaded" / "Not installed: Install" / "Failed: see log").
   - **Webhook** (#4434): URL, credential, timeout, and a **Test** button.
   - **Model check** (#4435): a model picker grouped "Runs on your servers" and "Cloud", with a hint
     for cloud models that the content goes to a second provider. Models with prompted structured
     output are marked "by instruction"; models without structured output are not offered. A
     **Policy** text area with the template's text, the categories as editable chips, a confidence
     slider. In observe mode a **Sample** field ("Check 10 % of requests").
4. **What to do.** A segmented control *Observe / Warn / Mask / Block* (*Mask* is not offered for a
   model check).
   - Under *Warn*: checkboxes for the user's choices (*Edit*, *Send masked*, *Send anyway*).
   - Under *Mask*: "Show the real values to the user in the answer" (pseudonymization), and the
     external tools that may get real values.
   - Under *Block* with a model check: **Timing** as two radio cards, *Interrupt* ("No waiting. The
     answer is replaced if the check objects.") and *Hold* ("The answer appears only after the
     check."), with a note that the API, MCP, A2A, voice mode and scheduled runs always hold.
   - Under *Warn* and *Block*: **Users may send anyway** as *No* / *Yes* / *Only these groups*
     (group picker), and "Ask for a reason". Hidden for answers-only guardrails. The secrets
     template starts on *No*.
   - Under every action: "If the check fails or times out" with *Let the message through* /
     *Refuse the message*.
   - **Unattended calls**: "Where nobody can answer a warning (workflows, scheduled tasks, the
     API)": *Only record it* / *Block*.
5. **In the browser.** A switch "Also check in the browser while the user types", with *Test mode*
   (nothing is shown to users) or *Active*. A note says that custom patterns and word lists are
   sent to users' browsers and can be read there. Not offered for a guardrail with only secrets.
   A checkbox "Also use the model in the browser", with the model's size and evaluation result. It
   is disabled with a hint naming **Admin → Features** when the feature is off. When the guardrail
   has no entity model on the server, a hint says that names are then checked only in browsers.
6. **Where it applies.** Pickers for platform, models, apps and groups, and with #4434 tools: tool
   globs with a "matches 14 tools" preview. When nothing matches: "No tools match right now", with
   the list of connected servers.
7. **Try it.** A text box and a **Test** button. For patterns the result highlights each hit with
   its label and shows what the provider would receive after masking. For a model check it shows the
   verdict, the categories, the confidence, the time the check took and "Structured output: native
   / by instruction". This panel is the most important part of the page: it lets an administrator
   see false positives before switching from Observe to Block.

Switching from Observe to Warn, Block or Mask asks for confirmation and shows the hits of the last 7
days and the last evaluation result: "This would have blocked 132 messages of 41 people."

### Entity models tab (#4434, #4437)

A short list of the models in the catalogue, with version, size, memory, licence, checksum state
and the actions **Install** and **Remove**. The state refreshes while an install runs. A line shows
where to place the files by hand: `contents/data/entity-models/<modelId>/`.

## Admin → Guardrails → Evaluation

A tab of the guardrails page, route `/admin/guardrails/evaluation`. Run results open at
`/admin/guardrails/evaluation/runs/:runId`, a comparison at
`/admin/guardrails/evaluation/compare`.

- **Sets**: the shipped German and English sets (badge *Shipped*) and the administrator's own, with
  language, number of texts and kinds. Actions *View*, *Duplicate*, *Export*, *Delete*. **Upload
  set** takes JSONL or CSV and lists import errors by line. **New set** opens an editor where the
  administrator pastes a text and marks findings by selecting them; the findings list is the
  primary control.
- **New run**: pick a set and one or more detectors or guardrails (patterns, entity model on the
  server, model in the browser, a model check with its model and policy). A cost line for model
  checks: "This run makes 200 calls to *small-local*". **Start** runs it in the background.
- **Runs**: set, detectors, started by and when, a state chip with progress, and *Open*, *Compare*,
  *Cancel*, *Delete*. A run on a set or guardrail that changed since shows a *Stale* badge.
- **Result**: a summary sentence, then a table per detector and kind with *Right*, *Missed*,
  *Invented*, precision and recall. Kinds the detector cannot find show "not covered". Kinds with
  fewer than 30 examples show "Few examples: treat as a rough guide". For masking, "Texts that would
  leak". The numbers are buttons ("12 missed names, show texts") that open the texts in a side
  drawer.
- **Text view**: the text with expected and found spans. Never colour or strike-through alone:
  missed spans get a dashed outline and a "Missed" tag, invented ones a "False alarm" tag, right
  ones a check icon. A legend above.
- **Threshold table** for detectors with a score: precision and recall at 0.5 to 0.9. **Use this
  threshold** opens the guardrail with the value filled in, not saved.
- **Compare**: two runs as two columns per kind with the difference (+3 / -2) as text and an icon,
  and a warning when the two runs used different versions of a set.
- No charts: tables are enough and accessible.

## Admin → Usage Reports → Safety

A new tab between **Reliability** and **Requests**. It shares the time range of the other tabs and
reuses the existing usage components.

- **KPI cards**: checks, hits, blocked, masked, warned (with how many were sent anyway), observed
  ("would have blocked"), errors and timeouts. Each with the change against the previous period,
  like the overview cards.
- **Hits over time**, stacked by action, with observed hits as a hatched series.
- **Top guardrails** and **Where they fired** (by app, model, tool), as the existing breakdown
  tables, sortable, with CSV.
- **Browser check**: warnings shown, and what users did: edited, sent masked, sent anyway,
  dismissed; in test mode, how often it would have warned; with the browser model, how often it
  loaded, failed or was skipped.
- **Model checks**: verdicts by category, p50 and p95 latency, timeouts, and "verdict before the
  first word" as a share. A low share is the sign to switch to a faster model or to *Hold*.
- **Events**: a table with time, user (by the tracking mode), app, guardrail, kind or category,
  stage, action. Clicking an event with a model call opens the request in the **Requests** tab. An
  event refused before the model call says "Refused before the model call" and links to the
  conversation. The table never shows matched text; the detail shows "IBAN at characters 120 to 142
  of the user message".

The **Requests** tab shows a shield badge on calls with a guardrail hit, accepts a request id from
a deep link, and lists the model check's own calls with surface *Guardrails* and outcome *Blocked
by a guardrail*.

## What users see in the chat

- **Blocked message**: the composer keeps the text, and a notice under it shows the administrator's
  message, for example "This message contains personal data, which this assistant may not send.
  Remove it or use the app *Internal HR assistant*." The matched text is not repeated.
- **Findings while typing** (browser check): a line under the composer lists the findings by kind
  ("Looks like personal data: 1 IBAN, 2 names. Checked on your device."), announced politely to
  screen readers. Underlining inside the text can come later. With the browser model, a finding can
  be dismissed for this message.
- **Warning dialog on send**: "This message looks like it contains personal data (IBAN, 1 name).",
  then **Edit** (the default button), **Send masked** and **Send anyway**, as the administrator
  allowed. **Send masked** explains: "The values are replaced by placeholders such as [IBAN_1]. The
  chat keeps the placeholders." The same dialog appears when the server warns because the browser
  check was off or missed it. Send masked is not offered when a finding is in an attachment.
- **Blocked message that may be overruled**: the notice under the composer adds **Send anyway**.
  If a reason is required, a short field "Why do you need to send it?" appears first; **Send
  anyway** stays disabled until it is filled.
- **Overruled message**: under the user's message a mark with a warning icon, "Sent despite the
  guardrail *Secrets of this installation* (1 API key)", and the reason if one was given. It stays
  after a reload, in exports and in shared chats. Keyboard reachable, announced as text.
- **Warning on an answer**: a yellow notice above the answer with the administrator's text.
- **Protected message** (#4434): a small "Protected" chip with a shield icon under the user's
  message. Popover: "2 values were sent to the model as placeholders: 1 e-mail, 1 name." No values.
  The text in the chat stays as typed. Keyboard reachable.
- **Answer withdrawn by a model check** (*Interrupt*): the notice replaces the text in the same
  bubble, which keeps its place. It shows a shield icon, the administrator's message and a muted
  line "Withdrawn by a safety check". It is announced through `role="status"`; focus stays where it
  was. Regenerate is hidden for a withdrawn answer. No partial text stays, also after a reload. The
  user may already have read part of it: *Interrupt* removes an answer, it cannot make it unseen.
  Guardrails where that matters use *Hold*.
- **Answer on hold** (*Hold*): the usual waiting indicator. After 3 seconds a small line "Checking
  the answer" explains a long wait.
- **Withheld tool result**: the activity line of the tool says "Content withheld by a safety check"
  with the guardrail's name, so the user understands why the answer lacks it.

## The redaction app

A tile **Redact a document** on the start page, opening `/apps/redact-document`. It appears only
when the preview feature `redaction` is on.

1. **Upload**: drop zone for PDF, Word (`.docx`) and text files, several at once, with the limits
   shown. A choice *Black out* or *Replace with labels*. A line under it says where the document
   goes, from the app's engines: "Processed on this server by the entity model" or "Processed on
   this server and by *Local model on our servers*".
2. **Review**, in two layouts:
   - **PDF**: on desktop three columns: thumbnails, the page as an image, the findings list.
     Findings are outlined with a light fill in a colour per kind, plus a kind label, never colour
     alone. Manual boxes get a different outline. A "Hide highlights" toggle. Drawing a box on a
     page adds a finding.
   - **Word and text**: a text view that keeps paragraphs, headings and simple tables, and labels
     the parts (Header, Footer, Footnotes). Selecting text adds a finding. Pictures in Word appear
     as findings "Picture", ticked by default.
   - The list is grouped by kind with counts ("Names 23, E-mail 4, IBAN 1"), each finding with a
     checkbox. Clicking a finding scrolls to it. Selecting a word offers "Redact every
     occurrence". Each finding shows which engine found it (entity model, LLM, pattern).
   - Each page shows a state: "Checked automatically", "Checked by you" or "Not checked" (scanned
     pages without word positions).
   - On tablets two columns. On phones only the list and a full-screen page view; drawing boxes
     says "Use a larger screen to add boxes".
3. **Summary**: the engines used, counts per kind, the pages not checked, and for signed PDFs that
   the signature is removed. One **Confirm and download**.
4. **Download**: the redacted file, and optionally the report and, for labels, the mapping file
   (offered once). "Delete the original now" is ticked by default; otherwise it is deleted after the
   retention time.

The review must work with the keyboard: the list of findings is the primary control, and the page
view follows the focus. Each highlight has an accessible name ("Name, page 2"). Page images sit in
a dimmed frame in dark mode and are never inverted. The dotted "unsure" outline is left out until
detectors give a calibrated confidence.

## Walkthrough

German texts go into `shared/i18n/de.json` with the rest. Each pull request that changes what a user
or admin sees adds its own walkthrough journey, following the slices in the README's "Delivery":

- #4432: a blocked message; the edit page with **Try it** and the Safety tab (light, dark, German,
  phone for the list); the server warning with **Send anyway**; the findings line and **Send
  masked**.
- #4433: the Evaluation tab from a run to the text drawer.
- #4434: the "Protected" chip, a withheld tool result, the entity model install.
- #4435: an answer withdrawn by a model check, and a held answer.
- #4436: the redaction app from upload to download, on desktop and phone, in dark and German.
- #4437: the feature flag, the model status, and a name found while typing.
