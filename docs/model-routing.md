---
description: "Let iHub pick, for each message, a model you cleared for how sensitive the chat is, and find out first what that would change."
audience: admin
type: reference
---

# Automatic Model Routing

Automatic model routing picks, for each message, a model that you cleared for how sensitive the
chat is. Your users choose **Automatic** (Automatisch) in the model picker, and iHub does the rest.
There are two steps:

- **Observe mode** counts how sensitive your users' messages are and what routing would do with
  them. It changes nothing for your users.
- **Route mode** offers **Automatic** in the chat. Each message runs on a model cleared for the
  chat's level, and the chat never becomes less sensitive.
- **Enforce mode** does the same, and also checks a model the user picked by hand. A model that is
  not cleared for the chat gets nothing, unless the user takes one of the ways out you allow.

Start with observe mode to answer two questions:

- How many messages contain bank details, tax ids, secrets or the words you list?
- Would those messages have a model cleared for them, or would they be refused?

You set the mode on **Admin → Models → Routing**, or in `contents/config/modelRouting.json`.

## Set up routing in the admin UI

Open **Admin → Models → Routing**. The page saves `contents/config/modelRouting.json`, and a change
applies to the next message without a restart.

- **Rollout**: the mode (`mode`): off, observe, route or enforce.
- **Models picked by hand**: what enforce mode does with a model that is not cleared
  (`manualSelection`, `warnUpToLevel`) and which groups may send anyway (`override`).
- **Approved models per level**: the models **Automatic** may pick at each level. A level with no
  model refuses every message that reaches it. You approve a model for a level on the model itself
  (see [Clear a model](#clear-a-model)).
- **Kinds of request**: the kinds of request, their patterns and example messages, and the models
  meant for each (`router.routes`), the default models (`router.defaultRoute`), and which models
  **Automatic** may pick at all (`router.candidates`).
- **Judge**: the small model that names the kind of request when no pattern matches
  (`router.judge`).
- **When a model is busy or down**: the failover mode and how long iHub waits (`failover`).
- **Try a message**: what **Automatic** would do with a message under your unsaved changes: its
  level, its kind and the model, and why each other model was left out. No model is asked, and the
  message is not kept.
- **Edit as JSON**: levels, the rules that set them, the allowlist and minimum levels.

The page warns when a level has no model, when a list names a model that does not exist, and when an
example message matches the pattern of another kind. Each save is in the audit log; a change of the
mode is an entry of its own.

## Switch observe mode on

1. If `contents/config/modelRouting.json` does not exist (an updated installation does not get
   it), copy `server/defaults/config/modelRouting.json` there. The file needs its `levels`; a file
   with only a mode is refused.
2. Change `mode`, or add `appModes` for single apps, and keep the rest of the file. The file
   reloads without a restart.

   ```text
   "mode": "observe",
   "appModes": { "hr-assistant": "observe" },
   ```

- `mode` is `off` (the default), `observe`, `route` or `enforce`, for every app.
- `appModes` sets a different mode for single apps, for example `route` for one app first.

A file that is not valid is refused. Routing then stays off, or keeps the last valid copy, and the
server log says why.

## Levels and rules

`levels` lists the sensitivity levels from lowest to highest. The shipped ones are Öffentlich,
Intern, Vertraulich and Streng vertraulich. You can rename, add or remove levels (2 to 8).

`levelRules` raise a turn's level. A rule counts findings of the guardrail detectors (`kinds`) or
words (`keywords`):

| Rule | Raises to | When |
| --- | --- | --- |
| `iban` | Vertraulich | an IBAN with a valid checksum |
| `credit-card` | Vertraulich | a card number with a valid check digit |
| `tax-id` | Vertraulich | two or more German tax ids |
| `secrets` | Streng vertraulich | an API key or a private key |
| `many-emails` | Intern | five or more different e-mail addresses |
| `marked-confidential` | Streng vertraulich | the words "streng vertraulich" (off: e-mail footers carry them) |

- `minCount` needs that many findings; `minDistinct` that many different values.
- `allowlist.values` never count: your own IBANs, known test numbers. Spaces and case do not
  matter.
- `allowlist.emailDomains`: addresses in these domains never count.
- `floors.apps` and `floors.groups` set a minimum level for every turn of an app, or of a member of
  a group. Routing counts members of groups that inherit from a group as its members too, here
  and in `override.groups` and the reviewer groups.
- `unsure.startLevel` is the level every turn starts at. `unsure.detectorError` is the level of a
  turn whose check failed.

**What the rules find.** Payment data, tax ids, secrets and your words. They do not find names
with health data, salaries or HR files by themselves. Use minimum levels per app and group for
those.

## Clear a model

Add `dataHandling` to the model's configuration:

```json
"dataHandling": {
  "maxSensitivity": "confidential",
  "approvedBy": "Data protection officer",
  "approvedAt": "2026-12-01",
  "reference": "DPIA 2026-17"
}
```

`maxSensitivity` is the highest level the model may receive. A model without it, or with an
unknown level, counts as cleared for the lowest level only. iHub never sets it for you.

`approvedBy`, `approvedAt` and `reference` are your own record of who approved the clearance. They
stay on the server: the model list that users' browsers load carries only `maxSensitivity`.

## Offer Automatic in the chat

Set `mode`, or the app's entry in `appModes`, to `route`. Users then find **Automatic** at the top
of the model picker in those apps. Nothing is preselected: a user chooses it, or an app has
`"preferredModel": "auto"`. An app that lists `allowedModels` offers it only when the list holds
`auto`; with `["auto"]` alone, users can choose only **Automatic**, and it picks from every model
the app may use.

For each message, iHub:

1. Works out the chat's level: the rules on the whole conversation, the minimum levels of the app
   and the user's groups, and the level the chat reached before. A chat never goes down a level.
2. Keeps only the models the user may use in the app that are cleared for that level, can do what
   the message needs (a picture needs a model that can see it) and are not left out of routing.
3. Picks one: the chat's last model while it is still allowed, else the level's default, else the
   best model by tier.

If no model is cleared, the message is refused with **409** and a clear message. It is never sent
to another model.

**About this answer** under each answer names the model and says that Automatic picked it and why, for example
"Your chat counts as Confidential because it holds an IBAN." Once a chat is above the lowest level,
its header shows a lock with the level's name.

### The router block

```json
"router": {
  "name": { "en": "Automatic", "de": "Automatisch" },
  "description": { "en": "Picks a suitable approved model for each message." },
  "candidates": ["*"],
  "levelDefaults": { "confidential": "local-mistral" }
}
```

- `name` and `description`: what users see in the model picker.
- `candidates`: the models Automatic may pick from. `*` means every model the user may use.
- `levelDefaults`: the model to prefer for a level, when it is allowed.

On a model, `routing` tunes the pick:

```json
"routing": { "tier": "standard", "autoSelectable": true }
```

- `tier` is `small`, `standard` (the default) or `frontier`. Automatic prefers `standard`, then
  `frontier`, then `small`.
- `"autoSelectable": false` keeps a model out of Automatic. Users can still choose it by hand.

### Routes: the right model for the kind of request

Routes tell Automatic which models suit which kind of request, for example code or contracts.
A route only orders the models that are cleared for the chat's level. It never sends a message to a
model below that level.

```json
"routes": [
  {
    "id": "code",
    "name": { "en": "Programming", "de": "Programmierung" },
    "description": { "en": "Writing, reviewing or debugging code, scripts or SQL." },
    "examples": ["Why does this Java code throw a NullPointerException?", "Write a SQL query that …"],
    "patterns": ["\\bsql\\b", "stack ?trace"],
    "models": ["qwen3-coder-onprem", "claude-sonnet-eu"]
  }
],
"defaultRoute": { "models": ["mistral-eu"] },
"judge": { "enabled": false, "modelId": "local-mistral", "timeoutMs": 800 }
```

For each message, Automatic finds the route in this order:

1. **Patterns.** The first route with a pattern that matches the message wins. Patterns are regular
   expressions, matched without regard to case. A pattern that takes too long counts as no match.
2. **The judge.** When no pattern matches and the judge is on, a model reads the route
   descriptions, the examples and the user's last three messages, and names one route or "other".
   It waits at most `timeoutMs`. If it is slow or fails, the default route applies.
3. **The default route.**

Then Automatic picks the first model on the route's list that is cleared and can do what the
message needs. If none is, it goes on as described above: the level's default, then the best tier.

- `name`: what users see in **About this answer**: "Your message is about Programming, and this
  model is meant for it."
- `description` and `examples`: what the judge reads, in English. When a pattern sends one of the
  examples to another route, the server log warns you.
- **A chat stays on its model.** The default route never moves a chat to another model. A pattern
  or the judge moves it only to a model on its route's list.

**The judge must be cleared for the highest level.** It reads the message before iHub knows how
sensitive it is. If its model is missing, switched off or not cleared, iHub skips it and counts
that in `ihub.routing.judge.calls`. Use a small local model; the judge answers with a single word.

**A model named `auto`.** If one of your models has the id `auto`, Automatic is not offered, and
your model keeps working as before. Rename the model to use Automatic.

**Other model calls of the chat.** Chat titles, the summaries that keep a long chat within the
model's limit, goal checks and the tool approval review go only to models cleared for the chat's
level. If the title model is not cleared, the chat gets no generated title.

## Check models picked by hand (enforce)

Set `mode`, or an app's entry in `appModes`, to `enforce`. **Automatic** works as in route mode. In
addition, each message sent with a model the user picked is checked: the model must be cleared for
the chat's level, worked out the same way. If it is, nothing changes. If it is not, nothing is sent
and `manualSelection` decides what happens:

- `block` (the default): the chat shows why and offers the ways out below.
- `reroute`: a cleared model answers. **About this answer** says that the picked model is not
  approved for this chat. The chat keeps the user's model.
- `warn`: the user confirms and the message goes to the picked model. Only up to `warnUpToLevel`
  (default: the second level); above it, the message is blocked.

```json
"mode": "enforce",
"manualSelection": "block",
"override": { "groups": ["finance-experts"], "reasonRequired": true }
```

The ways out of a block, as the dialog offers them:

- **Answer with an approved model**: one click sends the message to a cleared model the user may
  use and selects it in the picker.
- **Mask and edit**: when the level comes only from values in the new message (an IBAN, an e-mail
  address), the message goes back into the message field with placeholders such as `<pii type='iban' id='1'/>`.
  The user checks it and sends it again.
- **Send anyway**: members of an `override.groups` group are experts and may send to the picked
  model, with a reason when `reasonRequired` is on. It holds for the rest of the chat with that
  model, until the chat becomes more sensitive than it was. Then the user is asked again.
- **The classification is wrong**: a rule with `"dismiss": "soft"` may be set aside by anyone,
  experts included, with a reason. The chat then does not rise because of that rule for the rest of
  the chat, also when the user switches to **Automatic**. Rules are `hard` unless you say so; the
  shipped `many-emails` rule is soft. Minimum levels and the chat's earlier level are never set
  aside this way.
- **Ask for approval**: the user asks an administrator to approve the picked model for this chat,
  with a reason. See [Approval requests](#approval-requests).

The check reads everything the message sends: the text, attached files and the email, meeting or
page an add-in sends along. A conversation longer than about 256,000 characters is checked at its
start and its end; the part in between counts as unsure (`unsure.detectorError`). When a user
accepts another model because theirs is busy, that model must be cleared for the new message too.

Each **Send anyway**, confirmation and dismissed rule is stored with the user's message and written
to the audit log (resource `modelRouting`), with the level and whether a reason was given. The
reason itself stays with the message. The other model calls of that message, such as the chat
title, go only to models cleared for the level the message was accepted at.

### The OpenAI-compatible API

Enforce mode also checks calls to the OpenAI-compatible API (`/api/inference/v1/chat/completions`
and `/api/inference/v1/responses`), for plain models and for apps (`app:<id>`). The model must be
cleared for what the call sends; in a stored conversation, also for the level it already reached.
The API offers no way out: no **Send anyway**, no way to set a rule aside, no confirmation, no approval
request, and it never moves the call to another model, whatever `manualSelection` says. A call to a
model that is not cleared returns `403` with code `model_not_cleared`. Its `details` name the
`level` and the `clearedModels` the caller may use instead. Nothing is sent to a model.

```json
{
  "error": "Model cloud is not cleared for this content (level confidential). Models cleared for it: onprem.",
  "code": "model_not_cleared",
  "param": "model",
  "details": { "level": "confidential", "clearedModels": ["onprem"] }
}
```

`/v1/responses` returns the same in OpenAI's nested error shape.

### Workflows, MCP and A2A

Runs outside a chat are checked the same way: workflow steps, apps that an MCP client or an A2A
agent calls, and their sub-agents. Each model call checks everything it sends, including what a
tool returned during the run. A call to a model that is not cleared is never sent: the step or the
run fails with "Model … is not cleared for this content". Pick a cleared model for the step, or
clear the model for the level. A sub-agent of a chat message is covered by that message's check.

### Approval requests

A user who is blocked can ask an administrator to approve the model for one chat. Nothing is sent
to a model. The user writes why they need the model, and the message goes back into the message
field. A new chat is kept in the user's chat history, so they can come back to it later.
Administrators find the request under **Admin → Models → Approval requests**.

The request carries a copy of what the message would have sent: the chat history that goes with
it, the new message and the text of its attached files. The user is told that administrators read
it and that every view is logged. The request page marks what the detectors found, such as an IBAN.
Under each attached file, **Download original** saves the file the user attached, as long as the
chat still keeps it and the copy is not deleted. Only files of the request can be downloaded, and
only in the version the user shared: if the chat replaced the file since, the download is refused.
The file is sent only after its download is written to the audit log; if the audit log cannot
record it, the download is refused.

- **Approve for this chat**: the chat may use the model up to the level the administrator saw, for
  `review.approvalDays` (default 7). The user sends the message again. If the chat later rises to
  a higher level, it is blocked again.
- **Reject**: pick a reason from the list and add a note if you like. The user sees both the next
  time the model is blocked.

When notifications are on, the user gets one in the bell for the decision: the model was approved
for their chat, or it was not. It opens the chat, and opening the chat marks it read. It names the
model only, not the administrator, the note or the reason. See [Notifications](notifications.md).

Nobody decides their own request: another administrator must do it. Each open of a request's copy,
each download of a file, each decision and each request is written to the audit log (resource
`modelRouting`, actions `read`, `requestDecision` and `request`). The copy is deleted when the user withdraws the request,
when the chat is deleted, and `review.retentionDays` (default 30) after the decision. Nobody can
open it after that time, and it is removed from storage the next time the list of requests is read.
The record of the request and the audit entries stay.

```json
"review": { "enabled": true, "approvalDays": 7, "retentionDays": 30 }
```

Turn requests off with `"enabled": false`, or under **Admin → Models → Routing**, card **Models
picked by hand**. While notifications are off, the user sees the outcome when they send again.

#### Reviewer groups

Business experts can review requests too, not only administrators. Under **Admin → Models →
Routing**, card **Models picked by hand**, click **Add a reviewer group**. Name the groups whose
members review, and which requests they see:

- **Levels**: the chat's level when the user asked, such as Strictly confidential.
- **Apps**: the app IDs the chat ran in.
- **Requests from these groups**: the groups of the user who asked, as they were at that time,
  with the groups those inherit.

Leave a field empty to match every request. A request must match all fields that are filled in.
Pick the groups from the list. Members of a group that inherits from `legal` count as members of
`legal`. An entry must name at least one group that reviews.
For example, the legal team reviews Strictly confidential chats of the contract apps, and HR
reviews requests from the HR group.

Reviewers open **Approval requests** from the admin link in their user menu. They see only the
requests that match their entry, and they get no other admin rights: they cannot change routing,
levels or models. A request outside their entry cannot be opened. They read the copy, download
files and decide as administrators do. The audit entries say whether someone acted as an
administrator or as a reviewer (`actingAs`). Administrators still see and
decide every request, including those no reviewer group matches. Nobody decides their own request.

Reviewers get a notification when a request in their entry comes in, with a link to it. It names
only the model. People are known as reviewers once they have signed in at least once: someone
who never signed in gets no notification, but still sees the request. Administrators are not
notified; the **Approval requests** tab shows how many requests are open.

To match **Requests from these groups**, each request keeps the groups the user had when they
asked, for as long as the request's record is kept. The groups are never shown to reviewers.

Reviewers are members who sign in themselves. Personal API keys, apps acting for a user and agents
never review, whatever groups they carry.

```json
"review": {
  "enabled": true,
  "reviewers": [
    {
      "name": "Legal",
      "groups": ["legal"],
      "levels": ["strictly-confidential"],
      "apps": ["contract-review"]
    },
    { "name": "HR", "groups": ["hr-reviewers"], "requesterGroups": ["hr"] }
  ]
}
```

Requests filed before reviewer groups existed carry no user groups: only entries without
**Requests from these groups** match them.

## When a model is busy or down

When a model is overloaded, rate limited or cannot be reached, another model can answer instead.
You decide which models may take over, and whether iHub asks the user first.

On a model, list the models that may take over, in order:

```json
"failover": { "models": ["eu-gpt-backup", "local-mistral"] }
```

In `contents/config/modelRouting.json`, choose how it happens:

```json
"failover": {
  "mode": "ask",
  "appModes": { "hr-assistant": "off" },
  "maxWaitSeconds": 20,
  "circuit": { "failures": 3, "windowSeconds": 60, "cooldownSeconds": 60 }
}
```

- `ask` (the default): the failed answer shows **Answer with …**. One click sends the message again
  to that model and selects it in the picker. iHub checks the offer again when the message is
  sent: if that model may no longer take over, nothing is sent. **Try again** stays on the user's
  model. When the user ticks **Every time in this chat**, later failovers in that chat switch on
  their own, as in `auto`, starting with the next message. The choice stays with the chat; other
  chats still ask.
- `auto`: iHub switches on its own. **About this answer** says which model answered and why.
- `off`: nothing changes; the error shows as before.
- `appModes`: a different mode for one app.
- **Scheduled runs** and other runs that nobody watches: `ask` works like `auto`, because nobody is
  there to click. `off` stays off. Without a backup, a scheduled run waits: see
  [When the model does not answer](scheduled-tasks.md#when-the-model-does-not-answer).
- `maxWaitSeconds`: when the provider asks iHub to wait longer than this, iHub moves on to the
  next model instead of waiting.
- `circuit`: a model that failed 3 times within 60 seconds is skipped for 60 seconds. Answers in
  between do not reset the count, and failures on every server process count together.

A model only takes over when all of these hold:

- It is cleared for at least the same level as the user's model (`dataHandling.maxSensitivity`).
- When the user's model has `"dataHandling": { "hosting": "internal" }`, it is internal too. An
  internal model never fails over to an external one.
- The user may use it in the app, and it can do what the message needs: tools, pictures and the
  length of the conversation.
- The user's usage limit for it is not used up, and the guardrails that apply to it
  (`appliesTo.models`) let the message through. iHub checks both before it offers or switches to
  the model. This check is not recorded on the **Safety** tab, and it asks no check service: a
  guardrail's check service is asked only when the message is really sent.
- In enforce mode, it is cleared for the chat's level. An approval or a way out covers the model it
  names, never a backup.

When the user chose **Automatic**, iHub always switches on its own, with no list needed. It picks
among the listed models and the models Automatic may pick (`router.candidates`), never another one.
iHub fails over only before the first words of the answer appear, also when a tool ran before. An
answer that breaks off in the middle is not sent to another model.

The telemetry metric `ihub.model.failovers` counts each failover by reason and outcome, and
`ihub.model.circuit_open` shows how many models are skipped right now (see
[Telemetry](telemetry.md)).

## What you see

Observe mode counts in the telemetry metrics `ihub.routing.decisions` and
`ihub.routing.detector_errors` (see [Telemetry](telemetry.md)). Each sent turn of an app in observe
counts once, by outcome:

- `would_pass`: the turn's model is cleared for the turn's level.
- `would_reroute`: another model the user may use is cleared.
- `would_refuse`: no model the user may use is cleared.

In route mode each message that asks for Automatic counts once, by outcome: `routed` (a model was
picked), `kept` (the chat stayed on its model) or `refused` (no model was cleared). In enforce mode
each message with a model picked by hand counts once too: `passed`, `overridden`, `dismissed`,
`confirmed`, `rerouted`, `blocked` or `refused`. A rule that users dismiss or override often may be
too strict.

The count holds the level's rank, never a text, a value or a person. The check runs after the turn
has started, so the answer does not wait for it. It still uses CPU on the same server, about 1 to
20 ms per 100,000 characters.

The count is an estimate made when the turn starts. It looks at the model the turn asks for, and at
the model the turn would fall back to when that one is not allowed. A turn that fails later is
still counted.

**Learn more:** the concept in `concepts/auto-model-routing-2026-12/`.
