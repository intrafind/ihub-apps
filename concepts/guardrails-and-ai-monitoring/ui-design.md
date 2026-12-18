# Guardrails, cost and AI monitoring: screens

Status: proposal, 2026-12-18. Read [README.md](README.md) first. Screens follow the existing admin
layout and the iHub 6 look; no new components are needed except the test panel.

## Admin → Security → Guardrails

A list page like **Admin → Prompts**.

- Columns: name, what it checks (chips: *Input*, *Answer*, *Tool arguments*, *Tool results*),
  action (*Block*, *Mask*, *Observe* as a coloured badge), attached to (for example "Platform",
  "3 models", "2 apps"), hits in the last 7 days with a small trend line, on/off switch.
- A guardrail in **Observe** with many hits shows a hint in the row: "Would have blocked 132
  messages in 7 days. Review hits".
- **New guardrail** offers templates: *Personal data*, *Secrets of this installation*, *Prompt
  injection in tool results*, *Banned words*, *Company DLP service (webhook)*. A template fills the
  form; nothing is saved until the administrator saves.

### Edit page

Sections, top to bottom:

1. **Name and message.** The message users see when this guardrail blocks, in each language. A
   preview shows the message as it will look in the chat.
2. **What to check.** Checkboxes for the stages, and for input the parts (system prompt, user
   message, earlier messages, attachments). Default: user message and attachments.
3. **How to detect.** A list of detectors. Built-in patterns are toggles with a one-line example
   ("IBAN: DE89 3704 0044 0532 0130 00"). Custom patterns get a label and a regular expression
   field with syntax check. The classifier asks for a model and shows its expected cost per call.
4. **What to do.** A segmented control *Observe / Mask / Block*. Under *Mask*, a checkbox "Show
   the real values to the user in the answer" (pseudonymization). Under every action, "If the check
   fails" with *Let the message through* / *Refuse the message*.
5. **Where it applies.** Pickers for platform, models, apps, groups and tools (tool globs with a
   "matches 14 tools" counter, as #3195 proposes).
6. **Try it.** A text box and a **Test** button. The result highlights each hit in the text with
   its label and shows what the provider would receive after masking. This is the most important
   part of the page, because it lets an administrator see false positives before switching from
   Observe to Block.

## Admin → Usage Reports → Safety

A new tab between **Reliability** and **Requests**. It shares the time range of the other tabs.

- **KPI cards**: checks, hits, blocked, masked, observed, detector errors. Each with the change
  against the previous period, like the overview cards.
- **Hits over time**, stacked by action.
- **Top guardrails** and **Where they fired** (by app, model, tool), as the existing breakdown
  tables, sortable, with CSV.
- **Events**: a table with time, user (by the tracking mode), app, guardrail, detector label,
  stage, action. Clicking an event opens the request in the **Requests** tab. The table never shows
  matched text; the detail shows "IBAN at characters 120–142 of the user message".

## Cost in the existing tabs

- The overview gets a **Cost** KPI card with the change against the previous period.
- The metric picker of **Usage over time** gains **Cost**.
- The breakdown tables gain a **Cost** column. A row with calls to models without a price shows
  the cost with a "partial" marker and a tooltip "12 % of the tokens are on models without a
  price".
- The **Requests** detail shows cost and a guardrail badge per call.

## Admin → Models → model → Pricing

A section on the model edit page: price per million input, cached input, output and reasoning
tokens, per request and per web search. A source line says "From the price list of 2026-12-01" or
"Set by an administrator". **Reset to price list** removes an override. A model without a price
shows "No price. Cost reports leave this model out."

## Budgets

The usage limits editor (group, user, platform, model) gets a unit switch *Tokens / Money* and the
windows *Per minute* and *Per hour*. Each budget row has *Block at 100 %* or *Warn only*. API keys
and OAuth clients get the same **Usage limits** section on their pages.

## Admin → Overview → warnings

A card **Needs attention** at the top of the overview, shown only when there is something. One line
per warning with a link to fix it:

- "Model *GPT-5* is open to anonymous users and has no budget." → **Set a budget**
- "Guardrail *Personal data* is in Observe and would have blocked 132 messages this week." →
  **Review hits**
- "The webhook of *Company DLP* failed 41 times today and let messages through." → **Open
  guardrail**
- "Prices for 3 models are older than 90 days." → **Update prices**

A warning can be dismissed for 30 days; the dismissal is audited.

## What users see

- **Blocked message**: the composer keeps the text, and a notice under it says the administrator's
  message, for example "This message contains personal data, which this assistant may not send.
  Remove it or use the app *Internal HR assistant*." No matched text is repeated, because the
  user can see their own message.
- **Masked message**: a small shield icon on the user's message with the tooltip "Personal data
  was replaced before it was sent to the model". The text in the chat stays as typed.
- **Blocked answer**: the streamed text is replaced by the administrator's message for answers.
- **Budget warning at 80 %**: a notice in the chat header like the token budget today, now also in
  money if the budget is in money.
- **Dropped tool result**: the activity line of the tool says "Content withheld: it contained
  instructions for the assistant", so the user understands why the answer lacks it.

German texts go into `shared/i18n/de.json` with the rest; the walkthrough for the pull request
covers the guardrail edit page with the test panel, the Safety tab, and a blocked message in the
chat, in light, dark and German.
